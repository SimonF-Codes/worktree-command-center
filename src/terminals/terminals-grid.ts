import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import * as path from 'path';
import { listBranches, createWorktree, writeWorktreeSettings, ensureClaudeSettingsIgnored, defaultBranch, parkWorktree, parkForSessionEnd, reopenWorktree, type WorktreeInfo } from './worktree-manager';
import { scannedWorktrees } from '../git-spelling';
import { samePath } from '../move-repo';
import { nextWorktreeBranch, parseStatusPorcelain, parseAheadBehind, isParkCommitSubject, formatRegistryMarkdown, parseBranchTips, BRANCH_TIPS_FORMAT, type WorktreeEntry } from './worktree-registry';
import type { GridScan, RepoScan } from './floor-report';
import { repoOptionLabel } from '../workspace';
import { remapSessionRecords, type PathMove } from '../move-repo';
import { runCommand } from '../command-runner';
import type { TerminalPalette } from './theme-store';
import { TerminalTile } from './terminal-tile';
import { BoardView } from './board-view';
import { promptForConfirm, promptForChoice } from '../ui/prompt-dialog';
import { openExternalUrl, revealInFileManager } from './links';
import { EDITORS, FILE_BROWSER, CUSTOM_EDITOR, resolveEditorCommand, type EditorDef } from './editor-launch';
import { ChatRoom } from './chat-room';
import { ChatTile } from './chat-tile';
import { settledLayout, centeredLayout, keyForIndex, keyToIndex, physicalKeyLabel, nextSpotlight, autoBand, autoShape, shapeForBand, LAYOUT_OPTIONS, DEFAULT_CELL_METRICS, MIN_TERM_COLS, MIN_TERM_ROWS, type CellMetrics, type LayoutBand, type LayoutMode } from './bubble-layout';
import { emptyState, applyKeystroke, onReady as rqReady, onSubmit as rqSubmit, onClose as rqClose, onClick as rqClick, onOverview as rqOverview } from './ready-queue';
import { decideCenter, type SpotlightState } from './focus-decider';
import { partitionByHidden } from './session-partition';
import { SPAWN_MODELS } from './spawn-models';
import { normalizeToolbarState, type ToolbarState } from './toolbar-state';
import { watchDir, describeWatchError } from './watch-dir';
import { GodConsole } from './god-console';
import { godIndexOf, godRecords, highestGodIndex, PRIMARY_GOD_INDEX } from './god-sessions';
import { slug as godSlug, formatFloorSnapshot, formatFloorIndex, parseOutboxMessage, spawnExtrasOf, spawnReceipt, type SpawnReceipt, resolveTellTarget, remapWatchers, planClose, closeResultText, EFFORT_LEVELS, type OutboxMessage, type CloseCandidate, type GodSelfImprove } from './god';
import { buildFloorState, renderFloorState, FLOOR_STATE_FILE } from './floor-state';
import { evaluateConnectorRequest, receiptFilename, isReceiptStale, type ConnectorConfig, type ConnectorReceipt } from './connectors';
import { parseNewTabFields, newTabSummary, type NewTabFields, type NewTabOutcome } from '../new-tab';
import type { RoleLibraryConfig } from './role-library';
import { looksLikeMenu, looksErrored, looksBusy } from './prompt-detect';
import { looksLikePrompt } from './chat-room';
import { classifyAttention, classifyOne, attentionKind, type AttentionItem, type AttentionKind } from './attention';
import type { CloseRecord } from './close-summary';
import type { ToastVariant, ToastPushOptions } from '../ui/toast';
import { JournalTile } from './journal-tile';
import { JournalStore } from './journal-store';
import { FormatProbe } from './format-probe';
import { ConvertProbe } from './convert-probe';
import { vaultNoteFilename, vaultNoteContent, type ConvertDestination, type VaultDestination } from './convert-destinations';
import type { StageTile } from './stage-tile';
import type { SessionClaim } from './session-memory';
import type { SessionFacts } from './auto-close';
import { ensureSessionIds, newIdentity, readLineage, restoreIdentity, type SessionIdentity, type SessionLineage } from './lineage';
import { decideIsolation, redecideAfterLostRace, resolveIntent, rungCeilingOf, parseMode, parseTaskClass, parseRungCeiling, isolationRecord, checkoutIdOf, claimOf, DEFAULT_POLICY, type IsolationPolicy, type IsolationIntent, type IsolationContext, type IsolationDecision, type IsolationPlan, type Mode, type TaskClass, type RungCeiling, type Claim } from '../core/isolation';
import { claimsDirOf, ensureClaimsDir, readClaims, takeClaim, releaseClaim, claimsOf } from '../../pty-sidecar/claims-store.cjs';
import { releaseRefusal } from '../../pty-sidecar/claims-core.cjs';
import { loadRoleAuthority } from './role-loader';
import { sessionRoleSlug } from './role-library';
import { appendIsolationRecord } from './isolation-log';
import { appendAttentionLines, ATTENTION_LOG } from './attention-log';
import { foldWorkstreams, type Workstream } from '../../pty-sidecar/workstreams-core.cjs';
import { foldCached } from './append-log-cache';
import { AttentionRecorder, parseAttentionLog, type AttentionLine, type UnobservedWhy } from '../core/attention-log';
import { SessionChannel, readProposals, type SpawnedInfo } from './session-channel';
import type { SpawnProposal } from '../core/proposals';
import type { RoleLookup } from '../core/delegation';
import { delegationLookup } from './delegation-roles';
import type { FloorSession, SpawnPlan } from '../core/session-requests';
import { TreeStage, type Placeable } from './tree-stage';
import { modeChip, sessionMode } from '../core/isolation';
import { openProposalCounts } from '../ui/manager-model';

/** A target on the floor. `folder: true` marks a NON-git directory: its terminals run directly
 *  in `path` with no worktree and no branch (see spawnFolder). Absent/false = a git repo, the
 *  worktree-backed default — so configs written before folder targets existed keep behaving
 *  exactly as they did. */
export interface RepoConfig { name: string; path: string; remote?: string; group?: string; folder?: boolean; }

export interface RemoteTerminal { id: number; name: string; repo: string; branch: string; state: string; output: string; remoteOn: boolean; }
/** One row of sessionLineage(): who a session is, what role it runs on, and who spawned it. */
export type SessionLineageRow = { sessionId: string; tileId: number; name: string; role: string } & SessionLineage;

interface TellResult { ok: boolean; reason?: string; }
// A tell that doesn't land gets retried on this cadence — not because we expect it to land
// mid-retry-wait, but because the thing eating it (a /compact, a slow boot) is usually done
// within a few of these. Bounded total so a target that's genuinely never coming back doesn't
// hold a `cos-coord tell` process (and whoever is waiting on it) open indefinitely — see the
// brief this answers, "fix-tell-swallowing". Kept comfortably under coord-core's TELL_WAIT_MS
// (the CLI's own give-up bound) so the CLI gets an honest receipt instead of its generic timeout.
const TELL_RETRY_INTERVAL_MS = 5000;
const TELL_MAX_WAIT_MS = 40000;
/** The floor feed's cadence: per-terminal snapshots, INDEX.md and state.json, all in one pass. */
const FLOOR_FEED_MS = 4000;
/** How long after the connectors watcher dies before its single re-arm (connectorsWatcherLost). This
 *  gives a directory that is being removed or replaced time to settle before it is watched again. */
const CONNECTORS_REARM_MS = 2000;
/** How long the transcript-off warning stays up — long enough to be seen from across the room. */
const TRANSCRIPT_OFF_TOAST_MS = 60_000;
/** Paths compare case-insensitively where the filesystem does. */
const CI = process.platform === 'win32';

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export interface GridDeps {
	repos: RepoConfig[];
	coordDir: string;
	sidecarPath: string;
	notifyScriptPath: string;
	coordHookPath: string;
	sessionsFile: string;
	group: string;
	bypassPermissions: boolean;
	sessionEnv?: () => Record<string, string>;
	overseerName?: string;   // configurable name of the overseer console (default 'Kane')
	godSelfImprove?: GodSelfImprove;
	/** config.json's `roleLibrary` — the vault folder every session's role file is read from.
	 *  Absent means every session uses its compiled-in system prompt. */
	roleLibrary?: RoleLibraryConfig;
	/** Connectors registered in config.json — a request from an unregistered id gets a rejected
	 *  receipt rather than being honoured. See docs/api.md. */
	connectors?: ConnectorConfig[];
	/** config.json `v2.recordLineage` (lineage.ts parseRecordLineage). Gates READING lineage only —
	 *  spawn and persist write it either way. Absent reads as on. */
	recordLineage?: boolean;
	/** config.json `v2.managers` (core/delegation.ts parseManagersEnabled), read live. Off = the
	 *  per-session request channel refuses everything, so every non-overseer spawn is refused as
	 *  before this step. Absent reads as off. */
	managers?: () => boolean;
	/** config.json `isolation` (core/isolation.ts parseIsolationPolicy). Absent = worktree-always,
	 *  today's behaviour: every spawn gets its own worktree. */
	isolation?: IsolationPolicy;
	toast: (msg: string, variant?: ToastVariant, opts?: ToastPushOptions) => void;
	promptForTopic: (title: string, placeholder: string, initial?: string, okLabel?: string) => Promise<string | null>;
	openSettings: () => void;
	/** This workspace's remembered spawn-toolbar selection, restored on mount. */
	initialToolbar?: ToolbarState;
	/** Called when the user changes a toolbar dropdown, so the app can persist it per workspace. */
	onToolbarChange?: (state: ToolbarState) => void;
	/** Called after every worktree scan lands — the floor report's refresh rides on the scan the
	 *  grid already runs, rather than keeping a timer of its own. */
	onWorktreesScanned?: () => void;
	/** The toolbar's 📊 Report button: rescan, rebuild the floor report and publish it now. */
	requestFloorReport?: () => void;
	/** Open a workspace tab bound to a repo, for a session that asked (Kane's `cos-coord new-tab`,
	 *  or a connector's `new-tab`). A tab is app-wide, not this grid's, so the app does it — through
	 *  the same code the + tab button uses. `by` names the asker in the window's notice. */
	newTab?: (fields: NewTabFields, by: string) => Promise<NewTabOutcome>;
	/** config.json `v2.treeStage` (core/side-panel.ts parseTreeStageEnabled), read live. On, the
	 *  stage draws the lineage tree with the two-slot Side Panel (tree-stage.ts); off — and absent —
	 *  is today's grid, whole, with the layout selector. Re-read on mount and on treeStageChanged(). */
	treeStage?: () => boolean;
}
/** What a session's write gate needs from its spawn's isolation decision (terminal-tile.ts). */
export interface SpawnGate { taskClass?: TaskClass; rungCeiling?: RungCeiling }

export interface SessionRecord { worktreePath: string; branch: string; repoName: string; repoPath: string; baseBranch: string; name?: string; hidden?: boolean; kind?: 'terminal' | 'journal' | 'god'; journalSlug?: string; godIndex?: number; folder?: boolean; model?: string; effort?: string; roleSlug?: string;
	/** Where the session works (core/isolation.ts Mode). Absent in pre-step-8 records. */
	isolation?: string;
	/** The spawn's task class and rung ceiling (core/isolation.ts), for a shared-readonly session's
	 *  write-hook escalation. Absent in pre-step-9 records, which then never escalate. */
	taskClass?: string;
	rungCeiling?: string;
	/** Stable session identity (lineage.ts). Absent only in records an older build wrote — restore
	 *  mints one for those, once, and the healing persist writes it. */
	sessionId?: string;
	/** Lineage (lineage.ts SessionLineage): who spawned this session, and for which workstream. */
	parentSessionId?: string; workstreamId?: string; }

/** What a spawn carries beyond the task itself — who asked, and for what. */
export interface SpawnExtras extends SessionLineage {
	roleSlug?: string;
	/** Isolation intent from `spawn --class / --writes / --isolation`, raw: resolveIntent validates. */
	taskClass?: string; writes?: string; isolation?: string;
}

// Effort options for the spawn toolbar dropdown. Empty value = inherit the claude CLI default.
const SPAWN_EFFORTS: { label: string; value: string }[] = [
	{ label: 'Effort: Default', value: '' },
	...EFFORT_LEVELS.map((l) => ({ label: l === 'xhigh' ? 'XHigh' : l[0]!.toUpperCase() + l.slice(1), value: l })),
];

// How long a manual tile choice (click / Alt+F-key / resurfacing) suppresses auto-centering.
const MANUAL_HOLD_MS = 30_000;
const STEAL_GRACE_MS = 4_000; // hands-off window before a fresh finisher may steal the center

// --- Kane personality mode (toggled by his /personality command) ---
const kanePersonaOn = (name: string): string =>
	`[personality: ON] Speak as ${name} the forge-master from now on — terse, gruff, dry, in command ` +
	'of the floor; the worker terminals are your smiths and their branches are iron on the anvil. ' +
	'Drop the odd forge/river turn of phrase, never flowery. Keep doing your job exactly as before ' +
	'(same tools, same restraint — you still do not run the floor unprompted), just in that voice. ' +
	'Periodically you will get a line starting "[pulse]" — answer each with ONE punchy sentence on ' +
	'the floor\'s state right now. Confirm now with a single line, in character.';
const KANE_PERSONA_OFF =
	'[personality: OFF] Drop the forge-master voice — back to your plain, neutral overseer tone. ' +
	'The "[pulse]" nudges have stopped; ignore any you still see. Acknowledge in one short line.';
const KANE_PULSE = '[pulse] One line, in character: what\'s the floor doing right now?';

/** Controls bar + a bubbling stage of embedded claude terminals, scoped to one repo group. */
export class TerminalsGrid {
	private repos: RepoConfig[] = [];
	/** Remembered dropdown selection for THIS workspace (toolbar-state.ts). */
	private toolbar: ToolbarState = {};
	private repoSel: HTMLSelectElement | null = null;
	private branchSel: HTMLSelectElement | null = null;
	private modelSel: HTMLSelectElement | null = null;
	private effortSel: HTMLSelectElement | null = null;
	private layoutSel: HTMLSelectElement | null = null;
	/** The Auto band currently on screen. Remembered between frames so autoBand() has something
	 *  to be hysteretic ABOUT — without it, dragging a window edge across a boundary flips the
	 *  layout back and forth for the whole drag. Cleared when the preference changes. */
	private layoutBand: LayoutBand | null = null;
	private stageEl: HTMLElement | null = null;
	private maxBtn: HTMLElement | null = null;
	private controlsEl: HTMLElement | null = null;
	private board: BoardView | null = null;
	private tiles: StageTile[] = [];
	private hidden: StageTile[] = [];
	private journalStore!: JournalStore;
	private formatProbe!: FormatProbe;
	private convertProbe!: ConvertProbe;
	private journalSeq = 0;
	private nextTileId = 1;
	private pendingNewBranch: string | null = null;
	private lastEntries: WorktreeEntry[] = [];
	private lastRepoScans: RepoScan[] = [];
	private lastScanDoneAt = 0; // 0 = this grid has never finished a scan (never mounted this launch)
	private claudeSettingsIgnoredFor = new Set<string>(); // repo paths already patched into .git/info/exclude
	private centeredId: number | null = null;
	private maximized = false;
	private locked = false;
	private lockedTileId: number | null = null; // individual lock: this tile is pinned to center until you navigate away
	private searchQuery = '';
	private selecting = false;
	private selectBtn: HTMLButtonElement | null = null;
	private chatBtn: HTMLButtonElement | null = null;
	private chatTile: ChatTile | null = null;
	private chatRoom: ChatRoom | null = null;
	private godBtn: HTMLButtonElement | null = null;
	private godConsole: GodConsole | null = null;
	private godVisible = false;
	private focusedKane: GodConsole | null = null;   // which Kane console (primary or duplicate) holds keyboard focus
	private extraKanes: Array<{ n: number; console: GodConsole }> = []; // with the instance number naming each one's .god home
	// Highest instance number claimed. Seeded at restore from the persisted records AND the .god
	// homes on disk, so a new duplicate can never land on an existing transcript.
	private kaneSeq = PRIMARY_GOD_INDEX;
	private holdUntil = 0;               // epoch ms: autoCenter is suppressed until then
	private kanePersonality = false;          // off = Kane behaves exactly as today (no persona, no pulses)
	private pulseTimer: number | null = null;
	private readonly pulseMs = 12 * 60 * 1000; // proactive floor-pulse cadence while personality is on
	private watchers: Array<{ target: string; note: string }> = [];
	// One `tell` at a time per target, delivered in the order they arrived (see runTellQueue) —
	// two tells landing while a session is unresponsive must not race each other in on the retry.
	private tellQueues = new Map<number, Array<{ message: string; resolve: (r: TellResult) => void }>>();
	private tellInFlight = new Set<number>();
	private pendingTask = new Map<number, string>();
	private idleTiles = new Set<number>();
	// Per-tab (+ Alpha, keyed -1) last attention bucket — so the per-tab markers update and a pop-up
	// notification fires only on a TRANSITION into a new bucket, never repeatedly while it persists.
	// `undefined` = never seen yet (seeds silently, so a floor restore doesn't burst toasts).
	private lastAttn = new Map<number, AttentionKind | 'none'>();
	/** V2 step 11: the same classifier result, recorded — transitions only, keyed by sessionId, into
	 *  attention.jsonl. Written whatever v2.projectPanel says, so the history accumulates. */
	private attnRecorder = new AttentionRecorder();
	private stageWrapEl: HTMLElement | null = null;
	private floorTimer: number | null = null;
	private spotlightTimer: number | null = null;
	private godOutboxWatcher: import('fs').FSWatcher | null = null;
	private connectorsWatcher: import('fs').FSWatcher | null = null;
	/** The connectors watcher's single re-arm has been used (see connectorsWatcherLost). */
	private connectorsRearmed = false;
	private connectorsRearmTimer: number | null = null;
	/** V2 step 10: each session's own request directory (session-channel.ts). */
	private sessionChannel: SessionChannel | null = null;
	private connectors: ConnectorConfig[] = [];
	private parentEl: HTMLElement | null = null;
	private readonly sidecarPath: string;
	private readonly notifyScriptPath: string;
	private readonly sessionsFile: string;
	private readonly coordDir: string;
	private readonly coordHookPath: string;
	private q = emptyState();
	// Steal grace (2026-07-24 queue spec): a fresh finisher only steals the center when the
	// user has been hands-off this long — typing/clicking means it queues (and pulses) instead.
	private lastActivityAt = 0;
	private keydown: ((e: KeyboardEvent) => void) | null = null;
	private keyup: ((e: KeyboardEvent) => void) | null = null;
	private onWinFocus: (() => void) | null = null;
	private onWinBlur: (() => void) | null = null;
	private scanTimer: number | null = null;
	private coordWatcher: import('fs').FSWatcher | null = null;
	private scanDebounce: number | null = null;
	private lastScanAt = 0; // rate-limits watcher-triggered scans (see the coordWatcher comment)
	private stageResizeObs: ResizeObserver | null = null;
	/** Non-null exactly while `v2.treeStage` is on (applyTreeStage). Every tree-stage branch in this
	 *  class tests this, so with it null the grid runs the code it ran before the tree existed. */
	private treeStage: TreeStage | null = null;
	private layoutRaf: number | null = null;
	private overseerName: string;

	constructor(private deps: GridDeps) {
		this.overseerName = (deps.overseerName && deps.overseerName.trim()) || 'Kane';
		this.toolbar = normalizeToolbarState(deps.initialToolbar);
		this.sidecarPath = deps.sidecarPath;
		this.notifyScriptPath = deps.notifyScriptPath;
		this.sessionsFile = deps.sessionsFile;
		this.coordDir = deps.coordDir;
		this.coordHookPath = deps.coordHookPath;
		this.repos = deps.repos; // set here (not just loadRepos() at mount) so a spawn dispatched
		// through the outbox before this workspace is ever mounted still resolves a known repo.
		this.connectors = deps.connectors ?? [];
		// One shared settings file for every session, written beside the sidecar — never into a
		// worktree. Synchronous + here in the constructor so it exists before any tile spawns.
		try { writeWorktreeSettings(path.dirname(this.sidecarPath), this.notifyScriptPath, this.coordHookPath); } catch { /* best effort */ }
		// The machine-wide claim store (V2 step 9). Made by the app, never by the hook: a shared
		// session's write gate fails CLOSED on a missing store, so it must exist before one spawns.
		try { ensureClaimsDir(claimsDirOf(this.coordDir)); } catch { /* the gate denies, and says why */ }
		this.journalStore = new JournalStore(path.join(this.coordDir, 'journals'));
		this.formatProbe = new FormatProbe({ sidecarPath: this.sidecarPath, cwd: this.coordDir, sessionEnv: deps.sessionEnv });
		this.convertProbe = new ConvertProbe({ sidecarPath: this.sidecarPath, cwd: this.coordDir, sessionEnv: deps.sessionEnv });
		// Arm the GOD outbox from the moment this workspace exists — not gated on the overseer
		// console ever being opened here. Kane's commands (docs/architecture.md, "Two ways in") must
		// not pile up unread just because nobody has opened Kane in this workspace this launch.
		this.armOutbox();
		// Same guarantee for the connector channel (a separate, narrower path for a non-overseer
		// local app — see docs/api.md): armed from construction too, independent
		// of both the overseer console and of whether the connector that dropped a request is
		// even registered yet (an unregistered drop still needs to be answered with a rejection).
		this.armConnectors();
		// V2 step 10: the per-session request channel a manager acts through. Armed from construction
		// like the two above; with `v2.managers` off it answers every request with a refusal.
		this.armSessionChannel();
	}

	/** Journal destinations configured in Settings (app-wide, not scoped to this workspace/group). */
	private async getConvertDestinations(): Promise<ConvertDestination[]> {
		const cfg = await window.wcc.getConfig();
		return Array.isArray(cfg.convertDestinations) ? cfg.convertDestinations : [];
	}

	/** "Convert to" a vault destination: no Claude/MCP involved, just write the note as a new
	 *  markdown file. Filename de-duped against whatever's already in the folder. */
	private async saveToVault(dest: VaultDestination, title: string, body: string): Promise<{ ok: boolean; path?: string; error?: string }> {
		try {
			await fs.mkdir(dest.vaultPath, { recursive: true });
			const existing = await fs.readdir(dest.vaultPath).catch(() => [] as string[]);
			const filename = vaultNoteFilename(title, new Date(), existing);
			const filePath = path.join(dest.vaultPath, filename);
			await fs.writeFile(filePath, vaultNoteContent(title, body), 'utf8');
			return { ok: true, path: filePath };
		} catch (e) {
			return { ok: false, error: e instanceof Error ? e.message : String(e) };
		}
	}

	/** Mount the grid into a page container. Sessions PERSIST across mounts (tab switches):
	 *  the stage + tiles + sidecar processes are created once and re-attached, never killed. */
	async mount(parent: HTMLElement): Promise<void> {
		await this.loadRepos();
		const controls = parent.createDiv({ cls: 'cos-terminals-controls' });
		this.controlsEl = controls;
		this.parentEl = parent;

		// Restore this tab's remembered selection as each select is built. Sessions already
		// survived a tab switch; the toolbar did not, so returning to a tab silently re-pointed
		// Play at the first repo in the list and main/master.
		const saved = this.toolbar;

		this.repoSel = controls.createEl('select');
		for (const r of this.repos) this.repoSel.createEl('option', { text: repoOptionLabel(r), value: r.name });
		if (saved.repo && this.repos.some((r) => r.name === saved.repo)) this.repoSel.value = saved.repo;
		this.repoSel.addEventListener('change', () => { this.rememberToolbar(); void this.refreshBranches(); });

		this.branchSel = controls.createEl('select');
		this.branchSel.addEventListener('change', () => this.rememberToolbar());

		this.modelSel = controls.createEl('select');
		this.modelSel.title = 'Model for new terminals';
		for (const m of SPAWN_MODELS) this.modelSel.createEl('option', { text: m.label, value: m.value });
		if (saved.model && SPAWN_MODELS.some((m) => m.value === saved.model)) this.modelSel.value = saved.model;
		this.modelSel.addEventListener('change', () => this.rememberToolbar());

		this.effortSel = controls.createEl('select');
		this.effortSel.title = 'Effort for new terminals';
		for (const m of SPAWN_EFFORTS) this.effortSel.createEl('option', { text: m.label, value: m.value });
		if (saved.effort && SPAWN_EFFORTS.some((m) => m.value === saved.effort)) this.effortSel.value = saved.effort;
		this.effortSel.addEventListener('change', () => this.rememberToolbar());

		// Tile layout for THIS tab. Auto follows the window as it resizes; the rest pin a shape.
		this.layoutSel = controls.createEl('select');
		for (const o of LAYOUT_OPTIONS) this.layoutSel.createEl('option', { text: o.label, value: o.value, attr: { title: o.title } });
		this.layoutSel.value = saved.layout ?? 'auto';
		this.layoutSel.title = LAYOUT_OPTIONS.find((o) => o.value === this.layoutSel!.value)?.title ?? '';
		this.layoutSel.addEventListener('change', () => {
			this.layoutSel!.title = LAYOUT_OPTIONS.find((o) => o.value === this.layoutSel!.value)?.title ?? '';
			this.layoutBand = null;   // a deliberate change re-reads the window instead of inheriting the old band
			this.rememberToolbar();
			this.applyLayout();
		});

		const newBranchBtn = controls.createEl('button', { text: '+ New branch' });
		newBranchBtn.addEventListener('click', () => {
			void this.deps.promptForTopic('New branch', 'branch name (based on the selected branch)', '', 'Create').then((name) => {
				if (name && name.trim()) { this.pendingNewBranch = name.trim(); this.deps.toast(`Next Play creates branch "${name.trim()}"`, 'info'); }
			});
		});

		const play = controls.createEl('button', { text: '▶ Play', cls: 'cos-play-btn' });
		play.addEventListener('click', () => void this.play());

		const lockBtn = controls.createEl('button', { text: this.locked ? '🔒 Locked' : '🔓 Lock', cls: 'cos-lock-btn' });
		lockBtn.toggleClass('cos-lock-on', this.locked);
		lockBtn.setAttribute('title', 'When locked, terminals never auto-center — only your click or Alt+F-key centers one');
		lockBtn.addEventListener('click', () => {
			this.locked = !this.locked;
			lockBtn.setText(this.locked ? '🔒 Locked' : '🔓 Lock');
			lockBtn.toggleClass('cos-lock-on', this.locked);
		});

		// Select + Chat buttons intentionally not rendered — the group-chat feature is hidden,
		// and Select only existed to pick chat members. The code paths (setSelecting / openChat /
		// ChatRoom) remain intact, so uncommenting these two lines brings the chat workflow back.
		// this.selectBtn = controls.createEl('button', { text: '⊕ Select' });
		// this.selectBtn.addEventListener('click', () => this.setSelecting(!this.selecting));

		this.godBtn = controls.createEl('button', { text: `🜲 ${this.overseerName}`, cls: 'cos-god-btn' });
		this.godBtn.setAttribute('title', `Open the ${this.overseerName} overseer console — sees the whole floor, acts on request (Alt+K)`);
		this.godBtn.addEventListener('click', () => this.toggleGod());

		const kaneDupBtn = controls.createEl('button', { text: '🜲+', cls: 'cos-god-btn' });
		kaneDupBtn.setAttribute('title', `Add another ${this.overseerName} console — a separate session in its own panel (close it with its ×)`);
		kaneDupBtn.addEventListener('click', () => this.addKane());

		const viewCode = controls.createEl('button', { text: '🧩 View Code' });
		viewCode.addEventListener('click', () => void this.openInEditor());


		const refreshBtn = controls.createEl('button', { text: '⟳ Refresh' });
		refreshBtn.addEventListener('click', () => { void this.scanWorktrees().then(() => this.board?.refresh()); });

		if (this.deps.requestFloorReport) {
			const reportBtn = controls.createEl('button', { text: '📊 Report', attr: { title: 'Rescan and write the floor report — every tab, target, worktree and terminal in one place (also copied to the vault when a role library is configured)' } });
			reportBtn.addEventListener('click', () => this.deps.requestFloorReport?.());
		}

		const journalBtn = controls.createEl('button', { text: '📓 Journal Entry', cls: 'cos-journal-btn', attr: { title: 'Open a new journal entry tile (Alt+J)' } });
		journalBtn.addEventListener('click', () => this.spawnJournal());

		if (!this.board) this.board = new BoardView(
			this.coordDir,
			(branch) => void this.reopenAndOpen(branch),
			() => this.hidden.map((t) => ({ tileId: t.tileId, name: t.name, branch: t.branch, repo: t.repoName })),
			(tileId) => this.showTile(tileId),
			(tileId) => void this.closeHiddenTile(tileId),
			(tileId) => (tileId === 0 ? this.focusGod() : this.revealTile(tileId)),
		);
		this.board.mount(parent);

		void this.scanWorktrees();
		this.scanTimer = window.setInterval(() => { void this.scanWorktrees().then(() => this.board?.refresh()); }, 30_000);
		try {
			this.coordWatcher = watchDir(this.coordDir, {}, (_evt, filename) => {
				const fn = String(filename ?? '');
				// Our own ledger write + the GOD feed dirs must never trigger a worktree rescan loop.
				if (fn === 'worktrees.md' || fn.startsWith('floor') || fn.startsWith('god-outbox') || fn.startsWith('god-inbox') || fn.startsWith('connectors')) return;
				if (this.scanDebounce !== null) window.clearTimeout(this.scanDebounce);
				// Rate-limit watcher-triggered scans. A busy floor (chat, locks, ready markers)
				// otherwise refires this every 500ms, and each scan spawns git per repo ON the
				// renderer thread — profiled at 95.7% of renderer time as `spawn` while the fleet
				// ran (2026-07-22), i.e. THE lag. The 30s timer still guarantees freshness.
				const wait = Math.max(500, 10_000 - (Date.now() - this.lastScanAt));
				this.scanDebounce = window.setTimeout(() => { void this.scanWorktrees().then(() => this.board?.refresh()); }, wait);
			}, (err, w) => {
				// scanTimer above runs independently of this watcher and keeps going, so losing the
				// watcher costs freshness (up to 30s), not the ledger. The next mount() arms a new one.
				if (this.coordWatcher === w) this.coordWatcher = null;
				console.warn(`[grid] coordination watcher on ${this.coordDir} stopped (${describeWatchError(err)}); falling back to the 30s worktree scan`);
			});
		} catch { /* coordDir may not exist yet; the timer still covers it */ }

		if (!this.stageEl) {
			// First mount: create the stage (inside a dock row that can hold the GOD panel) +
			// restore button, restore any persisted sessions.
			this.stageWrapEl = parent.createDiv({ cls: 'cos-stage-wrap' });
			this.stageEl = this.stageWrapEl.createDiv({ cls: 'cos-terminals-stage' });
			// Keep Escape inside the terminal: xterm (the focused target) gets it first and
			// forwards it to Claude; stopping it here prevents it bubbling to Obsidian.
			this.stageEl.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
			// Re-lay-out on ANY stage size change, not just window resize — the Coordination board
			// growing/collapsing resizes the stage with no resize event, which otherwise leaves the
			// bottom row sized for the old (taller) stage and clipped below it.
			this.stageResizeObs = new ResizeObserver(() => this.scheduleLayout());
			this.stageResizeObs.observe(this.stageEl);
			await this.refreshBranches();
			await this.restoreSessions();
			this.sessionsRestored = true;
		} else {
			// Re-mount (tab switch back): re-attach the live dock row — sessions kept running.
			this.stageEl.toggleClass('cos-terminals-max', this.maximized);
			parent.appendChild(this.stageWrapEl!);
			await this.refreshBranches();
			this.applyLayout();
			this.focusCentered(); // returning to the tab puts the cursor back in the centered terminal
		}

		// Back on stage: resume live parsing (each tile flushes its batched output immediately).
		for (const t of [...this.tiles, ...this.hidden]) if (!t.isJournal) (t as TerminalTile).setDetached(false);

		this.applyMaximizeChrome();
		this.installKeyboard();
		window.addEventListener('resize', this.onResize);
		this.applyTreeStage();
	}

	/** Tab switch away: detach the stage + drop listeners, but KEEP sessions running. */
	unmount(): void {
		// Only a mounted grid is classified, so from here this workspace's sessions are unobserved —
		// say so, or the reader would count the time away as whatever bucket they were last in.
		this.recordAttention(this.attnRecorder.unobserveAll(Date.now(), 'unmounted'));
		if (this.keydown) document.removeEventListener('keydown', this.keydown, true);
		if (this.keyup) document.removeEventListener('keyup', this.keyup, true);
		if (this.spotlightTimer !== null) { window.clearInterval(this.spotlightTimer); this.spotlightTimer = null; }
		if (this.onWinFocus) window.removeEventListener('focus', this.onWinFocus);
		if (this.onWinBlur) window.removeEventListener('blur', this.onWinBlur);
		window.removeEventListener('resize', this.onResize);
		if (this.layoutRaf !== null) { window.cancelAnimationFrame(this.layoutRaf); this.layoutRaf = null; }
		if (this.scanTimer !== null) { window.clearInterval(this.scanTimer); this.scanTimer = null; }
		if (this.scanDebounce !== null) { window.clearTimeout(this.scanDebounce); this.scanDebounce = null; }
		this.coordWatcher?.close(); this.coordWatcher = null;
		this.chatTile?.unmount();
		this.chatTile = null;
		this.chatRoom = null;
		// Deliberately NOT stopping the GOD floor feed here. unmount() only DETACHES the view
		// (tab/workspace switch) — worker sessions keep running — so Kane must keep seeing the
		// floor and receiving outbox commands across switches. The feed is tied to the GOD
		// console's lifetime and torn down only in dispose().
		this.board?.unmount();
		// Drop the controls bar too, so re-mounting this grid (workspace switch) doesn't stack a
		// second one. The stage wrap is detached-but-retained (tiles + sidecars stay alive).
		this.controlsEl?.remove();
		this.controlsEl = null;
		// Detached tiles suspend live xterm parsing (output batches in each tile's hidden buffer)
		// — an inactive workspace must not keep costing renderer CPU per PTY chunk.
		for (const t of [...this.tiles, ...this.hidden]) if (!t.isJournal) (t as TerminalTile).setDetached(true);
		// GOD survives a tab switch (like the tiles): detach with the stage wrap, keep the session.
		this.stageWrapEl?.remove();
	}

	private onResize = (): void => this.scheduleLayout();

	/** Coalesce layout requests into one applyLayout on the next frame. Fired on window resize AND
	 *  by the stage ResizeObserver — the stage shrinks whenever the Coordination board (a flex
	 *  sibling, up to 38vh) populates/expands, which emits no window-resize event. Re-running the
	 *  layout against the stage's CURRENT height keeps the bottom row from overflowing it. */
	private scheduleLayout(): void {
		if (this.layoutRaf !== null) return;
		this.layoutRaf = window.requestAnimationFrame(() => { this.layoutRaf = null; this.applyLayout(); });
	}

	/** Alt+←/→: step the spotlight across every visible tile AND an equal-grid stop (no
	 *  spotlight). Independent of the ready stack, so it reaches the equal grid even when every
	 *  terminal is thinking (the stack is empty then, which is why the old cycle couldn't).
	 *  Landing on a tile pins it so the auto-decider won't immediately yank it back. */
	private cycleSpotlight(dir: 1 | -1): void {
		this.holdUntil = 0; // Alt+←/→ = back in the flow; cycling never pins for long
		const chatId = this.chatTile?.tileId;
		const ids = [...this.tiles.map((t) => t.tileId), ...(chatId !== undefined ? [chatId] : [])];
		if (ids.length === 0) return;
		const want = nextSpotlight(ids, this.centeredId, dir);
		if (want === null) { this.centeredId = null; this.applyLayout(); return; } // equal grid
		this.lastActivityAt = Date.now();
		this.touchTile(want);
		// Pin so autoCenter keeps it; the clicked-away ready tile gives up its queue turn.
		this.q = rqClick(this.q, want, this.centeredId).state;
		this.doCenter(want);
	}

	private installKeyboard(): void {
		this.keydown = (e: KeyboardEvent) => {
			if (this.treeStage) { this.treeKeydown(e, this.treeStage); return; }
			if (e.key === 'Alt') { this.stageEl?.toggleClass('alt-on', true); this.refreshBadges(); return; }
			// NOTE: Escape is deliberately NOT handled here — it must reach the focused
			// terminal so Claude gets it (double-Esc clears the message). Use the Minimize /
			// Restore buttons to leave fullscreen.
			if (!e.altKey) return;
			if (e.key === 'ArrowRight') { e.preventDefault(); this.cycleSpotlight(1); return; }
			if (e.key === 'ArrowLeft') { e.preventDefault(); this.cycleSpotlight(-1); return; }
			// .code (physical key), not .key: Option composes most letters into accented/special
			// characters on macOS (Option+L composes instead of 'l'/'L'), so .key alone breaks these on
			// Mac. See physicalKeyLabel's doc comment. Same reason Alt+K uses e.code below.
			if (e.code === 'KeyL') { e.preventDefault(); if (this.centeredId !== null) this.toggleLockById(this.centeredId); return; }
			// Alt+K opens/focuses Kane. Kane wins this key — the letter-badge jumps only reach 'K'
			// with 23+ visible tiles, which never happens in practice.
			if (e.code === 'KeyK') { e.preventDefault(); this.openKane(); return; }
			// Alt+J opens a new journal entry. Like Alt+K, this shadows the letter badges only
			// at 22+ visible tiles (badges run F1–F12 then A…), which never happens in practice.
			// e.code for the same macOS Option-composition reason as Alt+L / Alt+K above.
			if (e.code === 'KeyJ') { e.preventDefault(); if (!e.repeat) this.spawnJournal(); return; }
			const idx = keyToIndex(physicalKeyLabel(e));
			if (idx !== null && this.tiles[idx]) { e.preventDefault(); this.handleClick(this.tiles[idx]!.tileId); }
		};
		this.keyup = (e: KeyboardEvent) => { if (e.key === 'Alt') { this.stageEl?.toggleClass('alt-on', false); this.tiles.forEach((t) => t.setBadge(null)); this.treeStage?.setBadges(false); } };
		document.addEventListener('keydown', this.keydown, true);
		document.addEventListener('keyup', this.keyup, true);
		// Re-derive the spotlight from live output ~1x/s so the layout stays honest when a tile
		// resumes work by a route that isn't an in-app Enter (a cos-coord tell, an auto-sent task,
		// bypass-permission auto-continue) — otherwise its idle flag drifts stale and the grid
		// never drops to equal size even though every tile is thinking.
		if (this.spotlightTimer === null) this.spotlightTimer = window.setInterval(() => this.autoCenter(), 1000);
		// When the OS window regains focus (alt-tab back in), put the cursor back into the
		// centered terminal — Electron otherwise restores it to whatever tile had it before.
		this.onWinFocus = () => { if (this.focusedKane) this.focusedKane.focus(); else this.focusCentered(); };
		window.addEventListener('focus', this.onWinFocus);
		// Leaving Obsidian entirely (alt-tab to another app) also releases the typing-hold,
		// so terminals keep bubbling while you're working elsewhere.
		this.onWinBlur = () => { this.q.composingLen = 0; };
		window.addEventListener('blur', this.onWinBlur);
	}

	/** The key map with the tree stage on (design §10). Alt+K, Alt+J and Alt+↑/↓ are unchanged:
	 *  K and J run the very same lines as the grid's map, and ↑/↓ are never touched here, so they
	 *  still reach the app's workspace switcher (app.ts). Re-pointed: Alt+←/→ move the selection
	 *  between sibling nodes, the F-key and letter badges jump to a node, Alt+L pins the focused
	 *  slot. New: Alt+[ / Alt+] focus slot A / B, Alt+Backspace closes the focused slot — and those
	 *  three also stop propagation, so the keystroke (ESC [ is a CSI prefix) never reaches a TUI. */
	private treeKeydown(e: KeyboardEvent, tree: TreeStage): void {
		if (e.key === 'Alt') { this.stageEl?.toggleClass('alt-on', true); tree.setBadges(true); return; }
		if (!e.altKey) return;
		if (e.key === 'ArrowRight') { e.preventDefault(); tree.stepSelection(1); return; }
		if (e.key === 'ArrowLeft') { e.preventDefault(); tree.stepSelection(-1); return; }
		if (e.code === 'KeyL') { e.preventDefault(); tree.pinFocused(); return; }
		if (e.code === 'KeyK') { e.preventDefault(); this.openKane(); return; }
		if (e.code === 'KeyJ') { e.preventDefault(); if (!e.repeat) this.spawnJournal(); return; }
		if (e.code === 'BracketLeft') { e.preventDefault(); e.stopPropagation(); tree.focusSlotKey('A'); return; }
		if (e.code === 'BracketRight') { e.preventDefault(); e.stopPropagation(); tree.focusSlotKey('B'); return; }
		if (e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); tree.closeFocused(); return; }
		const idx = keyToIndex(physicalKeyLabel(e));
		if (idx !== null && tree.jumpTo(idx)) e.preventDefault();
	}

	private refreshBadges(): void {
		this.tiles.forEach((t, i) => t.setBadge(keyForIndex(i)));
	}

	private async loadRepos(): Promise<void> {
		this.repos = this.deps.repos;
	}

	/** Update the repo list and rebuild the dropdown live; preserves the current selection if
	 *  still present, then refreshes branches for the newly-selected repo. */
	setRepos(repos: RepoConfig[]): void {
		this.repos = repos;
		if (!this.repoSel) return;
		const cur = this.repoSel.value;
		this.repoSel.empty();
		for (const r of this.repos) this.repoSel.createEl('option', { text: repoOptionLabel(r), value: r.name });
		if (this.repos.some((r) => r.name === cur)) this.repoSel.value = cur;
		void this.refreshBranches();
	}

	/** Live-rename the overseer (Settings → Overseer console name). Updates the 🜲 button + the
	 *  primary console header instantly; the running session's self-identity refreshes on its next
	 *  start/refresh. Duplicate consoles keep their existing "<oldname> N" label until re-created. */
	setOverseerName(name: string): void {
		this.overseerName = (name && name.trim()) || 'Kane';
		this.godBtn?.setText(`🜲 ${this.overseerName}`);
		this.godBtn?.setAttribute('title', `Open the ${this.overseerName} overseer console — sees the whole floor, acts on request (Alt+K)`);
		this.godConsole?.setDisplayName(this.overseerName);
	}

	private selectedRepo(): RepoConfig | undefined {
		return this.repos.find((r) => r.name === this.repoSel?.value);
	}

	private async refreshBranches(): Promise<void> {
		if (!this.branchSel) return;
		this.branchSel.empty();
		const repo = this.selectedRepo();
		if (!repo) return;
		if (repo.folder) {
			// No git, so no branches to offer. Keep one inert placeholder rather than an empty
			// select, so the toolbar doesn't look broken while a folder target is picked.
			this.branchSel.createEl('option', { text: '(no branch — folder)', value: '' });
			this.branchSel.disabled = true;
			this.rememberToolbar();
			return;
		}
		this.branchSel.disabled = false;
		const branches = await listBranches(repo.path);
		for (const b of branches) this.branchSel.createEl('option', { text: b, value: b });
		// The branch this tab was left on wins; main/master is the fallback for a first visit,
		// or for a remembered branch that has since been deleted.
		const def = defaultBranch(branches); // default to main / master, not git's first-listed
		if (this.toolbar.branch && branches.includes(this.toolbar.branch)) this.branchSel.value = this.toolbar.branch;
		else if (def) this.branchSel.value = def;
		this.rememberToolbar();
	}

	/** Snapshot the four dropdowns into this workspace's remembered state and hand it up to be
	 *  persisted. Called on every change and after each branch refresh — a human changes these
	 *  rarely, and the app's config writer serializes the resulting writes. */
	private rememberToolbar(): void {
		const next = normalizeToolbarState({
			repo: this.repoSel?.value,
			branch: this.branchSel?.value,
			model: this.modelSel?.value,
			effort: this.effortSel?.value,
			layout: this.layoutSel?.value,
		});
		this.toolbar = next;
		this.deps.onToolbarChange?.(next);
	}

	private async play(): Promise<void> {
		const repo = this.selectedRepo();
		if (repo?.folder) { await this.spawnFolder(repo, {}); return; } // no branch to require
		const base = this.branchSel?.value;
		if (!repo || !base) { this.deps.toast('Pick a repo and branch first', 'warn'); return; }
		// The toolbar declares no intent, so this is always a worktree — but it is still a spawn,
		// and isolation.jsonl has to count it or the worktree-creation figure undercounts.
		const plan = this.planIsolation(repo, {});
		let failed: string | undefined;
		const tile = await this.executeIsolation(plan, repo, base, { onFail: (r) => { failed = r; } });
		this.logIsolation(repo, plan, tile, failed);
	}

	/** Spawn core for a FOLDER target: no `git worktree add`, no branch — the tile's working
	 *  directory IS the folder. Mirrors spawnWorktree's tile/persist/layout tail so both kinds of
	 *  terminal behave identically once they exist. */
	private async spawnFolder(repo: RepoConfig, opts: { task?: string; model?: string; effort?: string; name?: string; roleSlug?: string; lineage?: SessionLineage; onFail?: (reason: string) => void;
		/** A shared-readonly or scratch session (core/isolation.ts): it runs like a folder target —
		 *  nothing of ours to delete on close — in `cwd` (default the target's own path). */
		isolation?: Mode; cwd?: string; identity?: SessionIdentity; gate?: SpawnGate }): Promise<TerminalTile | null> {
		const cwd = opts.cwd ?? repo.path;
		try {
			await fs.access(cwd); // a moved/unmounted folder should say so, not spawn into nothing
		} catch {
			this.deps.toast(`Folder unreachable — ${cwd} is missing or on a disconnected drive`, 'error');
			opts.onFail?.(`folder unreachable — ${cwd} is missing or on a disconnected drive`);
			return null;
		}
		const model = opts.model ?? (this.modelSel?.value || undefined);
		const effort = opts.effort ?? (this.effortSel?.value || undefined);
		const tile = this.makeTile({ worktreePath: cwd, branch: '' }, repo.name, repo.path, '', false, opts.name, model, effort, true, opts.roleSlug, opts.identity ?? newIdentity(opts.lineage), opts.isolation, opts.gate);
		if (opts.task) this.pendingTask.set(tile.tileId, opts.task);
		if (this.stageEl) tile.render(this.stageEl);
		this.tiles.push(tile);
		void this.persist();
		this.applyLayout();
		return tile;
	}

	/** Shared spawn core: create a worktree + tile, render, persist, layout. Optionally queue an
	 *  initial task to send once the new session is first ready. Returns the tile (or null). */
	private async spawnWorktree(repo: RepoConfig, base: string, opts: { task?: string; model?: string; effort?: string; name?: string; roleSlug?: string; lineage?: SessionLineage; onFail?: (reason: string) => void; isolation?: Mode; gate?: SpawnGate }): Promise<TerminalTile | null> {
		try {
			const branches = await listBranches(repo.path);
			const branch = this.pendingNewBranch ?? nextWorktreeBranch(branches, base);
			this.pendingNewBranch = null;
			const worktree = await createWorktree(repo.path, base, branch);
			// Explicit opts win; otherwise inherit the toolbar dropdowns ('' = CLI default = no flag).
			const model = opts.model ?? (this.modelSel?.value || undefined);
			const effort = opts.effort ?? (this.effortSel?.value || undefined);
			const tile = this.makeTile(worktree, repo.name, repo.path, base, false, opts.name, model, effort, undefined, opts.roleSlug, newIdentity(opts.lineage), opts.isolation ?? 'worktree', opts.gate);
			if (opts.task) this.pendingTask.set(tile.tileId, opts.task);
			if (this.stageEl) tile.render(this.stageEl);
			this.tiles.push(tile);
			void this.persist();
			this.applyLayout();
			return tile;
		} catch (e) {
			this.deps.toast(`Couldn't create a worktree in ${repo.name}: ${(e as Error).message}`, 'error');
			opts.onFail?.(`couldn't create a worktree in ${repo.name}: ${(e as Error).message}`);
			return null;
		}
	}

	/** Kane asked to spawn a terminal: resolve the repo by name, validate the effort, default the
	 *  base branch, start it on the given task. Invalid effort → error note, no spawn. */
	private async spawnFromKane(repoName: string, base: string | null, task: string, model: string | null = null, effort: string | null = null, name: string | null = null, extras: SpawnExtras = {}, id?: string): Promise<void> {
		// Every outcome files a receipt `cos-coord spawn` is blocked on — a refusal as much as a success.
		const refuse = (reason: string) => { this.writeGodInbox(`cannot spawn — ${reason}`); if (id) this.writeTellReceipt(id, spawnReceipt(null, reason)); };
		const known = this.repos.some((r) => r.name === repoName || r.name.toLowerCase() === repoName.toLowerCase());
		if (!known) { refuse(`unknown repo "${repoName}". Known: ${this.repos.map((r) => r.name).join(', ') || '(none)'}`); return; }
		if (effort !== null && !(EFFORT_LEVELS as readonly string[]).includes(effort)) {
			refuse(`invalid --effort "${effort}". Valid: ${EFFORT_LEVELS.join(', ')}`);
			return;
		}
		let failReason = `couldn't spawn in "${repoName}"`;
		const tile = await this.spawnFromName(repoName, base, task, model ?? undefined, effort ?? undefined, name ?? undefined, extras, (r) => { failReason = r; });
		if (id) this.writeTellReceipt(id, spawnReceipt(tile ? { name: tile.name, branch: tile.branch, sessionId: tile.sessionId, ...(tile.isolation ? { mode: tile.isolation } : {}) } : null, failReason));
	}

	/** Spawn a new journal tile, center it, and persist. */
	private spawnJournal(): void {
		const tile = new JournalTile({
			tileId: this.nextTileId++,
			name: `Journal ${++this.journalSeq}`,
			store: this.journalStore,
			toast: this.deps.toast,
			onClosed: (t) => {
				if (this.centeredId === t.tileId) this.centeredId = null;
				this.q = rqClose(this.q, t.tileId).state;
				this.tiles = this.tiles.filter((x) => x !== t); t.kill(); void this.persist();
				this.applyLayout();
				this.autoCenter(); // serve the queue front (or drop to the equal grid)
			},
			onHide: (t) => this.hideTile(t),
			onLock: (t) => this.toggleLockById(t.tileId),
			onCenter: (t) => this.handleClick(t.tileId),
			onRequestRename: (t, cur) => {
				void this.deps.promptForTopic('Rename journal', 'New name', cur, 'Rename')
					.then((name) => { if (name && name.trim()) { t.setName(name.trim()); void this.persist(); } });
			},
			onRename: () => { void this.persist(); },
			onFormat: (text) => this.formatProbe.format(text),
			onGetDestinations: () => this.getConvertDestinations(),
			onConvertPropose: (text) => this.convertProbe.propose(text),
			onConvertCreate: (issues, dest) => this.convertProbe.create(issues, dest),
			onConvertSaveToVault: (dest, title, body) => this.saveToVault(dest, title, body),
			onOpenSettings: () => this.deps.openSettings(),
		});
		if (this.stageEl) tile.render(this.stageEl);
		this.tiles.push(tile);
		// With the tree stage on, Alt+J is unchanged but the entry opens in a slot (§10).
		if (this.treeStage) this.treeStage.openExplicit(tile.tileId); else this.doCenter(tile.tileId);
		void this.persist();
	}

	/** Try launching one editor on a repo path. Unlike the old `spawn(..., {shell:true})` call,
	 *  this actually waits for the real outcome instead of assuming success the instant spawn()
	 *  returns without throwing — `shell:true` swallows a "command not found" asynchronously
	 *  inside the shell, so the old code showed "Opening…" even when nothing happened. A GUI
	 *  editor launched via `open -a` (mac) typically exits 0 quickly once it's handed off; a CLI
	 *  command may keep running (some fork+detach, some don't), so treat "still running after a
	 *  beat" as success too. */
	private trySpawnEditor(cmd: string, args: string[]): Promise<boolean> {
		return new Promise((resolve) => {
			let settled = false;
			const done = (ok: boolean): void => { if (!settled) { settled = true; resolve(ok); } };
			let proc;
			try { proc = spawn(cmd, args, { windowsHide: true }); } catch { done(false); return; }
			proc.on('error', () => done(false));
			proc.on('exit', (code) => done(code === 0 || code === null));
			window.setTimeout(() => done(true), 1200);
		});
	}

	/** Open the repo selected in the dropdown in the user's preferred editor. First try: the
	 *  saved preference (or VS Code, the historical default, if none saved yet). On failure —
	 *  editor not installed, or never configured — offer a picker of common editors plus a
	 *  Finder/Explorer fallback and a custom-command option; remember whichever one works so
	 *  future clicks skip straight to it. If the newly-picked editor ALSO isn't installed, offer
	 *  to open its download page rather than silently failing again. */
	private async openInEditor(): Promise<void> {
		const repo = this.selectedRepo();
		if (!repo) { this.deps.toast('Pick a repo first', 'warn'); return; }

		const cfg = await window.wcc.getConfig();
		const savedId = typeof cfg.preferredEditorId === 'string' ? cfg.preferredEditorId : null;
		const savedCustomCmd = typeof cfg.preferredEditorCustomCmd === 'string' ? cfg.preferredEditorCustomCmd : null;

		if (savedId === 'file-browser') { revealInFileManager(repo.path); this.deps.toast(`Revealed ${repo.name} in the file manager`, 'success'); return; }
		if (savedId === 'custom' && savedCustomCmd) {
			if (await this.trySpawnEditor(savedCustomCmd, [repo.path])) { this.deps.toast(`Opening ${repo.name}…`, 'info'); return; }
		} else if (savedId) {
			const editor = EDITORS.find((e) => e.id === savedId);
			const launch = editor ? resolveEditorCommand(editor, repo.path, process.platform) : null;
			if (editor && launch && await this.trySpawnEditor(launch.cmd, launch.args)) {
				this.deps.toast(`Opening ${repo.name} in ${editor.label}…`, 'info');
				return;
			}
		} else {
			// No preference saved yet — try the historical default (VS Code) once, silently, before
			// ever bothering the user with a picker.
			const vscode = EDITORS[0]!;
			const launch = resolveEditorCommand(vscode, repo.path, process.platform);
			if (launch && await this.trySpawnEditor(launch.cmd, launch.args)) {
				this.deps.toast(`Opening ${repo.name} in ${vscode.label}…`, 'info');
				await window.wcc.setConfig({ ...(await window.wcc.getConfig()), preferredEditorId: vscode.id });
				return;
			}
		}

		await this.pickAndLaunchEditor(repo.name, repo.path);
	}

	/** The picker shown after a launch attempt fails: choose an editor, remember it, and if it
	 *  ALSO fails to launch (not installed), offer its download page. */
	private async pickAndLaunchEditor(repoName: string, repoPath: string): Promise<void> {
		const options = [
			...EDITORS.map((e) => ({ id: e.id, label: e.label })),
			{ id: FILE_BROWSER.id, label: FILE_BROWSER.label },
			{ id: CUSTOM_EDITOR.id, label: CUSTOM_EDITOR.label },
		];
		const choice = await promptForChoice(
			'Open in…',
			"Couldn't open that editor — pick one to use (remembered for next time):",
			options,
		);
		if (!choice) return;

		if (choice === FILE_BROWSER.id) {
			revealInFileManager(repoPath);
			await window.wcc.setConfig({ ...(await window.wcc.getConfig()), preferredEditorId: choice });
			this.deps.toast(`Revealed ${repoName} in the file manager`, 'success');
			return;
		}

		if (choice === CUSTOM_EDITOR.id) {
			const cmd = await this.deps.promptForTopic('Custom editor command', 'e.g. subl, code, /usr/local/bin/myeditor', '', 'Save');
			if (!cmd) return;
			if (await this.trySpawnEditor(cmd, [repoPath])) {
				await window.wcc.setConfig({ ...(await window.wcc.getConfig()), preferredEditorId: choice, preferredEditorCustomCmd: cmd });
				this.deps.toast(`Opening ${repoName}…`, 'info');
			} else {
				this.deps.toast(`Couldn't run "${cmd}" — check the command in Settings and try again`, 'error');
			}
			return;
		}

		const editor = EDITORS.find((e) => e.id === choice) as EditorDef;
		const launch = resolveEditorCommand(editor, repoPath, process.platform);
		if (launch && await this.trySpawnEditor(launch.cmd, launch.args)) {
			await window.wcc.setConfig({ ...(await window.wcc.getConfig()), preferredEditorId: choice });
			this.deps.toast(`Opening ${repoName} in ${editor.label}…`, 'info');
			return;
		}

		if (editor.downloadUrl) {
			const install = await promptForConfirm(
				`${editor.label} isn't installed`,
				`Couldn't launch ${editor.label} — it doesn't look installed. Open its download page?`,
				'Open download page',
			);
			if (install) {
				openExternalUrl(editor.downloadUrl);
				this.deps.toast(`Opened the ${editor.label} download page — click View Code again once it's installed`, 'warn');
			}
		}
	}

	/** Manual click / Alt-key: in select mode toggle room membership; otherwise center. */
	private handleClick(id: number): void {
		if (this.selecting) {
			const tile = this.tiles.find((t) => t.tileId === id);
			if (tile) { tile.setSelected(!tile.isSelected); this.updateChatBtn(); }
			return;
		}
		this.lastActivityAt = Date.now();
		this.touchTile(id);
		if (this.treeStage) { this.treeStage.tileClicked(id); return; }
		// Pin the clicked tile; a clicked-away ready center gives up its turn (→ back of queue).
		this.q = rqClick(this.q, id, this.centeredId).state;
		this.q.composingLen = 0;
		this.doCenter(id);
		this.holdUntil = Date.now() + MANUAL_HOLD_MS; // an explicit choice — hold the spotlight here
	}

	private updateChatBtn(): void {
		const n = this.tiles.filter((t) => t.isSelected).length;
		if (this.chatBtn) this.chatBtn.disabled = n < 2;
	}

	/** Toggle select mode + reflect it on the button label ("⊕ Selecting…"). */
	private setSelecting(on: boolean): void {
		this.selecting = on;
		this.selectBtn?.setText(on ? '⊕ Selecting…' : '⊕ Select');
		this.selectBtn?.toggleClass('cos-select-on', on);
		if (!on) this.tiles.forEach((t) => t.setSelected(false));
		this.updateChatBtn();
	}

	/** Open a chat tile in the stage over the selected terminals. */
	private openChat(): void {
		const selected = this.tiles.filter((t) => t.isSelected);
		if (selected.length < 2) { this.deps.toast('Select at least 2 terminals first', 'warn'); return; }
		const members = (selected as TerminalTile[]).map((t) => ({
			name: t.name,
			sendLine: (s: string) => t.sendLine(s),
			sendKeys: (s: string) => t.sendKeys(s),
			isAlive: () => this.tiles.includes(t),
			recentOutput: () => t.recentOutput(),
		}));
		this.chatTile?.unmount();
		// Bypass-permission groups never see a real Claude approval prompt, so
		// don't surface input-request cards there — they'd all be phantoms from conversation.
		const room = new ChatRoom(this.coordDir, members, !this.deps.bypassPermissions);
		this.chatRoom = room;
		const id = this.nextTileId++;
		this.chatTile = new ChatTile(id, room, () => this.closeChat(), () => this.centerChat());
		if (this.stageEl) this.chatTile.render(this.stageEl);
		this.centeredId = id; // open centered, but it's now a normal movable tile (click any tile to move focus)
		this.setSelecting(false);
		this.applyLayout();
		this.chatTile.focus();
	}

	/** Center the chat tile (clicking it, like clicking a terminal, brings it to the middle). */
	private centerChat(): void {
		if (!this.chatTile) return;
		this.centeredId = this.chatTile.tileId;
		this.applyLayout();
		this.chatTile.focus();
	}

	private closeChat(): void {
		this.chatTile?.unmount();
		this.chatTile = null;
		this.chatRoom = null;
		this.applyLayout();
	}

	/** Every live session GOD should see / be able to message (foreground + hidden background). */
	private allSessions(): StageTile[] { return [...this.tiles, ...this.hidden]; }

	/** What this workspace's sessions are, for the memory panel to roll process memory onto.
	 *
	 *  Includes hidden tiles: a hidden session is still a live `claude` holding its RAM, and the
	 *  sessions you forget are exactly the ones you are not looking at. Journals are skipped —
	 *  they have no process. */
	memoryClaims(workspaceName: string): SessionClaim[] {
		const out: SessionClaim[] = [];
		for (const t of [...this.tiles, ...this.hidden]) {
			if (t.isJournal) continue;
			const tt = t as TerminalTile;
			out.push({
				key: `${this.deps.group}:${tt.tileId}`,
				name: tt.name,
				workspaceId: this.deps.group,
				workspaceName,
				repo: tt.repoName,
				branch: tt.isFolder ? '(folder)' : tt.branch,
				pid: tt.sidecarPid,
				busy: tt.isBusy,
				idleSince: tt.idleSince,
				hidden: this.hidden.includes(t),
			});
		}
		return out;
	}

	/** What auto-close needs to know about one session that the memory report cannot see — the
	 *  tile id is the tail of the key memoryClaims() gives it. A journal is described as one, so
	 *  the rule rejects it by what it is rather than by being absent. Undefined for no such tile.
	 *  Per tile rather than a whole-floor map: recentOutput() reads the xterm buffer, and only
	 *  the sessions idle past the threshold are ever asked. */
	autoCloseFacts(tileId: number): SessionFacts | undefined {
		const t = [...this.tiles, ...this.hidden].find((x) => x.tileId === tileId);
		if (!t) return undefined;
		if (t.isJournal) return { kind: 'journal', output: '', touchedAt: null, held: false };
		const tt = t as TerminalTile;
		return {
			kind: tt.isFolder ? 'folder' : 'worker',
			output: tt.recentOutput(),
			touchedAt: tt.touchedAt,
			held: this.lockedTileId === tt.tileId,
		};
	}

	/** A person chose this tile — center, cycle, lock, reveal. Programmatic centering (a steal,
	 *  autoCenter) deliberately does NOT count: the app looking at a tile is not Simon looking. */
	private touchTile(id: number): void {
		const t = [...this.tiles, ...this.hidden].find((x) => x.tileId === id);
		if (t && !t.isJournal) (t as TerminalTile).touch();
	}

	/** End a session from the memory panel WITHOUT destroying its work.
	 *
	 *  Deliberately not the tile's × , which deletes the worktree and branch. The panel's whole
	 *  premise is that closing is cheap and reversible: the transcript in ~/.claude/projects is
	 *  keyed by worktree PATH, so deleting the worktree is exactly what would make it
	 *  unresumable. Uncommitted work is parked first (the same `wip:` commit used on teardown,
	 *  undone by Reopen), then the process is killed and the tile leaves the floor. The branch
	 *  and worktree stay, so Reopen in the Coordination panel brings the whole thing back.
	 *
	 *  Returns false if there was no such tile. Callers do the confirming — this does not ask. */
	async endSessionKeepingWork(tileId: number): Promise<boolean> {
		const tile = [...this.tiles, ...this.hidden].find((t) => t.tileId === tileId);
		if (!tile || tile.isJournal) return false;
		const tt = tile as TerminalTile;
		// Parks and nothing else — never removes the worktree or branch, never parks a folder.
		await parkForSessionEnd(tt.worktreePath, tt.isFolder, new Date().toISOString());
		this.tiles = this.tiles.filter((t) => t !== tile);
		this.hidden = this.hidden.filter((t) => t !== tile);
		this.idleTiles.delete(tileId);
		if (this.lockedTileId === tileId) this.lockedTileId = null;
		if (this.centeredId === tileId) this.centeredId = null;
		this.q = rqClose(this.q, tileId).state;
		tile.kill();
		this.sessionChannel?.proposerEnded(tt.sessionId); // its open spawn proposals go stale with it
		await this.persist();
		this.applyLayout();
		this.autoCenter();
		this.board?.refresh();
		return true;
	}

	/** Number of live terminals (foreground + hidden). NOT a safe basis for "does this workspace
	 *  hold anything" — see sessionsAreLive(). */
	terminalCount(): number { return this.tiles.length + this.hidden.length; }

	private sessionsRestored = false;

	/** True once this grid has mounted and restored its persisted sessions, i.e. once the live
	 *  tile list actually reflects what is on disk. A grid that has only been CONSTRUCTED (app.ts
	 *  does that for every workspace at startup) reports zero tiles for a tab holding eighteen
	 *  saved terminals, which is how the close confirm went blind. */
	sessionsAreLive(): boolean { return this.sessionsRestored; }

	/** What closing this workspace would destroy, from LIVE state. Only meaningful when
	 *  sessionsAreLive(); callers read the persisted records otherwise. */
	closeRecords(): CloseRecord[] {
		const out: CloseRecord[] = [...this.tiles, ...this.hidden].map((t) => t.isJournal
			? { kind: 'journal' as const, name: t.name }
			: {
				kind: 'terminal' as const, name: t.name,
				repoName: this.repoNameFor(t), branch: (t as TerminalTile).branch,
				worktreePath: (t as TerminalTile).worktreePath,
				baseBranch: (t as TerminalTile).baseBranch, folder: (t as TerminalTile).isFolder,
			});
		for (let i = 0; i < (this.godConsole ? 1 : 0) + this.extraKanes.length; i++) out.push({ kind: 'god' });
		return out;
	}

	/** The working directory of every live terminal in this grid, hidden ones included — what a
	 *  repo move must refuse to pull out from under. A grid whose sessions were never restored has
	 *  none: its records are on disk, with no process behind them. */
	livePaths(): string[] {
		return [...this.tiles, ...this.hidden].filter((t): t is TerminalTile => t instanceof TerminalTile).map((t) => t.worktreePath);
	}

	/** Repoint the records this grid holds in MEMORY that a repo move relocated. Only the
	 *  unrestored ones: a live tile cannot be in a moved path (the move refuses that), and without
	 *  this the next persist would write the old paths straight back over remapSessionPaths'. */
	remapUnrestored(map: readonly PathMove[], ci: boolean): number {
		const { all, changed } = remapSessionRecords({ u: this.unrestored }, map, ci);
		this.unrestored = all.u!;
		return changed;
	}

	/** Repoint every saved tile in the sessions file — every bucket, closed tabs' tombstones too —
	 *  after a repo move. On the persist chain like every other write to the file. Resolves the
	 *  number of records changed, or null when the file could not be read or written. */
	static remapSessionPaths(sessionsFile: string, map: readonly PathMove[], ci: boolean): Promise<number | null> {
		const run = TerminalsGrid.persistChain.then(async () => {
			let all: Record<string, SessionRecord[]>;
			try { all = JSON.parse(await fs.readFile(sessionsFile, 'utf8')) as Record<string, SessionRecord[]>; }
			catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 0 : null; }
			const out = remapSessionRecords(all, map, ci);
			if (!out.changed) return 0;
			try { await fs.writeFile(sessionsFile, JSON.stringify(out.all, null, 2), 'utf8'); } catch { return null; }
			return out.changed;
		}).catch(() => null);
		TerminalsGrid.persistChain = run.then(() => undefined, () => undefined);
		return run;
	}

	/** A group's persisted records, straight off disk — the honest answer for a workspace whose
	 *  grid has never been mounted. Queued on the same chain as every other sessions-file access
	 *  so it can never read the file mid-persist. */
	static readGroupRecords(sessionsFile: string, group: string): Promise<SessionRecord[]> {
		const run = TerminalsGrid.persistChain.then(async () => {
			try {
				const all = JSON.parse(await fs.readFile(sessionsFile, 'utf8')) as Record<string, SessionRecord[]>;
				const recs = all[group];
				return Array.isArray(recs) ? recs : [];
			} catch { return []; }
		});
		TerminalsGrid.persistChain = run.then(() => undefined, () => undefined);
		return run;
	}

	/** Snapshot of which terminals need attention, for the topbar queue. */
	/** Every live session's identity, role, and the lineage the setting lets a reader see — the
	 *  input the team tree (src/core/team.ts) builds from. The overseer console is included as
	 *  tileId -1 (floorState's id for it) on role `alpha`, so what it spawned nests under it.
	 *  With `v2.recordLineage` off the lineage is empty here while the records still carry it. */
	sessionLineage(): SessionLineageRow[] {
		const on = this.deps.recordLineage ?? true;
		const out: SessionLineageRow[] = [...this.tiles, ...this.hidden].filter((t) => !t.isJournal).map((t) => {
			const tt = t as TerminalTile;
			return { sessionId: tt.sessionId, tileId: tt.tileId, name: tt.name, role: tt.role, ...readLineage(tt.identity, on) };
		});
		if (this.godConsole) out.unshift({ sessionId: this.godConsole.sessionId, tileId: -1, name: this.overseerName, role: 'alpha' });
		return out;
	}

	attentionItems(): AttentionItem[] {
		return classifyAttention((this.allSessions().filter((t) => !t.isJournal) as TerminalTile[]).map((t) => ({
			id: t.tileId, name: t.name, repo: this.repoNameFor(t),
			output: t.recentOutput(), idle: this.idleTiles.has(t.tileId),
		})));
	}

	/** Jump to a terminal by id: un-hide it if hidden, else center + focus it. */
	revealTile(id: number): void {
		this.touchTile(id);
		if (this.treeStage) { this.treeStage.reveal(id); return; }
		if (this.hidden.some((t) => t.tileId === id)) { this.showTile(id); return; }
		if (this.tiles.some((t) => t.tileId === id)) { this.doCenter(id); this.focusCentered(); }
	}

	/** The classifier state the floor feed, the sidebar and the tree stage show. It is classifyOne
	 *  so it cannot drift from the markers and the queue: it was a copy, and missed the busy gate. */
	private tileState(t: StageTile): string {
		return classifyOne(t.recentOutput(), this.idleTiles.has(t.tileId));
	}

	/** Floor snapshot for the phone view: every session (+ Kane) with state + recent output. */
	floorState(): RemoteTerminal[] {
		const out: RemoteTerminal[] = (this.allSessions().filter((t) => !t.isJournal) as TerminalTile[]).map((t) => ({
			id: t.tileId, name: t.name, repo: this.repoNameFor(t), branch: t.branch,
			state: this.tileState(t), output: t.recentOutput().split('\n').slice(-12).join('\n'), remoteOn: t.isRemoteOn,
		}));
		if (this.godConsole) {
			const ko = this.godConsole.recentOutput();
			out.unshift({
				id: -1, name: this.overseerName, repo: '—', branch: '—',
				state: looksLikePrompt(ko) ? 'prompt' : looksLikeMenu(ko) ? 'menu' : 'running',
				output: ko.split('\n').slice(-12).join('\n'), remoteOn: false,
			});
		}
		return out;
	}

	repoNames(): string[] { return this.repos.map((r) => r.name); }

	/** Toggle remote-control on a terminal by id (from the phone). */
	toggleRemoteById(id: number): void {
		const t = this.allSessions().find((x) => x.tileId === id);
		if (t && !t.isJournal) (t as TerminalTile).toggleRemoteControl();
	}

	/** Spawn a worktree terminal for a repo by name, on a base, with a kickoff task. Model/effort
	 *  override the toolbar dropdowns when given (spawnWorktree applies the fallback); name
	 *  overrides the default branch-derived terminal name. */
	async spawnFromName(repoName: string, base: string | null, task: string, model?: string, effort?: string, name?: string, extras: SpawnExtras = {}, onFail?: (reason: string) => void): Promise<TerminalTile | null> {
		const lineage: SessionLineage = { parentSessionId: extras.parentSessionId, workstreamId: extras.workstreamId };
		const repo = this.repos.find((r) => r.name === repoName)
			?? this.repos.find((r) => r.name.toLowerCase() === repoName.toLowerCase());
		if (!repo) { onFail?.(`unknown repo "${repoName}"`); return null; }
		// roleSlug is passed through as given: an unknown or inactive slug falls back to the compiled
		// default inside role-loader, with the reason logged. Checking it against `spawns:` is step 10.
		const roleSlug = extras.roleSlug;
		if (repo.folder) return this.spawnFolder(repo, { task, model, effort, name, roleSlug, lineage, onFail }); // --base is meaningless here
		// gather → plan → execute: the decision is pure (core/isolation.ts); everything below acts on it.
		const plan = this.planIsolation(repo, extras);
		let failed: string | undefined;
		const fail = (r: string): void => { failed = r; onFail?.(r); };
		const gate: SpawnGate = { taskClass: plan.intent.taskClass, rungCeiling: plan.ctx.rungCeiling };
		const tile = await this.executeIsolation(plan, repo, base, { task, model, effort, name, roleSlug, lineage, onFail: fail, gate });
		this.logIsolation(repo, plan, tile, failed);
		return tile;
	}

	/** Append this spawn's decision, and what came of it, to isolation.jsonl. A refusal has no
	 *  outcome to add; a grant that could not be carried out says why. */
	private logIsolation(repo: RepoConfig, plan: IsolationPlan, tile: TerminalTile | null, failed: string | undefined): void {
		const outcome = tile
			? { sessionId: tile.sessionId, cwd: tile.worktreePath }
			: (plan.decision.ok && failed ? { failed } : {});
		appendIsolationRecord(this.coordDir, isolationRecord(repo.name, plan.intent, plan.ctx, plan.decision, outcome));
	}

	/** Carry out one isolation decision for a repo target. A shared-write grant takes its lease
	 *  here, before the session exists; losing that race re-decides with the winner's claim, and
	 *  `plan.decision` is updated to what was actually executed (so isolation.jsonl records it). */
	private async executeIsolation(plan: IsolationPlan, repo: RepoConfig, base: string | null, opts: { task?: string; model?: string; effort?: string; name?: string; roleSlug?: string; lineage?: SessionLineage; onFail: (reason: string) => void; gate?: SpawnGate }): Promise<TerminalTile | null> {
		const { task, model, effort, name, roleSlug, lineage, onFail, gate } = opts;
		const decision = plan.decision;
		if (!decision.ok) {
			const why = `${decision.reason} (holder: ${decision.holder}; path: ${decision.path})`;
			this.deps.toast(`Not spawned in ${repo.name} — ${why}`, 'warn');
			onFail(why);
			return null;
		}
		if (decision.mode === 'shared-readonly') {
			return this.spawnFolder(repo, { task, model, effort, name, roleSlug, lineage, onFail, isolation: 'shared-readonly', cwd: repo.path, gate });
		}
		if (decision.mode === 'scratch') {
			const identity = newIdentity(lineage);
			const cwd = path.join(this.coordDir, 'scratch', identity.sessionId);
			try { await fs.mkdir(cwd, { recursive: true }); } catch (e) {
				onFail?.(`couldn't create a scratch folder: ${(e as Error).message}`);
				return null;
			}
			return this.spawnFolder(repo, { task, model, effort, name, roleSlug, lineage, onFail, isolation: 'scratch', cwd, identity, gate });
		}
		if (decision.mode === 'shared-write') {
			const identity = newIdentity(lineage);
			const claimsDir = claimsDirOf(this.coordDir);
			let took: ReturnType<typeof takeClaim>;
			try {
				ensureClaimsDir(claimsDir);
				took = takeClaim(claimsDir, repo.path, { sessionId: identity.sessionId, holder: name ?? repo.name, mode: 'shared-write', reason: plan.intent.taskClass }, { boardDir: this.coordDir });
			} catch (e) {
				// No lease, no shared-write session: an unreadable store fails closed here too.
				const why = `couldn't take the write lease on ${repo.path}: ${(e as Error).message}`;
				this.deps.toast(`Not spawned in ${repo.name} — ${why}`, 'error');
				onFail(why);
				return null;
			}
			if (!took.ok) {
				// Lost the race since planning. Decide again with the winner's claim: a worktree (FR-12)
				// or, for a release, a refusal naming it.
				plan.decision = redecideAfterLostRace(plan, took.holder, repo.path);
				return this.executeIsolation(plan, repo, base, opts);
			}
			const tile = await this.spawnFolder(repo, { task, model, effort, name, roleSlug, lineage, onFail, isolation: 'shared-write', cwd: repo.path, identity, gate });
			if (!tile) { try { releaseClaim(claimsDir, repo.path, identity.sessionId, { boardDir: this.coordDir }); } catch { /* it expires */ } }
			return tile;
		}
		// 'worktree' — and, defensively, anything unrecognised: a worktree is the answer that cannot collide.
		let baseBranch: string;
		try { baseBranch = base ?? (defaultBranch(await listBranches(repo.path)) ?? 'main'); } catch (e) {
			// Unhandled, this rejected past every caller — and a waiting `cos-coord spawn` got no receipt.
			this.deps.toast(`Couldn't read the branches of ${repo.name}: ${(e as Error).message}`, 'error');
			onFail?.(`couldn't read the branches of ${repo.name}: ${(e as Error).message}`);
			return null;
		}
		return this.spawnWorktree(repo, baseBranch, { task, model, effort, name, roleSlug, lineage, onFail, isolation: 'worktree', gate });
	}

	/** A session ended (its tile closed): give up every write lease it holds — but only from a clean
	 *  checkout (design §2, mitigation 2: how a shell write the hook could not see gets noticed). A
	 *  dirty one keeps its lease, says so, and leaves it to expire by its TTL, since nothing renews
	 *  it any more. Only shared sessions can hold one; a shared-readonly session may have escalated. */
	private async releaseLeases(t: TerminalTile): Promise<void> {
		if (t.isolation !== 'shared-write' && t.isolation !== 'shared-readonly') return;
		const dir = claimsDirOf(this.coordDir);
		let held: ReturnType<typeof claimsOf>;
		try { held = claimsOf(dir, t.sessionId); } catch { return; }
		if (!held.length) return;
		const st = await runCommand('git', ['status', '--porcelain'], { cwd: t.gateCheckout, timeoutMs: 15000 });
		const refusal = releaseRefusal(st.code === 0 ? st.stdout : null, t.gateCheckout);
		if (refusal) {
			this.deps.toast(`${t.name} ended, but its write lease is KEPT — ${refusal}`, 'warn');
			return;
		}
		for (const c of held) { try { releaseClaim(dir, c.path, t.sessionId, { boardDir: this.coordDir }); } catch { /* it expires */ } }
	}

	/** Gather the inputs for one spawn's isolation decision and make it. The IO is reading the
	 *  role file's `authority:` (for the rung ceiling) and the machine-wide `_claims/`; the
	 *  decision itself is pure. An unreadable claim store reads as no claims HERE only because
	 *  nothing here writes: a shared-write grant still has to take its lease (executeIsolation),
	 *  and that take fails closed. */
	private planIsolation(repo: RepoConfig, extras: SpawnExtras, now = Date.now()): IsolationPlan {
		const roleSlug = sessionRoleSlug(extras.roleSlug, false);
		const rungCeiling = rungCeilingOf(loadRoleAuthority(this.deps.roleLibrary?.path, roleSlug));
		const checkout = { id: checkoutIdOf(repo.path), path: repo.path, primary: true };
		const intent = resolveIntent({ taskClass: extras.taskClass, writes: extras.writes, requested: extras.isolation }, checkout, rungCeiling);
		let claims: Claim[] = [];
		try { claims = readClaims(claimsDirOf(this.coordDir)).map(claimOf); } catch { /* see above */ }
		const ctx: IsolationContext = { now, claims, policy: this.deps.isolation ?? DEFAULT_POLICY, rungCeiling, role: roleSlug };
		return { intent, ctx, decision: decideIsolation(intent, ctx) };
	}

	/** Spawn a terminal on a NAMED role, in a folder that need not be one of the floor's repos.
	 *  A folder target, deliberately: the library folder is a vault, not a git repo, and nothing
	 *  about reviewing it wants a worktree or a branch.
	 *
	 *  The only caller today is the agent-instruction view's "Review with Custodian". It checks
	 *  that the role file actually loads before offering the action — a tile whose role failed to
	 *  load falls back to the generic folder-terminal prompt, which would be a session that looks
	 *  like a Custodian and is not one. */
	async spawnRoleTerminal(folderPath: string, roleSlug: string, opts: { name?: string; task?: string; model?: string; effort?: string } = {}): Promise<TerminalTile | null> {
		const name = opts.name ?? roleSlug;
		return this.spawnFolder({ name, path: folderPath, folder: true }, { ...opts, name, roleSlug });
	}

	/** Re-tint every live terminal well for a theme switch (tiles, hidden tiles, Kanes).
	 *  New terminals pick the palette up themselves via activeTerminalPalette(). */
	applyTerminalPalette(p: TerminalPalette): void {
		for (const t of [...this.tiles, ...this.hidden]) if (!t.isJournal) (t as TerminalTile).setTerminalPalette(p);
		this.godConsole?.setTerminalPalette(p);
		for (const k of this.extraKanes) k.console.setTerminalPalette(p);
	}

	/** A session's claude said transcript saving is off. Closing it loses the conversation for
	 *  good and Reopen's --continue cannot bring it back, so this must not stay one line on the
	 *  terminal's own screen — that is how every worker ran without a transcript for ten days.
	 *  Long-lived on purpose; identical toasts from several sessions collapse into one with a count. */
	private warnTranscriptOff(name: string): void {
		this.deps.toast(
			`${name} — transcript saving is OFF: closing it loses the conversation, and Reopen cannot bring it back. Commit its work before you close it.`,
			'error',
			{ durationMs: TRANSCRIPT_OFF_TOAST_MS },
		);
		console.warn(`[wcc] ${name}: claude reports transcript saving is off`);
	}

	/** Toggle the GOD console: spawn on first open, then just show/hide (session persists). */
	private toggleGod(sessionId?: string): void {
		if (!this.godConsole) {
			const godHomeDir = path.join(this.coordDir, '..', '.god', this.deps.group);
			const kane: GodConsole = new GodConsole(
				{ repos: this.repos.map((r) => ({ name: r.name, path: r.path, folder: r.folder })), coordDir: this.coordDir, sidecarPath: this.sidecarPath, godHomeDir, sessionId: sessionId ?? newIdentity().sessionId, sessionEnv: this.deps.sessionEnv, instanceName: this.overseerName, selfImprove: this.deps.godSelfImprove, roleLibraryPath: this.deps.roleLibrary?.path, resume: true, onTranscriptOff: () => this.warnTranscriptOff(this.overseerName), onFocusChange: (f) => { this.focusedKane = f ? kane : (this.focusedKane === kane ? null : this.focusedKane); if (f) this.treeStage?.blurPanel(); } },
				() => this.hideGod(),
			);
			this.godConsole = kane;
			void this.persist(); // record Kane's existence so the next launch reopens him
			if (this.stageWrapEl) this.godConsole.render(this.stageWrapEl);
			this.godVisible = true;
			this.startFloorFeed();
			this.godBtn?.toggleClass('cos-god-on', true);
			this.applyLayout();
			this.godConsole.focus();
			return;
		}
		if (this.godVisible) this.hideGod();
		else this.showGod();
	}

	/** Alt+K: open Kane if needed and put the cursor in his terminal. Never closes him. */
	private openKane(): void {
		if (!this.godConsole) { this.toggleGod(); return; } // first open creates + focuses
		if (!this.godVisible) this.showGod();               // setVisible(true) refits + refocuses
		this.godConsole.focus();
	}

	/** Dock an ADDITIONAL Kane console — its own session + home dir. Duplicates persist exactly
	 *  like the primary: the instance number goes into the sessions file and the next launch
	 *  reopens the console, --continue-ing its own .god/<group>-N conversation. The × disposes it
	 *  and drops the record; the transcript on disk is left alone.
	 *  Pass `index` to reopen a persisted duplicate; omit it for a user-created one, which takes
	 *  the next unclaimed number and gets the focus. */
	private addKane(index?: number, sessionId?: string): void {
		const n = index ?? this.kaneSeq + 1;
		if (this.extraKanes.some((k) => k.n === n)) return; // already live — never two consoles on one home dir
		this.kaneSeq = Math.max(this.kaneSeq, n);
		const godHomeDir = path.join(this.coordDir, '..', '.god', `${this.deps.group}-${n}`);
		const kane = new GodConsole(
			{
				repos: this.repos.map((r) => ({ name: r.name, path: r.path, folder: r.folder })),
				coordDir: this.coordDir,
				sidecarPath: this.sidecarPath,
				godHomeDir,
				sessionId: sessionId ?? newIdentity().sessionId,
				sessionEnv: this.deps.sessionEnv,
				selfImprove: this.deps.godSelfImprove,
				roleLibraryPath: this.deps.roleLibrary?.path,
				// Same as the primary: --continue picks this duplicate's own conversation back up,
				// falling back to a fresh session when there is nothing to resume yet.
				resume: true,
				onFocusChange: (f) => { this.focusedKane = f ? kane : (this.focusedKane === kane ? null : this.focusedKane); if (f) this.treeStage?.blurPanel(); },
				instanceName: `${this.overseerName} ${n}`,
				onTranscriptOff: () => this.warnTranscriptOff(`${this.overseerName} ${n}`),
				terminalId: String(-n),
			},
			() => {
				kane.dispose();
				this.extraKanes = this.extraKanes.filter((k) => k.console !== kane);
				void this.persist(); // × closes it for good — drop the record so it doesn't reopen
				this.applyLayout();
			},
		);
		if (this.stageWrapEl) kane.render(this.stageWrapEl);
		this.extraKanes.push({ n, console: kane });
		void this.persist(); // record its existence so the next launch reopens it
		this.startFloorFeed();
		this.applyLayout();
		if (index === undefined) kane.focus(); // a restore must not steal focus from the tiles coming back
	}

	/** Ping the primary Kane and every duplicate (they share the god role — any of them
	 *  may have registered the watch or flipped the personality). */
	private notifyKanes(text: string): void {
		this.godConsole?.notify(text);
		for (const k of this.extraKanes) k.console.notify(text);
	}

	/** Restart every live claude session in this workspace in place (--continue, fresh
	 *  fallback) — visible + hidden terminals and every Kane console; journals have no
	 *  session. The account switch uses this so ACTIVE terminals move to the new session
	 *  env, not just future spawns. */
	restartSessions(): void {
		for (const t of [...this.tiles, ...this.hidden]) if (!t.isJournal) (t as TerminalTile).restartInPlace();
		this.godConsole?.restartInPlace();
		for (const k of this.extraKanes) k.console.restartInPlace();
	}

	private showGod(): void {
		this.godVisible = true;
		this.godConsole?.setVisible(true);
		this.startFloorFeed();
		this.godBtn?.toggleClass('cos-god-on', true);
		this.applyLayout();
	}

	/** Ensure Kane's panel is open + focused — used by the Coordination panel's background-tasks
	 *  list to jump to Kane's own runs (tileId 0, which isn't a real tile in `this.tiles`). */
	private focusGod(): void {
		if (!this.godConsole || !this.godVisible) this.toggleGod();
		this.godConsole?.focus();
	}

	private hideGod(): void {
		this.godVisible = false;
		this.godConsole?.setVisible(false);
		// Deliberately NOT stopping the feed. Hiding the panel must not blind/mute Kane — his
		// session stays alive while hidden, so snapshots + outbox draining keep running. The feed
		// is started on GOD-console create/show and stopped only in dispose().
		this.godBtn?.toggleClass('cos-god-on', false);
		this.applyLayout();
	}

	private floorDir(): string { return path.join(this.coordDir, 'floor'); }
	private outboxDir(): string { return path.join(this.coordDir, 'god-outbox'); }
	private connectorsRootDir(): string { return path.join(this.coordDir, 'connectors'); }

	/** Drain whatever's waiting in the GOD outbox, then watch for new drops. Idempotent, and
	 *  deliberately independent of the overseer console's lifetime (see the constructor). */
	private armOutbox(): void {
		if (this.godOutboxWatcher) return;
		try {
			const out = this.outboxDir();
			fsSync.mkdirSync(out, { recursive: true });
			this.drainOutbox();
			this.godOutboxWatcher = watchDir(out, {}, () => this.drainOutbox(), (err, w) => {
				// No re-arm here. startFloorFeed() calls armOutbox() every time the overseer console is
				// created or shown, and armOutbox's guard re-arms a null handle. Until then the outbox is
				// not drained, and the warning says so.
				if (this.godOutboxWatcher === w) this.godOutboxWatcher = null;
				console.warn(`[grid] god outbox watcher on ${out} stopped (${describeWatchError(err)}); the outbox is not drained until the overseer console is next shown`);
			});
		} catch { /* outbox unavailable */ }
	}

	/** Drain whatever's waiting for every connector (registered or not — an unregistered drop
	 *  still needs a rejected receipt), then watch for new drops anywhere under connectors/.
	 *  `recursive: true` picks up requests dropped into a connector id nobody has spawned a
	 *  subdirectory for yet; Node supports it natively on both platforms this app ships for
	 *  (Windows, macOS) so there's no need for a second, per-connector watcher. */
	private armConnectors(): void {
		if (this.connectorsWatcher) return;
		try {
			const root = this.connectorsRootDir();
			fsSync.mkdirSync(root, { recursive: true });
			this.drainConnectors();
			this.connectorsWatcher = watchDir(root, { recursive: true }, () => this.drainConnectors(), (err, w) => this.connectorsWatcherLost(root, err, w));
		} catch { /* connectors unavailable */ }
	}

	/** The connectors watcher errored and has been closed. Connector requests wait on it and must not
	 *  depend on the overseer console being shown, so this re-arms it ONCE after CONNECTORS_REARM_MS.
	 *  armConnectors() recreates the directory and drains whatever arrived in the meantime. If it
	 *  fails a second time it stays down until startFloorFeed() next runs (the overseer console is
	 *  created or shown), and the warning says so. There is no retry loop. */
	private connectorsWatcherLost(root: string, err: Error, w: import('fs').FSWatcher): void {
		if (this.connectorsWatcher === w) this.connectorsWatcher = null;
		const why = describeWatchError(err);
		if (this.connectorsRearmed) {
			console.warn(`[grid] connectors watcher on ${root} stopped again (${why}); not re-arming, so connector requests are not drained until the overseer console is next shown`);
			return;
		}
		this.connectorsRearmed = true;
		console.warn(`[grid] connectors watcher on ${root} stopped (${why}); re-arming once`);
		this.connectorsRearmTimer = window.setTimeout(() => { this.connectorsRearmTimer = null; this.armConnectors(); }, CONNECTORS_REARM_MS);
	}

	/** Every live session as the request channel sees it: the app's own records, overseer included.
	 *  The role is the one on the record — never anything the session's environment says. */
	floorSessions(): FloorSession[] {
		const on = this.deps.recordLineage ?? true;
		const out: FloorSession[] = this.allSessions().filter((t) => !t.isJournal).map((t) => {
			const tt = t as TerminalTile;
			const { parentSessionId: parent, workstreamId } = readLineage(tt.identity, on);
			return { key: tt.tileId, sessionId: tt.sessionId, role: tt.role, name: tt.name, ...(tt.repoName ? { repoName: tt.repoName } : {}), ...(parent ? { parentSessionId: parent } : {}), ...(workstreamId ? { workstreamId } : {}) };
		});
		if (this.godConsole) out.unshift({ key: -1, sessionId: this.godConsole.sessionId, role: 'alpha', name: this.overseerName });
		return out;
	}

	/** Every spawn proposal in this workspace's coordination directory, folded (read-only). */
	spawnProposals(): SpawnProposal[] { return readProposals(this.coordDir); }

	/** This workspace's workstreams, folded from workstreams.jsonl (read-only — the CLI owns it). */
	workstreams(): Workstream[] {
		return foldCached(path.join(this.coordDir, 'workstreams.jsonl'), foldWorkstreams);
	}

	/** The Project panel's Accept / Decline, acting for the proposal's addressee (session-channel.ts). */
	decideProposal(id: string, decision: 'accept' | 'decline', reason?: string): Promise<{ ok: true; message: string } | { ok: false; reason: string }> {
		return this.sessionChannel?.decideForAddressee(id, decision, reason) ?? Promise.resolve({ ok: false, reason: 'this workspace\'s request channel is not running' });
	}

	/** Would Accept pass right now? The same evaluation, no spawn. */
	previewProposal(id: string): { ok: true } | { ok: false; reason: string } {
		return this.sessionChannel?.previewAccept(id) ?? { ok: false, reason: 'this workspace\'s request channel is not running' };
	}

	/** px per cell + chrome from a live terminal, and the stage's current width — the Project panel's
	 *  pin rule is the same inequality the layout uses (minTileSize), never a pixel breakpoint. */
	layoutFacts(): { metrics: CellMetrics; stageW: number | null } {
		return { metrics: this.cellMetrics(), stageW: this.stageEl?.clientWidth ?? null };
	}

	/** The active role files, as delegation reads them (cached, see delegation-roles.ts). */
	delegationRoles(): RoleLookup { return delegationLookup(this.deps.roleLibrary?.path); }

	/** The sessionId behind a tile id (-1 = the overseer console), for opening a Manager view. */
	sessionIdOfTile(tileId: number): string | undefined {
		if (tileId === -1) return this.godConsole?.sessionId;
		const t = this.allSessions().find((x) => x.tileId === tileId && !x.isJournal) as TerminalTile | undefined;
		return t?.sessionId;
	}

	private armSessionChannel(): void {
		if (this.sessionChannel) return;
		this.sessionChannel = new SessionChannel({
			coordDir: this.coordDir,
			enabled: () => this.deps.managers?.() ?? false,
			lookup: () => delegationLookup(this.deps.roleLibrary?.path),
			floor: () => this.floorSessions(),
			repos: () => this.repos.map((r) => ({ name: r.name, folder: r.folder })),
			spawn: (plan) => this.spawnForSession(plan),
			tell: async (terminal, message) => {
				const tile = this.allSessions().find((t) => t.name === terminal && !t.isJournal);
				if (!tile) return { ok: false, reason: `"${terminal}" is no longer a live terminal` };
				return this.deliverTellQueued(tile as TerminalTile, message);
			},
			assign: (targetSessionId, parentSessionId) => {
				const tile = this.allSessions().find((t) => !t.isJournal && (t as TerminalTile).sessionId === targetSessionId) as TerminalTile | undefined;
				if (!tile) return false;
				tile.setParentSessionId(parentSessionId);
				void this.persist();
				return true;
			},
		});
		this.sessionChannel.arm();
	}

	/** A spawn a manager asked for and checkDelegation allowed: the same spawnFromName every other
	 *  path uses, with the requester recorded as the parent. */
	private async spawnForSession(plan: SpawnPlan): Promise<{ ok: true; spawned: SpawnedInfo } | { ok: false; reason: string }> {
		let failReason = `couldn't spawn in "${plan.repo}"`;
		const tile = await this.spawnFromName(plan.repo, plan.base, plan.task, plan.model ?? undefined, plan.effort ?? undefined, plan.name ?? undefined, {
			parentSessionId: plan.parentSessionId,
			...(plan.workstreamId ? { workstreamId: plan.workstreamId } : {}),
			...(plan.roleSlug ? { roleSlug: plan.roleSlug } : {}),
			...(plan.taskClass ? { taskClass: plan.taskClass } : {}),
			...(plan.writes ? { writes: plan.writes } : {}),
			...(plan.isolation ? { isolation: plan.isolation } : {}),
		}, (r) => { failReason = r; });
		if (!tile) return { ok: false, reason: failReason };
		return { ok: true, spawned: { terminal: tile.name, branch: tile.branch, sessionId: tile.sessionId, ...(tile.isolation ? { mode: tile.isolation } : {}) } };
	}

	/** Begin writing terminal snapshots while the console is open. The outbox and connectors watchers
	 *  are already armed from construction; this (re-)confirms both, cheaply, via their own guards, so
	 *  everything stopFloorFeed() closes is armed again here. Each guard returns early on a live
	 *  handle, so a start never stacks a second watcher. */
	private startFloorFeed(): void {
		this.writeFloorSnapshot();
		if (this.floorTimer === null) this.floorTimer = window.setInterval(() => this.writeFloorSnapshot(), FLOOR_FEED_MS);
		this.armOutbox();
		this.armConnectors();
	}

	private stopFloorFeed(): void {
		if (this.floorTimer !== null) { window.clearInterval(this.floorTimer); this.floorTimer = null; }
		this.godOutboxWatcher?.close(); this.godOutboxWatcher = null;
		this.connectorsWatcher?.close(); this.connectorsWatcher = null;
		if (this.connectorsRearmTimer !== null) { window.clearTimeout(this.connectorsRearmTimer); this.connectorsRearmTimer = null; }
	}

	/** Dump each live session's recent output to coordDir/floor/<id>-<slug>.md + an INDEX.md,
	 *  and the same roster as JSON in state.json (floor-state.ts) — one pass, so the markdown and
	 *  the JSON are always the same snapshot; prune snapshots for sessions that have since closed. */
	private writeFloorSnapshot(): void {
		try {
			const dir = this.floorDir();
			fsSync.mkdirSync(dir, { recursive: true });
			const now = Date.now();
			const sessions = this.allSessions();
			const live = new Set<string>(['INDEX.md']);
			const snapshotFiles = new Map<StageTile, string>();
			for (const t of sessions) {
				if (t.isJournal) continue; // journals have no worktree snapshot
				const tt = t as TerminalTile;
				const fname = `${tt.tileId}-${godSlug(tt.name)}.md`;
				live.add(fname);
				snapshotFiles.set(t, fname);
				const body = formatFloorSnapshot(
					{ name: tt.name, repo: this.repoNameFor(tt), branch: tt.branch, worktreePath: tt.worktreePath, ts: now },
					tt.recentOutput(),
				);
				fsSync.writeFileSync(path.join(dir, fname), body, 'utf8');
			}
			fsSync.writeFileSync(path.join(dir, 'INDEX.md'),
				formatFloorIndex(sessions.map((t) => ({ id: t.tileId, name: t.name, repo: this.repoNameFor(t), branch: t.branch }))), 'utf8');
			this.writeFloorState(dir, now, sessions, snapshotFiles);
			for (const f of fsSync.readdirSync(dir)) if (f.endsWith('.md') && !live.has(f)) { try { fsSync.unlinkSync(path.join(dir, f)); } catch { /* ignore */ } }
		} catch { /* best effort */ }
	}

	/** `floor/state.json` for callers outside the app (see floor-state.ts). Temp-then-rename,
	 *  unlike INDEX.md beside it: a program polling this must never read half a file. */
	private writeFloorState(dir: string, now: number, sessions: StageTile[], snapshotFiles: Map<StageTile, string>): void {
		const overseers = [
			...(this.godConsole ? [{ id: 0, name: this.overseerName }] : []),
			...this.extraKanes.map((k) => ({ id: -k.n, name: `${this.overseerName} ${k.n}` })),
		];
		const state = buildFloorState({
			workspaceId: this.deps.group,
			ts: now,
			intervalMs: FLOOR_FEED_MS,
			sessions: [
				...sessions.map((t) => t.isJournal
					? { id: t.tileId, name: t.name, kind: 'journal' as const, repo: null, branch: null, worktreePath: null, busy: null, hidden: this.hidden.includes(t), snapshotFile: null }
					: { id: t.tileId, name: t.name, kind: 'terminal' as const, repo: this.repoNameFor(t), branch: t.branch, worktreePath: (t as TerminalTile).worktreePath,
						busy: (t as TerminalTile).isBusy, hidden: this.hidden.includes(t), snapshotFile: snapshotFiles.get(t) ?? null }),
				...overseers.map((o) => ({ ...o, kind: 'god' as const, repo: null, branch: null, worktreePath: null, busy: null, hidden: false, snapshotFile: null })),
			],
			scannedAt: this.lastScanDoneAt || null,
			worktrees: this.lastEntries,
		});
		const dest = path.join(dir, FLOOR_STATE_FILE);
		const tmp = `${dest}.tmp`;
		fsSync.writeFileSync(tmp, renderFloorState(state), 'utf8');
		fsSync.renameSync(tmp, dest);
	}

	/** The repo name a session belongs to (matches the scan/registry mapping).
	 *
	 *  The tile CARRIES the target it was spawned from, and persists it, so trust that first.
	 *  Resolving only through the worktree scan reported '?' for any tile newer than the last
	 *  sweep (it runs every 30s) — and permanently for folder targets, which scanWorktrees skips
	 *  entirely because they have no worktrees to list. The scan stays as the fallback for a
	 *  record restored without a repo name. */
	private repoNameFor(t: StageTile): string {
		if (t.isJournal) return 'journal';
		const tt = t as TerminalTile;
		if (tt.repoName) return tt.repoName;
		const e = this.lastEntries.find((x) => samePath(x.path, tt.worktreePath, CI));
		return e ? e.repo : '?';
	}

	/** Deliver any pending GOD→worker messages, then archive them to .done/. */
	private drainOutbox(): void {
		const out = this.outboxDir();
		let files: string[] = [];
		try { files = fsSync.readdirSync(out).filter((f) => f.endsWith('.json')); } catch { return; }
		if (!files.length) return;
		const sessions = this.allSessions();
		const names = sessions.map((t) => t.name);
		const done = path.join(out, '.done');
		try { fsSync.mkdirSync(done, { recursive: true }); } catch { /* ignore */ }
		for (const f of files) {
			const full = path.join(out, f);
			let text = '';
			try { text = fsSync.readFileSync(full, 'utf8'); } catch { continue; }
			// Claim it before acting, as the connector drain does: whichever side moves or removes the
			// file first owns it. `cos-coord new-tab` withdraws a request nobody picked up by unlinking
			// it, so a tab cannot appear hours later when the app is next started.
			let claimed = false;
			try { fsSync.renameSync(full, path.join(done, f)); claimed = true; } catch { try { fsSync.unlinkSync(full); claimed = true; } catch { /* withdrawn */ } }
			if (!claimed) continue;
			const msg = parseOutboxMessage(text);
			// The id a `tell`'s receipt is filed under (see writeTellReceipt) — the request file's
			// own name, which `cos-coord tell` already knows because store.tell() returned it.
			const id = f.replace(/\.json$/, '');
			if (msg) this.dispatchOutbox(msg, names, id);
			// A message that fails to parse (bad JSON, unknown/missing required fields — e.g. a
			// hand-written external drop) used to just get archived, indistinguishable from one
			// that dispatched fine. That's the same silent-no-op shape as an unresolved tell/watch
			// target, so it gets the same treatment.
			else this.writeGodInbox(`dropped an unreadable god-outbox message (${f}): ${text.slice(0, 200)}`);
		}
	}

	/** Act on one parsed Kane command (tell a worker / register a watch / spawn a terminal).
	 *  `id` names the receipt a `tell` writes once delivery is verified — see deliverTellQueued. */
	private dispatchOutbox(msg: OutboxMessage, liveNames: string[], id: string): void {
		if (msg.kind === 'tell') {
			const name = resolveTellTarget(msg.target, liveNames);
			const tile = name ? this.allSessions().find((t) => t.name === name) : undefined;
			if (tile && !tile.isJournal) {
				void this.deliverTellQueued(tile as TerminalTile, msg.message).then((r) => {
					this.writeTellReceipt(id, r);
					if (!r.ok) this.writeGodInbox(`tell to "${name}" was NOT delivered — ${r.reason}`);
				});
			} else {
				const reason = `could not deliver to "${msg.target}" — not a live terminal. Live: ${liveNames.join(', ') || '(none)'}`;
				this.writeGodInbox(reason);
				this.writeTellReceipt(id, { ok: false, reason });
			}
		} else if (msg.kind === 'watch') {
			const name = resolveTellTarget(msg.target, liveNames);
			if (name) this.watchers.push({ target: name, note: msg.note });
			else this.writeGodInbox(`cannot watch "${msg.target}" — not a live terminal. Live: ${liveNames.join(', ') || '(none)'}`);
		} else if (msg.kind === 'personality') {
			this.togglePersonality();
		} else if (msg.kind === 'rename') {
			const name = resolveTellTarget(msg.target, liveNames);
			const tile = name ? this.allSessions().find((t) => t.name === name) : undefined;
			if (tile && !tile.isJournal) {
				(tile as TerminalTile).setName(msg.name);
				// Watchers match on terminal name — retarget them so a rename can't strand a watch.
				this.watchers = remapWatchers(this.watchers, name!, msg.name);
			} else {
				this.writeGodInbox(`cannot rename "${msg.target}" — not a live terminal. Live: ${liveNames.join(', ') || '(none)'}`);
			}
		} else if (msg.kind === 'close') {
			void this.closeFromKane(msg.target, id);
		} else if (msg.kind === 'new-tab') {
			void this.newTabFromKane(msg.request, id);
		} else {
			void this.spawnFromKane(msg.repo, msg.base, msg.task, msg.model, msg.effort, msg.name, spawnExtrasOf(msg), id);
		}
	}

	/** Kane's `close`: end one named worker session through endSessionKeepingWork, the same
	 *  work-keeping path as the memory panel's End (NOT the tile's ×, which deletes the worktree
	 *  and with it the transcript's key). The outcome goes on a receipt that `cos-coord close` blocks
	 *  on, like `tell`'s, so a close that did not happen can't read as success. */
	private async closeFromKane(target: string, id: string): Promise<void> {
		const sessions = this.allSessions();
		const plan = planClose(target, [
			...sessions.map((t): CloseCandidate => t.isJournal
				? { name: t.name, kind: 'journal', busy: false }
				: { name: t.name, kind: 'terminal', busy: (t as TerminalTile).isBusy }),
			...[...(this.godConsole ? [this.overseerName] : []), ...this.extraKanes.map((k) => `${this.overseerName} ${k.n}`)]
				.map((name): CloseCandidate => ({ name, kind: 'overseer', busy: false })),
		]);
		if (!plan.ok) {
			this.writeGodInbox(`close refused — ${plan.reason}`);
			this.writeTellReceipt(id, plan);
			return;
		}
		const tile = sessions.find((t) => t.name === plan.name && !t.isJournal);
		if (!tile || !(await this.endSessionKeepingWork(tile.tileId))) {
			const reason = `"${plan.name}" was NOT closed — it left the floor before the close ran`;
			this.writeGodInbox(`close failed — ${reason}`);
			this.writeTellReceipt(id, { ok: false, reason });
			return;
		}
		// A watch on a session that no longer exists would never fire; drop it and say so.
		const dropped = this.watchers.filter((w) => w.target === plan.name).length;
		this.watchers = this.watchers.filter((w) => w.target !== plan.name);
		this.writeTellReceipt(id, { ok: true, message: closeResultText(plan.name, plan.busy, dropped) });
	}

	/** Kane's `new-tab`: validate, hand it to the app, and file the outcome on the receipt
	 *  `cos-coord new-tab` blocks on — the same seam as `tell` and `close`. */
	private async newTabFromKane(request: Record<string, unknown>, id: string): Promise<void> {
		const out = await this.runNewTab(request, this.overseerName);
		if (!out.ok) this.writeGodInbox(`new-tab refused — ${out.reason}`);
		this.writeTellReceipt(id, out.ok
			? { ok: true, message: newTabSummary(out.result), newTab: out.result }
			: { ok: false, reason: out.reason, ...(out.leftOnDisk ? { leftOnDisk: out.leftOnDisk } : {}) });
	}

	/** The part both channels share: field validation, then the app's newTab. Never throws. A
	 *  connector's fields were validated by evaluateConnectorRequest already; again is harmless. */
	private async runNewTab(request: Record<string, unknown> | NewTabFields, by: string): Promise<NewTabOutcome> {
		const f = parseNewTabFields(request as unknown as Record<string, unknown>);
		if (!f.ok) return { ok: false, reason: f.reason };
		if (!this.deps.newTab) return { ok: false, reason: 'this window cannot create tabs' };
		try { return await this.deps.newTab(f.fields, by); }
		catch (e) { return { ok: false, reason: `new-tab failed: ${(e as Error).message}` }; }
	}

	/** Drain every connector subdirectory's requests, then prune its stale receipts. Both are
	 *  cheap no-ops when there's nothing to do, so re-running this on every fs event is fine. */
	private drainConnectors(): void {
		const root = this.connectorsRootDir();
		let ids: string[] = [];
		try { ids = fsSync.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return; }
		for (const connectorId of ids) {
			this.drainConnectorRequests(connectorId);
			this.pruneConnectorReceipts(connectorId);
		}
	}

	/** Deliver (or reject) whatever's waiting in one connector's requests/, then archive the
	 *  request files to .done/ — same shape as drainOutbox, but the receipt is written separately
	 *  (keyed by the request's own `id`, not the filename) since accepting a spawn needs an await
	 *  before the terminal name it reports back is known. */
	private drainConnectorRequests(connectorId: string): void {
		const reqDir = path.join(this.connectorsRootDir(), connectorId, 'requests');
		let files: string[] = [];
		try { files = fsSync.readdirSync(reqDir).filter((f) => f.endsWith('.json')); } catch { return; }
		if (!files.length) return;
		const done = path.join(reqDir, '.done');
		try { fsSync.mkdirSync(done, { recursive: true }); } catch { /* ignore */ }
		for (const f of files) {
			const full = path.join(reqDir, f);
			let text = '';
			try { text = fsSync.readFileSync(full, 'utf8'); } catch { continue; }
			// Claim it before acting: whichever side moves or removes the file first owns it. A sender
			// that gave up waiting withdraws an unread request by unlinking it (wcc-client does, so a
			// spawn can't fire hours later) — if that won the race, this request is not ours to act on.
			let claimed = false;
			try { fsSync.renameSync(full, path.join(done, f)); claimed = true; } catch { try { fsSync.unlinkSync(full); claimed = true; } catch { /* withdrawn */ } }
			if (claimed) void this.handleConnectorRequest(connectorId, text);
		}
	}

	/** Evaluate one connector request (pure decision in connectors.ts), then either act — spawn a
	 *  terminal, or deliver a message into a live one — and report the terminal it actually
	 *  touched, or write a rejected receipt with a reason. Never nothing: that silent-drop shape
	 *  (`cos-coord spawn` used to exit 0 without acting) is the exact failure this channel exists
	 *  to eliminate. */
	private async handleConnectorRequest(connectorId: string, text: string): Promise<void> {
		const outcome = evaluateConnectorRequest(text, {
			connectorId,
			registeredConnectorIds: this.connectors.map((c) => c.id),
			grants: this.connectors.find((c) => c.id === connectorId)?.grants ?? [],
			knownRepoNames: this.repos.map((r) => r.name),
			liveTerminals: this.allSessions().map((t) => ({ name: t.name, isJournal: t.isJournal })),
		});
		if (outcome.status === 'rejected') {
			// No recoverable id (unparseable JSON, or no "id" field at all) — nothing to name a
			// receipt file after, so there's nothing more to do than drop it, same as the outbox.
			if (outcome.id) this.writeConnectorReceipt(connectorId, { v: 1, id: outcome.id, status: 'rejected', reason: outcome.reason, handledMs: Date.now() });
			return;
		}
		const { request } = outcome;
		if (request.kind === 'new-tab') {
			const label = this.connectors.find((c) => c.id === connectorId)?.label ?? connectorId;
			const out = await this.runNewTab(request.fields, label);
			this.writeConnectorReceipt(connectorId, out.ok
				? { v: 1, id: request.id, status: 'accepted', newTab: out.result, handledMs: Date.now() }
				: { v: 1, id: request.id, status: 'rejected', reason: out.reason, ...(out.leftOnDisk ? { leftOnDisk: out.leftOnDisk } : {}), handledMs: Date.now() });
			return;
		}
		if (request.kind === 'tell') {
			// Resolved against the roster moments ago, in evaluateConnectorRequest — re-check here
			// rather than trust it blindly, since draining is async and the tile could have closed
			// (or been renamed into a journal, impossible today but not worth assuming) in between.
			// No busy/idle check: delivery means "typed into the terminal", same as Kane's own tell —
			// a Claude Code session queues input typed while it's mid-task, it doesn't drop it.
			const tile = this.allSessions().find((t) => t.name === request.terminal);
			if (tile && !tile.isJournal) {
				// Same seam Kane's own `tell` uses (deliverTellQueued → attemptTellDelivery →
				// TerminalTile.deliverLine), not a second one: a connector `tell` and a Kane `tell`
				// landing on the same terminal close together still deliver in order, and this
				// receipt is written no sooner than Kane's own is — only once delivery is actually
				// confirmed (or the retry window gives up), not the moment sendLine was called. Until
				// then the receipt file simply doesn't exist yet; Brain 2.0's parser already reads a
				// missing receipt as "unanswered", so there's no need for a third status value here.
				const r = await this.deliverTellQueued(tile as TerminalTile, request.message);
				if (r.ok) {
					this.writeConnectorReceipt(connectorId, { v: 1, id: request.id, status: 'accepted', terminalName: tile.name, handledMs: Date.now() });
				} else {
					this.writeConnectorReceipt(connectorId, { v: 1, id: request.id, status: 'rejected', reason: r.reason ?? 'delivery failed', handledMs: Date.now() });
				}
			} else {
				this.writeConnectorReceipt(connectorId, { v: 1, id: request.id, status: 'rejected', reason: `"${request.terminal}" is no longer a live terminal`, handledMs: Date.now() });
			}
			return;
		}
		const tile = await this.spawnFromName(request.repo, request.base, request.task, request.model ?? undefined, request.effort ?? undefined, request.name ?? undefined);
		if (tile) {
			this.writeConnectorReceipt(connectorId, { v: 1, id: request.id, status: 'accepted', terminalName: tile.name, handledMs: Date.now() });
		} else {
			this.writeConnectorReceipt(connectorId, { v: 1, id: request.id, status: 'rejected', reason: `couldn't spawn in repo "${request.repo}" — see the app's toast for detail`, handledMs: Date.now() });
		}
	}

	/** Write one receipt, temp-then-renamed like every other atomic write in this file. */
	private writeConnectorReceipt(connectorId: string, receipt: ConnectorReceipt): void {
		try {
			const dir = path.join(this.connectorsRootDir(), connectorId, 'receipts');
			fsSync.mkdirSync(dir, { recursive: true });
			const fname = receiptFilename(receipt.id);
			const tmp = path.join(dir, `.${fname}.tmp`);
			fsSync.writeFileSync(tmp, JSON.stringify(receipt), 'utf8');
			fsSync.renameSync(tmp, path.join(dir, fname));
		} catch { /* best effort */ }
	}

	/** Receipts are the connector's to clean up; prune anything older than ~7 days on drain so
	 *  the directory cannot grow forever if a connector never reads them. */
	private pruneConnectorReceipts(connectorId: string): void {
		const dir = path.join(this.connectorsRootDir(), connectorId, 'receipts');
		let files: string[] = [];
		try { files = fsSync.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return; }
		const now = Date.now();
		for (const f of files) {
			const full = path.join(dir, f);
			try {
				const body = JSON.parse(fsSync.readFileSync(full, 'utf8')) as { handledMs?: unknown };
				const handledMs = typeof body.handledMs === 'number' ? body.handledMs : fsSync.statSync(full).mtimeMs;
				if (isReceiptStale(handledMs, now)) fsSync.unlinkSync(full);
			} catch { /* malformed/unreadable receipt — leave it rather than guess */ }
		}
	}

	/** Flip Kane's personality mode (triggered by his `/personality` command). On = inject the
	 *  forge-master persona + start periodic floor pulses; off = revert to the plain overseer
	 *  voice + stop pulses. State is app-side so the pulse cadence is gated cleanly. */
	private togglePersonality(): void {
		this.kanePersonality = !this.kanePersonality;
		if (this.kanePersonality) {
			this.notifyKanes(kanePersonaOn(this.overseerName));
			this.startPulse();
		} else {
			this.notifyKanes(KANE_PERSONA_OFF);
			this.stopPulse();
		}
	}

	/** Begin nudging Kane for a one-line floor pulse on a fixed cadence (only while he's visible —
	 *  no point pulsing a hidden panel). */
	private startPulse(): void {
		if (this.pulseTimer !== null) return;
		this.pulseTimer = window.setInterval(() => {
			if (this.kanePersonality && this.godVisible) this.notifyKanes(KANE_PULSE);
		}, this.pulseMs);
	}

	private stopPulse(): void {
		if (this.pulseTimer !== null) { window.clearInterval(this.pulseTimer); this.pulseTimer = null; }
	}

	/** A handoff to a worker (tell/watch/rename/spawn) failed after cos-coord already returned
	 *  success — e.g. the target name doesn't match a live terminal. Leave GOD a durable note
	 *  AND push it into his terminal now via notifyKanes, the same channel a fired watch uses —
	 *  otherwise the failure is only discoverable by choosing to read an undocumented file. */
	private writeGodInbox(message: string): void {
		try {
			const inbox = path.join(this.coordDir, 'god-inbox');
			fsSync.mkdirSync(inbox, { recursive: true });
			fsSync.writeFileSync(path.join(inbox, `${Date.now()}-error.md`), message + '\n', 'utf8');
		} catch { /* best effort */ }
		this.notifyKanes(`[error] ${message}`);
	}

	/** Queue a `tell` for delivery to `tile`, FIFO per tile so two tells arriving close together
	 *  can't race each other's retries and land out of order. Resolves once delivery is confirmed
	 *  or the retry window (attemptTellDelivery) gives up. */
	private deliverTellQueued(tile: TerminalTile, message: string): Promise<TellResult> {
		return new Promise((resolve) => {
			const q = this.tellQueues.get(tile.tileId) ?? [];
			q.push({ message, resolve });
			this.tellQueues.set(tile.tileId, q);
			void this.runTellQueue(tile.tileId);
		});
	}

	/** Drain one tile's tell queue in order, one at a time. Re-resolves the *current* live tile
	 *  by id on every entry (not the `tile` object captured at enqueue time) so a queued entry
	 *  outlasting the terminal it was addressed to sees it's gone rather than delivering into a
	 *  stale reference. */
	private async runTellQueue(tileId: number): Promise<void> {
		if (this.tellInFlight.has(tileId)) return; // already draining this tile's queue
		this.tellInFlight.add(tileId);
		try {
			let entry: { message: string; resolve: (r: TellResult) => void } | undefined;
			while ((entry = this.tellQueues.get(tileId)?.shift())) {
				const tile = this.allSessions().find((t) => t.tileId === tileId && !t.isJournal) as TerminalTile | undefined;
				if (!tile) { entry.resolve({ ok: false, reason: 'the terminal closed before this message could be delivered' }); continue; }
				entry.resolve(await this.attemptTellDelivery(tile, entry.message));
			}
		} finally {
			this.tellInFlight.delete(tileId);
			this.tellQueues.delete(tileId);
		}
	}

	/** Try to land `message` on `tile`, retrying on a fixed cadence until it's confirmed
	 *  (TerminalTile.deliverLine) or TELL_MAX_WAIT_MS runs out — bounded so a target that's
	 *  genuinely never coming back doesn't hold this open forever. Gives up immediately, without
	 *  waiting out the rest of the window, once the tile has plainly ended or been closed. */
	private async attemptTellDelivery(tile: TerminalTile, message: string): Promise<TellResult> {
		const deadline = Date.now() + TELL_MAX_WAIT_MS;
		for (let attempt = 1; ; attempt++) {
			if (tile.isEnded || !this.allSessions().includes(tile)) {
				return { ok: false, reason: 'the terminal is not running' };
			}
			if (await tile.deliverLine(message, attempt > 1)) return { ok: true };
			if (Date.now() >= deadline) {
				// Name the draft case specifically: "held back because someone is typing in that
				// terminal" is a different thing to act on than a compacting TUI, and the sender
				// can see the "N waiting" badge on the tile for the rest.
				const why = tile.isDrafting
					? 'someone has unsubmitted typing in its input box — it was NOT typed over'
					: 'the session may be unable to take input right now (e.g. mid-/compact)';
				return { ok: false, reason: `not accepted within ${Math.round(TELL_MAX_WAIT_MS / 1000)}s — ${why}` };
			}
			await delay(TELL_RETRY_INTERVAL_MS);
		}
	}

	/** File the outcome of one `tell` so the CLI process blocked waiting on it (coord-cli.cjs
	 *  `waitForTellReceipt`) can report it honestly instead of assuming the outbox drop succeeded.
	 *  New: no receipt existed for any command before this — see coord-store.cjs's comment.
	 *  `close` files its outcome here too; `message` is the success line the CLI prints. */
	private writeTellReceipt(id: string, r: (TellResult & { message?: string; newTab?: unknown; leftOnDisk?: string }) | SpawnReceipt): void {
		try {
			const dir = path.join(this.outboxDir(), '.receipts');
			fsSync.mkdirSync(dir, { recursive: true });
			fsSync.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(r), 'utf8');
		} catch { /* best effort — the CLI falls back to its own timeout */ }
	}

	/** Center a tile AND give its terminal keyboard focus (so typing goes there). */
	private doCenter(id: number): void {
		if (this.treeStage) { this.treeStage.reveal(id); return; }
		// Navigating to a DIFFERENT tile breaks an individual lock (the only way out of it).
		if (this.lockedTileId !== null && this.lockedTileId !== id) { this.lockedTileId = null; this.refreshLockVisuals(); }
		this.centeredId = id;
		this.applyLayout();
		this.focusCentered();
	}

	/** Toggle the individual lock for a tile: pin it to center until you switch terminals. */
	private toggleLockById(id: number): void {
		if (this.treeStage) { this.treeStage.pinTile(id); return; } // a tile's 🔒 pins its slot
		if (!this.tiles.some((t) => t.tileId === id)) return; // only real terminal tiles
		if (this.lockedTileId === id) { this.lockedTileId = null; this.refreshLockVisuals(); return; }
		this.lockedTileId = id;
		this.touchTile(id);
		this.refreshLockVisuals();
		this.doCenter(id); // lockedTileId === id, so doCenter won't break it
	}

	private refreshLockVisuals(): void {
		this.tiles.forEach((t) => t.setLocked(t.tileId === this.lockedTileId));
	}

	/** Dim tiles whose name / repo / branch don't match the filter box (empty = all lit). */
	private refreshSearch(): void {
		const q = this.searchQuery;
		for (const t of this.tiles) {
			const hay = `${t.name} ${t.repoName} ${t.branch}`.toLowerCase();
			t.setDimmed(q !== '' && !hay.includes(q));
		}
	}

	/** Focus the centered tile and blur every other one, so a stray keystroke can never
	 *  land on a stale terminal (the root cause of "I typed but the previous one got it"). */
	private focusCentered(): void {
		if (this.treeStage) { this.treeStage.refocus(); return; }
		if (this.centeredId === null) return;
		if (this.chatTile && this.chatTile.tileId === this.centeredId) {
			for (const t of this.tiles) t.blur();
			this.chatTile.focus();
			return;
		}
		const tile = this.tiles.find((t) => t.tileId === this.centeredId);
		if (!tile) return;
		for (const t of this.tiles) if (t.tileId !== this.centeredId) t.blur();
		tile.focus();
	}

	/** px per character cell + tile chrome, measured from whichever tile has a live terminal. The
	 *  layout is decided in columns and rows, so it has to be told what a column costs HERE — font
	 *  size and DPI both move that, and the same pixel box is a comfortable terminal on one screen
	 *  and an unusable one on another. Falls back to the 12px defaults when nothing is measurable
	 *  yet (first layout, or a tab holding only a journal tile). */
	private cellMetrics(): CellMetrics {
		for (const t of this.tiles) {
			const m = t.cellMetrics?.();
			if (m) return { ...m, minCols: MIN_TERM_COLS, minRows: MIN_TERM_ROWS };
		}
		return DEFAULT_CELL_METRICS;
	}

	private applyLayout(): void {
		if (this.treeStage) { this.treeStage.layout(); return; }
		if (!this.stageEl || (this.tiles.length === 0 && !this.chatTile)) return;
		const W = this.stageEl.clientWidth || 800;
		const H = this.stageEl.clientHeight || 500;
		const chatId = this.chatTile?.tileId;
		const ids = [...this.tiles.map((t) => t.tileId), ...(chatId !== undefined ? [chatId] : [])];
		// The chat tile is a normal movable participant — centered only when it IS centeredId.
		const centerId = this.centeredId !== null && ids.includes(this.centeredId) ? this.centeredId : null;
		const metrics = this.cellMetrics();
		const mode: LayoutMode = this.toolbar.layout ?? 'auto';
		// Track the Auto band on every layout, whatever the mode: it is what the centred layout uses
		// to pick its satellite edges, and keeping it live means switching back to Auto does not
		// inherit a stale band.
		const band = autoBand(W / Math.max(1, H), this.layoutBand);
		this.layoutBand = band;
		// Auto and Focus honour the spotlight (Focus just gives it more room); Grid/Columns/Rows are
		// the explicit "lay everything out equally, whatever is centred" modes. Nothing here changes
		// WHICH tile is centred — that stays with the ready queue and focus-decider.
		const spotlight = centerId !== null && (mode === 'auto' || mode === 'focus');
		const rects = spotlight
			? centeredLayout(ids, W, H, 8, centerId!, { metrics, band, focus: mode === 'focus' })
			: settledLayout(ids, W, H, 8, { metrics, shape: mode === 'auto' || mode === 'focus' ? autoShape(band, ids.length, W, H, 8, metrics) : shapeForBand(mode, ids.length, W, H, 8, metrics) });
		for (const t of this.tiles) {
			const r = rects.find((x) => x.id === t.tileId);
			if (r) t.setRect(r);
			t.setCentered(t.tileId === centerId);
		}
		if (this.chatTile && chatId !== undefined) {
			const r = rects.find((x) => x.id === chatId);
			if (r) this.chatTile.setRect(r);
			this.chatTile.setCentered(chatId === centerId);
		}
		if (this.stageEl.classList.contains('alt-on')) this.refreshBadges();
		if (this.searchQuery) this.refreshSearch(); // keep newly-laid-out tiles consistent with the filter
	}

	private setMaximized(on: boolean): void {
		this.maximized = on;
		this.stageEl?.toggleClass('cos-terminals-max', on);
		this.maxBtn?.setText(on ? '⛶ Restore' : '⛶ Maximize');
		window.setTimeout(() => { this.applyMaximizeChrome(); this.applyLayout(); }, 40);
	}

	/** Keep the controls bar (dropdown, Play, View Code, …) visible above the fullscreen
	 *  stage when maximized, and push the stage down by the bar's height so they don't overlap. */
	private applyMaximizeChrome(): void {
		this.controlsEl?.toggleClass('cos-controls-max', this.maximized);
		if (this.stageEl) this.stageEl.style.top = this.maximized && this.controlsEl ? `${this.controlsEl.offsetHeight}px` : '';
	}

	/** The tile currently in the center (if any). */
	private centeredTile(): StageTile | undefined {
		return this.centeredId === null ? undefined : this.tiles.find((t) => t.tileId === this.centeredId);
	}

	/** A visible tile's state for the spotlight decision. A permission prompt / selection menu
	 *  is "waiting for you" even mid-turn; a settled-but-errored tile outranks a clean idle one.
	 *  Anything still streaming output is `thinking` and never grabs the center on its own.
	 *  (`errored` is gated behind idle so a streaming tile that merely prints the word "error"
	 *  can't steal focus.) */
	private spotlightState(t: StageTile): SpotlightState {
		if (t.isJournal) return 'thinking'; // journals never auto-grab the spotlight; centered only on click
		const o = t.recentOutput();
		if (looksLikePrompt(o)) return 'prompt';
		if (looksLikeMenu(o)) return 'menu';
		// A tile that's actively working ("esc to interrupt" showing) is thinking, even if its
		// idle flag drifted stale — a cos-coord tell / auto-continue starts a turn without the
		// in-app Enter that would otherwise mark it busy.
		const idle = this.idleTiles.has(t.tileId) && !looksBusy(o);
		if (idle && looksErrored(o)) return 'errored';
		return idle ? 'idle' : 'thinking';
	}

	/** Re-derive the spotlight from the floor's CURRENT state and apply it. The single funnel
	 *  every auto (non-click) path runs through, so the center can't get stranded on a thinking
	 *  tile: a tile that needs you wins, and when everyone is thinking the grid drops to equal
	 *  size (no spotlight). Manual clicks/cycles still set the center directly. */
	private autoCenter(): void {
		this.updateAttention(); // markers + notifications refresh every tick, regardless of centering
		// The tree stage replaces auto-centring with the attention rule (§10): a badge and the queue
		// always, opening by itself only into a free slot. It never moves the spotlight or focus.
		if (this.treeStage) { this.treeStage.tick(); return; }
		if (Date.now() < this.holdUntil) return; // manual-switch hold — the user chose a tile, let it be
		const want = decideCenter({
			tiles: this.tiles.map((t) => ({ id: t.tileId, state: this.spotlightState(t) })),
			centeredId: this.centeredId,
			readyOrder: this.q.queue,
			pinnedId: this.q.pinnedId,
			userTyping: this.q.composingLen > 0 || this.focusedKane !== null,
			globalLock: this.locked,
			lockedTileId: this.lockedTileId,
		});
		if (want === this.centeredId) return;          // no change → don't re-lay-out (avoids flicker)
		if (want === null) { this.centeredId = null; this.applyLayout(); return; } // equal grid
		this.doCenter(want);
	}

	/** Refresh the per-tab attention markers and fire a one-shot notification whenever a tab (or
	 *  Alpha) transitions into needing you — distinct markers/toasts for input, help, and done.
	 *  Runs every autoCenter tick (~1s). De-duped through `lastAttn` so a persistent state is
	 *  flagged once, not every tick; first sighting seeds silently so a restore doesn't spam. */
	private updateAttention(): void {
		const seen = new Set<number>();
		const seenSessions = new Set<string>();
		const now = Date.now();
		// Visible worker tabs: full input / help / done markers.
		for (const t of this.tiles) {
			seen.add(t.tileId);
			const o = t.recentOutput();
			const idle = this.idleTiles.has(t.tileId) && !looksBusy(o);
			const kind = t.isJournal ? null : attentionKind(classifyOne(o, idle));
			t.setAttention(kind);
			this.noteAttention(t.tileId, kind, t.name);
			if (!t.isJournal) {
				const sid = (t as TerminalTile).sessionId;
				seenSessions.add(sid);
				this.recordAttention(this.attnRecorder.observe(sid, t.name, kind ?? 'none', now));
			}
		}
		// Alpha (the overseer console): input / help only — it's never "done" like a worker.
		if (this.godConsole) {
			seen.add(-1);
			const ko = this.godConsole.recentOutput();
			let kind = attentionKind(classifyOne(ko, false)); // idle=false → never 'done'
			if (kind === 'done') kind = null;
			this.godBtn?.setAttribute('data-attn', kind ?? '');
			this.noteAttention(-1, kind, this.overseerName);
			// The overseer waiting on a prompt is waiting on Simon too.
			seenSessions.add(this.godConsole.sessionId);
			this.recordAttention(this.attnRecorder.observe(this.godConsole.sessionId, this.overseerName, kind ?? 'none', now));
		} else {
			this.godBtn?.setAttribute('data-attn', '');
		}
		// Forget tabs that have gone away, so a reused id can notify again.
		for (const id of [...this.lastAttn.keys()]) if (!seen.has(id)) this.lastAttn.delete(id);
		this.recordAttention(this.attnRecorder.forgetMissing(seenSessions, now));
	}

	/** Append what the recorder decided. Cheap: a transition is rare, and a tick with none writes nothing. */
	private recordAttention(lines: AttentionLine[]): void {
		if (lines.length) appendAttentionLines(this.coordDir, lines);
	}

	/** The app is quitting: close every open interval, so the reader does not count the time the app
	 *  was closed. A crash skips this, and the reader counts that interval as unknown-length. */
	flushAttention(why: UnobservedWhy = 'quit'): void {
		this.recordAttention(this.attnRecorder.unobserveAll(Date.now(), why));
	}

	/** attention.jsonl, read back — re-parsed only when it changed: the Project panel's lanes read it on every refresh. */
	attentionLog(): AttentionLine[] { return foldCached(path.join(this.coordDir, ATTENTION_LOG), parseAttentionLog); }

	/** Record a tab's current bucket; toast when it CHANGES into a flagging bucket. */
	private noteAttention(id: number, kind: AttentionKind | null, name: string): void {
		const now = kind ?? 'none';
		const prev = this.lastAttn.get(id);
		this.lastAttn.set(id, now);
		if (prev === undefined || prev === now || !kind) return; // seed silently / unchanged / cleared
		const MSG: Record<AttentionKind, string> = {
			input: `⏳ ${name} needs your input`,
			help: `🆘 ${name} needs help`,
			done: `✓ ${name} finished`,
		};
		this.deps.toast(MSG[kind], kind);
	}

	private handleReady(t: TerminalTile): void {
		// Fire any one-shot watch whose target just finished — idle and NOT stalled on a prompt.
		if (this.watchers.some((w) => w.target === t.name)) {
			const out = t.recentOutput();
			if (!looksLikePrompt(out) && !looksLikeMenu(out)) {
				const fired = this.watchers.filter((w) => w.target === t.name);
				this.watchers = this.watchers.filter((w) => w.target !== t.name);
				for (const w of fired) this.notifyKanes(`[watch] terminal "${t.name}" finished — you asked: ${w.note}`);
			}
		}
		// Deliver an Kane-spawned terminal's initial task once it's first ready.
		const task = this.pendingTask.get(t.tileId);
		if (task !== undefined) { this.pendingTask.delete(t.tileId); t.sendLine(task); }

		// A tile ALREADY idle firing ready again is a RE-FIRE (Claude's periodic waiting-for-input
		// notification re-creates the marker), not a fresh finish. It must never resurrect the
		// queue or steal — dismissed idle tiles re-queueing themselves made the floor "fly around
		// focusing and unfocusing" with zero user input (2026-07-27).
		const wasAlreadyIdle = this.idleTiles.has(t.tileId);
		this.idleTiles.add(t.tileId); // finished a turn → idle/done (also covers hidden background tiles)

		if (this.hidden.includes(t)) return; // a hidden, background session never steals the center
		if (this.chatRoom) { this.chatRoom.noteIdle(t.name); return; } // chat owns idle while open
		if (wasAlreadyIdle) return; // re-fire: no queue change, no steal, no re-derive
		if (this.treeStage) { this.autoCenter(); return; } // no steal: attention decides (§10)
		const r = rqReady(this.q, t.tileId); // joins the BACK of the FIFO queue
		this.q = r.state;
		// Steal (event-driven, less obtrusive): a FRESH finisher may take the center, but only
		// when you're hands-off — recent typing/clicks (grace window), locks, a centered menu,
		// or Kane focus mean it just queues (and pulses) instead of yanking the view. Its FIFO
		// position is unchanged either way; Enter always serves the longest-waiting next.
		const curTile = this.tiles.find((x) => x.tileId === this.centeredId);
		const engaged = this.q.composingLen > 0 || this.focusedKane !== null
			|| Date.now() - this.lastActivityAt < STEAL_GRACE_MS
			|| Date.now() < this.holdUntil
			|| this.locked || this.lockedTileId !== null
			|| (curTile !== undefined && this.spotlightState(curTile) === 'menu');
		if (r.added && !engaged && t.tileId !== this.centeredId) {
			this.q = { ...this.q, pinnedId: null }; // a steal supersedes a manual pin
			this.doCenter(t.tileId);
			return;
		}
		this.autoCenter();
	}

	private handleSubmit(t: TerminalTile): void {
		this.idleTiles.delete(t.tileId); // submitting → busy again
		if (this.hidden.includes(t)) return; // background sessions don't drive centering
		// Auto-lock: an Enter inside an on-screen selection menu is toggling an option, NOT
		// submitting a prompt — don't bubble focus away, so a multi-select can be finished in one
		// go. (The Lock button does this globally; this does it automatically for menus.)
		if (looksLikeMenu(t.recentOutput())) return;
		this.holdUntil = 0; // prompt submitted — manual engagement over, the flow resumes
		this.lastActivityAt = Date.now(); // an Enter is activity — no steal right on its heels
		this.q = rqSubmit(this.q, t.tileId).state; // finished with it → out of the queue
		// Re-derive: center the next tile that needs you, or drop to the equal grid if everyone
		// is now thinking (nobody is waiting on you).
		this.autoCenter();
	}

	/** Hide a tile: pull it off the stage but keep its session + worktree alive.
	 *  Resurface later with showTile() from the Coordination panel. */
	private hideTile(tile: StageTile): void {
		// Already hidden — but with the tree stage on a hidden session can still be open in a slot.
		if (!this.tiles.includes(tile)) { this.treeStage?.vacate(tile.tileId); return; }
		if (this.lockedTileId === tile.tileId) { this.lockedTileId = null; tile.setLocked(false); }
		const wasCentered = this.centeredId === tile.tileId;
		this.tiles = this.tiles.filter((x) => x !== tile);
		this.hidden.push(tile);
		tile.setHidden(true);
		tile.setSelected(false);          // a hidden tile is never a chat member
		this.updateChatBtn();
		this.q = rqClose(this.q, tile.tileId).state; // drop from the ready-queue
		if (wasCentered) this.centeredId = null;
		this.treeStage?.vacate(tile.tileId); // hidden by its own –: it leaves its slot too
		this.applyLayout();
		this.autoCenter(); // serve the queue front (or drop to the equal grid)
		void this.persist();
		this.board?.refresh();
	}

	/** Resurface a hidden tile: put it back on the stage, centered + focused. */
	private showTile(tileId: number): void {
		const tile = this.hidden.find((t) => t.tileId === tileId);
		if (!tile) return;
		this.hidden = this.hidden.filter((t) => t !== tile);
		this.tiles.push(tile);
		tile.setHidden(false);
		this.idleTiles.delete(tile.tileId); // resurfaced → you're acting on it, not "done waiting"
		if (!tile.isJournal) (tile as TerminalTile).touch();
		if (this.treeStage) { this.treeStage.reveal(tile.tileId); void this.persist(); this.board?.refresh(); return; }
		this.centeredId = tile.tileId;
		this.applyLayout();
		this.focusCentered();
		this.holdUntil = Date.now() + MANUAL_HOLD_MS; // resurfacing is an explicit choice too
		void this.persist();
		this.board?.refresh();
	}

	/** Close a hidden tile from the Coordination panel: confirm, then kill its session and
	 *  remove the worktree + branch (same as the tile ×), and drop it from the hidden list. */
	private async closeHiddenTile(tileId: number): Promise<void> {
		const tile = this.hidden.find((t) => t.tileId === tileId);
		if (!tile) return;
		// A folder target has no worktree/branch to remove, so promising to delete one would be
		// both wrong and alarming — say what actually happens instead.
		const isFolder = !tile.isJournal && (tile as TerminalTile).isFolder;
		const ok = await promptForConfirm(
			`Close "${tile.name}"?`,
			isFolder
				? 'This kills the session. The folder and its files are left alone.'
				: `This kills the session and removes its worktree. Its branch (${tile.branch}) is deleted only if every commit is already in ${(tile as TerminalTile).baseBranch}; otherwise it is kept, with any uncommitted work committed onto it.`,
			'Close',
		);
		if (!ok) return;
		this.hidden = this.hidden.filter((t) => t !== tile);
		this.idleTiles.delete(tile.tileId);
		if (this.lockedTileId === tile.tileId) this.lockedTileId = null;
		if (tile.isJournal) { tile.kill(); }
		else { await (tile as TerminalTile).close(); } // kill + removeWorktreeAndBranch + fires onClosed
		void this.persist();
		this.board?.refresh();
	}

	/** Build a tile with all the grid callbacks wired. `resume` → claude --continue.
	 *  `folder` → a plain-folder target (no worktree, no branch). */
	private makeTile(worktree: WorktreeInfo, repoName: string, repoPath: string, baseBranch: string, resume: boolean, name: string | undefined, model: string | undefined, effort: string | undefined, folder: boolean | undefined, roleSlug: string | undefined, identity: SessionIdentity, isolation?: Mode, gate: SpawnGate = {}): TerminalTile {
		return new TerminalTile({
			tileId: this.nextTileId++, // a display handle, reissued every launch — identity is the stable one
			identity,
			repoName, repoPath, baseBranch, worktree, folder,
			sidecarPath: this.sidecarPath,
			coordDir: this.coordDir,
			roleLibraryPath: this.deps.roleLibrary?.path,
			roleSlug,
			isolation,
			isolationPolicy: this.deps.isolation ?? DEFAULT_POLICY,
			...(gate.taskClass ? { taskClass: gate.taskClass } : {}),
			...(gate.rungCeiling ? { rungCeiling: gate.rungCeiling } : {}),
			sessionEnv: this.deps.sessionEnv,
			resume,
			bypassPermissions: this.deps.bypassPermissions,
			model,
			effort,
			name,
			onRename: () => { void this.persist(); },
			onRequestRename: (t, cur) => {
				void this.deps.promptForTopic('Rename terminal', 'New name', cur, 'Rename').then((name) => { if (name && name.trim()) t.setName(name.trim()); });
			},
			onClosed: (t) => { this.idleTiles.delete(t.tileId); if (this.lockedTileId === t.tileId) this.lockedTileId = null; if (this.centeredId === t.tileId) this.centeredId = null; this.q = rqClose(this.q, t.tileId).state; this.tiles = this.tiles.filter((x) => x !== t); void this.persist(); this.applyLayout(); this.autoCenter(); void this.releaseLeases(t); this.sessionChannel?.proposerEnded(t.sessionId); },
			onCloseKept: (t, r) => this.deps.toast(`${t.name} closed — ${r.branch === 'kept' ? `branch ${t.branch} kept` : 'branch deleted'}${r.worktree === 'kept' ? ', worktree kept' : ''}: ${r.reason}${r.parked ? '. Its uncommitted work was committed onto the branch first' : ''}`, 'warn'),
			onHide: (t) => this.hideTile(t),
			onLock: (t) => this.toggleLockById(t.tileId),
			onCenter: (t) => this.handleClick(t.tileId),
			onReady: (t) => this.handleReady(t),
			// A restored tile whose transcript is gone comes back as a blank welcome screen that
			// looks exactly like a broken start. Say so where the new session can't paint over it.
			onFreshFallback: (t) => this.deps.toast(`${t.name} — no saved conversation to resume, so it started fresh`, 'warn'),
			onTranscriptOff: (t) => this.warnTranscriptOff(t.name),
			onInput: (t, data) => { this.idleTiles.delete(t.tileId); this.lastActivityAt = Date.now(); this.q.composingLen = applyKeystroke(this.q.composingLen, data); },
			onEnter: (t) => this.handleSubmit(t),
			// Reset the typing-hold on ANY focus change: gaining focus starts a fresh box,
			// and leaving a terminal means you're no longer typing — so finished terminals
			// should resume shifting instead of being held forever.
			onFocusChange: (t, focused) => { this.q.composingLen = 0; if (focused) this.treeStage?.tileFocused(t.tileId); },
		});
	}

	/** Names of the .god/* home directories that exist on disk, across every group. Best effort:
	 *  no directory yet, or an unreadable one, just means there is nothing extra to claim. */
	private async readGodDirNames(): Promise<string[]> {
		try { return await fs.readdir(path.join(this.coordDir, '..', '.god')); } catch { return []; }
	}

	private async readAllSessions(): Promise<Record<string, SessionRecord[]>> {
		try { return JSON.parse(await fs.readFile(this.sessionsFile, 'utf8')) as Record<string, SessionRecord[]>; } catch { return {}; }
	}

	/** Records that could not be reopened at launch (worktree path unreachable, or the
	 *  restore of that one record threw). They stay in the sessions file and retry on the
	 *  next launch — a transiently unavailable path (moved repo, unmounted drive, slow
	 *  OneDrive) must never DELETE session history. */
	private unrestored: SessionRecord[] = [];

	/** All persists in this renderer — every grid — go through ONE chain. Concurrent
	 *  fire-and-forget persists used to race on the shared file, and a STALE snapshot
	 *  could land last: toggleGod()'s persist fires mid-restore, before the hidden tiles
	 *  exist, and when its write finished after the final restore persist it rewrote the
	 *  group as just [god] — which is how CARDTSAR lost every terminal record
	 *  (2026-07-30). Chaining serializes the read-modify-write AND defers the state
	 *  snapshot to write time, so the last queued persist wins with the newest state. */
	private static persistChain: Promise<void> = Promise.resolve();

	/** Persist THIS group's currently-open sessions (called on play + on close). */
	private persist(): Promise<void> {
		const run = TerminalsGrid.persistChain.then(() => this.persistNow()).catch(() => { /* best effort */ });
		TerminalsGrid.persistChain = run;
		return run;
	}

	/** Rename a group's session bucket in place — how a closed tab's tiles are TOMBSTONED rather
	 *  than deleted (`closed:<id>:<ts>`), and how a restore moves them back. The records never
	 *  leave the file the serializer already writes, so config.json stays a pointer and the same
	 *  persist chain keeps protecting them. Returns whether the source key existed.
	 *
	 *  An empty bucket is still moved: "this tab held nothing" is a fact worth keeping, and the
	 *  caller's archive entry would otherwise point at nothing. */
	static renameGroup(sessionsFile: string, from: string, to: string): Promise<boolean> {
		const run = TerminalsGrid.persistChain.then(async () => {
			if (from === to) return false;
			let all: Record<string, unknown>;
			try { all = JSON.parse(await fs.readFile(sessionsFile, 'utf8')) as Record<string, unknown>; } catch { return false; }
			if (!(from in all)) return false;
			all[to] = all[from];
			delete all[from];
			try { await fs.writeFile(sessionsFile, JSON.stringify(all, null, 2), 'utf8'); } catch { return false; }
			return true;
		}).catch(() => false);
		TerminalsGrid.persistChain = run.then(() => undefined, () => undefined);
		return run;
	}

	/** Drop a workspace's session bucket outright. Still the right thing for an EVICTED tombstone
	 *  (the archive is capped, and an evicted entry that kept its records would be the old leak
	 *  under a new name) and for a bucket no archive entry points at. Closing a workspace used to
	 *  leave its records in the file forever — the live file still carries a `test-2` bucket for a
	 *  tab deleted weeks ago. Goes through the same chain as every other write so it can never
	 *  race a grid's persist. */
	static forgetGroup(sessionsFile: string, group: string): Promise<void> {
		const run = TerminalsGrid.persistChain.then(async () => {
			let all: Record<string, unknown>;
			try { all = JSON.parse(await fs.readFile(sessionsFile, 'utf8')) as Record<string, unknown>; } catch { return; }
			if (!(group in all)) return;
			delete all[group];
			try { await fs.writeFile(sessionsFile, JSON.stringify(all, null, 2), 'utf8'); } catch { /* best effort */ }
		}).catch(() => { /* best effort */ });
		TerminalsGrid.persistChain = run;
		return run;
	}

	/** Each live Kane console's sessionId, by instance number, for godRecords. */
	private godSessionIds(): Map<number, string> {
		const ids = new Map<number, string>();
		if (this.godConsole) ids.set(PRIMARY_GOD_INDEX, this.godConsole.sessionId);
		for (const k of this.extraKanes) ids.set(k.n, k.console.sessionId);
		return ids;
	}

	private async persistNow(): Promise<void> {
		const all = await this.readAllSessions();
		const serializeTile = (t: StageTile, hidden: boolean): SessionRecord => {
			if (t.isJournal) {
				return { kind: 'journal', name: t.name, journalSlug: (t as JournalTile).journalSlug, hidden, worktreePath: '', branch: '', repoName: 'journal', repoPath: '', baseBranch: '' };
			}
			return { kind: 'terminal', ...(t as TerminalTile).sessionRecord(), hidden };
		};
		// Retained unrestored records — minus any worktree the user has since reopened
		// as a live tile (the live tile's record supersedes the stale one).
		const liveWts = new Set([...this.tiles, ...this.hidden].filter((t) => !t.isJournal).map((t) => (t as TerminalTile).worktreePath));
		// A god record whose console is live gets re-emitted below from live state; retaining it as
		// well would restore that same console twice on the next launch.
		const liveGods = new Set<number>([...(this.godConsole ? [PRIMARY_GOD_INDEX] : []), ...this.extraKanes.map((k) => k.n)]);
		const retained = this.unrestored.filter((r) => r.kind === 'god'
			? !liveGods.has(godIndexOf(r))
			: r.kind === 'journal' || !liveWts.has(r.worktreePath));
		all[this.deps.group] = [
			...this.tiles.map((t) => serializeTile(t, false)),
			...this.hidden.map((t) => serializeTile(t, true)),
			...retained,
			// Kane persists like the tiles (2026-07-24): once opened he comes back on the next
			// launch, resumed with --continue. /clear inside his session is the fresh-start path.
			// Every 🜲+ duplicate persists the same way, tagged with its instance number; the
			// primary stays untagged so an older build still reads the file and reopens it.
			...(godRecords(!!this.godConsole, this.extraKanes.map((k) => k.n), this.godSessionIds()) as SessionRecord[]),
		];
		try { await fs.writeFile(this.sessionsFile, JSON.stringify(all, null, 2), 'utf8'); } catch { /* best effort */ }
	}

	/** On open: re-create a tile (claude --continue) for each persisted worktree that still exists. */
	private async restoreSessions(): Promise<void> {
		const all = await this.readAllSessions();
		// Older builds wrote no sessionId. Mint the missing ones here, BEFORE anything restores or is
		// retained, so a live tile and a retained record agree; the healing persist below writes them,
		// and from then on every launch reads them back and mints nothing.
		const { records: recs } = ensureSessionIds(all[this.deps.group] ?? []);
		// Claim every instance number already used — by a record or by a .god home on disk — before
		// anything can add a duplicate, so a new one never lands on a live transcript.
		this.kaneSeq = Math.max(this.kaneSeq, highestGodIndex(recs, await this.readGodDirNames(), this.deps.group));
		const { visible, hidden } = partitionByHidden(recs);
		for (const rec of [...visible, ...hidden]) {
			try {
				await this.restoreRecord(rec);
			} catch (e) {
				// One bad record must not abort the loop — the remaining records still
				// restore, and the healing persist below still runs. Keep the failed
				// record for the next launch instead of losing it.
				this.unrestored.push(rec);
				console.warn('[grid] session restore failed for record, retained', rec.worktreePath || rec.kind, e);
			}
		}
		await this.persist(); // heal the file: live tiles + retained unrestored records
		this.applyLayout();
	}

	/** Restore ONE persisted record into a live tile/console. Throws → caller retains it. */
	private async restoreRecord(rec: SessionRecord): Promise<void> {
		{
			if (rec.kind === 'god') {
				// No godIndex — which is every record written before duplicates were persisted —
				// reads as the primary, so existing sessions restore exactly as they did.
				if (godIndexOf(rec) === PRIMARY_GOD_INDEX) { if (!this.godConsole) this.toggleGod(restoreIdentity(rec).sessionId); } // opens + resumes (resume: true in toggleGod)
				else this.addKane(godIndexOf(rec), restoreIdentity(rec).sessionId); // duplicate: --continue-s its own .god/<group>-N
				return;
			}
			if (rec.kind === 'journal') {
				const doc = rec.journalSlug ? this.journalStore.load(rec.journalSlug) : null;
				const tile = new JournalTile({
					tileId: this.nextTileId++, name: rec.name ?? 'Journal', store: this.journalStore,
					slug: rec.journalSlug, initialText: doc?.text ?? '', toast: this.deps.toast,
					onClosed: (t) => { if (this.centeredId === t.tileId) this.centeredId = null; this.q = rqClose(this.q, t.tileId).state; this.tiles = this.tiles.filter((x) => x !== t); t.kill(); void this.persist(); this.applyLayout(); this.autoCenter(); },
					onHide: (t) => this.hideTile(t), onLock: (t) => this.toggleLockById(t.tileId),
					onCenter: (t) => this.handleClick(t.tileId),
					onRequestRename: (t, cur) => { void this.deps.promptForTopic('Rename journal', 'New name', cur, 'Rename').then((n) => { if (n && n.trim()) { t.setName(n.trim()); void this.persist(); } }); },
					onRename: () => { void this.persist(); },
					onFormat: (text) => this.formatProbe.format(text),
					onGetDestinations: () => this.getConvertDestinations(),
					onConvertPropose: (text) => this.convertProbe.propose(text),
					onConvertCreate: (issues, dest) => this.convertProbe.create(issues, dest),
					onConvertSaveToVault: (dest, title, body) => this.saveToVault(dest, title, body),
					onOpenSettings: () => this.deps.openSettings(),
				});
				if (this.stageEl) tile.render(this.stageEl);
				if (rec.hidden) { tile.setHidden(true); this.hidden.push(tile); } else { this.tiles.push(tile); }
				return; // skip the terminal path for this record
			}
			let exists = false;
			try { await fs.access(rec.worktreePath); exists = true; } catch { exists = false; }
			if (!exists) { this.unrestored.push(rec); return; } // retained — retried next launch
			const tile = this.makeTile({ worktreePath: rec.worktreePath, branch: rec.branch }, rec.repoName, rec.repoPath, rec.baseBranch, true, rec.name, rec.model, rec.effort, rec.folder, rec.roleSlug, restoreIdentity(rec), parseMode(rec.isolation), { taskClass: parseTaskClass(rec.taskClass), rungCeiling: parseRungCeiling(rec.rungCeiling) });
			if (this.stageEl) tile.render(this.stageEl);
			if (rec.hidden) { tile.setHidden(true); this.hidden.push(tile); }
			else this.tiles.push(tile);
		}
	}

	// ---- Tree Stage P4b (`v2.treeStage`). Everything the tree stage needs from the grid is below; the
	// grid's own layout, spotlight and key map are left exactly as they were and simply not called
	// while `this.treeStage` is set.

	/** Settings changed `v2.treeStage`: apply it now, no restart. */
	treeStageChanged(): void { this.applyTreeStage(); }

	private applyTreeStage(): void {
		const want = this.deps.treeStage?.() === true;
		if (want && !this.treeStage && this.stageEl) {
			this.treeStage = new TreeStage(this.treeStageHost(this.stageEl));
			this.treeStage.mount();
		} else if (!want && this.treeStage) {
			this.treeStage.unmount();
			this.treeStage = null;
			// Give back the grid whole: every tile on the stage visible again, the hidden ones hidden,
			// and the grid's own layout and spotlight — the same state it would be in had the setting
			// never been on.
			for (const t of this.tiles) { t.setHidden(false); t.setCentered(false); }
			for (const t of this.hidden) t.setHidden(true);
			this.chatTile?.setHidden(false);
			this.applyLayout();
			this.focusCentered();
		}
		// The five tile arrangements arrange tiles that are no longer on the stage (§5).
		if (this.layoutSel) this.layoutSel.style.display = this.treeStage ? 'none' : '';
	}

	/** Each node's classified state, reading each screen once — floorState() reads twice, since it
	 *  also cuts the phone's output excerpt, and the tree asks every second. Same classifier
	 *  (tileState), same overseer rule, so a node's dot is the sidebar row's dot. */
	private treeStates(): Map<number, { state: string; branch: string }> {
		const out = new Map<number, { state: string; branch: string }>();
		for (const t of this.allSessions()) if (!t.isJournal) out.set(t.tileId, { state: this.tileState(t), branch: t.branch });
		if (this.godConsole) {
			const ko = this.godConsole.recentOutput();
			out.set(-1, { state: looksLikePrompt(ko) ? 'prompt' : looksLikeMenu(ko) ? 'menu' : 'running', branch: '—' });
		}
		return out;
	}

	/** Every tile the Side Panel can hold, as one shape. Out of a slot means hidden (suspended). */
	private placeables(): Placeable[] {
		const out: Placeable[] = [...this.tiles, ...this.hidden].map((t) => ({
			key: t.tileId, name: t.name, branch: t.branch,
			kind: t.isJournal ? 'journal' as const : 'terminal' as const,
			setRect: (r) => t.setRect(r), setCentered: (on) => t.setCentered(on), setVisible: (on) => t.setHidden(!on), focus: () => t.focus(),
		}));
		const chat = this.chatTile;
		if (chat) out.push({ key: chat.tileId, name: 'Chat room', branch: '', kind: 'chat', setRect: (r) => chat.setRect(r), setCentered: (on) => chat.setCentered(on), setVisible: (on) => chat.setHidden(!on), focus: () => chat.focus() });
		return out;
	}

	private treeStageHost(stage: HTMLElement): import('./tree-stage').TreeStageHost {
		return {
			stage,
			placeables: () => this.placeables(),
			sessions: () => this.floorSessions(),
			states: () => this.treeStates(),
			isolationChip: (key) => {
				const t = this.allSessions().find((x) => x.tileId === key && !x.isJournal) as TerminalTile | undefined;
				const mode = t ? sessionMode(t.isolation, t.isFolder) : undefined;
				return mode ? modeChip(mode).text : null;
			},
			delegation: () => (this.deps.managers?.() ? this.delegationRoles() : undefined),
			proposals: (live) => (this.deps.managers?.() ? openProposalCounts(this.spawnProposals(), live) : undefined),
			facts: (key) => {
				const t = this.allSessions().find((x) => x.tileId === key);
				if (!t || t.isJournal) return { draft: t ? (t as JournalTile).hasUnsavedText : false, queued: false, idle: true };
				const tt = t as TerminalTile;
				return { draft: tt.isDrafting, queued: tt.queuedMessages > 0, idle: this.idleTiles.has(key) && !looksBusy(tt.recentOutput()) };
			},
			metrics: () => this.cellMetrics(),
			row: () => {
				const stageW = this.stageEl?.clientWidth || 800;
				const rowW = this.stageWrapEl?.clientWidth || stageW;
				// The dock is whatever of the stage row is not the stage: stageSplit is handed both, so
				// its floor is stated with the dock in it, and the dock is never resized by it.
				return { stageW: rowW, dockW: Math.max(0, rowW - stageW), stageH: this.stageEl?.clientHeight || 500 };
			},
			focusOverseer: () => this.openKane(),
			now: () => Date.now(),
		};
	}

	/** Full teardown (view close): unmount + kill all sessions. */
	dispose(): void {
		this.unmount();
		this.stageResizeObs?.disconnect(); this.stageResizeObs = null;
		this.board = null;
		this.stopPulse();
		this.stopFloorFeed(); // feed now persists across unmount()/hideGod(), so stop it on real teardown
		this.godConsole?.dispose(); this.godConsole = null;
		this.sessionChannel?.dispose(); this.sessionChannel = null;
		for (const k of this.extraKanes) k.console.dispose();
		this.extraKanes = [];
		for (const t of this.tiles) t.kill();
		for (const t of this.hidden) t.kill();
		this.tiles = [];
		this.hidden = [];
		this.stageEl = null;
		this.stageWrapEl = null;
	}

	/** Park every dirty worktree of every live tile (plugin unload: accidental teardown / reload).
	 *  Called from the plugin's onunload — NOT from unmount(), which is a tab-switch that keeps
	 *  sessions + their live agents running. */
	public async parkAll(): Promise<void> {
		const iso = new Date().toISOString();
		for (const t of [...this.tiles, ...this.hidden]) {
			if (t.isJournal) continue; // journals have no worktree to park
			const tt = t as TerminalTile;
			// A folder target has no branch of its own. If it happens to sit inside somebody's
			// repo, parking would `git add -A` + commit THEIR working tree — never do that.
			if (tt.isFolder) continue;
			try {
				const action = await parkWorktree(tt.worktreePath, iso);
				if (action === 'parked') {
					await fs.appendFile(path.join(this.coordDir, 'board.md'),
						`${Date.now()}\t${tt.name}\t-\tNOTE\tauto-parked on teardown\n`, 'utf8').catch(() => {});
				}
			} catch { /* never block teardown */ }
		}
	}

	private registryPath(): string { return path.join(this.coordDir, 'worktrees.md'); }

	/** This grid's last finished scan, for the floor report to join. Null before the first one —
	 *  a tab not opened this launch has never scanned, and the report says so rather than
	 *  presenting nothing as "no worktrees". */
	floorScan(): GridScan | null {
		if (!this.lastScanDoneAt) return null;
		return { workspaceId: this.deps.group, scannedAt: this.lastScanDoneAt, entries: this.lastEntries, repos: this.lastRepoScans };
	}

	/** Rescan now (the 📊 Report button). Same scan the timer runs; resolves when it has landed. */
	rescanWorktrees(): Promise<void> {
		return this.scanWorktrees().then(() => this.board?.refresh());
	}

	/** Scan every added repo's worktrees, map ownership from live tiles, write worktrees.md.
	 *  Best-effort: any git failure degrades that entry and never throws.
	 *
	 *  Per repo: one `worktree list`, one `for-each-ref`; per worktree: `status` and `rev-list`.
	 *  The `for-each-ref` replaced a per-worktree `git log -1` — it answers the park check for every
	 *  worktree at once and also gives the floor report its branch count and last-commit date, so
	 *  the report costs the scan fewer spawns, not more. */
	private async scanWorktrees(): Promise<void> {
		this.lastScanAt = Date.now();
		const entries: WorktreeEntry[] = [];
		const repoScans: RepoScan[] = [];
		const now = Date.now();
		for (const repo of this.repos) {
			if (repo.folder) continue; // no git → no worktrees to list, and nothing to exclude
			if (!this.claudeSettingsIgnoredFor.has(repo.path)) {
				this.claudeSettingsIgnoredFor.add(repo.path);
				await ensureClaudeSettingsIgnored(repo.path); // before git status below, so this scan already reflects it
			}
			const wl = await runCommand('git', ['worktree', 'list', '--porcelain'], { cwd: repo.path, timeoutMs: 8000 });
			if (wl.code !== 0) continue;
			const refs = await runCommand('git', ['for-each-ref', `--format=${BRANCH_TIPS_FORMAT}`, 'refs/heads'], { cwd: repo.path, timeoutMs: 8000 });
			const tips = refs.code === 0 ? parseBranchTips(refs.stdout) : null;
			repoScans.push({
				repo: repo.name,
				branches: tips ? tips.size : null,
				lastCommitAt: tips && tips.size ? Math.max(...[...tips.values()].map((t) => t.committedAt)) : null,
			});
			// git's paths, respelled the way the target was registered (git-spelling.ts) — the
			// spelling every tile's cwd uses — with the primary checkout already left out.
			for (const wt of scannedWorktrees(wl.stdout, repo.path, CI)) {
				const status = await runCommand('git', ['status', '--porcelain'], { cwd: wt.path, timeoutMs: 8000 });
				const tile = ([...this.tiles, ...this.hidden].filter((t) => !t.isJournal) as TerminalTile[]).find((t) => samePath(t.worktreePath, wt.path, CI));
				const baseRef = tile ? tile.baseBranch : this.baseOf(wt.branch);
				const ab = await runCommand('git', ['rev-list', '--left-right', '--count', `${baseRef}...HEAD`], { cwd: wt.path, timeoutMs: 8000 });
				// A detached worktree has no branch tip to look up, and neither does a scan whose
				// for-each-ref failed — only those still pay for their own `git log`.
				let head = tips?.get(wt.branch) ?? null;
				if (!head) {
					const log = await runCommand('git', ['log', '-1', '--pretty=%ct%x09%s'], { cwd: wt.path, timeoutMs: 8000 });
					const tab = log.stdout.indexOf('	');
					if (log.code === 0 && tab > 0) head = { committedAt: (parseInt(log.stdout.slice(0, tab), 10) || 0) * 1000, subject: log.stdout.slice(tab + 1).trim() };
				}
				const counts = parseAheadBehind(ab.code === 0 ? ab.stdout : '');
				entries.push({
					repo: repo.name, branch: wt.branch, path: wt.path,
					terminal: tile ? tile.name : null,
					dirtyFiles: status.code === 0 ? parseStatusPorcelain(status.stdout) : [],
					ahead: counts.ahead, behind: counts.behind,
					parked: head ? isParkCommitSubject(head.subject.trim()) : false,
					lastActivity: now,
					lastCommitAt: head && head.committedAt > 0 ? head.committedAt : null,
					base: baseRef,
				});
			}
		}
		this.lastEntries = entries; // persisted so Reopen (Task 11) can resolve repo+path by branch
		this.lastRepoScans = repoScans;
		this.lastScanDoneAt = Date.now();
		try {
			await fs.mkdir(this.coordDir, { recursive: true });
			await fs.writeFile(this.registryPath(), formatRegistryMarkdown(entries, now), 'utf8');
		} catch { /* best effort */ }
		try { this.deps.onWorktreesScanned?.(); } catch { /* a report failure must never break the scan */ }
	}

	/** The base branch a wt/<base>-N was cut from, for ahead/behind. Falls back to 'HEAD~0'
	 *  semantics by comparing against the repo's default branch name embedded in the slug. */
	private baseOf(branch: string): string {
		const m = branch.match(/^wt\/(.+)-\d+$/);
		return m ? m[1]! : branch;
	}

	/** Un-park a parked worktree (soft-reset / recreate folder) and attach a new tile for it. */
	private async reopenAndOpen(branch: string): Promise<void> {
		const entry = this.lastEntries.find((e) => e.branch === branch);
		if (!entry) { this.deps.toast(`No scanned worktree for ${branch} — hit Refresh`, 'warn'); return; }
		const repo = this.repos.find((r) => r.name === entry.repo);
		if (!repo) return;
		// Skip if a tile is already attached to this worktree.
		if (this.tiles.some((t) => !t.isJournal && samePath((t as TerminalTile).worktreePath, entry.path, CI))) return;
		await reopenWorktree(repo.path, entry.path, branch);
		const tile = this.makeTile({ worktreePath: entry.path, branch }, repo.name, repo.path, this.baseOf(branch), false, undefined, undefined, undefined, undefined, undefined, newIdentity());
		if (this.stageEl) tile.render(this.stageEl);
		this.tiles.push(tile);
		this.centeredId = tile.tileId;
		this.applyLayout();
		void this.scanWorktrees().then(() => this.board?.refresh());
	}
}
