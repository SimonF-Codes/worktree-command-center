import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import * as fs from 'fs';
import * as path from 'path';
import { SessionBridge, safeSessionEnv } from './session-bridge';
import { readClipboardText, writeClipboardText } from './clipboard';
import { removeWorktreeAndBranch, terminalSystemPrompt, folderSystemPrompt, worktreeSettingsPath, type WorktreeInfo, type CloseOutcome } from './worktree-manager';
import { loadRolePrompt } from './role-loader';
import { sessionRoleSlug, type SessionFact } from './role-library';
import { scrollIntentForKey, type ScrollIntent } from './scroll-keys';
import { attachDragSelect } from './drag-select';
import { FitThrottle } from './fit-throttle';
import { MIN_TERM_COLS, MIN_TERM_ROWS, type TileCellMetrics } from './bubble-layout';
import { OutputPacer, type OutputMode } from './output-pacer';
import { isUserInput } from './ready-queue';
import { activeTerminalPalette, activeTerminalFont, type TerminalPalette } from './theme-store';
import { ctrlClickActivator, openExternalUrl } from './links';
import { promptForConfirm } from '../ui/prompt-dialog';
import { stripAnsi } from './usage-parse';
import { ResumeProbe } from './resume-fallback';
import { looksDelivered } from './prompt-detect';
import type { StageTile } from './stage-tile';
import type { AttentionKind } from './attention';
import { NoticeGate } from './notice-gate';
import { identityFields, type SessionIdentity } from './lineage';
import { isolationInstruction, modeChip, sessionMode, writeGateEnv, canEscalate, DEFAULT_POLICY, type Mode, type TaskClass, type RungCeiling, type IsolationPolicy } from '../core/isolation';
import { claimsDirOf } from '../../pty-sidecar/claims-store.cjs';
import { loadWebglRenderer, type RendererFallback } from './webgl-renderer';
import { watchDir, describeWatchError } from './watch-dir';
import { clipboardIntent } from './clipboard-keys';

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** How long a released backlog waits so the keystroke that emptied the box lands first. Nothing
 *  to do with sendLine's 250/900ms Enter pair. */
const FLUSH_SETTLE_MS = 250;

/** How long after the ready-marker watcher dies before checking whether its worktree is gone (see
 *  armReadyWatcher). This gives a removal that is still in progress time to finish. */
const READY_WATCH_SETTLE_MS = 2000;

export interface TerminalTileOpts {
	tileId: number;
	repoName: string;
	repoPath: string;
	baseBranch: string;
	worktree: WorktreeInfo;
	/** FOLDER target: `worktree.worktreePath` is the user's real folder, not a worktree we made,
	 *  and `worktree.branch` is ''. Everything that would DELETE or COMMIT on our behalf is
	 *  skipped for these — see close() and the grid's parkAll/scanWorktrees. */
	folder?: boolean;
	sidecarPath: string;
	coordDir: string;
	/** config.json's `roleLibrary.path` — the vault folder holding the agents' role files.
	 *  Undefined (the default) means this tile uses the compiled-in system prompt. */
	roleLibraryPath?: string;
	/** Which role file this session runs on, by `role:` slug. Undefined — every ordinary
	 *  terminal — means the target decides it: `folder-terminal` or `worker-terminal`. Set only
	 *  when a caller is deliberately spawning some OTHER agent, e.g. the Agent Custodian from
	 *  the agent-instruction view. Persisted, so a restored session is still that agent. */
	roleSlug?: string;
	/** Where this session works, as decideIsolation (core/isolation.ts) answered at spawn. Absent in
	 *  records written before step 8 and for plain folder targets. A shared-readonly or scratch
	 *  session is ALSO `folder: true`: its directory is not a worktree we made, so close must never
	 *  remove it or delete a branch. Persisted, so a restored session keeps its mode. */
	isolation?: Mode;
	/** The isolation setting now (config.json `isolation`) — read by the write hook, so it is the
	 *  CURRENT setting on every start, not a value baked in at spawn. Not persisted. */
	isolationPolicy?: IsolationPolicy;
	/** The spawn's task class and rung ceiling, as decideIsolation saw them: what a
	 *  shared-readonly session's write hook needs to decide an escalation (FR-16). Persisted, so a
	 *  restored session escalates by the same rule. Absent (a record from before step 9) = never. */
	taskClass?: TaskClass;
	rungCeiling?: RungCeiling;
	/** Who this session is: minted once at spawn, read back from the record on every restore
	 *  (lineage.ts). Never derived from the tile id or the worktree path — see E6. */
	identity: SessionIdentity;
	sessionEnv?: () => Record<string, string>;
	onClosed: (tile: TerminalTile) => void;
	/** The × kept the branch or the worktree — what was kept and why, for the user. */
	onCloseKept?: (tile: TerminalTile, outcome: CloseOutcome) => void;
	onHide?: (tile: TerminalTile) => void;
	onLock?: (tile: TerminalTile) => void;
	onCenter?: (tile: TerminalTile) => void;
	onInput?: (tile: TerminalTile, data: string) => void;
	onEnter?: (tile: TerminalTile) => void;
	onFocusChange?: (tile: TerminalTile, focused: boolean) => void;
	onReady?: (tile: TerminalTile) => void;
	/** Fired when a resume found no conversation and the tile fell back to a fresh session.
	 *  Reported OUTSIDE the terminal — see startSession's fallback branch for why. */
	onFreshFallback?: (tile: TerminalTile) => void;
	/** Fired once if this session's claude reports transcript saving is off: closing it would lose
	 *  the conversation, --continue cannot bring it back. Reported outside the terminal, same reason. */
	onTranscriptOff?: (tile: TerminalTile) => void;
	resume?: boolean;
	bypassPermissions?: boolean;
	model?: string;
	effort?: string;
	name?: string;
	onRename?: (tile: TerminalTile, name: string) => void;
	onRequestRename?: (tile: TerminalTile, currentName: string) => void;
}

/** One embedded claude terminal (xterm) bound to a sidecar session + worktree. */
export class TerminalTile implements StageTile {
	private term: Terminal | null = null;
	private fit: FitAddon | null = null;
	private bridge: SessionBridge | null = null;
	private el: HTMLElement | null = null;
	private resizeObs: ResizeObserver | null = null;
	private fitThrottle: FitThrottle | null = null;
	private badgeEl: HTMLElement | null = null;
	private attnEl: HTMLElement | null = null;
	private queueEl: HTMLElement | null = null;
	/** Same gate as Kane's console (notice-gate.ts): a message typed into this session waits
	 *  while someone is typing into it, instead of landing inside their half-written line. */
	private gate = new NoticeGate({
		deliver: (text, kind) => {
			if (kind === 'immediate') { this.writeLine(text); return; }
			// Let the keystroke that emptied the box reach the TUI first — see god-console.ts.
			window.setTimeout(() => this.writeLine(text), FLUSH_SETTLE_MS);
		},
		onQueueChange: (n) => this.renderQueueBadge(n),
	});
	private lockBtnEl: HTMLButtonElement | null = null;
	private remoteBtnEl: HTMLButtonElement | null = null;
	private remoteOn = false;
	private centered = false;
	private readyWatcher: fs.FSWatcher | null = null;
	/** The pending READY_WATCH_SETTLE_MS check after the ready-marker watcher dies (armReadyWatcher).
	 *  Cleared by kill(), so it never runs for a tile that has been torn down. */
	private readyWatchSettleTimer: number | null = null;
	private nameEl: HTMLElement | null = null;
	private displayName: string;
	private pasting = false;
	private selected = false;
	private idle = false; // false = busy/starting; true once the session goes ready (refresh confirms only when busy)
	// When `idle` last became true. The memory panel ranks sessions by how long they have been
	// sitting there, and "idle" without a clock behind it can't answer that. Written only
	// through setIdle so the flag and its timestamp can never disagree.
	private idleSinceTs: number | null = null;
	// The last time a PERSON did something to this tile. Auto-close needs "left alone", and a
	// quiet session is not the same thing: idleSince only says when the turn ended.
	private touchedTs: number | null = null;
	private ended = false; // true once the claude process has exited and nothing is listening on the pty
	// Output pacing: only the CENTERED tile parses PTY output in true real time. Visible
	// satellites batch on a 300ms cadence and hidden/workspace-detached tiles on 2s —
	// several sessions streaming at once otherwise starve the renderer's event loop in
	// sub-250ms increments (measured as continuous heartbeat 'gap' stalls, 2026-07-22).
	private minimized = false;
	private detachedFromStage = false;
	private pacer = new OutputPacer(
		{
			write: (d, parsed) => { if (this.term) this.term.write(d, parsed); else parsed?.(); },
			nudge: () => this.nudgeRepaint(),
		},
		{ setInterval: (fn, ms) => window.setInterval(fn, ms), clearInterval: (id) => window.clearInterval(id) },
	);
	readonly isJournal = false;

	constructor(private opts: TerminalTileOpts) {
		// Folder targets have no branch, so "name · " with nothing after it would be the label.
		this.displayName = opts.name ?? (opts.folder ? opts.repoName : `${opts.repoName} · ${opts.worktree.branch}`);
	}

	get tileId(): number { return this.opts.tileId; }
	/** Stable across restarts, unlike tileId. */
	get sessionId(): string { return this.opts.identity.sessionId; }
	/** Identity plus lineage, as written. Readers go through lineage.ts readLineage. */
	get identity(): SessionIdentity { return this.opts.identity; }
	/** An explicit assign (V2 step 10, session-channel.ts) — checked by checkDelegation before it
	 *  gets here, and the only thing that ever moves a session to another parent. The sessionId is
	 *  never touched; the caller persists. */
	setParentSessionId(parentSessionId: string): void {
		this.opts.identity = { ...this.opts.identity, parentSessionId };
	}
	/** The role slug this session runs on (role-library sessionRoleSlug). For display only —
	 *  nothing checks it against what a parent may spawn until step 10. */
	get role(): string { return sessionRoleSlug(this.opts.roleSlug, this.opts.folder); }

	render(parent: HTMLElement): void {
		this.el = parent.createDiv({ cls: 'cos-term-tile' });
		const head = this.el.createDiv({ cls: 'cos-term-head' });
		this.badgeEl = head.createSpan({ cls: 'cos-term-badge' });
		this.attnEl = head.createSpan({ cls: 'cos-term-attn' });
		this.attnEl.style.display = 'none';
		// Out-of-band "N waiting" badge for messages held back while someone types here.
		this.queueEl = head.createSpan({ cls: 'cos-notice-queue' });
		this.queueEl.style.display = 'none';
		this.queueEl.addEventListener('click', (e) => { e.stopPropagation(); this.gate.flushNow(); });
		this.nameEl = head.createSpan({ cls: 'cos-term-name', text: this.displayName, attr: { title: 'Double-click to rename' } });
		this.nameEl.addEventListener('dblclick', (e) => { e.stopPropagation(); this.opts.onRequestRename?.(this, this.displayName); });
		// The mode chip (wt · ro · rw🔒 · scr). Text and variant both come from modeChip — the chip
		// never re-derives its look from its text. A plain folder target has no mode, so no chip.
		const mode = sessionMode(this.opts.isolation, this.opts.folder);
		if (mode) {
			const chip = modeChip(mode);
			head.createSpan({ cls: 'cos-mode-chip', text: chip.text, attr: { 'data-variant': chip.variant, title: chip.title } });
		}
		// Right-clustered controls: remote, lock, minimize (hide), close.
		const btns = head.createDiv({ cls: 'cos-term-head-btns' });
		const refreshBtn = btns.createEl('button', { text: '⟳', cls: 'cos-term-refresh', attr: { title: 'Refresh — reload this session with --continue (keeps its conversation, same position)' } });
		refreshBtn.addEventListener('click', (e) => { e.stopPropagation(); void this.refresh(); });
		this.remoteBtnEl = btns.createEl('button', { text: '📱', cls: 'cos-term-remote', attr: { title: 'Remote control via the Claude phone app — view + approve this session from your phone. (While on, this terminal asks permission instead of auto-running.)' } });
		this.remoteBtnEl.addEventListener('click', (e) => { e.stopPropagation(); this.toggleRemoteControl(); });
		this.lockBtnEl = btns.createEl('button', { text: '🔒', cls: 'cos-term-lock', attr: { title: 'Lock to center (Alt+L) — stays centered until you switch to another terminal' } });
		this.lockBtnEl.addEventListener('click', (e) => { e.stopPropagation(); this.opts.onLock?.(this); });
		const hide = btns.createEl('button', { text: '–', cls: 'cos-term-hide', attr: { title: 'Hide — keeps the session running; resurface from Coordination' } });
		hide.addEventListener('click', (e) => { e.stopPropagation(); this.opts.onHide?.(this); });
		const close = btns.createEl('button', { text: '×', attr: { title: this.opts.folder
			? 'Close — ends this session. The folder and its files are left alone.'
			: 'Close — deletes this worktree + its branch' } });
		close.addEventListener('click', (e) => { e.stopPropagation(); void this.close(); });
		// Click anywhere in the tile (header or terminal body, except the × button) centers it.
		this.el.addEventListener('click', () => this.opts.onCenter?.(this));

		const body = this.el.createDiv({ cls: 'cos-term-body' });
		// New-TUI mouse reporting sends clicks straight to Claude (selecting whatever's under the
		// cursor). Gate that on focus: a press on an UNcentered tile only FOCUSES it — swallow the
		// whole press/release/click in the capture phase (before xterm's own mouse handlers) so it
		// can't also select an option. Once centered, clicks pass through to Claude untouched.
		// Scoped to the terminal body so the header buttons (lock/hide/close) still work unfocused.
		let swallowingClick = false;
		body.addEventListener('mousedown', (e) => {
			// Ctrl/Cmd+click is a link-open gesture — never swallow it, so it reaches xterm's link
			// handler (opens the URL) regardless of which tile is focused.
			swallowingClick = !this.centered && !(e.ctrlKey || e.metaKey);
			if (!swallowingClick) return;
			e.preventDefault(); e.stopImmediatePropagation();
			this.opts.onCenter?.(this);
		}, true);
		body.addEventListener('mouseup', (e) => { if (swallowingClick) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
		body.addEventListener('click', (e) => { if (swallowingClick) { e.preventDefault(); e.stopImmediatePropagation(); swallowingClick = false; } }, true);
		this.term = new Terminal({ fontSize: 12, convertEol: false, cursorBlink: false, scrollback: 5000, theme: activeTerminalPalette(), ...activeTerminalFont(),
			// OSC 8 terminal hyperlinks (the new Claude TUI emits links this way) — open them in the
			// real browser on Ctrl/Cmd+click. WITHOUT this, xterm's OscLinkProvider falls back to its
			// built-in "Do you want to navigate… could be dangerous" confirm instead of opening.
			linkHandler: { activate: (e, uri) => { if ((e.ctrlKey || e.metaKey) && !this.tuiOwnsMouse()) openExternalUrl(uri); } },
		});
		this.fit = new FitAddon();
		this.term.loadAddon(this.fit);
		this.term.open(body);
		// GPU-accelerated rendering: the DOM renderer chokes with many tiles. Must load after
		// open(); on WebGL context loss (too many contexts / driver reset) the addon is disposed —
		// xterm then falls back to the DOM renderer for this tile only — and the tile redraws and
		// says so (webgl-renderer.ts), rather than sitting blank.
		const term = this.term;
		loadWebglRenderer(() => new WebglAddon(), (gl) => term.loadAddon(gl), (why) => this.noteDomRenderer(why));
		// Ctrl/Cmd+click a URL (e.g. http://localhost:5173) to open it in the real browser —
		// unless the TUI owns the mouse (it opens clicked links itself; see tuiOwnsMouse).
		this.term.loadAddon(new WebLinksAddon(ctrlClickActivator(openExternalUrl, () => this.tuiOwnsMouse())));
		// Ctrl/Cmd+C copies the selection if there is one (otherwise ^C falls through as an
		// interrupt to Claude); Ctrl/Cmd+V pastes from the clipboard (xterm would otherwise
		// send a literal ^V); Shift+Page/Arrow/Home/End scroll the scrollback. Everything else
		// (plain nav keys included) passes through to Claude untouched.
		this.term.attachCustomKeyEventHandler((e) => {
			if (e.type !== 'keydown') return true;
			// Which modifier is the clipboard key depends on the platform (Cmd on a Mac, where
			// Ctrl+C is always the interrupt and Ctrl+V is Claude's image paste) — see clipboard-keys.ts.
			const clip = clipboardIntent(e, process.platform, !!this.term?.hasSelection());
			if (clip === 'copy') {
				e.preventDefault(); // copy instead of sending ^C (SIGINT)
				const sel = this.term?.getSelection();
				if (sel) this.writeClipboard(sel);
				this.term?.clearSelection();
				return false;
			}
			if (clip === 'paste') {
				e.preventDefault(); // suppress the browser's own paste so we don't double-paste
				this.pasteFromClipboard();
				return false;
			}
			const intent = scrollIntentForKey(e);
			if (!intent) return true;
			// New flicker-free TUI keeps the conversation in the ALTERNATE screen buffer, so there is
			// no xterm scrollback to move — translate our Shift+nav into Claude's own native scroll
			// keys (PgUp/PgDn, Ctrl+Home/End) and send them down the PTY. In the classic normal-buffer
			// TUI we still own the scrollback, so scroll xterm directly.
			if (this.term?.buffer.active.type === 'alternate') { this.sendScrollKey(intent); return false; }
			this.applyScroll(intent);
			return false;
		});
		// Right-click: copy the selection if there is one, otherwise paste — but when the TUI
		// owns the mouse (claude v2.1.227+ enables tracking and pastes on right-click ITSELF),
		// stand down or the clipboard lands twice.
		body.addEventListener('contextmenu', (e) => {
			e.preventDefault();
			if (this.term?.hasSelection()) {
				const sel = this.term.getSelection();
				if (sel) this.writeClipboard(sel);
				this.term.clearSelection();
			} else if (!this.tuiOwnsMouse()) {
				this.pasteFromClipboard();
			}
		});
		// Paste is owned solely by our handlers (Ctrl+V keydown + the right-click above). Swallow
		// xterm's native paste in the capture phase so a right-click doesn't paste TWICE: the Ctrl+V
		// keydown path already preventDefaults the native paste; right-click did not, hence the double.
		body.addEventListener('paste', (e) => { e.preventDefault(); e.stopImmediatePropagation(); }, true);
		// Plain drag selects text even while Claude's TUI tracks the mouse (clicks still reach
		// the TUI, so menu options stay clickable). Without this, selecting required the
		// undiscoverable Shift+drag. Attached after the focus-guard above so a press on an
		// UNcentered tile still only focuses it.
		attachDragSelect(body, {
			tuiOwnsMouse: () => this.tuiOwnsMouse(),
			clearSelection: () => this.term?.clearSelection(),
		});
		this.fitThrottle = new FitThrottle({
			// Only resize the PTY when this tile is CENTERED. Resizing on every bubble/center makes
			// ConPTY re-emit the screen (xterm appends it → the same message duplicated N times).
			// So satellites/uncentered tiles keep their size (no resize, no re-emit); the centered
			// tile fits once (deduped), re-fitting only if the centered size truly changes (window
			// resize / satellite count). Clamp to ≥80 cols so output is never wrapped tiny.
			propose: () => (this.centered ? this.fit?.proposeDimensions() ?? null : null),
			apply: (cols, rows) => { this.term?.resize(cols, rows); this.bridge?.resize(cols, rows); },
			minCols: MIN_TERM_COLS,
			minRows: MIN_TERM_ROWS,
		});
		this.fitSoon();

		this.term.onData((d) => {
			// The pty is dead (claude exited) — nothing is listening, so forwarding keystrokes would
			// silently vanish. Instead, any real keystroke revives the session in place (--continue,
			// falling back to fresh if there's no conversation to resume), matching what ⟳ does.
			// Gated on isUserInput for the same reason as the idle flag below: xterm answers Claude's
			// focus reporting on this channel, and the focus/blur WE cause by centering a tile must
			// not revive a dead session with nobody at the keyboard.
			if (this.ended && isUserInput(d)) { this.ended = false; this.term?.reset(); this.startSession(true, true); return; }
			this.bridge?.write(d); // always forwarded — Claude asked for these reports
			// Track the input box AFTER forwarding, so a message released by this very keystroke
			// (their Enter) reaches the PTY behind it, never in front of it.
			this.gate.input(d, this.pasting);
			if (this.pasting || isUserInput(d)) this.touch();
			if (this.pasting) return; // pasted content (incl. its newlines) is NOT a submit
			// Only a HUMAN keystroke means "this session is being worked on". xterm answers
			// Claude's focus reporting (DECSET 1004) on the same channel, so the focus/blur
			// WE cause by centering a tile would otherwise clear its idle flag and bounce the
			// spotlight to the next tile — forever, with nobody at the keyboard (2026-07-28).
			if (!isUserInput(d)) return;
			if (d.includes('\r')) { this.setIdle(false); this.opts.onEnter?.(this); }
			else this.opts.onInput?.(this, d);
		});
		// If resuming, also enable the fallback: a --continue that finds no conversation
		// (worktree recreated, transcript gone) should land you on a fresh session, never a
		// raw "[session ended]" dead end on the very first thing this tile ever does.
		const resuming = this.opts.resume ?? false;
		this.startSession(resuming, resuming);

		this.el.addEventListener('focusin', () => this.opts.onFocusChange?.(this, true));
		this.el.addEventListener('focusout', () => this.opts.onFocusChange?.(this, false));

		this.resizeObs = new ResizeObserver(() => this.fitSoon());
		this.resizeObs.observe(body);

		this.armReadyWatcher();

		// Tiles render uncentered: start on the satellite cadence until setCentered says otherwise.
		this.updateSuspension();
	}

	/** Watch for the Claude-hook "ready" marker in this worktree. Null if the worktree is gone or
	 *  watching is unsupported (watchDir). */
	private armReadyWatcher(): void {
		const dir = this.opts.worktree.worktreePath;
		this.readyWatcher = watchDir(dir, {}, (_evt, file) => {
			if (file === '.cos-ready') {
				try { fs.unlinkSync(path.join(this.opts.worktree.worktreePath, '.cos-ready')); } catch { /* ignore */ }
				this.setIdle(true);
				this.gate.ready();   // bound draft-tracker drift to one turn (see notice-gate.ts)
				this.opts.onReady?.(this);
			}
		}, (err, w) => {
			if (this.readyWatcher === w) this.readyWatcher = null;
			// Prune and move-repo remove or relocate this worktree by design, and that is how this
			// watcher normally dies, often along with the tile. That path stays quiet. Check only
			// after READY_WATCH_SETTLE_MS: on Windows the error fires while the removal is still in
			// progress. Warn only if the worktree is still there, which means the watcher died for
			// some other reason and the tile has lost its turn-end signal.
			if (this.readyWatchSettleTimer !== null) window.clearTimeout(this.readyWatchSettleTimer);
			this.readyWatchSettleTimer = window.setTimeout(() => {
				this.readyWatchSettleTimer = null;
				if (!fs.existsSync(dir)) return;
				console.warn(`[tile] ${this.name}: ready-marker watcher on ${dir} stopped (${describeWatchError(err)}); this tile no longer sees turns end`);
			}, READY_WATCH_SETTLE_MS);
		});
	}

	/** The WebGL renderer is not drawing this tile (webgl-renderer.ts): redraw with the DOM one and
	 *  mark the header, so a fallback is something you can see rather than a blank well. */
	private noteDomRenderer(why: RendererFallback): void {
		this.el?.toggleClass('cos-term-dom-renderer', true);
		this.el?.setAttribute('data-renderer', `dom (${why === 'context-lost' ? 'WebGL context lost' : 'WebGL unavailable'})`);
		console.warn(`[tile] ${this.name}: WebGL ${why} — drawing with the DOM renderer`);
		const t = this.term;
		if (t) { try { t.refresh(0, t.rows - 1); } catch { /* disposed terminal */ } }
	}

	/** Position/size the tile (absolute, in stage coords). Refits the terminal after the move. */
	setRect(r: { x: number; y: number; w: number; h: number }): void {
		if (!this.el) return;
		this.el.style.left = `${r.x}px`;
		this.el.style.top = `${r.y}px`;
		this.el.style.width = `${r.w}px`;
		this.el.style.height = `${r.h}px`;
		this.fitSoon();
		// A satellite's PTY isn't refit to its (smaller) box, so its xterm can be taller than the
		// tile. Keep the LATEST line in view — paired with the bottom-anchored satellite body CSS,
		// the newest output stays visible instead of the top of the buffer showing. The centered
		// tile is left alone so its scrollback can be scrolled freely.
		if (!this.centered) this.term?.scrollToBottom();
	}

	/** Show/hide the Alt-overlay shortcut key on this tile. */
	setBadge(label: string | null): void {
		if (!this.badgeEl) return;
		this.badgeEl.setText(label ?? '');
		this.badgeEl.style.display = label ? 'inline-block' : 'none';
	}

	/** Show a distinct persistent marker in the header when this tile needs the user:
	 *  ⏳ needs input · 🆘 needs help · ✓ done. Cleared (hidden) while it's still working. */
	setAttention(kind: AttentionKind | null): void {
		if (!this.attnEl) return;
		const M: Record<AttentionKind, { icon: string; title: string }> = {
			input: { icon: '⏳', title: 'Waiting for you — a prompt or menu needs an answer' },
			help: { icon: '🆘', title: 'Needs help — this session looks stuck or errored' },
			done: { icon: '✓', title: 'Done — finished its turn and idle' },
		};
		if (!kind) { this.attnEl.style.display = 'none'; this.attnEl.className = 'cos-term-attn'; return; }
		const m = M[kind];
		this.attnEl.setText(m.icon);
		this.attnEl.setAttribute('title', m.title);
		this.attnEl.className = `cos-term-attn attn-${kind}`;
		this.attnEl.style.display = 'inline-block';
	}

	setCentered(on: boolean): void {
		this.centered = on;
		this.el?.toggleClass('centered', on);
		this.updateSuspension(); // centered = live output; satellites batch (300ms)
		if (on) this.fitSoon(); // fit the PTY to the centered size (after the size animation settles)
		else this.term?.scrollToBottom(); // leaving center: snap the (un-refit) satellite to its latest line
	}

	/** Reflect this tile's individual-lock state (gold ring + lit lock button). */
	setLocked(on: boolean): void {
		this.el?.toggleClass('cos-term-lockon', on);
		this.lockBtnEl?.toggleClass('on', on);
	}

	/** Dim this tile when it doesn't match the search filter. */
	setDimmed(on: boolean): void {
		this.el?.toggleClass('cos-term-dim', on);
	}

	get isRemoteOn(): boolean { return this.remoteOn; }

	/** Toggle Claude Code remote-control for this session by sending `/remote-control` to it —
	 *  links it to the Claude phone app (view + approve there). It's a toggle command, so we
	 *  flip our own indicator to match. */
	toggleRemoteControl(): void {
		this.sendLine('/remote-control');
		this.remoteOn = !this.remoteOn;
		this.remoteBtnEl?.toggleClass('on', this.remoteOn);
		this.el?.toggleClass('cos-term-remoteon', this.remoteOn);
	}

	/** Detach/re-attach the tile from the visible stage WITHOUT touching the session.
	 *  Hidden tiles keep their claude process + xterm buffer alive in the background. */
	setHidden(on: boolean): void {
		if (!this.el) return;
		this.el.style.display = on ? 'none' : '';
		this.minimized = on;
		this.updateSuspension();
		if (!on) this.fitSoon(); // re-show: the term was display:none, so refit to the stage
	}

	/** Workspace switched away/back: the stage DOM is detached but the session keeps running.
	 *  Suspends live xterm parsing exactly like minimize does. */
	setDetached(on: boolean): void {
		this.detachedFromStage = on;
		this.updateSuspension();
	}

	private outputMode(): OutputMode {
		if (this.minimized || this.detachedFromStage) return 'suspended';
		return this.centered ? 'live' : 'visible';
	}

	/** Re-pace output on state edges only (output-pacer.ts): entering 'live' (centered) drains
	 *  immediately so the reveal shows the current screen; batching modes install their cadence. */
	private updateSuspension(): void {
		this.pacer.setMode(this.outputMode());
	}

	/** Bounce the PTY one row and back: each real resize makes ConPTY re-emit the full screen,
	 *  restoring an accurate display after dropped output. Only the pacer's cadence flush and mode
	 *  boundaries call it — never a read. */
	private nudgeRepaint(): void {
		const t = this.term;
		if (!t || !this.bridge) return;
		const { cols, rows } = t;
		this.bridge.resize(cols, rows + 1);
		window.setTimeout(() => this.bridge?.resize(cols, rows), 50);
	}

	/** Route session output to xterm — or, in a batching mode, into the pending buffer. */
	private writeOut(d: string): void {
		this.pacer.write(d);
	}

	/** Re-tint the terminal well live (theme switch — see theme-store). Font weight and the
	 *  contrast floor travel with the palette: light wells need both to read well. */
	setTerminalPalette(p: TerminalPalette): void {
		if (!this.term) return;
		this.term.options.theme = p;
		const f = activeTerminalFont();
		this.term.options.fontWeight = f.fontWeight as never;
		this.term.options.fontWeightBold = f.fontWeightBold as never;
		this.term.options.minimumContrastRatio = f.minimumContrastRatio;
	}

	/** Give this terminal keyboard focus so typing goes here. */
	focus(): void {
		this.term?.focus();
	}

	/** Drop keyboard focus so stray keystrokes can't land on a non-centered tile. */
	blur(): void {
		this.term?.blur();
	}

	/** Type a line into the session (text + Enter) — used by the chat broadcast/relay and by an
	 *  overseer-spawned terminal's initial task.
	 *
	 *  Gated: if someone has unsubmitted text in THIS terminal's input box, the line waits (the
	 *  header shows "N waiting") instead of being typed into the middle of their sentence and
	 *  submitted with it. An empty box behaves exactly as it always did. */
	sendLine(text: string): void {
		this.gate.notify(text);
	}

	/** True while this terminal's input box appears to hold unsubmitted typing. deliverLine uses
	 *  it to refuse rather than type over someone. */
	get isDrafting(): boolean { return this.gate.drafting; }
	/** Messages waiting for the box to empty before they are typed in (notice-gate.ts). */
	get queuedMessages(): number { return this.gate.queued; }

	/** Show/hide the "N waiting" badge in this tile's header. */
	private renderQueueBadge(n: number): void {
		const el = this.queueEl;
		if (!el) return;
		el.style.display = n > 0 ? '' : 'none';
		if (n === 0) return;
		el.setText(`⏳ ${n} waiting`);
		el.setAttr('title', `${n} message${n === 1 ? '' : 's'} waiting for ${this.displayName} — press Enter or clear the line (Esc / Ctrl+U) and ${n === 1 ? 'it' : 'they'} will be delivered. Click to deliver now (into whatever is in the box).`);
	}

	/** The actual injection. Only the gate calls this. */
	private writeLine(text: string): void {
		this.bridge?.write(text);
		// Submit Enter as a SEPARATE write on a later tick. Bundling "text\r" into one PTY
		// write makes Claude's input treat the trailing \r as a pasted newline — it lands in
		// the box but does NOT submit, so the message sits there unsent. A standalone \r after
		// the text registers as a real Enter (the same reason the Approve button's lone
		// sendKeys("\r") submits a prompt). The delay forces a separate PTY read so ConPTY
		// can't coalesce the two writes back into one chunk.
		// 250ms: the 2026-07 Claude TUI widened its paste-coalescing window — a \r landing
		// ~40ms after the text now reads as a pasted newline (sits in the box, unsent).
		window.setTimeout(() => this.bridge?.write('\r'), 250);
		// Belt-and-braces second Enter: on a FRESH session the TUI can still be booting (or a
		// long task string still coalescing) when the first \r lands, leaving the message in
		// the box (Kane spawn, 2026-07-24). If the first Enter submitted, this one lands on an
		// empty input box and is a no-op.
		window.setTimeout(() => this.bridge?.write('\r'), 900);
	}

	/** Like sendLine, but VERIFIES the text actually landed on screen instead of firing and
	 *  hoping — the single seam both `tell` doors route through (terminals-grid.ts
	 *  deliverTellQueued), so Kane's own `cos-coord tell` (which blocks on it) and the connector
	 *  channel's `tell` (`handleConnectorRequest`, whose receipt now waits on the same result)
	 *  are both told whether delivery actually worked, not just that it was attempted.
	 *  `clearFirst` sends Ctrl+U before typing, to wipe out whatever a previous failed retry may
	 *  have left sitting in the input box unsubmitted.
	 *
	 *  Trust boundary: this confirms the text reached the screen SOMEWHERE (input box or
	 *  submitted transcript), not that it was specifically submitted — recentOutput() can't
	 *  cheaply tell those apart. That's fine for the one failure this exists to catch (a
	 *  compacting/booting/otherwise-unresponsive TUI that swallows keystrokes and shows no
	 *  trace of them at all); it does not further prove the message was ACTED on, same as
	 *  the sendLine dance it replaces never did either. */
	async deliverLine(text: string, clearFirst = false): Promise<boolean> {
		// Someone is typing in here. Do not type over them, and do NOT clear the box either --
		// `clearFirst` would wipe their draft outright. Report "not delivered" so the caller's
		// retry loop comes back in a few seconds; if the window runs out, the tell is reported
		// as undelivered, which is the truth. Queuing it instead would be wrong here: this path
		// exists to tell the sender whether the message actually landed.
		if (this.gate.drafting) return false;
		if (clearFirst) this.bridge?.write('\x15'); // Ctrl+U: clear a stale unsubmitted retry
		this.bridge?.write(text);
		await delay(250);
		this.bridge?.write('\r'); // see sendLine's comment: a separate write, not bundled with the text
		await delay(650); // 250 + 650 = 900, matching sendLine's belt-and-braces second Enter
		this.bridge?.write('\r');
		await delay(500); // let the TUI redraw before reading the screen
		// A batching tile holds its output back for up to 2s (suspended) and xterm parses what it
		// is given asynchronously, so drain AND wait for the parse — reading the buffer straight
		// away missed the echo about a third of the time on a suspended tile and sent a retry
		// that typed the message a second time. Bounded: a write callback on a terminal disposed
		// mid-wait never fires, and this must not hang the caller's retry loop on it.
		await Promise.race([this.pacer.settled(), delay(1000)]);
		return looksDelivered(this.recentOutput(), text);
	}

	/** True once the underlying claude process has exited — deliverLine's retry loop uses this
	 *  to give up immediately on a session that plainly isn't coming back, instead of burning
	 *  its whole retry window on it. */
	get isEnded(): boolean { return this.ended; }

	/** Send raw keystrokes verbatim (no auto-Enter) — used to answer prompts from the
	 *  chat (Approve = Enter "\r", Deny = Escape "\x1b"). */
	sendKeys(raw: string): void {
		this.touch(); // someone answered this session from the chat — it is not left alone
		this.bridge?.write(raw);
	}

	/** Return the last ≤20 non-blank lines visible in the scrollback buffer — the screen every
	 *  state reader on the floor goes by: the spotlight and attention ticks (~1s), the phone feed
	 *  (2s), the floor snapshots, auto-close, watches, the chat room, and deliverLine's check.
	 *  Pending batched output is handed to xterm first (never with a repaint nudge — see
	 *  OutputPacer.read), so a hidden tile is not read a whole cadence stale. xterm parses
	 *  asynchronously, so bytes drained by this very call show up on the next read; a caller
	 *  that needs them now awaits `pacer.settled()` first, as deliverLine does. */
	recentOutput(): string {
		return this.pacer.read(() => this.readScreen());
	}

	private readScreen(): string {
		const t = this.term;
		if (!t) return '';
		const buf = t.buffer.active;
		const lines: string[] = [];
		for (let i = buf.length - 1; i >= 0 && lines.length < 20; i--) {
			const row = buf.getLine(i);
			if (!row) continue;
			const text = row.translateToString(true).trimEnd();
			if (text.length > 0) lines.unshift(text);
		}
		return lines.join('\n');
	}

	/** px per character cell, plus the part of the tile box that is NOT character cells, read from
	 *  the LIVE terminal. The stage layout needs this to reason in columns and rows: cell size
	 *  moves with the font size and the display DPI, so a layout built on pixel constants is
	 *  correct on one screen and wrong on the next — which is the bug adaptive layout exists to
	 *  fix, so it must not be rebuilt on a pixel constant here.
	 *
	 *  The chrome is derived from what the fit addon says currently fits rather than from the CSS,
	 *  so cellsInTile() predicts the same cols/rows the addon would propose for a tile of that size —
	 *  header, borders, padding and xterm's own scrollbar gutter are all inside the difference. */
	cellMetrics(): TileCellMetrics | null {
		const core = (this.term as unknown as { _core?: { _renderService?: { dimensions?: { css?: { cell?: { width: number; height: number } } } } } } | null)?._core;
		const cell = core?._renderService?.dimensions?.css?.cell;
		// A hidden tile (display:none) measures 0 and would under-report the chrome — skip it and let
		// the grid ask the next tile.
		if (!this.el || this.el.offsetWidth <= 0 || this.el.offsetHeight <= 0) return null;
		if (!cell || !(cell.width > 0) || !(cell.height > 0)) return null;
		const fitted = this.fit?.proposeDimensions();
		if (!fitted) return null;   // not laid out yet — the caller falls back to the defaults
		return {
			cw: cell.width,
			ch: cell.height,
			chromeW: Math.max(0, this.el.offsetWidth - fitted.cols * cell.width),
			chromeH: Math.max(0, this.el.offsetHeight - fitted.rows * cell.height),
		};
	}

	/** This terminal's display name (matches COS_TERMINAL_NAME used by cos-coord chat). */
	get name(): string {
		return this.displayName;
	}

	/** Single writer for the idle flag, so its timestamp stays in step. Re-entering idle while
	 *  already idle does NOT restart the clock — a session that has sat untouched for four hours
	 *  should say four hours, not reset every time a hook marker lands. */
	private setIdle(v: boolean): void {
		if (v && !this.idle) this.idleSinceTs = Date.now();
		if (!v) this.idleSinceTs = null;
		this.idle = v;
	}

	/** Mid-response. Closing one of these loses the turn; closing an idle one loses nothing. */
	get isBusy(): boolean { return !this.idle; }
	/** When this session last went idle, or null while it is working. */
	get idleSince(): number | null { return this.idleSinceTs; }
	/** When a person last typed into, answered, centered or resurfaced this tile; null if never. */
	get touchedAt(): number | null { return this.touchedTs; }
	/** Record that a person interacted with this tile. The grid calls it for the ways in that
	 *  are not keystrokes — a click to center, Alt+arrow onto it, a lock, a resurface. */
	touch(): void { this.touchedTs = Date.now(); }
	/** Pid of this session's sidecar — the root of the process subtree it is accountable for. */
	get sidecarPid(): number | null { return this.bridge?.pid ?? null; }

	get worktreePath(): string { return this.opts.worktree.worktreePath; }
	get branch(): string { return this.opts.worktree.branch; }
	/** True for a plain-folder target — the grid uses this to skip git-only bookkeeping. */
	get isFolder(): boolean { return this.opts.folder === true; }
	/** The isolation mode decided at spawn (core/isolation.ts), when one was. */
	get isolation(): Mode | undefined { return this.opts.isolation; }
	get baseBranch(): string { return this.opts.baseBranch; }
	get repoName(): string { return this.opts.repoName; }

	/** Toggle the room-selection highlight. */
	setSelected(on: boolean): void {
		this.selected = on;
		this.el?.toggleClass('cos-term-selected', on);
	}

	get isSelected(): boolean {
		return this.selected;
	}

	/** Scroll this terminal's scrollback buffer per a keyboard scroll intent. */
	private applyScroll(intent: ScrollIntent): void {
		const t = this.term;
		if (!t) return;
		if (intent.kind === 'lines') t.scrollLines(intent.amount);
		else if (intent.kind === 'pages') t.scrollPages(intent.amount);
		else if (intent.kind === 'top') t.scrollToTop();
		else t.scrollToBottom();
	}

	/** Alternate-screen (flicker-free) TUI: there's no xterm scrollback, so map a scroll intent to
	 *  Claude's native scroll keys and send them down the PTY — PgUp/PgDn for up/down, Ctrl+Home /
	 *  Ctrl+End for top/bottom (Claude's defaults: scroll:pageUp/Down, scroll:top/bottom). */
	private sendScrollKey(intent: ScrollIntent): void {
		let seq: string;
		if (intent.kind === 'top') seq = '\x1b[1;5H';                 // Ctrl+Home -> scroll to top
		else if (intent.kind === 'bottom') seq = '\x1b[1;5F';         // Ctrl+End  -> scroll to bottom
		else if (intent.kind === 'pages') seq = intent.amount < 0 ? '\x1b[5~' : '\x1b[6~';  // PgUp / PgDn
		// Line scroll (Shift+Up/Down): one SGR mouse-wheel tick = scroll:lineUp/Down, which moves
		// CLAUDE_CODE_SCROLL_SPEED (default 3) lines — matching the old 3-line xterm scroll, not a page.
		else seq = intent.amount < 0 ? '\x1b[<64;1;1M' : '\x1b[<65;1;1M';  // wheel up / down
		this.bridge?.write(seq);
	}

	/** Does the running TUI track the mouse (DECSET 1000/1002/1003)? If so it receives our
	 *  clicks and handles paste/links itself — WCC's own handlers must yield, or every
	 *  action fires twice. A dead session or plain shell tracks nothing, and our handlers
	 *  take over again. */
	private tuiOwnsMouse(): boolean {
		return (this.term?.modes.mouseTrackingMode ?? 'none') !== 'none';
	}

	/** Paste clipboard text into the terminal (honors bracketed-paste via term.paste). */
	private pasteFromClipboard(): void {
		void readClipboardText().then((txt) => this.pasteText(txt));
	}

	/** Paste text without it counting as Enter, and mark the input box non-empty. */
	private pasteText(text: string): void {
		const t = this.term;
		if (!t || !text) return;
		this.pasting = true;
		try { t.paste(text); } finally { this.pasting = false; }
		// Pasted content fills the box → engage the typing-hold so a finishing terminal
		// can't steal the center while you review/edit it. Newlines → spaces so the
		// length bump never reads as a submit.
		this.opts.onInput?.(this, text.replace(/[\r\n]+/g, ' '));
	}

	/** Copy text to the clipboard (used by right-click when there's a selection). */
	private writeClipboard(text: string): void {
		writeClipboardText(text);
	}

	/** Write this session's awareness context to a file (outside the worktree, so it
	 *  never dirties it) and return its path for --append-system-prompt-file. */
	private writeContextFile(): string | null {
		try {
			const dir = path.join(path.dirname(this.opts.sidecarPath), 'contexts');
			fs.mkdirSync(dir, { recursive: true });
			const file = path.join(dir, `tile-${this.opts.tileId}.md`);
			fs.writeFileSync(file, this.sessionPrompt(), 'utf8');
			return file;
		} catch {
			return null;
		}
	}

	/** This session's appended system prompt: the vault's role file when one is configured and
	 *  loadable, else the compiled builder unchanged. The facts handed to a role file are exactly
	 *  the values those builders interpolate — a role file is given nothing the built-in prompt
	 *  did not already carry. */
	private sessionPrompt(): string {
		const wt = this.opts.worktree;
		const isolation = isolationInstruction(this.opts.isolation, { escalates: canEscalate(this.opts.isolationPolicy ?? DEFAULT_POLICY, this.opts.rungCeiling, this.opts.taskClass) });
		const facts: SessionFact[] = this.opts.folder
			? [{ label: 'folder', value: this.opts.repoName }, { label: 'working directory', value: wt.worktreePath }]
			: [{ label: 'repo', value: this.opts.repoName }, { label: 'branch', value: wt.branch }, { label: 'worktree', value: wt.worktreePath }];
		if (isolation) facts.push({ label: 'isolation', value: isolation });
		const slug = sessionRoleSlug(this.opts.roleSlug, this.opts.folder);
		const builtIn = (): string => {
			const base = this.opts.folder
				? folderSystemPrompt(this.opts.repoName, wt.worktreePath)
				: terminalSystemPrompt(this.opts.repoName, wt.branch, wt.worktreePath);
			// The folder prompt says every edit lands on the real files; a ro/scr session must hear
			// the narrower rule last, so it is the one that sticks.
			return isolation ? `${base}\n\nIsolation mode: ${isolation}` : base;
		};
		return loadRolePrompt(this.opts.roleLibraryPath, slug, facts) ?? builtIn();
	}

	/** Set the tile's display name (persisted via onRename). */
	setName(name: string): void {
		this.displayName = name;
		this.nameEl?.setText(name);
		this.opts.onRename?.(this, name);
	}

	/** Serializable record for persistence. */
	sessionRecord(): { worktreePath: string; branch: string; repoName: string; repoPath: string; baseBranch: string; name: string; folder?: boolean; model?: string; effort?: string; roleSlug?: string; isolation?: Mode; taskClass?: TaskClass; rungCeiling?: RungCeiling } & SessionIdentity {
		return {
			...identityFields(this.opts.identity),
			worktreePath: this.opts.worktree.worktreePath,
			branch: this.opts.worktree.branch,
			repoName: this.opts.repoName,
			repoPath: this.opts.repoPath,
			baseBranch: this.opts.baseBranch,
			name: this.displayName,
			...(this.opts.folder ? { folder: true } : {}),
			...(this.opts.model ? { model: this.opts.model } : {}),
			...(this.opts.effort ? { effort: this.opts.effort } : {}),
			// Without this a restored Custodian would come back as an ordinary folder terminal —
			// same transcript, different instructions, and nothing on screen saying so.
			...(this.opts.roleSlug ? { roleSlug: this.opts.roleSlug } : {}),
			...(this.opts.isolation ? { isolation: this.opts.isolation } : {}),
			...(this.opts.taskClass ? { taskClass: this.opts.taskClass } : {}),
			...(this.opts.rungCeiling ? { rungCeiling: this.opts.rungCeiling } : {}),
		};
	}

	/** The checkout this session's write gate (and any lease it takes) is about: its own worktree,
	 *  or — for a shared or scratch session — the target's checkout. */
	get gateCheckout(): string {
		return this.opts.isolation && this.opts.isolation !== 'worktree' ? this.opts.repoPath : this.opts.worktree.worktreePath;
	}

	/** Coalesce resize bursts into a single fit + pty-resize (see FitThrottle). */
	private fitSoon(): void {
		this.fitThrottle?.schedule();
	}

	/** Tear down the session + DOM WITHOUT touching the worktree (used on page switch). */
	kill(): void {
		this.pacer.dispose();
		this.readyWatcher?.close();
		this.readyWatcher = null;
		if (this.readyWatchSettleTimer !== null) { window.clearTimeout(this.readyWatchSettleTimer); this.readyWatchSettleTimer = null; }
		this.resizeObs?.disconnect();
		this.fitThrottle?.dispose();
		this.fitThrottle = null;
		this.bridge?.kill();
		this.term?.dispose();
		this.el?.remove();
	}

	/** Close from the × button: tear down, remove the worktree, and delete its branch — but only
	 *  what loses nothing. No confirmation: × still means "I am done with this", so the worktree
	 *  goes either way, after any uncommitted work is parked onto the branch. The branch is deleted
	 *  only when every commit is already in the base branch; otherwise it is kept and onCloseKept
	 *  says so (removeWorktreeAndBranch has the whole rule, and the incident behind it).
	 *
	 *  FOLDER targets are the exception: that directory is the user's own, not a scratch copy we
	 *  created, so × only ends the session. Deleting it (or a branch of whatever repo happens to
	 *  contain it) would destroy real work. */
	async close(): Promise<void> {
		this.kill();
		if (!this.opts.folder) {
			const r = await removeWorktreeAndBranch(this.opts.repoPath, this.opts.worktree.worktreePath, this.opts.worktree.branch, this.opts.baseBranch);
			if (r.reason) this.opts.onCloseKept?.(this, r);
		}
		this.opts.onClosed(this);
	}

	/** Build args/env, create the session bridge, wire it, and start it. Called from the
	 *  constructor and from refresh(). resume → claude --continue; fallbackFresh → if that
	 *  --continue finds no conversation (transcript gone), relaunch a FRESH session in place,
	 *  so ⟳ can revive a terminal that says "No conversation found to continue". */
	private startSession(resume: boolean, fallbackFresh = false): void {
		this.ended = false;
		const args = resume ? ['--continue'] : [];
		if (this.opts.bypassPermissions) args.push('--dangerously-skip-permissions');
		if (this.opts.model) args.push('--model', this.opts.model);
		if (this.opts.effort) args.push('--effort', this.opts.effort);
		const ctxFile = this.writeContextFile();
		if (ctxFile) args.push('--append-system-prompt-file', ctxFile);
		const sidecarDir = path.dirname(this.opts.sidecarPath);
		// Hooks + cos-coord pre-approval come from a shared file outside the worktree (written by
		// the grid), so we never write into the repo's own .claude/ — see writeWorktreeSettings.
		args.push('--settings', worktreeSettingsPath(sidecarDir));
		const env: Record<string, string> = {
			...safeSessionEnv(this.opts.sessionEnv),
			COS_COORD_DIR: this.opts.coordDir,
			COS_TERMINAL_ID: String(this.opts.tileId),
			COS_TERMINAL_NAME: this.displayName,
			// Identity for message attribution ONLY (the outbox's `from`) — never an authority check.
			// Set here, per spawn path, like every COS_*: session-env strips any inherited one.
			COS_SESSION_ID: this.opts.identity.sessionId,
			// The write gate (coord-hook.cjs --write): the mode selects its failure policy, so these are
			// set exactly when the session has a mode (core/isolation.ts writeGateEnv).
			...writeGateEnv(this.opts.isolation, {
				checkout: this.gateCheckout,
				claimsDir: claimsDirOf(this.opts.coordDir),
				policy: this.opts.isolationPolicy ?? DEFAULT_POLICY,
				rungCeiling: this.opts.rungCeiling,
				taskClass: this.opts.taskClass,
			}),
			PATH: sidecarDir + path.delimiter + (process.env.PATH ?? ''),
		};
		const probe = new ResumeProbe(4096); // the last bytes — used to detect the --continue "no conversation" exit
		this.bridge = new SessionBridge(this.opts.sidecarPath, this.opts.worktree.worktreePath, 'claude', args, env);
		this.bridge.onData((d) => { if (fallbackFresh) probe.feed(d); this.writeOut(d); });
		this.bridge.onExit((code) => {
			// Claude's TUI often justifies/wraps text with absolute cursor-position escapes
			// (ESC[<N>G) INSTEAD of literal spaces between words — stripping the ANSI out then
			// collapses "No conversation found to continue" to "Noconversationfoundtocontinue"
			// with no whitespace at all. Strip ANSI first, then allow \s* (not a literal space)
			// between each word so the match survives either rendering.
			if (fallbackFresh && /no\s*conversation\s*found\s*to\s*continue/i.test(stripAnsi(probe.text))) {
				this.pacer.clear();      // stale pre-reset output must not replay after the reset
				this.term?.reset();          // --continue had nothing to resume → start fresh in place
				// ...and SAY so, but NOT into the terminal. Writing the notice here looked right and
				// did nothing: the fresh `claude` starting immediately below repaints the whole
				// screen over it, so the line was gone before anyone could read it (the floor
				// snapshot caught it mid-collision). Anything written into a tile is the running
				// TUI's to overwrite. Report it on a surface the session cannot repaint — the grid
				// raises a toast — and leave the terminal to claude.
				this.opts.onFreshFallback?.(this);
				this.startSession(false);
				return;
			}
			this.ended = true;
			this.setIdle(true); // nothing running — a ⟳/keypress revival shouldn't ask "still working?"
			this.writeOut(`\r\n[session ended (code ${code ?? '?'}) — press any key, or ⟳ above, to start a new one]\r\n`);
		});
		this.bridge.onReady(() => { this.setIdle(true); this.opts.onReady?.(this); });
		this.bridge.onTranscriptOff(() => this.opts.onTranscriptOff?.(this));
		this.bridge.start();
	}

	/** Refresh: kill the running claude process and relaunch it with --continue in this SAME tile
	 *  (position/center/lock preserved), resuming the conversation. Confirms first only if the
	 *  session is mid-task (not idle), since that interrupts the in-flight turn. */
	async refresh(): Promise<void> {
		if (!this.idle) {
			const ok = await promptForConfirm(
				`Refresh "${this.displayName}"?`,
				'This session is still working. Refreshing interrupts the current turn and reloads it with --continue (the conversation is kept).',
				'Refresh',
			);
			if (!ok) return;
		}
		this.restartInPlace();
	}

	/** Restart the session in place WITHOUT confirming — kill + relaunch with --continue
	 *  (fresh fallback intact). The account switch uses this to move every live terminal to
	 *  the new session env at once; the env is re-read inside startSession. */
	restartInPlace(): void {
		this.bridge?.kill();
		this.pacer.clear(); // old-session output must not replay into the fresh screen
		this.term?.reset();
		this.setIdle(false);
		this.gate.reset(); // fresh TUI, empty box — anything queued waits for the next ready marker
		this.startSession(true, true);
	}
}
