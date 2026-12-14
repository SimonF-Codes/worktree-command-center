# Changelog

All notable changes to Worktree Command Center. Grouped by version; dates are when the work
landed on `main`.

## Unreleased

**🍎 The app runs from Finder and the Dock on macOS**
- A Mac app opened from Finder, the Dock or Spotlight gets launchd's bare PATH
  (`/usr/bin:/bin:/usr/sbin:/sbin`), so the packaged build could not find `node` for the pty
  sidecar, `claude` or `gh`: every tile failed to start and the "claude not found" banner showed
  with Claude installed. On macOS the app now asks the login shell for its PATH once at startup
  (`src/shell-path.ts`) and puts it first, with Homebrew, `~/.local/bin` and a few other install
  folders as a floor. Windows and Linux are unchanged.
- Closing the window now quits the app on macOS too. The Dock's reopen called `createWindow()` a
  second time, which re-registered the IPC handlers and the phone server's port and threw.
- In a terminal tile and the overseer console, Cmd+C / Cmd+V copy and paste on a Mac, and Ctrl+C
  is always the interrupt (it used to copy when text was selected). Ctrl+V reaches Claude, which
  reads it as an image paste. Windows and Linux keys are unchanged.
- Cmd+1–9 works as the shell's digit shortcut on a Mac, as Ctrl+1–9 does elsewhere.
- A git/gh command that timed out could not be killed on macOS or Linux: the runner's `kill(-pid)`
  needs the child to lead its own process group, and it did not. It is spawned detached now.
- `run-dev.command` starts the dev build with a double-click on a Mac, like `run-dev.bat`.
- CI runs the unit tests on `macos-latest` as well.

**🔒 Two coordination commands at once no longer fail on Windows**
- `cos-coord workstream open` (and every other command that takes a coordination lock) could
  fail with `EPERM` when two ran together on Windows. Windows reports a lock file that another
  process has just released, and is still deleting, as `EPERM` / `EACCES` rather than `EEXIST`, and
  the lock code threw on anything but `EEXIST`. It now waits and retries on those, within the same
  deadline. Seen in CI's Windows leg.

**🆘 "Needs help" no longer fires at a worker that is still working**
- The help flag came from `looksErrored`, a bare match on words such as *error* or *failed*
  anywhere in the last 20 lines. Nothing checked whether the session was mid-turn. So a working
  session that printed, quoted or wrote the word was flagged 🆘. Its tooltip says "looks stuck or
  errored". The spotlight already ignored the word while a turn ran; the markers, the toast, the top
  bar queue, the sidebar dot, the tree badge and `attention.jsonl` did not.
- `classifyOne` now raises `errored` only when Claude Code's `esc to interrupt` status bar is not
  on screen. A prompt or menu still wins mid-turn, and a settled screen that looks errored still
  asks for help, including a session whose Claude process died back to a shell.
- The grid's private `tileState` was a copy of `classifyOne` without the gate. It feeds the floor
  state, the sidebar and the tree stage, and it now calls `classifyOne`.
- `attention.jsonl` records fewer `help` intervals from now on. Rows already written are unchanged,
  so a metric that counts `help` time across this change sees a drop that reflects the fix, not
  fewer stuck sessions.
**🔌 Stopping and restarting the floor feed no longer leaves the connector channel dead**
- `stopFloorFeed()` closed both the overseer outbox watcher and the connectors watcher, but
  `startFloorFeed()` re-armed only the outbox. After one stop/start cycle, connector requests were no
  longer drained, and nothing logged it. `startFloorFeed()` now re-arms the connectors watcher too,
  through `armConnectors()`'s own guard, so a start on a live watcher is a no-op and never adds a
  second one.
- This also gives the connectors watcher a second way back after its single re-arm is used up: the
  overseer console being shown, as the outbox already had. The warning now says so, where it used to
  say "until the app restarts".

**🧹 A closed tile's ready-marker check no longer outlives it**
- When a tile's ready-marker watcher died, the 2 s check for whether its worktree was really gone
  was scheduled and never stored, so closing the tile did not cancel it. At worst it logged a
  warning naming a tile that no longer existed. The tile now keeps the timer and `kill()` clears it.

**🛟 A watched directory being removed no longer crashes the window**
- None of the app's six `fs.watch` watchers had an `error` listener. An `FSWatcher` with no listener
  throws when it errors, and in the renderer that is an uncaught exception in the window. The app
  triggers it itself: prune and move-repo remove or relocate worktrees that tiles are watching, and
  on Windows under Node 20 that raises `EPERM` on the watcher (seen across 14 tests in PR #8).
- All six now go through one helper, `watchDir()` (`src/terminals/watch-dir.ts`). It attaches the
  listener before it returns the watcher. On an error it closes the watcher, the call site nulls its
  handle, and the error is reported once. Each watcher recovers in its own way:
  - The **coordination-dir watcher** falls back to the 30 s worktree scan, which never depended on
    it.
  - The **overseer outbox** watcher is re-armed the next time the overseer console is shown.
  - The **connectors** and **session-request** watchers, which are recursive and which nothing else
    re-arms on its own, are re-armed **once**, 2 s later. A second error leaves them down and logs it. There is
    no retry loop.
  - A **tile's ready-marker** watcher dies with its worktree on every prune, so it stays quiet. It
    warns only if the worktree is still there 2 s later.
  - The **overseer's ready-marker** watcher warns straight away, because nothing removes its home
    directory.
- Watchers that are working behave exactly as before. Change events, debounces and scan rate limits
  are unchanged. The tests emit the error from fake watchers, so they run the same on every
  platform.

**🌳 The stage as a lineage tree, with a two-slot Side Panel — behind `v2.treeStage` (default off)**
- Tree Stage step P4b. With the setting on, the stage draws **one node per session** — the
  overseer at the root on the left, depth running right, edges from `parentSessionId` — and
  nothing else. A node carries the sidebar row's fields: the state dot, the name, a
  `role · isolation` subline, the branch, ★ for a manager and ◆N for open proposals, from the same
  `buildTeam` tree the sidebar's team view reads. Edges out of the overseer are drawn dashed and say
  why: it spawns through its own channel, unchecked. A session with no live parent sits under
  *Unassigned* with the reason. Positions are computed every draw and never stored; a subtree can
  be collapsed (viewer state only); nothing can be dragged.
- **The Side Panel has two slots, A and B**, beside the tree, each holding one session's terminal —
  the same tile, placed over the slot, never moved to another parent. A journal or the agent chat
  room opens in a slot from the rows under the tree; they are not nodes. The overseer's node opens
  its dock, which is unchanged. Below the width where two terminals fit (`stageSplit`: the
  `minTileSize` inequality, 1,140 px of stage on the default font), one slot shows and the second
  session waits as a *parked* chip that swaps in. With one session there is one slot, filling the
  stage. Narrower than a card, the tree becomes a rail of state dots.
- **A click never replaces the session you are reading.** It focuses the slot a node is already in;
  otherwise it opens in the slot without keyboard focus (or the one used least recently). A slot
  with focus, an unsent draft, a queued message or a pin (📌, Alt+L) is never replaced: if both are,
  the node is only selected and offers *Open in A* / *Open in B* (*Open here* with one slot).
- **Attention no longer moves the view.** A session that starts waiting gets a badge on its node and
  its entry in the ⚠ queue. It opens by itself only into a slot that is free — not focused, no
  draft, no queued message, no pin, and empty or showing an idle session — never by moving focus,
  and not within 30 s of a manual choice. When both slots are in use, the badge and the queue only.
- **Keys:** Alt+K, Alt+J and Alt+↑/↓ are unchanged (a new journal opens in a slot). Alt+←/→ move the
  selection between sibling nodes, as do ←/→ with the tree focused; the F-key and letter badges
  jump to a node; Alt+L pins the focused slot. New: Alt+[ and Alt+] focus slot A or B, and
  Alt+Backspace closes the focused slot — those three are kept from the terminal, since Alt+[ is the
  escape sequence that starts every terminal control code.
- **Off is today's grid, whole**, the layout selector included: a test mounts the real grid and
  compares its drawing, byte for byte, against a fixture recorded before this step, and asserts it
  differs with the setting on. The five tile arrangements are hidden while the tree is on, because
  they arrange tiles that are no longer on the stage. Applied live from Settings, no restart.
- A terminal whose WebGL context is lost now redraws with the DOM renderer and marks its header,
  instead of being able to sit blank.
- **Not yet measured:** the stage's cost with six live sessions, both slots open and one worker
  streaming, against the baseline in the pull request. **Not yet tried:** whether a WebGL-drawn
  tile still draws once placed in a slot. Both need the app running.
- **The off-state golden no longer races the worktree scan.** Its *hiding a tile* scene re-reads
  `worktrees.md`, which mount's un-awaited scan writes, so on CI Windows it could draw the registry
  before the write landed and miss one line. The test harness now waits for that scan before a
  scene acts. Test-only; no behaviour change.

**💬 `wcc-team transcript --tail`: Claude Code's transcript format, settled before the Chat view is built on it**
- Chat Panel step P0, a spike with no window. `src/core/transcript.ts` holds a pure
  `normalise(line, ref?) → ChatItem[]` (the design's union: prompt, reply, thinking, tool,
  notice, skipped) and `foldItems()`, which joins each tool call to its result. A new read-only
  command, `wcc-team transcript --tail <file> [--json] [--bytes <n>] [--items <n>]`, reads the
  end of one transcript and prints the conversation, then a count of every line it skipped, by
  label. There is no setting: nothing in the window calls it yet. To roll it back, remove the command.
- **The finding: the fields a reader needs have not moved.** Measured over every transcript on
  the machine it was built on: 103 files, 67,581 lines, 40 CLI versions from 2.1.170 to 2.1.332.
  `uuid`, `parentUuid`, `timestamp`, `message.content` and the four block shapes (`text`,
  `thinking`, `tool_use`, `tool_result`) are the same in all 40 versions. An assistant line always
  holds exactly one block. `normalise()` misses no tool result over the whole set: none is
  orphaned and none is unparseable. **The rest of the file churns heavily but only by addition:**
  29 line types, most of them bookkeeping, and new top-level keys every few releases. Those are
  skipped by name, so they grow the skipped count and break nothing.
- **What did move:** `origin`, the field that marks a human's prompt, first appears in 2.1.209.
  Resuming a session (`--continue`) appends to the same file under the same session id, but the
  `derived-from` line that marks the resume first appears around 2.1.327. Before that, a resume is
  visible only as a change in `version`.
- **The human's prompt is `origin.kind === "human"`**, on 441 `user` lines. **A prompt typed while
  a turn runs is not a `user` line at all.** It is an `attachment` of type `queued_command` (86 of
  them), and a reader that skips attachments loses it. `thinking` text is usually not on disk: 88%
  of thinking blocks carry only a signature.
- The four cases the design listed as unobserved now each have a fixture. A **compaction** stays
  in the same file as a `compact_boundary` followed by a summary `user` line, and the reader skips
  the summary. **`/clear`** starts a new file that opens with the `/clear` command line. **A
  sub-agent** has its own file, `<session>/subagents/agent-<id>.jsonl`, where every line is a
  sidechain and the file opens with the brief the sub-agent was given.
- The fixtures in `tests/fixtures/transcripts/` are scrubbed captures. `scrub.mjs` there is the
  scrubber: an allow-list. It keeps only enum values and remapped ids, shifts every time to 2030,
  and turns all other text into filler of the same shape. It refuses to write a capture in which
  it finds an e-mail address, an absolute path, the home directory, the user name, or a local
  project folder's name. A test checks every string in every fixture against the same rules.

**🛤 Lanes in the Project panel — a progress view, behind `v2.projectLanes` (default off)**
- Tree Stage step P7. With the setting on, the Project panel's open-work list becomes **one lane
  per open workstream**: its tasks done ÷ total with a bar, its owner, how long it has been open,
  the sessions serving it now (the `workstreamId` on their session record) with their state dots,
  and how long those sessions waited on you, from `attention.jsonl`. A click on a session brings
  its tile up. `lanesOf` (`src/ui/project-lanes.ts`) is pure: no new file, no new data.
- **Sessions in no open workstream are not a lane.** They are one line under the lanes, *N sessions
  outside any open workstream*, which expands into them.
- **Nothing is shown as 0 that was not measured.** Blocked time with no attention line for a lane's
  sessions, or with no session on it, reads *unavailable* with the reason. Token cost has no source
  and always reads *unavailable*, with the reason.
- **The empty state is what the default workspace shows**, since it has no `workstreams.jsonl`: the
  lanes section says why there are no lanes and how one starts, and the untracked-work fallback
  still follows it. When every workstream has landed or been dropped, it says that instead.
- Off, the panel draws exactly what it drew before: a test compares the rendering against a
  fixture recorded from the panel before lanes existed. Applied live from Settings, no restart.
- `attention.jsonl` is now re-parsed only when it changes, since the lanes read it on every refresh.
- The test suite runs in UTC, pinned in `vitest.config.mjs`, whatever the shell's timezone. The
  panel's golden fixture prints times of day and dates, which differ by zone, so it passed on an
  EST machine and failed in CI.

**📨 `wcc-team transfers`: what the overseer has sent down, read from what is already on disk**
- Session Transfers step P5a. A new read-only command, `wcc-team transfers [--json] [--session
  <id>] [--workspace <id>]`, folds every spawn brief, `tell`, `watch` and `close` in
  `god-outbox/.done/` against `.terminal-sessions.json` and prints who sent what to whom. The app
  writes nothing new; there is no setting, because nothing in the window calls it yet.
- **Sent, never delivered.** Whether a `tell` arrived is not on disk, and the fold does not infer
  it from a missing error file.
- **Unmatched is said, never guessed.** A spawn joins its child only through `parentSessionId` and
  `name`; a tell or watch joins the one session with that name. No match, two matches, or a tell
  older than the spawn of the session that now has the name is listed as unmatched. A request
  written before the sender was recorded is counted as plain lineage. A `close` is listed and
  never drawn. On the machine this was built on, 20 of the 32 attributed requests are unmatched,
  because those sessions have closed.
- Every string the fold puts out — briefs, messages, names, ids — goes through one cleaner,
  `transferSubject()`: first line, 120 characters, with direction overrides and isolates,
  bidi marks, zero-width characters, the tag block and C0/C1 controls removed.
- `readFolderCached()` (beside `foldCached`) keys a folder on its modified time and entry count,
  and reads each claimed request once.

**🔗 Worktree prune, relayout and move work on a repo registered by another spelling**
- Closes the known issue recorded under 1.0.0's push-lock fix. git reports every worktree by its
  canonical path (8.3 short names expanded, junctions and symlinks resolved); a target is
  registered, and every terminal cwd, saved session and transcript folder spelled, the way the
  user reached it. Prune and move-repo compared the two as strings. A **relayout** of a repo
  reached through a junction or a short name found none of its old-root worktrees and reported
  *nothing to relayout*. **Prune was worse than a no-op:** a worktree with a live or saved
  terminal in it read as unused and was offered for removal (the held-open probe was then the
  only thing in the way), and its conversations counted as zero.
- Fixed where git's answer is read: one helper (`src/git-spelling.ts`) rewrites each path git
  reports into the registered spelling, at every gather site — prune's scan and its read-back,
  move-repo's scan, its admin-dir lookup and its verification, and the Settings row's *Nest
  worktrees…* button. A path that no longer exists, which is prune's and move's daily business,
  resolves through its nearest existing parent instead of throwing.
- A relayout that finds nothing to move now names any worktree git lists outside the old root,
  so one it could not place no longer reads as *nothing to do*.
- The periodic worktree scan had the same defect. For such a repo it listed the primary checkout
  as one of its own worktrees, attached no terminal to any worktree (the ledger said *terminal
  closed* for a live one), and *Reopen* opened a worktree by git's spelling — away from the
  conversation filed under the registered one. It now uses the same helper.

## 1.0.0 — 2026-11-23

The V2 Team Floor overhaul. A workspace tab stops being a bag of worktrees and becomes a team with
a project: sessions nested under the role that spawned them, isolation cheaper than a worktree,
metrics that name their own source, and a CLI the UI sits on top of.

**Everything new is off by default.** Each step ships behind its own setting and reverts by flipping
that setting back, so a fresh install of 1.0.0 behaves like 0.13.0 until you turn something on. The
one exception is `v2.recordLineage`, which defaults on and only writes fields that nothing reads
unless the team view is enabled.

Three defect fixes below are not behind a setting, because they correct behaviour that was
already wrong: a delivery check that read a stale screen, an authority declared in a role file
but not enforced, and a push lock that let two pushes through at once.


**📋 The sidebar replaces the tab strip — off by default (`v2.hideTabs`)**
- **A workspace header switches to that workspace**, as a tab click does (Enter/Space too). The
  caret is now its own button and the only thing that collapses; a collapsed workspace still keeps
  its worst state on the header.
- **Collapse all / Expand all**, one control at the top of the sidebar.
- **Every tab-strip control has a home in the sidebar:** × close on a workspace header (on hover
  or focus, never on the last one), and **+ add** and **↩ Recently closed** at its foot.
- **Settings → Sidebar → Hide the tab strip.** Applied live. It does nothing while the sidebar is
  off — the strip always stays then, so there is always a way to change workspace.

**🔒 The push lock no longer fails open when a repository is reached by another spelling**
- git canonicalises every path it records — on Windows it expands 8.3 short names (`DEV~1`) and
  resolves junctions and symlinks. `git rev-parse --git-common-dir` prints `.git` *relative* in a
  primary checkout, so it resolved against the directory **as spelled**, but prints its own
  canonical absolute path from a worktree. A repository reached through a junctioned or symlinked
  folder, or by a short name, therefore gave the primary checkout and its worktrees **two
  different lock keys, and a `git push` from each was allowed at the same instant** — the lock
  failed open, which is the one direction a lock must never fail. The key is now derived from the
  directory as the OS spells it, so both sides agree with git.

**🔁 `tell` no longer reports a false failure, or delivers a brief twice**
- A hidden tile handed its batched output to xterm every 2,000 ms, while a delivery check read
  the screen for its own echo 1,400 ms after typing — so roughly a third of deliveries looked
  like failures. Each retry retyped the message and pressed Enter again, so a message the
  session had already accepted arrived twice, or the sender was told it failed. A read now
  drains pending output first, and the check waits for xterm’s parse before it looks — xterm
  writes asynchronously, so draining alone was not enough.
- **The overseer’s edges are checked like anyone else’s**, now that `Alpha.md` declares
  `spawns:`. A session opened on a role the overseer may not start still runs, and shows under
  Unassigned with the reason rather than being placed silently.

**📊 Workstreams, metrics and the Project panel (V2 Team Floor step 11) — off by default (`v2.projectPanel`)**
- **Workstreams carry their tasks.** `cos-coord workstream open|assign|close|reopen` and
  `workstream task add|start|block|done|drop` append to `workstreams.jsonl` in the coordination
  directory. The CLI owns it; the app only reads it. Works in every workspace, repo or not.
- **`attention.jsonl`.** The attention classifier's result — which ran every second and was thrown
  away — is now recorded, as transitions only, so the floor knows how long a session waited on you.
- **`wcc-team metrics --json`**, beside `wcc-worktrees`: lead time (a labelled git proxy until
  workstreams land), open work, landed, blocked time, rework, idle-but-alive, isolation cost,
  highlights and suggestions, plus task progress, task lead time and stale work. It runs as a child
  process — git never runs in the window's process — and **prints its own wall time and every git
  call**. A metric that cannot be computed gives its reason instead of a number, never a 0.
- **The Project panel** (📊, Settings → Sidebar → Project panel): the metrics, open work as a list,
  task progress per workstream, updates, and **spawn proposals with Accept / Decline** — which act
  for the proposal's addressee, under the same delegation check its own `cos-coord proposal accept`
  would face. It pins beside the stage only while one usable terminal still fits next to it;
  otherwise it opens in the main pane. Off hides 📊; the logs keep being written either way.

**★ Managers and delegation (V2 Team Floor step 10) — off by default (`v2.managers`)**
- **`spawns:` in a role file makes it a manager.** A parent may spawn a child role only when the
  child is listed in its `spawns:`, sits at or below its rung, and spawns nothing the parent cannot
  (the Charter's §Delegation). Every refusal names the condition that failed. Checked against the
  role files only — **no authority check reads an environment variable**.
- **A request directory per session.** A manager's `cos-coord spawn`, `tell` and the new `assign`
  go through `sessions/<sessionId>/requests/`, and every attempt gets a receipt. Its `tell` reaches
  only its own descendants; `assign` is the only way a session moves between groups. Off, every
  non-overseer spawn is refused, exactly as before. Kane's own channel is unchanged.
- **The team view**: ★ comes from `spawns:`, never from having children, and a session its parent
  could not have spawned is listed as Unassigned with the reason.
- **Spawn proposals.** Any session may `cos-coord propose-spawn --role … --task … --why …`. The
  record is inert; accepting it re-runs the delegation check in full, so it changes what the
  orchestrator is asked, never what it may do. Three open per session at most, a declined one is not
  re-proposed, they go stale with their proposer, and nothing ever auto-spawns. `◆N` on the row.
- **The Manager view**: open a manager's ★ for a full-width view of its team, its `spawns:` and its
  open proposals. A presentation — it grants nothing.
- Role files may write `spawns:` as a YAML block list; before, every `- item` line was dropped.

**🔒 Write claims: shared-readonly is enforced, and shared-write exists (V2 step 9)**
- **The write hook.** Claude's file tools (Edit, Write, MultiEdit, NotebookEdit) now pass through
  `coord-hook.cjs --write`. A `shared-readonly` or `scratch` session's write into a shared checkout is
  **denied** — step 8 only announced read-only; this makes it true. For shared sessions the hook
  fails **closed**; worktree sessions keep fail-open.
- **`isolation: "cheapest-safe"`** (opt-in; the default stays `worktree-always`) lets a small fix,
  a config edit or a release write the repo's own checkout under an exclusive **write lease** in the
  machine-wide `_claims/`. A held checkout falls back to a worktree; a refusal names the holder and
  the path. Rollback is `cheap-readonly`, and leases expire on their own.
- **`cos-coord lease` / `lease release`**, and leases in `cos-coord status`. A release, and a
  session's end, give a lease up only from a clean checkout.
- **Moves** refuse while a live lease is inside the repo (`live-lease`) and re-point stale ones.
- **The automatic `push` / `worktree add` locks are machine-wide and per repository (Q12).** They
  were per workspace, so two tabs could push one repo at once — and named after the session's
  folder, so two worktrees of one repo never contended at all. Now they live in `_claims/`, keyed
  on the git common dir, owned by the session id, and listed in every tab.
- **Fixed:** a session that only *wrote about* `git -C <repo> worktree add …` (a heredoc, a doc
  example) took a real lock on the literal folder `<repo>`, which outlived it — and with Q12 every
  tab would see it. A target carrying `<`/`>`, or an empty one, is not a path: the hook now allows
  the command and takes no lock.
- **Fixed:** a stale lock could be taken over twice at once — the second taker deleted the first's
  fresh lock. Every unlink and rewrite of a lock now happens under a guard.
- It is a cooperative guarantee, **not a sandbox**: shell writes are not seen
  ([docs/api.md](docs/api.md#write-claims-the-lease-and-the-write-hook)).

> **The next feature release is `1.0.0`, not `0.14.0`.** The V2 Team Floor overhaul changes the
> shell, the unit of work and the CLI contract, so it ships as a major version. See
> [docs/ci-cd.md](docs/ci-cd.md#versioning) for what that means for anything merged from here on.

**🌳 The team view, with three sort modes (V2 Team Floor step 7) — off by default (`v2.teamView`)**
Sessions nest under the session that spawned them, built from a persisted parent edge rather than
from the layout. A session whose parent died, or that was made by hand, appears under **Unassigned
with the reason it could not be placed** — a tree that silently drops rows it cannot place is worse
than a flat list, because it looks complete. Three orderings over the same tree: **Lineage** (the
order things were opened, never moves), **Triage** (worst state first, sorted *within* each level,
so a blocked session pulls its branch up and still keeps its parent), and **Needs-you pinned** (a
strip above a tree that holds completely still).

**🔐 Isolation modes (V2 Team Floor step 8) — `isolation: worktree-always` by default**
A pure `decideIsolation()` decides where a session works: its own worktree, a shared checkout
read-only, a scratch area outside every repo, or — from step 9 — a shared checkout under a write
lease. The authority rung sets a ceiling that is applied *before* the policy, so a role that cannot
land code cannot be granted a repo write under any setting. Every session row carries its mode as a
chip, and every decision is recorded in `isolation.jsonl`, because the app's own `git worktree add`
does not pass through the coordination hook and `board.md` therefore undercounts.

**🆔 Session identity and lineage (V2 Team Floor step 6) — on by default (`v2.recordLineage`)**
Every session gets a stable `sessionId`, minted once and reused across restores — tile ids are
reissued on every restore, so anything keyed to one breaks on restart. Sessions also record the
session that spawned them and the workstream they serve. `cos-coord spawn` gains `--role` and
`--workstream`, so a spawned session can run on a role other than worker-terminal, and **it now
waits for a receipt and reports the terminal it created** instead of exiting zero and leaving the
caller to guess.

**📋 A sidebar beside the tabs (V2 UI step 2) — off by default (`v2.sidebar`)**
Every workspace visible at once, each with its sessions beneath it, built as a second view of state
the app already produces rather than a second source of truth. A collapsed group still rolls up its
worst state, so collapsing never hides that something needs you.

**⬆️ Taken from the fork**
`npm run install-local` refuses to run while the app is running — it force-kills every Worktree
Command Center process, and the app is the parent of every live session on the floor. Journal tiles
autosave on an idle timer and flush on close instead of discarding. Links and right-click pastes no
longer fire twice under mouse-tracking TUIs, and plain dragging selects text again.

**🗂 The floor report's vault destination is no longer hardcoded**
It joined `Personal/Code` onto the vault root unconditionally, so every workspace's report landed in
the Personal partition whatever it described. Harmless while every workspace is personal, and a
boundary breach the moment one is not.

**🧪 The suite is honest again**
Fifteen test files drive real git in temp directories, and under a full parallel run one
`git worktree add` can exceed vitest's five-second default. Three separate false failures in one
day, each in a different file, each passing on its own. Timeouts are now 60s globally: a timeout
exists to catch a hang, and a hung pure-logic test is just as hung at 60s as at 5s.

## 0.13.0 — 2026-11-02

**🆕 A session can open a new tab, already bound to a repo: `new-tab`**
- **`cos-coord new-tab "<tab>" --repo <target>`** binds a new workspace tab to a registered
  target. **Without `--repo`, it creates a repo first.** The repo is named after the tab unless
  `--new-repo` is given, and the same initial parameters as the 🆕 form apply: `--parent`,
  `--base`, `--gitignore`, `--claude-md`/`--no-claude-md`, `--remote`. Creating means a folder,
  `git init`, README and seeds, the initial commit, registration, and the tab. The verb is Kane's
  (`COS_ROLE=god`). It prints the new workspace id and blocks for the app's answer.
- **Outside the app, `wcc-client new-tab`** does the same through the connector channel, but
  only for a connector whose `config.json` entry has `"grants": ["new-tab"]`. Registration alone
  still gives only `spawn`/`tell`. An ungranted or unregistered caller gets a rejected receipt
  with the fix, not silence. The trust boundary is argued in
  [docs/api.md](docs/api.md#what-a-connector-may-do).
- **One implementation.** The 🆕 form, the **+** tab flow and both session channels now share
  `createRepoFromParams` → `instantiateRepo`, and `openLinkedTab`. The form refuses what a
  session is refused. A tab a session made is announced in the window with an **Open** button,
  and the active tab is never switched under you.
- **The refusals that matter, before anything is written:** the target folder already exists
  (empty or not), the name is already a target on the floor (two checkouts can't share one name),
  the parent folder is missing, or git has no `user.name`/`user.email` (probed with `git var`, so
  the initial commit can't fail on it halfway). A commit that fails anyway is exit **4** with the
  path, never a success.
- **`gh` missing never fails a creation.** `gh` is looked for under
  `%LOCALAPPDATA%\Microsoft\WinGet\Packages\GitHub.cli_*\bin` as well as `PATH`. If it isn't
  there, the repo and tab are still made, and the receipt carries a warning saying so.
- **A request nobody drains is withdrawn, never fired later.** The god-outbox drain now claims a
  request before acting on it, as the connector drain already did, so the CLI's withdrawal races
  it cleanly. Exit codes are 0 / 2 (refused or withdrawn) / 3 (not confirmed) / 4 (repo left
  without a commit). The contract is in
  [docs/api.md](docs/api.md#new-tab-a-workspace-tab-bound-to-a-repo).
- **Also:** the 🆕 form now refuses a repo name already registered, and a git with no identity,
  up front. It used to create the repo and toast afterwards. `wcc-client` now refuses a flag
  that belongs to another command (`spawn … --repo`) instead of dropping it.

**⌨ Prune and relayout from the command line: `wcc-worktrees`**
- **`wcc-worktrees prune [<repo>] [--apply]` and `wcc-worktrees relayout [<repo>] [--apply]`**
  run the same planning and execution as the **⚙ Settings → Targets** buttons, from a shell, one
  repo at a time. Both are dry runs unless `--apply` is given. The output is plain text you can
  read, diff and re-run. The CLI ships in `pty-sidecar/` beside `cos-coord`. It is bundled from
  the app's own modules, so it can't drift from them. See
  [docs/architecture.md](docs/architecture.md#the-worktrees-cli-wcc-worktrees).
- **The relayout dry run lists everything by full path.** That covers every directory move,
  every transcript folder rename with its conversation count, the `.git/info/exclude` line, and
  every saved-terminal record rewritten in `.terminal-sessions.json`.
- **`--apply` refuses while the app is running**, with exit code 2 and the reason on stderr. The
  app rewrites the sessions file from memory and would undo the change. The check matches the
  name `tasklist` actually prints (`Worktree Command Center.e`, cut at 25 characters), and an
  unreadable process list counts as running. The check runs again just before the sessions file
  is written.
- **A directory that won't move is put into one of four named cases:** a process's working
  directory is inside it (and which process), a sync engine, a service's handle, or a missing
  destination parent.

**✦ A fresh start for the overseer console**
- **A new ✦ button next to ⟳ starts a fresh overseer session.** ⟳ runs `claude --continue`.
  If the conversation itself is broken, for example a turn that a safety classifier stops again
  on every resume, ⟳ replays it forever. ✦ always asks first, because the new session drops the
  context. The old conversation stays on disk and `/resume` can bring it back. The console never
  does this on its own: a silent reset would look like the history vanished.
- **After a fresh start, ⟳ resumes the new conversation.** Until the fresh session writes its
  own transcript, the old one is still the newest file, and `--continue` would take it straight
  back. The transcripts on disk at the fresh start are now skipped while
  they stay unwritten. If you `/resume` into one and keep talking, it counts again.

**🔧 Fixes**
- **Closing a tile with × no longer deletes a branch that holds unmerged commits.** The × ran
  `git branch -D`, which force-deletes without checking anything. On 2026-10-21 it deleted
  apartment-planner's `wt/main-2` with three unmerged commits on it. They survived only because a
  remote happened to have a copy. Now × works in this order:
  - It commits any uncommitted work onto the branch as a `wip:` commit, as ending a session does.
  - It removes the worktree.
  - It deletes the branch only if every commit is already in the base branch. That is checked
    three ways: by ancestry, by patch-id (`git cherry`, which catches a rebase or cherry-pick) and
    by content (`git merge-tree`, the only check that catches a squash of several commits).
  - Otherwise it keeps the branch and a toast says why, e.g. "3 commits not in main".
  - If it can't establish merged-ness (for example, the base branch is gone), it also keeps the
    branch.
  - One limit is still there: a squash-merged branch whose lines the base has changed again
    since can't be told apart from unmerged work. It is kept.
- **"Nest worktrees…" is greyed out when there's nothing left to nest.** The button used to
  appear whenever the old shared `.claude-worktrees/<repo>` folder existed. A successful relayout
  leaves that folder behind empty, so the button stayed and did nothing when clicked. The button
  now counts the worktrees `git worktree list` reports in the old folder:
  - If there's at least one, the button is enabled and its tooltip gives the count.
  - If there are none, the button is shown but disabled, and its tooltip says why. It also says
    whether the folder is empty or still holds leftover entries that aren't worktrees.
  - If the folder doesn't exist, the button is hidden.
  - The empty folder is never deleted.
- **"Prune merged worktrees…" says plainly when there is nothing to prune.** The dialog used to
  open with "0 of N worktrees can be removed". Now it opens with "Nothing to prune", followed by a
  count of the reasons each worktree is kept, e.g. "Kept: 5 with unmerged commits, 2 with
  uncommitted changes". Repos with no worktrees are listed together on one line instead of as
  empty sections. If no repo has any worktree, a toast says so and no dialog opens.
  `wcc-worktrees prune` prints the same text.
- **Prune no longer blames OneDrive for a worktree a terminal is sitting in.** The held-open probe
  is a rename done by Node, and Node reports a process's working directory inside the folder as
  `EBUSY`. git calls the same hold "Permission denied". Prune was treating every `EBUSY` as a sync
  engine and saying "pause syncing". That was measured to be wrong on 2026-10-16. Such a worktree
  now names both causes, the cwd holder first.
- **The overseer console's buttons and refresh prompt use its current name.** The ⟳ and ×
  tooltips and the "Refresh …?" confirm still said "Kane" after the console was renamed. They
  now follow the console's name, and a rename updates the tooltips right away.

**🧪 The `wcc-worktrees` tests broke CI on the Linux runner**
- **Two hold-diagnosis tests now run on Windows only.** The sync-engine and missing-parent cases
  hand the diagnosis drive-letter paths, and Node's POSIX path functions on the ubuntu runner
  can't parse them, so `main` went red at the `wcc-worktrees` merge. CI-only — the app runs on
  Windows, and what those cases check is Windows behaviour. They use the same Windows-only guard
  as the `PATH`-resolution tests.

## 0.12.0 — 2026-10-14

**🛡 Closing or removing a worktree no longer deletes what a junction inside it points at**
- **Removing a worktree used to delete the target of any junction or symlink inside it.**
  `git worktree remove`, with or without `--force`, deletes *through* a directory junction into
  its target. This is how the primary checkout's `node_modules` was wiped once: a worktree's
  `node_modules` was a junction to it, and the worktree was removed. Every removal path now drops
  each link first, and removes only the link. That covers closing a tile with ×, the
  pristine-worktree cleanup, and **Prune merged worktrees…**. If a link won't go, nothing is
  deleted: not the worktree, and not its branch.

**🧹 Prune worktrees whose work is already merged**
- **⚙ Settings → Targets → Prune merged worktrees…** checks every worktree of every repo target
  and shows the result before anything is removed. Results are grouped by repo, with totals
  ("18 of 30 worktrees in worktree-command-center are prunable, holding 12 conversations"). Each
  worktree gets one line saying how its work was found merged, or every reason it is kept.
- **Every line says how many Claude conversations removing it would orphan.** A transcript is
  keyed to its worktree's path. Remove the worktree and the conversation isn't deleted, but it
  drops out of the Coordination panel and Reopen can't reach it. That is easy to miss, so the
  count is always shown.
- **A worktree is removed only if all of these hold, and each failure is listed separately:**
  its commits are all in its base branch, nothing is uncommitted, no terminal is running in it,
  no saved terminal would resume in it, it isn't held open (the held-open probe from **Move…**),
  it isn't locked or holding submodules, and it isn't the repo's own checkout.
- **Squash and rebase merges are recognised.** A squash or rebase merge leaves the branch's own
  commits out of base, which fools `git branch --merged` and `rev-list`. So there are two more
  checks. `git cherry` matches rebased or cherry-picked commits by patch-id. `git merge-tree`
  catches a squash: if merging the branch would change nothing, its work is in. Lines merged
  either way are labelled as such. There is still one blind spot: a squashed branch whose lines
  base has changed since looks unmerged. It is kept, and its line says so.
- **Branches are never deleted.** A branch costs nothing, and four of these repos have no remote,
  so the branch is the only copy. A pruned worktree can come back, conversation included:
  `git worktree add <path> <branch>`.
- **Symlinks and junctions inside a worktree are unlinked before it's removed.** Testing showed
  that `git worktree remove` deletes *through* a directory junction. Worktrees here often
  junction `node_modules` to the primary checkout's, and a plain removal would have deleted the
  primary checkout's `node_modules`. The dry run lists every link it will unlink.
- **Worktrees whose folder is already gone are left alone.** git's entry for one is what lets
  Reopen recreate it, so there's no blanket `git worktree prune`.
- Just before removing anything, everything is checked again. A worktree that changed after you
  confirmed is skipped. `git worktree remove` runs without `--force`, so git refuses anything
  that turned dirty.

**📂 Worktrees live inside their own repo**
- **New worktrees are created in `<repo>/.claude-worktrees/<branch>`**, not in a shared
  `.claude-worktrees/<repo>/` folder beside the repo. A repo's worktrees now sit with it and
  move with it.
- **The repo's own `git status` stays clean.** `/.claude-worktrees/` is added to the repo's
  `.git/info/exclude`. That file is local to this clone and never committed, so no tracked file
  changes and nothing needs merging. The floor scan adds the rule to every repo target, and a
  worktree is never created in a repo where the rule couldn't be written. Without it, every
  primary checkout would show the folder as untracked, which reads as dirty and would make every
  **Move…** refuse.
- **Existing worktrees keep working where they are.** Everything finds a worktree by its
  recorded path, so a machine with some repos migrated and some not works normally.
- **⚙ Settings → Targets → Nest worktrees…** appears for any repo that still has worktrees in the
  old shared folder. It is **Move…** with the repo staying put. You see the whole plan first.
  Each worktree moves with `git worktree move`, which is atomic and rewrites both ends of the
  link. Its Claude transcript is renamed so Reopen still finds it, and saved terminals are
  repointed. The emptied old folders are removed. It refuses, rather than half-moves, if any
  worktree it would move is dirty, open in a terminal, held open, locked, or has submodules
  checked out (git won't move those). The repo's own checkout and the worktrees that aren't
  moving can be in any state.
- **A move or relayout that stops halfway resumes correctly.** The journal records which
  worktrees it planned to relocate. A re-run can then tell a worktree it already moved apart from
  one that was always inside the repo.
- **Move…** now relocates worktrees from the old shared folder into the repo's new location,
  instead of into a shared folder beside it.

## 0.11.0 — 2026-10-14

**🚚 Move a repo, and everything that points at it moves too**
- **⚙ Settings → Targets** lists every target with **Move…**, **Repoint…** and **Forget**.
  Until now a target could only be *added*. A repo whose folder moved kept a dead entry in
  config.json forever, and editing the file by hand only worked with the app closed.
- **Move…** changes everything that holds the repo's path in one operation:
  - the **repo folder**;
  - **both ends of every worktree link**, via `git worktree repair`;
  - the **worktrees themselves**. New worktrees are created beside the repo's parent, so a move
    changes where they go. Worktrees in the old `.claude-worktrees` folder are moved with
    `git worktree move` to where new ones will now be created.
  - **config.json**: the target, every tab linked to it, and closed tabs that would come back
    linked;
  - **saved terminals**, so a reopened tab finds them;
  - the **Claude transcripts** in `~/.claude/projects`. Those folders are named after the path,
    so without the rename a moved worktree's conversation is orphaned: still on disk, but
    unreachable from Reopen.
- **You see the whole plan before anything changes.** That covers every folder that moves,
  every link repaired and every transcript renamed. It also warns about a repo with **no
  remote** (every branch exists on this disk only) and other config values still pointing at
  the old path.
- **It refuses rather than half-moves.** A move is refused if:
  - a terminal is running in the repo or any of its worktrees;
  - anything is uncommitted (it names the files; park them as `wip:` first);
  - a folder is held open by another process;
  - a submodule points at an absolute gitdir;
  - the destination is on another drive, or already exists;
  - a worktree is locked;
  - two transcript histories would be merged.

  Every reason is listed at once, with a **Re-check** for after you've dealt with them.
- **Open folders are detected by trying.** The check renames the folder in place and straight
  back, because Windows gives no other honest answer. A shell whose working directory is
  inside a folder pins it, and no process listing shows that. When a process's command line
  names the folder, the plan names that process.
- **A move that stops halfway says where it stopped, and Re-check finishes it.** Each step is
  either atomic or safe to repeat. The plan is always rebuilt from what is on disk, so a re-run
  does exactly the steps that are left.
- **Afterwards it reads everything back** instead of trusting the writes. Every commit that
  existed before must still be there (`git cat-file`), every ref must be unchanged, and every
  worktree must resolve with nothing left prunable. The refs recorded before the move are kept
  in `repo-moves/` in the app's data folder, so a resumed move is checked against the original.
- **Repoint…** is for a folder already moved by hand. It points the target, its tabs and saved
  terminals at the new path and runs `git worktree repair` there. It does not rename
  transcripts; use Move for that.
- **Forget** removes the target. Nothing on disk is touched.

**🗂 A new workspace tab starts a project: it is born linked to a repo**
- **+ add** now asks, after the tab's name, what the tab is for: a **new repo**, an **existing
  repo** already on the floor, a **folder you browse to** (a repo, one repo out of a dev root, or
  a plain folder target), or **no repo for now** — the old empty tab. Backing out makes no tab.
- The tab remembers its repo and opens with it, and the branch it was created on, already
  selected in the toolbar. Hover a linked tab to see where it points. Tabs made before this have
  no link and look and behave exactly as they did; a closed tab comes back from Undo or
  Recently closed still linked.
- **A new repo is instantiated with initial parameters** — the ones that are awkward to change
  after the first commit, since every worktree branches from it: the **base branch** (default
  `main`), a **.gitignore** (general / Node / Python / none) so `node_modules` or a `.env` never
  lands in history, a **CLAUDE.md** seed for the sessions that will work there, and optionally
  a **private or public GitHub remote** via `gh`, pushed on creation.
- `gh` is found on PATH or where winget leaves it (`%LOCALAPPDATA%\Microsoft\WinGet\Packages\
  GitHub.cli_*\bin`). Without it the remote choice is shown disabled, with the reason. A remote
  that fails says the local repo is fine and how to add one later.
- Before anything is written you get a confirm listing the exact folder and files. The folder
  must not exist yet, so nothing already on disk is ever written over.
- **A repo created without a commit is now an error, not a footnote.** It happens when git has
  no `user.name`/`user.email`, and it means no terminal can start there: a worktree needs a
  commit to branch from. The toast stays up 30 seconds and says what to do.
- The top bar's 🆕 **New repo** runs the same form, so there is one way to make a repo. The last
  folder you created one in is proposed next time (`newRepoParent` in config.json).
**🩹 A terminal no longer reads "[session ended]" while its session is still running**
- **One death was reported twice.** The sidecar sends an exit frame with claude's code and then
  exits itself, so every session's end reached the tile twice (measured on the real sidecar:
  code 1, then code 0, 8 ms apart). A restored tile whose `--continue` found no conversation ran
  its fresh fallback twice: two new `claude` processes in one worktree, both painting into the
  same terminal, one of them held by nothing.
- **A replaced session's death landed on its replacement.** ⟳ Refresh, the account switch and
  the fresh fallback all start a new session in the same tile. The old one's exit, arriving
  after, set the tile to ended and printed `[session ended (code 1)]` (code 1 is `taskkill /F`)
  over the live one. The next keystroke then "revived" it, starting another session without
  killing the running one. Seen on 2026-10-14 in three QMK-Flasher tiles: the screen said ended,
  `claude` was alive behind each.
- `SessionBridge` now reports each death once, and says nothing more, output or exit, once its
  owner has asked for the kill. Every owner (tiles, overseer consoles, probes) gets the fix.
**🜲 Every duplicate overseer console died on launch; the primary never did**
- A duplicate opened with 🜲+ gets its own home directory (`.god/<group>-N`), which claude has
  never seen — so it opens its **workspace-trust dialog** first, with the cursor on "No, exit".
  The primaries' homes were trusted long ago, which is why only duplicates were affected.
- Once the folder is trusted, `--continue` finds no conversation and exits 1 with "No conversation
  found to continue". The fresh fallback missed that on both of its tests: the probe kept the
  **first** 2048 bytes and the dialog fills them (the panel is repainted on every resize while it
  waits — captured through the sidecar, the refusal starts at byte 4642 of 4715), and the exit
  lands ~8s after launch because a person had to answer the dialog, past the 4s catch-all window.
- The console printed `[… session ended (code 1)]` and never reached a first turn. That is why no
  duplicate home directory on this machine has a transcript, in any workspace.
- The probe now keeps the **last** bytes instead of the first, so a refusal is seen wherever it
  appears in the output.

**🧪 `orphanTranscripts` found no orphan on a POSIX host**
- It called `path.dirname` on a Windows-spelled path. On Linux `` is not a separator, so the
  result was `"."`, nothing ever matched the project directory, and every job transcript stayed
  eligible. CI-only — the app runs on Windows — but it broke the build on `main` and the module's
  own `norm()` exists precisely to compare paths "either separator, any case". Now splits after
  normalising, so neither separator is privileged.

**🔌 The connector channel gets a read side**
- **`floor/state.json`** sits beside `floor/INDEX.md`: the same roster as JSON (`v: 1`), written
  in the same snapshot pass, so the two can't disagree and nothing new polls. Per session: name,
  kind (`terminal`/`journal`/`god`), repo, branch, worktree path, busy/idle, hidden, and
  whether a connector `tell` can address it. It also carries the worktree ledger from the last
  scan (what `worktrees.md` renders), with its own `scannedAt`. Written temp-then-rename, so a
  program polling it never reads half a file.
- **`wcc-client`**, a client for that channel, ships in `pty-sidecar/` beside `cos-coord`. Any
  process on the machine — a plain `claude` session in another folder, a script — can run
  `wcc-client floor`, `spawn <repo> --task …` and `tell <terminal> "…"` instead of hand-writing
  envelopes, the temp-file rename and a poll loop. spawn and tell **block on the receipt**: exit 0
  with the terminal's name, 2 with the app's reason when rejected, 3 when the app took the request
  but didn't confirm in time. A request the app never picked up is **withdrawn** at the deadline,
  so a spawn can't fire hours later when the app next starts.
- It is a connector, not a looser `cos-coord`: it writes only into `connectors/<id>/requests/`,
  never `god-outbox/`, and the id must still be registered in `config.json` — an unregistered
  caller gets a rejected receipt.

**📚 The reference docs move out of the README**
- **`docs/api.md`** is the external API written as a contract: where things live, registration,
  field tables for `state.json`, every request kind and the receipt, **every reject reason** in
  the order they're checked, `wcc-client` with PATH setup and exit codes, and an end-to-end
  example to paste.
- **`docs/architecture.md`** covers the PTY sidecar and the scripts beside it, the coordination
  directory file by file, Kane's `god-outbox/` vs the connector channel, and agent role files and
  the 📖 Roles view.
- The README is an overview again (340 → 152 lines). Each section that moved keeps its heading
  with a link, so old links still land somewhere.
- Code comments in `god.ts` and `coord-store.cjs` still called `god-outbox/` a supported
  external contract, which the README had stopped saying long ago. They now say what it is: Kane's
  channel, with outside callers sent to the connector channel.

## 0.10.0 — 2026-10-01

**🖥 The memory panel answers "what is this machine spending memory on" — a System view**
- The same analysis was run by hand from a terminal three times (Sept 16, Sept 29, Oct 1), and
  each answer lived only in scrollback. Saving one would not help: free RAM went 0.7 → 13.2 GB
  in two days and Memory Compression ran 1,058 → 3,892 → 1,471 MB. So this is a live view, not
  a saved report.
- The panel now has **Sessions** (unchanged) and **System** tabs. Both read the **same
  snapshot** from the same single poller, so they cannot disagree. Switching tabs never
  measures anything.
- **svchost by hosted service.** "svchost: 1.9 GB" reads as one program. It is 98 separate
  processes hosting 106 services, the heaviest 69 MB, because Windows gives each service its
  own process on any machine with more than 3.5 GB of RAM. The view shows the heaviest hosts by
  service name, then totals per `-k` group.
- **The `-k` group is read from each service's image path** (`Win32_Service.PathName`). Windows
  hides that path in the process's own command line unless the app is elevated (88 of 97 on
  the machine this was built on), but not in the service list. A host that neither source
  names is counted and explained, never shown as `?`.
- **`claude.exe` is attributed by process tree, never by name.** It is three different things:
  sessions under this app, the Claude desktop app and its Electron helpers, and **CLI sessions
  started outside the app**. Nothing on the floor tracks that last kind and auto-close cannot
  reach it. On the day this landed it was 5 processes holding 1.1 GB.
- **vmmem says what is behind it**: WSL (which distro), Docker, another Hyper-V guest, or
  nothing. It is an accounting entry for a VM, not a program, so a bare number gives you
  nothing to act on.
- **Memory Compression is labelled a symptom.** It is often the biggest line, and acting on it
  is always wrong. Windows compresses pages under pressure and the line unwinds by itself.
- **Read-only, deliberately.** No stop, disable or kill for any service. Closing a session can
  be undone. Stopping a service can take audio, networking or the firewall down, and there is
  no undo. `Win32_Service` is queried only while the System tab is showing, at most once a
  minute unless you press ⟳.

## 0.9.0 — 2026-09-29

**🧹 Finished sessions left alone can close themselves — off unless you turn it on**
- Measured on a 24-hour-old app: **47 `claude` processes holding 7.9 GB** against 5 terminals
  on the floor. The memory panel could already close them in bulk, but only when someone opened
  it, picked a threshold and confirmed — a chore nobody does.
- **⚙ Settings → Auto-close finished sessions**: Off (the default) or 1 / 2 / 4 / 8 hours. While
  it is off nothing is even watching; a missing or malformed setting reads as off.
- **Idle is not finished.** A session sitting at "Do you want to proceed? 1) Yes 2) No" is idle
  by every measure — and has been idle for an hour precisely *because* it is waiting for you. So
  on top of the manual bulk close's rules (never busy, never the usage probe, never a dead tile)
  it never touches a session at a prompt or a menu (the judgement `handleReady` already makes
  before firing a watch), never one showing an error, never the overseer, a journal, a folder
  target or the locked tile.
- **Left alone means left alone.** Typing into a tile, answering it from the chat, clicking or
  Alt+arrowing onto it, locking it or resurfacing it resets its clock. The app centering a tile
  on its own does not.
- **Warned, never silent.** A notice names every session a minute before anything closes, with
  **Keep them** and **Close now**. It re-checks every 10 s: anything that starts working, hits a
  prompt, errors or is touched in that minute is dropped and named as spared. What was closed
  stays on screen until dismissed, so a floor that emptied while you were away says so.
- **Reversible.** It closes through the same path as the memory panel: uncommitted work is
  parked as a `wip:` commit, the worktree and branch are kept, only the process is killed.
  Coordination panel → the branch → Reopen brings the conversation back.

**🜲 Kane can end a worker's session without losing it: `cos-coord close "<name>"`**
- Goes through the memory panel's End (`endSessionKeepingWork`), not the tile's ×. Uncommitted
  work is parked as a `wip:` commit and the process is killed. The worktree and branch are
  **kept**, because the transcript is keyed by worktree path. Reopen in the Coordination panel
  brings the session back.
- **Refuses, with the reason and exit 2**, when:
  - no terminal has that name
  - the name matches more than one terminal. `tell` delivers to the first match, but ending a
    session on a guess is a different kind of act.
  - the target is a journal
  - the target is an overseer console. That includes a Kane closing itself.
- **A mid-turn session is closed, and the result says so**, as `closed <name> (was mid-turn)`.
  The overseer named the terminal on purpose, which is not the same as a bulk sweep, so this
  does not refuse. It does say what it interrupted.
- **Blocks for a receipt, like `tell`.** `tell` and the connector channel got this guard after
  they reported success for things that never happened. `close` has it from the start. It exits
  0 only after the app says the session ended. If the app gives no answer in 45s, it exits 2 as
  *not confirmed*.

## 0.8.0 — 2026-09-29

**📊 A floor report: the whole floor in one file, for tools and for people**
- `floor-report.json` + `floor-report.md` in `<userData>/.coordination/` join what was scattered
  across `worktrees.md`, `floor/*.md`, config and the sessions file: every **tab** (live and saved
  sessions, repos touched), **target** (branches, worktrees by state, how many a terminal holds,
  last commit), **worktree** (state, ahead/behind *and the base they were counted against*, dirty
  files, who holds it), **terminal** (busy/idle, idle time, memory), and the gauge's three-way
  memory split. Session groups that no tab owns are listed, so a leftover like `test-2` shows up.
- **A join, not a scan.** It is built from each grid's last worktree scan and the memory tracker's
  last snapshot, and refreshes when a scan lands or when you press **📊 Report**. No timer of its
  own. The scan itself got *cheaper*: one `git for-each-ref` per repo now answers the park check
  that used to cost a `git log` per worktree, and supplies the branch counts and commit dates.
- **Ahead/behind no longer implies "merged" when it wasn't measured.** A branch outside
  `wt/<base>-N` that no terminal holds was compared with itself and always read `↑0 ↓0`. The
  report shows `—` for those instead.
- **Visible in Brain 2.0 through the vault.** When `roleLibrary.path` points at a vault's
  `_meta/agents`, the report is also written to `Personal/Code/Floor Report.md` + `floor-report.json`.
  This is the app's first vault write, so it is kept narrow: those two files only, overwritten in
  place, no folder created, every failure swallowed. It is throttled to once every five minutes
  (or immediately on 📊 Report), so OneDrive and Brain 2.0's indexer are not woken every 30s.
- **`/floor-tasks` skill** reads the report and proposes candidate tasks, each citing the report
  facts behind it and carrying a `cos-coord spawn` brief. **It never spawns anything**: some of
  these repos are dormant on purpose, and deciding what is worth doing stays with you.

**🧠 The RAM gauge shows three quantities instead of one, because one was answering its own
question wrong**
- The bar drew this app's share of physical RAM and left the rest as empty track. Measured on
  2026-09-17: Worktree Command Center **1.1 GB** across 16 processes, everything else
  **17.1 GB**, actually free **12.9 GB**, total 31.1 GB. So it displayed `1.1/31 GB` — about
  **3% filled**, reading as a machine with 30 GB of headroom when there was 12.9 GB. The empty
  97% was silently conflating "free" with "in use by something else", and today that difference
  was 17 GB. The one question a pressure gauge exists to answer — *can I open another terminal?*
  — was the one it answered wrong, in the dangerous direction.
- **Three segments, in the order you read them:** this app (accent, and it stays **first** so
  its size is read against a fixed left edge — it is the quantity compared over time and the
  bar is 38px wide), other processes (muted), free (the unfilled track, which already reads as
  empty without a third colour or a legend). The label leads with the app's own figure, because
  that is the actionable number and the reason the widget exists: `1.1 GB · 18.2/31 used`.
- `os.totalmem()` is still read once. **`os.freemem()` is re-read every poll** — free is the
  fastest-moving of the three, and the number the old bar silently assumed was everything it
  was not drawing. Neither call spawns a process, so this adds nothing to the ~300 ms snapshot
  the tracker budgets for.
- **The seam is admitted, not reconciled.** Free and total come from the OS and are
  authoritative. This app's figure is a sum of process **working sets**, which over-counts:
  shared pages — the Electron runtime behind sixteen processes — are counted once each. `other`
  is a remainder, so it inherits that error backwards and can compute negative. It is clamped
  at zero, the app segment is drawn no wider than the measured used space so the three
  fractions still sum to 1, the label keeps reporting the app figure **as measured**, and the
  tooltip says plainly which number is the soft one. A gauge that quietly reconciles two
  incompatible measurements is worse than one that admits the seam.
- **Each segment reports its own state.** The gauge's warning colour still means *something
  about this app needs attention* — unattributed memory first, then the app's own share,
  unchanged thresholds. Machine pressure is a second, independent signal and it tints the
  **free** segment alone. If a machine filled by Chrome could redden the app's gauge, the one
  reading that must be trusted would start crying wolf about things nobody can fix from here —
  precisely the failure the unattributed row was designed to avoid.
- The panel's total row had the same ambiguity (`1.1 GB total`) and gets the same split:
  `1.1 GB this app · 17.1 GB other · 12.9 GB free of 31.1 GB`.

**🪟 The chrome fits a narrow window instead of running off the edge of it**
- On a 1080px-wide window (a portrait monitor, a half-screen snap) the top bar's eleven controls
  came to roughly 1330px on a single non-wrapping row. `#app` is `overflow:hidden`, so the
  right-hand end — Phone, Settings, Changelog, Roles — was simply **clipped away**, with no
  scrollbar and no way to reach it.
- The bar wraps now, so nothing can ever be unreachable. Above that, it spends less on chrome as
  the window narrows: under 1300px the brand drops to 🌳 and the gutters tighten, under 1150px the
  button labels drop to icons, each keeping its word as a tooltip. Measured on the real
  stylesheets at a 1078px viewport: **one row, 41px tall, 280px to spare** (was clipped).
- **Docked consoles shrink instead of overflowing.** `.cos-god-panel` was `flex: 0 0 380px` — no
  shrink — so Alpha plus two 🜲+ duplicates asked for 1140px of a 1080px window and the last panel
  ran off the edge. They are `0 1 380px` now, with a 240px floor.
- **The stage has a floor too.** It was the only fully-compressible item in that row, so three
  docked consoles squeezed it to **eleven pixels** — technically on screen, entirely unusable. It
  keeps 300px, and if the row still cannot fit, the dock scrolls rather than letting
  `overflow:hidden` eat a panel.
- `tests/fixtures/topbar-fit.html` is the measuring harness: the real stylesheets against a copy
  of the bar and the dock row, with `window.measure()` returning the widths and row counts. Kept
  because none of this is checkable in vitest — jsdom has no layout engine.

**🜲 An overseer console no longer comes back dead because a background job outranked it**
- The primary console for a workspace restored itself with bare `claude --continue`, which takes
  the **newest transcript** in that home's project folder. That is the right guess until the
  console spawns a background job: the job forks its own session into the *same* folder and keeps
  writing after the console is gone. On the next launch `--continue` reached for the job's
  transcript instead — and when the daemon still held that session open, the console exited on
  arrival. Observed on `.god/default`: the job forked at 22:39:59, the app restarted at 22:42:32,
  and Alpha never came back.
- **The resume now names the file it wants.** Jobs recording a transcript in this home's folder
  are orphans by construction at restore time — no console for the home exists yet, so any such
  job belongs to a console that is already gone. The newest transcript that is *not* one of
  theirs is passed as `--resume <file>`. With no job on disk nothing changes: still `--continue`.
  When *every* transcript belongs to a job, the console starts fresh rather than adopting a
  conversation that was never its own.
- Matching is on the transcript **path**, never a session id — a job's folder is named with a
  short id (`45d9196d`) while its transcript carries the full uuid (`45d9196d-8a96-…`), so keying
  by id silently matches nothing and the orphan stays eligible.
- **The fresh-session fallback is no longer one string.** It fired only on
  `no conversation found to continue`, so any other refusal left `[… session ended (code N)]` on
  screen and a ⟳ that re-ran the identical doomed command. Now a known refusal *or* any exit
  inside the first 4s — a resume that never got off the ground — retries fresh, says so in the
  terminal, and logs the first output to devtools. The retry runs with the fallback disabled, so
  it can never loop.

## 0.7.0 — 2026-09-16

**🧹 The memory panel can close unattributed processes — but only ones old enough to be safe**
- The unattributed row reported a leak and offered nothing to do about it, deliberately: those
  pids belong to nothing the app can name. But the only remedy left was **restarting, which
  kills every session on the floor** to reclaim memory held by things that are not sessions.
  That is why the usage-probe leak was allowed to run for hours — the cure cost more than the
  disease.
- **Unattributed is not a synonym for leaked.** It means "under this app's pid, claimed by no
  session", and on a healthy floor that set holds `git` invoked by the coordination hooks on
  every Bash call, `cos-coord`, and their conhosts. A `git` killed mid-write can leave an
  `index.lock` in a repo eight terminals share, and the damage surfaces much later as a
  confusing lock in someone else's worktree. A blanket kill would eventually eat a real
  operation.
- **Age is the safety mechanism**, because the two populations differ by orders of magnitude in
  lifetime: transients live for seconds, a leaked `claude` lives for hours. A process is
  offered only after it has been unattributed in **every** snapshot since it was first seen,
  for over **3 minutes** *and* at least **3 polls**. Both, because the poll cadence changes
  between 60s (gauge alone) and 20s (panel open), and either gate alone is wrong at one of the
  two rates. Any gap resets the clock.
- **Identity is pid plus creation time, never the pid alone.** Windows recycles pids; keyed on
  the number, a recycled pid would inherit the dead process's age and the button would offer to
  kill something four seconds old. `CreationDate` now rides along in the same `Win32_Process`
  query — there is still never a second one.
- **A whole tree has to qualify, not just its root.** `killProcessTree` takes the tree, so a
  stale parent with a four-second-old `git` under it is left alone until the `git` is gone.
  That is also what makes it impossible to touch anything a session claims.
- **The confirm names every process** — what it is, how long it has been unattributed, how long
  it has been alive, and what it is holding — with the total and a plain statement that
  anything younger is being left alone. You cannot consent to a number.
- It **measures twice and kills once**: the plan is rebuilt before the confirm and again after
  it, and only the trees in both are killed. Refusals are reported as refusals, so a kill that
  silently failed can never read as freed memory.
- **Never automatic, at any threshold.** Which processes matter is a judgement the person
  looking at the floor has and an auto-reaper does not.

**🧠 Session memory is a gauge in the top bar, not a panel behind a button**
- The memory tracker shipped behind a `🧠 Memory` button, so you only saw the number once you
  already suspected something — exactly backwards for the bug it was built for. The usage-probe
  leak ran for hours at 3 GB/hour while the floor looked healthy, and nobody opens a memory panel
  on a machine that seems fine. **A number you have to ask for cannot warn you.**
- A compact gauge now sits beside the usage battery and borrows its idiom: `🧠 ▓▓▓▓░░░░ 2.3 GB · 7`
  — a small bar, a number, click for detail. Clicking opens the same panel, which is unchanged.
  The `🧠 Memory` button is **gone**, not hidden: two entry points to one panel is clutter.
- **The bar is denominated in physical RAM** (`os.totalmem()`, read once). Without a denominator
  "2.3 GB" means nothing — noise on a 64 GB box, a third of the machine on a 16 GB one.
- **It colours on UNATTRIBUTED memory first, total second.** Unattributed is the leak signal:
  memory the app holds that no session on the floor accounts for. A high total is perfectly
  legitimate with twelve sessions open, so a warning on total alone would have stayed quiet right
  through the probe leak. The usage battery's own probe is claimed by name, so a healthy probe
  never lands in unattributed — only a leaked one does.
- **Two cadences, one poller.** The tracker's rule was "poll only while the panel is open", for a
  good reason: a memory tracker that itself spawns a process every few seconds is the bug it is
  reporting. An always-visible gauge can't honour that as written, so the gauge polls at 60s, the
  panel raises the shared rate to 20s while open and drops it back on close, and there is never
  more than one `Win32_Process` query in flight.
- **60s was measured, not guessed**: one snapshot on a 16-core machine with ~416 processes costs
  ~300 ms wall and ~280 ms of CPU (~155 ms of that is PowerShell startup, ~130 ms the query
  itself) — about 0.5% of one core at 60s, 1.4% at the panel's 20s.

**🪟 The stage lays tiles out by the SHAPE of the space, not just how many there are**
- Both layout functions picked their shape from the tile count alone — `ceil(sqrt(n))`, with the
  stage width and height used only to size cells inside a shape already decided. Four terminals
  were a 2x2 grid on every screen there is: on a portrait monitor that halved an already-narrow
  width, on an ultrawide it left the horizontal space unused.
- The shape now comes from a search over every (cols, rows) that can hold the tiles, picking the
  one that maximises the smallest resulting cell **measured in character cells**. Portrait and
  ultrawide stop being special cases — the same rule produces a stacked column on a vertical
  monitor, full-height columns on an ultrawide, and 2x2 on a square screen.
- The minimum — roughly **80 columns by 20 rows**, below which the Claude TUI wraps badly and the
  input box falls off the bottom — is read from the LIVE terminal metrics, not hardcoded in
  pixels. Cell size moves with the font size and the display DPI, so a pixel floor is correct on
  one screen and wrong on the next, which is the whole bug. The old `90px`/`60px` floors are gone.
- **A layout preference per workspace**: Auto (default) · Grid · Columns · Rows · Focus. It rides
  on the same per-tab state as the repo/branch/model/effort dropdowns, so a tab opened on a
  vertical monitor keeps its own choice across restarts.
- **Auto follows the window as you resize it**, reading the stage aspect: narrow stacks into rows,
  ultrawide splits into full-height columns, everything between gets the best-fit grid. Switching
  bands needs the aspect to cross the boundary by ~10% — without that margin, dragging a window
  edge flips the layout back and forth for the whole drag.
- **The centred layout puts its satellites where the stage has room**: top/bottom bands on a
  narrow stage, left/right columns on a wide one. They used to round-robin into left, right, top,
  bottom by index, so on a portrait monitor the first two satellites took 40% of the scarce
  dimension. Their thickness is now capped so the centre keeps a usable terminal.
- **When the tiles genuinely cannot fit, the stage scrolls** rather than shrinking them into
  unreadable slivers, and it prefers to scroll downwards past full-width tiles over sideways past
  half-width ones. Nothing is auto-hidden — a tile never vanishes without being asked.

**🧠 Memory — what every session costs, and what is running that no session owns**
- A panel, next to Changelog, listing every live session ACROSS EVERY WORKSPACE with its repo and
  branch, the RAM of its sidecar and everything under it, and how long it has been idle, biggest
  first. The sessions you forget are by definition in tabs you are not looking at, so a panel
  scoped to the visible tab would miss exactly the ones being hunted.
- Attribution comes from the **process tree, not the tile list**. Each tile's `SessionBridge` now
  exposes its sidecar pid, and a session's memory is that pid's subtree rolled up — exact
  ownership, no command-line string matching. One `Win32_Process` snapshot per poll returns every
  process, its parent and its working set in a single call; a tracker that spawned a process per
  session to count processes would be the bug it exists to report.
- **Anything under the app that no session claims gets its own "Unattributed" row**, at the top,
  in red. That row is the feature, not an edge case: replaying the 2026-09-16 snapshot with the
  five sessions the floor was showing puts **13.6 GB across 237 processes** in it. A tracker built
  by summing tiles would have agreed with the floor and reported five healthy terminals.
- Polls every 20s and ONLY while the panel is open. The snapshot subtracts the process it spawns
  to take the snapshot — otherwise ~85 MB of PowerShell lands in "Unattributed" every poll, the
  measuring tool reporting itself as a leak and the one row that must be trusted crying wolf.
  The usage battery's own probe is a named row for the same reason.
- **Closing never happens on its own** — which sessions matter is a judgment the app does not
  have. Close one, or close every session idle longer than a chosen threshold; the bulk confirm
  names them rather than just counting them, and never includes a session that is working.
- Closing from here is deliberately NOT the tile's ×, which deletes the worktree and branch.
  Transcripts in `~/.claude/projects` are keyed by worktree PATH, so deleting the worktree is
  exactly what would make one unresumable. Uncommitted work is parked as the usual `wip:` commit,
  the process is killed, and the worktree and branch stay — Reopen brings the whole thing back.
  The panel says so, because that is what makes the button easy to press.
- Closing a BUSY session warns that it loses the turn in progress; closing an idle one says
  plainly that nothing is lost. That distinction is the only real risk in the feature.

**The usage battery leaked a `claude` session every five minutes — about 3 GB an hour**
- Measured on the live machine 2026-09-16: 81 `claude` processes holding 19.5 GB and 80 node
  sidecars holding 3.5 GB, while the floor showed five terminals. 31 of those sidecars sat in the
  usage-probe's scratch directory, spaced exactly 5.0 minutes apart from 05:50 to 08:20 — one per
  `AUTO_MS` tick of the usage bar, going back to the moment the app started.
- The cause was a callback that outlived the session it belonged to. `UsageProbe` keeps the
  current session in `this.bridge`, and each session's `exit` handler cleared that field without
  first checking the session was still the current one. When a refresh's first pass came back
  empty, the probe killed it and immediately started a replacement; the dead session's `exit`
  landed a few hundred ms later and nulled `this.bridge` out from under the *live* one.
  `refreshOnce()` then threw `session unavailable` before reaching its `dispose()`, and the
  running sidecar's pid was gone from the program for good. Reproduced deterministically:
  2 sessions spawned, 1 leaked. After the fix, 2 spawned, 0 leaked.
- The handlers are now addressed to their own bridge, cleanup moved into a `try/finally` so no
  throw can skip it, and the deferred Enter/Escape writes target the session that asked for them
  instead of whatever session happens to be current.
- `SessionBridge.kill()` was fire-and-forget: it spawned `taskkill`, read neither exit code nor
  stderr, and set `this.proc = null` regardless — so a kill that failed was both silent and
  unrecoverable, because the pid was forgotten in the same breath. Kills are now verified
  (`kill-tree.ts`): the exit code is read, `128`/"not found" counts as confirmed, a failure is
  retried once and then reported through `onKillFailure`, and **the pid is kept until the death is
  confirmed**. Unconfirmed pids are remembered for a later sweep. That is not what caused this
  leak, but it is why nobody saw it for 31 refreshes.
- Strays are reaped at startup (`stray-reaper.ts`). A probe session left by a previous run holds
  ~250 MB and nothing in the new process knows its pid, so it survives until the machine reboots.
  Only the probe's own dedicated directory is ever swept: a sidecar in a real worktree may belong
  to a second running instance (dev and installed builds share one profile) and is left alone.
  Running the reaper against the machine freed 6.1 GB across 29 processes, with none refused.
- The 5-minute cadence and what the bar scrapes are unchanged. The cadence was never the problem.

**A notification never types into a line you are still writing**
- A watch firing while you were mid-sentence in Kane's console did not overwrite your draft — it
  MERGED with it and pressed Enter, submitting the mixture as if you had written it. `notify()`
  wrote the notice into the PTY as keystrokes and pressed Enter 250ms later, without ever looking
  at what was already in the input box. `TerminalTile.sendLine` (chat broadcasts, relays, an
  overseer-spawned terminal's initial task) had the identical shape and the identical bug.
- Both now go through one shared gate (`notice-gate.ts`), which tracks the input box from the
  keystrokes the app already sees on their way to the PTY — no screen scraping of the TUI's prompt
  line, which changes too often to depend on. An empty box behaves exactly as before, including
  the 250/900ms Enter pair, which is unchanged and still load-bearing. A non-empty box queues, and
  the queue is released on the transition back to empty: your Enter, Ctrl+U, Esc, or backspacing
  the line away.
- Nothing is ever dropped. Exact duplicates coalesce and the entry count is capped, but overflow
  merges rather than discarding, and a release delivers everything pending as one message — a
  watch notice is the only thing that tells the overseer a worker finished.
- While anything is held, the session's header says `⏳ N waiting`, with the way out in its
  tooltip; clicking it delivers immediately, draft and all, for when you want it anyway. A queued
  notice that said nothing would read exactly like no notice at all.
- The tracker is a heuristic, so a session's `.cos-ready` marker resyncs it (Kane's console now
  gets a `Stop` hook to produce one). There is deliberately no timer that delivers anyway after N
  seconds — that is the original bug with a delay. The resync also waits for a moment's quiet at
  the keyboard first: a turn ending does not prove the box is empty, because you can type while
  Claude works.
- `cos-coord tell` doesn't queue — delivery there is verified, and a queued message hasn't been
  delivered. It now refuses while someone is typing in the target and retries on its existing 5s
  cadence. This also stops a retry's `Ctrl+U` (meant for a stale unsubmitted retry) from wiping a
  real draft, and an exhausted retry window now says so specifically instead of blaming a compact.

**Fixed a regression in the delivery check above: every `tell` was reporting failure while actually delivering**
- Shipped in 0.6.0 (2026-09-08) and caught the next day against real running terminals — five
  sends in a row all reported `NOT delivered` / `timed out waiting for the app to confirm delivery`
  while every single one had actually arrived. Worse than the bug it replaced in one way: silent
  success cost nothing, this cost a duplicated task after the overseer believed the false failure
  and retried into the same terminal.
- Root cause: `looksDelivered` collapsed the on-screen output's whitespace to a single space before
  comparing. Claude Code's real TUI hard-wraps a long submitted line **mid-word**, with no space or
  hyphen at the break — just a two-space-indented continuation row (confirmed against live floor
  snapshots: `...worktree-command-center\.coordi` / `  nation\brain-2-0\briefs\...`). Collapsing
  that wrap to a single space turns "coordi" + "nation" into "coordi nation" — a space that was
  never in the sent text — so the substring match failed for any message long enough to wrap
  mid-word, which is most real task instructions. The "timed out waiting for the app" variant was
  the same bug compounding: a retried tell queues behind the first one's full 40s of futile
  retrying, pushing its own receipt past the CLI's 45s wait.
- Fixed by stripping whitespace entirely instead of collapsing it (`prompt-detect.ts`), so the wrap
  point is invisible on both sides of the comparison rather than guessed at. Not a timeout change —
  the diagnosis ruled that out first (a longer wait on the same wrong check gives the same wrong
  answer, slower).

**The connector channel's `tell` had the same swallowing bug as `cos-coord tell` — closed the same way**
- `handleConnectorRequest` typed the message in and wrote an `accepted` receipt immediately,
  unconditionally — the same fire-and-hope `sendLine` call the CLI `tell` fix above replaced, just
  behind a second door. This one is the door Brain 2.0's butler actually uses, and its documented
  contract ("accepted" = "typed and submitted, not acted on") was false until now: four messages
  were lost to `/compact` in one session through paths shaped exactly like this one, each reported
  as delivered.
- A connector `tell` now routes through the same seam Kane's own `tell` uses
  (`deliverTellQueued`/`TerminalTile.deliverLine`) rather than a second mechanism — the two even
  queue against the same terminal in arrival order. The receipt is written only once delivery is
  confirmed or the ~40s retry window gives up: `accepted` only when the text actually landed,
  `rejected` with the real reason otherwise (an unresolved target, the retry window running out, the
  terminal closing mid-delivery).
- No wire-shape change: Brain 2.0's `parseReceipt` already reads an absent receipt file as
  "unanswered", so the window before delivery resolves (now up to ~40s instead of instant) needs no
  new status value — it's just what "unanswered" already meant.
- `spawn`'s `accepted` receipt is unaffected by this pass — it fires once the terminal itself is
  created, which is true the moment it's written. Its *initial task* is a separate, later delivery
  (queued, sent on first ready) with the same unverified `sendLine` shape, but spawning a terminal
  first gates on an explicit ready signal rather than typing into a session of unknown state — a
  narrower window than `tell`'s, and not the one this pass targeted.

**`cos-coord tell` no longer reports success for a message that was never delivered**
- `sendLine` typed the text into the target's PTY, fired two timed Enters, and returned — it never
  checked anything actually landed. Observed losing three messages in one session: each target had
  just hit `/compact`, and the message vanished into the compacting TUI while `tell` still reported
  success and the file drop still exited 0. The fix so far (an extra timed Enter, twice before this)
  was fire-and-hope for a different class of the same bug; this one gets a real feedback path
  instead of a third guess.
- Delivery is now VERIFIED: after sending, the tile checks its own recent output for the sent text
  before believing it landed (`TerminalTile.deliverLine`, `looksDelivered` in `prompt-detect.ts`).
  A message that doesn't land is held and retried (clearing any stray unsubmitted text first) every
  5s for up to 40s — long enough for a typical compact to clear — rather than typed once into a
  session that can't hear it. Two tells queued for the same terminal are delivered in order.
- `cos-coord tell` now blocks on the app's delivery receipt (new — no receipt existed for any
  command before this; the outbox request format Brain 2.0 depends on is unchanged) and exits non-
  zero with the real reason whenever delivery didn't happen: an unresolved target, the retry window
  running out, or the terminal closing while the message was still queued. Exit 0 now means the
  message was actually seen on screen, not just that a file was written. See README "External
  dispatch" and `COS_COORD_TELL_WAIT_MS`.

**Closing a workspace tab asks first, and can be taken back**
- Closing a tab could destroy every terminal it had saved without asking. The confirm counted
  LIVE MOUNTED tiles, and every workspace's grid is constructed at startup but only mounted when
  you switch to it — so a tab you had not opened this launch reported zero terminals however many
  it held on disk, and closed on a single click. The QMK-Flasher tab went that way.
- The confirm now counts from the saved sessions file, falls back to the live grid only when that
  grid has actually restored its sessions, and **always** opens. An empty tab gets one line; a tab
  with saved work gets its terminals listed by repo and branch, plus a warning naming exactly which
  worktrees have uncommitted files or unmerged commits — the only work git could not hand back.
  It is the app's own dialog now, not the native `window.confirm` that froze the renderer.
- Closing **archives** instead of deleting. The workspace entry and its repo/branch/model/effort
  selection go to a `closedWorkspaces` list in `config.json`; the tiles stay in
  `.terminal-sessions.json` under a `closed:<id>:<timestamp>` key. The last 10 closes are kept,
  and evicting an old one still deletes its tiles, so this does not bring back the leak the
  original deletes were added to fix.
- Two ways back: an **Undo** button on the toast right after the close, and **↩ Recently closed**
  in the tab bar for anything still archived. A restored tab comes back exactly as it would after
  an app restart — tiles present, sessions **not started** until you switch to it.

**A handoff to a worker terminal fails loud now, at every step, instead of quietly going nowhere**
- `cos-coord tell/watch/spawn/rename`, called as GOD but missing a required argument (an empty
  target, message, task, or `--to`), used to do nothing and exit 0 — the same silent-success shape
  as the missing-role case above, just one level down. They now exit 2 with a line on stderr
  naming what's missing, same as a role refusal.
- A tell/watch/rename whose *target name* doesn't match a live terminal (or a spawn naming an
  unknown repo) already wrote an error to `god-inbox/` — but nothing told the overseer to look
  there, and it wasn't in his own list of what he can see. He's now pinged directly, the same way
  a fired `watch` pings him, and `god-inbox/` is named in his system prompt.
- A dropped `god-outbox/` file that fails to parse (bad JSON, or missing a required field for its
  kind) used to be archived silently, indistinguishable from one that dispatched fine. It now
  leaves the same kind of note.

**📖 Roles — a browsable, read-only wiki of every agent role**
- The role library the sessions read at start had no view. `Index.md` is a wall of table and the
  role files are 3–12KB each, so "what does the Sorter actually do, and what may it write?" meant
  opening a file and reading a page.
- A **full-window view** — not a modal, not a panel beside the terminals, not a workspace tab.
  Opened from the top bar, it takes the whole window and hides the terminal surface the same way
  an overlay does, so leaving it puts every workspace back exactly as it was. Escape closes it.
- One tile per role, grouped by surface: name, the **authority rung** (coloured, because it is the
  one word that says blast radius and it is what you scan a wall of tiles for), status, the first
  paragraph of `## Mission`, and the Custodian-review state — including the Charter's own staleness
  rule, so a review older than the last edit says so. An optional `summary:` frontmatter field
  overrides the Mission paragraph for the ones that crop badly; it is deliberately not required.
- Filters compose and are pure view state, nothing persisted: surface, rung, status, a search over
  name/mission/scope text, and **un-migrated**, which is off by default. An un-migrated role — one
  that lives only as a string literal in some app's source, or in a scheduled-task config — renders
  from its registry row plus the steps to migrate it, derived from what the registry says about
  where it lives. The gap should be actionable where it is visible.
- A coverage count ("8 of 14 roles have a role file") sits in the chrome. It says more about the
  health of the library than any individual tile.
- Clicking a tile opens the `.md`: `obsidian://` when a `.obsidian/` folder is found by walking up
  from the file, the OS default app otherwise or when nothing answers the URI, plus a 📁 reveal.
- **Nothing in the view changes the state of an agent.** The vault is the one writer over these
  files; the first editable field here is where a second source of truth begins. The single
  exception is library-level, not per-tile: *Review with Custodian* spawns a terminal on the
  `agent-custodian` role against the library folder, and only when that role file exists and is
  `status: active` — otherwise it says why, rather than starting a session that runs the generic
  folder-terminal prompt while calling itself the Custodian.
- With no `roleLibrary` configured the view opens and explains that; an unreadable folder (a
  stalled OneDrive placeholder) reports and offers a retry. Neither can break the app.
- Reads through the existing `role-library.ts` — one parse, so the view and the running sessions
  cannot disagree about what a role says. `Index.md`, `Charter.md`, `Summary.md` and
  `Custodian Reports/` are excluded from the role inventory using the Custodian's own Procedure
  step 2, so the app and the Custodian agree on what counts as a role.

**Connectors can now `tell` an existing terminal, not only `spawn` a new one**
- The connector channel below shipped `spawn`-only. The user's butler ("Brain 2.0") needed to
  hand work to a terminal that's already open, not just open new ones — the thing `cos-coord tell`
  already does for the overseer, with no external equivalent.
- Added a `tell` request kind: `{ kind: "tell", terminal, message }`, alongside `spawn`, both still
  the only permitted kinds — `watch`/`rename`/`personality` remain overseer-only. Receipt semantics
  match `spawn` exactly: `accepted` (with `terminalName`) only once the message is actually
  delivered, `rejected` with a reason otherwise (no such terminal, the name is ambiguous, the
  target is a journal tile, the message is over a 4000-character cap) — never silence, and never
  "accepted" without delivery.
- A connector may address any live terminal (matching the user's ask), but only one that already
  exists and by exact/unambiguous-case-insensitive name; unlike Kane's own `resolveTellTarget`, an
  ambiguous case-insensitive match is rejected rather than guessed at. No new rate limit beyond the
  size cap and the receipt-per-attempt trail — consistent with `spawn` never having had one either.
- No new roster mechanism: `floor/INDEX.md` already lists every live terminal's exact name and
  Brain 2.0 already reads it, so that's what a connector reads to pick a `terminal` value.
- `god-outbox/` and Kane's own `tell` are unchanged; connector `tell` goes through the same
  request/receipt path as connector `spawn`, not a second door into the outbox.

**Agent instructions read from role files instead of compiled-in strings**
- The worker terminal, folder terminal and overseer prompts existed only as TypeScript string
  builders, so changing how an agent behaves meant an edit, a build and a reinstall — which kills
  every session on the floor. New optional `roleLibrary: { path }` key in `config.json` points at a
  folder of markdown role files; each session's appended system prompt is then that role's prose
  plus a `## Session facts` block carrying the runtime values the builders used to interpolate.
- Roles are looked up by their `role:` frontmatter slug, never by filename, and only load at
  `status: active` — a renamed file keeps working, and a draft or retired directive cannot
  silently start governing a live session.
- Every failure falls back to the existing builder, which is unchanged and staying: no key, a
  missing folder, an unreadable file (these live in cloud-synced folders, where a placeholder can
  fail outright on read), no file with that slug, a non-active status. A session starting with *no*
  instructions is far worse than one running a slightly stale compiled default.
- Each session start logs `[roles] <slug> — vault (<file>)` or `— built-in (<reason>)`. Without it a
  loader that silently read nothing would be indistinguishable from a working one, and the feature
  would appear to work while doing nothing.
- Note this is a behaviour change, not a refactor: with a library configured, the agents start
  following the role files' text, which is not identical to the compiled strings.

**A real connector channel, separate from Kane's own outbox**
- The previous entry below documented `god-outbox/` as a supported integration point for any
  local process — that was wrong. It conflated two different actors: Kane's outbox carries the
  overseer's own privileged intent (`tell` into any terminal, `rename` anything, toggle
  `personality`), trusted because the overseer console *is* the app's own UI; an external app is a
  different actor that should be able to request work, not inherit that authority over every
  terminal on the floor. Writing both through one directory meant an external app silently gained
  the overseer's full command set, with no way to tell the two apart.
- New channel: `<coordDir>/connectors/<connectorId>/requests/` (in) and `.../receipts/` (out), one
  directory pair per connector. Connectors get **`spawn` only** — deliberately not `tell`/`rename`/
  `personality`. A connector must be registered in `config.json`'s new `connectors` list before its
  requests are honoured; an unregistered id gets a rejected receipt rather than being ignored.
- Every request drained now gets a receipt — `{ status: "accepted", terminalName }` or
  `{ status: "rejected", reason }` — instead of the old outbox's only signal being the file
  disappearing, which couldn't distinguish "accepted" from "rejected as malformed" from "unknown
  repo". Rejection reasons: connector not registered, envelope malformed, `kind` not permitted, or
  the repo is unknown. Receipts are the connector's to clean up; anything older than ~7 days is
  pruned on drain.
- Armed the same way the outbox already is — from grid construction, for every workspace,
  independent of the overseer console ever being opened. `god-outbox/` itself is unchanged; the
  README's "External dispatch" section now describes it as Kane's internal channel and points
  external integrations at connectors instead.

**A refused `cos-coord` command no longer reports success**
- `tell`, `watch`, `spawn`, `rename` and `personality` are GOD-only — called without
  `COS_ROLE=god`, they did nothing and exited 0, indistinguishable from having actually run. A
  caller checking the exit code (a shell `&&` chain, or an external process driving the CLI) had
  no way to tell a refusal from a success; found while a standalone dispatcher opened runs for
  terminals that were never actually spawned, and only discovered it much later when reconcile
  wrote them off as `unknown`. Refusal is now a failure: exit 2, with one line on stderr naming
  the missing role. The commands still do nothing else — only how the refusal is reported changed.

**External dispatch is now a documented, supported path**
- The `god-outbox/` file format Kane's `cos-coord tell/watch/spawn/rename/personality` writes to
  was an internal implementation detail with no stability promise, even though it already worked
  end-to-end for a local process writing to it directly. It's now documented in the README
  ("External dispatch") as a supported integration point, with the record shape for each `kind`
  — a shape change there is a breaking change going forward, not just a refactor.
- Its watcher also only armed once an overseer console had been opened in that workspace, so a
  command dropped before then just sat there unread — the workspace's grid didn't even exist yet
  if nobody had switched to that tab this launch. Every configured workspace's grid is now
  constructed (not mounted — its terminals stay unrestored until you actually switch to it) at
  app launch, and each one arms its outbox watcher from construction, independent of Kane. A
  `spawn` into an unvisited workspace now works immediately; `tell`/`watch`/`rename` still need a
  live terminal to target, so they resolve once that workspace has actually been switched to.

**A restored terminal that lost its conversation now actually tells you**
- 0.5.0 made the tile print a line when `--continue` found nothing to resume and it fell back to
  a fresh session. That line never survived: the replacement `claude` starts immediately after
  and repaints the whole screen over it, so the notice was gone before it could be read — the
  floor snapshot caught it mid-collision with the new banner. The symptom it was meant to
  explain (a blank welcome screen that looks exactly like a broken start) was unchanged.
- The notice now goes to a toast instead, which nothing in the session can repaint. Anything
  written into a tile belongs to the TUI running in it; this belongs outside.

**A duplicate overseer console comes back after a restart**
- A second 🜲 console — the `Kane 2` panel the toolbar’s 🜲+ button docks — was never written to
  the sessions file. `persist()` wrote exactly one `god` record and gated it on the primary, so
  the duplicate simply vanished on the next launch. Its conversation was still there:
  `.coordination/.god/<workspace>-2` held a real, multi-megabyte transcript that nothing in the
  UI could reach any more. Every duplicate now persists with its instance number, and each one
  reopens on the next launch with `--continue` against its own home directory.
- 🜲+ also started a duplicate fresh instead of resuming, and the instance counter lived only in
  memory — it reset to 1 every launch, so the next duplicate re-claimed `.god/<workspace>-2`, a
  directory already holding an unrelated conversation. The counter is now derived from the
  persisted records and the `.god` homes that actually exist on disk, so a new console can never
  land on a conversation that already belongs to another console.
- A record written before this change carries no instance number; that is the primary, and it
  still restores as the primary, so nothing currently open is disturbed. Closing a duplicate with
  its × drops its record and it stays closed; closing the workspace drops all of them. Nothing
  under `.god/` is ever deleted — the transcripts outlive the panels.

## 0.6.0 — 2026-09-02

**The model picker is current, and stays current**
- The list had gone stale: it named **Opus 4.8** as the top Opus long after Opus 5 shipped, and
  pinned `claude-haiku-4-5-20251001` — a dated snapshot rather than the canonical
  `claude-haiku-4-5`. Both are fixed, and Opus 5 is now offered.
- It no longer rots by construction. The everyday entries are now the CLI's **aliases** —
  `opus`, `sonnet`, `haiku`, `fable` — which the CLI resolves to the newest release in each
  family at spawn time, so they cannot fall behind a release. Exact versions are still offered
  below them for pinning a run to a known model, and those are the only rows that need touching
  when a new model ships.
- The list moved to its own module with a validator behind it, so the shapes that caused this —
  a dated snapshot id, a list with no aliases, a missing default row, duplicates — now fail the
  unit tests instead of going unnoticed.

**The release pipeline actually releases**
- Every tagged release since v0.2.0 failed at the same step, and no GitHub Release was ever
  produced. `npm run dist` ran `electron-builder --win` with no publish flag, and
  electron-builder's default policy (`onTagOrDraft`) meant a tag build tried to create the
  GitHub Release itself, then died with "GitHub Personal Access Token is not set". The installer
  had already built fine — only the publish step failed. `dist` now passes `--publish never`,
  leaving publishing to the workflow step that was always meant to do it.

## 0.5.0 — 2026-09-02

**Your tab settings stay put**
- The repo/branch/model/effort dropdowns were rebuilt from scratch every time a workspace
  mounted, so leaving a tab and coming back silently re-pointed ▶ Play at the first repo in the
  list and main/master — and an app restart did the same. Each tab now remembers its own
  selection in `config.json` and restores it on mount. A remembered branch that has since been
  deleted falls back to main/master rather than sticking.
- A repo can now belong to one workspace. `RepoConfig.group` had been in the type since the
  beginning with nothing reading it, so every tab offered every target; it is honoured now. A
  repo with no `group` still appears in every tab — which is every existing config — so nothing
  changes until you deliberately assign one (by hand in `config.json`; there is no UI yet).
- Closing a workspace now forgets its sessions bucket and its toolbar state instead of leaving
  them in the files forever.

**Settings stop losing each other**
- Config writes were fire-and-forget read-then-write pairs, so two overlapping saves — a theme
  change and a tab add, say — both read the old config and the slower one wrote its stale copy
  last, silently reverting the other. Writes are serialized now. This is the same race that had
  already been fixed for the sessions file after it cost a workspace every terminal record; the
  config file never got the same treatment.

**A blank restored terminal now tells you why**
- When a restored tile's `claude --continue` finds no conversation, it clears itself and starts
  a fresh session in place. It did that silently, so a terminal whose transcript was gone looked
  exactly like one that had started broken — right name, right branch, empty prompt, no
  explanation. It now says so on the first line. The behaviour is unchanged; it just stopped
  being invisible.

**The overseer sees the right repo**
- Terminals newer than the last worktree sweep (it runs every 30s) were reported to the overseer
  as repo `?`. Folder targets would have been `?` permanently, since the sweep skips them
  entirely. The floor roster now uses the target the tile actually carries.

## 0.4.0 — 2026-08-19

**Folders that aren't git repos can now be floor targets**
- "Add folder" on a directory with no `.git` (and no git subdirectories) used to add nothing at
  all and report it as a success — the picker closed, the count didn't move, and there was no
  hint why. Such a folder is now added as a **folder target** in its own right, so a notes vault
  or an asset directory can sit on the floor beside the git repos and get work done in it.
- Discovery order is unchanged: a folder that IS a repo still wins, and pointing the picker at a
  dev root still yields the git repos inside it rather than the parent.
- A folder target's terminal runs directly in the folder — no worktree, no branch. The branch
  picker shows an inert `(no branch — folder)`, `--base` is ignored, and the session's system
  prompt tells it the truth: no isolation, other terminals may be editing the same files, so take
  a `cos-coord` lock for batch edits.
- Closing a folder terminal leaves the folder alone. The `×` button deletes a worktree and its
  branch, and teardown auto-commits dirty worktrees — both would have targeted whatever repo
  happened to contain the folder, so both now skip folder targets.

**Toasts tell you what actually happened**
- Only 1 of 36 toast call sites passed a variant, so "Couldn't create repo" and "Saved" rendered
  as the same grey box. Every call site now carries a severity — success, error, warn or info —
  with a coloured rail, and errors additionally get a faint red wash so a failure reads as one at
  a glance.
- Toasts were all positioned at the same fixed corner, so two fired close together rendered
  exactly on top of each other and only the last was readable. They now stack: at most three are
  shown, the rest wait behind a "+N more" pill, and a queued error is promoted ahead of queued
  chatter rather than waiting its turn.
- Repeated identical messages collapse into one toast with a ×N counter instead of filling all
  three slots.
- Lifetime scales with severity (info 3s → error 8s). Toasts are semi-transparent over a backdrop
  blur so they never fully hide the terminal beneath; hovering makes one opaque and holds its
  countdown, and clicking dismisses it.
- Vague messages were reworded, not just recoloured: `Worktree failed: <msg>` now names the repo,
  `Folder unreachable` says what to check, and `Format failed` says the journal is unchanged.

## 0.3.0 — 2026-08-06

**Synced with the upstream project** — merged 11 commits from the original repo
(RonaldF444/worktree-command-center), covering its 2026-07-08..07-30 development window. Both
forks had moved on independently since the 0.1.0 sync; everything below is upstream work now
available here, reconciled with ours.

**The floor got substantially faster under load**
- Hidden and workspace-detached tiles stop parsing PTY output in real time. Only the CENTERED
  tile is live; visible satellites batch on a 300ms cadence and hidden ones on 2s, with a flood
  drop + resize-nudge re-emit so a suspended tile still shows the truth when you come back to
  it. Several sessions streaming at once used to starve the renderer's event loop in sub-250ms
  increments — measured as continuous heartbeat stalls.
- Terminals now render through WebGL, cursor blink is off, and short deterministic commands
  (git and friends) run on a dedicated worker thread. `spawn()`'s CreateProcess call blocks
  whichever thread issues it (~50–100ms each with antivirus in the way): on the renderer that
  stuttered painting, on main it delayed every input event. The worker absorbs it.
- Chromium's native window-occlusion detection is disabled — it misfires on virtual display
  adapters and throttled the renderer to ~1Hz while it thought the window was hidden.
- The coordination-dir scan is rate-limited, and the renderer samples its own heap/DOM plus a
  longtask/gap stall detector into `perf-log.jsonl`.

**Ready queue is now first-finished-first-served**
- Terminals that finish take the center in FIFO order and HOLD it, instead of the newest
  finisher barging in. A 4s hands-off grace stops a steal while you're still reading; clicking
  away demotes the held tile; cycling to the overview clears the queue and holds it there. Idle
  re-fires can no longer resurrect the queue or steal the center.

**Shell themes: Olympus, Hades, Iris**
- A theme picker in the top bar, applied instantly and persisted. Each theme carries its own
  terminal palette — light wells get heavier faces and a 3:1 contrast floor — and every live
  terminal in every workspace re-tints on the spot. Tile and panel surfaces match their wells.

**Alt+J opens a journal entry, F11 goes fullscreen**
- Alt+J spawns a new journal tile from anywhere (auto-repeat ignored, so holding the keys can't
  mass-create tiles). F11 toggles native fullscreen no matter which tile has focus, and ignores
  modifier combos so Alt+F11 still jumps to the 11th tile's badge. Ctrl+1..9 are forwarded to
  the renderer as shell shortcuts. All three are intercepted in the main process, so a focused
  terminal (or an embedded webview) can't swallow them.

**Kane survives restarts, and can build what the floor proves it needs**
- The overseer console now resumes its conversation across app restarts (`--continue`; `/clear`
  starts fresh) instead of coming back blank.
- New opt-in charter: when `config.json` names the app's own source repo under `god.sourceRepo`,
  Kane's prompt gains one scoped exception to acting-only-on-request — he may build concrete,
  recurring-need integrations in a worktree of that source (tests green, merged locally, never
  pushed, never reinstalled) or standalone tools in `god.toolsDir`, announcing each via
  `cos-coord note`. His scoped settings pre-allow Edit/Write/git/npm/node so the loop doesn't
  stall on a permission prompt per edit. Unconfigured, nothing changes.

**Copy/paste fixed in the packaged app**
- Clipboard now goes through the main process over IPC. Renderer-side `electron.clipboard` is
  deprecated (removal planned for Electron 40) and `navigator.clipboard` fails silently without
  focus/permission — which is exactly what happened in the installed build. One shared utility
  replaces the duplicated helpers in the terminal tile and the overseer console.

**The spotlight no longer bounces around on its own**
- Claude Code turns on focus reporting (DECSET 1004), so xterm answered every focus and blur —
  including the ones the grid itself caused by centering a tile — on the same channel as typing.
  That read as "someone is working here", dropped the tile from the idle set, and the 1Hz
  auto-center walked the spotlight from tile to tile with nobody at the keyboard. Focus reports,
  mouse reports and DSR/DA/OSC/DCS replies are now separated from real keystrokes. Arrows,
  F-keys, a bare Escape, backspace and bracketed paste still count as input, and every byte is
  still forwarded to the PTY — Claude keeps receiving the reports it asked for.

**Session records are no longer silently wiped**
- Two stacked bugs could erase a whole workspace's session history. Persists now flow through a
  single serialized chain with the state snapshot taken at write time, so a fire-and-forget
  write mid-restore can't rewrite the group from a stale empty snapshot. And a record whose
  worktree path fails `fs.access` is RETAINED and retried next launch instead of being pruned —
  one launch with a moved repo or an unmounted drive used to delete it permanently. Each record
  also restores inside its own try/catch, so one bad record can't abort the loop.

**Our session settings no longer live inside your worktrees**
- The hooks/permissions file we generate for each terminal is now written once beside the
  sidecar and passed to each session with `claude --settings`, instead of being written into
  every worktree as `.claude/settings.local.json`. A repo may legitimately track its own copy of
  that file; writing ours on top clobbered the repo's config, left every worktree permanently
  dirty with that one file, and let auto-parking commit its deletion onto the branch. Worktrees
  created by earlier builds still get their leftover copy hidden via `.git/info/exclude`.

**Fork reconciliation notes** (where the two forks disagreed)
- Our generalized journal "Convert to…" destination picker is kept; upstream's hardcoded
  Linear-only converter is not reinstated.
- Our narrower node-pty packaging filter is kept — it's what fixed the macOS codesign failure,
  and it produces a working Windows payload.
- Alt+K, Alt+L and the new Alt+J all match on the physical key (`e.code`) rather than `e.key`,
  because Option composes accented characters on macOS.
- The overseer prompt now takes both our configurable overseer name and upstream's
  self-improvement block, and the name is used inside that block too.
- Our Cmd/Ctrl+R reload block, `claude`-not-on-PATH banner, DEV badge, per-tab attention markers
  and revive-a-dead-session-on-keypress all survive the merge; the keypress revival is now gated
  on real user input so a focus report can't revive a session by itself.
- Upstream's temporary loopback `remote-debugging-port` (opened for its 2026-07-22 lag hunt) is
  deliberately NOT carried over — a packaged build shouldn't ship a live DevTools listener.

## 0.2.0 — 2026-08-05

**The dev build is now labelled, so you can tell it apart from the installed app**
- Running from source (`npm start`) now shows a loud orange **DEV** badge beside the brand, and
  the window/taskbar title reads "Worktree Command Center — DEV". On Windows the dev build also
  gets its own AppUserModelID, so it's a separate taskbar entry instead of stacking with the
  installed app. The app *name* is deliberately unchanged — that's what picks the userData
  directory, so both builds keep sharing one profile (same repos, workspaces and sessions);
  they're just distinguishable now. A `run-dev.bat` launcher sits in the repo root for
  double-click starting.
- Caveat worth knowing: the two builds share that one profile, so running them **at the same
  time** makes them fight over the config file and port 7420. Run one at a time.

**CI/CD pipeline (GitHub Actions)**
- Dev/release tooling (not app behavior). `ci.yml` runs on every PR and push to `main`:
  typecheck, the full test suite, an esbuild bundle, a lockfile-drift check (via `npm ci`), a
  guard against committed build artifacts, and — on PRs — a check that `CHANGELOG.md` was
  updated (opt out with a `skip-changelog` label). `release.yml` fires on `v*` tags: it
  re-runs the checks, asserts the tag matches `package.json` and has a matching CHANGELOG
  section, then builds the Windows installer and publishes a GitHub Release. A PR template and
  `docs/ci-cd.md` document the flow. macOS packaging in CI is left as a follow-up (needs the
  signing cert as a secret).

**Per-tab attention markers + pop-up notifications**
- Every terminal tab now shows a distinct marker in its header the moment it needs you, so you
  can see the state of the whole floor at a glance without opening the topbar queue: ⏳ (amber)
  when a prompt or menu is waiting on input, 🆘 (red) when a session looks stuck or errored and
  wants help, and ✓ (green) when it has finished its turn and gone idle. The overseer button
  (Alpha/Kane) glows amber or red the same way when the overseer console itself is waiting on
  you or stuck.
- A colour-coded toast fires once whenever a tab (or the overseer) *transitions* into needing
  you — deduped so a state that persists is announced a single time, and seeded silently on
  restore so reopening a workspace never bursts a stack of notifications.

**Warns when the `claude` CLI isn't on PATH**
- Every terminal and the usage battery launch `claude` through the sidecar, so if it isn't
  installed or on PATH the app silently does nothing useful — blank terminals and a usage
  battery stuck on "unavailable". A red banner now appears under the top bar in that case,
  explaining the cause with the install command and a Recheck button, so you can fix PATH and
  confirm without relaunching. Detection mirrors how the sidecar actually resolves the command
  (via `cmd /c` + PATHEXT on Windows), so "not found" means a real spawn would fail.

**Chat tile: Up/Down recalls the messages you've sent**
- The "message the room…" box now behaves like a shell prompt — Arrow Up walks back through
  messages you've sent (Arrow Down walks forward, then restores whatever you were typing), so
  you can edit and resend without retyping. Only the room broadcast box has history; the
  per-agent reply cards are unchanged.

**Usage battery fixed for Claude Code 2.1.211's new /usage screen**
- The CLI now renders /usage inside a tabbed Settings view that is taller than the probe's
  24-row PTY, so the Fable and credits sections were clipped below the fold and never read.
  The probe now runs a 50-row PTY.
- The "Current week (Fable)" label paints in split cell runs (only "Fable)" lands next to its
  number in the stream), so the parser's full-label anchor never matched; it now anchors on
  the "Fable)" tail. The probe also waits for two identical consecutive reads before
  scraping, so a mid-paint screen can't be captured half-rendered.

**Create a new git repo without leaving the app**
- A 🆕 New repo button on the toolbar: choose (or create, via the picker's New Folder button) a
  location, name it, and the app `git init`s a fresh repo with a README + initial commit — so
  its worktrees have a base branch — then adds it to the workspace like any other repo.

**Repo self-optimization skills (`/self-review`, `/self-review-merge`)**
- Dev tooling under `.claude/skills` (not app behavior): `/self-review` runs bounded,
  test-gated optimization passes on a dedicated branch to spend spare end-of-period token
  budget tidying the code; `/self-review-merge` verifies that branch builds green against
  `main` and lands it.

## 0.1.0 — 2026-07-14

**Synced with the upstream project** — merged ~36 commits from the original repo, reconciling both
forks' overlapping work. Notable additions now available:
- **Model & effort per terminal** — pick the model and reasoning effort for new terminals from the
  toolbar; the overseer can spawn terminals with `--model`/`--effort`/`--name`.
- **Overseer upgrades** — duplicate overseer consoles (each its own session), drag-to-resize the
  panel, `Alt+K` to open it, a rename verb, and focus-hold discipline while you type.
- **Fable weekly** readout on the usage battery; a fresh probe session per refresh so the numbers
  actually update.
- **Session-env provider** threaded into every spawn (the groundwork for upcoming per-workspace
  SSH and role features), plus `npm run install-local` and a private-overlay hook.

**Overseer name is configurable**
- Set the overseer console's name in ⚙ Settings (default "Kane"). Applies immediately — the 🜲
  button and console header update on Save, no restart needed. (This replaced an earlier
  fork-only rename of the persona to "Able.")

**Packaging**
- The macOS codesign failure ("internal error in Code Signing subsystem" on `node-pty`'s dev
  build artifacts) is now root-fixed by skipping the native-module rebuild during packaging
  (`npmRebuild: false`), so the offending `node-gyp` output — including a symlink pointing outside
  the app bundle — is never created; a defensive bundle filter is kept as a backstop.
- Fixed the in-app 📋 Changelog showing empty in the packaged app: `CHANGELOG.md` wasn't in the
  build's file allowlist, so it never shipped. Now bundled.

## 0.0.0 — 2026-07-09 (pre-versioning)

_(The in-app 📋 Changelog button was added here; the persona rename to "Able" noted below was
later reverted to the now-configurable "Kane" — see 0.1.0.)_

**macOS support** (this was originally a Windows-only app)
- Packaging: mac `electron-builder` target (dmg + zip, x64 + arm64), fixed a build-output
  directory collision with esbuild, fixed a gap where the packaged app never actually included
  `node-pty` (terminals couldn't open at all) or its `spawn-helper` binary's executable bit.
- Process handling: POSIX process-group kill now actually works (was Windows-only before).
- New app icon, replacing an unrelated placeholder.
- Local self-signed code signing (no paid Apple Developer ID needed for personal use).
- Fixed Alt/Option+letter keyboard shortcuts, which macOS silently broke by composing most
  letters into accented characters when Option is held.

**Reliability**
- A terminal whose `claude` session exited used to go permanently dead — any key now revives it.
- Fixed the "no conversation found" `--continue` fallback never triggering (an ANSI-rendering
  bug), including on the very first resume attempt, not just on refresh.
- `Cmd/Ctrl+Shift+R` no longer force-reloads the whole app and orphans every live session — it
  wasn't a shortcut this app ever defined, just Electron's unblocked default.
- The usage battery now starts polling automatically and correctly dismisses first-run prompts
  (like Claude's Chrome-extension prompt) instead of getting permanently stuck.
- Worktrees no longer read as "dirty" from the app's own bookkeeping file
  (`.claude/settings.local.json`) — that's now excluded from `git status` via
  `.git/info/exclude`, for both new and existing worktrees.

**Features**
- **View Code** now actually detects whether opening your editor worked (it used to lie and
  claim success either way) and offers a picker — VS Code, Cursor, Sublime Text, Zed, Finder, or
  a custom command — with install-assistance if the one you pick isn't installed.
- **Journal → Convert to…** (renamed from "Convert to Linear", which was hardcoded to one
  specific team): now supports any number of configured destinations — task trackers (Linear,
  ClickUp, or any other MCP-based tracker) via the existing propose/review/create flow, and
  notes vaults (Obsidian) via a direct file write, no MCP involved.
- New ⚙ **Settings** panel to configure Convert-to destinations.
- Background-task board: tracks Task/Agent runs across terminals.
- The overseer console persona was renamed from Kane to Able, with a simpler symbol.
