import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readRepoFile, repoRoot, tempDir } from './lint-kit.mjs';
import { releaseProblems, verifyBundle } from './release-check.mjs';

const app = join(repoRoot, 'app');
const conf = JSON.parse(readRepoFile('app/src-tauri/tauri.conf.json'));

/** The Tauri CLI itself, so what is checked is what a release is signed with. */
function tauri(args, env = {}) {
  const cli = join(app, 'node_modules/@tauri-apps/cli/tauri.js');
  const result = spawnSync(process.execPath, [cli, 'signer', ...args], { cwd: app, encoding: 'utf8', env: { ...process.env, ...env } });
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

test('a bundle is accepted only under its own key, contents and version', (t) => {
  const dir = tempDir(t, 'bouncehouse-key-');
  const key = (name) => {
    tauri(['generate', '--ci', '--write-keys', join(dir, name)]);
    return { secret: readFileSync(join(dir, name), 'utf8'), pub: readFileSync(join(dir, `${name}.pub`), 'utf8') };
  };
  const ours = key('ours');
  const other = key('other');
  const file = join(dir, 'bundle');
  writeFileSync(file, 'an update');
  tauri(['sign', '--app-version', '1.2.3', file], { TAURI_SIGNING_PRIVATE_KEY: ours.secret, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' });
  const signature = readFileSync(`${file}.sig`, 'utf8');
  const bytes = Buffer.from('an update');

  verifyBundle(ours.pub, bytes, signature, '1.2.3');
  assert.throws(() => verifyBundle(other.pub, bytes, signature, '1.2.3'), /a key other than/);
  assert.throws(() => verifyBundle(ours.pub, Buffer.from('another'), signature, '1.2.3'), /does not match the file/);
  assert.throws(() => verifyBundle(ours.pub, bytes, signature, '1.2.4'), /signed for version 1\.2\.3/);
  const forged = Buffer.from(Buffer.from(signature, 'base64').toString().replace('version:1.2.3', 'version:1.2.4')).toString('base64');
  assert.throws(() => verifyBundle(ours.pub, bytes, forged, '1.2.4'), /trusted comment is not signed/);
  assert.throws(() => verifyBundle('', bytes, signature, '1.2.3'), /not a minisign public key/);
});

test('a release needs its tag, versions, changelog and updater key to agree', () => {
  const key = Buffer.from(`untrusted comment: x\n${Buffer.concat([Buffer.from('Ed'), Buffer.alloc(40)]).toString('base64')}\n`).toString('base64');
  const files = (version, pubkey = key) => ({
    'app/src-tauri/tauri.conf.json': JSON.stringify({ version, plugins: { updater: { pubkey } } }),
    'app/package.json': JSON.stringify({ version }),
    'app/src-tauri/Cargo.toml': `[package]\nversion = "${version}"\n`,
    'Cargo.lock': `[[package]]\nname = "bouncehouse"\nversion = "${version}"\n`,
    'CHANGELOG.md': `## [Unreleased]\n\n## [${version}] - 2027-01-01\n`,
  });
  const problems = (tag, tree) => releaseProblems(tag, (path) => tree[path]);
  assert.deepEqual(problems('v1.2.3', files('1.2.3')), []);
  assert.equal(problems('v1.2.4', files('1.2.3')).length, 5);
  assert.match(problems('v1.2.3', files('1.2.3', '')).join(), /no updater key/);
  assert.match(problems('v1.2.3-rc.1', files('1.2.3')).join(), /not a release tag/);
});

// Every installed app takes its next update on this configuration's word.
test('the updater asks one https address of ours, and checks the version each update was signed for', () => {
  const { updater } = conf.plugins;
  assert.deepEqual(updater.endpoints, ['https://bouncehou.se/desktop-latest.json']);
  assert.equal(updater.requireSignedVersion, true);
  for (const name of Object.keys(updater)) assert.doesNotMatch(name, /^dangerous|^allowDowngrades/);
  // Tauri merges a platform's own file over tauri.conf.json.
  const overlays = readdirSync(join(app, 'src-tauri')).filter((name) => /^tauri\..+\.conf\.json5?$|^Tauri(\..+)?\.toml$/.test(name));
  assert.deepEqual(overlays, []);
});

test('the signing script looks for the app by the name it is built under', () => {
  const script = readFileSync(new URL('./sign-and-deploy.sh', import.meta.url), 'utf8');
  assert.equal(script.match(/^PRODUCT_NAME="(.+)"$/m)[1], conf.productName);
});
