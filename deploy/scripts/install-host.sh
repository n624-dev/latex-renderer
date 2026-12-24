#!/bin/sh
set -eu
export PATH=/usr/bin:/usr/sbin:/bin:/sbin
if [ "$(id -u)" -ne 0 ]; then echo "install-host.sh must run as root" >&2; exit 77; fi
driver_root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
# shellcheck disable=SC2093 # The runtime executes the guarded body below.
exec /usr/bin/python3 -I -B -S "$driver_root/deploy/scripts/privileged-runtime.py" \
  deployment-driver install-host "$driver_root" "$@"

# Guarded driver body
# shellcheck disable=SC2034 # Provided by the runtime.
readonly LATEX_RENDERER_DEPLOY_NODE LATEX_RENDERER_USER_NODE
source_root=$(pwd -P)
/usr/bin/python3 -I -B -S "$source_root/deploy/scripts/privileged-runtime.py" corepack-check >/dev/null
if [ -f "$source_root/.ci-apt-downloaded" ]; then
  set -- --no-download
else
  set -- -o Acquire::Retries=3 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30
  apt-get update "$@"
fi
DEBIAN_FRONTEND=noninteractive apt-get install -y acl python3 ca-certificates curl age apparmor apparmor-utils jq openssl psmisc rsync sqlite3 uidmap dbus-user-session slirp4netns fuse-overlayfs sudo util-linux xz-utils libarchive-tools unzip "$@"
install -d -o root -g root -m 0755 /usr/local/libexec
install -o root -g root -m 0755 "$source_root/deploy/scripts/privileged-runtime.py" \
  "$source_root/deploy/scripts/install-github-cli.py" /usr/local/libexec/
/usr/bin/python3 -I -B -S /usr/local/libexec/install-github-cli.py
getent group latex-renderer >/dev/null || groupadd --system latex-renderer
id latex-renderer >/dev/null 2>&1 || useradd --system --gid latex-renderer --home-dir /var/lib/latex-renderer --shell /usr/sbin/nologin latex-renderer
id latex-renderer-web >/dev/null 2>&1 || useradd --system --gid latex-renderer --home-dir /nonexistent --shell /usr/sbin/nologin latex-renderer-web
id latex-render-worker >/dev/null 2>&1 || useradd --system --gid latex-renderer --create-home --home-dir /var/lib/latex-render-worker --shell /bin/bash latex-render-worker
flock /run/lock/latex-renderer-worker-subid.lock "$LATEX_RENDERER_DEPLOY_NODE" "$source_root/deploy/scripts/worker-subordinate-ids.mjs"
id latex-renderer-backup >/dev/null 2>&1 || useradd --system --gid latex-renderer --home-dir /var/backups/latex-renderer --shell /usr/sbin/nologin latex-renderer-backup
sh "$source_root/deploy/scripts/prepare-backup-verification.sh"
id latex-renderer-update >/dev/null 2>&1 || useradd --system --gid latex-renderer --home-dir /var/lib/latex-renderer/update-manager --shell /usr/sbin/nologin latex-renderer-update
id cloudflared >/dev/null 2>&1 || useradd --system --home-dir /var/lib/cloudflared --shell /usr/sbin/nologin cloudflared
install -d -o root -g latex-renderer -m 2770 /var/lib/latex-renderer
install -d -o latex-renderer -g latex-renderer -m 2770 /var/lib/latex-renderer/storage
sh "$source_root/deploy/scripts/configure-renderer-storage-acl.sh" \
  /var/lib/latex-renderer/storage /etc/latex-renderer/renderer.env
install -d -o latex-renderer-update -g latex-renderer -m 0750 /var/lib/latex-renderer/update-manager /var/lib/latex-renderer/update-manager/operations /var/lib/latex-renderer/update-manager/staging
install -d -o root -g root -m 0711 /opt/latex-renderer/update-staging
install -d -o root -g latex-renderer -m 0750 /etc/latex-renderer /etc/latex-renderer/secrets
install -d -o root -g latex-renderer -m 0750 /etc/latex-renderer/ticket-keys
install -d -o latex-renderer-backup -g latex-renderer -m 0750 /var/lib/latex-renderer/backups
install -d -o latex-renderer-backup -g latex-renderer -m 0750 /var/lib/latex-renderer/audit
# The application parent is setgid. GNU install can retain that inherited bit,
# but initial setup requires these private backup directories to be exactly 0750.
chmod 00750 /var/lib/latex-renderer/backups /var/lib/latex-renderer/audit
install -d -o root -g root -m 0755 /opt/latex-renderer/releases
install -d -o root -g cloudflared -m 0750 /etc/cloudflared
install -o root -g root -m 0755 "$source_root/deploy/scripts/update-manager-helper-launcher.sh" /usr/local/libexec/latex-renderer-update-helper
install -o root -g root -m 0440 "$source_root/deploy/sudoers.d/latex-renderer-update" /etc/sudoers.d/latex-renderer-update
visudo -cf /etc/sudoers.d/latex-renderer-update >/dev/null
if [ ! -f /etc/latex-renderer/secrets/image-manager-token ]; then
  (umask 077; openssl rand -hex 32 > /etc/latex-renderer/secrets/image-manager-token)
fi
chown root:root /etc/latex-renderer/secrets/image-manager-token
chmod 0400 /etc/latex-renderer/secrets/image-manager-token
if [ ! -f /etc/latex-renderer/secrets/update-manager-token ]; then
  (umask 077; openssl rand -hex 32 > /etc/latex-renderer/secrets/update-manager-token)
fi
chown root:root /etc/latex-renderer/secrets/update-manager-token
chmod 0400 /etc/latex-renderer/secrets/update-manager-token
if [ ! -f /etc/latex-renderer/secrets/auth-password-pepper ]; then
  (umask 077; dd if=/dev/urandom \
    of=/etc/latex-renderer/secrets/auth-password-pepper \
    bs=32 count=1 status=none)
fi
chown root:latex-renderer /etc/latex-renderer/secrets/auth-password-pepper
chmod 0440 /etc/latex-renderer/secrets/auth-password-pepper
if [ ! -f /etc/latex-renderer/update-manager.env ]; then
  update_deploy_user=${UPDATE_DEPLOY_USER:-${SUDO_USER:-}}
  if [ "$update_deploy_user" = root ] || \
     ! printf '%s\n' "$update_deploy_user" | grep -Eq '^[a-z_][a-z0-9_-]{0,31}$'; then
    echo "Run install-host.sh through sudo from a valid non-root deployment user" >&2
    exit 64
  fi
  printf 'UPDATE_DEPLOY_USER=%s\n' "$update_deploy_user" > /etc/latex-renderer/update-manager.env
fi
chown root:root /etc/latex-renderer/update-manager.env
chmod 0600 /etc/latex-renderer/update-manager.env
"$LATEX_RENDERER_DEPLOY_NODE" "$source_root/deploy/scripts/install-manager-tmpfiles.mjs"
echo "Host users and directories created. Configure rootless Docker for latex-render-worker before enabling services; cloudflared is required only for the cloudflare profile."
