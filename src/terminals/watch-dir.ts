// fs.watch with the `error` listener every call site needs. Without one, an FSWatcher that emits
// `error` throws, as any EventEmitter does. In the renderer, with Node integration on, that throw is
// an uncaught exception in the window. The app causes it itself, by design: prune and move-repo
// remove or relocate worktrees that tiles are watching. On Windows under Node 20, removing a watched
// directory raises EPERM on the watcher (PR #8).
//
// The helper only makes the failure survivable and visible. What each call site does once its
// watcher has died (fall back, re-arm, stay quiet) is that site's decision, made in its `onError`.
import * as fs from 'fs';

/** The part of `fs.watch` this module uses. A parameter so a test can drive a fake emitter. */
export type WatchFn = (dir: string, opts: fs.WatchOptions, listener: fs.WatchListener<string>) => fs.FSWatcher;

/** Watch `dir`. Returns the watcher, or null if `fs.watch` threw synchronously: ENOENT for a
 *  directory that does not exist yet, or no watch support. Every call site already treated that
 *  throw as "unavailable, carry on", so null keeps that behaviour.
 *
 *  The `error` listener is attached before the watcher is returned, so the emitter is never live
 *  without one. On the first `error` the watcher is closed and `onError(err, watcher)` runs once.
 *  The caller nulls its handle there; it should check the handle is still this watcher before it
 *  does. Later `error` events are ignored. The listener stays attached, so they cannot throw
 *  either. */
export function watchDir(
	dir: string,
	opts: fs.WatchOptions,
	onChange: fs.WatchListener<string>,
	onError: (err: Error, watcher: fs.FSWatcher) => void,
	watchFn: WatchFn = fs.watch as unknown as WatchFn,
): fs.FSWatcher | null {
	let w: fs.FSWatcher;
	try { w = watchFn(dir, opts, onChange); } catch { return null; }
	let dead = false;
	w.on('error', (err: Error) => {
		if (dead) return;
		dead = true;
		try { w.close(); } catch { /* already closed */ }
		try { onError(err, w); } catch (e) { console.warn('[watch] error handler threw for', dir, e); }
	});
	return w;
}

/** One line for a dead watcher, so the console shows the directory and the code without the stack. */
export function describeWatchError(err: unknown): string {
	const e = err as NodeJS.ErrnoException | undefined;
	return e?.code ?? e?.message ?? String(err);
}
