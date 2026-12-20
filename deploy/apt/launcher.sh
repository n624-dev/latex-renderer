#!/bin/sh
set -eu

root=/usr/lib/n624-latex
case "${0##*/}" in
  n624-latex)
    if [ "${1-}" = server ]; then
      shift
      if [ "${1-}" = recovery ]; then
        shift
        case "${1-}:$#" in
          status:1) ;;
          acknowledge:2)
            [ "${#2}" -eq 29 ] && printf '%s\n' "$2" | LC_ALL=C /usr/bin/grep -Eq '^rp-[0-9]{13}-[a-f0-9]{12}$' || exit 64
            ;;
          *) exit 64 ;;
        esac
        [ "$(/usr/bin/id -u)" -eq 0 ] || exit 77
        guard=/usr/local/libexec/privileged-runtime.py
        if [ ! -f "$guard" ]; then
          echo "Install the verified LaTeX Renderer host guard at $guard before running this command." >&2
          exit 69
        fi
        exec /usr/bin/env -i PATH=/usr/bin:/usr/sbin:/bin:/sbin NODE_USE_SYSTEM_CA=1 \
          /usr/bin/python3 -I -B -S "$guard" recovery-point "$@"
      fi
      if [ "$(/usr/bin/id -u)" -eq 0 ] && [ -L /opt/latex-renderer/current ]; then
        exec /usr/bin/env -i PATH=/usr/bin:/usr/sbin:/bin:/sbin NODE_USE_SYSTEM_CA=1 \
          TERM="${TERM:-dumb}" SUDO_USER="${SUDO_USER:-}" SUDO_UID="${SUDO_UID:-}" \
          /usr/bin/python3 -I -B -S "$root/server/deploy/scripts/privileged-runtime.py" setup-server "$@"
      fi
      # Node options inherited from a login session must not affect root.
      exec /usr/bin/env -i PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
        NODE_USE_SYSTEM_CA=1 \
        TERM="${TERM:-dumb}" SUDO_USER="${SUDO_USER:-}" SUDO_UID="${SUDO_UID:-}" \
        "$root/runtime/bin/node" "$root/server/deploy/scripts/n624-latex-server.mjs" "$@"
    fi
    export N624_LATEX_COMMAND=1
    entry=latex-render
    ;;
  latex-render|latex-renderer-mcp)
    entry="${0##*/}"
    ;;
  latex-render-admin)
    exec "$root/runtime/bin/node" "$root/client/app/latex-render-admin.mjs" "$@"
    ;;
  *) exit 64 ;;
esac
export N624_LATEX_PACKAGE=apt
exec "$root/runtime/bin/node" "$root/client/app/$entry.cjs" "$@"
