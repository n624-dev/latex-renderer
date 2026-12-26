import { expect, it, vi } from "vitest";
import { workerOutputHealth } from "../apps/renderer-worker/src/output-health.js";
import { verifyScopedRendererStorage } from "../deploy/scripts/scoped-renderer-storage.mjs";
import {
  rendererOutputStatus,
  verifyRendererOutputQuota,
} from "../deploy/scripts/renderer-output-settings.mjs";

vi.mock("../deploy/scripts/renderer-output-settings.mjs", async (original) => ({
  ...(await original<
    typeof import("../deploy/scripts/renderer-output-settings.mjs")
  >()),
  verifyRendererOutputQuota: vi.fn(),
}));

vi.mock("../deploy/scripts/scoped-renderer-storage.mjs", async (original) => ({
  ...(await original<
    typeof import("../deploy/scripts/scoped-renderer-storage.mjs")
  >()),
  verifyScopedRendererStorage: vi.fn(),
}));

it.each(["auto", "ext4-volume"] as const)(
  "reports lost and restored quotas in %s mode (mocked filesystem)",
  (configuredMode) => {
    const verify = vi.mocked(verifyRendererOutputQuota);
    verify.mockReturnValue({
      byteLimitEffective: true,
      fileCountLimitEffective: true,
    });
    const diagnostic = vi.fn();
    const config: Parameters<typeof workerOutputHealth>[0] = {
      image: "fixture-image",
      storageRoot: "/unallocated",
      outputDisk: { blocks: 1, inodes: 2 },
      outputState: { backend: "ext4-loop", configuredMode },
      diagnostic,
    };
    const health = workerOutputHealth(config);
    expect(rendererOutputStatus(health.read() ?? null).protection).toBe(
      "monitoring-only",
    );
    health.recordProbe();
    expect(rendererOutputStatus(health.read() ?? null).protection).toBe("full");
    verify.mockReturnValue({
      byteLimitEffective: true,
      fileCountLimitEffective: false,
    });
    expect(health.select()).toBe(
      configuredMode === "auto" ? "monitored" : "unavailable",
    );
    const status = rendererOutputStatus(health.read() ?? null);
    expect(status).toMatchObject({
      protection: "monitoring-only",
      reasonCode: "limits-lost",
      lastVerification: { result: "failed" },
    });
    expect(diagnostic).toHaveBeenCalledOnce();
    verify.mockReturnValue({
      byteLimitEffective: true,
      fileCountLimitEffective: true,
    });
    expect(health.select()).toBe("ext4-loop");
    expect(config.outputDisk).toEqual({ blocks: 1, inodes: 2 });
  },
);

it("changes tmpfs health only when the renderer probe reports its result", () => {
  const config: Parameters<typeof workerOutputHealth>[0] = {
    image: "fixture-image",
    storageRoot: "/unallocated",
    outputState: { backend: "tmpfs", configuredMode: "tmpfs" },
  };
  const health = workerOutputHealth(config);
  expect(
    rendererOutputStatus(health.read() ?? null).lastVerification.result,
  ).toBe("pending");
  health.recordProbe();
  expect(rendererOutputStatus(health.read() ?? null).protection).toBe("full");
  health.recordProbe("Output mount unavailable");
  expect(rendererOutputStatus(health.read() ?? null)).toMatchObject({
    effectiveMode: null,
    protection: "monitoring-only",
    fallbackReason: "Output mount unavailable",
    lastVerification: { result: "failed", source: "worker" },
  });
});

it("keeps the monitored fallback for the rejected image and rechecks after an image change (mocked filesystem)", () => {
  vi.mocked(verifyRendererOutputQuota).mockReturnValue({
    byteLimitEffective: true,
    fileCountLimitEffective: true,
  });
  const config: Parameters<typeof workerOutputHealth>[0] = {
    image: "previous-image",
    storageRoot: "/unallocated",
    outputDisk: { blocks: 1, inodes: 2 },
    outputState: { backend: "ext4-loop", configuredMode: "auto" },
  };
  const health = workerOutputHealth(config);
  health.rejectMount(config.image, "Output mount unavailable in the renderer");
  expect(health.select()).toBe("monitored");
  expect(health.read()?.fallbackReason).toBe(
    "Output mount unavailable in the renderer",
  );
  config.image = "replacement-image";
  expect(health.select()).toBe("ext4-loop");
});

it("keeps scoped storage when its verified byte protection is lost (mocked external filesystem)", () => {
  vi.useFakeTimers();
  try {
    const verify = vi.mocked(verifyScopedRendererStorage);
    const limits = {
      byteLimitEffective: true,
      fileCountLimitEffective: false,
      byteLimitScope: "shared-storage" as const,
      fileCountLimitScope: null,
      storageByteLimit: "1024",
      storageObjectLimit: null,
      accounting: "filesystem-capacity" as const,
      limitWarning: null,
    };
    verify.mockReturnValue(limits);
    const config: Parameters<typeof workerOutputHealth>[0] = {
      image: "fixture-image",
      storageRoot: "/unallocated",
      maxOutputBytes: 1024,
      maxOutputFileCount: 20,
      outputState: {
        backend: "external-storage",
        configuredMode: "external-storage",
      },
      outputDisk: {
        blocks: 1,
        inodes: 22,
        scoped: {
          filesystem: "ext4",
          magic: "ef53",
          inode: "2",
          device: "1",
          workspaceInode: "3",
          operatorStorage: true,
          directoryConfirmed: false,
          filesystemId: { source: "fixture", location: "/" },
          quota: { kind: "filesystem-capacity" },
        },
      },
    };
    const health = workerOutputHealth(config);
    expect(health.select()).toBe("external-storage");
    health.recordProbe();
    expect(rendererOutputStatus(health.read() ?? null).protection).toBe(
      "partial",
    );
    verify.mockReturnValue({
      ...limits,
      byteLimitEffective: false,
      storageByteLimit: "4096",
    });
    vi.advanceTimersByTime(2001);
    expect(health.select()).toBe("external-storage");
    expect(rendererOutputStatus(health.read() ?? null)).toMatchObject({
      protection: "monitoring-only",
      storageByteLimit: "4096",
    });
    verify.mockImplementation(() => {
      throw new Error("The prepared renderer storage mount changed");
    });
    vi.advanceTimersByTime(2001);
    expect(health.select()).toBe("unavailable");
    expect(config.outputMonitored).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
