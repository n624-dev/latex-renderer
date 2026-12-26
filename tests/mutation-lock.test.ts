import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  acquireMutationLockForPath,
  guardHostMutation,
} from "../deploy/scripts/mutation-lock.mjs";
import { acquireInheritedMutationLockForPath } from "../deploy/scripts/inherited-mutation-lock.mjs";

function terminateFixture(pid: number) {
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ESRCH"
    )
      throw error;
  }
}

describe("shared mutation lock", () => {
  let temporaryDirectory: string | undefined;

  afterEach(async () => {
    if (temporaryDirectory) {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "linux")(
    "releases denied mutation locks in both restore phases and admits changes after the receipt",
    async () => {
      const state = await mkdtemp(join(tmpdir(), "restore-admission-"));
      temporaryDirectory = state;
      const path = join(state, "mutation.lock");
      const acquire = async () =>
        guardHostMutation(
          await acquireInheritedMutationLockForPath(path),
          state,
          true,
        );
      const pending = join(state, "pending.json");
      const resume = join(state, "resume.json");
      await writeFile(pending, "{}");
      for (const journal of [pending, resume]) {
        if (journal === resume) await rename(pending, resume);
        await expect(acquire()).rejects.toMatchObject({
          code: "MUTATION_LOCK_BUSY",
          message:
            "Finish backup restore with sudo n624-latex server restore recover",
        });
        // Recovery still has to acquire the very same exclusive lock.
        const recovery = await acquireInheritedMutationLockForPath(path);
        await recovery.release();
      }
      await rename(resume, join(state, "last.json"));
      await (await acquire()).release();
    },
  );

  it.skipIf(process.platform !== "linux")(
    "keeps the inherited lock until the last real descendant exits after its owner is killed",
    async () => {
      temporaryDirectory = await mkdtemp(
        join(tmpdir(), "latex-inherited-lock-"),
      );
      const path = join(temporaryDirectory, "mutation.lock"),
        moduleUrl = new URL(
          "../deploy/scripts/inherited-mutation-lock.mjs",
          import.meta.url,
        ).href;
      const owner = spawn(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
      import {spawn} from 'node:child_process';
      import {acquireInheritedMutationLockForPath} from ${JSON.stringify(moduleUrl)};
      const lock=await acquireInheritedMutationLockForPath(process.argv[1]);
      const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore','ignore','ignore',lock.fd]});
      console.log(child.pid); setInterval(()=>{},1000);
    `,
          path,
        ],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let descendant: number | undefined;
      try {
        const [chunk] = (await once(owner.stdout, "data", {
          signal: AbortSignal.timeout(5000),
        })) as unknown[];
        descendant = Number(String(chunk).trim());
        expect(descendant).toBeGreaterThan(0);
        const exited = once(owner, "exit");
        owner.kill("SIGKILL");
        await exited;
        await expect(acquireMutationLockForPath(path)).rejects.toMatchObject({
          code: "MUTATION_LOCK_BUSY",
        });
        await expect(
          acquireInheritedMutationLockForPath(path),
        ).rejects.toMatchObject({ code: "MUTATION_LOCK_BUSY" });
        terminateFixture(descendant);
        let acquired = false;
        for (let n = 0; n < 100; n++) {
          try {
            const next = await acquireMutationLockForPath(path);
            await next.release();
            acquired = true;
            break;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "MUTATION_LOCK_BUSY")
              throw error;
            await delay(10);
          }
        }
        expect(acquired).toBe(true);
      } finally {
        if (owner.exitCode === null && owner.signalCode === null)
          owner.kill("SIGKILL");
        if (descendant) terminateFixture(descendant);
      }
    },
  );
  it.skipIf(process.platform !== "linux")(
    "closing one inherited descriptor does not unlock a descendant's reference",
    async () => {
      temporaryDirectory = await mkdtemp(
        join(tmpdir(), "latex-inherited-close-"),
      );
      const path = join(temporaryDirectory, "mutation.lock"),
        lock = await acquireInheritedMutationLockForPath(path);
      const child = spawn(
        process.execPath,
        ["-e", "console.log('ready');setInterval(()=>{},1000)"],
        { stdio: ["ignore", "pipe", "pipe", lock.fd] },
      );
      try {
        if (child.stdout === null) throw new Error("Fixture stdout is missing");
        await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
        await lock.release();
        await lock.release();
        await expect(acquireMutationLockForPath(path)).rejects.toMatchObject({
          code: "MUTATION_LOCK_BUSY",
        });
      } finally {
        const exited = once(child, "exit");
        child.kill("SIGKILL");
        await exited;
        await lock.release();
      }
      const next = await acquireMutationLockForPath(path);
      await next.release();
    },
  );

  it.skipIf(process.platform === "win32")(
    "rejects contention and permits reacquisition immediately after release",
    async () => {
      temporaryDirectory = await mkdtemp(
        join(tmpdir(), "latex-renderer-mutation-lock-"),
      );
      const lockPath = join(temporaryDirectory, "mutation.lock");
      const first = await acquireMutationLockForPath(lockPath);

      try {
        await expect(
          acquireMutationLockForPath(lockPath),
        ).rejects.toMatchObject({
          code: "MUTATION_LOCK_BUSY",
        });
      } finally {
        await first.release();
      }

      const second = await acquireMutationLockForPath(lockPath);
      await second.release();
    },
  );

  it.skipIf(process.platform !== "linux").each(["SIGKILL", "SIGTERM"] as const)(
    "releases the real lock when the owner exits with %s without finally",
    async (signal) => {
      temporaryDirectory = await mkdtemp(join(tmpdir(), "latex-lock-owner-"));
      const lockPath = join(temporaryDirectory, "mutation.lock");
      const moduleUrl = new URL(
        "../deploy/scripts/mutation-lock.mjs",
        import.meta.url,
      ).href;
      const owner = spawn(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import {acquireMutationLockForPath} from ${JSON.stringify(moduleUrl)};
         await acquireMutationLockForPath(process.argv[1]); console.log('ready');`,
          lockPath,
        ],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let helper: number | undefined;
      try {
        const [chunk] = (await once(owner.stdout, "data", {
          signal: AbortSignal.timeout(5000),
        })) as unknown[];
        expect(String(chunk).trim()).toBe("ready");
        const children = (
          await readFile(
            `/proc/${owner.pid}/task/${owner.pid}/children`,
            "utf8",
          )
        )
          .trim()
          .split(/\s+/);
        expect(children).toHaveLength(1);
        helper = Number(children[0]);
        await expect(
          acquireMutationLockForPath(lockPath),
        ).rejects.toMatchObject({ code: "MUTATION_LOCK_BUSY" });
        const exited = once(owner, "exit");
        owner.kill(signal);
        await exited;
        // EOF propagation is asynchronous; bounded polling checks availability,
        // never steals a lock and does not kill the helper to make the test pass.
        let released = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          try {
            const next = await acquireMutationLockForPath(lockPath);
            await next.release();
            released = true;
            break;
          } catch (error) {
            if (
              !(error instanceof Error) ||
              !("code" in error) ||
              error.code !== "MUTATION_LOCK_BUSY"
            )
              throw error;
            await delay(10);
          }
        }
        expect(released).toBe(true);
      } finally {
        if (owner.exitCode === null && owner.signalCode === null)
          owner.kill("SIGKILL");
        // Cleanup the known fixture child if this test is run against the old,
        // leaking implementation. Never target a production process or lock.
        if (helper) terminateFixture(helper);
      }
    },
  );
});

it.each(["directory", "file"])(
  "resumes lock preparation after creating the %s",
  async (step) => {
    const { chmod, mkdir, stat, writeFile } = await import("node:fs/promises");
    const {
      prepareRuntimeMutationLockForPath,
      openHostMutationLockForPath,
      acquireMutationLockOnHandle,
    } = await import("../deploy/scripts/mutation-lock.mjs");
    const root = await mkdtemp(join(tmpdir(), "mutation-retry-"));
    const directory = join(root, "protected");
    const path = join(directory, "mutation.lock");
    const rootUid = process.getuid?.() ?? 0;
    const gid = process.getgid?.() ?? 0;
    try {
      await mkdir(directory, { mode: 0o700 });
      if (step === "file") {
        await chmod(directory, 0o750);
        await writeFile(path, "", { mode: 0o600 });
      }
      await prepareRuntimeMutationLockForPath(directory, { rootUid, gid });
      expect((await stat(directory)).mode & 0o7777).toBe(0o750);
      expect((await stat(path)).mode & 0o7777).toBe(0o440);
      const selected = await openHostMutationLockForPath(directory, rootUid);
      const { rename } = await import("node:fs/promises");
      await rename(path, path + ".previous");
      await prepareRuntimeMutationLockForPath(directory, { rootUid, gid });
      await expect(acquireMutationLockOnHandle(selected)).rejects.toThrow(
        /identity changed/,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
