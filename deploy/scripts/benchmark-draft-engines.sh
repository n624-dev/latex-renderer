#!/bin/sh
set -eu

image=${1:?temporary validated Runtime required}
if [ "${GITHUB_ACTIONS:-}" != true ] || [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
  [ "${RENDERER_DISPOSABLE_BENCHMARK:-}" = 1 ] || {
    printf '%s\n' 'Run this comparison on a disposable host, with RENDERER_DISPOSABLE_BENCHMARK=1.' >&2
    exit 77
  }
fi
repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$repo_root"
runtime=$(docker image inspect --format '{{.Id}}' "$image")
printf '%s\n' "$runtime" | grep -Eq '^sha256:[0-9a-f]{64}$' || exit 65
docker image inspect --format 'DRAFT_ENGINE_RUNTIME id={{.Id}} platform={{.Os}}/{{.Architecture}} image_bytes={{.Size}}' "$runtime"
# The preceding Source pipeline stage already prepared the workspace.
SOURCE_PIPELINE_RENDERER_IMAGE="$runtime" DRAFT_ENGINE_COMPARISON=1 \
  corepack pnpm exec vitest run --config vitest.source-pipeline.config.ts \
    --disableConsoleIntercept tests/source-pipeline-e2e.test.ts tests/saved-engine-rerun.test.ts \
    -t 'Draft engine comparison|keeps the saved engine'
