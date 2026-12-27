# Release

> - Owns how a version is built, signed and published, the update manifest, and how an installed app updates itself.
> - Targets, and the identifiers a release must keep, are `docs/specs/build.md`. How a failed update is told to a parent is `docs/specs/startup.md` -> "Telling a parent".

## What ships

Each release is one GitHub Release, `vX.Y.Z`, with exactly one bundle per target, which is both the download and the update.

| Target | Asset | Signed by |
|---|---|---|
| Windows x64 | `BounceHouse-windows-x64-setup.exe` | Authenticode, DiffPlug LLC's PIV key |
| macOS, Apple silicon | `BounceHouse-macos-aarch64.tar.gz` | Developer ID, DiffPlug LLC; notarized and stapled |
| macOS, Intel | `BounceHouse-macos-x64.tar.gz` | The same |

- **Must sign for the OS first, then sign the final bundle with the updater key**: the first is what Gatekeeper and SmartScreen check, the second what an installed app checks.
- **Never put a version in an asset's name**: a bundle's URL differs only in its tag.

Source of truth: `RELEASE_FNAMES` in `scripts/sign-and-deploy.sh`.

## Release checklist

1. **Branch** from `main`, in a clean clone or worktree on the signing Mac, and run `pnpm install`.
2. **Bump** with `./scripts/bump-version.sh X.Y.Z`, and move what is under `## [Unreleased]` in `CHANGELOG.md` to `## [X.Y.Z] - YYYY-MM-DD`: that section becomes the release's notes.
3. **Commit and tag**: `git commit -am "Release vX.Y.Z"`, then `git tag vX.Y.Z`.
4. **Push** the branch, then the tag, which starts the build: `git push -u origin HEAD && git push origin vX.Y.Z`.
5. **Sign and publish**: plug in the PIV key and run `./scripts/sign-and-deploy.sh all X.Y.Z`. It waits for the build.
6. **Offer the update**: copy `release-signed/desktop-latest.json` to `site/public/` in the marketing repository and deploy that site. Installed apps see nothing before this.
7. **Merge the branch with a merge commit, never a squash**, so the tag stays in `main`'s history.
8. **Verify** on each OS: the download opens with no warning, and the previous version updates itself.

A stage that fails is run again by its own subcommand (`./scripts/sign-and-deploy.sh --help`), or everything after the build by `resume`.

## One-time setup

- **The Mac**: `brew install gh jsign makensis`, `xcode-select --install`, `gh auth login`, and the Developer ID certificate in its keychain.
- **The updater key**: `pnpm -C app exec tauri signer generate -w ~/.tauri/bouncehouse.key`, with the `.pub` file's text as `plugins.updater.pubkey` in `app/src-tauri/tauri.conf.json`. **Must back up the key and its password**: without them no installed app can be updated again.
- **The repository**: a ruleset that lets only admins create or update tags, immutable releases, and a `release-attest` environment that admits only `v*` tags, with no secrets and no reviewer.

The script asks for each secret, or takes it from the environment: `APPLE_SIGN_PASS`, `EV_SIGN_PIN`, `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, the last from the environment alone.

## Two stages

GitHub Actions builds, unsigned; a Mac verifies, signs and publishes.

- **Never give CI a signing key**, the updater's included.
- **Never restore a cache in the release workflow**: another ref's run could have written it.
- **Must refuse to build or sign a tag unless the versions, `Cargo.lock`, the changelog and the updater key agree with it.**
- **Must attest the manifest of hashes, and check before every signing step** that this workflow attested it for this tag and commit, that it lists every file and no other, and that every hash matches.
- **Never change a downloaded artifact**: signing works on copies.
- **Must rebuild the Windows installer from the signed executable**, by the build's own NSIS script, so the installed program is signed as well as its installer.
- **Must check each signed bundle as an installed app would**, against the key in `app/src-tauri/tauri.conf.json`, before publishing.
- **Never replace a published release's assets.** A bad release is fixed by the next version.

Source of truth: `main` in `scripts/sign-and-deploy.sh`; `.github/workflows/release.yml`; `verifyBundle` in `scripts/release-check.mjs`.

## Update manifest

`https://bouncehousebrowser.com/desktop-latest.json` names the newest version, and each platform's bundle and its signature.

- **Never move it or change the updater key** except by a release that installed apps can still take under the old ones: each app asks the address, and trusts the key, it shipped with.
- **Must sign each bundle for its version, and require that of an update** (`requireSignedVersion`), so a tampered manifest can't pass an old release off as a new one.

Source of truth: `sign_updates` in `scripts/sign-and-deploy.sh`; `plugins.updater` in `app/src-tauri/tauri.conf.json`.

## Updating an installed app

An app checks once, shortly after launch, and shows an update in the title bar.

| Status | Pressing it | Closing the app |
|---|---|---|
| `available` | Downloads the update | Nothing |
| `downloading` | Nothing | Drops the download |
| `ready` | Installs it and opens the app again | Installs it |

- **Never download or install an update nobody asked for.**
- **Never show a check or a download that failed**: the log has it, and the update is offered again.
- **Must report an install that failed** as `BH-UPDATE`, at the next launch if the app had closed, and not check in that launch.
- **Must record an install before starting it**: on Windows it ends the app, so only the version the next launch runs says whether it worked.
- **Never check from a development build.**
- **Never grant a webview the updater plugin's permissions**: the toolbar has the app's two commands, neither of which takes an argument.

Source of truth: `spawn` and `install` in `app/src-tauri/src/updates.rs`; `UpdateButton` in `app/src/Titlebar.tsx`.

## Future

**Scope: release-next** — in order:

1. **A `.dmg` for a Mac's first download**, signed and notarized, beside the `.tar.gz` that updates it. An app opened from Downloads runs from a read-only copy, which can't update itself.
2. **Notarize by a stored keychain profile**, so the Apple password is not an argument other processes can read.
3. **A security audit that gates a release**: the signing script already refuses a tag whose release workflow failed, so the audit runs there.
