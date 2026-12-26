import { expect, it } from "vitest";
import { rendererOutputStatus } from "../deploy/scripts/renderer-output-settings.mjs";
import {
  scopedOutputEffectiveness,
  zfsOutputLimits,
} from "../deploy/scripts/scoped-renderer-storage.mjs";

it("uses the tighter ZFS dataset allocation ceiling (mocked properties)", () => {
  const limits = zfsOutputLimits({ quota: "40000", refquota: "20000" });
  expect(limits).toEqual({
    bytes: 20000n,
    projectBytes: null,
    projectObjects: null,
  });
  const flags = scopedOutputEffectiveness(
    { ...limits, files: null, objects: null, accounting: "zfs-dataset" },
    20000,
    20,
  );
  expect(
    rendererOutputStatus({
      backend: "zfs-quota",
      ...flags,
      lastVerification: { result: "verified", source: "worker", at: null },
    }),
  ).toMatchObject({
    effectiveMode: "zfs-quota",
    protection: "partial",
    byteLimitEffective: true,
    fileCountLimitEffective: false,
    byteLimitScope: "shared-storage",
    storageByteLimit: "20000",
  });
});

it("reports ZFS project object and byte limits without treating asynchronous accounting as a hard ceiling (mocked properties)", () => {
  const limits = zfsOutputLimits({
    quota: "0",
    refquota: "none",
    projectquota: "20000",
    projectobjquota: "10",
  });
  expect(limits.bytes).toBeNull();
  const flags = scopedOutputEffectiveness(
    {
      bytes: limits.projectBytes,
      files: null,
      objects: limits.projectObjects,
      accounting: "zfs-project-async",
    },
    20000,
    20,
  );
  const status = rendererOutputStatus({
    backend: "zfs-quota",
    ...flags,
    lastVerification: { result: "monitoring", source: "worker", at: null },
  });
  expect(status).toMatchObject({
    protection: "monitoring-only",
    storageByteLimit: "20000",
    storageObjectLimit: "10",
    accounting: "zfs-project-async",
  });
  expect(status.warning).toContain("asynchronously");
});
