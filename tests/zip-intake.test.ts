import { fixtureCommandTimeout } from "./helpers/fixture-timeout.js";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  reclaimZipIntake,
  withZipIntake,
} from "@latex-renderer/zip-validation";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { zipIntakeWorkspaces } from "./fixtures/zip-intake.js";

let storageRoot: string;
const busy = { code: "ZIP_INTAKE_BUSY", status: 503 };
const small = { bytes: 1, inodes: 1 };
const execFileAsync = promisify(execFile);

beforeEach(async () => {
  storageRoot = await mkdtemp(join(tmpdir(), "zip-intake-"));
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(storageRoot, { recursive: true, force: true });
});

it("gives a waiting large request a turn across processes as small requests keep arriving", async () => {
  const slots = await Promise.all(
    ["a", "b", "c"].map((userId) => holdIntake(userId, small)),
  );
  const large = { bytes: 513 * 1024 ** 2, inodes: 1, requestKey: "old" };
  try {
    await expect(childProbe("large", large)).resolves.toBe(busy.code);
    for (const slot of slots) {
      slot.finish.resolve(undefined);
      await slot.result;
      await expect(childProbe("small", small)).resolves.toBe(busy.code);
    }
    await expect(
      childProbe("large", { ...large, requestKey: "new" }),
    ).resolves.toBe(busy.code);
    await expect(probe("large", large)).resolves.toBe("admitted");
    await expect(probe("small", small)).resolves.toBe("admitted");
  } finally {
    for (const slot of slots) slot.finish.resolve(undefined);
    await Promise.all(slots.map((slot) => slot.result));
  }
});

it("expires an abandoned exclusive turn", async () => {
  const slot = await holdIntake("a", small);
  try {
    await expect(
      probe("large", {
        bytes: 513 * 1024 ** 2,
        inodes: 1,
        requestKey: "large",
      }),
    ).rejects.toMatchObject(busy);
    await expect(probe("b", small)).rejects.toMatchObject(busy);
    vi.setSystemTime(Date.now() + 11_000);
    await expect(probe("b", small)).resolves.toBe("admitted");
  } finally {
    slot.finish.resolve(undefined);
    await slot.result;
  }
});

it.each(["100000", "200000"])(
  "leaves a slot available when a large request cannot fit after draining (volume blocks %s)",
  async (totalBlocks) => {
    const slot = await holdIntake("a", small);
    const stats = ["0", "100000", totalBlocks];
    try {
      const large = { bytes: 513 * 1024 ** 2, inodes: 1, requestKey: "large" };
      await expect(childProbe("large", large, stats)).resolves.toBe(busy.code);
      await expect(childProbe("small", small, stats)).resolves.toBe("admitted");
    } finally {
      slot.finish.resolve(undefined);
      await slot.result;
    }
  },
);

it("grants no turn when only a published archive would make enough room", async () => {
  const large = { bytes: 513 * 1024 ** 2, inodes: 1, requestKey: "large" };
  const stats = ["0", "100000", "1000000"];
  // The archive stays on disk after the running intake ends.
  const slot = await holdIntake("a", {
    ...small,
    destination: { directory: storageRoot, bytes: 200 * 1024 ** 2, inodes: 1 },
  });
  try {
    await expect(childProbe("large", large, stats)).resolves.toBe(busy.code);
    await expect(childProbe("small", small, stats)).resolves.toBe("admitted");
  } finally {
    slot.finish.resolve(undefined);
    await slot.result;
  }
  const workspace = await holdIntake("a", {
    bytes: 200 * 1024 ** 2,
    inodes: 1,
  });
  try {
    await expect(childProbe("large", large, stats)).resolves.toBe(busy.code);
    await expect(childProbe("small", small, stats)).resolves.toBe(busy.code);
  } finally {
    workspace.finish.resolve(undefined);
    await workspace.result;
  }
});

it("does not share a turn between operations without a request key", async () => {
  const turn = join(storageRoot, ".zip-intake", "exclusive.json");
  const large = { bytes: 513 * 1024 ** 2, inodes: 1 };
  const slot = await holdIntake("a", small);
  try {
    await expect(probe("large", large)).rejects.toMatchObject(busy);
    // Nobody could claim this turn, so it must not hold others back.
    await expect(probe("large", small)).resolves.toBe("admitted");
    // An earlier version can leave a turn without a key.
    const now = Date.now();
    await writeFile(
      turn,
      JSON.stringify({
        userId: "large",
        deadline: now + 300_000,
        expiresAt: now + 10_000,
      }),
    );
    await expect(probe("large", small)).rejects.toMatchObject(busy);
    vi.setSystemTime(now + 11_000);
    await expect(probe("large", small)).resolves.toBe("admitted");
  } finally {
    slot.finish.resolve(undefined);
    await slot.result;
  }
});

it.each([
  ["0", "100000", "admitted"],
  ["1", "100000", busy.code],
  ["0", "0", busy.code],
] as const)(
  "checks available space with inode pool %s and available blocks %s",
  async (files, blocks, result) => {
    await expect(childProbe("user", small, [files, blocks])).resolves.toBe(
      result,
    );
  },
);

it("bounds concurrent intake across different users and cleans up after a failure", async () => {
  const slots = await Promise.all(
    ["a", "b", "c"].map((userId) => holdIntake(userId, small)),
  );
  try {
    await reclaimZipIntake(storageRoot);
    await expect(zipIntakeWorkspaces(storageRoot)).resolves.toHaveLength(3);
    await expect(probe("d", small)).rejects.toMatchObject(busy);
    const failure = new Error("Input could not be processed");
    const first = slots[0];
    if (!first) throw new Error("Expected a running intake");
    first.finish.resolve(failure);
    await expect(first.result).resolves.toBe(failure);
    await expect(probe("d", small)).resolves.toBe("admitted");
  } finally {
    for (const slot of slots) slot.finish.resolve(undefined);
    await Promise.all(slots.map((slot) => slot.result));
  }
  await expect(zipIntakeWorkspaces(storageRoot)).resolves.toEqual([]);
});

it.each([
  ["bytes", { bytes: 300 * 1024 ** 2, inodes: 1 }],
  ["inodes", { bytes: 1, inodes: 17_000 }],
] as const)(
  "reserves aggregate %s even when intake slots are free",
  async (_name, footprint) => {
    const slot = await holdIntake("a", footprint);
    try {
      await expect(probe("b", footprint)).rejects.toMatchObject(busy);
      await expect(probe("b", small)).resolves.toBe("admitted");
    } finally {
      slot.finish.resolve(undefined);
      await slot.result;
    }
    await expect(probe("b", footprint)).resolves.toBe("admitted");
  },
);

it("shares reservations across processes and reclaims staging after a process exits", async () => {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
        import { writeFile } from "node:fs/promises";
        import { join } from "node:path";
        import { withZipIntake } from "@latex-renderer/zip-validation";

        await withZipIntake(process.argv[1], "a", { bytes: 300 * 1024 ** 2, inodes: 1 }, async (root) => {
          await writeFile(join(root, "staged.zip"), "fixture");
          process.stdout.write("ready");
          await new Promise(() => setInterval(() => {}, 1000));
        });
      `,
      storageRoot,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const exited = once(child, "close");
  const footprint = { bytes: 300 * 1024 ** 2, inodes: 1 };
  try {
    await Promise.race([
      once(child.stdout, "data"),
      exited.then(() => {
        throw new Error("Intake process exited before staging its archive");
      }),
    ]);
    await expect(probe("b", footprint)).rejects.toMatchObject(busy);
    await expect(zipIntakeWorkspaces(storageRoot)).resolves.toHaveLength(1);
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
  await expect(probe("b", footprint)).resolves.toBe("admitted");
  await expect(zipIntakeWorkspaces(storageRoot)).resolves.toEqual([]);
});

async function holdIntake(
  userId: string,
  footprint: Parameters<typeof withZipIntake>[2],
) {
  const entered = deferred<undefined>();
  const finish = deferred<Error | undefined>();
  const result = withZipIntake(storageRoot, userId, footprint, async (path) => {
    await writeFile(join(path, "staged.zip"), "fixture");
    entered.resolve(undefined);
    const error = await finish.promise;
    if (error) throw error;
  }).catch((error: unknown) => {
    entered.reject(error);
    return error;
  });
  await entered.promise;
  return { finish, result };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

type TestFootprint = typeof small & { requestKey?: string };

function probe(userId: string, footprint: TestFootprint) {
  return withZipIntake(storageRoot, userId, footprint, () =>
    Promise.resolve("admitted"),
  );
}

async function childProbe(
  userId: string,
  footprint: TestFootprint,
  stats: readonly string[] = [],
) {
  const { stdout } = await execFileAsync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";

      const [root, userId, footprint, files, blocks, totalBlocks = blocks] = process.argv.slice(1);
      if (files !== undefined) {
        fs.statfs = async () => ({
          files: BigInt(files), ffree: 0n, bsize: 4096n,
          blocks: BigInt(totalBlocks), bavail: BigInt(blocks),
        });
        syncBuiltinESMExports();
      }
      const { withZipIntake } = await import("@latex-renderer/zip-validation");
      try {
        process.stdout.write(await withZipIntake(root, userId, JSON.parse(footprint), async () => "admitted"));
      } catch (error) {
        if (error.code !== "ZIP_INTAKE_BUSY") throw error;
        process.stdout.write(error.code);
      }
    `,
      storageRoot,
      userId,
      JSON.stringify(footprint),
      ...stats,
    ],
    { timeout: fixtureCommandTimeout },
  );
  return stdout;
}
