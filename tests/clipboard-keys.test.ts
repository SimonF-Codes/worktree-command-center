import { describe, it, expect } from 'vitest';
import { clipboardIntent } from '../src/terminals/clipboard-keys';

const k = (key: string, mods: { ctrl?: boolean; meta?: boolean } = {}) => ({ key, ctrlKey: !!mods.ctrl, metaKey: !!mods.meta });

describe('clipboardIntent on Windows and Linux (unchanged behaviour)', () => {
	for (const platform of ['win32', 'linux'] as const) {
		it(`${platform}: Ctrl+C copies with a selection and is the interrupt without one`, () => {
			expect(clipboardIntent(k('c', { ctrl: true }), platform, true)).toBe('copy');
			expect(clipboardIntent(k('c', { ctrl: true }), platform, false)).toBe('pass');
		});
		it(`${platform}: Ctrl+V and Cmd+V paste`, () => {
			expect(clipboardIntent(k('v', { ctrl: true }), platform, false)).toBe('paste');
			expect(clipboardIntent(k('V', { meta: true }), platform, false)).toBe('paste');
		});
	}
});

describe('clipboardIntent on macOS', () => {
	it('Cmd+C copies, Cmd+V pastes', () => {
		expect(clipboardIntent(k('c', { meta: true }), 'darwin', true)).toBe('copy');
		expect(clipboardIntent(k('v', { meta: true }), 'darwin', false)).toBe('paste');
	});
	it('Cmd+C with nothing selected is still a copy, never an interrupt', () => {
		expect(clipboardIntent(k('c', { meta: true }), 'darwin', false)).toBe('copy');
	});
	it('Ctrl+C is always the interrupt, even with a selection', () => {
		expect(clipboardIntent(k('c', { ctrl: true }), 'darwin', true)).toBe('pass');
	});
	it('Ctrl+V reaches Claude (its image paste on a Mac)', () => {
		expect(clipboardIntent(k('v', { ctrl: true }), 'darwin', false)).toBe('pass');
	});
});

it('other keys always pass', () => {
	expect(clipboardIntent(k('x', { ctrl: true }), 'win32', true)).toBe('pass');
	expect(clipboardIntent(k('c'), 'darwin', true)).toBe('pass');
});
