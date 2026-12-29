/**
 * The plumbing the repo's lints and script tests share: the repo root,
 * EOL-normalized reads, the tracked-file list, a workflow step's script and a
 * temp directory. Rules and patterns stay in each lint.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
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

/** The script a workflow's named step runs, for a test to run too. */
export function workflowRunBlock(workflow, stepName) {
  const step = workflow.indexOf(`      - name: ${stepName}\n`);
  if (step < 0) throw new Error(`missing workflow step: ${stepName}`);
  const next = workflow.indexOf('\n      - ', step + 1);
  const marker = '        run: |\n';
  const start = workflow.indexOf(marker, step);
  if (start < 0 || (next >= 0 && start > next)) throw new Error(`missing run block for workflow step: ${stepName}`);
  const body = [];
  for (const line of workflow.slice(start + marker.length).split('\n')) {
    if (line && !line.startsWith('          ')) break;
    body.push(line.slice(10));
  }
  return body.join('\n');
}

/** A temp directory removed when the test finishes. */
export function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
