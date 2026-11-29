import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { EventEmitter } from 'events';
import * as path from 'path';

// The two ready-marker watchers, TerminalTile's on its worktree and GodConsole's on its home dir,
// made to error synthetically. fs.watch is replaced by fake emitters, so nothing depends on the
// platform or the Node version. Each object is made with Object.create and given only the fields
// armReadyWatcher() reads, so no xterm and no pty are involved.
class FakeWatcher extends EventEmitter { close = vi.fn(); constructor(public dir: string, public listener: (evt: string, file: string) => void) { super(); } }
const watchers: FakeWatcher[] = [];
/** Set to make the next fs.watch throw synchronously, as the real one does on ENOENT. */
const fake = { throwNext: null as Error | null };
vi.mock('fs', async (importOriginal) => {
	const real = await importOriginal<typeof import('fs')>();
	const watch = (dir: string, _opts: unknown, listener: (evt: string, file: string) => void) => {
		if (fake.throwNext) { const e = fake.throwNext; fake.throwNext = null; throw e; }
		const w = new FakeWatcher(String(dir), listener); watchers.push(w); return w;
	};
	return { ...real, watch, default: { ...real, watch } };
});

import * as fs from 'fs';
import { TerminalTile } from '../src/terminals/terminal-tile';
import { GodConsole } from '../src/terminals/god-console';
import { makeTempDir } from './temp-dir';

const eperm = (): NodeJS.ErrnoException => Object.assign(new Error('EPERM: operation not permitted, watch'), { code: 'EPERM' });
type Armable = { armReadyWatcher: () => void; readyWatcher: unknown };

let dir: string;
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal('window', { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimeout: (id: number) => clearTimeout(id) });
	watchers.length = 0;
	dir = makeTempDir('ready-err-');
	warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	fs.rmSync(dir, { recursive: true, force: true });
});

function tile(worktreePath: string): Armable & { idle: boolean } {
	const t = Object.create(TerminalTile.prototype) as Armable & Record<string, unknown>;
	Object.assign(t, { opts: { worktree: { worktreePath } }, displayName: 'wt-main-1', gate: { ready: vi.fn() }, idle: false, idleSinceTs: null, readyWatcher: null, pacer: { dispose: vi.fn() } });
	return t as Armable & { idle: boolean; kill: () => void };
}
function god(godHomeDir: string): Armable & { gate: { ready: ReturnType<typeof vi.fn> } } {
	const g = Object.create(GodConsole.prototype) as Armable & Record<string, unknown>;
	Object.assign(g, { opts: { godHomeDir, instanceName: 'Kane' }, gate: { ready: vi.fn() }, readyWatcher: null });
	return g as Armable & { gate: { ready: ReturnType<typeof vi.fn> } };
}

describe('TerminalTile readyWatcher', () => {
	it('a healthy watcher still handles the ready marker as before', () => {
		const t = tile(dir);
		t.armReadyWatcher();
		const marker = path.join(dir, '.cos-ready');
		fs.writeFileSync(marker, '');
		watchers[0]!.listener('rename', '.cos-ready');
		expect(fs.existsSync(marker)).toBe(false);
		expect(t.idle).toBe(true);
		expect((t as unknown as { gate: { ready: ReturnType<typeof vi.fn> } }).gate.ready).toHaveBeenCalledTimes(1);
		expect(t.readyWatcher).toBe(watchers[0]);
	});

	it('a worktree removed by prune or move-repo: closed, nulled, and SILENT', () => {
		const wt = path.join(dir, 'wt');
		fs.mkdirSync(wt);
		const t = tile(wt);
		t.armReadyWatcher();
		const w = watchers[0]!;
		fs.rmSync(wt, { recursive: true });
		expect(() => w.emit('error', eperm())).not.toThrow();
		expect(w.close).toHaveBeenCalledTimes(1);
		expect(t.readyWatcher).toBeNull();
		vi.advanceTimersByTime(10_000);
		expect(warn).not.toHaveBeenCalled();
	});

	it('removed while the error fires (Windows raises EPERM mid-removal): still silent', () => {
		const wt = path.join(dir, 'wt');
		fs.mkdirSync(wt);
		const t = tile(wt);
		t.armReadyWatcher();
		watchers[0]!.emit('error', eperm()); // the directory is still there at this instant
		fs.rmSync(wt, { recursive: true }); // …and gone before the settle check
		vi.advanceTimersByTime(2000);
		expect(warn).not.toHaveBeenCalled();
	});

	it('a worktree that is still there: the watcher died for another reason, so it warns once', () => {
		const t = tile(dir);
		t.armReadyWatcher();
		watchers[0]!.emit('error', eperm());
		expect(t.readyWatcher).toBeNull();
		vi.advanceTimersByTime(2000);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0]![0])).toMatch(/\[tile\] wt-main-1: ready-marker watcher .* stopped \(EPERM\)/);
	});

	it('a tile killed during the settle window: the pending check is cleared, so a gone tile never warns (B15)', () => {
		const t = tile(dir); // the worktree is still there, so an uncleared check WOULD warn
		t.armReadyWatcher();
		watchers[0]!.emit('error', eperm());
		expect(vi.getTimerCount()).toBe(1);
		t.kill();
		expect(vi.getTimerCount()).toBe(0);
		vi.advanceTimersByTime(10_000);
		expect(warn).not.toHaveBeenCalled();
	});

	it('a worktree that does not exist yet: no watcher, no throw', () => {
		const t = tile(path.join(dir, 'nope'));
		fake.throwNext = Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
		expect(() => t.armReadyWatcher()).not.toThrow();
		expect(t.readyWatcher).toBeNull();
		expect(warn).not.toHaveBeenCalled();
	});
});

describe('GodConsole readyWatcher', () => {
	it('a healthy watcher still releases the gate on the ready marker', () => {
		const g = god(dir);
		g.armReadyWatcher();
		watchers[0]!.listener('rename', 'other-file');
		expect(g.gate.ready).not.toHaveBeenCalled();
		watchers[0]!.listener('rename', '.cos-ready');
		expect(g.gate.ready).toHaveBeenCalledTimes(1);
	});

	it('an error closes and nulls it and warns at once, since nothing removes the home dir', () => {
		const g = god(dir);
		g.armReadyWatcher();
		const w = watchers[0]!;
		expect(g.readyWatcher).toBe(w);
		expect(() => w.emit('error', eperm())).not.toThrow();
		expect(w.close).toHaveBeenCalledTimes(1);
		expect(g.readyWatcher).toBeNull();
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0]![0])).toMatch(/\[god\] Kane: ready-marker watcher .* stopped \(EPERM\)/);
		// A second error on the dead watcher neither throws nor warns again.
		expect(() => w.emit('error', eperm())).not.toThrow();
		expect(warn).toHaveBeenCalledTimes(1);
	});
});
