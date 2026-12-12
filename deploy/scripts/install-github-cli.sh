#!/bin/sh
# Install the GitHub CLI used to verify release attestations. Debian's package
# can lag the verifier. The local candidate must match the pinned upstream build.
set -eu
PATH=/usr/bin:/bin
export PATH
unset TAR_OPTIONS

if [ "$(id -u)" -ne 0 ]; then
  echo "install-github-cli.sh must run as root" >&2
  exit 77
fi

required_version=2.98.0
gh_bin=/usr/local/bin/gh
TMPDIR=${gh_bin%/*}
sealed_directory() {
  if [ "$1" != / ]; then
    parent=${1%/*}
    sealed_directory "${parent:-/}" || return 1
  fi
  [ ! -L "$1" ] && [ -d "$1" ] || return 1
  owner_mode=$(stat -c '%u:%a' -- "$1") || return 1
  [ "${owner_mode%:*}" = 0 ] && [ "$((0${owner_mode#*:} & 022))" -eq 0 ]
}
if ! sealed_directory "$TMPDIR"; then
  echo "GitHub CLI installation requires sealed root-owned directories: $TMPDIR" >&2
  exit 78
fi

# Both installers flock this persistent private directory. Never remove it
# while a waiter might still have its inode open.
lock="$TMPDIR/.latex-renderer-gh-lock"
mkdir -m 0700 -- "$lock" 2>/dev/null || [ -d "$lock" ]
[ ! -L "$lock" ] && [ -d "$lock" ] || exit 78
lock_mode=$(stat -c '%u:%a' -- "$lock")
case "$lock_mode" in
  0:700|0:2700) ;;
  *) echo "Expected a private root-owned GitHub CLI lock" >&2; exit 78 ;;
esac
exec 9<"$lock"
flock -x -w 30 -E 75 9 || {
  status=$?
  if [ "$status" -eq 75 ]; then
    echo "Timed out acquiring the GitHub CLI installation lock" >&2
  fi
  exit "$status"
}

previous_absent() {
  /usr/bin/python3 -I -B -S - "$1" <<'PY'
import os
import sys

try:
    os.lstat(sys.argv[1])
except FileNotFoundError:
    sys.exit(0)
except OSError as error:
    print(f"Preserving GitHub CLI stage: {error}", file=sys.stderr)
sys.exit(1)
PY
}

for stage in "$TMPDIR"/.latex-renderer-gh.*; do
  suffix=${stage#"$TMPDIR"/.latex-renderer-gh.}
  case "$suffix" in
    ??????) case "$suffix" in *[!a-zA-Z0-9]*) continue ;; esac ;;
    ????????) case "$suffix" in *[!a-z0-9_]*) continue ;; esac ;;
    *) continue ;;
  esac
  if [ -L "$stage" ] || [ ! -d "$stage" ]; then continue; fi
  stage_mode=$(stat -c '%u:%a' -- "$stage") || continue
  case "$stage_mode" in
    0:700|0:2700) ;;
    *) continue ;;
  esac
  previous_absent "$stage/previous" || continue
  rm -rf --one-file-system -- "$stage"
done
temporary_root=$(mktemp -d "$TMPDIR/.latex-renderer-gh.XXXXXX")
cleanup() {
  status=$?
  rm -rf -- "$temporary_root"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
chmod 00700 -- "$temporary_root"

# version/help probes can create state too. Never let HOME-unset fall back to cwd.
HOME="$temporary_root/home"
GH_CONFIG_DIR="$temporary_root/config"
XDG_CONFIG_HOME="$temporary_root/config"
XDG_CACHE_HOME="$temporary_root/cache"
XDG_STATE_HOME="$temporary_root/state"
XDG_DATA_HOME="$temporary_root/data"
GH_TELEMETRY=disabled
GH_PROMPT_DISABLED=1
export HOME GH_CONFIG_DIR XDG_CONFIG_HOME XDG_CACHE_HOME XDG_STATE_HOME XDG_DATA_HOME GH_TELEMETRY GH_PROMPT_DISABLED
mkdir -m 0700 "$HOME" "$GH_CONFIG_DIR" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$XDG_DATA_HOME"

case "$(uname -m)" in
  x86_64|amd64)
    asset=gh_2.98.0_linux_amd64.tar.gz
    asset_sha256=3b8ac6b30336802fc1a858d7c084e11cdf24ac1a761ca90b68022d7d729208de
    binary_sha256=62885b97de6a0cd85e616cdd94bcda908bf5cf1018094385892b05cea3537163
    archive_dir=gh_2.98.0_linux_amd64
    ;;
  aarch64|arm64)
    asset=gh_2.98.0_linux_arm64.tar.gz
    asset_sha256=cf689084f3a3618f7eae4a2420d335d74626d65f5e594b9828d125d69f800d86
    binary_sha256=4077aa6d52198268c228121ca125a92a6e9e319fdd72ac425040bc668b6916f2
    archive_dir=gh_2.98.0_linux_arm64
    ;;
  *)
    echo "Unsupported architecture for the pinned GitHub CLI: $(uname -m)" >&2
    exit 69
    ;;
esac

verified_binary() {
  [ ! -L "$1" ] && [ -f "$1" ] && [ "$(stat -c '%u:%g:%a' "$1")" = 0:0:755 ] &&
    printf '%s  %s\n' "$binary_sha256" "$1" | sha256sum --check --status &&
    timeout 5 "$1" --version >/dev/null 2>&1 &&
    timeout 5 "$1" attestation verify --help >/dev/null 2>&1
}

if verified_binary "$gh_bin"; then
  exit 0
fi

asset_path="$temporary_root/$asset"
curl -q --max-time 120 --proto-redir '=https' --proto '=https' --tlsv1.2 --fail --location --silent --show-error \
  "https://github.com/cli/cli/releases/download/v$required_version/$asset" \
  --output "$asset_path"
printf '%s  %s\n' "$asset_sha256" "$asset_path" | sha256sum --check --status
tar -xzf "$asset_path" -C "$temporary_root"
test -x "$temporary_root/$archive_dir/bin/gh"
staged="$temporary_root/gh"
install -o root -g root -m 0755 "$temporary_root/$archive_dir/bin/gh" "$staged"
verified_binary "$staged"
mv -fT -- "$staged" "$gh_bin"
