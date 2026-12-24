#!/bin/sh
set -eu

# Run on a disposable native systemd runner with the client already built.
package_dir=$(mktemp -d "${RUNNER_TEMP}/n624-latex-deb.XXXXXX")
trap 'rm -rf "$package_dir"' EXIT
tag=$(node -p '"v" + require("./package.json").version')
node deploy/apt/build-package.mjs "$(dpkg --print-architecture)" "$package_dir"
set -- "$package_dir"/*.deb
node deploy/apt/check-package.mjs "$1" "$tag"

sudo apt-get install --no-install-recommends --yes "$1"
status=0
sudo /usr/bin/n624-latex server update-preflight --unsupported || status=$?
[ "$status" -eq 64 ]
printf '%s\n' 'PASS Installed update preflight argument check'
status=0
sudo /usr/bin/n624-latex server updater-bootstrap upgrade latest || status=$?
[ "$status" -eq 64 ]
printf '%s\n' 'PASS Installed Updater bootstrap argument check'
# shellcheck disable=SC2024 # The runner owns the output file.
sudo /usr/bin/n624-latex server config schema > "$package_dir/schema.json"
node -e '
  const { ok, settings } = JSON.parse(require("node:fs").readFileSync(process.argv[1]));
  if (!ok || !settings.some(({ name }) => name === "operator.artifactRetentionHours"))
    throw new Error("The installed server config schema is incomplete");
' "$package_dir/schema.json"
printf '%s\n' 'PASS Installed server config schema'
set -- server setup --plan
case "$tag" in
  *-rc.*) set -- "$@" --candidate "$tag" ;;
esac
plan=$(sudo /usr/bin/n624-latex "$@")
printf '%s\n' "$plan"
printf '%s\n' "$plan" | grep -Fxq "Prepare verified release $tag, dedicated users, rootless Docker and local services"
