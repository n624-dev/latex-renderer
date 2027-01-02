#!/bin/sh
set -eu
export PATH=/usr/bin:/usr/sbin:/bin:/sbin

if [ "$(id -u)" -ne 0 ]; then
  echo "prepare-host.sh must run as root" >&2
  exit 77
fi
driver_root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
# shellcheck disable=SC2093 # The runtime executes the guarded body below.
exec /usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py \
  deployment-driver prepare-host "$driver_root" "$@"

# Guarded driver body
# shellcheck disable=SC2034 # Provided by the runtime.
readonly LATEX_RENDERER_DEPLOY_NODE LATEX_RENDERER_USER_NODE

if [ "$#" -ne 1 ]; then
  echo "usage: prepare-host.sh RELEASE_ID" >&2
  echo "choose a new immutable release id whenever source files change" >&2
  exit 64
fi
release_id=$1
case "$release_id" in
  *[!A-Za-z0-9._-]*|'') echo "release id must use A-Z, a-z, 0-9, dot, underscore, or hyphen" >&2; exit 64 ;;
esac

if ! command -v setfacl >/dev/null 2>&1; then
  echo "setfacl is required; install the acl package before preparing the host" >&2
  exit 69
fi
if [ ! -x /usr/bin/bsdtar ]; then
  echo "libarchive-tools is required; install it before preparing the host" >&2
  exit 69
fi
source_root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
tools_root=$source_root
if [ -n "${LATEX_RENDERER_PREPARE_SOURCE:-}" ]; then
  source_root=$(readlink -f -- "$LATEX_RENDERER_PREPARE_SOURCE")
  if [ "$source_root" != "$tools_root" ]; then
    "$LATEX_RENDERER_DEPLOY_NODE" "$tools_root/deploy/scripts/release-assembly.mjs" --assert-sealed-control-tree "$source_root"
  fi
fi
retention="$tools_root/deploy/scripts/release-retention.mjs"
if [ "${LATEX_RENDERER_DIRECT_MUTATION_LOCK:-}" != true ]; then
  # A source identifies files only. Standalone preparation acquires the
  # same locks even when the operator supplied a separate source.
  [ -z "${LATEX_RENDERER_PARENT_MUTATION_LOCK:-}" ] && [ -z "${LATEX_RENDERER_APPLICATION_ROLLBACK:-}" ] || exit 78
  "$LATEX_RENDERER_DEPLOY_NODE" "$retention" check-journal
  export LATEX_RENDERER_DIRECT_MUTATION_LOCK=true
  exec "$LATEX_RENDERER_DEPLOY_NODE" "$tools_root/deploy/scripts/direct-mutation-lock.mjs" \
    /bin/sh "$tools_root/deploy/scripts/prepare-host.sh" "$release_id"
fi
selection_lock=$("$LATEX_RENDERER_DEPLOY_NODE" "$retention" admit)
id latex-renderer-update >/dev/null 2>&1 || useradd --system --gid latex-renderer \
  --home-dir /var/lib/latex-renderer/update-manager --shell /usr/sbin/nologin \
  latex-renderer-update

# Capture under the deployment lock before even changing the boot policy.
install -d -o root -g root -m 0755 /opt/latex-renderer/releases
install -d -o root -g root -m 0711 /opt/latex-renderer/update-staging
"$LATEX_RENDERER_DEPLOY_NODE" "$tools_root/deploy/scripts/release-retention.mjs" capture

# Stage the independent controller before copying files or moving current.
application_rollback=${LATEX_RENDERER_APPLICATION_ROLLBACK:-}
case "$application_rollback" in
  '')
    installer="$source_root/deploy/scripts/install-github-cli.py"
    /usr/bin/python3 -I -B -S "$installer" 8<&- 9<&-
    /usr/bin/python3 -I -B -S "$source_root/deploy/scripts/privileged-runtime.py" install-updater "$source_root"
    ;;
  1)
    if [ "$source_root" = "$tools_root" ] || [ "${LATEX_RENDERER_PARENT_MUTATION_LOCK:-}" != application-update ]; then
      echo "Application rollback requires the active Updater tools and a locked root helper" >&2
      exit 78
    fi
    # Keep the verified host policy when restoring the application.
    /usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py rollback-updater
    installer=/usr/local/libexec/install-github-cli.py
    /usr/bin/python3 -I -B -S "$installer" 8<&- 9<&-
    ;;
  *) echo "LATEX_RENDERER_APPLICATION_ROLLBACK is invalid" >&2; exit 64 ;;
esac
# Keep the locks in this shell, hidden from the remaining child commands.
{
release_root="/opt/latex-renderer/releases/$release_id"
previous_release=
if [ -L /opt/latex-renderer/current ]; then
  current_target=$(readlink -f /opt/latex-renderer/current)
  case "$current_target" in
    /opt/latex-renderer/releases/*) previous_release=$current_target ;;
    *) echo "current release points outside the immutable release root" >&2; exit 78 ;;
  esac
fi
worker_user=latex-render-worker
worker_uid=$(id -u "$worker_user")
runtime_dir="/run/user/$worker_uid"
rootless_socket="unix://$runtime_dir/docker.sock"

flock /run/lock/latex-renderer-worker-subid.lock "$LATEX_RENDERER_DEPLOY_NODE" "$source_root/deploy/scripts/worker-subordinate-ids.mjs"

# Publication also collects abandoned copies. Recheck while the outer
# shell still owns the locks, without passing them to the copy process.
"$LATEX_RENDERER_DEPLOY_NODE" "$retention" check-journal
LATEX_RENDERER_PREPARE_SOURCE="$source_root" \
  "$LATEX_RENDERER_DEPLOY_NODE" "$tools_root/deploy/scripts/release-publication.mjs" "$release_id"
if [ -n "$previous_release" ] && [ "$previous_release" != "$release_root" ]; then
  chmod o-rwx "$previous_release"
fi

install -d -o root -g latex-renderer -m 2770 /var/lib/latex-renderer
install -d -o latex-renderer -g latex-renderer -m 2770 /var/lib/latex-renderer/storage
if [ -d /var/lib/latex-renderer/storage/jobs ]; then
  find /var/lib/latex-renderer/storage/jobs -mindepth 2 -maxdepth 13 -type d -path '*/work*' -exec chmod g+rwx {} +
fi
install -d -o latex-renderer-backup -g latex-renderer -m 0750 /var/lib/latex-renderer/backups
install -d -o latex-renderer-backup -g latex-renderer -m 0750 /var/lib/latex-renderer/audit
chmod 00750 /var/lib/latex-renderer/backups /var/lib/latex-renderer/audit
install -d -o root -g latex-renderer -m 0750 /etc/latex-renderer /etc/latex-renderer/secrets /etc/latex-renderer/ticket-keys
install -d -o latex-renderer-update -g latex-renderer -m 0750 /var/lib/latex-renderer/update-manager /var/lib/latex-renderer/update-manager/operations /var/lib/latex-renderer/update-manager/staging
chown -R latex-renderer-update:latex-renderer /var/lib/latex-renderer/update-manager
chmod 0750 /var/lib/latex-renderer/update-manager
chmod 0750 /var/lib/latex-renderer/update-manager/operations
chmod 0700 /var/lib/latex-renderer/update-manager/staging
# Migrate the persistent OS policy too, or a later tmpfiles pass can undo the
# controller ownership above and make the next controller restart fail.
"$LATEX_RENDERER_DEPLOY_NODE" "$source_root/deploy/scripts/install-manager-tmpfiles.mjs"
if [ "$application_rollback" != 1 ]; then
  install -o root -g root -m 0644 "$source_root/deploy/scripts/update-recovery-entry.mjs" /usr/local/libexec/latex-renderer-update-recovery.mjs
fi
install -d -o root -g root -m 0711 /opt/latex-renderer/update-staging
if [ ! -f /etc/latex-renderer/update-manager.env ]; then
  update_deploy_user=${UPDATE_DEPLOY_USER:-${SUDO_USER:-$(stat -c '%U' "$source_root")}}
  if [ "$update_deploy_user" = root ] || \
     ! printf '%s\n' "$update_deploy_user" | grep -Eq '^[a-z_][a-z0-9_-]{0,31}$'; then
    echo "A valid non-root UPDATE_DEPLOY_USER is required for application updates" >&2
    exit 64
  fi
  printf 'UPDATE_DEPLOY_USER=%s\n' "$update_deploy_user" > /etc/latex-renderer/update-manager.env
fi
chown root:root /etc/latex-renderer/update-manager.env
chmod 0600 /etc/latex-renderer/update-manager.env
install -d -o "$worker_user" -g latex-renderer -m 0700 /var/lib/latex-renderer-image-manager/docker-config

renderer_env_preexisting=false
if [ -f /etc/latex-renderer/renderer.env ]; then
  renderer_env_preexisting=true
else
  install -o root -g latex-renderer -m 0640 "$source_root/.env.example" /etc/latex-renderer/renderer.env
fi
if [ "$renderer_env_preexisting" = true ] && [ ! -f /var/lib/latex-renderer-image-manager/state.json ]; then
  printf '%s\n' 'preserve-existing-legacy-languages' > /var/lib/latex-renderer-image-manager/migrate-legacy-languages
  chown root:latex-renderer /var/lib/latex-renderer-image-manager/migrate-legacy-languages
  chmod 0640 /var/lib/latex-renderer-image-manager/migrate-legacy-languages
fi
sed -i "s|REPLACE_WORKER_UID|$worker_uid|g" /etc/latex-renderer/renderer.env
if ! grep -q '^RENDERER_JOB_TIMEOUT_SECONDS=' /etc/latex-renderer/renderer.env; then
  printf '%s\n' 'RENDERER_JOB_TIMEOUT_SECONDS=420' >> /etc/latex-renderer/renderer.env
fi
sed -i '/^RENDERER_APPARMOR_PROFILE=/d' /etc/latex-renderer/renderer.env
sh "$source_root/deploy/scripts/configure-renderer-storage-acl.sh" \
  /var/lib/latex-renderer/storage /etc/latex-renderer/renderer.env

deployment_mode=$(sed -n 's/^DEPLOYMENT_MODE=//p' /etc/latex-renderer/renderer.env | tail -n 1)
case "$deployment_mode" in
  cloudflare)
    cloudflared_config=${CLOUDFLARED_CONFIG_FILE:-/etc/cloudflared/config.yml}
    if [ -f "$cloudflared_config" ]; then
      cloudflared tunnel --config "$cloudflared_config" ingress validate
    elif systemctl is-active --quiet cloudflared; then
      echo "No host-local Tunnel config found; using the active remotely managed connector."
    else
      echo "neither a host-local Cloudflare Tunnel config nor an active connector was found" >&2
      exit 74
    fi
    ;;
  standalone) ;;
  *) echo "DEPLOYMENT_MODE must be cloudflare or standalone in renderer.env" >&2; exit 65 ;;
esac

if [ ! -f /etc/latex-renderer/secrets/api-key-pepper ]; then
  (umask 077; dd if=/dev/urandom of=/etc/latex-renderer/secrets/api-key-pepper bs=32 count=1 status=none)
fi
chown root:root /etc/latex-renderer/secrets/api-key-pepper
chmod 0400 /etc/latex-renderer/secrets/api-key-pepper

if [ ! -f /etc/latex-renderer/secrets/auth-password-pepper ]; then
  (umask 077; dd if=/dev/urandom of=/etc/latex-renderer/secrets/auth-password-pepper bs=32 count=1 status=none)
fi
chown root:latex-renderer /etc/latex-renderer/secrets/auth-password-pepper
chmod 0440 /etc/latex-renderer/secrets/auth-password-pepper

# A rotated installation may already have retired the bootstrap key.
if [ -f /etc/latex-renderer/ticket-keys/v1.key ] ||
   ! grep -Eq '^TICKET_SIGNING_KID=.+$' /etc/latex-renderer/renderer.env 2>/dev/null ||
   grep -qx 'TICKET_SIGNING_KID=v1' /etc/latex-renderer/renderer.env; then
  if [ ! -f /etc/latex-renderer/ticket-keys/v1.key ]; then
    (umask 027; set -C; dd if=/dev/urandom bs=32 count=1 status=none > /etc/latex-renderer/ticket-keys/v1.key)
  fi
  chown root:latex-renderer /etc/latex-renderer/ticket-keys/v1.key
  chmod 0440 /etc/latex-renderer/ticket-keys/v1.key
fi

# An existing recipient can belong to a key held off the server.
if [ ! -f /etc/latex-renderer/secrets/backup-age-identity ] &&
   [ ! -f /etc/latex-renderer/secrets/backup-age-recipient ]; then
  (umask 077; age-keygen -o /etc/latex-renderer/secrets/backup-age-identity)
fi
if [ ! -f /etc/latex-renderer/secrets/backup-age-recipient ]; then
  age-keygen -y /etc/latex-renderer/secrets/backup-age-identity > /etc/latex-renderer/secrets/backup-age-recipient
fi
if [ -f /etc/latex-renderer/secrets/backup-age-identity ]; then
  chown root:root /etc/latex-renderer/secrets/backup-age-identity
  chmod 0400 /etc/latex-renderer/secrets/backup-age-identity
fi
chown root:latex-renderer /etc/latex-renderer/secrets/backup-age-recipient
chmod 0440 /etc/latex-renderer/secrets/backup-age-recipient

if [ ! -f /etc/latex-renderer/backup.env ]; then
  (umask 027; printf '%s\n' \
    'DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3' \
    'STORAGE_ROOT=/var/lib/latex-renderer/storage' \
    'BACKUP_DIRECTORY=/var/lib/latex-renderer/backups' \
    > /etc/latex-renderer/backup.env)
fi
if ! grep -q '^STORAGE_ROOT=' /etc/latex-renderer/backup.env; then
  printf '%s\n' 'STORAGE_ROOT=/var/lib/latex-renderer/storage' >> /etc/latex-renderer/backup.env
fi
if grep -q '^BACKUP_DIRECTORY=/var/backups/latex-renderer$' /etc/latex-renderer/backup.env; then
  if [ -d /var/backups/latex-renderer ]; then
    rsync -a --ignore-existing /var/backups/latex-renderer/ /var/lib/latex-renderer/backups/
  fi
  sed -i 's|^BACKUP_DIRECTORY=/var/backups/latex-renderer$|BACKUP_DIRECTORY=/var/lib/latex-renderer/backups|' /etc/latex-renderer/backup.env
fi
chown -R latex-renderer-backup:latex-renderer /var/lib/latex-renderer/backups
chmod 00750 /var/lib/latex-renderer/backups
chown root:latex-renderer /etc/latex-renderer/backup.env
chmod 0640 /etc/latex-renderer/backup.env

install -o root -g latex-renderer -m 0644 "$source_root/deploy/security/seccomp.json" /etc/latex-renderer/seccomp.json
install -o root -g root -m 0644 "$source_root/deploy/security/latex-renderer.apparmor" /etc/apparmor.d/latex-renderer
# Publish the self-contained reader before any consumer, even if preparation
# stops before switching current. Older rollback targets have no reader.
reader=latex-renderer-sqlite-wal-reader.service
if [ "$application_rollback" != 1 ] || [ -f "$source_root/deploy/systemd/$reader" ]; then
  target=/etc/systemd/system/$reader
  install -o root -g root -m 0644 "$source_root/deploy/systemd/$reader" "$target.new"
  sync "$target.new"
  mv -fT "$target.new" "$target"
  sync /etc/systemd/system
fi
# Install the gateway journal policy before its service unit.
if [ -f "$source_root/deploy/systemd/journald@latex-renderer-mcp-gateway.conf" ]; then
  install -o root -g root -m 0644 "$source_root/deploy/systemd/journald@latex-renderer-mcp-gateway.conf" /etc/systemd/
fi
for unit in "$source_root"/deploy/systemd/*.service "$source_root"/deploy/systemd/*.timer "$source_root"/deploy/systemd/*.socket; do
  case "${unit##*/}" in
    latex-renderer-sqlite-wal-reader.service) continue ;;
    latex-renderer-backup.timer)
      target=/etc/systemd/system/latex-renderer-backup.timer
      if [ -e "$target" ] || [ -L "$target" ]; then continue; fi ;;
    latex-renderer-backup-verify.service|latex-renderer-backup.service)
      if [ -L "/etc/systemd/system/${unit##*/}" ]; then continue; fi ;;
    latex-renderer-ingress-completion.service|latex-renderer-ingress-completion.timer)
      if [ "$application_rollback" = 1 ]; then continue; fi
      target=/etc/systemd/system/${unit##*/}
      if [ -e "$target" ] || [ -L "$target" ]; then
        if [ -L "$target" ] || [ ! -f "$target" ] ||
           [ "$(stat -c '%u:%g:%a:%h' "$target")" != 0:0:644:1 ] || ! cmp -s "$unit" "$target"; then
          echo "Review the existing HTTPS completion unit before updating." >&2
          exit 78
        fi
        continue
      fi ;;
    latex-renderer-update-manager.*|latex-renderer-updater-*|latex-renderer-update-refresh.*|latex-renderer-update-recovery-gc.*)
      if [ "$application_rollback" = 1 ]; then continue; fi ;;
  esac
  install -o root -g root -m 0644 "$unit" /etc/systemd/system/
done
# Static boot dependency only. Never start completion from deployment or
# listener recovery. Leave a conflicting local dependency untouched.
timer=latex-renderer-ingress-completion.timer
if [ "$application_rollback" != 1 ] && [ -f "$source_root/deploy/systemd/$timer" ]; then
  wants=/etc/systemd/system/timers.target.wants
  if [ ! -e "$wants" ]; then mkdir -m 0755 "$wants"; fi
  [ -d "$wants" ] && [ ! -L "$wants" ] || exit 78
  case "$(stat -c '%u:%g:%a' "$wants")" in
    0:0:7[05][05]) ;;
    *) exit 78 ;;
  esac
  if [ -L "$wants/$timer" ]; then
    [ "$(readlink "$wants/$timer")" = "../$timer" ] || exit 78
  else
    ln -sT "../$timer" "$wants/$timer"
    sync "$wants"
  fi
fi
if ! command -v sudo >/dev/null 2>&1; then
  echo "sudo is required for the non-root Update Manager controller" >&2
  exit 69
fi
install -d -o root -g root -m 0755 /usr/local/libexec /etc/sudoers.d
if [ "$application_rollback" != 1 ]; then
  install -o root -g root -m 0440 "$source_root/deploy/sudoers.d/latex-renderer-update" /etc/sudoers.d/latex-renderer-update
fi
visudo -cf /etc/sudoers.d/latex-renderer-update >/dev/null
apparmor_parser -r /etc/apparmor.d/latex-renderer
# Bound this optional feature's journal without changing the host/default journal.
if [ -f "$source_root/deploy/systemd/journald@latex-renderer-lan.conf" ]; then
  install -o root -g root -m 0644 "$source_root/deploy/systemd/journald@latex-renderer-lan.conf" /etc/systemd/journald@latex-renderer-lan.conf
fi

# Hosts updating from 1.7.3-rc.3 or rc.4 on systemd 259 needed a temporary
# drop-in so the old Updater's isolated build could run its tools. This
# release's Updater grants that itself. Remove only the exact documented file.
remove_temporary_build_dropin() {
  dropin_dir=${LATEX_RENDERER_BUILD_DROPIN_DIR:-/etc/systemd/system/lr-build-.service.d}
  dropin=$dropin_dir/50-exec-paths.conf
  [ -d "$dropin_dir" ] && [ ! -L "$dropin_dir" ] || return 0
  [ -f "$dropin" ] && [ ! -L "$dropin" ] || return 0
  [ "$(stat -c %u -- "$dropin_dir")" = 0 ] && [ "$(stat -c %u -- "$dropin")" = 0 ] || return 0
  content=$(cat -- "$dropin")
  case "$content" in
    "$(printf '[Service]\nExecPaths=/var/lib/private/%%N')"|"$(printf '[Service]\nExecPaths=/var/lib/private')")
      rm -f -- "$dropin"
      rmdir -- "$dropin_dir" 2>/dev/null || true
      echo "Removed the temporary isolated build drop-in: $dropin"
      ;;
  esac
}
if [ "$application_rollback" != 1 ]; then
  remove_temporary_build_dropin
fi

systemctl daemon-reload
http_tools=$source_root
if [ "$application_rollback" = 1 ]; then
  http_tools=$tools_root
fi
"$LATEX_RENDERER_DEPLOY_NODE" "$http_tools/deploy/scripts/http-services.mjs" prepare "$source_root"

sh "$source_root/deploy/scripts/configure-rootless-docker.sh"
} 8<&- 9<&-

# Activate only after host preparation succeeds. Failure recovery must not
# start new application code against old service definitions.
"$LATEX_RENDERER_DEPLOY_NODE" "$retention" verify-selection "$selection_lock"
ln -sfn "$release_root" /opt/latex-renderer/current
echo "Host preparation complete."
echo "Release: $release_root"
echo "Rootless Docker: $rootless_socket"
echo "Renderer image will be reconciled from saved Image Manager settings."
echo "Services were not started; finish the selected authentication and reverse-proxy configuration first."
