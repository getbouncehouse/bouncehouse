---
name: running-tend
description: Project-specific instructions for tend workflows running on this repo.
---

# Running tend on Bounce House

## Keep vulnerabilities private

This repository and its run logs are public, and children use what it builds. **Never describe a vulnerability in our own code in an issue, a PR, a review or a comment**, and don't open a public PR that fixes one. Report it through the private form at https://github.com/getbouncehouse/bouncehouse/security/advisories/new, and write nothing about it anywhere else. A published advisory in a dependency is already public: handle it as below.

## What the sandbox cannot run

- **No Docker**, so `pnpm -C server test` fails there.
- **Linux is not a target**, so `app/src-tauri` does not build there. `cargo test -p bounce-core -p bounce-input -p bounce-store` does.

Run `pnpm test:checks`, `pnpm -C app test`, `pnpm -C retro test` and those crates, and read the PR's CI for the rest. Never skip or weaken a test because the sandbox can't run it.

## Dependency updates

Both follow `.claude/skills/dependency-update/SKILL.md`; load it. Leave every PR for a maintainer to merge.

- **`tend-nightly` Step 5: run its Security section** for every open Dependabot alert, on the first night it is open. This replaces the upstream step's "open for more than a few days".
- **`tend-weekly` Step 5: run its Routine section.**
- **Merging `main` into a dependency PR** (`resolve-conflicts`, or any session updating its branch): follow its **Merging `main` into a dependency PR**.
