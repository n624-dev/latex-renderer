#!/bin/sh
set -eu

root=/usr/lib/n624-latex
case "${0##*/}" in
  n624-latex)
    if [ "${1-}" = server ]; then
      shift
      case "${1-}" in
        --help) [ "$#" -eq 1 ] || exit 64; set -- setup --help ;;
        setup|ai|chatgpt|config|auth|ticket-keys|notifications|restore|recovery|update-preflight|updater-bootstrap) ;;
        *)
          echo 'Usage: n624-latex server {setup|ai|config|auth|ticket-keys|notifications|restore|recovery|update-preflight|updater-bootstrap} ...' >&2
          exit 64
          ;;
      esac
      uid=$(/usr/bin/id -u)
      if [ "$1" = updater-bootstrap ]; then
        shift
        case "${1-}:$#" in
          upgrade:2)
            case "$2" in *[!0-9vrc.-]*|'') exit 64 ;; esac
            printf '%s\n' "$2" | LC_ALL=C /usr/bin/grep -Eq '^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.[1-9][0-9]*)?$' || exit 64
            ;;
          recover:1) ;;
          *) exit 64 ;;
        esac
        [ "$uid" -eq 0 ] || exit 77
        driver=$root/server/deploy/scripts/upgrade-updater.sh
        [ -f "$driver" ] || exit 69
        exec /usr/bin/env -i PATH=/usr/bin:/usr/sbin:/bin:/sbin /bin/sh "$driver" "$@"
      fi
      if [ "$1" = update-preflight ]; then
        [ "$#" -eq 1 ] || exit 64
        [ "$uid" -eq 0 ] || exit 77
        guard=$root/server/deploy/scripts/privileged-runtime.py
        [ -f "$guard" ] && [ -f "$root/server/deploy/scripts/prepare-legacy-upgrade.py" ] || exit 69
        exec /usr/bin/env -i PATH=/usr/bin:/usr/sbin:/bin:/sbin \
          PREFLIGHT_LOCALE="${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" PREFLIGHT_LANGUAGES="${LANGUAGE:-}" \
          /usr/bin/python3 -I -B -S "$guard" update-preflight
      fi
      if [ "${1-}" = recovery ]; then
        shift
        case "${1-}:$#" in
          status:1) ;;
          acknowledge:2)
            [ "${#2}" -eq 29 ] && printf '%s\n' "$2" | LC_ALL=C /usr/bin/grep -Eq '^rp-[0-9]{13}-[a-f0-9]{12}$' || exit 64
            ;;
          *) exit 64 ;;
        esac
        [ "$uid" -eq 0 ] || exit 77
        guard=/usr/local/libexec/privileged-runtime.py
        if [ ! -f "$guard" ]; then
          echo "Install the verified LaTeX Renderer host guard at $guard before running this command." >&2
          exit 69
        fi
        exec /usr/bin/env -i PATH=/usr/bin:/usr/sbin:/bin:/sbin NODE_USE_SYSTEM_CA=1 \
          /usr/bin/python3 -I -B -S "$guard" recovery-point "$@"
      fi
      if [ -L /opt/latex-renderer/current ]; then
        if [ "$uid" -eq 0 ]; then
          exec /usr/bin/env -i PATH=/usr/bin:/usr/sbin:/bin:/sbin NODE_USE_SYSTEM_CA=1 \
            N624_SETUP_LOCALE="${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" TERM="${TERM:-dumb}" SUDO_USER="${SUDO_USER:-}" SUDO_UID="${SUDO_UID:-}" \
            /usr/bin/python3 -I -B -S "$root/server/deploy/scripts/privileged-runtime.py" setup-server "$@"
        fi
        if [ "$1" = config ] || [ "$1" = auth ]; then
          managed=/usr/local/bin/n624-latex
          # The managed launcher falls back here on legacy releases.
          if [ -f /opt/latex-renderer/current/deploy/scripts/n624-latex-server.mjs ] &&
             [ ! -L "$managed" ] && [ -f "$managed" ] && [ -x "$managed" ] &&
             [ "$(/usr/bin/stat -c '%u:%a' "$managed")" = 0:755 ] &&
             /usr/bin/grep -Fxq '# Managed LaTeX Renderer server launcher' "$managed"; then
            exec "$managed" server "$@"
          fi
          echo "Ask an administrator to restore the managed launcher and run $managed server $1." >&2
          exit 69
        fi
      fi
      # Node options inherited from a login session must not affect root.
      exec /usr/bin/env -i PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
        NODE_USE_SYSTEM_CA=1 \
        N624_SETUP_LOCALE="${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" TERM="${TERM:-dumb}" SUDO_USER="${SUDO_USER:-}" SUDO_UID="${SUDO_UID:-}" \
        "$root/runtime/bin/node" "$root/server/deploy/scripts/n624-latex-server.mjs" "$@"
    fi
    if [ "${1-}" = mcp ]; then
      shift
      entry=latex-renderer-mcp
    else
      export N624_LATEX_COMMAND=1
      entry=latex-render
    fi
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
