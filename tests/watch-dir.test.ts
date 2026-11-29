import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import type * as fs from 'fs';
import { watchDir, describeWatchError, type WatchFn } from '../src/terminals/watch-dir';

// The fault is emitted synthetically. A real watched directory removed under the watcher only
// raises EPERM on Windows under Node 20, and depending on that pairing is how PR #8's crash went
// unseen. A fake emitter behaves the same everywhere.
class FakeWatcher extends EventEmitter { close = vi.fn(); }
function fakeWatch(): { fn: WatchFn; made: FakeWatcher[]; calls: Array<[string, fs.WatchOptions]> } {
	const made: FakeWatcher[] = [];
	const calls: Array<[string, fs.WatchOptions]> = [];
	const fn: WatchFn = (dir, opts) => { calls.push([dir, opts]); const w = new FakeWatcher(); made.push(w); return w as unknown as fs.FSWatcher; };
	return { fn, made, calls };
}
const eperm = (): NodeJS.ErrnoException => Object.assign(new Error('EPERM: operation not permitted, watch'), { code: 'EPERM' });

describe('watchDir', () => {
	it('an error does not throw; the watcher is closed, the caller nulls its handle, and the error is reported once', () => {
		const { fn, made } = fakeWatch();
		const errors: Error[] = [];
		let handle: fs.FSWatcher | null = null;
		handle = watchDir('/w', {}, () => {}, (err, w) => { if (handle === w) handle = null; errors.push(err); }, fn);
		expect(handle).toBe(made[0]);
		const e = eperm();
		expect(() => made[0]!.emit('error', e)).not.toThrow();
		expect(made[0]!.close).toHaveBeenCalledTimes(1);
		expect(handle).toBeNull();
		expect(errors).toEqual([e]);
		// A second error on a watcher that is already dead must neither throw nor report again.
		expect(() => made[0]!.emit('error', eperm())).not.toThrow();
		expect(made[0]!.close).toHaveBeenCalledTimes(1);
		expect(errors).toHaveLength(1);
	});

	it('the error listener is on the emitter by the time the handle is returned', () => {
		const { fn } = fakeWatch();
		const w = watchDir('/w', {}, () => {}, () => {}, fn) as unknown as FakeWatcher;
		expect(w.listenerCount('error')).toBe(1);
	});

	it('a close() that throws still reports the error', () => {
		const { fn, made } = fakeWatch();
		const errors: Error[] = [];
		watchDir('/w', {}, () => {}, (err) => errors.push(err), fn);
		made[0]!.close.mockImplementation(() => { throw new Error('already closed'); });
		expect(() => made[0]!.emit('error', eperm())).not.toThrow();
		expect(errors).toHaveLength(1);
	});

	it('an onError that throws does not escape the emitter', () => {
		const { fn, made } = fakeWatch();
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			watchDir('/w', {}, () => {}, () => { throw new Error('handler bug'); }, fn);
			expect(() => made[0]!.emit('error', eperm())).not.toThrow();
			expect(warn).toHaveBeenCalledTimes(1);
		} finally { warn.mockRestore(); }
	});

	it('a synchronous throw from fs.watch (ENOENT: not there yet) returns null and reports nothing', () => {
		const onError = vi.fn();
		const fn: WatchFn = () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
		expect(watchDir('/missing', {}, () => {}, onError, fn)).toBeNull();
		expect(onError).not.toHaveBeenCalled();
	});

	it('change events and options pass through unchanged', () => {
		const seen: Array<[string, string | null]> = [];
		let listener: fs.WatchListener<string> | null = null;
		const calls: Array<[string, fs.WatchOptions]> = [];
		const fn: WatchFn = (dir, opts, l) => { calls.push([dir, opts]); listener = l; return new FakeWatcher() as unknown as fs.FSWatcher; };
		watchDir('/w', { recursive: true }, (evt, file) => seen.push([evt, file]), () => {}, fn);
		listener!('rename', '.cos-ready');
		expect(calls).toEqual([['/w', { recursive: true }]]);
		expect(seen).toEqual([['rename', '.cos-ready']]);
	});

	it('the real fs.watch is the default, and a missing directory comes back null rather than throwing', () => {
		expect(watchDir('/definitely/not/a/dir/wcc-' + Date.now(), {}, () => {}, () => {})).toBeNull();
	});
});

describe('describeWatchError', () => {
	it('prefers the errno code, then the message', () => {
		expect(describeWatchError(eperm())).toBe('EPERM');
		expect(describeWatchError(new Error('boom'))).toBe('boom');
		expect(describeWatchError('raw')).toBe('raw');
	});
});
