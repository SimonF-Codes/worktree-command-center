import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { EventEmitter } from 'events';
import * as path from 'path';
import * as fs from 'fs';

// The grid's three fs watchers (coordWatcher, godOutboxWatcher, connectorsWatcher), each made to
// error synthetically. fs.watch is replaced by fake emitters, so no real directory is removed and
// nothing depends on the platform or the Node version. A real removal raises EPERM only on Windows
// under Node 20 (PR #8). Every other fs call goes to the real module, which the harness needs.
class FakeWatcher extends EventEmitter { close = vi.fn(); constructor(public dir: string, public opts: unknown, public listener?: (evt: string, file: string) => void) { super(); } }
const watchers: FakeWatcher[] = [];
vi.mock('fs', async (importOriginal) => {
	const real = await importOriginal<typeof import('fs')>();
	const watch = (dir: string, opts: unknown, listener?: (evt: string, file: string) => void) => { const w = new FakeWatcher(String(dir), opts, listener); watchers.push(w); return w; };
	return { ...real, watch, default: { ...real, watch } };
});

import { mountGrid, installGridGlobals, journalRecords, type GridHarness } from './grid-harness';

const eperm = (): NodeJS.ErrnoException => Object.assign(new Error('EPERM: operation not permitted, watch'), { code: 'EPERM' });
const live = (dir: string): FakeWatcher[] => watchers.filter((w) => path.resolve(w.dir) === path.resolve(dir) && w.close.mock.calls.length === 0);
type Timer = { fn: () => void; ms: number };

let h: GridHarness | null = null;
let intervals: Timer[];
let timeouts: Timer[];
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
	watchers.length = 0;
	intervals = []; timeouts = [];
	// The harness's window never runs a timer. Record them here instead, so a test can fire exactly
	// the one it means to. installGridGlobals() puts the same window object back every time, so the
	// spies survive mountGrid()'s own call to it.
	installGridGlobals();
	let id = 1000;
	vi.spyOn(window, 'setInterval').mockImplementation(((fn: () => void, ms: number) => { intervals.push({ fn, ms }); return id++; }) as never);
	vi.spyOn(window, 'setTimeout').mockImplementation(((fn: () => void, ms: number) => { timeouts.push({ fn, ms }); return id++; }) as never);
	warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	h = await mountGrid({ records: journalRecords(['Notes']) });
});
afterEach(async () => {
	try { await h?.cleanup(); } finally { h = null; vi.restoreAllMocks(); }
});

const field = (name: string): unknown => (h!.grid as unknown as Record<string, unknown>)[name];
const coordDir = (): string => field('coordDir') as string;
const warnings = (re: RegExp): number => warn.mock.calls.filter((c: unknown[]) => re.test(String(c[0]))).length;

describe('coordWatcher', () => {
	it('an error closes and nulls it, warns once, and does not take the grid down', () => {
		const [w] = live(coordDir());
		expect(w).toBeDefined();
		expect(field('coordWatcher')).toBe(w);
		expect(() => w!.emit('error', eperm())).not.toThrow();
		expect(w!.close).toHaveBeenCalledTimes(1);
		expect(field('coordWatcher')).toBeNull();
		expect(warnings(/coordination watcher .* stopped \(EPERM\)/)).toBe(1);
		// The grid is still usable: unmount and dispose run without tripping on the dead handle.
		expect(() => h!.grid.unmount()).not.toThrow();
	});

	it('after the watcher has died, the 30s interval scan still runs: the fallback is real', async () => {
		const scan = intervals.find((t) => t.ms === 30_000);
		expect(scan).toBeDefined();
		const [w] = live(coordDir());
		w!.emit('error', eperm());
		expect(field('coordWatcher')).toBeNull();
		const spy = vi.spyOn(h!.grid as unknown as { scanWorktrees: () => Promise<void> }, 'scanWorktrees');
		scan!.fn();
		expect(spy).toHaveBeenCalledTimes(1);
		await spy.mock.results[0]!.value;
		// The interval was not cleared by the error path.
		expect(field('scanTimer')).not.toBeNull();
	});
});

describe('godOutboxWatcher', () => {
	it('an error closes and nulls it and warns; showing the overseer re-arms it through armOutbox', () => {
		const out = path.join(coordDir(), 'god-outbox');
		const [w] = live(out);
		expect(field('godOutboxWatcher')).toBe(w);
		expect(() => w!.emit('error', eperm())).not.toThrow();
		expect(w!.close).toHaveBeenCalledTimes(1);
		expect(field('godOutboxWatcher')).toBeNull();
		expect(warnings(/god outbox watcher .* stopped \(EPERM\)/)).toBe(1);
		// The existing re-arm path, as startFloorFeed() calls it.
		(h!.grid as unknown as { armOutbox: () => void }).armOutbox();
		expect(live(out)).toHaveLength(1);
		expect(field('godOutboxWatcher')).toBe(live(out)[0]);
	});
});

describe('connectorsWatcher', () => {
	it('an error closes and nulls it, re-arms ONCE after a delay, and a second error leaves it down', () => {
		const root = path.join(coordDir(), 'connectors');
		const [w] = live(root);
		expect(w!.opts).toEqual({ recursive: true });
		expect(() => w!.emit('error', eperm())).not.toThrow();
		expect(w!.close).toHaveBeenCalledTimes(1);
		expect(field('connectorsWatcher')).toBeNull();
		expect(warnings(/connectors watcher .* re-arming once/)).toBe(1);

		const rearm = timeouts.filter((t) => t.ms === 2000);
		expect(rearm).toHaveLength(1);
		rearm[0]!.fn();
		const [w2] = live(root);
		expect(w2).toBeDefined();
		expect(w2).not.toBe(w);
		expect(field('connectorsWatcher')).toBe(w2);

		const before = timeouts.length;
		expect(() => w2!.emit('error', eperm())).not.toThrow();
		expect(field('connectorsWatcher')).toBeNull();
		expect(warnings(/connectors watcher .* stopped again/)).toBe(1);
		expect(timeouts.length).toBe(before); // no second re-arm: no retry loop
		expect(live(root)).toHaveLength(0);
	});
});

describe('floor feed stop/start (B14)', () => {
	type Feed = { stopFloorFeed: () => void; startFloorFeed: () => void };
	const feed = (): Feed => h!.grid as unknown as Feed;
	const root = (): string => path.join(coordDir(), 'connectors');

	it('after a stopFloorFeed()/startFloorFeed() cycle, a request written into the connectors root is still drained', () => {
		expect(live(root())).toHaveLength(1);
		feed().stopFloorFeed();
		expect(live(root())).toHaveLength(0);
		feed().startFloorFeed();

		// Dropped AFTER the cycle, so armConnectors' own drain-on-arm cannot be what moves it: only a
		// live watcher's change event can.
		const reqDir = path.join(root(), 'probe', 'requests');
		fs.mkdirSync(reqDir, { recursive: true });
		fs.writeFileSync(path.join(reqDir, 'r1.json'), '{}');
		for (const w of live(root())) w.listener?.('rename', path.join('probe', 'requests', 'r1.json'));

		expect(fs.existsSync(path.join(reqDir, 'r1.json'))).toBe(false);
		expect(fs.existsSync(path.join(reqDir, '.done', 'r1.json'))).toBe(true);
	});

	it('re-arming an armed watcher is a no-op: repeated starts never stack a second connectors watcher', () => {
		const [w] = live(root());
		feed().startFloorFeed();
		feed().startFloorFeed();
		expect(live(root())).toEqual([w]);
		expect(field('connectorsWatcher')).toBe(w);
	});

	it('a start while the single re-arm is pending, then the timer firing, still leaves exactly one watcher', () => {
		live(root())[0]!.emit('error', eperm());
		const rearm = timeouts.filter((t) => t.ms === 2000);
		expect(rearm).toHaveLength(1);
		feed().startFloorFeed();
		const [w2] = live(root());
		expect(w2).toBeDefined();
		expect(field('connectorsWatcher')).toBe(w2);
		rearm[0]!.fn();
		expect(live(root())).toEqual([w2]);
	});
});
