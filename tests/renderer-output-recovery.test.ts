import { execFileSync } from "node:child_process";
import { defined } from "./helpers/assert-defined.js";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as rendererOutput from "../apps/renderer-worker/src/renderer-output.js";
import {
  rendererOutputCleanupCommand,
  rendererOutputTerminator,
} from "../apps/renderer-worker/src/renderer-output.js";
import {
  assertRendererAdmission,
  diskOutputNeedsReset,
} from "../apps/renderer-worker/src/docker.js";
import { recoverOutputPools } from "../apps/renderer-worker/src/output-recovery.js";
import { loadWorkerConfig } from "../apps/renderer-worker/src/config.js";
import {
  rendererOutputFilesystem,
  rendererOutputPool,
  rendererOutputPools,
} from "../deploy/scripts/renderer-output-settings.mjs";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    lstat: async (path: string) =>
      Object.assign(await fs.lstat(path, { bigint: true }), { uid: 0n }),
  };
});

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

const job = `latex-render-job_${"a".repeat(32)}-g4`;
const preview = `latex-render-job_${"b".repeat(32)}-p2-g3`;
const inspection = `latex-render-inspect_${"c".repeat(32)}-inspect-g0`;
const probe = `latex-render-probe_${"d".repeat(32)}-g0`;

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "output-recovery-"));
  roots.push(root);
  const pool = join(root, "work");
  await mkdir(pool, { mode: 0o700 });
  vi.stubEnv("DATABASE_PATH", join(root, "db"));
  vi.stubEnv("STORAGE_ROOT", root);
  vi.stubEnv("RENDERER_IMAGE", `sha256:${"a".repeat(64)}`);
  vi.stubEnv("RENDERER_SECCOMP_PROFILE", join(root, "profile"));
  const config = loadWorkerConfig(null, null);
  config.outputPools = [
    {
      pool,
      filesystem: rendererOutputFilesystem(pool) ?? "unknown",
      inode: String((await lstat(pool)).ino),
    },
  ];
  const clear = vi.fn(
    async (_config: typeof config, _name: string, directory: string) => {
      await rm(directory, { recursive: true });
    },
  );
  const create = (name: string) => mkdir(join(pool, name));
  return { root, pool, config, clear, create };
}

it("reclaims old generations after a simulated restart while keeping active and unrelated output (mocked daemon and ownership)", async () => {
  const f = await fixture();
  for (const name of [job, preview, inspection, probe, "operator-data"])
    await f.create(name);
  await writeFile(join(f.pool, inspection, "partial"), "interrupted");
  await writeFile(join(f.pool, "operator-data", "document"), "keep");
  const saved = join(f.root, "saved");
  await mkdir(saved);
  await writeFile(join(saved, "artifact.pdf"), "published");
  const alias = `latex-render-job_${"e".repeat(32)}-g2`;
  await symlink(saved, join(f.pool, alias));
  const list = vi
    .fn<typeof import("../apps/renderer-worker/src/docker.js").runDocker>()
    .mockResolvedValueOnce("")
    .mockResolvedValueOnce(`${job}\n`);
  await expect(
    recoverOutputPools(f.config, { list, clear: f.clear }),
  ).rejects.toThrow("could not be recovered");
  expect(f.clear.mock.calls.map(([, name]) => name)).toEqual([inspection]);
  expect((await readdir(f.pool)).sort()).toEqual(
    [job, alias, "operator-data"].sort(),
  );
  expect(await readFile(join(saved, "artifact.pdf"), "utf8")).toBe("published");
});

it("preserves even empty areas until Docker proves absence, then retries (mocked daemon and ownership)", async () => {
  const f = await fixture();
  await f.create(probe);
  const list =
    vi.fn<typeof import("../apps/renderer-worker/src/docker.js").runDocker>();
  list.mockRejectedValueOnce(new Error("Daemon unavailable"));
  await expect(
    recoverOutputPools(f.config, { list, clear: f.clear }),
  ).rejects.toThrow("Daemon unavailable");
  expect(await readdir(f.pool)).toEqual([probe]);
  list.mockResolvedValue("");
  await recoverOutputPools(f.config, { list, clear: f.clear });
  expect(await readdir(f.pool)).toEqual([]);
  expect(f.clear).not.toHaveBeenCalled();
});

it("stops only a previously interrupted cleanup container before reopening its exact attempt (mocked daemon and ownership)", async () => {
  const f = await fixture();
  await f.create(inspection);
  await writeFile(join(f.pool, inspection, "partial"), "interrupted");
  const list = vi
    .fn<typeof import("../apps/renderer-worker/src/docker.js").runDocker>()
    .mockResolvedValueOnce(inspection)
    .mockResolvedValueOnce("");
  const stop = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  await recoverOutputPools(f.config, { list, stop, clear: f.clear });
  expect(stop).toHaveBeenCalledExactlyOnceWith(inspection);
  expect(f.clear).toHaveBeenCalledExactlyOnceWith(
    f.config,
    inspection,
    join(f.pool, inspection),
    false,
  );
});

it("stops the legacy whole-pool probe before reclaiming an older attempt (mocked upgrade and daemon)", async () => {
  const f = await fixture();
  await f.create(job);
  const list = vi
    .fn<typeof import("../apps/renderer-worker/src/docker.js").runDocker>()
    .mockResolvedValueOnce("")
    .mockResolvedValueOnce("latex-render-output-probe-g0")
    .mockResolvedValueOnce("");
  const stop = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  await recoverOutputPools(f.config, { list, stop, clear: f.clear });
  expect(stop).toHaveBeenCalledExactlyOnceWith("latex-render-output-probe-g0");
  expect(await readdir(f.pool)).toEqual([]);
});

it("retains former pools across a mode change and a rollback state without allocations (record fixture)", () => {
  const root = "/var/lib/latex-renderer/storage";
  const previous = {
    loopAllocation: { backend: "ext4-loop" as const, inode: "7" },
  };
  expect(
    rendererOutputPools(
      { backend: "monitored", configuredMode: "monitoring" },
      root,
      previous,
    ),
  ).toEqual([
    { pool: rendererOutputPool, inode: "7", filesystem: "ext4", project: 1847 },
  ]);
});

it("recovers an overlong attempt tree and makes its pool available again", async () => {
  const f = await fixture();
  await f.create(job);
  const attempt = join(f.pool, job);
  execFileSync("/usr/bin/perl", [
    "-e",
    `
    chdir($ARGV[0]) or die $!;
    for (1..24) {
      my $name = "x" x 200;
      mkdir($name) && chdir($name) or die $!;
    }
    mkdir("leaf", 0000) or die $!;
  `,
    attempt,
  ]);
  const [flag, script, , mode] = rendererOutputCleanupCommand();
  const list = vi
    .fn<typeof import("../apps/renderer-worker/src/docker.js").runDocker>()
    .mockResolvedValue("");
  const clear: typeof import("../apps/renderer-worker/src/docker.js").clearRendererOutputAttempt =
    async (_config, _name, directory) => {
      const marker = execFileSync(
        "/usr/bin/perl",
        [defined(flag), defined(script), directory, defined(mode)],
        { encoding: "utf8" },
      );
      expect(marker).toBe(rendererOutputTerminator);
      await rm(directory, { recursive: true });
    };
  try {
    delete f.config.outputMonitored;
    f.config.outputDisk = { pool: f.pool, blocks: 1, inodes: 40 };
    expect(diskOutputNeedsReset(f.config)).toBe(true);
    await recoverOutputPools(f.config, { list, clear, activeOnly: true });
    expect(await readdir(f.pool)).toEqual([]);
    expect(diskOutputNeedsReset(f.config)).toBe(false);
    const bin = join(f.root, "bin");
    await mkdir(bin);
    await writeFile(
      join(bin, "docker"),
      "#!/bin/sh\nif [ \"$1\" = run ]; then printf '\\0%.0s' 1 2 3 4 5 6 7 8 9 10 11 12 13; fi\n",
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`);
    const effective = {
      byteLimitEffective: true,
      fileCountLimitEffective: true,
    };
    const verify = vi
      .spyOn(rendererOutput, "assertRendererOutputDisk")
      .mockReturnValue(effective);
    const read = vi
      .spyOn(rendererOutput, "readOutputLimits")
      .mockReturnValue(effective);
    try {
      await expect(assertRendererAdmission(f.config)).resolves.toBeUndefined();
      expect(await readdir(f.pool)).toEqual([]);
    } finally {
      verify.mockRestore();
      read.mockRestore();
    }
  } finally {
    // Component-wise fixture removal also works when the implementation fails.
    execFileSync("/usr/bin/perl", [
      "-e",
      `
      exit unless chdir($ARGV[0]);
      my $name = "x" x 200;
      my $depth = 0;
      $depth++ while chdir($name);
      rmdir("leaf");
      while ($depth--) { chdir("..") or die $!; rmdir($name) or die $!; }
    `,
      attempt,
    ]);
  }
});
