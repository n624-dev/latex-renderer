#!/bin/bash
# Only after successful recovery on the disposable Debian classic guest.
set -euo pipefail
umask 0022
[[ $EUID == 0 && $container == docker && $GITHUB_ACTIONS == true && $RUNNER_ENVIRONMENT == github-hosted ]]
[[ $GITHUB_WORKFLOW_REF == */server-update-validation.yml@refs/heads/* ]]
[[ $PWD == /home/runner/work/transition && $(dpkg --print-architecture) == "$CI_ARCHITECTURE" ]]
runtime=/usr/lib/n624-latex/runtime
node=$runtime/bin/node
packages=(/repo/*.deb)
[[ ${#packages[@]} == 1 ]]
timeout -k 5s 60s dpkg-deb --fsys-tarfile "${packages[0]}" | tar -xOf - ".$node" | cmp - "$node"
package_digest=$(sha256sum "${packages[0]}")
"$node" --input-type=module -e '
  import assert from "node:assert/strict";
  import { readFileSync } from "node:fs";
  const read = path => readFileSync(path, "utf8").trim();
  const marker = JSON.parse(read("/etc/latex-renderer-ci-host.json"));
  assert.equal(marker.runId, process.env.GITHUB_RUN_ID);
  assert.equal(marker.bootId, read("/proc/sys/kernel/random/boot_id"));
  assert.equal(process.versions.node, read(".node-version"));
  assert.equal(JSON.parse(read("deploy/apt/node-runtime.json")).version, process.versions.node);
  const last = JSON.parse(read("/var/lib/transition.jsonl").split("\n").at(-1));
  assert.equal(last.phase, "recovered");
  assert.equal(last.commit, process.env.SOURCE_COMMIT);
  assert.equal(last.digest, process.argv[1]);
  assert.equal(last.mode, "classic");
  assert.equal(last.architecture, process.env.CI_ARCHITECTURE);
' "$1"

# The restored release has neither the candidate nor its test dependencies.
# Assemble from the same archived checkout with the packaged Node and Corepack.
tree=/opt/font-test
proof=/var/lib/font-proof
scratch=/var/lib/font-test
mkdir "$tree" "$proof" "$scratch"
chown runner "$tree"
path=$runtime/bin:/usr/bin:/bin
build() {
    timeout -k 10s 420s runuser -u runner -- env -i PATH="$path" HOME=/home/runner CI=true "$@"
}
cd "$tree"
build tar --no-same-owner -xzf /assets/checkout.tar.gz
corepack=$runtime/corepack/dist/corepack.js
build "$node" "$corepack" pnpm install --frozen-lockfile
build "$node" "$corepack" pnpm --filter @latex-renderer/renderer-worker... --filter @latex-renderer/renderer-core... build
cd /home/runner/work/transition
# Only the CI fixture uses the engine from here until the guest is discarded.
timeout -k 5s 90s systemctl stop latex-renderer-worker.service
"$node" deploy/ci/test-hosts/font-images.mjs "$1" "${package_digest%% *}"

api=$(id -u latex-renderer)
worker=$(id -u latex-render-worker)
gid=$(id -g latex-renderer)
(( api > 0 && worker > 0 && api != worker && gid > 0 ))
[[ $(id -g latex-render-worker) == "$gid" && -S /run/user/$worker/docker.sock ]]
image=$(< "$proof/candidate.id")
[[ $image =~ ^sha256:[0-9a-f]{64}$ ]]
cd "$tree"
umask 0007
install -d -o latex-renderer -g latex-renderer -m 2770 "$scratch/data" "$scratch/data/storage"
install -d -o latex-render-worker -g latex-renderer -m 0700 "$scratch/results"
# Vite writes transient configuration and dependency caches here.
install -d -o latex-render-worker -g latex-renderer -m 0700 node_modules/.vite-temp node_modules/.vite
common=(env -i PATH="$path" CI=true RENDERER_RUNTIME_MODE=classic)
as_worker=(runuser -u latex-render-worker -- "${common[@]}" HOME=/var/lib/latex-render-worker
    "DOCKER_HOST=unix:///run/user/$worker/docker.sock" FONT_INSPECTION_REQUIRED=1
    "FONT_INSPECTION_TEST_IMAGE=$image" "$node")
timeout -k 10s 600s "${as_worker[@]}" node_modules/vitest/vitest.mjs run \
    tests/font-inspection-restricted.test.ts --reporter=default --reporter=json --outputFile.json="$scratch/results/tests.json"

# Exercise the existing B3 slot protocol separately. Web formats have no
# permission to use this legacy direct-font channel.
handoff=deploy/ci/test-hosts/font-handoff.mjs
timeout -k 5s 135s runuser -u latex-renderer -- "${common[@]}" "$node" "$handoff" api "$api" "$worker" "$gid" &
publisher=$!
timeout -k 5s 125s "${as_worker[@]}" "$handoff" worker "$api" "$worker" "$gid"
wait "$publisher"
cd /home/runner/work/transition
"$node" deploy/ci/test-hosts/font-images.mjs finish "$api" "$worker" "$gid"
