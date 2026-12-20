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
cold=
override=
defer=
reconcile_legacy=
bootstrap=
# Only the verified sh -c invocation sets $0 to the preload. Its manifest
# arrives on stdin. Never accept a Node option from the restore arguments.
node=/usr/local/bin/node
node_option=--env-file-if-exists="$renderer_env"
if [ "${1-}" = --deployment-node ]; then
  printf '%s\n' "$2" | grep -Eq '^/proc/[1-9][0-9]*/fd/[0-9]+$' || exit 64
  node=$2
  node_option=
  unset NODE_OPTIONS NODE_PATH
  shift 2
fi
case "$0" in
  '--import=data:text/javascript;base64,'*'#recovery') node_option=$0
    node=${1-}
    case "$node" in
      # managed_runtime selects the root for both direct and confirmed -> .
      /opt/latex-renderer/host-runtime/bin/node|/proc/self/fd/3) ;;
      /opt/latex-renderer/host-runtime/node-*/bin/node)
        generation=${node#/opt/latex-renderer/host-runtime/node-}
        generation=${generation%/bin/node}
        case "$generation" in *[!0-9a-z.-]*) exit 64 ;; esac
        part='(0|[1-9][0-9]*)'
        printf '%s\n' "$generation" | grep -Eq "^(24|26)[.]${part}[.]${part}-corepack-${part}[.]${part}[.]${part}$" || exit 64
        ;;
      *) exit 64 ;;
    esac
    shift
    unset NODE_OPTIONS
    ;;
esac
while [ "$#" -gt 0 ]; do
  case "$1" in
    --cold) [ -z "$cold" ] || exit 64; cold=$1 ;;
    --override-security-update) [ -z "$override" ] || exit 64; override=$1 ;;
    --defer-rebuild) [ -z "$defer" ] || exit 64; defer=$1 ;;
    --reconcile-legacy) [ -z "$reconcile_legacy" ] || exit 64; reconcile_legacy=$1 ;;
    --bootstrap-initial-runtime) [ -z "$bootstrap" ] || exit 64; bootstrap=$1 ;;
    *) break ;;
  esac
  shift
done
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

worker_uid=$(id -u "$worker_user")
worker_home=$(getent passwd "$worker_user" | cut -d: -f6)
runtime_dir="/run/user/$worker_uid"
docker_host="unix://$runtime_dir/docker.sock"

restore_runtime() {
  IMAGE_MANAGER_STATE_ROOT="$state_root" IMAGE_MANAGER_STATE_FILE="$state_file" \
    IMAGE_MANAGER_REPO_ROOT="$repo_root" RENDERER_ENV_FILE="$renderer_env" \
    RENDERER_ENVIRONMENT_ROOT="$environment_root" RENDERER_WORKER_USER="$worker_user" \
    TMPDIR="$tmp_root" "$node" ${node_option:+"$node_option"} \
    "$repo_root/deploy/scripts/image-manager.mjs" "$@"
}

configured_runtime() {
  "$node" --input-type=module - "$renderer_env" <<'NODE'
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

# The manager owns all inventory publication, under the same lock as activation.
restore_status=0
restored=$(restore_runtime --restore-runtime ${cold:+"$cold"} ${override:+"$override"} ${defer:+"$defer"} ${reconcile_legacy:+"$reconcile_legacy"} ${bootstrap:+"$bootstrap"}) || restore_status=$?
if [ "$restore_status" -eq 75 ]; then
  if [ -e "$state_root/activation-journal.json" ]; then
    # Cold startup hands recovery to the manager after it can restart services.
    [ -n "$cold" ] && exit 0
    echo "Runtime activation recovery is pending" >&2
    exit 75
  fi
  # A live operation owns publication. Verify availability without writing.
  configured=$(configured_runtime)
  [ "$configured" = sha256:0000000000000000000000000000000000000000000000000000000000000000 ] ||
    rootless_docker image inspect "$configured" >/dev/null
  exit 0
fi
[ "$restore_status" -eq 0 ] || exit "$restore_status"
if [ -n "$restored" ]; then
  echo "Restored managed TeX runtime: $restored"
fi
