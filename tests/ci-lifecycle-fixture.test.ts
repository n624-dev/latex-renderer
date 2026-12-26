import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runDockerFixture } from "../deploy/ci/lifecycle-docker-fixture.mjs";
import { acquireMutationLockForPath } from "../deploy/scripts/mutation-lock.mjs";
import { fixtureCommandTimeout } from "./helpers/fixture-timeout.js";

let root: string | undefined;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});
const adapter = () => ({
  runDocker: vi.fn<
    (args: readonly string[], timeout: number) => Promise<string>
  >(() => Promise.resolve("")),
  dockerStopVerified: vi.fn<(name: string) => Promise<void>>(() =>
    Promise.resolve(),
  ),
});

function waitForLockFixture(
  phase: "readiness" | "close",
  ...events: Promise<unknown[]>[]
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Lock fixture timed out waiting for ${phase}`)),
      phase === "readiness" ? fixtureCommandTimeout : 5_000,
    );
  });
  return Promise.race([...events, timeout]).finally(() => clearTimeout(timer));
}

describe("fixed CI lifecycle fixtures", () => {
  it("passes metacharacters only as Docker argv data", async () => {
    root = await mkdtemp(join(tmpdir(), "latex-lifecycle-data-"));
    const receipt = join(root, "receipt.json"),
      docker = adapter(),
      command = ["run", '$(touch sentinel);"\n</script>\\', "image"];
    await runDockerFixture(["render", receipt, ...command], docker);
    expect(docker.runDocker).toHaveBeenCalledExactlyOnceWith(command, 60_000);
    expect(JSON.parse(await readFile(receipt, "utf8"))).toEqual({
      draining: false,
      completed: true,
    });
    expect(await readdir(root)).toEqual(["receipt.json"]);
  });

  it("records draining and removes its signal listener after completion", async () => {
    root = await mkdtemp(join(tmpdir(), "latex-lifecycle-drain-"));
    const receipt = join(root, "receipt.json"),
      before = new Set(process.listeners("SIGTERM")),
      docker = adapter();
    docker.runDocker.mockImplementation(() => {
      const listeners = process
        .listeners("SIGTERM")
        .filter((listener) => !before.has(listener));
      expect(listeners).toHaveLength(1);
      (listeners[0] as () => void)();
      return Promise.resolve("");
    });
    await runDockerFixture(["render", receipt, "run", "image"], docker);
    expect(JSON.parse(await readFile(receipt, "utf8"))).toEqual({
      draining: true,
      completed: true,
    });
    expect(new Set(process.listeners("SIGTERM"))).toEqual(before);
  });

  it("keeps failure failed, writes no receipt and restores listeners", async () => {
    root = await mkdtemp(join(tmpdir(), "latex-lifecycle-fail-"));
    const docker = adapter(),
      before = process.listeners("SIGTERM");
    docker.runDocker.mockRejectedValue(new Error("fixture Docker failure"));
    await expect(
      runDockerFixture(["render", join(root, "receipt.json"), "run"], docker),
    ).rejects.toThrow("fixture Docker failure");
    expect(await readdir(root)).toEqual([]);
    expect(process.listeners("SIGTERM")).toEqual(before);
  });

  it("uses verified cleanup rather than generating another executable", async () => {
    const docker = adapter();
    await runDockerFixture(
      ["cleanup", "latex-render-job_ci_fixture-g1"],
      docker,
    );
    expect(docker.dockerStopVerified).toHaveBeenCalledExactlyOnceWith(
      "latex-render-job_ci_fixture-g1",
    );
    expect(docker.runDocker).not.toHaveBeenCalled();
  });

  it.each([
    { args: [] },
    { args: ["other", "value"] },
    { args: ["render", "receipt"] },
    { args: ["cleanup", "id", "extra"] },
  ])("rejects malformed fixture arguments: %j", async ({ args }) => {
    const docker = adapter();
    await expect(runDockerFixture(args, docker)).rejects.toThrow(
      "Invalid lifecycle Docker fixture arguments",
    );
    expect(docker.runDocker).not.toHaveBeenCalled();
    expect(docker.dockerStopVerified).not.toHaveBeenCalled();
  });

  it("bounds silent startup and clears the deadline on readiness", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const owner = new EventEmitter();
      const closed = once(owner, "close");
      const wait = () =>
        waitForLockFixture("readiness", once(owner, "message"), closed);
      const ready = wait();
      owner.emit("message", "ready");
      await expect(ready).resolves.toEqual(["ready"]);
      expect(vi.getTimerCount()).toBe(0);

      const stalled = expect(wait()).rejects.toThrow(
        "timed out waiting for readiness",
      );
      await vi.advanceTimersByTimeAsync(fixtureCommandTimeout);
      await stalled;
    } finally {
      vi.useRealTimers();
    }
  });

  it.skipIf(process.platform !== "linux")(
    "runs the checked-in lock fixture and keeps protection after parent death",
    async () => {
      root = await mkdtemp(join(tmpdir(), "latex-lifecycle-lock-"));
      const path = join(root, 'quoted-"\n.lock'),
        ready = join(root, "ready"),
        program = fileURLToPath(
          new URL("../deploy/ci/lifecycle-lock-fixture.mjs", import.meta.url),
        ),
        owner = spawn(process.execPath, [program, "hold", path, ready], {
          detached: true,
          stdio: ["ignore", "pipe", "pipe", "ipc"],
        });
      const closed = once(owner, "close");
      const terminate = (pid: number) => {
        try {
          process.kill(pid, "SIGKILL");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      };
      try {
        const event = await waitForLockFixture(
          "readiness",
          once(owner, "message"),
          closed,
        );
        expect(event[0]).toBe("ready");
        expect(await readFile(ready, "utf8")).toBe("ready");
        const children = (
          await readFile(
            `/proc/${owner.pid}/task/${owner.pid}/children`,
            "utf8",
          )
        )
          .trim()
          .split(/\s+/);
        expect(children).toHaveLength(1);
        const descendant = Number(children[0]);
        expect(descendant).toBeGreaterThan(0);
        const exited = once(owner, "exit");
        owner.kill("SIGKILL");
        await exited;
        await expect(acquireMutationLockForPath(path)).rejects.toMatchObject({
          code: "MUTATION_LOCK_BUSY",
        });
        terminate(descendant);
        let free = false;
        for (let n = 0; n < 100; n++) {
          try {
            const lock = await acquireMutationLockForPath(path);
            await lock.release();
            free = true;
            break;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "MUTATION_LOCK_BUSY")
              throw error;
            await delay(10);
          }
        }
        expect(free).toBe(true);
      } finally {
        // A failed readiness assertion may precede discovery of the child PID.
        if (owner.pid) terminate(-owner.pid);
        await waitForLockFixture("close", closed);
      }
    },
  );

  it("keeps CI executable source fixed instead of embedding serialized values", async () => {
    const source = await readFile(
      "deploy/ci/mutation-worker-lifecycle-e2e.mjs",
      "utf8",
    );
    expect(source).toContain('"deploy/ci/lifecycle-lock-fixture.mjs"');
    expect(source).toContain('"deploy/ci/lifecycle-docker-fixture.mjs"');
    expect(source).not.toContain("JSON.stringify(args)");
    expect(source).not.toContain("JSON.stringify(lockPath)");
    expect(source).not.toContain("JSON.stringify(receipt)");
    expect(source).not.toContain('"--input-type=module"');
    expect(source).not.toContain("await writeFile(");
  });
});
