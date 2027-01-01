import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as nodeTest } from 'node:test';
import { tempDir, workflowRunBlock } from './lint-kit.mjs';
import { restoreExecutables, verifyInventory } from './release-artifact.mjs';

// The scripts run on a Mac, and these tests there and on CI's Linux: Windows
// keeps no executable bits.
const test = (name, fn) => nodeTest(name, { skip: process.platform === 'win32' }, fn);

const script = fileURLToPath(new URL('./sign-and-deploy.sh', import.meta.url));
const ASSETS = ['BounceHouse-macos-aarch64.tar.gz', 'BounceHouse-macos-x64.tar.gz', 'BounceHouse-windows-x64-setup.exe'];
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
function fixture(t) {
  return tempDir(t, 'bouncehouse-sign-');
}
function put(root, path, content = '') {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}
function artifact(root, executable = 'bin/tool') {
  const files = { 'bin/tool': 'original', 'data/file with spaces': 'data', 'artifact-executables.txt': `${executable}\n` };
  for (const [path, content] of Object.entries(files)) put(root, path, content);
  put(root, 'artifact-manifest.sha256', Object.entries(files).map(([path, content]) => `${createHash('sha256').update(content).digest('hex')}  ${path}\n`).join(''));
  chmodSync(join(root, 'bin/tool'), 0o644);
}
function shell(root, code, args = []) {
  return spawnSync('bash', ['-c', `source ${quote(script)}
REPO_ROOT=${quote(root)}
WORK_DIR="$REPO_ROOT/release-signed"
DOWNLOAD_DIR="$WORK_DIR/downloads"
SIGN_DIR="$WORK_DIR/work"
${code}`, 'test', ...args], { encoding: 'utf8', timeout: 20_000 });
}
function succeeds(result) { assert.equal(result.status, 0, result.stderr || result.stdout); }

test('verified executable metadata restores modes and leaves data non-executable', t => {
  const root = fixture(t);
  artifact(root);
  verifyInventory(root);
  restoreExecutables(root);
  assert.equal(statSync(join(root, 'bin/tool')).mode & 0o777, 0o755);
  assert.equal(statSync(join(root, 'data/file with spaces')).mode & 0o111, 0);
});

for (const [name, mutate] of Object.entries({
  'unlisted code': root => put(root, 'bin/injected.js', 'injected'),
  'missing file': root => rmSync(join(root, 'bin/tool')),
  'symlink file': root => { rmSync(join(root, 'bin/tool')); symlinkSync('../data/file with spaces', join(root, 'bin/tool')); },
  'symlink directory': root => symlinkSync('data', join(root, 'linked')),
  'malformed hash': root => put(root, 'artifact-manifest.sha256', '123  bin/tool\n'),
  'duplicate record': root => put(root, 'artifact-manifest.sha256', readFileSync(join(root, 'artifact-manifest.sha256'), 'utf8').repeat(2)),
  'parent path': root => put(root, 'artifact-manifest.sha256', `${'a'.repeat(64)}  ../outside\n`),
  'absolute path': root => put(root, 'artifact-manifest.sha256', `${'a'.repeat(64)}  /outside\n`),
  'executable traversal': root => artifact(root, '../outside'),
  'unlisted executable': root => artifact(root, 'bin/missing'),
  'blank executable': root => artifact(root, ''),
  'duplicate executable': root => artifact(root, 'bin/tool\nbin/tool'),
  'Windows executable path': root => artifact(root, 'C:\\outside'),
})) {
  test(`artifact inventory rejects ${name}`, t => {
    const root = fixture(t);
    artifact(root);
    mutate(root);
    assert.throws(() => verifyInventory(root));
  });
}

test('artifact verification checks hashes even when attestation succeeds', t => {
  const root = fixture(t);
  const dir = join(root, 'release-signed/downloads/mac-aarch64');
  artifact(dir);
  put(dir, 'bin/tool', 'tampered');
  const result = shell(root, 'gh() { return 0; }; verify_downloaded_artifact mac-aarch64 v1.2.3 abc');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /hash verification failed/);
});

test('refreshing one platform preserves the other signed platform and immutable downloads', t => {
  const root = fixture(t);
  const download = join(root, 'release-signed/downloads/mac-aarch64');
  artifact(download);
  put(root, 'release-signed/work/win-x64/signed.exe', 'signed Windows');
  put(root, 'release-signed/work/.completed-sign-win');
  put(root, 'release-signed/work/.completed-notarize');
  put(root, 'release-signed/work/.completed-sign-updates');
  put(root, 'release-signed/work/BounceHouse-macos-aarch64.tar.gz', 'old archive');
  put(root, 'release-signed/release-assets/stale.exe');
  succeeds(shell(root, 'prepare_artifact mac-aarch64'));
  assert.equal(readFileSync(join(root, 'release-signed/work/win-x64/signed.exe'), 'utf8'), 'signed Windows');
  assert.ok(existsSync(join(root, 'release-signed/work/.completed-sign-win')));
  assert.equal(statSync(join(download, 'bin/tool')).mode & 0o777, 0o644);
  for (const path of ['work/.completed-notarize', 'work/.completed-sign-updates', 'work/BounceHouse-macos-aarch64.tar.gz', 'release-assets']) {
    assert.equal(existsSync(join(root, 'release-signed', path)), false);
  }
});

test('notarize reuses the signed working copy and verifies its download cache', t => {
  const root = fixture(t);
  put(root, 'release-signed/work/signed', 'signature');
  succeeds(shell(root, `
verify_cached_release() { touch "$WORK_DIR/verified"; }
prepare_sign_dir() { error 'must preserve signed work'; }
notarize_macos() { [[ -f "$WORK_DIR/verified" && -f "$SIGN_DIR/signed" ]]; }
main notarize`));
});

for (const command of ['sign-mac', 'notarize', 'sign-win', 'sign-updates', 'release']) {
  test(`${command} refuses invalid provenance before reaching signing or publication`, t => {
    const root = fixture(t);
    put(root, 'release-signed/.version', '1.2.3');
    const result = shell(root, `
check_command() { :; }
check_gh_attestation_support() { :; }
resolve_tag_sha() { echo abc; }
verify_downloaded_artifacts() { error 'invalid provenance'; }
main "$@"`, [command, '1.2.3']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /invalid provenance/);
  });
}

test('version mismatch fails without deleting cached signed work', t => {
  const root = fixture(t);
  put(root, 'release-signed/.version', '1.2.3');
  put(root, 'release-signed/work/keep', 'signed');
  const result = shell(root, 'main sign-win 1.2.4');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Cached release is 1.2.3/);
  assert.equal(readFileSync(join(root, 'release-signed/work/keep'), 'utf8'), 'signed');
});

for (const command of ['sign-mac', 'resume', 'all']) {
  test(`${command} refuses cached artifacts from a failed release workflow`, t => {
    const root = fixture(t);
    put(root, 'release-signed/.version', '1.2.3');
    const result = shell(root, `
check_command() { :; }
check_git_clean() { :; }
node() { :; }
check_gh_attestation_support() { :; }
preflight() { :; }
ensure_tag() { :; }
resolve_tag_sha() { echo abc; }
verify_downloaded_artifacts() { :; }
all_artifacts_downloaded() { return 0; }
find_release_run_id() { echo 123; }
gh() { if [[ "$2" == watch ]]; then return 1; elif [[ "$1 $2" == "release view" ]]; then return 1; else echo failure; fi; }
main "$@"`, [command, '1.2.3']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /conclusion 'failure'|Workflow failed/);
    assert.equal(existsSync(join(root, 'release-signed/work')), false);
  });
}

test('notarization, updater signing, and publication require completed prior stages', t => {
  const root = fixture(t);
  for (const command of ['notarize_macos', 'sign_updates 1.2.3', 'create_release 1.2.3']) {
    const result = shell(root, `check_command() { :; }; ${command}`);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /has not completed/);
  }
});

test('release notes match literal version and retain the final line of the last release', t => {
  const root = fixture(t);
  put(root, 'CHANGELOG.md', '## [1x2x3]\nwrong\n\n## [1.2.3]\n\nlast release line');
  put(root, 'release-signed/work/.completed-sign-updates');
  put(root, 'release-signed/desktop-latest.json', 'manifest');
  for (const file of ASSETS) put(root, `release-signed/release-assets/${file}`, 'bundle');
  succeeds(shell(root, `
gh() {
  if [[ "$2" == view ]]; then return 1; fi
  cp "$WORK_DIR/release-notes.md" "$REPO_ROOT/captured-notes"
}
create_release 1.2.3`));
  assert.equal(readFileSync(join(root, 'captured-notes'), 'utf8'), 'last release line\n');
});

for (const command of ['all', 'resume']) {
  test(`${command} refuses a published release before downloading or signing anything`, t => {
    const root = fixture(t);
    put(root, 'release-signed/.version', '1.2.3');
    put(root, 'release-signed/work/keep', 'signed');
    const result = shell(root, `
check_command() { :; }
check_git_clean() { :; }
node() { :; }
preflight() { error 'must refuse before asking for secrets'; }
download_artifacts() { error 'must refuse before downloading'; }
resume_download() { error 'must refuse before downloading'; }
prepare_sign_dir() { error 'must refuse before signing'; }
gh() {
  case "$1 $2" in
    "release view") case "$*" in *isDraft*) echo false;; esac; return 0;;
  esac
  error 'must refuse before reaching any other gh call'
}
main "$@"`, [command, '1.2.3']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /already published/);
    assert.equal(readFileSync(join(root, 'release-signed/work/keep'), 'utf8'), 'signed');
  });
}

test('a published release stops the retry path before it clobbers immutable assets', t => {
  const root = fixture(t);
  put(root, 'release-signed/desktop-latest.json', 'manifest');
  put(root, 'release-signed/work/.completed-sign-updates');
  for (const file of ASSETS) put(root, `release-signed/release-assets/${file}`, 'bundle');
  const result = shell(root, `
gh() {
  if [[ "$2" == view ]]; then
    case "$*" in *isDraft*) echo false;; *assets*) ;; esac
    return
  fi
  touch "$REPO_ROOT/published"
}
create_release 1.2.3`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /already published/);
  assert.equal(existsSync(join(root, 'published')), false);
});

test('a draft release is repaired and published with a verified tag', t => {
  const root = fixture(t);
  put(root, 'release-signed/desktop-latest.json', 'manifest');
  put(root, 'release-signed/work/.completed-sign-updates');
  for (const file of ASSETS) put(root, `release-signed/release-assets/${file}`, 'bundle');
  succeeds(shell(root, `
gh() {
  if [[ "$2" == view ]]; then
    case "$*" in *isDraft*) echo true;; *assets*) echo BounceHouse-macos-aarch64.tar.gz;; esac
    return
  fi
  echo "$2 $*" >> "$REPO_ROOT/gh-calls"
}
create_release 1.2.3`));
  const calls = readFileSync(join(root, 'gh-calls'), 'utf8').trim().split('\n');
  assert.equal(calls.length, 2);
  assert.match(calls[0], /^upload .*--clobber/);
  assert.match(calls[1], /^edit .*--tag v1\.2\.3 --verify-tag --draft=false/);
  assert.equal(readFileSync(join(root, 'server/public/desktop-latest.json'), 'utf8'), 'manifest');
});

test('a release that fails to publish leaves no manifest to deploy', t => {
  const root = fixture(t);
  put(root, 'release-signed/desktop-latest.json', 'manifest');
  put(root, 'release-signed/work/.completed-sign-updates');
  for (const file of ASSETS) put(root, `release-signed/release-assets/${file}`, 'bundle');
  assert.notEqual(shell(root, 'gh() { [[ "$2" == view ]] || touch "$REPO_ROOT/tried"; return 1; }; create_release 1.2.3').status, 0);
  assert.equal(existsSync(join(root, 'tried')), true);
  assert.equal(existsSync(join(root, 'server')), false);
});

test('existing unexpected GitHub assets block release updates', t => {
  const root = fixture(t);
  put(root, 'release-signed/desktop-latest.json', 'manifest');
  put(root, 'release-signed/work/.completed-sign-updates');
  for (const file of ASSETS) put(root, `release-signed/release-assets/${file}`, 'bundle');
  const result = shell(root, `
gh() {
  if [[ "$2" == view ]]; then
    case "$*" in *isDraft*) echo true;; *assets*) echo extra.vsix;; esac
    return
  fi
  touch "$REPO_ROOT/published"
}
create_release 1.2.3`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unexpected asset: extra.vsix/);
  assert.equal(existsSync(join(root, 'published')), false);
});

test('nested copies of expected asset names cannot bypass the release directory inventory', t => {
  const root = fixture(t);
  put(root, 'release-signed/work/.completed-sign-updates');
  for (const file of ASSETS) put(root, `release-signed/release-assets/${file}`, 'bundle');
  put(root, 'release-signed/release-assets/extra/BounceHouse-macos-aarch64.tar.gz', 'extra');
  const result = shell(root, 'gh() { error "must reject locally before gh"; }; create_release 1.2.3');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /contains unexpected files/);
});

test('workflow discovery scopes to tag and commit without a title fallback', t => {
  const root = fixture(t);
  const result = shell(root, 'gh() { printf "%s\\n" "$@"; }; find_release_run_id v1.2.3 abc');
  succeeds(result);
  assert.match(result.stdout, /--branch\nv1\.2\.3\n--commit\nabc/);
  assert.doesNotMatch(result.stdout, /displayTitle/);
});

test('Windows signatures pass the PIV PIN through the environment only', t => {
  const root = fixture(t);
  mkdirSync(join(root, 'release-signed/work'), { recursive: true });
  succeeds(shell(root, `
EV_SIGN_PIN='fixture-pin-7391'
check_command() { :; }
windows_exe_path() { echo inner.exe; }
windows_installer_path() { echo installer.exe; }
rebuild_windows_installer() { :; }
jsign() {
  [[ "$EV_SIGN_PIN" == fixture-pin-7391 ]]
  [[ "$*" == *'--storepass env:EV_SIGN_PIN'* ]]
  [[ "$*" != *fixture-pin-7391* ]]
  printf '%s\\n' "$*" >> "$REPO_ROOT/jsign-calls"
}
sign_windows 1.2.3`));
  assert.equal(readFileSync(join(root, 'jsign-calls'), 'utf8').trim().split('\n').length, 2);
});

test('a missing NSIS plugin stops the installer rebuild before it rewrites the script', t => {
  const root = fixture(t);
  const release = 'release-signed/work/win-x64/target/x86_64-pc-windows-msvc/release';
  const nsi = `${release}/nsis/x64/installer.nsi`;
  put(root, nsi, '!define MAINBINARYSRCPATH "D:\\a\\bouncehouse\\bouncehouse\\target\\bouncehouse.exe"\n'
    + '!addplugindir "C:\\hostedtoolcache\\NSIS-plugins\\x64"\n');
  const result = shell(root, `
check_command() { :; }
rebuild_windows_installer "$REPO_ROOT/installer.exe"`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /NSIS Tauri plugin not found/);
  assert.match(readFileSync(join(root, nsi), 'utf8'), /^!addplugindir "[^"]*NSIS-plugins/m);
});

test('CI records original executable paths, dotfiles included, in its hashed inventory', t => {
  const root = fixture(t);
  const release = 'target/aarch64-apple-darwin/release';
  const app = `${release}/bundle/macos/Bounce House Browser.app`;
  put(root, `${app}/Contents/MacOS/bouncehouse`, 'binary');
  put(root, `${app}/Contents/Resources/.hidden`, 'data');
  put(root, `${release}/deps/ignored`, 'not shipped');
  chmodSync(join(root, `${app}/Contents/MacOS/bouncehouse`), 0o755);
  const run = workflowRunBlock(readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8'), 'Generate artifact manifest');
  succeeds(spawnSync('bash', ['-c', run], { cwd: root, encoding: 'utf8', timeout: 20_000, env: { ...process.env, RELEASE_DIR: release } }));
  assert.throws(() => verifyInventory(root), /Unlisted artifact files: .*deps\/ignored/);
  // What upload-artifact leaves behind, since no path it is given matches it.
  rmSync(join(root, `${release}/deps`), { recursive: true });
  assert.deepEqual(verifyInventory(root), [`${app}/Contents/MacOS/bouncehouse`]);
});

test('macOS signing: every Mach-O under the team identity, then the app, on both architectures', t => {
  const root = fixture(t);
  const apps = { aarch64: 'aarch64-apple-darwin', x64: 'x86_64-apple-darwin' };
  const app = arch => join(root, `release-signed/work/mac-${arch}/target/${apps[arch]}/release/bundle/macos/Bounce House Browser.app`);
  for (const arch of Object.keys(apps)) {
    put(app(arch), 'Contents/MacOS/bouncehouse', '# MACHO');
    put(app(arch), 'Contents/Resources/lib.dylib', '# MACHO');
    put(app(arch), 'Contents/Resources/icon.icns', 'icon');
  }
  succeeds(shell(root, `
security() { echo "$MACOS_IDENTITY"; }
file() { if grep -q MACHO "$2"; then echo 'Mach-O 64-bit'; else echo data; fi; }
codesign() { [[ "$1" == --force ]] || return 0; echo "\${*: -1}" >> "$REPO_ROOT/signed"; [[ "$*" == *"--sign $MACOS_IDENTITY --options runtime"* ]]; }
sign_macos`));
  const signed = readFileSync(join(root, 'signed'), 'utf8').trim().split('\n');
  for (const [i, arch] of Object.keys(apps).entries()) {
    const calls = signed.slice(i * 3, i * 3 + 3);
    assert.deepEqual(calls.slice(0, 2).sort(), ['Contents/MacOS/bouncehouse', 'Contents/Resources/lib.dylib'].map(path => join(app(arch), path)));
    assert.equal(calls[2], app(arch));
  }
  assert.ok(existsSync(join(root, 'release-signed/work/.completed-sign-mac')));
});

test('updater signing asks for the key and its password, passes both through the environment only, and writes a manifest naming each published asset', t => {
  const root = fixture(t);
  for (const file of ['.completed-notarize', '.completed-sign-win', ...ASSETS.slice(0, 2)]) put(root, `release-signed/work/${file}`, file);
  put(root, 'setup.exe', 'installer');
  // As `resume` and `sign-updates` reach it: no preflight, nothing exported.
  succeeds(shell(root, `
unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
prompt_secret_multiline() { printf -v "$1" %s fixture-key-5512; export "$1"; }
prompt_secret() { echo "$1" >> "$REPO_ROOT/asked"; printf -v "$1" %s fixture-pass-7731; export "$1"; }
windows_installer_path() { echo "$REPO_ROOT/setup.exe"; }
check_command() { :; }
node() { :; }
pnpm() {
  [[ "$*" != *fixture-key-5512* && "$*" != *fixture-pass-7731* ]] || return 1
  [[ "$*" == *--version ]] && return 0
  [[ "$TAURI_SIGNING_PRIVATE_KEY" == fixture-key-5512 && "$TAURI_SIGNING_PRIVATE_KEY_PASSWORD" == fixture-pass-7731 && "$*" == *'--app-version 1.2.3 '* ]] || return 1
  echo "sig of $(basename "\${*: -1}")" > "\${*: -1}.sig"
}
sign_updates 1.2.3`));
  assert.equal(readFileSync(join(root, 'asked'), 'utf8'), 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD\n');
  const manifest = JSON.parse(readFileSync(join(root, 'release-signed/desktop-latest.json'), 'utf8'));
  assert.equal(manifest.version, '1.2.3');
  assert.deepEqual(
    Object.entries(manifest.platforms).map(([platform, { url, signature }]) => [platform, url, signature]),
    [['darwin-aarch64', ASSETS[0]], ['darwin-x86_64', ASSETS[1]], ['windows-x86_64', ASSETS[2]]]
      .map(([platform, file]) => [platform, `https://github.com/playbouncehouse/bouncehouse/releases/download/v1.2.3/${file}`, `sig of ${file}`]),
  );
  assert.deepEqual(readdirSync(join(root, 'release-signed/release-assets')).sort(), [...ASSETS].sort());
});

const git = (cwd, ...args) => {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};
test('the tag is made and pushed once, and never taken from another commit', t => {
  const root = fixture(t);
  const [origin, clone] = [join(root, 'origin'), join(root, 'clone')];
  git(root, 'init', '--quiet', '--bare', origin);
  git(root, 'clone', '--quiet', origin, clone);
  git(clone, 'commit', '--quiet', '--allow-empty', '-m', 'one');
  const ensure = () => shell(clone, 'ensure_tag v1.2.3');
  succeeds(ensure());
  const released = git(clone, 'rev-parse', 'HEAD');
  assert.equal(git(origin, 'rev-parse', 'v1.2.3'), released);
  // Again, as after a failed build, from a clone that lacks the tag.
  git(clone, 'tag', '-d', 'v1.2.3');
  succeeds(ensure());
  git(clone, 'commit', '--quiet', '--allow-empty', '-m', 'two');
  const moved = ensure();
  assert.notEqual(moved.status, 0);
  assert.match(moved.stderr, /at another commit/);
  assert.equal(git(origin, 'rev-parse', 'v1.2.3'), released);
});

const PREFLIGHT = `
check_command() { :; }
gh() { :; }
security() { echo "$MACOS_IDENTITY"; }
export APPLE_SIGN_PASS=apple EV_SIGN_PIN=123456 TAURI_SIGNING_PRIVATE_KEY=key TAURI_SIGNING_PRIVATE_KEY_PASSWORD=
pnpm() { [[ "$*" != *'--private'* ]]; }
node() { :; }
xcrun() { [[ "$*" == "notarytool history "* ]]; }
jsign() { [[ "$EV_SIGN_PIN" == 123456 && "$*" != *123456* && "$*" == *"--storetype PIV"* ]]; }
`;
test('preflight uses each key, and stops the release when one is refused', t => {
  const root = fixture(t);
  succeeds(shell(root, `${PREFLIGHT}preflight`));
  for (const [broken, message] of [
    ['pnpm() { [[ "$*" != *signer* ]]; }', /key or its password is wrong/],
    ['node() { return 1; }', /not the key in tauri.conf.json/],
    ['xcrun() { return 1; }', /Apple refused/],
    ['jsign() { return 1; }', /security key/],
    ['security() { :; }', /identity not found/],
  ]) {
    const result = shell(root, `${PREFLIGHT}${broken}
check_git_clean() { :; }
require_unpublished_release() { :; }
eval "real_$(declare -f node)"
node() { [[ "$*" == *" tag "* ]] || real_node "$@"; }
ensure_tag() { touch "$REPO_ROOT/tagged"; }
main all 1.2.3`);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
    assert.equal(existsSync(join(root, 'tagged')), false);
  }
});
