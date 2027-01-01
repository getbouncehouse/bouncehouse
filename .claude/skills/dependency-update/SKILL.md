---
name: dependency-update
description: Open the PRs that update Bounce House's npm and cargo dependencies and GitHub Actions pins, either the one weekly routine PR or the fix for an open security alert. Use for "update dependencies", "bump X", a Dependabot alert, or a published advisory in a package we use, by hand or from tend.
---

# Update dependencies

Dependabot only raises alerts; these PRs are how updates happen. Skip a package an open PR already updates, unless that PR is the routine one (**Routine**, step 3). Never merge or deploy.

Say in the PR what each update reaches: the **app** (`app/`, `crates/`), the **retro player** (`retro/`), the **sign-in server** (`server/`, which reaches parents only when a maintainer deploys it), or nothing we ship.

## Security

Run for every open alert, on the first night it is open. Leave an alert alone when an open PR or issue already covers it, unless a fix has since been released:

```sh
gh api --paginate 'repos/playbouncehouse/bouncehouse/dependabot/alerts?state=open&per_page=100' \
  --jq '.[] | [.number, .dependency.package.ecosystem, .dependency.package.name, .dependency.relationship, .security_advisory.severity, .security_vulnerability.vulnerable_version_range, (.security_vulnerability.first_patched_version.identifier // "no fix")] | @tsv'
```

1. Find every copy in the vulnerable range (`pnpm why -r <pkg>`, or `cargo tree -i <crate> --target all`), not only the one the alert names.
2. If the consumers' ranges admit the fix, lift the lockfile alone. Otherwise add an override scoped to the consumer under `overrides:` in `pnpm-workspace.yaml`, with the advisory's ID and when to remove it in a comment.
3. Name any copy left behind, and why.

Open one PR per run for all alerts, unless one needs a migration. When a fix is under a day old, leave it for the next run. When no fix exists, or it needs a maintainer's decision, file one tracking issue.

## Routine

Minimum age of a routine release: a patch 1 day, a minor 3 days, a major 14 days.

1. List candidates with `pnpm outdated -r` and `cargo update --dry-run`, and compare the action pins in `.github/workflows/ci.yml`, `.github/workflows/selfie.yml` and `.config/tend.yaml` with their latest releases. Delete an override that no longer matches anything.
2. Read the release notes between the two versions for every direct dependency. Projects publish fixes there that raise no alert. When a release fixes a vulnerability in something we ship, put it in its own PR, opened first, and name the advisory.
3. Open one PR for the rest of the run. Name its branch `deps/routine-<date>`, and no other PR's: that prefix is how the next run knows it. If one is still open, rebuild its branch from `main` and force-push it instead of opening another, keeping a maintainer's changes: a group they dropped stays out.
4. Give each of these with an update its own commit, so each can be reviewed and dropped alone, and put every other patch and minor, `pnpm` in `packageManager` included, in one more:
   - **Tauri**: `@tauri-apps/*`, `tauri` and `tauri-build` together. The minor is pinned because child webviews are an `unstable` feature (`docs/specs/panes.md` -> "Window"). Move `webview2-com`, `windows-core` and the `objc2` crates only here, to the versions Tauri itself builds against.
   - `pgstencil` and `@pgstencil/auth` together: they share one version.
   - Storybook.
   - Vite and Vitest.
   - `wrangler` and `miniflare`.
   - `nostalgist`.
   - GitHub Actions, majors included, pinned to a commit with its version in a comment. Never edit `tend-*.yaml`: change its pins in `.config/tend.yaml` and regenerate with `uvx tend@<version> init`, using the version in their header.
5. When an update fails CI, drop its package or group from the PR, and give the failure in the PR body. Drop one by regenerating the lockfile without it, never by reverting its commit alone: groups share lockfile entries.
6. Leave Node itself, the major of each `@types/node`, and the emulator cores to a maintainer.
7. List pending majors in the run's summary, each with what it would take, and open none.

## Making the change

- **npm, lockfile only**: `pnpm update -r --lockfile-only --no-save --depth Infinity <pkgs>`, then `pnpm install`. Edit exact pins first. Never edit `pnpm-lock.yaml` by hand.
- **Cargo**: `cargo update -p <crate>`, and edit `Cargo.toml` only when its range refuses the release.
- **Release age**: pnpm enforces only the one-day floor and Cargo none here, so check dates with `npm view <pkg> time --json` and on crates.io. Never pass a flag that skips the cooldown.
- Read the lockfile diff before committing: every changed package must be one you meant to move, or a dependency of one.
- **Merging `main` into a dependency PR**: resolve `package.json` and `pnpm-workspace.yaml` by hand, take `main`'s `pnpm-lock.yaml`, then run the PR's update again, as above, for every package its body lists that `main` still has below the listed version, pinned to the listed version (`<pkg>@<version>`) so the rerun can't move past it. pnpm refuses a version for a package that is only transitive: leave the version off, and put the version it lands on in the PR body. Do the same with `Cargo.lock`, using `cargo update -p <crate> --precise <version>`. Re-resolving `main`'s lockfile alone leaves a lockfile-only bump at the old version wherever the range still admits it, and CI stays green. Before pushing, check that every listed package is at its listed version or newer, and that the lockfile diff against `main` moves nothing backwards.
- Run the tests of each part whose dependencies moved. CI runs the rest, the Windows and macOS builds included.

The PR body lists each package with its old and new version, and anything in the release notes that affects how we use it.
