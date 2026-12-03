#!/usr/bin/env bash
set -euo pipefail

APP=pendix
RELEASES_URL=${PENDIX_RELEASES_URL:-https://api.pendix.dev/releases/latest}
GITHUB_RELEASES_URL=${PENDIX_GITHUB_RELEASES_URL:-https://api.github.com/repos/Joseph-Brendan/pendix/releases}
RELEASE_BASE_URL=${PENDIX_RELEASE_BASE_URL:-}
INSTALL_DIR=${PENDIX_INSTALL_DIR:-$HOME/.pendix/bin}
VERSION=${PENDIX_VERSION:-}
NO_MODIFY_PATH=false

RED=''
RED_NC=''
MUTED=''
MUTED_NC=''
if [ -z "${NO_COLOR+x}" ] && [ "${TERM:-}" != "dumb" ]; then
    if [ -t 1 ]; then
        MUTED=$(printf '\033[0;2m')
        MUTED_NC=$(printf '\033[0m')
    fi
    if [ -t 2 ]; then
        RED=$(printf '\033[0;31m')
        RED_NC=$(printf '\033[0m')
    fi
fi

usage() {
    cat <<EOF
Pendix installer

Usage: install.sh [version] [options]

Options:
    -h, --help              Show this help
    -v, --version <version> Install a specific version, for example 1.2.3
        --no-modify-path    Do not add Pendix to your shell PATH

Environment:
    PENDIX_VERSION             Version to install when no version argument is passed
    PENDIX_RELEASE_BASE_URL    Release asset directory or URL, used by tests and mirrors
    PENDIX_INSTALL_DIR         Install directory, defaults to ~/.pendix/bin
    PENDIX_RELEASES_URL        Latest release endpoint
    PENDIX_GITHUB_RELEASES_URL GitHub Releases API fallback endpoint
    NO_COLOR                   Disable terminal colours when set
EOF
}

fail() {
    printf '%sError: %s%s\n' "$RED" "$*" "$RED_NC" >&2
    exit 1
}

resolve_github_release() {
    awk '
        function flush_value() {
            if (await_val && val_buf != "") {
                if (current_key == "draft") draft = val_buf
                else if (current_key == "prerelease") prerelease = val_buf
            }
            await_val = 0
            current_key = ""
            val_buf = ""
        }
        {
            n = length($0)
            for (i = 1; i <= n; i++) {
                c = substr($0, i, 1)
                if (in_str) {
                    if (esc) {
                        if (collect_str) str_buf = str_buf c
                        esc = 0
                    } else if (c == "\\") {
                        esc = 1
                    } else if (c == "\"") {
                        in_str = 0
                        if (obj_depth == 1 && arr_depth == 1) {
                            if (await_val) {
                                if (current_key == "tag_name") tag = str_buf
                                await_val = 0
                                current_key = ""
                            } else {
                                current_key = str_buf
                            }
                        }
                        str_buf = ""
                        collect_str = 0
                    } else if (collect_str) {
                        str_buf = str_buf c
                    }
                    continue
                }
                if (c == "\"") {
                    in_str = 1
                    esc = 0
                    str_buf = ""
                    collect_str = (obj_depth == 1 && arr_depth == 1 && (!await_val || current_key == "tag_name"))
                } else if (c == "[") {
                    if (obj_depth == 1 && arr_depth == 1 && await_val) flush_value()
                    arr_depth++
                } else if (c == "]") {
                    arr_depth--
                } else if (c == "{") {
                    if (obj_depth == 0 && arr_depth == 1) {
                        tag = ""
                        draft = ""
                        prerelease = ""
                        current_key = ""
                        await_val = 0
                        val_buf = ""
                    } else if (obj_depth == 1 && arr_depth == 1 && await_val) {
                        flush_value()
                    }
                    obj_depth++
                } else if (c == "}") {
                    if (obj_depth == 1 && arr_depth == 1) {
                        flush_value()
                        if (tag != "" && draft != "true") {
                            if (prerelease != "true") {
                                if (stable == "") stable = tag
                            } else {
                                if (pre == "") pre = tag
                            }
                        }
                    }
                    obj_depth--
                } else if (obj_depth == 1 && arr_depth == 1) {
                    if (c == ":") {
                        await_val = 1
                        val_buf = ""
                    } else if (c == ",") {
                        flush_value()
                    } else if (await_val && c != " " && c != "\t" && c != "\r" && c != "\n") {
                        val_buf = val_buf c
                    }
                }
            }
        }
        END {
            if (stable != "") print "stable " stable
            else if (pre != "") print "prerelease " pre
        }
    '
}

VERSION_ARG_SET=false
while [ "$#" -gt 0 ]; do
    case "$1" in
        -h|--help)
            usage
            exit 0
            ;;
        -v|--version)
            [ "$#" -ge 2 ] || fail "--version requires a version argument"
            VERSION=$2
            VERSION_ARG_SET=true
            shift 2
            ;;
        --no-modify-path)
            NO_MODIFY_PATH=true
            shift
            ;;
        --)
            shift
            if [ "$#" -gt 0 ] && [ "$VERSION_ARG_SET" = "false" ]; then
                VERSION=$1
                VERSION_ARG_SET=true
                shift
            fi
            ;;
        -*)
            fail "unknown option: $1"
            ;;
        *)
            if [ "$VERSION_ARG_SET" = "false" ]; then
                VERSION=$1
                VERSION_ARG_SET=true
                shift
            else
                fail "unexpected argument: $1"
            fi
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
    latest=$(curl -fsSL --retry 2 --connect-timeout 5 --max-time 10 "$RELEASES_URL" 2>/dev/null || true)
    VERSION=$(printf '%s\n' "$latest" | sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1 || true)
    if [ -z "$VERSION" ]; then
        gh_releases=$(curl -fsSL --retry 2 --connect-timeout 5 --max-time 15 \
            -H "Accept: application/vnd.github+json" \
            -H "User-Agent: pendix-installer" \
            "$GITHUB_RELEASES_URL" 2>/dev/null || true)
        resolved=$(printf '%s\n' "$gh_releases" | resolve_github_release)
        release_kind=${resolved%% *}
        if [ "$resolved" != "$release_kind" ]; then
            VERSION=${resolved#* }
        fi
        VERSION=${VERSION#v}
        [ -n "$VERSION" ] || fail "could not read the latest Pendix version from $RELEASES_URL or $GITHUB_RELEASES_URL. Pass --version <version>."
        if [ "$release_kind" = "prerelease" ]; then
            printf '%sNo stable release yet. Installing test release %s.%s\n' "$MUTED" "$VERSION" "$MUTED_NC"
        fi
    fi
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

printf '%sInstalling Pendix %s for %s%s\n' "$MUTED" "$VERSION" "$target" "$MUTED_NC"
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
    printf '%sAdded %s to PATH in %s%s\n' "$MUTED" "$INSTALL_DIR" "$config" "$MUTED_NC"
}

add_to_path

if [ -n "${GITHUB_ACTIONS:-}" ] && [ "$GITHUB_ACTIONS" = "true" ] && [ -n "${GITHUB_PATH:-}" ]; then
    printf '%s\n' "$INSTALL_DIR" >>"$GITHUB_PATH"
fi

printf '\n%sPendix %s is installed.%s\n' "$MUTED" "$VERSION" "$MUTED_NC"
printf 'Type pendix to start\n'
