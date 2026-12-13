#!/bin/sh
set -eu
exec /usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py runtime-refresh "$@"
