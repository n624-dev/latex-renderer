import { afterEach, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import {
  runtimeMode,
  managerIdleConfiguration,
} from "../deploy/scripts/runtime-mode.mjs";
import {
  acquireEngineLock,
  workerEngineCommand,
} from "../deploy/scripts/on-demand-engine.mjs";
import { idleContainerEngine } from "../deploy/scripts/idle-container-engine.mjs";
import { imageManagerNeedsRecovery } from "../deploy/scripts/manager-demand.mjs";
import { prepareUpdaterTransport } from "../deploy/scripts/updater-transport.mjs";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
function root() {
  const value = mkdtempSync(join(tmpdir(), "compact-runtime-"));
  roots.push(value);
  return value;
}
const compact = {
  RENDERER_RUNTIME_MODE: "compact",
  WORKER_IDLE_ENABLED: "true",
};

it("keeps classic as default and rejects partially enabled compact configurations", () => {
  expect(runtimeMode({})).toBe("classic");
  expect(managerIdleConfiguration({})).toEqual({
    enabled: false,
    timeoutMs: 900000,
  });
  expect(runtimeMode(compact)).toBe("compact");
  for (const env of [
    { RENDERER_RUNTIME_MODE: "other" },
    { RENDERER_RUNTIME_MODE: "compact" },
    { ...compact, HTTP_IDLE_ENABLED: "false" },
  ])
    expect(() => runtimeMode(env)).toThrow();
});

it.skipIf(process.platform === "win32")(
  "shares the engine lock among consumers and excludes shutdown until every FD closes",
  async () => {
    const path = join(root(), "engine.lock");
    writeFileSync(path, "", { mode: 0o640 });
    const one = await acquireEngineLock({ path }),
      two = await acquireEngineLock({ path });
    try {
      await expect(
        acquireEngineLock({ path, exclusive: true }),
      ).rejects.toMatchObject({ code: "ENGINE_BUSY" });
      await one.release();
      await expect(
        acquireEngineLock({ path, exclusive: true }),
      ).rejects.toMatchObject({ code: "ENGINE_BUSY" });
    } finally {
      await two.release();
    }
    const exclusive = await acquireEngineLock({ path, exclusive: true });
    try {
      await expect(acquireEngineLock({ path })).rejects.toMatchObject({
        code: "ENGINE_BUSY",
      });
    } finally {
      await exclusive.release();
    }
    const link = `${path}.link`;
    symlinkSync(path, link);
    await expect(acquireEngineLock({ path: link })).rejects.toThrow();
  },
);

it.skipIf(process.platform === "win32").each([0, 995])(
  "uses worker-owned Buildx metadata for engine history as UID %s",
  (uid) => {
    const identity = vi.spyOn(process, "getuid").mockReturnValue(uid);
    const calls: string[][] = [];
    const run = (
      command: string,
      args: string[],
      options: { env?: NodeJS.ProcessEnv | undefined },
    ) => {
      if (command === "/usr/bin/id") return "995\n";
      calls.push([command, ...args]);
      const environment =
        command === "/usr/sbin/runuser"
          ? Object.fromEntries(
              args
                .filter((arg) => arg.includes("="))
                .map((arg) => {
                  const split = arg.indexOf("=");
                  return [arg.slice(0, split), arg.slice(split + 1)];
                }),
            )
          : options.env;
      // Model historical root-owned buildx/ metadata: reading it is a failure,
      // not an empty build history that permits shutdown.
      if (
        environment?.BUILDX_CONFIG !==
        "/var/lib/latex-render-worker/.docker/buildx-worker"
      )
        throw new Error("Legacy Buildx metadata permission denied");
      expect(environment.DOCKER_CONFIG).toBe(
        "/var/lib/latex-render-worker/.docker",
      );
      expect(environment.DOCKER_HOST).toBe("unix:///run/user/995/docker.sock");
      expect(environment.HOME).toBe("/var/lib/latex-render-worker");
      return "Running\n";
    };
    try {
      expect(
        workerEngineCommand(
          "/usr/bin/docker",
          ["buildx", "--builder", "default", "history", "ls"],
          { run },
        ),
      ).toBe("Running\n");
      expect(calls).toHaveLength(1);
    } finally {
      identity.mockRestore();
    }
  },
);

it("leaves running, queued, failed and unknown container work untouched and rechecks engine shutdown", async () => {
  const path = join(root(), "db.sqlite3"),
    db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE jobs(status TEXT,lease_owner TEXT); CREATE TABLE job_preview_requests(status TEXT,lease_owner TEXT); CREATE TABLE source_tree_readers(id TEXT); CREATE TABLE source_trees(status TEXT)",
  );
  const release = vi.fn(async () => {}),
    acquire = () => Promise.resolve({ release });
  let engineState = "active",
    containers = "",
    builds = "";
  const command = vi.fn((_cmd: string, args: string[]) => {
    if (args.includes("show")) return engineState;
    if (args.includes("history")) return builds;
    if (args.includes("ls")) return containers;
    if (args.includes("stop")) {
      engineState = "inactive";
      return "";
    }
    throw new Error("Unexpected engine operation");
  });
  const service = vi.fn(
    () => "LoadState=loaded\nActiveState=inactive\nResult=success\n",
  );
  const options = {
    environment: { ...compact, DATABASE_PATH: path },
    acquireEngine: acquire,
    acquireMutation: acquire,
    service,
    command,
  };
  try {
    service.mockReturnValueOnce(
      "LoadState=loaded\nActiveState=active\nResult=success\n",
    );
    expect(await idleContainerEngine(options)).toEqual({ state: "busy" });
    expect(command).not.toHaveBeenCalled();
    db.exec("INSERT INTO jobs VALUES ('canceled','cleanup-owner')");
    expect(await idleContainerEngine(options)).toEqual({ state: "pending" });
    expect(command).not.toHaveBeenCalled();
    db.exec("DELETE FROM jobs");
    containers = "unknown-container";
    expect(await idleContainerEngine(options)).toEqual({ state: "containers" });
    expect(command.mock.calls.some(([, args]) => args.includes("stop"))).toBe(
      false,
    );
    containers = "";
    builds = "Running";
    expect(await idleContainerEngine(options)).toEqual({ state: "builds" });
    builds = "Unknown";
    expect(await idleContainerEngine(options)).toEqual({ state: "builds" });
    builds = "Completed\nError";
    expect(await idleContainerEngine(options)).toEqual({
      state: "idle",
      stopped: true,
    });
    expect(
      command.mock.calls.filter(([, args]) => args.includes("show")),
    ).toHaveLength(5);
    engineState = "failed";
    await expect(idleContainerEngine(options)).rejects.toThrow("unavailable");
    command.mockImplementation(() => {
      throw new Error("unreachable");
    });
    await expect(idleContainerEngine(options)).rejects.toThrow("unreachable");
    expect(release).toHaveBeenCalledTimes(16);
  } finally {
    db.close();
  }
});

it("uses durable operation state for watchdog wakeups and fails closed on corruption", async () => {
  const path = root();
  mkdirSync(join(path, "operations"));
  const state = join(path, "state.json");
  writeFileSync(
    state,
    JSON.stringify({ version: 1, desired: {}, lastOperationId: null }),
    { mode: 0o640 },
  );
  expect(await imageManagerNeedsRecovery(path)).toBe(false);
  const id = "imgop_1793636243673_abc12345",
    op = join(path, "operations", `${id}.json`);
  writeFileSync(
    state,
    JSON.stringify({ version: 1, desired: {}, lastOperationId: id }),
  );
  writeFileSync(op, JSON.stringify({ id, status: "running" }), { mode: 0o640 });
  expect(await imageManagerNeedsRecovery(path)).toBe(true);
  writeFileSync(op, JSON.stringify({ id, status: "succeeded" }));
  expect(await imageManagerNeedsRecovery(path)).toBe(false);
  writeFileSync(op, "broken");
  await expect(imageManagerNeedsRecovery(path)).rejects.toThrow();
  writeFileSync(
    state,
    JSON.stringify({ version: 1, desired: {}, lastOperationId: "../escape" }),
  );
  await expect(imageManagerNeedsRecovery(path)).rejects.toThrow("identity");
});

const dayMs = 24 * 60 * 60 * 1000;
function idleManager(issuedAt: number) {
  const path = root();
  mkdirSync(join(path, "operations"));
  const id = `imgop_${String(Math.trunc(issuedAt)).padStart(13, "0")}_abc12345`;
  writeFileSync(
    join(path, "state.json"),
    JSON.stringify({ version: 1, desired: {}, lastOperationId: id }),
    { mode: 0o640 },
  );
  return { path, id, record: join(path, "operations", `${id}.json`) };
}
function watchdog(stateRoot: string) {
  return spawnSync(
    process.execPath,
    ["deploy/scripts/watch-image-manager-operation.mjs"],
    {
      env: {
        PATH: process.env.PATH,
        ...compact,
        IMAGE_MANAGER_STATE_ROOT: stateRoot,
        IMAGE_MANAGER_TOKEN_FILE: join(stateRoot, "unused-token"),
      },
      encoding: "utf8",
      timeout: 20_000,
    },
  );
}

it("treats an operation record removed by retention as idle and keeps reporting other faults", async () => {
  const expired = idleManager(Date.now() - 30 * dayMs - 60_000);
  expect(await imageManagerNeedsRecovery(expired.path)).toBe(false);
  const idle = watchdog(expired.path);
  expect(idle.status, idle.stderr).toBe(0);
  expect(idle.stdout).toContain("image_operation_watchdog.idle");

  // A record that still exists is always read and validated.
  writeFileSync(
    expired.record,
    JSON.stringify({ id: expired.id, status: "running" }),
    { mode: 0o640 },
  );
  expect(await imageManagerNeedsRecovery(expired.path)).toBe(true);
  writeFileSync(expired.record, "broken");
  await expect(imageManagerNeedsRecovery(expired.path)).rejects.toThrow();
  writeFileSync(
    expired.record,
    JSON.stringify({ id: "imgop_other", status: "failed" }),
  );
  await expect(imageManagerNeedsRecovery(expired.path)).rejects.toThrow(
    "Corrupt image operation record",
  );
  rmSync(expired.record);

  // An unresolved activation journal is reported with or without the record.
  const journal = join(expired.path, "activation-journal.json");
  writeFileSync(
    journal,
    JSON.stringify({ version: 2, oldEnv: "", newImageId: "sha256:0" }),
    { mode: 0o640 },
  );
  expect(await imageManagerNeedsRecovery(expired.path)).toBe(true);
  writeFileSync(journal, JSON.stringify({ version: 2 }));
  await expect(imageManagerNeedsRecovery(expired.path)).rejects.toThrow(
    "Corrupt image activation journal",
  );

  // Retention cannot have removed a record this recent, so its absence is reported.
  const recent = idleManager(Date.now() - 30 * dayMs + 60_000);
  await expect(imageManagerNeedsRecovery(recent.path)).rejects.toMatchObject({
    code: "ENOENT",
  });
  const failed = watchdog(recent.path);
  expect(failed.status).not.toBe(0);
  expect(failed.stdout).not.toContain("image_operation_watchdog.idle");
});

it.skipIf(process.platform === "win32")(
  "keeps an idle manager quiet once the cleanup unit, or a removal at the tmpfiles retention age, takes its last operation record",
  async () => {
    const installed = "/var/lib/latex-renderer-image-manager";
    const unit = readFileSync(
      "deploy/systemd/latex-renderer-image-log-cleanup.service",
      "utf8",
    );
    const command = /^ExecStart=\/bin\/sh -c '([^']+)'$/m.exec(unit)?.[1];
    if (!command) throw new Error("Missing cleanup command");
    const rule = new RegExp(
      `^e ${installed}/operations - - - (\\d+)d$`,
      "m",
    ).exec(
      readFileSync(
        "deploy/tmpfiles.d/latex-renderer-image-manager.conf",
        "utf8",
      ),
    );
    // Neither policy may remove a record sooner than the demand check assumes.
    expect(command).toContain(
      `find ${installed}/operations -xdev -type f -mtime +30 -delete`,
    );
    expect(rule?.[1]).toBe("30");

    const finished = (issuedAt: number) => {
      const manager = idleManager(issuedAt);
      writeFileSync(
        manager.record,
        JSON.stringify({ id: manager.id, status: "succeeded" }),
        { mode: 0o640 },
      );
      utimesSync(manager.record, issuedAt / 1000, issuedAt / 1000);
      return manager;
    };
    const cleanup = (path: string) =>
      spawnSync("/bin/sh", ["-c", command.replaceAll(installed, path)], {
        encoding: "utf8",
      });

    // The daily cleanup unit removes the record once it is past retention.
    const old = finished(Date.now() - 32 * dayMs);
    expect(await imageManagerNeedsRecovery(old.path)).toBe(false);
    const removed = cleanup(old.path);
    expect(removed.status, removed.stderr).toBe(0);
    expect(existsSync(old.record)).toBe(false);
    expect(await imageManagerNeedsRecovery(old.path)).toBe(false);
    const idle = watchdog(old.path);
    expect(idle.status, idle.stderr).toBe(0);
    expect(idle.stdout).toContain("image_operation_watchdog.idle");

    // It keeps a record that is still inside retention.
    const kept = finished(Date.now() - 29 * dayMs);
    expect(cleanup(kept.path).status).toBe(0);
    expect(existsSync(kept.record)).toBe(true);
    expect(await imageManagerNeedsRecovery(kept.path)).toBe(false);

    // The tmpfiles rule is not run here. Its removal is simulated at the
    // age the rule configures.
    const aged = finished(Date.now() - Number(rule?.[1]) * dayMs - 60_000);
    rmSync(aged.record);
    expect(await imageManagerNeedsRecovery(aged.path)).toBe(false);
  },
);

it("keeps independent legacy Updater rollback usable and queues activation after the stop hook", async () => {
  const path = root();
  mkdirSync(join(path, "deploy/scripts"), { recursive: true });
  const slots = {
    state: () => Promise.resolve({ current: "verified-id" }),
    verify: vi.fn(() => Promise.resolve({ root: path })),
  };
  const run = vi.fn();
  await expect(
    prepareUpdaterTransport({ slots, action: "check", run }),
  ).rejects.toThrow("socket-capable");
  expect(run).not.toHaveBeenCalled();
  expect(await prepareUpdaterTransport({ slots, run })).toEqual({
    activated: false,
  });
  expect(run.mock.calls).toEqual([
    ["disable", "--now", "latex-renderer-update-manager.socket"],
    ["enable", "latex-renderer-update-manager.service"],
  ]);
  writeFileSync(
    join(path, "deploy/scripts/updater-socket-v1.mjs"),
    "export const updaterSocketProtocol = 1;",
  );
  run.mockClear();
  expect(
    await prepareUpdaterTransport({
      slots,
      action: "resume",
      compact: true,
      acquireLock: () => Promise.resolve({ release: () => Promise.resolve() }),
      isControllerActive: () => true,
      canStopController: () => Promise.resolve(true),
      run,
    }),
  ).toEqual({ activated: true });
  expect(run.mock.calls.at(-1)).toEqual([
    "start",
    "--no-block",
    "latex-renderer-update-manager.socket",
  ]);
  expect(slots.verify).toHaveBeenCalledWith("verified-id");
});
