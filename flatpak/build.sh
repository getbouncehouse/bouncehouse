#!/usr/bin/env bash
# Builds the test Flatpak and installs it for this user, then writes
# target/flatpak/bouncehouse.flatpak, one file to copy to a Steam Deck:
# docs/specs/build.md -> "Linux".
set -euo pipefail
cd "$(dirname "$0")/.."
id=com.bouncehousebrowser.BounceHouse
flathub=https://dl.flathub.org/repo/flathub.flatpakrepo
out=target/flatpak
mkdir -p "$out"
flatpak --user remote-add --if-not-exists flathub "$flathub"
flatpak-builder --user --install --install-deps-from=flathub --force-clean \
  --state-dir="$out/state" --repo="$out/repo" "$out/build" "flatpak/$id.yml"
# The bundle names where its runtime comes from, so installing it brings that too.
flatpak build-bundle --runtime-repo="$flathub" "$out/repo" "$out/bouncehouse.flatpak" "$id"
ls -lh "$out/bouncehouse.flatpak"
