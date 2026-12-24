#!/bin/sh
set -eu
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "usage: render.sh PROJECT_OR_ZIP [ENTRYPOINT]" >&2
  exit 64
fi
cli=n624-latex
command -v "$cli" >/dev/null 2>&1 || cli=latex-render
if [ "$#" -eq 2 ]; then
  exec "$cli" render "$1" --entrypoint "$2"
fi
exec "$cli" render "$1"
