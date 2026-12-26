import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { rendererOutputStatus } from "../deploy/scripts/renderer-output-settings.mjs";
import {
  inspectScopedRendererStorage,
  scopedOutputEffectiveness,
} from "../deploy/scripts/scoped-renderer-storage.mjs";

it("distinguishes shared external capacity from per-render output limits (mocked counters)", () => {
  const limits = {
    bytes: 1024n,
    files: 16n,
    objects: null,
    accounting: "filesystem-capacity" as const,
  };
  const flags = scopedOutputEffectiveness(limits, 2048, 32);
  expect(
    rendererOutputStatus({
      backend: "external-storage",
      ...flags,
      lastVerification: { result: "verified", source: "worker", at: null },
    }),
  ).toMatchObject({
    effectiveMode: "external-storage",
    protection: "partial",
    byteLimitEffective: true,
    fileCountLimitEffective: true,
    byteLimitScope: "shared-storage",
    storageObjectLimit: "16",
  });
  const larger = rendererOutputStatus({
    backend: "external-storage",
    ...scopedOutputEffectiveness(limits, 512, 8),
  });
  expect(larger).toMatchObject({
    protection: "monitoring-only",
    storageByteLimit: "1024",
    storageObjectLimit: "16",
  });
});

it("does not create an operator volume when the path is absent (real filesystem)", () => {
  const parent = mkdtempSync(join(tmpdir(), "renderer-external-"));
  try {
    writeFileSync(join(parent, "operator-data"), "keep");
    expect(() =>
      inspectScopedRendererStorage("external-storage", join(parent, "absent")),
    ).toThrow("Prepare an output storage directory");
    expect(readdirSync(parent)).toEqual(["operator-data"]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
