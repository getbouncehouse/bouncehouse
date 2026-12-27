#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# Bump version across all release artifacts and sync Cargo.lock.
# =============================================================================
# Edits the three version files in lockstep, then runs cargo so Cargo.lock's
# `bouncehouse` entry follows along. Print a diff stat for review.
#
# Usage: ./scripts/bump-version.sh <version>
#   Example: ./scripts/bump-version.sh 0.9.0
# =============================================================================

VERSION="${1:-}"
if [[ -z "$VERSION" ]]; then
  echo "Usage: $0 <version>" >&2
  echo "  Example: $0 0.9.0" >&2
  exit 2
fi

# X.Y.Z only: sign-and-deploy.sh's validate_version rejects anything else, and
# it does so after the bump, commit, tag, push and a full CI build.
if [[ ! "$VERSION" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo "Error: '$VERSION' is not a release version (X.Y.Z)" >&2
  exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

CARGO_TOML="app/src-tauri/Cargo.toml"
TAURI_CONF="app/src-tauri/tauri.conf.json"
APP_PKG="app/package.json"
CARGO_LOCK="Cargo.lock"

# Cargo.toml: the `[package]` version line. Anchored to column 0 so we can't
# match `version = "..."` inside an inline dependency table.
toml_matches=$(grep -c '^version = ' "$CARGO_TOML")
if [[ "$toml_matches" -ne 1 ]]; then
  echo "Error: expected exactly 1 '^version = ' line in $CARGO_TOML, found $toml_matches" >&2
  exit 1
fi
perl -i -pe 's/^version\s*=\s*".*"/version = "'"$VERSION"'"/' "$CARGO_TOML"

# package.json / tauri.conf.json: replace only the first `"version": "..."`
# (the package version), leaving any nested deps or schema versions alone.
for f in "$TAURI_CONF" "$APP_PKG"; do
  if ! grep -q '"version":' "$f"; then
    echo "Error: no '\"version\":' line in $f" >&2
    exit 1
  fi
  perl -i -pe 'if (!$done && s/"version":\s*"[^"]*"/"version": "'"$VERSION"'"/) { $done = 1 }' "$f"
done

# Sync Cargo.lock's bouncehouse entry to the bumped Cargo.toml, or CI's
# --locked build refuses it. `cargo update --workspace` moves only our own crates, and needs no
# dependency downloaded.
echo "Syncing Cargo.lock…"
cargo update --workspace --offline --quiet

echo
echo "Bumped to v$VERSION."
git --no-pager diff --stat -- \
  "$CARGO_TOML" "$TAURI_CONF" "$APP_PKG" "$CARGO_LOCK"
echo
echo "Review:  git diff -- $CARGO_TOML $TAURI_CONF $APP_PKG $CARGO_LOCK"
echo "Commit:  git commit -am 'Release v$VERSION'"
echo "Tag:     git tag v$VERSION"
