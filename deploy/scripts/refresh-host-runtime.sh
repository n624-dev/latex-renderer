#!/bin/sh
set -eu
app=/opt/latex-renderer
root=$app/host-runtime
if [ ! -L "$app" ] && { [ ! -e "$app" ] || [ -d "$app" ]; } &&
   [ ! -e "$root" ] && [ ! -L "$root" ]; then
  exit 0
fi
exec /usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py runtime-refresh "$@"
