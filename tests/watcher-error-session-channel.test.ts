import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { EventEmitter } from 'events';
import * as path from 'path';

// SessionChannel's recursive watcher, made to error synthetically. fs.watch is replaced by fake
// emitters, so nothing depends on the platform or the Node version. Every other fs call goes to the
// real module.
class FakeWatcher extends EventEmitter { close = vi.fn(); constructor(public dir: string, public opts: unknown) { super(); } }
const watchers: FakeWatcher[] = [];
vi.mock('fs', async (importOriginal) => {
	const real = await importOriginal<typeof import('fs')>();
	const watch = (dir: string, opts: unknown) => { const w = new FakeWatcher(String(dir), opts); watchers.push(w); return w; };
	return { ...real, watch, default: { ...real, watch } };
});

import * as fs from 'fs';
import { SessionChannel } from '../src/terminals/session-channel';
import { makeTempDir } from './temp-dir';

const eperm = (): NodeJS.ErrnoException => Object.assign(new Error('EPERM: operation not permitted, watch'), { code: 'EPERM' });
const open = (): FakeWatcher[] => watchers.filter((w) => w.close.mock.calls.length === 0);

let dir: string;
let c: SessionChannel;
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
	vi.useFakeTimers();
	watchers.length = 0;
	dir = makeTempDir('sesschan-err-');
	warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	c = new SessionChannel({
		coordDir: dir, enabled: () => true, lookup: () => ({}) as never, floor: () => [], repos: () => [],
		spawn: async () => ({ ok: false, reason: 'no' }), tell: async () => ({ ok: true }), assign: () => false,
	});
});
afterEach(() => {
	c.dispose();
	vi.useRealTimers();
	vi.restoreAllMocks();
	fs.rmSync(dir, { recursive: true, force: true });
});
const handle = (): unknown => (c as unknown as { watcher: unknown }).watcher;

describe('SessionChannel watcher error', () => {
	it('closes and nulls the watcher, re-arms once after a delay, and a second error leaves it down', () => {
		c.arm();
		const [w] = open();
		expect(w!.dir).toBe(path.join(dir, 'sessions'));
		expect(w!.opts).toEqual({ recursive: true });
		expect(() => w!.emit('error', eperm())).not.toThrow();
		expect(w!.close).toHaveBeenCalledTimes(1);
		expect(handle()).toBeNull();
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0]![0])).toMatch(/stopped \(EPERM\); re-arming once/);

		// Not yet: the re-arm waits for the directory to settle.
		vi.advanceTimersByTime(1999);
		expect(open()).toHaveLength(0);
		vi.advanceTimersByTime(1);
		const [w2] = open();
		expect(w2).toBeDefined();
		expect(handle()).toBe(w2);

		expect(() => w2!.emit('error', eperm())).not.toThrow();
		expect(handle()).toBeNull();
		expect(String(warn.mock.calls[1]![0])).toMatch(/stopped again/);
		vi.advanceTimersByTime(60_000);
		expect(open()).toHaveLength(0); // no second re-arm: no retry loop
	});

	it('the channel keeps working after its watcher died: a direct drain still claims requests', async () => {
		c.arm();
		open()[0]!.emit('error', eperm());
		const req = path.join(dir, 'sessions', 's1', 'requests');
		fs.mkdirSync(req, { recursive: true });
		fs.writeFileSync(path.join(req, 'r1.json'), '{}', 'utf8');
		expect(() => c.drain()).not.toThrow();
		expect(fs.existsSync(path.join(req, 'r1.json'))).toBe(false); // claimed
		await c.idle(); // its receipt is written before the directory is removed
	});

	it('dispose() cancels a pending re-arm', () => {
		c.arm();
		open()[0]!.emit('error', eperm());
		c.dispose();
		vi.advanceTimersByTime(60_000);
		expect(open()).toHaveLength(0);
	});
});
