#!/bin/sh
# Managed LaTeX Renderer server launcher
set -eu
if [ "${1-}" != mcp ]; then
  export PATH=/usr/bin:/usr/sbin:/bin:/sbin
fi

if [ "${1-}" = server ]; then
  shift
  case "${1-}" in
    --help) [ "$#" -eq 1 ] || exit 64; set -- setup --help ;;
    setup|ai|chatgpt|config|auth|ticket-keys|notifications|restore|recovery) ;;
    *) exit 64 ;;
  esac
  guard=/usr/local/libexec/privileged-runtime.py
  require_guard() {
    if [ ! -f "$guard" ]; then
      echo "Install the verified LaTeX Renderer host guard at $guard before running this command." >&2
      exit 69
    fi
  }
  uid=$(/usr/bin/id -u)
  if [ "$uid" -ne 0 ] && [ "${1-}" != config ] && [ "${1-}" != auth ]; then
    echo 'Use sudo for n624-latex server commands.' >&2
    exit 77
  fi
  if [ "${1-}" = recovery ]; then
    shift
    case "${1-}:$#" in
      status:1|acknowledge:2)
        if [ "$1" = acknowledge ]; then
          [ "${#2}" -eq 29 ] && printf '%s\n' "$2" | LC_ALL=C /usr/bin/grep -Eq '^rp-[0-9]{13}-[a-f0-9]{12}$' || exit 64
        fi
        require_guard
        exec /usr/bin/env -i PATH="$PATH" NODE_USE_SYSTEM_CA=1 \
          /usr/bin/python3 -I -B -S "$guard" recovery-point "$@"
        ;;
      *) exit 64 ;;
    esac
  fi
  if [ ! -f /opt/latex-renderer/current/deploy/scripts/n624-latex-server.mjs ]; then
    if [ -x /usr/bin/n624-latex ]; then exec /usr/bin/n624-latex server "$@"; fi
    echo 'This application release uses the legacy server setup guide.' >&2
    exit 69
  fi
  if [ "$uid" -eq 0 ]; then
    require_guard
    set -- /usr/bin/python3 -I -B -S "$guard" setup-server "$@"
  else
    # Only unprivileged config and auth requests reach this branch.
    set -- /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/n624-latex-server.mjs "$@"
  fi
  exec /usr/bin/env -i PATH="$PATH" \
    NODE_USE_SYSTEM_CA=1 \
    N624_SETUP_LOCALE="${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" TERM="${TERM:-dumb}" SUDO_USER="${SUDO_USER:-}" SUDO_UID="${SUDO_UID:-}" \
    "$@"
fi
if [ "${1-}" = mcp ]; then
  shift
  exec /usr/local/bin/node /usr/local/lib/n624-latex/latex-renderer-mcp.cjs "$@"
fi
if [ -x /usr/bin/n624-latex ]; then
  exec /usr/bin/n624-latex "$@"
fi
export N624_LATEX_COMMAND=1
exec /usr/local/bin/node /usr/local/lib/n624-latex/latex-render.cjs "$@"
