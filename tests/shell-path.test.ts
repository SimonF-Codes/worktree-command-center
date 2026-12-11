import { describe, it, expect } from 'vitest';
import { fallbackDirs, loginShellPath, mergePath, parseShellPath, resolveAppPath, type ShellRunner } from '../src/shell-path';

const MARKED = (p: string) => `Last login: Thu\n__WCC_PATH__${p}__WCC_PATH__`;

describe('parseShellPath', () => {
	it('reads the value between the markers, ignoring rc-file noise around it', () => {
		expect(parseShellPath('welcome!\n' + MARKED('/opt/homebrew/bin:/usr/bin') + '\nbye')).toBe('/opt/homebrew/bin:/usr/bin');
	});
	it('is null with no markers, one marker, or an empty value', () => {
		expect(parseShellPath('/usr/bin')).toBeNull();
		expect(parseShellPath('__WCC_PATH__/usr/bin')).toBeNull();
		expect(parseShellPath('__WCC_PATH____WCC_PATH__')).toBeNull();
	});
});

describe('mergePath', () => {
	it('keeps the first occurrence of each folder, in order, and drops empties', () => {
		expect(mergePath('/a:/b', '/usr/bin:/a:', ['/c', '/b'])).toBe('/a:/b:/usr/bin:/c');
	});
	it('skips null and undefined lists', () => {
		expect(mergePath(null, undefined, '/usr/bin')).toBe('/usr/bin');
	});
});

describe('loginShellPath', () => {
	it('asks $SHELL as a login, interactive shell', () => {
		const calls: [string, string[]][] = [];
		const run: ShellRunner = (sh, args) => { calls.push([sh, args]); return MARKED('/x/bin'); };
		expect(loginShellPath({ SHELL: '/bin/bash' }, run)).toBe('/x/bin');
		expect(calls[0][0]).toBe('/bin/bash');
		expect(calls[0][1][0]).toBe('-ilc');
	});
	it('falls back to zsh when SHELL is unset', () => {
		let used = '';
		loginShellPath({}, (sh) => { used = sh; return ''; });
		expect(used).toBe('/bin/zsh');
	});
	it('is null when the shell throws (timeout, missing shell)', () => {
		expect(loginShellPath({ SHELL: '/nope' }, () => { throw new Error('ENOENT'); })).toBeNull();
	});
});

describe('resolveAppPath', () => {
	const run: ShellRunner = () => MARKED('/Users/s/.nvm/versions/node/v22/bin:/opt/homebrew/bin:/usr/bin');

	it('on macOS puts the shell PATH first, then the launch PATH, then the common install folders', () => {
		const p = resolveAppPath('darwin', { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', SHELL: '/bin/zsh' }, '/Users/s', run)!.split(':');
		expect(p[0]).toBe('/Users/s/.nvm/versions/node/v22/bin');
		expect(p).toContain('/bin');
		expect(p).toContain('/Users/s/.local/bin');
		expect(new Set(p).size).toBe(p.length);
		expect(p.indexOf('/bin')).toBeLessThan(p.indexOf('/Users/s/.local/bin'));
	});
	it('on macOS still finds Homebrew and ~/.local/bin when the shell cannot be asked', () => {
		const p = resolveAppPath('darwin', { PATH: '/usr/bin:/bin' }, '/Users/s', () => { throw new Error('timeout'); })!.split(':');
		expect(p.slice(0, 2)).toEqual(['/usr/bin', '/bin']);
		for (const d of fallbackDirs('/Users/s')) expect(p).toContain(d);
	});
	it('leaves PATH untouched off macOS, without running a shell', () => {
		const boom: ShellRunner = () => { throw new Error('must not run'); };
		expect(resolveAppPath('win32', { PATH: 'C:\\x;C:\\y' }, 'C:\\Users\\s', boom)).toBe('C:\\x;C:\\y');
		expect(resolveAppPath('linux', { PATH: '/usr/bin' }, '/home/s', boom)).toBe('/usr/bin');
	});
});
