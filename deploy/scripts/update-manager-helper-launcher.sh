#!/bin/sh
set -eu

if [ "$#" -ne 0 ]; then
  echo "latex-renderer-update-helper does not accept command-line arguments" >&2
  exit 64
fi
# This starts the fixed helper outside the controller's ProtectSystem mount
# namespace. The controller can write only its state directory; systemd starts
# this short-lived root process with no caller-selected executable or args.
exec /usr/bin/systemd-run --pipe --wait --collect --quiet --service-type=exec \
  --property=KillMode=control-group --property=RuntimeMaxSec=2h --property=TimeoutStopSec=1min \
  --property="UnsetEnvironment=LD_PRELOAD LD_LIBRARY_PATH LD_AUDIT LD_DEBUG LD_DEBUG_OUTPUT LD_BIND_NOW LD_BIND_NOT LD_DYNAMIC_WEAK LD_HWCAP_MASK LD_ORIGIN_PATH LD_PROFILE LD_SHOW_AUXV LD_TRACE_LOADED_OBJECTS LD_USE_LOAD_BIAS GLIBC_TUNABLES GCONV_PATH MALLOC_CHECK_ MALLOC_PERTURB_ MALLOC_TRACE MALLOC_ARENA_MAX MALLOC_ARENA_TEST MALLOC_MMAP_MAX_ MALLOC_MMAP_THRESHOLD_ MALLOC_TOP_PAD_ MALLOC_TRIM_THRESHOLD_ BASH_ENV ENV PYTHONHOME PYTHONPATH PYTHONSTARTUP PYTHONUSERBASE PYTHONINSPECT PYTHONWARNINGS PYTHONBREAKPOINT PYTHONPLATLIBDIR PYTHONPYCACHEPREFIX NODE_OPTIONS NODE_PATH" \
  /usr/bin/flock --nonblock --exclusive /opt/latex-renderer/update-staging/update-helper.lock \
  /usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py updater-helper
