#!/usr/bin/env bash
# Check tracked shell scripts and workflow run blocks with pinned linters.
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
work_dir=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:?Set TMPDIR outside GitHub Actions}}/lint-scripts.XXXXXX")
trap 'rm -rf -- "$work_dir"' EXIT

fetch() {
  local url=$1 sha256=$2 member=$3
  local archive="$work_dir/${url##*/}"
  curl --fail --show-error --silent --location \
    --proto '=https' --tlsv1.2 --retry 3 --retry-all-errors \
    --connect-timeout 15 --max-time 120 \
    "$url" --output "$archive"
  printf '%s  %s\n' "$sha256" "$archive" | sha256sum --strict --check -
  tar -xzf "$archive" -C "$work_dir" --no-same-owner --no-same-permissions "$member"
}

shellcheck_version=0.12.0
actionlint_version=1.7.12
fetch "https://github.com/koalaman/shellcheck/releases/download/v${shellcheck_version}/shellcheck-v${shellcheck_version}.linux.x86_64.tar.gz" \
  11b3672390576d2dc9d7172d52d51a90f917100b07e0f840a1a96bcc6bc9294e \
  "shellcheck-v${shellcheck_version}/shellcheck"
fetch "https://github.com/rhysd/actionlint/releases/download/v${actionlint_version}/actionlint_${actionlint_version}_linux_amd64.tar.gz" \
  8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8 \
  actionlint
shellcheck="$work_dir/shellcheck-v${shellcheck_version}/shellcheck"

# SC1007 reports the intentional `CDPATH= cd` form. actionlint passes the same
# options to ShellCheck for run blocks.
export SHELLCHECK_OPTS='--severity=warning --exclude=SC1007'
status=0
# Scripts copied from a published release stay unchanged.
git ls-files -z -- '*.sh' ':!tests/fixtures/v[0-9]*' \
  | xargs -0 "$shellcheck" || status=$?
"$work_dir/actionlint" -color -shellcheck "$shellcheck" -pyflakes= || status=$?
exit "$status"
