import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import {
  eligibleManagedImage,
  imageCleanupPolicy,
  imageCleanupProbeInterval,
} from "../deploy/scripts/image-cleanup-policy.mjs";

describe("managed image cleanup", () => {
  it("allows the dedicated client metadata path inside the manager sandbox", () => {
    const unit = readFileSync(
      "deploy/systemd/latex-renderer-image-manager.service",
      "utf8",
    );
    const paths = /^ReadWritePaths=(.*)$/m.exec(unit)?.[1]?.split(/\s+/) ?? [];
    expect(paths).toContain("/var/lib/latex-render-worker/.docker");
    expect(paths).not.toContain("/var/lib/latex-render-worker");
    expect(paths).not.toContain("/var/lib");
    expect(unit).toContain("ProtectSystem=strict");
  });
  it("checks due cleanup before a short idle exit and preserves the ordinary cadence", () => {
    expect(
      imageCleanupProbeInterval({ enabled: false, timeoutMs: 30000 }),
    ).toBe(300000);
    expect(
      imageCleanupProbeInterval({ enabled: true, timeoutMs: 900000 }),
    ).toBe(300000);
    for (const timeoutMs of [30000, 60000, 120000]) {
      const interval = imageCleanupProbeInterval({ enabled: true, timeoutMs });
      expect(interval).toBeGreaterThanOrEqual(1000);
      expect(interval).toBeLessThan(timeoutMs);
    }
  });
  it("isolates non-root Docker client metadata from root-run builds", () => {
    const source = readFileSync(
      new URL("../deploy/scripts/image-manager.mjs", import.meta.url),
      "utf8",
    );
    const functionSource = source.match(
      /function dockerRunuserArgs\(args\) \{[\s\S]*?\n\}/,
    )?.[0];
    expect(functionSource).toBeDefined();
    const args = runInNewContext(
      `${functionSource}; dockerRunuserArgs(["builder", "prune"]);`,
      {
        join,
        workerUser: "test-worker",
        workerHome: "/test/worker",
        runtimeDir: "/test/run",
        dockerHost: "unix:///test/run/docker.sock",
        process: { env: {} },
      },
    ) as string[];
    expect(args).toEqual([
      "-u",
      "test-worker",
      "--",
      "/usr/bin/env",
      "HOME=/test/worker",
      "XDG_RUNTIME_DIR=/test/run",
      "DOCKER_HOST=unix:///test/run/docker.sock",
      "DOCKER_CONFIG=/test/worker/.docker",
      "BUILDX_CONFIG=/test/worker/.docker/buildx-worker",
      "/usr/bin/docker",
      "builder",
      "prune",
    ]);
  });
  const now = Date.parse("2026-09-05T00:00:00Z");
  const image = {
    Id: "sha256:managed",
    Created: "2026-09-01T00:00:00Z",
    Config: {
      Labels: {
        "jp.n624.latex-renderer.base-image-id": "sha256:base",
        "jp.n624.latex-renderer.renderer-runtime-fingerprint": "fingerprint",
      },
    },
  };
  it("always preserves current, rollback and configured image IDs", () => {
    expect(eligibleManagedImage(image, new Set([image.Id]), 0, now)).toBe(
      false,
    );
    expect(eligibleManagedImage(image, new Set(), 24, now)).toBe(true);
  });
  it("preserves recent, unknown and unrelated images", () => {
    expect(
      eligibleManagedImage(
        { ...image, Created: new Date(now).toISOString() },
        new Set(),
        24,
        now,
      ),
    ).toBe(false);
    expect(
      eligibleManagedImage({ ...image, Created: "invalid" }, new Set(), 0, now),
    ).toBe(false);
    expect(
      eligibleManagedImage({ ...image, Config: {} }, new Set(), 0, now),
    ).toBe(false);
  });
  it("defaults to daily cleanup and a two-GiB unused cache budget", () => {
    expect(imageCleanupPolicy({})).toEqual({
      intervalHours: 24,
      retentionHours: 24,
      keepPreviewRuntimes: true,
      cacheMaxGiB: 2,
    });
    expect(
      imageCleanupPolicy({ IMAGE_CLEANUP_INTERVAL_HOURS: "0" }).intervalHours,
    ).toBe(0);
    expect(
      imageCleanupPolicy({ IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES: "false" })
        .keepPreviewRuntimes,
    ).toBe(false);
    expect(() =>
      imageCleanupPolicy({ IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES: "0" }),
    ).toThrow();
    for (const value of ["-1", "1.5", " 24", "99999"]) {
      expect(() =>
        imageCleanupPolicy({ IMAGE_CLEANUP_INTERVAL_HOURS: value }),
      ).toThrow();
    }
  });
});
