import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/browser/**/*.browser.ts"],
    testTimeout: 30_000,
    expect: { poll: { timeout: 8_000 } },
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
