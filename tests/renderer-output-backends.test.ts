import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  prepareRendererOutput,
  rendererLoopMinimumBytes,
  selectRendererOutputBackend,
} from "../deploy/scripts/prepare-renderer-output.mjs";
import {
  readRendererOutputState,
  rendererOutputStatus,
  tmpfsOutputPreflight,
} from "../deploy/scripts/renderer-output-settings.mjs";

const { command } = vi.hoisted(() => ({
  command: vi.fn<(path: string, args: string[]) => string>(),
}));
vi.mock("node:child_process", () => ({ execFileSync: command }));
afterEach(() => {
  command.mockReset();
});

const verified = { byteLimitEffective: true, fileCountLimitEffective: true };
const monitoring = () => ({ backend: "monitored" as const });

it("includes backing space for bytes and inodes together (loop geometry fixture)", () => {
  const minimum = (blocks: number, inodes: number) =>
    rendererLoopMinimumBytes({ blocks, inodes });
  const fixed = 64 * 1024 ** 2;
  expect(minimum(512, 10)).toBeGreaterThanOrEqual(fixed + 512 * 4096);
  expect(minimum(1, 2048)).toBeGreaterThanOrEqual(fixed + 2048 * 1024);
  expect(minimum(100_000, 100_000)).toBeGreaterThanOrEqual(
    fixed + 100_000 * 4096 + 100_000 * 1024,
  );
  // The allowance for ext4 metadata stops growing with the journal.
  expect(minimum(2 ** 30, 2000)).toBeLessThan(2 ** 42 * 1.001);
  expect(() => minimum(2 ** 41, 1)).toThrow("exceeds supported limits");
});

describe("renderer output backends (mocked host commands)", () => {
  it("prefers a usable loop volume", () => {
    const project = vi.fn(() => ({
      backend: "xfs-project" as const,
      ...verified,
    }));
    const state = selectRendererOutputBackend(
      "auto",
      {
        "ext4-volume": () => ({ backend: "ext4-loop", ...verified }),
        "project-quota": project,
        monitoring,
      },
      vi.fn(),
    );
    expect(rendererOutputStatus(state)).toMatchObject({
      backend: "ext4-loop",
      enforced: false,
    });
    expect(project).not.toHaveBeenCalled();
  });

  it.each(["ext4-project", "xfs-project"] as const)(
    "uses %s on upgrade when loop devices are unavailable",
    (backend) => {
      const unavailable = vi.fn();
      const state = selectRendererOutputBackend(
        "auto",
        {
          "ext4-volume": () => {
            throw new Error("No available loop device");
          },
          "project-quota": () => ({ backend, ...verified }),
          monitoring,
        },
        unavailable,
      );
      expect(unavailable).toHaveBeenCalledOnce();
      expect(rendererOutputStatus(state)).toMatchObject({
        backend,
        enforced: false,
      });
    },
  );

  it("records monitored output during an upgrade on storage without quotas or loop devices", () => {
    const storage = mkdtempSync(join(tmpdir(), "output-backends-"));
    const statePath = join(storage, "output-backend.json");
    const logger = { warn: vi.fn(), log: vi.fn() };
    try {
      command
        .mockImplementationOnce(() => {
          throw Object.assign(new Error("No output mount"), { status: 1 });
        })
        .mockImplementationOnce(() => {
          throw new Error("No available loop device");
        })
        .mockReturnValueOnce(
          JSON.stringify({
            filesystems: [{ target: storage, fstype: "ext4", options: "rw" }],
          }),
        )
        .mockReturnValueOnce(`project quota on ${storage} is off`);
      const state = prepareRendererOutput(
        { STORAGE_ROOT: storage },
        { statePath, logger },
      );
      expect(command.mock.calls.map(([path]) => path)).toEqual([
        "/usr/bin/findmnt",
        "/usr/sbin/losetup",
        "/usr/bin/findmnt",
        "/usr/sbin/quotaon",
      ]);
      expect(readRendererOutputState(statePath)).toEqual(state);
      expect(state.backend).toBe("monitored");
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringMatching(
          /Output size is not enforced on this host.*enable project quotas/,
        ),
      );
    } finally {
      rmSync(storage, { recursive: true, force: true });
    }
  });

  it("tries the later automatic candidates in order and skips partial protection", () => {
    const commands: string[] = [];
    const state = selectRendererOutputBackend(
      "auto",
      {
        "ext4-volume": () => {
          commands.push("loop");
          throw new Error("Missing loop");
        },
        "project-quota": () => {
          commands.push("project");
          throw new Error("Disabled quotas");
        },
        "zfs-quota": () => {
          commands.push("zfs");
          return { backend: "unavailable", byteLimitEffective: true };
        },
        "btrfs-quota": () => {
          commands.push("btrfs");
          return { backend: "unavailable" };
        },
        tmpfs: () => {
          throw new Error("Auto selected tmpfs");
        },
        "external-storage": () => {
          throw new Error("Auto selected external storage");
        },
        monitoring,
      },
      vi.fn(),
    );
    expect(commands).toEqual(["loop", "project", "zfs", "btrfs"]);
    expect(state.backend).toBe("monitored");
  });

  it.each(["ext4-volume", "project-quota"] as const)(
    "keeps explicit %s unavailable on failure",
    (mode) => {
      const fallback = vi.fn(monitoring);
      const state = selectRendererOutputBackend(
        mode,
        {
          [mode]: () => {
            throw new Error("Configured quota storage is unavailable");
          },
          monitoring: fallback,
        },
        vi.fn(),
      );
      expect(state).toMatchObject({
        backend: "unavailable",
        configuredMode: mode,
        fallbackReason: "Configured quota storage is unavailable",
      });
      expect(fallback).not.toHaveBeenCalled();
    },
  );

  it("warns when the working memory and tmpfs allowance exceed the host ceiling", () => {
    const mib = 1024 ** 2;
    const environment = {
      RENDERER_OUTPUT_MODE: "tmpfs",
      RENDERER_MEMORY_MAX_BYTES: String(512 * mib),
      RENDERER_MIN_AVAILABLE_MEMORY_BYTES: String(500 * mib),
    };
    expect(rendererOutputStatus({ backend: "tmpfs" }).warning).toMatch(
      /not recommended.*run out of memory/,
    );
    expect(tmpfsOutputPreflight(environment, 711 * mib)).toContain(
      "cannot cover",
    );
    expect(tmpfsOutputPreflight(environment, 712 * mib)).toBeUndefined();
  });

  it("keeps automatic setup available when the host cannot write its verification record", () => {
    const scratch = mkdtempSync(join(tmpdir(), "output-record-"));
    const logger = { warn: vi.fn<(message: string) => void>(), log: vi.fn() };
    try {
      const state = prepareRendererOutput(
        { ALLOW_ROOTFUL_DOCKER: "true", STORAGE_ROOT: scratch },
        {
          statePath: join(scratch, "missing-parent", "output.json"),
          logger,
        },
      );
      expect(state.backend).toBe("monitored");
      expect(
        logger.warn.mock.calls.some(([message]) =>
          message.includes("Could not record renderer output verification"),
        ),
      ).toBe(true);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
