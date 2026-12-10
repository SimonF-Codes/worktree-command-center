import { describe, it, expect } from 'vitest';
import { classifyAttention, actionCount, classifyOne, attentionKind } from '../src/terminals/attention';

const t = (id: number, output: string, idle = false, name = `t${id}`, repo = 'app') => ({ id, name, repo, output, idle });

describe('classifyAttention', () => {
  it('classifies by precedence prompt > menu > errored > idle', () => {
    const items = classifyAttention([
      t(1, 'Continue? (y/n)'),
      t(2, 'Enter to select · ↑/↓ to navigate · Esc to cancel'),
      t(3, 'Error: boom'),
      t(4, 'all good', true),
    ]);
    expect(items.map((i) => [i.id, i.state])).toEqual([[1, 'prompt'], [2, 'menu'], [3, 'errored'], [4, 'idle']]);
  });
  it('prompt wins even when the output also looks errored', () => {
    expect(classifyAttention([t(1, 'Error: boom\nContinue? (y/n)')])[0].state).toBe('prompt');
  });
  it('omits busy tiles with nothing to flag', () => {
    expect(classifyAttention([t(1, 'building…', false)])).toEqual([]);
  });
});

describe('actionCount', () => {
  it('counts prompt/menu/errored but not idle', () => {
    const items = classifyAttention([t(1, 'Continue? (y/n)'), t(2, 'ok', true), t(3, 'Error: x')]);
    expect(actionCount(items)).toBe(2);
  });
});

describe('classifyOne', () => {
  it('applies prompt > menu > errored > idle, else running', () => {
    expect(classifyOne('Continue? (y/n)', false)).toBe('prompt');
    expect(classifyOne('Enter to select · ↑/↓ to navigate · Esc to cancel', false)).toBe('menu');
    expect(classifyOne('Error: boom', false)).toBe('errored');
    expect(classifyOne('all good', true)).toBe('idle');
    expect(classifyOne('building…', false)).toBe('running');
  });
});

describe('attentionKind', () => {
  it('buckets states into input / help / done, null for running', () => {
    expect(attentionKind('prompt')).toBe('input');
    expect(attentionKind('menu')).toBe('input');
    expect(attentionKind('errored')).toBe('help');
    expect(attentionKind('idle')).toBe('done');
    expect(attentionKind('running')).toBeNull();
  });
});

// A real floor snapshot (floor/12-tree-defects.md, captured 2026-12-01T17:02:28Z) of a worker mid-turn:
// the worker fixing this defect, whose screen showed a test it had just written. It carries a trigger word for
// looksErrored, and Claude Code's "esc to interrupt" status bar, which shows only while a turn runs.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const BUSY_WITH_ERROR_WORD = readFileSync(join(__dirname, 'fixtures', 'busy-worker-mentions-error.txt'), 'utf8');

describe('help is not raised against a session that is working', () => {
  it('the fixture is what it claims: busy, and matched by looksErrored', async () => {
    const { looksBusy, looksErrored } = await import('../src/terminals/prompt-detect');
    expect(looksBusy(BUSY_WITH_ERROR_WORD)).toBe(true);
    expect(looksErrored(BUSY_WITH_ERROR_WORD)).toBe(true);
  });
  it('a busy screen that mentions an error is not errored, whatever the idle flag says', () => {
    expect(classifyOne(BUSY_WITH_ERROR_WORD, false)).toBe('running');
    expect(attentionKind(classifyOne(BUSY_WITH_ERROR_WORD, false))).toBeNull();
    // The overseer console is always classified with idle=false (terminals-grid updateAttention).
    expect(classifyAttention([t(1, BUSY_WITH_ERROR_WORD, false)])).toEqual([]);
    // A stale idle flag is not this change's concern (updateAttention folds looksBusy into it),
    // but it must not resurrect 'errored' either.
    expect(classifyOne(BUSY_WITH_ERROR_WORD, true)).not.toBe('errored');
  });
  it('a permission prompt or menu still wins mid-turn', () => {
    expect(classifyOne(`${BUSY_WITH_ERROR_WORD}\nContinue? (y/n)`, false)).toBe('prompt');
  });
  it('a settled screen that looks errored still asks for help', () => {
    expect(classifyOne('Error: boom', true)).toBe('errored');
    // Not busy and not idle: a session whose Claude process died to a shell never writes the
    // ready marker, so the idle flag stays false — this is the case help exists for.
    expect(classifyOne("'claude' is not recognized as a command", false)).toBe('errored');
  });
});
