import { spawnSync } from "node:child_process";
import { managedStable as version } from "./fixtures/managed-version.js";
import { UpdaterSlots } from "../deploy/scripts/updater-slots.mjs";
import {
  optionalStat,
  policyRoot,
} from "../deploy/scripts/host-mutation-boot.mjs";
import {
  hasPendingUpdaterActivation,
  updaterStatus,
} from "../deploy/scripts/updater-status.mjs";
import * as fs from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable, PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import {
  helperProgressPath,
  type OperationProgress,
} from "../deploy/scripts/update-manager-state.mjs";
import { defined } from "./helpers/assert-defined.js";
import { responseContract } from "./helpers/openapi-response.js";

const receipt = {
  at: "2026-12-24T10:00:00.000Z",
  id: "f".repeat(32),
  mode: "automatic",
  version: 1,
};
const hostState = "/var/lib/latex-renderer/update-manager";
const hostReleases = "/opt/latex-renderer/releases";
const token = "fixture-update-manager-token-00000000";
const notify = { channel: "stable", mode: "notify" };
const automatic = { ...notify, mode: "automatic" };
const stateRecovery =
  "Update Manager could not confirm durable storage. Restart the Update Manager and verify its state before retrying";
const operationRecovery =
  "Update Manager could not durably record the operation. Restart the Update Manager and inspect the active release before retrying";
type Reply = { status: number; body: unknown };

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function managerFixture(installed = version) {
  const expectedUpdater = {
    version: installed,
    slotId: "c".repeat(64),
    commit: "a".repeat(40),
  };
  const root = await fs.mkdtemp(join(tmpdir(), "update-manager-persistence-"));
  const statePath = join(root, "state.json");
  const tokenPath = join(root, "token");
  const releasePath = join(root, "releases", "fixture");
  const current = join(root, "current");
  await fs.mkdir(releasePath, { recursive: true });
  await fs.writeFile(
    join(releasePath, "package.json"),
    JSON.stringify({ version: installed }),
  );
  await fs.symlink(`${hostReleases}/fixture`, current);
  await fs.writeFile(tokenPath, token, { mode: 0o600 });

  // Redirect only the fixed host paths. The controller still opens, writes,
  // renames and reloads real files, including its operation journal.
  const recordPath = join(root, "preflight-policy.json");
  const owner = { uid: 0 };
  function local(path: string) {
    if (path === "/opt/latex-renderer/updater/preflight-policy.json")
      return recordPath;
    if (path === join(policyRoot, "intent.json"))
      return join(root, "intent.json");
    if (path === join(policyRoot, "completing"))
      return join(root, "completing");
    if (path.startsWith(`${hostState}/`) || path === hostState)
      return root + path.slice(hostState.length);
    if (path.startsWith(`${hostReleases}/`) || path === hostReleases)
      return join(root, "releases") + path.slice(hostReleases.length);
    if (path === "/opt/latex-renderer/current") return current;
    if (path === "/run/latex-renderer") return root;
    if (path === tokenPath) return path;
    if (path === helperProgressPath) return join(root, "helper-steps");
    throw new Error(`Unexpected Update Manager path: ${path}`);
  }
  const rename = vi.fn((source: string, destination: string) =>
    fs.rename(source, destination),
  );
  const sync = vi.fn((_path: string, perform: () => Promise<void>) =>
    perform(),
  );
  const observer = {
    enabled: false,
    compatible: true,
    requests: [] as string[],
  };
  vi.doMock("node:fs/promises", () => ({
    ...fs,
    chmod: (path: string, mode: number) => fs.chmod(local(path), mode),
    lstat: (path: string) => fs.lstat(local(path)),
    mkdir: (path: string, options: Parameters<typeof fs.mkdir>[1]) =>
      fs.mkdir(local(path), options),
    readdir: (path: string, options: Parameters<typeof fs.readdir>[1]) =>
      fs.readdir(local(path), options),
    readFile: (path: string, encoding: BufferEncoding) => {
      if (
        observer.enabled &&
        path === "/usr/local/libexec/privileged-runtime.py"
      )
        return Promise.resolve(
          Buffer.from(
            !observer.compatible ? "legacy" : "def _observe_ingress_status(",
          ),
        );
      return fs.readFile(local(path), encoding);
    },
    readlink: (path: string) => fs.readlink(local(path)),
    realpath: async (path: string) => {
      const mapped = local(path);
      const actual = await fs.realpath(mapped);
      return actual === mapped ? path : actual;
    },
    rename: (source: string, destination: string) =>
      rename(local(source), local(destination)),
    rm: (path: string, options: Parameters<typeof fs.rm>[1]) =>
      fs.rm(local(path), options),
    statfs: () => Promise.resolve({ bavail: 10_000_000, bsize: 4096 }),
    unlink: (path: string) => fs.unlink(local(path)),
    writeFile: (
      path: string,
      contents: string,
      options: Parameters<typeof fs.writeFile>[2],
    ) => fs.writeFile(local(path), contents, options),
    open: async (path: string, flags: string | number, mode?: number) => {
      const mapped = local(path);
      const handle = await fs.open(mapped, flags, mode);
      if (mapped === recordPath) {
        const info = await handle.stat();
        vi.spyOn(handle, "stat").mockResolvedValue(Object.assign(info, owner));
      }
      const perform = handle.sync.bind(handle);
      vi.spyOn(handle, "sync").mockImplementation(() => sync(mapped, perform));
      return handle;
    },
  }));

  const latest = deferred();
  const refreshStarted = deferred();
  const apply = deferred();
  vi.doMock("../deploy/scripts/github-json.mjs", () => ({
    githubJson: async (url: string) => {
      if (url.includes("/git/ref/"))
        return { object: { type: "commit", sha: "a".repeat(40) } };
      if (url.endsWith("/releases/latest")) {
        refreshStarted.resolve();
        await latest.promise;
      } else {
        expect(url.endsWith(`/releases/tags/v${version}`)).toBe(true);
        await apply.promise;
      }
      return {
        draft: false,
        prerelease: false,
        immutable: true,
        tag_name: `v${version}`,
        assets: [
          {
            name: `latex-renderer-server-${version}-managed.tar.gz`,
            size: 4096,
            digest: `sha256:${"a".repeat(64)}`,
            browser_download_url: `https://github.com/n624-dev/latex-renderer/releases/download/v${version}/latex-renderer-server-${version}-managed.tar.gz`,
          },
        ],
      };
    },
  }));
  const { acquireMutationLockOnHandle } = await vi.importActual<
    typeof import("../deploy/scripts/mutation-lock.mjs")
  >("../deploy/scripts/mutation-lock.mjs");
  const acquire = async () =>
    acquireMutationLockOnHandle(
      await fs.open(join(root, "mutation.lock"), "a+"),
    );
  vi.doMock("../deploy/scripts/mutation-lock.mjs", async (original) => ({
    ...(await original<typeof import("../deploy/scripts/mutation-lock.mjs")>()),
    acquireMutationLock: acquire,
  }));
  vi.doMock("../deploy/scripts/host-mutation-boot.mjs", () => ({
    policyRoot,
    readHostToolBundle: (path: string) => {
      if (!path.endsWith("/deploy/scripts/host-tools.mjs"))
        throw new Error("Unexpected slot bundle");
      return Promise.resolve({
        "privileged-runtime.py": "def _observe_ingress_status(",
      });
    },
    optionalStat: (path: string) => optionalStat(local(path)),
    ensureHostMutationReady: () => Promise.resolve(),
  }));
  vi.doMock("../deploy/scripts/server-toolchain-status.mjs", () => ({
    serverToolchainStatus: () => ({}),
  }));
  const recovery = { pending: false };
  const childProcess =
    await vi.importActual<typeof import("node:child_process")>(
      "node:child_process",
    );
  vi.doMock("node:child_process", async (original) => ({
    ...(await original<typeof import("node:child_process")>()),
    spawn: (command: string, args: string[], options: object) => {
      if (command !== "/usr/bin/sudo")
        return childProcess.spawn(command, args, options);
      if (observer.enabled) {
        expect(args).toEqual([
          "-n",
          "--",
          "/usr/local/libexec/latex-renderer-update-helper",
        ]);
        const child = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
        });
        child.stdin.on("data", (data: Buffer) => {
          observer.requests.push(data.toString());
          const { nonce } = JSON.parse(data.toString()) as { nonce: string };
          queueMicrotask(() => {
            child.stdout.write(
              JSON.stringify({
                version: 1,
                nonce,
                generation: "e".repeat(64),
                checkedAt: Date.now(),
                status: {
                  policy: "disabled",
                  eligibility: "disabled",
                  recovery: "none",
                },
              }),
            );
            child.emit("close", 0);
          });
        });
        return child;
      }
      return childProcess.spawn(process.execPath, [
        "-e",
        `process.stdin.on("data", data => process.exit(JSON.parse(data).verb === "check-policy-recovery" && ${!recovery.pending} ? 0 : 1))`,
      ]);
    },
  }));
  const hasPendingActivation = vi.fn(() => Promise.resolve(false));
  vi.doMock("../deploy/scripts/updater-status.mjs", async (original) => ({
    ...(await original<
      typeof import("../deploy/scripts/updater-status.mjs")
    >()),
    hasPendingSlot: hasPendingActivation,
    hasPendingUpdaterActivation: hasPendingActivation,
    updaterStatus: () => ({ status: "ready", running: expectedUpdater }),
  }));
  const intervals: ReturnType<typeof setInterval>[] = [];
  vi.doMock("node:timers", async (original) => {
    const timers = await original<typeof import("node:timers")>();
    return {
      ...timers,
      setInterval: (callback: () => void, delay: number) => {
        const interval = timers.setInterval(callback, delay);
        intervals.push(interval);
        return interval;
      },
    };
  });
  let server: Server | undefined;
  let activity: { pending: number } | undefined;
  vi.doMock("../deploy/scripts/http-idle-server.mjs", async (original) => ({
    ...(await original<
      typeof import("../deploy/scripts/http-idle-server.mjs")
    >()),
    // Exercise the actual HTTP dispatcher in process, without a host socket.
    startHttpService: (
      value: Server,
      {
        onListening,
        activity: currentActivity,
      }: { onListening: () => void; activity: { pending: number } },
    ) => {
      server = value;
      activity = currentActivity;
      onListening();
    },
  }));
  vi.stubEnv("UPDATE_MANAGER_TOKEN_FILE", tokenPath);
  vi.stubEnv("UPDATE_MANAGER_STATE_ROOT", hostState);
  vi.stubEnv("UPDATE_RELEASE_ROOT", hostReleases);
  vi.stubEnv("UPDATE_CURRENT_LINK", "/opt/latex-renderer/current");
  vi.stubEnv(
    "UPDATE_MANAGER_SOCKET",
    "/run/latex-renderer/update-manager.sock",
  );
  vi.stubEnv("LISTEN_FDS", "0");
  vi.stubEnv("UPDATE_DEPLOY_USER", "nobody");
  const clearIntervals = () =>
    intervals.splice(0).forEach((interval) => clearInterval(interval));
  const start = async () => {
    clearIntervals();
    await vi.waitFor(() => expect(activity?.pending ?? 0).toBe(0));
    vi.resetModules();
    if (process.getuid?.() === 0)
      vi.spyOn(process, "getuid").mockReturnValueOnce(1000);
    await import("../deploy/scripts/update-manager.mjs");
  };
  return {
    root,
    observer,
    owner,
    expectedUpdater,
    recovery,
    releasePath,
    recordPath,
    async preflight() {
      const releaseId = `v${installed}-${expectedUpdater.commit.slice(0, 12)}`;
      await fs.symlink(releasePath, join(root, "releases", releaseId));
      await fs.unlink(current);
      await fs.symlink(`${hostReleases}/${releaseId}`, current);
      await fs.writeFile(recordPath, JSON.stringify(receipt) + "\n", {
        mode: 0o644,
      });
      await fs.writeFile(
        statePath,
        JSON.stringify({ version: 1, policy: notify }),
      );
      await start();
    },
    async completedOperation(overrides = {}) {
      const id = "updop_fixture";
      await fs.writeFile(
        join(root, "operations", id + ".json"),
        JSON.stringify({
          id,
          status: "succeeded",
          type: "apply",
          expectedUpdater,
          ...overrides,
        }),
      );
      const saved = await this.disk();
      await fs.writeFile(
        statePath,
        JSON.stringify({
          ...saved,
          lastOperationId: id,
          policyRestoreOperationId: id,
        }),
      );
    },
    acquire,
    start,
    rename,
    sync,
    statePath,
    latest,
    refreshStarted,
    apply,
    hasPendingActivation,
    async disk(): Promise<Record<string, unknown>> {
      return JSON.parse(await fs.readFile(statePath, "utf8")) as Record<
        string,
        unknown
      >;
    },
    request(path: string, data?: unknown, bearer = token) {
      const input = Object.assign(
        Readable.from(data === undefined ? [] : [JSON.stringify(data)]),
        {
          method: data === undefined ? "GET" : "POST",
          url: `/v1/${path}`,
          headers: { authorization: `Bearer ${bearer}` },
        },
      );
      return new Promise<Reply>((resolve) => {
        let status = 0;
        defined(server).emit("request", input, {
          writeHead: (code: number) => {
            status = code;
          },
          end: (body: string) =>
            resolve({
              status,
              body: body ? (JSON.parse(body) as unknown) : null,
            }),
        });
      });
    },
    async close() {
      latest.resolve();
      apply.resolve();
      clearIntervals();
      try {
        await vi.waitFor(() => expect(activity?.pending ?? 0).toBe(0));
      } finally {
        vi.doUnmock("node:fs/promises");
        vi.doUnmock("node:timers");
        vi.doUnmock("node:child_process");
        for (const name of [
          "github-json",
          "host-mutation-boot",
          "mutation-lock",
          "server-toolchain-status",
          "updater-status",
          "http-idle-server",
        ])
          vi.doUnmock(`../deploy/scripts/${name}.mjs`);
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        await fs.rm(root, { recursive: true, force: true });
      }
    },
  };
}

it("serializes policy writes through file sync, rename and directory sync", async () => {
  const f = await managerFixture();
  const held = deferred();
  const entered = deferred();
  const directorySyncEntered = deferred();
  const directorySyncHeld = deferred();
  const pending: Promise<Reply>[] = [];
  try {
    await f.start();
    f.sync.mockClear().mockImplementation(async (path, perform) => {
      if (path === f.root) {
        directorySyncEntered.resolve();
        await directorySyncHeld.promise;
      }
      await perform();
    });
    f.rename.mockClear().mockImplementationOnce(async (source, destination) => {
      expect(destination).toBe(f.statePath);
      expect(dirname(source)).toBe(dirname(destination));
      expect(f.sync.mock.calls.map(([path]) => path)).toEqual([source]);
      expect(JSON.parse(await fs.readFile(source, "utf8"))).toMatchObject({
        policy: automatic,
      });
      entered.resolve();
      await held.promise;
      return fs.rename(source, destination);
    });
    const first = f.request("policy", automatic);
    pending.push(first);
    await Promise.race([
      entered.promise,
      first.then((response) => {
        throw new Error(
          `Policy returned before rename: ${JSON.stringify(response)}`,
        );
      }),
    ]);
    const second = f.request("policy", notify);
    const repeat = f.request("policy", notify);
    pending.push(second, repeat);
    expect(await f.request("state")).toMatchObject({
      status: 200,
      body: { policy: notify },
    });
    expect(await f.disk()).toMatchObject({ policy: notify });
    expect(f.rename).toHaveBeenCalledTimes(1);
    held.resolve();
    await Promise.race([
      directorySyncEntered.promise,
      first.then((response) => {
        throw new Error(
          `Policy returned before directory sync: ${JSON.stringify(response)}`,
        );
      }),
    ]);
    expect(await f.disk()).toMatchObject({ policy: automatic });
    expect(await f.request("state")).toMatchObject({
      body: { policy: notify },
    });
    expect(f.rename).toHaveBeenCalledTimes(1);
    directorySyncHeld.resolve();
    expect(await Promise.all(pending)).toEqual([
      { status: 200, body: automatic },
      { status: 200, body: notify },
      { status: 200, body: notify },
    ]);
    expect(f.rename).toHaveBeenCalledTimes(3);
    const persisted = await f.disk();
    expect(persisted).toMatchObject({ policy: notify });
    expect(await f.request("state")).toMatchObject({
      status: 200,
      body: persisted,
    });
    await f.start();
    expect(await f.request("state")).toMatchObject({
      status: 200,
      body: persisted,
    });
  } finally {
    held.resolve();
    directorySyncHeld.resolve();
    await Promise.allSettled(pending);
    await f.close();
  }
});

it("persists an interrupted automatic apply on startup without resetting the saved policy", async () => {
  const f = await managerFixture();
  try {
    await f.start();
    expect(await f.request("policy", automatic)).toEqual({
      status: 200,
      body: automatic,
    });
    const id = "updop_1700000000000_interrupted";
    const operationPath = join(f.root, "operations", `${id}.json`);
    await fs.writeFile(
      f.statePath,
      JSON.stringify({ ...(await f.disk()), lastOperationId: id }),
    );
    await fs.writeFile(
      operationPath,
      JSON.stringify({ id, type: "automatic-apply", status: "running" }),
    );
    await f.start();
    const persisted = await f.disk();
    expect(persisted).toMatchObject({
      policy: automatic,
      lastOperationId: id,
    });
    expect(persisted.lastError).toContain("restarted");
    expect(JSON.parse(await fs.readFile(operationPath, "utf8"))).toMatchObject({
      id,
      status: "failed",
      interrupted: true,
      error: persisted.lastError,
    });
    const state = await f.request("state");
    const details = await f.request(`operations/${id}?includeLog=0`);
    expect(state).toMatchObject({
      status: 200,
      body: { ...persisted, lastOperationOutcome: "interrupted" },
    });
    expect(details).toMatchObject({
      status: 200,
      body: {
        id,
        status: "failed",
        error: persisted.lastError,
        outcome: {
          application: "interrupted",
          updater: "not-confirmed",
          complete: false,
        },
      },
    });
    await f.start();
    expect(await f.request("state")).toEqual(state);
    expect(await f.request(`operations/${id}?includeLog=0`)).toEqual(details);

    await fs.writeFile(
      f.statePath,
      JSON.stringify({
        ...persisted,
        lastOperationId: "updop_newer",
        lastError: null,
      }),
    );
    await f.start();
    expect(await f.request(`operations/${id}?includeLog=0`)).toMatchObject({
      status: 200,
      body: {
        id,
        status: "failed",
        outcome: {
          application: "interrupted",
          updater: "historical",
          complete: false,
        },
      },
    });
  } finally {
    await f.close();
  }
});

// The administration API adds the tag to the replies of this manager.
const conform = responseContract("admin", ["ETag"]);
async function readSteps(
  f: Awaited<ReturnType<typeof managerFixture>>,
  id: string,
) {
  const { status, body } = await f.request(`operations/${id}?includeLog=0`);
  const operation = (await conform(
    "GET /updates/operations/{id}",
    Response.json(body, { status }),
    200,
  )) as {
    status: string;
    progress?: OperationProgress;
  };
  return {
    ...operation,
    steps: operation.progress?.steps.map((step) => `${step.id}:${step.status}`),
  };
}

it("records a failed check with the versions and keeps it across a restart", async () => {
  const f = await managerFixture();
  try {
    // Losing the display file must not affect the operation.
    await fs.mkdir(join(f.root, "progress.json"));
    await f.start();
    const accepted = (await f.request("apply", { version })).body as {
      id: string;
      progress: OperationProgress;
    };
    expect(accepted.progress.steps[0]).toMatchObject({
      id: "check",
      status: "running",
    });
    expect((await readSteps(f, accepted.id)).steps).toContain(
      "updater-check:planned",
    );
    f.apply.resolve();
    await vi.waitFor(async () =>
      expect((await readSteps(f, accepted.id)).status).toBe("failed"),
    );
    const failed = await readSteps(f, accepted.id);
    // The fixture already runs the requested version.
    expect(failed.progress).toMatchObject({
      fromVersion: version,
      toVersion: version,
    });
    expect(failed.steps).toEqual([
      "check:failed",
      ...[
        "download",
        "verify",
        "build",
        "backup",
        "preflight",
        "switch",
        "health",
        "finalize",
        "updater-wait",
        "updater-switch",
        "updater-check",
      ].map((id) => `${id}:not-run`),
    ]);
    await f.start();
    expect((await readSteps(f, accepted.id)).steps).toEqual(failed.steps);
  } finally {
    await f.close();
  }
});

it("shows the last helper step after an interruption and ignores another operation's steps", async () => {
  const f = await managerFixture();
  const id = "updop_1700000000000_steps";
  const journal = join(f.root, "operations", `${id}.json`);
  const at = (second: number) => `2026-12-01T00:00:0${second}.000Z`;
  const interrupt = async (progress: object | undefined, owner: string) => {
    await fs.writeFile(
      f.statePath,
      JSON.stringify({ ...(await f.disk()), lastOperationId: id }),
    );
    await fs.writeFile(
      journal,
      JSON.stringify({
        id,
        type: "apply",
        status: "running",
        startedAt: at(0),
      }),
    );
    await fs.writeFile(
      join(f.root, "progress.json"),
      JSON.stringify({ id, progress }),
    );
    await fs.writeFile(
      join(f.root, "helper-steps"),
      `${owner}\nbuild ${at(2)}\nbackup ${at(4)}\npreflight 2026-12-01T00:00:04Z\nswitch 2026-12-01T00:00:07Z\n`,
    );
  };
  const running = {
    steps: [
      { id: "check", status: "succeeded", startedAt: at(0), finishedAt: at(1) },
      { id: "verify", status: "running", startedAt: at(1) },
      ...["build", "backup", "preflight", "switch", "health", "finalize"].map(
        (step) => ({ id: step, status: "planned" }),
      ),
    ],
  };
  try {
    await f.start();
    // The helper can still work after the controller restarts.
    await interrupt(running, id);
    const lock = await f.acquire();
    await f.start();
    const recovering = await readSteps(f, id);
    expect(recovering.status).toBe("running");
    expect(recovering.steps?.slice(4, 8)).toEqual([
      "preflight:succeeded",
      "switch:running",
      "health:planned",
      "finalize:planned",
    ]);
    await lock.release();
    await f.start();
    const interrupted = await readSteps(f, id);
    expect(interrupted.status).toBe("failed");
    expect(interrupted.steps).toEqual([
      "check:succeeded",
      "verify:succeeded",
      "build:succeeded",
      "backup:succeeded",
      "preflight:succeeded",
      "switch:interrupted",
      "health:not-run",
      "finalize:not-run",
      "updater-wait:not-run",
      "updater-switch:not-run",
      "updater-check:not-run",
    ]);
    expect(interrupted.progress?.steps[2]).toMatchObject({
      startedAt: at(2),
      finishedAt: at(4),
    });

    await interrupt(running, "updop_1600000000000_other");
    await f.start();
    expect((await readSteps(f, id)).steps?.slice(0, 3)).toEqual([
      "check:succeeded",
      "verify:interrupted",
      "build:not-run",
    ]);

    // Journals and display files of earlier or damaged installations.
    for (const damaged of [
      undefined,
      { steps: [{ id: "check", status: "done" }] },
      { steps: "check" },
    ]) {
      await interrupt(damaged, id);
      await f.start();
      const old = await readSteps(f, id);
      expect(old.status).toBe("failed");
      expect(old).not.toHaveProperty("progress");
    }
  } finally {
    await f.close();
  }
});

it("records a scheduled check without admitting font work or reporting a release outcome", async () => {
  const f = await managerFixture();
  try {
    await f.start();
    f.latest.resolve();
    expect(await f.request("refresh", { scheduled: true })).toMatchObject({
      status: 200,
      body: { status: "up-to-date" },
    });
    // The scheduled record is persisted after sending the response.
    await vi.waitFor(async () => {
      expect(await f.disk()).toMatchObject({
        refreshEvents: [{ result: "success" }],
      });
    });
    expect(await f.disk()).not.toHaveProperty("pendingFont");
    await f.start();
    expect(await f.request("state")).toMatchObject({
      body: {
        version: 1,
        policy: notify,
        refreshEvents: [{ result: "success" }],
        activeOperationId: null,
        lastOperationId: null,
        lastOperationOutcome: null,
        lastError: null,
        auditOperations: [],
      },
    });
    expect(await fs.readdir(join(f.root, "operations"))).toEqual([]);
  } finally {
    await f.close();
  }
});

it("keeps v1 startup, audit and Apply independent of damaged font storage", async () => {
  const f = await managerFixture();
  try {
    const dir = join(f.root, "font-journal-v1");
    await fs.mkdir(dir, { mode: 0o700 });
    const pointer = join(dir, "pointer.json");
    await fs.writeFile(pointer, "{", { mode: 0o600 });
    await f.start();
    expect(await f.request("state")).toMatchObject({
      status: 200,
      body: {
        version: 1,
        lastOperationId: null,
        lastOperationOutcome: null,
        auditOperations: [],
        persistenceError: null,
      },
    });
    expect((await f.request("apply", { version })).status).toBe(202);
    expect(await f.disk()).not.toHaveProperty("pendingFont");
    expect(await fs.readFile(pointer, "utf8")).toBe("{");
  } finally {
    await f.close();
  }
});

it("preserves policy through refresh, apply bookkeeping and a failed persistence attempt", async () => {
  const f = await managerFixture();
  try {
    await f.start();
    const refresh = f.request("refresh", {});
    await Promise.race([
      f.refreshStarted.promise,
      refresh.then((response) => {
        throw new Error(`Refresh returned early: ${JSON.stringify(response)}`);
      }),
    ]);
    expect(await f.request("policy", automatic)).toEqual({
      status: 200,
      body: automatic,
    });
    const [applied, repeatedApply] = await Promise.all([
      f.request("apply", { version }),
      f.request("apply", { version }),
    ]);
    expect(applied).toMatchObject({
      status: 202,
      body: { status: "running" },
    });
    const id = (applied.body as { id: string }).id;
    expect(id).toMatch(/^updop_/);
    expect(repeatedApply).toMatchObject({
      status: 409,
      body: { error: { code: "UPDATE_OPERATION_ACTIVE" } },
    });
    expect(await f.request("policy", notify)).toMatchObject({
      status: 409,
      body: { error: { code: "UPDATE_OPERATION_ACTIVE" } },
    });
    f.apply.resolve();
    // The fixture release is already installed. This executes the apply
    // release and terminal state writers without entering host deployment.
    await vi.waitFor(async () => {
      expect(await f.request("activation-state")).toMatchObject({
        status: 200,
        body: {
          activeOperationId: null,
          lastError: `v${version} is already installed`,
        },
      });
    });
    f.latest.resolve();
    expect(await refresh).toMatchObject({
      status: 200,
      body: { status: "up-to-date" },
    });
    expect(await f.request(`operations/${id}?includeLog=0`)).toMatchObject({
      status: 200,
      body: { id, status: "failed", outcome: { application: "failed" } },
    });
    const committed = await f.disk();
    expect(committed).toMatchObject({
      policy: automatic,
      available: { version },
      lastOperationId: id,
      lastError: `v${version} is already installed`,
    });
    f.rename.mockImplementationOnce(async (source, destination) => {
      expect(destination).toBe(f.statePath);
      await fs.rm(source);
      return fs.rename(source, destination); // Exercise the real ENOENT path.
    });
    expect(await f.request("policy", notify)).toMatchObject({
      status: 503,
      body: { error: { code: "UPDATE_STATE_WRITE_FAILED" } },
    });
    expect(await f.disk()).toEqual(committed);
    expect(await f.request("state")).toMatchObject({
      status: 200,
      body: committed,
    });
    await f.start();
    expect(await f.request("state")).toMatchObject({
      status: 200,
      body: committed,
    });
    expect(await f.request(`operations/${id}?includeLog=0`)).toMatchObject({
      status: 200,
      body: { id, status: "failed" },
    });
    expect(await f.request("check", { version })).toMatchObject({
      status: 200,
      body: { version },
    });
    expect(await f.disk()).toMatchObject({
      policy: automatic,
      lastOperationId: id,
      lastError: null,
    });
    expect(await f.request("policy", notify)).toEqual({
      status: 200,
      body: notify,
    });
    expect(await f.disk()).toMatchObject({
      policy: notify,
      lastOperationId: id,
    });
  } finally {
    await f.close();
  }
});

it("keeps the old policy after a file sync failure and permits a retry", async () => {
  const f = await managerFixture();
  try {
    await f.start();
    const committed = await f.disk();
    f.rename.mockClear();
    f.sync.mockImplementationOnce((path) => {
      expect(path).toContain(`${f.statePath}.part-`);
      return Promise.reject(new Error("Injected file sync failure"));
    });
    expect(await f.request("policy", automatic)).toMatchObject({
      status: 503,
      body: { error: { code: "UPDATE_STATE_WRITE_FAILED" } },
    });
    expect(f.rename).not.toHaveBeenCalled();
    expect(await fs.readdir(f.root)).not.toContainEqual(
      expect.stringContaining(".part-"),
    );
    expect(await f.disk()).toEqual(committed);
    expect(await f.request("state")).toMatchObject({
      body: { ...committed, persistenceError: null },
    });
    expect(await f.request("policy", automatic)).toEqual({
      status: 200,
      body: automatic,
    });
    await f.start();
    expect(await f.disk()).toMatchObject({ policy: automatic });
    expect(await f.request("state")).toMatchObject({
      body: { policy: automatic, persistenceError: null },
    });
  } finally {
    await f.close();
  }
});

it("keeps the candidate controller read-only until bootstrap commits activation", async () => {
  const f = await managerFixture();
  try {
    await f.start();
    expect(await f.request("policy", automatic)).toEqual({
      status: 200,
      body: automatic,
    });
    const committed = await f.disk();
    f.hasPendingActivation.mockResolvedValue(true);
    vi.stubEnv("UPDATE_DEPLOY_USER", "");
    await expect(f.start()).rejects.toThrow(
      "/etc/latex-renderer/update-manager.env",
    );
    expect(await f.disk()).toEqual(committed);
    vi.stubEnv("UPDATE_DEPLOY_USER", "nobody");
    await f.start();
    expect(await f.request("state")).toMatchObject({
      status: 200,
      body: committed,
    });
    for (const [route, body] of [
      ["policy", notify],
      ["refresh", {}],
      ["rollback", {}],
    ] as const) {
      expect(await f.request(route, body)).toMatchObject({
        status: 409,
        body: { error: { code: "UPDATE_ACTIVATION_PENDING" } },
      });
    }
    expect(await f.disk()).toEqual(committed);
    f.hasPendingActivation.mockResolvedValue(false);
    expect(await f.request("policy", notify)).toEqual({
      status: 200,
      body: notify,
    });
    expect(await f.disk()).toMatchObject({ policy: notify });
  } finally {
    await f.close();
  }
});

it("reports an unconfirmed policy after rename and rejects further writes until restart", async () => {
  const f = await managerFixture();
  try {
    await f.start();
    f.sync.mockImplementation(async (path, perform) => {
      if (path === f.root) throw new Error("Injected directory sync failure");
      await perform();
    });
    const [failed, queued] = await Promise.all([
      f.request("policy", automatic),
      f.request("policy", notify),
    ]);
    expect(failed).toMatchObject({
      status: 503,
      body: { error: { code: "UPDATE_STATE_RECOVERY_REQUIRED" } },
    });
    expect(queued).toEqual(failed);
    const visible = await f.disk();
    expect(visible).toMatchObject({ policy: automatic });
    expect(await f.request("state")).toMatchObject({
      body: { ...visible, persistenceError: stateRecovery },
    });
    expect(await f.request("refresh", {})).toEqual(failed);
    expect(await f.request("apply", { version })).toEqual(failed);

    f.sync.mockImplementation((_path, perform) => perform());
    await f.start();
    expect(await f.request("state")).toMatchObject({
      body: { ...visible, persistenceError: null },
    });
    expect(await f.request("policy", notify)).toEqual({
      status: 200,
      body: notify,
    });
  } finally {
    await f.close();
  }
});

it("retains the admission journal when its state pointer is visible but unconfirmed", async () => {
  const f = await managerFixture();
  try {
    await f.start();
    f.sync.mockImplementation(async (path, perform) => {
      if (path === f.root) throw new Error("Injected admission sync failure");
      await perform();
    });
    expect(await f.request("apply", { version })).toMatchObject({
      status: 503,
      body: { error: { code: "UPDATE_STATE_RECOVERY_REQUIRED" } },
    });
    const { lastOperationId: id, available } = await f.disk();
    expect(id).toMatch(/^updop_/);
    expect(available).toBeNull();
    const journal = join(f.root, "operations", `${String(id)}.json`);
    expect(JSON.parse(await fs.readFile(journal, "utf8"))).toMatchObject({
      id,
      status: "running",
    });
    f.sync.mockImplementation((_path, perform) => perform());
    await f.start();
    expect(await f.request("state")).toMatchObject({
      body: { lastOperationId: id, lastOperationOutcome: "interrupted" },
    });
  } finally {
    await f.close();
  }
});

it("preserves the operation ID when its terminal journal write fails", async () => {
  const f = await managerFixture();
  try {
    await f.start();
    const applied = await f.request("apply", { version });
    expect(applied.status).toBe(202);
    const id = (applied.body as { id: string }).id;
    const journal = join(f.root, "operations", `${id}.json`);
    const journalSyncHeld = deferred();
    let journalSyncEntered = false;
    f.sync.mockImplementation(async (path, perform) => {
      if (path.startsWith(`${journal}.part-`)) {
        journalSyncEntered = true;
        await journalSyncHeld.promise;
        throw new Error("Injected journal sync failure");
      }
      await perform();
    });
    f.apply.resolve();
    try {
      await vi.waitFor(() => expect(journalSyncEntered).toBe(true));
      expect(await f.request(`operations/${id}?includeLog=0`)).toMatchObject({
        body: { id, status: "running" },
      });
    } finally {
      journalSyncHeld.resolve();
    }
    await vi.waitFor(async () => {
      expect(await f.request(`operations/${id}?includeLog=0`)).toMatchObject({
        body: {
          id,
          status: "unconfirmed",
          error: operationRecovery,
          outcome: { application: "unconfirmed", complete: false },
        },
      });
    });
    expect(await f.request("state")).toMatchObject({
      body: { lastOperationId: id, persistenceError: operationRecovery },
    });
    expect(await f.request("rollback", {})).toMatchObject({
      status: 503,
      body: { error: { code: "UPDATE_STATE_RECOVERY_REQUIRED" } },
    });
    expect(JSON.parse(await fs.readFile(journal, "utf8"))).toMatchObject({
      id,
      status: "running",
    });
    f.sync.mockImplementation((_path, perform) => perform());
    await f.start();
    expect(await f.request("state")).toMatchObject({
      body: {
        lastOperationId: id,
        persistenceError: null,
        lastOperationOutcome: "interrupted",
      },
    });
  } finally {
    await f.close();
  }
});

it("requires a ready target before admitting the first managed Apply", async () => {
  const f = await managerFixture();
  try {
    await fs.writeFile(
      join(f.root, "releases/fixture/package.json"),
      JSON.stringify({ version: "1.7.4" }),
    );
    await f.start();
    for (const result of [
      await f.request("policy", automatic),
      await f.request("apply", { version }),
    ])
      expect(result).toMatchObject({
        status: 409,
        body: { error: { code: "UPDATE_ACTIVATION_REQUIRED" } },
      });
    await (await f.acquire()).release();
    expect(await f.disk()).toMatchObject({
      policy: notify,
      lastOperationId: null,
    });
    expect(await fs.readdir(join(f.root, "operations"))).toEqual([]);
  } finally {
    await f.close();
  }
});

it("keeps Apply and automatic refresh closed through manual activation recovery", async () => {
  const f = await managerFixture();
  try {
    await f.start();
    expect((await f.request("policy", automatic)).status).toBe(200);
    const before = await f.disk();
    const root = join(f.root, "updater");
    const execute = (phase: string) =>
      spawnSync(
        process.execPath,
        ["tests/fixtures/bootstrap-interruption.mjs", root, phase],
        {
          encoding: "utf8",
          timeout: 15_000,
        },
      );
    const killed = execute("finish");
    expect(killed.signal, killed.stderr).toBe("SIGKILL");
    const slots = new UpdaterSlots(root);
    const selected = await slots.state();
    expect(selected.pending).toBeNull();
    const status = () =>
      updaterStatus({
        slots,
        runningRoot: join(root, "slots", selected.current),
      });
    expect(await status()).toMatchObject({
      status: "activating",
      pending: false,
      bootstrap: true,
    });
    f.hasPendingActivation.mockImplementation(() =>
      hasPendingUpdaterActivation(slots),
    );
    for (const [route, input] of [
      ["apply", { version }],
      ["refresh", {}],
    ] as const) {
      expect(await f.request(route, input)).toMatchObject({
        status: 409,
        body: { error: { code: "UPDATE_ACTIVATION_PENDING" } },
      });
    }
    // Admission can close between parsing the request and taking the lock.
    f.hasPendingActivation.mockResolvedValueOnce(false);
    expect(await f.request("apply", { version })).toMatchObject({
      status: 409,
      body: { error: { code: "UPDATE_ACTIVATION_PENDING" } },
    });
    await (await f.acquire()).release();
    for (const query of ["state", "activation-state"])
      expect(await f.request(query)).toMatchObject({
        status: 200,
        body: { activeOperationId: null, lastError: null },
      });
    expect(await fs.readdir(join(f.root, "operations"))).toEqual([]);
    expect(await f.disk()).toEqual(before);
    // A refresh already past the POST and release checks must recheck
    // automatic Apply under the same lock as explicit Apply.
    await fs.writeFile(
      join(f.root, "releases/fixture/package.json"),
      JSON.stringify({ version: version.replace(/\d+$/, "0") }),
    );
    f.hasPendingActivation
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false);
    f.latest.resolve();
    expect(await f.request("refresh", {})).toMatchObject({
      status: 409,
      body: { error: { code: "UPDATE_ACTIVATION_PENDING" } },
    });
    await (await f.acquire()).release();
    expect(await f.disk()).toMatchObject({
      available: { version },
      lastError: null,
      lastOperationId: null,
    });
    expect(await fs.readdir(join(f.root, "operations"))).toEqual([]);
    const resumed = execute("bootstrap-resume");
    expect(resumed.status, resumed.stderr).toBe(0);
    expect((await status()).status).toBe("ready");
    expect((await f.request("policy", notify)).status).toBe(200);
  } finally {
    await f.close();
  }
});

it("keeps automatic Apply closed across an interrupted preflight without changing policy", async () => {
  const f = await managerFixture(version.replace(/\d+$/, "0"));
  try {
    await f.preflight();
    await f.request("policy", { ...notify, preflight: true });
    await f.completedOperation();
    await f.start();
    const before = await f.disk();
    expect(before).toMatchObject({
      policy: automatic,
      policyPreflightId: receipt.id,
      policyEvents: [{ cause: "preflight" }, { cause: "restore" }],
    });
    const refresh = f.request("refresh", {});
    await f.refreshStarted.promise;
    await fs.writeFile(join(f.root, "intent.json"), "{}");
    f.latest.resolve();
    expect(await refresh).toMatchObject({ body: { status: "available" } });
    await fs.rename(join(f.root, "intent.json"), join(f.root, "completing"));
    await f.start();
    expect(await f.request("refresh", {})).toMatchObject({
      body: { status: "available" },
    });
    expect(await f.disk()).toMatchObject({
      policy: automatic,
      policyReason: null,
      policyPreflightId: receipt.id,
      policyEvents: before.policyEvents,
      lastOperationId: "updop_fixture",
    });
    expect(await fs.readdir(join(f.root, "operations"))).toEqual([
      "updop_fixture.json",
    ]);
    await fs.unlink(join(f.root, "completing"));
    expect(await f.request("refresh", {})).toMatchObject({
      body: { status: "started" },
    });
  } finally {
    await f.close();
  }
});

it("restores after confirmed Apply exactly once, including a restart before the save", async () => {
  const f = await managerFixture();
  try {
    await f.preflight();
    expect(await f.request("state")).toMatchObject({
      body: {
        policy: notify,
        policyReason: "preflight",
        policyEvents: [
          {
            cause: "preflight",
            oldMode: "automatic",
            newMode: "notify",
            id: receipt.id,
          },
        ],
      },
    });
    await f.request("policy", { ...notify, preflight: true });
    await f.completedOperation();
    f.hasPendingActivation.mockResolvedValue(true);
    await f.start();
    expect(await f.disk()).toMatchObject({ policy: notify });
    f.hasPendingActivation.mockResolvedValue(false);
    f.recovery.pending = true;
    await f.start();
    expect(await f.disk()).toMatchObject({ policy: notify });
    f.recovery.pending = false;
    f.rename.mockRejectedValueOnce(new Error("interrupted before rename"));
    await f.start();
    expect(await f.disk()).toMatchObject({ policy: notify });
    await f.start();
    const saved = await f.disk();
    expect(saved).toMatchObject({
      policy: automatic,
      policyReason: null,
      policyEvents: [
        { cause: "preflight" },
        { cause: "restore", oldMode: "notify", newMode: "automatic" },
      ],
    });
    await f.start();
    expect(await f.disk()).toEqual(saved);
  } finally {
    await f.close();
  }
});

it.each([notify, automatic])(
  "keeps an owner's explicit $mode choice across restarts",
  async (policy) => {
    const f = await managerFixture();
    try {
      await f.preflight();
      expect(await f.request("policy", policy)).toMatchObject({ status: 200 });
      await f.completedOperation();
      await f.start();
      expect(await f.request("state")).toMatchObject({
        body: {
          policy,
          policyReason: null,
          policyEvents: [{ cause: "preflight" }],
        },
      });
    } finally {
      await f.close();
    }
  },
);

it("does not restore for a failure, interruption, rollback, wrong slot or unmanaged app", async () => {
  const f = await managerFixture();
  try {
    await f.preflight();
    await f.request("policy", { ...notify, preflight: true });
    for (const operation of [
      { status: "failed" },
      { status: "failed", interrupted: true },
      { type: "rollback" },
      { expectedUpdater: { ...f.expectedUpdater, slotId: "b".repeat(64) } },
    ]) {
      await f.completedOperation(operation);
      await f.start();
      expect(await f.disk()).toMatchObject({ policy: notify });
    }
    await fs.writeFile(
      join(f.releasePath, "package.json"),
      '{"version":"1.7.8"}',
    );
    await f.completedOperation();
    await f.start();
    expect(await f.disk()).toMatchObject({ policy: notify });
  } finally {
    await f.close();
  }
});

it("defers automatic admission until a later refresh", async () => {
  const f = await managerFixture(version.replace(/\d+$/, "0"));
  try {
    await f.preflight();
    await f.request("policy", { ...notify, preflight: true });
    await f.completedOperation();
    f.hasPendingActivation.mockResolvedValue(true);
    await f.start();
    f.hasPendingActivation.mockResolvedValue(false);
    f.latest.resolve();
    expect(await f.request("refresh", {})).toMatchObject({
      body: { status: "available" },
    });
    expect(await f.disk()).toMatchObject({
      policy: automatic,
      lastOperationId: "updop_fixture",
    });
  } finally {
    await f.close();
  }
});

it("leaves a previous upgrade without a receipt in notify mode", async () => {
  const f = await managerFixture();
  try {
    await f.start();
    await f.completedOperation();
    await f.start();
    expect(await f.disk()).toMatchObject({ policy: notify });
    expect((await f.request("state")).body).not.toHaveProperty("policyEvents");
  } finally {
    await f.close();
  }
});

it("ignores malformed, unknown, oversized, linked and wrongly owned receipts", async () => {
  const f = await managerFixture();
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await f.preflight();
    for (const raw of [
      "{",
      JSON.stringify({ ...receipt, version: 2 }) + "\n",
      "x".repeat(513),
      JSON.stringify(receipt) + "\n",
      null,
    ]) {
      if (raw === null) {
        await fs.unlink(f.recordPath);
        await fs.symlink(f.statePath, f.recordPath);
      } else {
        await fs.writeFile(f.recordPath, raw);
        if (raw.includes('"version":1')) f.owner.uid = 123;
      }
      warning.mockClear();
      await f.start();
      expect(warning).toHaveBeenCalledWith(
        "Ignoring invalid preflight policy record",
      );
      expect((await f.request("state")).body).not.toHaveProperty(
        "policyReason",
        "preflight",
      );
    }
  } finally {
    await f.close();
  }
});

it.each([true, false])(
  "authenticates a read without policy, journal or log changes (matching guard %s)",
  async (compatible) => {
    const f = await managerFixture();
    try {
      await f.start();
      f.observer.enabled = true;
      f.observer.compatible = compatible;
      const nonce = "b".repeat(32);
      const route = "ingress-status?nonce=" + nonce;
      const before = await f.disk();
      const files = await fs.readdir(f.root, { recursive: true });
      f.rename.mockClear();
      expect((await f.request(route, undefined, "bad")).status).toBe(401);
      expect((await f.request(route, {})).status).toBe(503);
      expect((await f.request(route + "&path=/private")).status).toBe(503);
      expect(f.observer.requests).toEqual([]);
      const reply = await f.request(route);
      if (compatible) {
        expect(reply).toMatchObject({
          status: 200,
          body: { nonce, status: { policy: "disabled" } },
        });
        expect(f.observer.requests).toEqual([
          JSON.stringify({ verb: "ingress-status", nonce }) + "\n",
        ]);
      } else {
        expect(reply).toEqual({ status: 503, body: null });
        expect(f.observer.requests).toEqual([]);
      }
      expect(await f.request(route)).toEqual({ status: 503, body: null });
      expect(f.rename).not.toHaveBeenCalled();
      expect(await f.disk()).toEqual(before);
      expect(await fs.readdir(f.root, { recursive: true })).toEqual(files);
    } finally {
      await f.close();
    }
  },
);
