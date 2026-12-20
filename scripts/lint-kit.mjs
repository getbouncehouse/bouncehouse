/**
 * The plumbing the repo's lints share: the repo root, EOL-normalized reads,
 * and the tracked-file list. Rules and patterns stay in each lint.
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The repo root, resolved from this file's location. */
export const repoRoot = fileURLToPath(new URL('..', import.meta.url));

/** Line endings normalized to `\n`, so a `core.autocrlf=true` checkout reads the same. */
export function normalizeEol(text) {
  return text.replace(/\r\n/g, '\n');
}

/** Read a repo-relative file, EOL-normalized. */
export function readRepoFile(relative) {
  return normalizeEol(readFileSync(join(repoRoot, relative), 'utf8'));
}

/**
 * Repo-relative paths from `git ls-files -z` with `args`. Tracked rather than
 * walked, so build output never changes a lint's answer; `-z` so no path is
 * quoted and silently dropped. A submodule is one path here: its files are its
 * own repository's to check.
 */
export function gitPaths(...args) {
  return execFileSync('git', ['ls-files', '-z', ...args], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
}

let trackedCache = null;

/** Every tracked file, as repo-relative POSIX paths. Memoized. */
export function trackedFiles() {
  trackedCache ??= gitPaths();
  return trackedCache;
}
