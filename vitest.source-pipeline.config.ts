import { defineConfig } from "vitest/config";
if (process.env.SOURCE_PIPELINE_RENDERER_IMAGE === undefined)
  throw new Error(
    "Explicit Source pipeline integration mode requires a pinned renderer image",
  );
export default defineConfig({
  test: {
    include: [
      "tests/source-pipeline-e2e.test.ts",
      "tests/font-render.test.ts",
      ...(process.env.DRAFT_ENGINE_COMPARISON === "1"
        ? ["tests/saved-engine-rerun.test.ts"]
        : []),
      "tests/render-diagnostics-e2e.test.ts",
      "tests/independent-svg-pipeline.test.ts",
      "tests/staged-preview-failure.test.ts",
      "tests/saved-pdf-inspection-retry.test.ts",
    ],
    testTimeout: 180_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
