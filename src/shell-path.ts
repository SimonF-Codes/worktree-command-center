import { execFileSync } from 'child_process';
import * as os from 'os';
import * as path from 'path';

/**
 * macOS gives an app started from Finder, the Dock or Spotlight a bare PATH
 * (`/usr/bin:/bin:/usr/sbin:/sbin`) — launchd's, not the one your shell builds. Everything this
 * app spawns by name (`node` for the pty sidecar, `claude`, `gh`) lives somewhere else on a Mac:
 * Homebrew's /opt/homebrew/bin, nvm's or Volta's folders, ~/.local/bin for Claude's native
 * installer. So a packaged Mac build found none of them: every tile failed to start, and the
 * "claude not found" banner showed with claude installed.
 *
 * The fix is the one terminal-centric Mac apps use: ask the user's login shell for its PATH once
 * at startup and put it first, keeping whatever the process already had after it. A few common
 * install folders are added last, as a floor for a shell that cannot be asked.
 */

const MARK = '__WCC_PATH__';

/** Folders a Mac install of node / claude / gh lands in, checked last. Pure. */
export function fallbackDirs(home: string): string[] {
	return [
		'/opt/homebrew/bin',
		'/opt/homebrew/sbin',
		'/usr/local/bin',
		path.posix.join(home, '.local', 'bin'),
		path.posix.join(home, '.claude', 'local'),
		path.posix.join(home, '.volta', 'bin'),
		path.posix.join(home, '.npm-global', 'bin'),
	];
}

/** Pull the PATH out of the shell's output. Rc files may print banners, so the value is read
 *  between two markers rather than taken as the whole of stdout. Null when it is not there. Pure. */
export function parseShellPath(stdout: string): string | null {
	const start = stdout.indexOf(MARK);
	if (start < 0) return null;
	const end = stdout.indexOf(MARK, start + MARK.length);
	if (end < 0) return null;
	const value = stdout.slice(start + MARK.length, end).trim();
	return value ? value : null;
}

/** Join PATH lists in order of precedence, dropping empties and repeats (first one wins). Pure. */
export function mergePath(...lists: (string | readonly string[] | null | undefined)[]): string {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const list of lists) {
		if (!list) continue;
		const parts = typeof list === 'string' ? list.split(':') : list;
		for (const p of parts) {
			const d = p.trim();
			if (!d || seen.has(d)) continue;
			seen.add(d);
			out.push(d);
		}
	}
	return out.join(':');
}

export type ShellRunner = (shell: string, args: string[]) => string;

const defaultRunner: ShellRunner = (shell, args) => execFileSync(shell, args, {
	encoding: 'utf8',
	timeout: 5000,
	// No terminal: an interactive rc that waits on input must not hang startup.
	stdio: ['ignore', 'pipe', 'ignore'],
	env: { ...process.env, WCC_PATH_PROBE: '1' },
});

/** The login shell's PATH, or null when it cannot be read (no $SHELL, a timeout, a broken rc). */
export function loginShellPath(env: NodeJS.ProcessEnv = process.env, run: ShellRunner = defaultRunner): string | null {
	const shell = env.SHELL || '/bin/zsh';
	try {
		// -i -l: both zsh and bash read the files where people set PATH (.zprofile, .zshrc,
		// .bash_profile). printf, not echo: echo's escapes differ between shells.
		return parseShellPath(run(shell, ['-ilc', `printf '%s%s%s' '${MARK}' "$PATH" '${MARK}'`]));
	} catch {
		return null;
	}
}

/** The PATH this process should run with on `platform`. Off macOS it is returned unchanged:
 *  Windows and Linux desktop launches already carry the user's PATH. */
export function resolveAppPath(
	platform: NodeJS.Platform,
	env: NodeJS.ProcessEnv = process.env,
	home: string = os.homedir(),
	run: ShellRunner = defaultRunner,
): string | undefined {
	if (platform !== 'darwin') return env.PATH;
	return mergePath(loginShellPath(env, run), env.PATH, fallbackDirs(home));
}
