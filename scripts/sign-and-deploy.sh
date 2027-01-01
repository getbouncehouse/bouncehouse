#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# Local Code Signing and GitHub Release Script
# =============================================================================
# Downloads unsigned CI artifacts, signs macOS and Windows binaries locally,
# generates Tauri update manifest, and creates a GitHub Release.
#
# Usage: ./scripts/sign-and-deploy.sh all <version>
#   Example: ./scripts/sign-and-deploy.sh all 0.1.0
#
# INVARIANT: Downloaded artifacts in $DOWNLOAD_DIR are NEVER modified.
# All signing/patching operates on copies in $SIGN_DIR.
# This allows re-running any signing step without re-downloading.
# =============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
WORK_DIR="$REPO_ROOT/release-signed"
DOWNLOAD_DIR="$WORK_DIR/downloads"
SIGN_DIR="$WORK_DIR/work"

# Known artifact names (must match release.yml matrix artifact-name values)
ARTIFACT_NAMES=(
    mac-aarch64
    mac-x64
    win-x64
)

# The Macs a release is built for; each has a mac-<arch> artifact.
MAC_ARCHES=(aarch64 x64)

# =============================================================================
# Configuration
# =============================================================================

# macOS Signing Identity
MACOS_IDENTITY="Developer ID Application: DiffPlug LLC (LXW8WAGWYX)"
MACOS_TEAM_ID="LXW8WAGWYX"
APPLE_ID="edgar.twigg@gmail.com"

# Windows Signing (jsign with PIV)
JSIGN_ALIAS="AUTHENTICATION"
TSA_URL="http://ts.ssl.com"
# HTTP is acceptable for `ts.ssl.com` because RFC 3161 protects against MITM (also https is not available)

# GitHub repo
GITHUB_REPO="playbouncehouse/bouncehouse"

# The app's name in the bundles Tauri builds: productName in tauri.conf.json.
PRODUCT_NAME="Bounce House Browser"

# The file every installed app asks for: plugins.updater.endpoints in tauri.conf.json.
UPDATE_MANIFEST="desktop-latest.json"

# Stable filenames for release assets (update bundles only)
FNAME_WIN="BounceHouse-windows-x64-setup.exe"
FNAME_MAC_AARCH64="BounceHouse-macos-aarch64.tar.gz"
FNAME_MAC_X64="BounceHouse-macos-x64.tar.gz"
RELEASE_FNAMES=("$FNAME_MAC_AARCH64" "$FNAME_MAC_X64" "$FNAME_WIN")

# =============================================================================
# Helper Functions
# =============================================================================

log() { echo "[$(date '+%H:%M:%S')] $*"; }
error() { echo "[ERROR] $*" >&2; exit 1; }
warn() { echo "[WARN] $*" >&2; }

prompt_secret() {
    local varname="$1"
    local prompt="$2"
    if [[ -z "${!varname:-}" ]]; then
        read -rsp "$prompt: " "$varname"
        echo
        export "$varname"
    fi
}

# The updater key and its password, for preflight and for sign-updates, which
# resume and sign-updates reach without preflight.
prompt_updater_key() {
    prompt_secret_multiline TAURI_SIGNING_PRIVATE_KEY "Enter Tauri signing private key"
    # Set but empty is a key with no password.
    [[ -n "${TAURI_SIGNING_PRIVATE_KEY_PASSWORD+set}" ]] \
        || prompt_secret TAURI_SIGNING_PRIVATE_KEY_PASSWORD "Enter Tauri signing private key password"
}

prompt_secret_multiline() {
    local varname="$1"
    local prompt="$2"
    local sentinel="__EOF_${varname}__"
    if [[ -z "${!varname:-}" ]]; then
        cat >&2 <<EOF
$prompt
Paste the value, then finish with a line containing only: $sentinel
EOF

        local value=""
        local line=""
        while IFS= read -rs line; do
            if [[ "$line" == "$sentinel" ]]; then
                break
            fi
            value+="$line"$'\n'
        done

        if [[ -z "$value" ]]; then
            error "$varname was not provided"
        fi

        printf -v "$varname" '%s' "${value%$'\n'}"
        export "$varname"
    fi
}

check_command() {
    command -v "$1" &>/dev/null || error "Required command not found: $1. Install with: $2"
}

check_gh_attestation_support() {
    gh attestation verify --help &>/dev/null \
        || error "GitHub CLI does not support 'gh attestation verify'. Upgrade gh before signing release artifacts."
}

require_file() {
    local description="$1"
    local path="$2"

    [[ -f "$path" ]] || error "$description not found at expected path: $path"
    printf '%s\n' "$path"
}

require_directory() {
    local description="$1"
    local path="$2"

    [[ -d "$path" ]] || error "$description not found at expected path: $path"
    printf '%s\n' "$path"
}

require_single_find_match() {
    local description="$1"
    local root="$2"
    shift 2

    [[ -d "$root" ]] || error "$description search root not found: $root"

    local matches=()
    while IFS= read -r match; do
        [[ -n "$match" ]] && matches+=("$match")
    done < <(find "$root" "$@" -print | sort)

    if [[ "${#matches[@]}" -eq 1 ]]; then
        printf '%s\n' "${matches[0]}"
        return
    fi

    {
        echo "[ERROR] $description: expected exactly one match, found ${#matches[@]}"
        echo "Search root: $root"
        if [[ "${#matches[@]}" -gt 0 ]]; then
            echo "Matches:"
            printf '  %s\n' "${matches[@]}"
        fi
    } >&2
    exit 1
}

mac_fname() {
    case "$1" in
        aarch64) printf '%s\n' "$FNAME_MAC_AARCH64" ;;
        x64) printf '%s\n' "$FNAME_MAC_X64" ;;
        *) error "Unknown Mac architecture: $1" ;;
    esac
}

mac_app_path() {
    local arch="$1" triple
    case "$arch" in
        aarch64) triple=aarch64-apple-darwin ;;
        x64) triple=x86_64-apple-darwin ;;
        *) error "Unknown Mac architecture: $arch" ;;
    esac
    require_directory \
        "macOS app bundle ($arch)" \
        "$SIGN_DIR/mac-$arch/target/$triple/release/bundle/macos/$PRODUCT_NAME.app"
}

windows_release_dir() {
    printf '%s\n' "$SIGN_DIR/win-x64/target/x86_64-pc-windows-msvc/release"
}

windows_exe_path() {
    require_file \
        "Windows app executable" \
        "$(windows_release_dir)/bouncehouse.exe"
}

windows_installer_path() {
    local version="${1:-}"
    local pattern="${PRODUCT_NAME}_*_x64-setup.exe"
    if [[ -n "$version" ]]; then
        pattern="${PRODUCT_NAME}_${version}_x64-setup.exe"
    fi

    require_single_find_match \
        "Windows NSIS installer" \
        "$(windows_release_dir)/bundle/nsis" \
        -type f \
        -name "$pattern"
}

nsis_script_path() {
    require_file \
        "NSIS script" \
        "$(windows_release_dir)/nsis/x64/installer.nsi"
}

nsis_plugin_path() {
    require_file \
        "NSIS Tauri plugin" \
        "$(windows_release_dir)/nsis/x64/plugins/nsis_tauri_utils.dll"
}

artifact_downloaded() {
    local name="$1"
    [[ -f "$DOWNLOAD_DIR/.downloaded-$name" ]]
}

all_artifacts_downloaded() {
    for name in "${ARTIFACT_NAMES[@]}"; do
        artifact_downloaded "$name" || return 1
    done
    return 0
}

ensure_version() {
    local version="$1"
    local version_file="$WORK_DIR/.version"

    if [[ -f "$version_file" ]]; then
        local existing
        existing=$(cat "$version_file")
        if [[ "$existing" != "$version" ]]; then
            log "Version mismatch: found $existing, expected $version. Clearing release-signed/..."
            rm -rf "$WORK_DIR"
        fi
    fi

    mkdir -p "$WORK_DIR"
    echo "$version" > "$version_file"
}

validate_version() {
    [[ "$1" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] \
        || error "Expected a release version X.Y.Z, got: $1"
}

verify_cached_release() {
    local requested="${1:-}"
    [[ -f "$WORK_DIR/.version" ]] || error "No cached release. Run all first."
    local version
    version=$(cat "$WORK_DIR/.version")
    validate_version "$version"
    [[ -z "$requested" || "$requested" == "$version" ]] \
        || error "Cached release is $version, not $requested. Run all to start another version."
    check_command gh "brew install gh"
    check_gh_attestation_support
    local tag_sha
    tag_sha=$(resolve_tag_sha "v$version")
    verify_downloaded_artifacts "v$version" "$tag_sha"
    require_successful_release_run "v$version" "$tag_sha" >/dev/null
}

require_stage() {
    [[ -f "$SIGN_DIR/.completed-$1" ]] || error "Release stage '$1' has not completed. Re-run that stage first."
}

# Immutable releases lock assets and the tag at publication, so a published release
# cannot be repaired by re-uploading, and deleting it burns the tag name for good.
# Every command that ends in a release upload calls this before it spends anything.
require_unpublished_release() {
    local tag="v$1"
    local is_draft

    check_command gh "brew install gh && gh auth login"
    gh release view "$tag" --repo "$GITHUB_REPO" &>/dev/null || return 0

    is_draft=$(gh release view "$tag" --repo "$GITHUB_REPO" --json isDraft --jq '.isDraft')
    [[ "$is_draft" == "true" ]] \
        || error "Release $tag is already published; its assets cannot be replaced. Cut the next version instead — the tag cannot be reused."
}

invalidate_updates() {
    rm -f "$SIGN_DIR/.completed-sign-updates"
    rm -rf "$WORK_DIR/release-assets"
}

check_git_clean() {
    log "Checking git status..."

    if ! git -C "$REPO_ROOT" diff --quiet || ! git -C "$REPO_ROOT" diff --cached --quiet; then
        error "Local changes detected. Commit or stash changes before deploying."
    fi

    if [[ -n "$(git -C "$REPO_ROOT" ls-files --others --exclude-standard)" ]]; then
        error "Untracked files detected. Commit or remove them before deploying."
    fi

    local upstream
    upstream=$(git -C "$REPO_ROOT" rev-parse --abbrev-ref --symbolic-full-name "@{u}" 2>/dev/null) || true

    if [[ -n "$upstream" ]]; then
        local ahead
        ahead=$(git -C "$REPO_ROOT" rev-list --count "$upstream..HEAD")
        if [[ "$ahead" -gt 0 ]]; then
            error "You have $ahead unpushed commit(s). Push changes before deploying."
        fi
    else
        warn "No upstream branch set. Cannot verify commits are pushed."
    fi

    log "Git status clean."
}

# Uses every tool, secret and key the release needs, on nothing that matters, so
# a wrong one stops it here and not after a public tag and a long build.
preflight() {
    log "Checking tools, secrets and keys before anything is public..."

    check_command gh "brew install gh && gh auth login"
    check_command jsign "brew install jsign"
    check_command makensis "brew install makensis"
    check_command perl "Install Perl"
    check_command pnpm "Install pnpm with corepack: corepack enable pnpm"
    check_command xcrun "xcode-select --install"
    gh auth status &>/dev/null || error "GitHub CLI is not logged in. Run: gh auth login"
    check_gh_attestation_support
    pnpm --dir "$REPO_ROOT/app" exec tauri --version &>/dev/null \
        || error "Tauri CLI not found in workspace dependencies. Run: pnpm install --frozen-lockfile"
    security find-identity -v -p codesigning | grep "$MACOS_IDENTITY" >/dev/null \
        || error "Signing identity not found: $MACOS_IDENTITY"

    prompt_secret APPLE_SIGN_PASS "Enter Apple ID password (or app-specific password)"
    prompt_secret EV_SIGN_PIN "Enter PIV PIN for Windows signing"
    prompt_updater_key

    local dir
    dir=$(mktemp -d)
    echo "# preflight" > "$dir/check.ps1"

    log "  Updater key"
    TAURI_SIGNING_PRIVATE_KEY="$TAURI_SIGNING_PRIVATE_KEY" \
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$TAURI_SIGNING_PRIVATE_KEY_PASSWORD" \
        pnpm --dir "$REPO_ROOT/app" exec tauri signer sign --app-version 0.0.0 "$dir/check.ps1" >/dev/null \
        || error "The updater key or its password is wrong"
    node "$SCRIPT_DIR/release-check.mjs" bundle 0.0.0 "$dir/check.ps1" \
        || error "TAURI_SIGNING_PRIVATE_KEY is not the key in tauri.conf.json"

    log "  Apple password"
    xcrun notarytool history --apple-id "$APPLE_ID" --team-id "$MACOS_TEAM_ID" --password "$APPLE_SIGN_PASS" >/dev/null \
        || error "Apple refused the notarization login for $APPLE_ID"

    # One attempt: a PIV key locks after a few wrong PINs.
    log "  Security key (touch it if it blinks)"
    EV_SIGN_PIN="$EV_SIGN_PIN" jsign \
        --storetype PIV \
        --storepass env:EV_SIGN_PIN \
        --alias "$JSIGN_ALIAS" \
        --tsaurl "$TSA_URL" \
        --tsmode RFC3161 \
        "$dir/check.ps1" \
        || error "Could not sign with the security key. Check that it is plugged in, and the PIN before trying again."

    rm -rf "${dir:?}"
    log "Everything needed to sign works."
}

# Starts the build: tags this commit and pushes the tag, unless that is done.
ensure_tag() {
    local tag="$1" remote
    remote=$(git -C "$REPO_ROOT" ls-remote origin "refs/tags/$tag") || error "Could not read the tags on GitHub"

    if [[ -n "$remote" ]]; then
        git -C "$REPO_ROOT" fetch --quiet origin "refs/tags/$tag:refs/tags/$tag" \
            || error "Local tag $tag differs from GitHub's. Delete the local one: git tag -d $tag"
    elif ! git -C "$REPO_ROOT" rev-parse --quiet --verify "refs/tags/$tag" >/dev/null; then
        git -C "$REPO_ROOT" tag --no-sign "$tag"
    fi

    [[ "$(resolve_tag_sha "$tag")" == "$(git -C "$REPO_ROOT" rev-parse HEAD)" ]] \
        || error "Tag $tag is at another commit than this checkout"

    if [[ -z "$remote" ]]; then
        log "Pushing tag $tag, which starts the build..."
        git -C "$REPO_ROOT" push origin "refs/tags/$tag"
    fi
}

# Copies downloaded artifacts to $SIGN_DIR for mutation.
# Call this before any signing step to get a fresh working copy.
prepare_sign_dir() {
    log "Preparing working copies from downloaded artifacts..."
    rm -rf "$SIGN_DIR"
    mkdir -p "$SIGN_DIR"
    # Copy only the artifact directories (not marker files). `prepare_artifact`
    # invalidates the updater output itself, because it is also called on its
    # own to refresh one platform.
    for name in "${ARTIFACT_NAMES[@]}"; do
        prepare_artifact "$name"
    done
}

prepare_artifact() {
    local name="$1"
    [[ -d "$DOWNLOAD_DIR/$name" ]] || error "Missing downloaded artifact: $name"
    invalidate_updates
    case "$name" in
        mac-*)
            rm -f "$SIGN_DIR/.completed-sign-mac" "$SIGN_DIR/.completed-notarize" \
                "$SIGN_DIR/$FNAME_MAC_AARCH64" "$SIGN_DIR/$FNAME_MAC_X64" ;;
        win-x64)
            rm -f "$SIGN_DIR/.completed-sign-win" ;;
    esac
    mkdir -p "$SIGN_DIR"
    rm -rf "$SIGN_DIR/$name"
    cp -R "$DOWNLOAD_DIR/$name" "$SIGN_DIR/$name"
    node "$SCRIPT_DIR/release-artifact.mjs" restore "$SIGN_DIR/$name"
}

# The signed executable is not passed in: `patch-nsis-paths.pl` rewrites the
# .nsi's CI-runner paths to point at "$SIGN_DIR/win-x64", which is
# where `sign_windows` signed it in place.
rebuild_windows_installer() {
    local installer_path="$1"

    check_command makensis "Install NSIS: brew install makensis"

    local script_path
    script_path=$(nsis_script_path)

    local script_dir
    script_dir="$(cd "$(dirname "$script_path")" && pwd)"

    # The .nsi contains ~60 absolute Windows paths from the CI runner.
    # Replace them all with local artifact paths using the helper script.
    local artifact_dir
    artifact_dir="$(cd "$SIGN_DIR/win-x64" && pwd)"
    perl "$SCRIPT_DIR/patch-nsis-paths.pl" "$script_path" "$artifact_dir"

    # The plugin directory sits in the runner's tool cache, outside the
    # checkout tree, so point its `!addplugindir` at the copy CI uploaded.
    local plugin_path plugin_dir
    plugin_path=$(nsis_plugin_path)
    plugin_dir="$(cd "$(dirname "$plugin_path")" && pwd)"
    PLUGIN_DIR="$plugin_dir" perl -i -pe '
        $n += s/^!addplugindir "[^"]*\\NSIS-plugins\\[^"]*"(\r?)$/!addplugindir "$ENV{PLUGIN_DIR}"$1/;
        END { exit($n == 1 ? 0 : 1) }
    ' "$script_path" \
        || error "Expected one !addplugindir for the runner's NSIS-plugins cache in $script_path"

    local installer_name
    installer_name="$(basename "$installer_path")"

    OUTFILE="$installer_path" perl -i -pe 's/^!define OUTFILE .*?(\r?)$/!define OUTFILE "$ENV{OUTFILE}"$1/' "$script_path"

    rm -f "$installer_path"
    log "Rebuilding NSIS installer: $installer_name"
    (
        cd "$script_dir"
        makensis -NOCD "$(basename "$script_path")"
    )

    [[ -f "$installer_path" ]] \
        || error "NSIS rebuild did not produce expected installer: $installer_path"
    log "NSIS produced: $(basename "$installer_path")"
}

resolve_tag_sha() {
    local tag="$1"
    local tag_sha

    tag_sha=$(git -C "$REPO_ROOT" rev-list -n 1 "$tag^{commit}" 2>/dev/null) \
        || error "Tag $tag not found locally. Fetch tags or create it first."

    [[ -n "$tag_sha" ]] || error "Could not resolve commit for tag $tag"
    printf '%s\n' "$tag_sha"
}

find_release_run_id() {
    local tag="$1"
    local tag_sha="$2"

    gh run list \
        --repo "$GITHUB_REPO" \
        --workflow release.yml \
        --event push \
        --branch "$tag" \
        --commit "$tag_sha" \
        --limit 5 \
        --json databaseId,headSha \
        --jq "[.[] | select(.headSha == \"$tag_sha\")][0].databaseId // empty"
}

require_successful_release_run() {
    local tag="$1" tag_sha="$2" run_id conclusion
    run_id=$(find_release_run_id "$tag" "$tag_sha")
    [[ -n "$run_id" ]] || error "Could not find workflow run for tag $tag"
    conclusion=$(gh run view "$run_id" --repo "$GITHUB_REPO" --json conclusion --jq '.conclusion')
    [[ "$conclusion" == success ]] \
        || error "Workflow run $run_id has conclusion '$conclusion' (expected 'success'). Check: https://github.com/$GITHUB_REPO/actions/runs/$run_id"
    printf '%s\n' "$run_id"
}

check_sha256_manifest() {
    local artifact_dir="$1"
    local manifest_rel="$2"

    if command -v sha256sum &>/dev/null; then
        (cd "$artifact_dir" && sha256sum -c "$manifest_rel" >/dev/null)
    elif command -v shasum &>/dev/null; then
        (cd "$artifact_dir" && shasum -a 256 -c "$manifest_rel" >/dev/null)
    else
        error "Required command not found: sha256sum or shasum"
    fi
}

verify_downloaded_artifact() {
    local name="$1"
    local tag="$2"
    local tag_sha="$3"
    local artifact_dir="$DOWNLOAD_DIR/$name"

    [[ -d "$artifact_dir" ]] || error "$name: artifact directory not found at $artifact_dir"

    local manifest
    manifest=$(require_file "$name artifact manifest" "$artifact_dir/artifact-manifest.sha256")
    [[ -s "$manifest" ]] || error "$name: artifact-manifest.sha256 is empty"

    local manifest_rel="${manifest#"$artifact_dir"/}"
    [[ "$manifest_rel" != "$manifest" ]] || error "$name: could not resolve manifest path relative to artifact directory"

    check_command node "Install Node.js before signing"
    node "$SCRIPT_DIR/release-artifact.mjs" verify "$artifact_dir" \
        || error "$name: artifact inventory verification failed"
    [[ -f "$artifact_dir/artifact-executables.txt" ]] || error "$name: executable inventory is missing"

    local identity="https://github.com/$GITHUB_REPO/.github/workflows/release.yml@refs/tags/$tag"

    log "  $name: verifying artifact attestation"
    gh attestation verify "$manifest" \
        --repo "$GITHUB_REPO" \
        --cert-identity "$identity" \
        --cert-oidc-issuer "https://token.actions.githubusercontent.com" \
        --source-ref "refs/tags/$tag" \
        --source-digest "$tag_sha" >/dev/null \
        || error "$name: artifact manifest attestation failed"

    log "  $name: verifying artifact hashes"
    check_sha256_manifest "$artifact_dir" "$manifest_rel" \
        || error "$name: downloaded artifact hash verification failed"
}

verify_downloaded_artifacts() {
    local tag="$1"
    local tag_sha="$2"

    log "Verifying artifact attestations and hashes..."
    for name in "${ARTIFACT_NAMES[@]}"; do
        verify_downloaded_artifact "$name" "$tag" "$tag_sha"
    done
}

# =============================================================================
# Download CI Artifacts (per-artifact caching)
# =============================================================================

# Downloads artifacts individually, skipping any already cached.
# Artifacts are stored in $DOWNLOAD_DIR and NEVER modified after download.
download_artifacts_from_run() {
    local run_id="$1"
    local tag="$2"
    local tag_sha="$3"

    mkdir -p "$DOWNLOAD_DIR"

    for name in "${ARTIFACT_NAMES[@]}"; do
        if artifact_downloaded "$name"; then
            log "  $name: already downloaded, verifying"
            verify_downloaded_artifact "$name" "$tag" "$tag_sha"
            continue
        fi

        log "  $name: downloading..."
        rm -rf "$DOWNLOAD_DIR/$name"
        if gh run download "$run_id" \
            --repo "$GITHUB_REPO" \
            --name "$name" \
            --dir "$DOWNLOAD_DIR/$name"; then
            verify_downloaded_artifact "$name" "$tag" "$tag_sha"
            touch "$DOWNLOAD_DIR/.downloaded-$name"
            log "  $name: done"
        else
            rm -rf "$DOWNLOAD_DIR/$name"
            warn "  $name: download failed (will retry on next run)"
        fi
    done

    if all_artifacts_downloaded; then
        log "All artifacts downloaded to $DOWNLOAD_DIR"
    else
        error "Some artifacts failed to download. Re-run to retry."
    fi
}

download_artifacts() {
    local version="$1"
    local tag="v$version"

    local tag_sha
    tag_sha=$(resolve_tag_sha "$tag")

    log "Finding workflow run for tag $tag ($tag_sha)..."

    check_command gh "brew install gh && gh auth login"
    check_gh_attestation_support

    local run_id=""
    local attempts=0
    local max_attempts=60  # 5 minutes of retries

    while [[ -z "$run_id" ]] && [[ $attempts -lt $max_attempts ]]; do
        run_id=$(find_release_run_id "$tag" "$tag_sha")

        if [[ -z "$run_id" ]]; then
            attempts=$((attempts + 1))
            log "Workflow not found yet, waiting... (attempt $attempts/$max_attempts)"
            sleep 5
        fi
    done

    [[ -z "$run_id" ]] && error "Could not find workflow run for tag $tag"

    log "Found workflow run: $run_id"
    log "Waiting for workflow to complete (this may take several minutes)..."

    gh run watch "$run_id" --repo "$GITHUB_REPO" --exit-status \
        || error "Workflow failed. Check: https://github.com/$GITHUB_REPO/actions/runs/$run_id"

    log "Workflow completed successfully!"
    log "Downloading artifacts..."
    download_artifacts_from_run "$run_id" "$tag" "$tag_sha"
}

resume_download() {
    local version="$1"
    local tag="v$version"

    local tag_sha
    tag_sha=$(resolve_tag_sha "$tag")

    log "Finding completed workflow run for tag $tag ($tag_sha)..."

    check_command gh "brew install gh && gh auth login"
    check_gh_attestation_support

    local run_id
    run_id=$(require_successful_release_run "$tag" "$tag_sha")

    log "Found completed workflow run: $run_id"
    log "Downloading artifacts..."
    download_artifacts_from_run "$run_id" "$tag" "$tag_sha"
}

# =============================================================================
# Sign macOS App Bundles
# =============================================================================

sign_macos_app() {
    local app_path="$1"
    local arch_label="$2"

    log "Signing macOS app ($arch_label): $app_path"

    [[ -d "$app_path" ]] || error "macOS app not found at $app_path"

    # Verify signing identity is available
    security find-identity -v -p codesigning | grep -q "$MACOS_IDENTITY" \
        || error "Signing identity not found: $MACOS_IDENTITY"

    # Sign every nested Mach-O first: --deep doesn't reliably reach into
    # Resources, and notarization refuses one without our team's signature.
    # Today the app has only its main executable.
    log "Signing nested binaries..."
    local nested=("$app_path/Contents/MacOS")
    [[ -d "$app_path/Contents/Frameworks" ]] && nested+=("$app_path/Contents/Frameworks")
    [[ -d "$app_path/Contents/Resources" ]] && nested+=("$app_path/Contents/Resources")
    find "${nested[@]}" -type f | while read -r binary; do
        case "$(file -b "$binary")" in
            *Mach-O*) ;;
            *) continue ;;
        esac
        log "  Signing: ${binary#"$app_path/"}"
        codesign --force --sign "$MACOS_IDENTITY" \
            --options runtime \
            --timestamp \
            "$binary"
    done

    # Sign the outer .app bundle after nested code. It alone may use the
    # camera, which reads a child's card.
    codesign --force --sign "$MACOS_IDENTITY" \
        --options runtime \
        --timestamp \
        --entitlements "$REPO_ROOT/app/src-tauri/Entitlements.plist" \
        "$app_path"

    codesign --verify --deep --strict --verbose=2 "$app_path" \
        || error "Signature verification failed for $app_path"

    log "macOS signing complete ($arch_label)"
}

sign_macos() {
    log "Starting macOS code signing..."

    invalidate_updates
    rm -f "$SIGN_DIR/.completed-sign-mac" "$SIGN_DIR/.completed-notarize" \
        "$SIGN_DIR/$FNAME_MAC_AARCH64" "$SIGN_DIR/$FNAME_MAC_X64"

    local arch app
    for arch in "${MAC_ARCHES[@]}"; do
        app=$(mac_app_path "$arch")
        sign_macos_app "$app" "$arch"
    done
    touch "$SIGN_DIR/.completed-sign-mac"

    log "All macOS signing complete"
}

# =============================================================================
# Notarize macOS Apps
# =============================================================================

notarize_macos_app() {
    local app_path="$1"
    local arch_label="$2"

    log "Notarizing macOS app ($arch_label)..."

    local zip_path="$SIGN_DIR/notarize-${arch_label}.zip"

    ditto -c -k --keepParent "$app_path" "$zip_path"

    xcrun notarytool submit "$zip_path" \
        --apple-id "$APPLE_ID" \
        --team-id "$MACOS_TEAM_ID" \
        --password "$APPLE_SIGN_PASS" \
        --wait \
        --timeout 30m

    rm -f "$zip_path"

    xcrun stapler staple "$app_path"
    xcrun stapler validate "$app_path" \
        || warn "Stapler validation warning for $arch_label (may still work)"

    log "Notarization complete ($arch_label)"
}

# Re-packages a signed and notarized app into the .tar.gz that ships.
package_macos_app() {
    local app_path="$1" fname="$2"

    log "Creating $fname..."
    # COPYFILE_DISABLE=1 stops macOS's tar from writing ._* AppleDouble
    # sidecar files (resource-fork metadata) into the archive. Without
    # this the Tauri updater's extraction fails with
    # `failed to unpack ._<app>`.
    COPYFILE_DISABLE=1 tar -czf "$SIGN_DIR/$fname" -C "$(dirname "$app_path")" "$(basename "$app_path")"

    # Defense in depth: if any ._* slipped in anyway, fail loudly here
    # rather than shipping a tarball the updater can't unpack.
    if tar -tzf "$SIGN_DIR/$fname" | grep -E '(^|/)\._' >/dev/null; then
        error "$fname contains AppleDouble (._*) entries — macOS metadata leaked into the archive"
    fi
}

notarize_macos() {
    log "Starting macOS notarization..."

    require_stage sign-mac
    invalidate_updates
    rm -f "$SIGN_DIR/.completed-notarize" "$SIGN_DIR/$FNAME_MAC_AARCH64" "$SIGN_DIR/$FNAME_MAC_X64"

    check_command xcrun "xcode-select --install"
    prompt_secret APPLE_SIGN_PASS "Enter Apple ID password (or app-specific password)"

    local arch app
    for arch in "${MAC_ARCHES[@]}"; do
        app=$(mac_app_path "$arch")
        notarize_macos_app "$app" "$arch"
        package_macos_app "$app" "$(mac_fname "$arch")"
    done

    touch "$SIGN_DIR/.completed-notarize"

    log "All macOS notarization and packaging complete"
}

# =============================================================================
# Sign Windows Executable
# =============================================================================

sign_windows() {
    local version="${1:-}"

    log "Starting Windows code signing..."

    invalidate_updates
    rm -f "$SIGN_DIR/.completed-sign-win"

    check_command jsign "brew install jsign"
    prompt_secret EV_SIGN_PIN "Enter PIV PIN for Windows signing"

    local exe_path
    exe_path=$(windows_exe_path)

    # Jsign resolves env:NAME itself; the PIV PIN never appears in argv.
    log "Signing inner executable: $exe_path"
    EV_SIGN_PIN="$EV_SIGN_PIN" jsign \
        --storetype PIV \
        --storepass env:EV_SIGN_PIN \
        --alias "$JSIGN_ALIAS" \
        --tsaurl "$TSA_URL" \
        --tsmode RFC3161 \
        "$exe_path"

    local installer_path
    installer_path=$(windows_installer_path "$version")

    rebuild_windows_installer "$installer_path"
    log "Signing installer: $installer_path"
    EV_SIGN_PIN="$EV_SIGN_PIN" jsign \
        --storetype PIV \
        --storepass env:EV_SIGN_PIN \
        --alias "$JSIGN_ALIAS" \
        --tsaurl "$TSA_URL" \
        --tsmode RFC3161 \
        "$installer_path"
    touch "$SIGN_DIR/.completed-sign-win"

    log "Windows signing complete"
}

# =============================================================================
# Sign Update Bundles (Tauri Layer)
# =============================================================================

sign_updates() {
    local version="$1"

    log "Signing update bundles with Tauri key..."

    require_stage notarize
    require_stage sign-win
    invalidate_updates

    check_command pnpm "Install pnpm with corepack: corepack enable pnpm"
    pnpm --dir "$REPO_ROOT/app" exec tauri --version &>/dev/null \
        || error "Tauri CLI not found in workspace dependencies. Run 'pnpm install --frozen-lockfile' before signing updates."

    prompt_updater_key

    local release_dir="$WORK_DIR/release-assets"
    rm -rf "$release_dir"
    mkdir -p "$release_dir"

    # Collect update bundles with stable filenames.
    # macOS .tar.gz (created by the notarize step from the signed+notarized .app)
    local arch fname
    for arch in "${MAC_ARCHES[@]}"; do
        fname=$(mac_fname "$arch")
        [[ -f "$SIGN_DIR/$fname" ]] || error "macOS update bundle not found at $SIGN_DIR/$fname. Run signing and notarization first."
        cp "$SIGN_DIR/$fname" "$release_dir/"
    done

    # Windows NSIS installer, which is itself the update bundle.
    local signed_setup
    signed_setup=$(windows_installer_path "$version")
    cp "$signed_setup" "$release_dir/$FNAME_WIN"

    for fname in "${RELEASE_FNAMES[@]}"; do
        log "Tauri-signing: $fname"
        # The key goes in the environment and NOT on argv, which is
        # world-readable through `ps` for the life of the process.
        # --app-version binds the signature to this version, which
        # requireSignedVersion in tauri.conf.json checks.
        TAURI_SIGNING_PRIVATE_KEY="$TAURI_SIGNING_PRIVATE_KEY" \
        TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$TAURI_SIGNING_PRIVATE_KEY_PASSWORD" \
            pnpm --dir "$REPO_ROOT/app" exec tauri signer sign \
                --app-version "$version" \
                "$release_dir/$fname"
        # A release signed by any other key would install nowhere, and a
        # published release can't be repaired.
        node "$SCRIPT_DIR/release-check.mjs" bundle "$version" "$release_dir/$fname" \
            || error "Installed apps would refuse $fname"
    done

    local base_url="https://github.com/$GITHUB_REPO/releases/download/v$version"
    local pub_date
    pub_date=$(date -u '+%Y-%m-%dT%H:%M:%SZ')

    local sig_mac_aarch64 sig_mac_x64 sig_win
    sig_mac_aarch64=$(cat "$release_dir/$FNAME_MAC_AARCH64.sig")
    sig_mac_x64=$(cat "$release_dir/$FNAME_MAC_X64.sig")
    sig_win=$(cat "$release_dir/$FNAME_WIN.sig")
    rm "${release_dir:?}/"*.sig

    [[ -n "$sig_mac_aarch64" ]] || error "Missing Tauri signature for $FNAME_MAC_AARCH64"
    [[ -n "$sig_mac_x64" ]] || error "Missing Tauri signature for $FNAME_MAC_X64"
    [[ -n "$sig_win" ]] || error "Missing Tauri signature for $FNAME_WIN"

    local manifest="$WORK_DIR/$UPDATE_MANIFEST"
    cat > "$manifest" <<JSON
{
  "version": "$version",
  "notes": "See https://github.com/$GITHUB_REPO/releases/tag/v$version",
  "pub_date": "$pub_date",
  "platforms": {
    "darwin-aarch64": {
      "url": "$base_url/$FNAME_MAC_AARCH64",
      "signature": "$sig_mac_aarch64"
    },
    "darwin-x86_64": {
      "url": "$base_url/$FNAME_MAC_X64",
      "signature": "$sig_mac_x64"
    },
    "windows-x86_64": {
      "url": "$base_url/$FNAME_WIN",
      "signature": "$sig_win"
    }
  }
}
JSON

    touch "$SIGN_DIR/.completed-sign-updates"

    log "Update manifest written to $manifest"

    log "Update bundle signing complete"
}

# =============================================================================
# Create GitHub Release
# =============================================================================

create_release() {
    local version="$1"
    local tag="v$version"
    local release_dir="$WORK_DIR/release-assets"
    local release_assets=(
        "$release_dir/$FNAME_MAC_AARCH64"
        "$release_dir/$FNAME_MAC_X64"
        "$release_dir/$FNAME_WIN"
    )

    log "Creating GitHub Release $tag..."

    check_command gh "brew install gh && gh auth login"
    require_stage sign-updates

    [[ -d "$release_dir" ]] || error "Release assets not found at $release_dir. Run signing steps first."
    for asset in "${release_assets[@]}"; do
        [[ -f "$asset" && ! -L "$asset" ]] || error "Release asset missing or symlinked: $asset. Run sign-updates first."
    done

    local unexpected_assets=()
    while IFS= read -r asset; do
        [[ -n "$asset" ]] && unexpected_assets+=("$asset")
    done < <(find "$release_dir" -mindepth 1 \
        ! -path "$release_dir/$FNAME_MAC_AARCH64" \
        ! -path "$release_dir/$FNAME_MAC_X64" \
        ! -path "$release_dir/$FNAME_WIN" \
        -print | sort)

    if [[ "${#unexpected_assets[@]}" -gt 0 ]]; then
        {
            echo "[ERROR] Release asset directory contains unexpected files:"
            printf '  %s\n' "${unexpected_assets[@]}"
        } >&2
        exit 1
    fi

    [[ -f "$WORK_DIR/$UPDATE_MANIFEST" ]] || error "Update manifest not found at $WORK_DIR/$UPDATE_MANIFEST. Run sign-updates first."

    # Extract changelog for this version
    local notes_file="$WORK_DIR/release-notes.md"
    if [[ -f "$REPO_ROOT/CHANGELOG.md" ]]; then
        # Extract section between [X.Y.Z] and the next ## heading.
        # Match the version literally and preserve the last line at EOF.
        awk -v heading="## [$version]" '
            /^## / { if (found) exit; found = ($0 == heading || index($0, heading " ") == 1); next }
            found { print }
        ' "$REPO_ROOT/CHANGELOG.md" \
            | sed '/./,$!d' > "$notes_file"
    fi

    if [[ ! -s "$notes_file" ]]; then
        echo "Release $tag" > "$notes_file"
    fi

    if gh release view "$tag" --repo "$GITHUB_REPO" &>/dev/null; then
        require_unpublished_release "$version"

        local existing_assets
        existing_assets=$(gh release view "$tag" --repo "$GITHUB_REPO" --json assets --jq '.assets[].name')
        while IFS= read -r asset; do
            case "$asset" in
                ""|"$FNAME_MAC_AARCH64"|"$FNAME_MAC_X64"|"$FNAME_WIN") ;;
                *) error "Existing release contains unexpected asset: $asset. Remove it before retrying." ;;
            esac
        done <<< "$existing_assets"
        log "Draft release $tag already exists — updating assets..."
        gh release upload "$tag" \
            --repo "$GITHUB_REPO" \
            --clobber \
            "${release_assets[@]}"
        gh release edit "$tag" \
            --repo "$GITHUB_REPO" \
            --title "$tag" \
            --tag "$tag" \
            --verify-tag \
            --draft=false \
            --notes-file "$notes_file"
    else
        # `gh release create` with assets uploads them to a draft and publishes only
        # once every upload succeeds, deleting the draft if one fails — so a release
        # never becomes immutable with a partial asset set.
        gh release create "$tag" \
            --repo "$GITHUB_REPO" \
            --title "$tag" \
            --verify-tag \
            --notes-file "$notes_file" \
            "${release_assets[@]}"
    fi

    rm -f "$notes_file"

    log "GitHub Release created: https://github.com/$GITHUB_REPO/releases/tag/$tag"

    # Only now, so a manifest in the checkout never names a release that isn't
    # published, and an unfinished run leaves the checkout clean.
    mkdir -p "$REPO_ROOT/server/public"
    cp "$WORK_DIR/$UPDATE_MANIFEST" "$REPO_ROOT/server/public/$UPDATE_MANIFEST"
    log "Wrote server/public/$UPDATE_MANIFEST. Installed apps see the release once that is merged and the server is deployed from main."
}

# =============================================================================
# Main Entry Point
# =============================================================================

usage() {
    cat <<EOF
Usage: $(basename "$0") COMMAND [OPTIONS]

Commands:
    all VERSION         Full pipeline: check keys, tag, wait for CI, sign, release
    resume VERSION      Resume: download completed CI artifacts, sign, release
    sign-mac            Re-sign macOS app bundles
    notarize            Re-notarize macOS apps
    sign-win VERSION    Re-sign Windows executable and installer
    sign-updates VER    Re-generate Tauri update signatures and manifest from existing signed work
    release VERSION     Re-create GitHub Release from existing signed assets

Environment Variables:
    APPLE_SIGN_PASS     Apple ID password (or app-specific password)
    EV_SIGN_PIN         PIV PIN for Windows code signing
    TAURI_SIGNING_PRIVATE_KEY           Tauri update signing key
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD  Its password (empty if it has none)

Examples:
    $(basename "$0") all 0.1.0       # Full pipeline
    $(basename "$0") resume 0.1.0    # Resume after CI completed
    $(basename "$0") sign-mac        # Re-sign macOS only
    $(basename "$0") sign-win 0.1.0  # Re-sign Windows only
    $(basename "$0") sign-updates 0.1.0 # Re-sign update bundles only
    $(basename "$0") release 0.1.0   # Re-create GitHub Release
EOF
}

main() {
    local cmd="${1:-}"

    if [[ -z "$cmd" ]]; then
        usage
        exit 1
    fi

    case "$cmd" in
        -h|--help|help)
            usage
            exit 0
            ;;
        all)
            local version="${2:-}"
            [[ -z "$version" ]] && error "Usage: $(basename "$0") all <version>"

            validate_version "$version"
            check_git_clean
            check_command node "Install Node.js before releasing"
            node "$SCRIPT_DIR/release-check.mjs" tag "v$version" || error "This checkout can't be released as v$version"
            require_unpublished_release "$version"
            preflight
            ensure_version "$version"
            ensure_tag "v$version"
            download_artifacts "$version"
            prepare_sign_dir
            sign_macos
            notarize_macos
            sign_windows "$version"
            sign_updates "$version"
            create_release "$version"
            ;;
        resume)
            local version="${2:-}"
            [[ -z "$version" ]] && error "Usage: $(basename "$0") resume <version>"

            validate_version "$version"
            require_unpublished_release "$version"
            [[ -f "$WORK_DIR/.version" ]] || error "No cached release. Run all first."
            [[ "$(cat "$WORK_DIR/.version")" == "$version" ]] || error "Cached release version differs. Run all to start another version."
            resume_download "$version"
            prepare_sign_dir
            sign_macos
            notarize_macos
            sign_windows "$version"
            sign_updates "$version"
            create_release "$version"
            ;;
        sign-mac)
            verify_cached_release
            local arch
            for arch in "${MAC_ARCHES[@]}"; do prepare_artifact "mac-$arch"; done
            sign_macos
            ;;
        notarize)
            verify_cached_release
            notarize_macos
            ;;
        sign-win)
            local version="${2:-}"
            [[ -z "$version" ]] && error "Usage: $(basename "$0") sign-win <version>"
            validate_version "$version"
            verify_cached_release "$version"
            prepare_artifact win-x64
            sign_windows "$version"
            ;;
        sign-updates)
            local version="${2:-}"
            [[ -z "$version" ]] && error "Usage: $(basename "$0") sign-updates <version>"
            validate_version "$version"
            verify_cached_release "$version"
            [[ -d "$SIGN_DIR" ]] || error "Signed work directory not found at $SIGN_DIR. Run all/resume first."
            sign_updates "$version"
            ;;
        release)
            local version="${2:-}"
            [[ -z "$version" ]] && error "Usage: $(basename "$0") release <version>"
            validate_version "$version"
            verify_cached_release "$version"
            create_release "$version"
            ;;
        *)
            error "Unknown command: $cmd. Use --help for usage."
            ;;
    esac

    log "Done!"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
    main "$@"
fi
