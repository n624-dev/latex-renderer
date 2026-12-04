#!/bin/sh
set -eu

if [ "$(id -u)" -ne 0 ]; then
  echo "restore-managed-runtime.sh must run as root" >&2
  exit 77
fi

state_root=${IMAGE_MANAGER_STATE_ROOT:-/var/lib/latex-renderer-image-manager}
state_file=${IMAGE_MANAGER_STATE_FILE:-$state_root/state.json}
renderer_env=${RENDERER_ENV_FILE:-/etc/latex-renderer/renderer.env}
environment_root=${RENDERER_ENVIRONMENT_ROOT:-/var/lib/latex-renderer/environment}
worker_user=${RENDERER_WORKER_USER:-latex-render-worker}
repo_root=${IMAGE_MANAGER_REPO_ROOT:-/opt/latex-renderer/current}
tmp_root=${TMPDIR:-/var/lib/latex-renderer-image-manager/tmp}
override=
if [ "$#" -eq 1 ] && [ "$1" = "--override-security-update" ]; then
  override=$1
  shift
fi
# mkdir may inherit setgid from the required 2770 shared parent. GNU install
# tries to retain that bit, which RestrictSUIDSGID correctly rejects. Clear it
# explicitly before setting ownership, including after an interrupted first run.
prepare_root_directory() {
  case "$1" in /|''|[!/]*) echo "Managed directory must be an absolute non-root path" >&2; exit 64 ;; esac
  [ ! -L "$1" ] || { echo "Managed directory must not be a symlink" >&2; exit 78; }
  mkdir -p -- "$1"
  [ -d "$1" ] && [ ! -L "$1" ] || exit 78
  chmod 00750 "$1"
  chown root:latex-renderer "$1"
}
prepare_root_directory "$tmp_root"

rootless_docker() {
  /usr/sbin/runuser -u "$worker_user" -- env \
    HOME="$worker_home" \
    XDG_RUNTIME_DIR="$runtime_dir" \
    DOCKER_HOST="$docker_host" \
    docker "$@"
}

collect_runtime_inventory() {
  inventory_tmp=$(mktemp -d "$tmp_root/managed-environment.XXXXXX")
  trap 'rm -rf -- "$inventory_tmp"' EXIT HUP INT TERM
  rootless_docker run --rm --pull never --network none --read-only \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
    --entrypoint /bin/sh "$runtime_image" -c '
    { tlmgr info --only-installed --data name 2>/dev/null | sed "s/^name: //" | sed "/^$/d";
      find /opt/texlive/2026/texmf-dist/tex -type f \
        \( -name "*.sty" -o -name "*.cls" -o -name "*.tex" -o -name "*.lua" -o -name "*.bst" \) \
        -printf "%f\n" | sed "s/\.[^.]*$//"; } | LC_ALL=C sort -fu
  ' > "$inventory_tmp/packages.txt"
  rootless_docker run --rm --pull never --network none --read-only \
    --entrypoint /bin/sh "$runtime_image" -c '
    { fc-list --format "%{family}\n";
      find /opt/texlive/2026/texmf-dist/fonts -type f \
        \( -name "*.otf" -o -name "*.ttf" \) -print0 \
        | xargs -0 -r fc-scan --format "%{family}\n"; } \
      | tr "," "\n" | sed "/^[[:space:]]*$/d" | LC_ALL=C sort -fu
  ' > "$inventory_tmp/fonts.txt"
  for file in "$inventory_tmp/packages.txt" "$inventory_tmp/fonts.txt"; do
    if [ "$(wc -c < "$file")" -gt 8388608 ] || ! grep -q '[^[:space:]]' "$file"; then
      echo "Managed TeX runtime inventory generation failed" >&2
      exit 76
    fi
  done
}

# The manager owns recovery of an interrupted activation, including restarting
# consumers. Do not rebuild or replace renderer.env from a partially written
# state before it reads the journal.
if [ "$#" -eq 0 ] && [ -e "$state_root/activation-journal.json" ]; then
  exit 0
fi

worker_uid=$(id -u "$worker_user")
worker_home=$(getent passwd "$worker_user" | cut -d: -f6)
runtime_dir="/run/user/$worker_uid"
docker_host="unix://$runtime_dir/docker.sock"

restore_runtime() {
  IMAGE_MANAGER_STATE_ROOT="$state_root" IMAGE_MANAGER_STATE_FILE="$state_file" \
    IMAGE_MANAGER_REPO_ROOT="$repo_root" RENDERER_ENV_FILE="$renderer_env" \
    RENDERER_ENVIRONMENT_ROOT="$environment_root" RENDERER_WORKER_USER="$worker_user" \
    TMPDIR="$tmp_root" /usr/local/bin/node --env-file-if-exists="$renderer_env" \
    "$repo_root/deploy/scripts/image-manager.mjs" "$@"
}

configured_runtime() {
  /usr/local/bin/node --input-type=module - "$renderer_env" <<'NODE'
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
const image = parseEnv(readFileSync(process.argv[2], 'utf8')).RENDERER_IMAGE;
if (!/^sha256:[a-f0-9]{64}$/.test(image ?? ''))
  throw new Error('Configured Runtime must be one immutable image ID');
console.log(image);
NODE
}

# Initial setup checks the selected image before publishing any inventory.
if [ "$#" -ne 0 ]; then
  if [ "$#" -ne 2 ] || { [ "$1" != "--check-initial-image" ] && [ "$1" != "--confirm-initial-image" ]; } ||
     [ "${#2}" -ne 71 ] || ! printf '%s\n' "$2" | grep -Eq '^sha256:[a-f0-9]{64}$'; then
    echo "Initial Runtime must be one immutable image ID" >&2
    exit 64
  fi
  runtime_image=$2
  if [ "$1" = "--confirm-initial-image" ]; then
    restore_runtime --confirm-initial-runtime "$runtime_image"
    exit 0
  fi
  rootless_docker image inspect "$runtime_image" >/dev/null
  collect_runtime_inventory
  exit 0
fi

# Use the same reconciliation, activation journal and advisory gate as the
# running manager. On a blocked rebuild it leaves renderer.env unchanged.
managed=$(/usr/local/bin/node - "$state_file" <<'NODE'
const fs = require('node:fs');
if (!fs.existsSync(process.argv[2])) process.exit(0);
const state = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
if (state.current && state.current.legacy !== true) process.stdout.write('managed');
NODE
)
if [ "$managed" = managed ]; then
  prepare_root_directory "$environment_root"
  restore_status=0
  rebuilt=$(restore_runtime --restore-runtime ${override:+"$override"}) || restore_status=$?
  # Another mutation owns the state and inventory. Leave its files alone.
  if [ "$restore_status" -eq 75 ]; then
    configured=$(configured_runtime)
    rootless_docker image inspect "$configured" >/dev/null
    exit 0
  fi
  [ "$restore_status" -eq 0 ] || exit "$restore_status"
  if [ -n "$rebuilt" ]; then
    echo "Restored managed TeX runtime: $rebuilt"
    exit 0
  fi
fi

runtime_image=$(configured_runtime)
# Ordinary deployment can start the manager before selecting its first Runtime.
[ "$runtime_image" != sha256:0000000000000000000000000000000000000000000000000000000000000000 ] || exit 0

if ! rootless_docker image inspect "$runtime_image" >/dev/null 2>&1; then
  echo "Configured TeX Runtime is unavailable locally: $runtime_image" >&2
  exit 78
fi

collect_runtime_inventory
prepare_root_directory "$environment_root"
install -o root -g latex-renderer -m 0640 \
  "$inventory_tmp/packages.txt" "$inventory_tmp/fonts.txt" "$environment_root/"
printf '%s\n' "$runtime_image" > "$inventory_tmp/runtime-image.txt"
install -o root -g latex-renderer -m 0640 \
  "$inventory_tmp/runtime-image.txt" "$environment_root/"

echo "Restored managed TeX runtime: $runtime_image"
