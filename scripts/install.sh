#!/usr/bin/env bash
set -euo pipefail

APP=pendix
RELEASES_URL=${PENDIX_RELEASES_URL:-https://api.pendix.dev/releases/latest}
RELEASE_BASE_URL=${PENDIX_RELEASE_BASE_URL:-}
INSTALL_DIR=${PENDIX_INSTALL_DIR:-$HOME/.pendix/bin}
VERSION=${PENDIX_VERSION:-}
NO_MODIFY_PATH=false

RED='\033[0;31m'
MUTED='\033[0;2m'
NC='\033[0m'

usage() {
    cat <<EOF
Pendix installer

Usage: install.sh [options]

Options:
    -h, --help              Show this help
    -v, --version <version> Install a specific version, for example 1.2.3
        --no-modify-path    Do not add Pendix to your shell PATH

Environment:
    PENDIX_VERSION             Version to install when --version is not passed
    PENDIX_RELEASE_BASE_URL    Release asset directory or URL, used by tests and mirrors
    PENDIX_INSTALL_DIR         Install directory, defaults to ~/.pendix/bin
    PENDIX_RELEASES_URL        Latest release endpoint
EOF
}

fail() {
    printf '%sError: %s%s\n' "$RED" "$*" "$NC" >&2
    exit 1
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        -h|--help)
            usage
            exit 0
            ;;
        -v|--version)
            [ "$#" -ge 2 ] || fail "--version requires a version argument"
            VERSION=$2
            shift 2
            ;;
        --no-modify-path)
            NO_MODIFY_PATH=true
            shift
            ;;
        *)
            fail "unknown option: $1"
            ;;
    esac
done

case "$(uname -s)" in
    Darwin*) os=darwin ;;
    Linux*) os=linux ;;
    *) fail "unsupported operating system: $(uname -s). Use scripts/install.ps1 on Windows." ;;
esac

case "$(uname -m)" in
    arm64|aarch64) arch=arm64 ;;
    x86_64|amd64) arch=x64 ;;
    *) fail "unsupported CPU architecture: $(uname -m)" ;;
esac

case "$os-$arch" in
    darwin-arm64|darwin-x64|linux-x64|linux-arm64) target="$os-$arch" ;;
    *) fail "unsupported platform: $os-$arch" ;;
esac

command -v curl >/dev/null 2>&1 || fail "curl is required"
if [ "$os" = "linux" ]; then
    command -v tar >/dev/null 2>&1 || fail "tar is required"
    extension=tar.gz
else
    command -v unzip >/dev/null 2>&1 || fail "unzip is required"
    extension=zip
fi

if [ -z "$VERSION" ]; then
    latest=$(curl -fsSL --retry 3 --connect-timeout 10 "$RELEASES_URL" 2>/dev/null || true)
    VERSION=$(printf '%s' "$latest" | sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
    [ -n "$VERSION" ] || fail "could not read the latest Pendix version from $RELEASES_URL. Pass --version <version>."
fi
VERSION=${VERSION#v}

if [ -n "$RELEASE_BASE_URL" ]; then
    release_base=${RELEASE_BASE_URL%/}
    case "$release_base" in
        http://*|https://*|file://*) ;;
        *) release_base="file://$release_base" ;;
    esac
else
    release_base="https://github.com/Joseph-Brendan/pendix/releases/download/v$VERSION"
fi

archive="$APP-$target.$extension"
tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/pendix-install.XXXXXX")
trap 'rm -rf "$tmp_dir"' EXIT

printf '%sInstalling Pendix %s for %s%s\n' "$MUTED" "$VERSION" "$target" "$NC"
curl -fsSL --retry 3 --connect-timeout 10 "$release_base/$archive" -o "$tmp_dir/$archive" ||
    fail "could not download $release_base/$archive"
curl -fsSL --retry 3 --connect-timeout 10 "$release_base/SHA256SUMS" -o "$tmp_dir/SHA256SUMS" ||
    fail "could not download checksums from $release_base/SHA256SUMS"

expected=$(awk -v name="$archive" '{ file=$2; sub(/^\*/, "", file); if (file == name) { print $1; exit } }' "$tmp_dir/SHA256SUMS")
[ -n "$expected" ] || fail "SHA256SUMS does not contain $archive"

if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum "$tmp_dir/$archive" | awk '{print $1}')
else
    actual=$(shasum -a 256 "$tmp_dir/$archive" | awk '{print $1}')
fi

if [ "$expected" != "$actual" ]; then
    fail "Checksum mismatch for $archive. Expected $expected but got $actual. Nothing was installed."
fi

mkdir -p "$tmp_dir/unpacked"
if [ "$extension" = "tar.gz" ]; then
    tar -xzf "$tmp_dir/$archive" -C "$tmp_dir/unpacked"
else
    unzip -q "$tmp_dir/$archive" -d "$tmp_dir/unpacked"
fi

binary=$(find "$tmp_dir/unpacked" -type f -name "$APP" -perm -u+x | head -n 1)
[ -n "$binary" ] || binary=$(find "$tmp_dir/unpacked" -type f -name "$APP" | head -n 1)
[ -n "$binary" ] || fail "the release archive did not contain a Pendix binary"

mkdir -p "$INSTALL_DIR"
if command -v install >/dev/null 2>&1; then
    install -m 755 "$binary" "$INSTALL_DIR/$APP"
else
    cp "$binary" "$INSTALL_DIR/$APP"
    chmod 755 "$INSTALL_DIR/$APP"
fi

add_to_path() {
    [ "$NO_MODIFY_PATH" = "true" ] && return
    local shell_name config line
    shell_name=$(basename "${SHELL:-sh}")
    case "$shell_name" in
        fish)
            config="$HOME/.config/fish/config.fish"
            line="fish_add_path \"$INSTALL_DIR\""
            ;;
        zsh)
            config="${ZDOTDIR:-$HOME}/.zshrc"
            line="export PATH=\"$INSTALL_DIR:\$PATH\""
            ;;
        bash)
            config="$HOME/.bashrc"
            line="export PATH=\"$INSTALL_DIR:\$PATH\""
            ;;
        *)
            config="$HOME/.profile"
            line="export PATH=\"$INSTALL_DIR:\$PATH\""
            ;;
    esac

    if [ -f "$config" ] && grep -Fq "$INSTALL_DIR" "$config"; then
        return
    fi
    mkdir -p "$(dirname "$config")"
    {
        if [ -s "$config" ]; then printf '\n'; fi
        printf '# pendix\n%s\n' "$line"
    } >>"$config"
    printf '%sAdded %s to PATH in %s%s\n' "$MUTED" "$INSTALL_DIR" "$config" "$NC"
}

add_to_path

if [ -n "${GITHUB_ACTIONS:-}" ] && [ "$GITHUB_ACTIONS" = "true" ] && [ -n "${GITHUB_PATH:-}" ]; then
    printf '%s\n' "$INSTALL_DIR" >>"$GITHUB_PATH"
fi

printf '\n%sPendix %s is installed.%s\n' "$MUTED" "$VERSION" "$NC"
printf 'Type pendix to start\n'
