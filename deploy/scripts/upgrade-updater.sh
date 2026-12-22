#!/bin/sh
set -eu
umask 022
scripts=/usr/lib/n624-latex/server/deploy/scripts
[ -f "$scripts/privileged-runtime.py" ] && [ -f "$scripts/upgrade-updater.mjs" ] || exit 69
exec /usr/bin/env -i PATH=/usr/bin:/usr/sbin:/bin:/sbin NODE_USE_SYSTEM_CA=1 \
  /usr/bin/python3 -I -B -S "$scripts/privileged-runtime.py" updater-bootstrap "$@"
