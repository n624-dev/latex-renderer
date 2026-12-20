#!/bin/sh
# Managed LaTeX Renderer server launcher
set -eu
export PATH=/usr/bin:/usr/sbin:/bin:/sbin

if [ "${1-}" = server ]; then
  shift
  if [ "$(/usr/bin/id -u)" -ne 0 ] && [ "${1-}" != config ] && [ "${1-}" != auth ]; then
    echo 'Use sudo for n624-latex server commands.' >&2
    exit 77
  fi
  if [ "${1-}" = recovery ]; then
    shift
    case "${1-}:$#" in
      status:1|acknowledge:2)
        exec /usr/bin/env -i PATH="$PATH" NODE_USE_SYSTEM_CA=1 \
          /usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py recovery-point "$@"
        ;;
      *) exit 64 ;;
    esac
  fi
  if [ ! -f /opt/latex-renderer/current/deploy/scripts/n624-latex-server.mjs ]; then
    if [ -x /usr/bin/n624-latex ]; then exec /usr/bin/n624-latex server "$@"; fi
    echo 'This application release uses the legacy server setup guide.' >&2
    exit 69
  fi
  exec /usr/bin/env -i PATH="$PATH" \
    NODE_USE_SYSTEM_CA=1 \
    TERM="${TERM:-dumb}" SUDO_USER="${SUDO_USER:-}" SUDO_UID="${SUDO_UID:-}" \
    /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/n624-latex-server.mjs "$@"
fi
if [ -x /usr/bin/n624-latex ]; then
  exec /usr/bin/n624-latex "$@"
fi
export N624_LATEX_COMMAND=1
exec /usr/local/bin/node /usr/local/lib/n624-latex/latex-render.cjs "$@"
