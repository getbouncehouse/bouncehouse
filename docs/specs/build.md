# Build

> Owns the build targets, what CI checks and produces, and the identifiers a release must keep. How a release is made is `docs/specs/release.md`. How to run things locally is `AGENTS.md`.

## Targets

| Target | Runner | Installer | Checked by |
|---|---|---|---|
| `x86_64-pc-windows-msvc` | `windows-latest` | NSIS `.exe` | Tests and build |
| `aarch64-apple-darwin` | `macos-latest` | `.dmg` | Tests and build |
| `x86_64-apple-darwin` | `macos-latest`, cross-compiled | `.dmg` | Build only (rationale) |

- **Must support macOS 14 and later**: profiles need `WKWebsiteDataStore(forIdentifier:)` (`docs/specs/panes.md` -> "Profiles").
- **Must support the Evergreen WebView2 runtime at 101 and later** on Windows; the installer downloads it when missing.
- Linux is not a target.

## CI

`.github/workflows/ci.yml` runs on every push to `main` and every pull request.

1. **Checks**, on Linux: the spec and markdown lints (`pnpm test:checks`), then the toolbar type check and tests, including the gamepad shim in jsdom (`app/test/gamepad-shim.test.ts`) and every Storybook story (`app/test/stories.test.ts`), the retro player's tests, the sign-in server's tests and build, and a Storybook build.
2. **Build**, once per target: the Rust tests on targets the runner can execute, then `tauri build`, uploading the installer as a workflow artifact.

- **Must pin every action to a full commit SHA**, its release tag in a trailing comment. The `tend-*.yaml` workflows are generated from `.config/tend.yaml` and pin tend itself by release.
- **Must build with `--locked`**: `Cargo.lock` and `pnpm-lock.yaml` are committed and CI never resolves anew.
- **CI's installers are unsigned**: macOS Gatekeeper and Windows SmartScreen warn on first open.

## Story renders

`.github/workflows/selfie.yml` renders every Storybook story on every push to any branch and sends the renders to `app.selfie.dev`, which sets the commit's `selfie` status: red if a story failed, yellow until a person approves what changed, green when everything matches what is approved. A pull request from a fork gets no status.

- **Must merge pull requests with merge commits**: an approval counts for the commits that reach the one it was made on, which a squash or a rebase drops.

## Identifiers

- **Never change the bundle identifier `com.bouncehousebrowser.desktop`**: it names the app's data directory on both platforms and the family token's keychain entry, so a new one starts every user with empty profiles.
- **Never change `publisher` or `productName` in `app/src-tauri/tauri.conf.json`**: they name the Windows registry keys an update finds the installed app by.

## Future

**Scope: build-next** — in order:

1. **Windows on ARM**: `aarch64-pc-windows-msvc` as a fourth build row, tested on a `windows-11-arm` runner.
2. **Run the Intel build**, on an Intel runner or a physical Mac.
