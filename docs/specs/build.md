# Build

> Owns the build targets, what CI checks and produces, and the identifiers a release must keep. How to run things locally is `AGENTS.md`.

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
2. **Build**, once per target: the Rust tests on targets the runner can execute, on Windows the app's again with the `xinput` feature (`docs/specs/gamepad-routing.md` -> "Device reader"), then `tauri build`, uploading the installer as a workflow artifact.

- **Must pin every action to a full commit SHA**, its release tag in a trailing comment. The `tend-*.yaml` workflows are generated from `.config/tend.yaml` and pin tend itself by release.
- **Must build with `--locked`**: `Cargo.lock` and `pnpm-lock.yaml` are committed and CI never resolves anew.
- **Installers are unsigned**: macOS Gatekeeper and Windows SmartScreen warn on first open (**release**).

## Identifiers

- **Never change the bundle identifier `com.bouncehousebrowser.desktop`**: it names the app's data directory on both platforms, so a new one starts every user with empty profiles.

## Future

**Scope: release** — in order:

1. **Signing.** Apple Developer ID signing and notarization; Windows Authenticode.
2. **A release workflow** on a version tag: signed installers attached to a GitHub release, plus updater artifacts.
3. **Windows on ARM**: `aarch64-pc-windows-msvc` as a fourth build row, tested on a `windows-11-arm` runner.
4. **Run the Intel build**, on an Intel runner or a physical Mac, before the first public release.
