#!/bin/bash
set -euo pipefail
if [[ ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted ]]; then
  echo "APT preparation requires a disposable hosted runner" >&2
  exit 77
fi
if (( EUID != 0 )); then
  exec sudo env GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted /bin/bash "$0" "$@"
fi

# Leave the distribution's signed sources in place. Docker is registered
# separately, after the host packages are installed.
for source in /etc/apt/sources.list.d/*.{list,sources}; do
  [[ -f $source ]] || continue
  case ${source##*/} in
    ubuntu.sources|ubuntu.list|ubuntu-ports.sources|debian.sources|debian.list) continue ;;
  esac
  mv -- "$source" "$source.disabled"
done
cat > /etc/apt/apt.conf.d/99-ci-downloads <<'APT'
Acquire::Retries "3";
Acquire::http::Timeout "30";
Acquire::https::Timeout "30";
APT::Update::Error-Mode "any";
APT

# The runner image prefers the regional mirror, which can drop to about 20 kB/s.
# Use the main signed Ubuntu archive first and keep the others as fallbacks.
mirrors=/etc/apt/apt-mirrors.txt
if grep -qsF '//azure.archive.ubuntu.com/' "$mirrors"; then
  printf '%s\tpriority:%d\n' https://archive.ubuntu.com/ubuntu/ 1 \
    http://azure.archive.ubuntu.com/ubuntu/ 2 https://security.ubuntu.com/ubuntu/ 3 > "$mirrors"
fi
# Playwright runs its own update when installing system dependencies.
if [[ ${1:-} == browser ]]; then exit 0; fi
apt-get update --error-on=any
if [[ ${1:-} == host ]]; then
  # Use the sealed installer's exact package list, including recommendations.
  packages=$(sed -n 's/^DEBIAN_FRONTEND=noninteractive apt-get install -y \([a-z0-9 .+-]*\) "\$@"$/\1/p' "$2/deploy/scripts/install-host.sh")
  [[ -n $packages ]] || { echo "Missing host package list" >&2; exit 65; }
  read -r -a names <<< "$packages"
  apt-get install -y --download-only "${names[@]}"
  touch "$2/.ci-apt-downloaded"
fi
