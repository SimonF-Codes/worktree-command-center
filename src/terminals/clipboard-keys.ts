/**
 * What a Ctrl/Cmd+C or Ctrl/Cmd+V keydown in a terminal means, per platform.
 *
 * Windows and Linux: Ctrl+C copies when there is a selection (else it is ^C, the interrupt) and
 * Ctrl+V pastes. Cmd (metaKey) is treated the same, as it always has been.
 *
 * macOS: Cmd is the clipboard key and Ctrl belongs to the terminal, as in Terminal.app and
 * iTerm. Cmd+C copies, Cmd+V pastes. Ctrl+C is ALWAYS the interrupt, selection or not (copying
 * instead of interrupting a runaway turn is the wrong surprise), and Ctrl+V goes through to
 * Claude, which reads it as "paste an image from the clipboard" on a Mac.
 *
 * Returns 'copy' / 'paste' for the tile to handle, or 'pass' to let xterm send the key on. Pure.
 */
export type ClipboardIntent = 'copy' | 'paste' | 'pass';

export interface KeyLike { key: string; ctrlKey: boolean; metaKey: boolean; altKey?: boolean }

export function clipboardIntent(e: KeyLike, platform: NodeJS.Platform, hasSelection: boolean): ClipboardIntent {
	const k = e.key.toLowerCase();
	if (k !== 'c' && k !== 'v') return 'pass';
	const mod = platform === 'darwin' ? e.metaKey : (e.ctrlKey || e.metaKey);
	if (!mod) return 'pass';
	if (k === 'v') return 'paste';
	// Off a Mac, Ctrl+C with nothing selected is the interrupt. On a Mac, Cmd+C never is.
	return hasSelection || platform === 'darwin' ? 'copy' : 'pass';
}
