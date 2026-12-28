/**
 * What must hold before a release is built, and before a signed bundle is
 * published:
 *
 *   release-check.mjs tag vX.Y.Z             this checkout is that release
 *   release-check.mjs bundle X.Y.Z FILE      installed apps will accept FILE, by FILE.sig
 *
 * A bundle is checked as the app checks it (tauri-plugin-updater's
 * `verify_signature`), because a published release can't be repaired.
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readRepoFile } from './lint-kit.mjs';

const TAURI_CONF = 'app/src-tauri/tauri.conf.json';

const decode = (text) => Buffer.from(text, 'base64');

/** A minisign public key as `tauri signer generate` prints it: base64 of a comment line and a key line. */
export function parsePublicKey(text) {
  const bytes = decode(decode(text).toString('utf8').split('\n')[1] ?? '');
  if (bytes.length !== 42 || bytes.toString('latin1', 0, 2) !== 'Ed') throw new Error('not a minisign public key');
  return { id: bytes.subarray(2, 10), key: bytes.subarray(10) };
}

/** Throws unless `signature`, a `.sig` file's text, is `pubkey`'s for `bytes`, bound to `version`. */
export function verifyBundle(pubkey, bytes, signature, version) {
  const { id, key } = parsePublicKey(pubkey);
  const [, line, comment = '', globalLine = ''] = decode(signature).toString('utf8').split('\n').map((l) => l.replace(/\r$/, ''));
  const sig = decode(line ?? '');
  if (sig.length !== 74 || sig.toString('latin1', 0, 2) !== 'ED') throw new Error('not a prehashed minisign signature');
  if (!sig.subarray(2, 10).equals(id)) throw new Error('signed by a key other than plugins.updater.pubkey');
  // The SPKI header of an Ed25519 key, then its 32 bytes.
  const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key]), format: 'der', type: 'spki' });
  if (!verify(null, createHash('blake2b512').update(bytes).digest(), publicKey, sig.subarray(10))) throw new Error('the signature does not match the file');
  const prefix = 'trusted comment: ';
  const trusted = comment.startsWith(prefix) ? comment.slice(prefix.length) : '';
  if (!verify(null, Buffer.concat([sig.subarray(10), Buffer.from(trusted)]), publicKey, decode(globalLine))) throw new Error('the trusted comment is not signed');
  const signed = trusted.split('\t').find((field) => field.startsWith('version:'))?.slice('version:'.length);
  if (signed !== version) throw new Error(`signed for version ${signed ?? '(none)'}, not ${version}`);
}

/** What stops this checkout from being released as `tag`. `read` gives a repo file's text. */
export function releaseProblems(tag, read = readRepoFile) {
  const version = tag.replace(/^v/, '');
  if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag)) return [`${tag} is not a release tag (vX.Y.Z)`];
  const problems = [];
  const conf = JSON.parse(read(TAURI_CONF));
  const versions = {
    [TAURI_CONF]: conf.version,
    'app/package.json': JSON.parse(read('app/package.json')).version,
    'app/src-tauri/Cargo.toml': /^version = "(.*)"$/m.exec(read('app/src-tauri/Cargo.toml'))?.[1],
    'Cargo.lock': /^name = "bouncehouse"\nversion = "(.*)"$/m.exec(read('Cargo.lock'))?.[1],
  };
  for (const [file, found] of Object.entries(versions)) {
    if (found !== version) problems.push(`${file} is at version ${found}: run scripts/bump-version.sh ${version}`);
  }
  if (!read('CHANGELOG.md').split('\n').some((line) => line === `## [${version}]` || line.startsWith(`## [${version}] `))) {
    problems.push(`CHANGELOG.md has no "## [${version}]" section`);
  }
  try {
    parsePublicKey(conf.plugins.updater.pubkey);
  } catch {
    problems.push(`${TAURI_CONF} has no updater key in plugins.updater.pubkey, so the app could never update: docs/specs/release.md -> "One-time setup"`);
  }
  return problems;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, version, file] = process.argv.slice(2);
  try {
    if (command === 'tag' && version) {
      const problems = releaseProblems(version);
      if (problems.length) throw new Error(problems.join('\n'));
    } else if (command === 'bundle' && file) {
      const { pubkey } = JSON.parse(readRepoFile(TAURI_CONF)).plugins.updater;
      verifyBundle(pubkey, readFileSync(file), readFileSync(`${file}.sig`, 'utf8'), version);
    } else throw new Error('Usage: release-check.mjs tag vX.Y.Z | bundle X.Y.Z FILE');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
