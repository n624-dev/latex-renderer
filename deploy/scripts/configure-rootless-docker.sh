#!/bin/sh
set -eu

if [ "$(id -u)" -ne 0 ] || [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != --builder ]; }; then
  echo "Run configure-rootless-docker.sh as root with optional --builder" >&2
  exit 64
fi
worker_user=latex-render-worker
worker_home=/var/lib/latex-render-worker
if [ "$#" -eq 1 ]; then
  worker_user=latex-render-builder
  worker_home=/var/lib/latex-render-builder
  [ "$(stat -c '%U:%a' "$worker_home")" = "$worker_user:700" ] || exit 78
fi
worker_uid=$(id -u "$worker_user")
runtime_dir="/run/user/$worker_uid"
user_bus="unix:path=$runtime_dir/bus"

# runuser/PAM may retain the caller's XDG paths. HOME alone is insufficient.
# Set every per-user Docker/XDG directory after the identity transition.
run_worker() {
  3<&- 4<&- 5<&- 6<&- 7<&- runuser -u "$worker_user" -- env -u DOCKER_HOST -u DOCKER_CONTEXT \
    HOME="$worker_home" \
    XDG_CONFIG_HOME="$worker_home/.config" \
    XDG_DATA_HOME="$worker_home/.local/share" \
    XDG_CACHE_HOME="$worker_home/.cache" \
    DOCKER_CONFIG="$worker_home/.docker" \
    XDG_RUNTIME_DIR="$runtime_dir" \
    DBUS_SESSION_BUS_ADDRESS="$user_bus" \
    "$@"
}
loginctl enable-linger "$worker_user"
systemctl start "user@$worker_uid.service"
run_worker install -d -m 0700 "$worker_home/.docker"
if [ ! -f "$worker_home/.config/systemd/user/docker.service" ]; then
  run_worker dockerd-rootless-setuptool.sh install --force
fi
source_root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
if [ "$#" -eq 1 ]; then
  runtime_mode=classic
elif [ -f /etc/latex-renderer/renderer.env ]; then
  runtime_mode=$("${LATEX_RENDERER_DEPLOY_NODE:-/usr/local/bin/node}" "$source_root/deploy/scripts/runtime-mode.mjs")
else
  # Account/engine preparation precedes profile creation on a fresh host.
  # Compact can be selected only after the verified profile is installed.
  runtime_mode=classic
fi
if [ "$runtime_mode" = compact ]; then
  # Preparation still validates the engine. Idle collection later stops this
  # dedicated user's service after every consumer and container has drained.
  run_worker systemctl --user disable docker.service
  run_worker systemctl --user start docker.service
else
  run_worker systemctl --user enable --now docker.service
fi
attempt=0
# A socket alone is not readiness, nor proof that the intended daemon is used.
until [ -S "$runtime_dir/docker.sock" ] && \
  run_worker env DOCKER_HOST="unix://$runtime_dir/docker.sock" \
    docker info --format '{{json .SecurityOptions}}' 2>/dev/null | grep -q 'name=rootless'; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 30 ]; then
    echo "rootless Docker did not become ready at $runtime_dir/docker.sock" >&2
    exit 75
  fi
  sleep 1
done
