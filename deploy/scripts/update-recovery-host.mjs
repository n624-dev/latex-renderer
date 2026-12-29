import {
  controlService,
  httpServiceStatus,
  httpSocketUnit,
} from "./http-services.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { execFileSync } from "node:child_process";
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RecoveryStore, recoveryPolicy } from "./update-recovery.mjs";
import {
  inheritedMutationStdio,
  acquireInheritedMutationLock,
  acquireInheritedMutationLockForPath,
  withInheritedMutationLock,
} from "./inherited-mutation-lock.mjs";
import {
  assertRecoveryCollection,
  collectHostReleaseArtifacts,
  collectHelperStages,
} from "./release-retention.mjs";

const root = "/var/lib/latex-renderer-update-recovery";
const applicationStorage = "/var/lib/latex-renderer/storage";
const timers = [
  "backup",
  // Stopping the hourly timer also stops its dependent cleanup follow-up.
  "cleanup",
  "audit-export",
  "update-refresh",
  "image-refresh",
  "image-operation-watchdog",
  "worker-reconcile",
  "engine-idle",
  "image-log-cleanup",
  "lan-renew",
].map((name) => `latex-renderer-${name}.timer`);
const writers = [
  "lan-https",
  "lan-renew",
  "lan-authority",
  "ingress",
  "standalone-gateway",
  "api",
  "internal-api",
  "admin-api",
  "admin-web",
  "web",
  "remote-mcp",
  "worker",
].map((name) => `latex-renderer-${name}.service`);
const maintenance = ["backup", "cleanup", "audit-export"].map(
  (name) => `latex-renderer-${name}.service`,
);
export { timers, writers, maintenance, rawSystemctl, restoreUnits };
const units = [...timers, ...writers, "latex-renderer-status.socket"];
function validateJournal(value) {
  if (
    value?.format !== 1 ||
    !Array.isArray(value.units) ||
    value.units.length > units.length ||
    new Set(value.units).size !== value.units.length ||
    value.units.some((unit) => !units.includes(unit)) ||
    !Number.isSafeInteger(value.owner?.pid) ||
    value.owner.pid < 1 ||
    !/^[0-9]{1,32}$/.test(value.owner.start ?? "") ||
    typeof value.owner.boot !== "string" ||
    !/^[A-Za-z0-9-]{1,128}$/.test(value.owner.boot) ||
    !(
      value.pointId === null ||
      (typeof value.pointId === "string" &&
        /^rp-[0-9]{13}-[a-f0-9]{12}$/.test(value.pointId))
    )
  )
    throw new Error("Corrupt recovery operation journal");
  return value;
}

const rawSystemctl = (...args) =>
  execFileSync("/usr/bin/systemctl", args, {
    encoding: "utf8",
    timeout: 15 * 60_000,
    stdio: inheritedMutationStdio(["pipe", "pipe", "pipe"]),
  });
const systemctl = (...args) => {
  if (["stop", "start"].includes(args[0]) && args.length === 2)
    return controlService(args[0], args[1], { run: rawSystemctl });
  return rawSystemctl(...args);
};
const active = (unit) => {
  if (httpSocketUnit(unit))
    return httpServiceStatus(unit, { run: rawSystemctl, aliases: false })
      .active;
  const properties = systemctl(
    "show",
    "--property=ActiveState",
    ...(maintenance.includes(unit) ? ["--property=Job"] : []),
    unit,
  );
  const state = /^ActiveState=(\w+)$/m.exec(properties)?.[1];
  if (
    !["active", "inactive", "failed", "activating", "deactivating"].includes(
      state,
    )
  )
    throw new Error("Cannot determine recovery unit state");
  // A timer can queue a start just before the stop takes effect. The queued
  // service may still be inactive, so look for its Job in the same snapshot.
  return (
    ["active", "activating", "deactivating"].includes(state) ||
    /^Job=[1-9]\d*$/m.test(properties)
  );
};
async function privateJson(path) {
  const info = await lstat(path);
  if (
    !info.isFile() ||
    info.uid !== 0 ||
    info.mode & 0o077 ||
    info.size > 64 * 1024 ||
    (await realpath(path)) !== path
  )
    throw new Error(
      "Recovery configuration/journal is not private root-owned data",
    );
  return JSON.parse(await readFile(path, "utf8"));
}
// Project only the public point ID. Reading the dashboard must not hash archives.
export async function pendingUpdatePoint() {
  try {
    const journal = validateJournal(
      await privateJson(join(root, "operation.json")),
    );
    return { id: journal.pointId };
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
async function storeForHost() {
  let settings = {};
  try {
    settings = await privateJson("/etc/latex-renderer/update-recovery.json");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  // Both capacity passes inside create() and successful postflight GC can
  // discard older points. Status and interrupted recovery only read them.
  return new RecoveryStore(
    root,
    recoveryPolicy(settings),
    assertRecoveryCollection,
  );
}
async function ownerIdentity(pid = process.pid) {
  const stat = await readFile(`/proc/${pid}/stat`, "utf8");
  return {
    pid,
    boot: (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim(),
    start: stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19],
  };
}
// The v1.7.2 updater cannot pass the previously active units to the new
// deployment driver. Its live, private recovery journal records them instead.
export async function wasIngressActiveBeforeSnapshot({
  readJournal = () => privateJson(join(root, "operation.json")),
  owner = ownerIdentity,
} = {}) {
  try {
    const journal = validateJournal(await readJournal());
    if (
      journal.pointId &&
      JSON.stringify(await owner(journal.owner.pid)) ===
        JSON.stringify(journal.owner)
    )
      return journal.units.includes("latex-renderer-ingress.service");
  } catch (error) {
    if (!["ENOENT", "ESRCH"].includes(error.code)) throw error;
  }
  return false;
}

async function restoreUnits(original, run = systemctl) {
  const errors = [];
  // Start applications before timers, and attempt every restoration even when
  // an individual unit fails. Never turn on a previously inactive unit here.
  for (const unit of [...original].sort(
    (a, b) => Number(a.endsWith(".timer")) - Number(b.endsWith(".timer")),
  )) {
    try {
      run("start", unit);
    } catch {
      errors.push(unit);
    }
  }
  if (errors.length)
    throw new Error(
      `RECOVERY_REVIEW_REQUIRED: Recovery could not restore units: ${errors.join(", ")}`,
    );
}

const agent = "latex-renderer-public-mcp-agent.service";

// The remote MCP socket starts the enabled agent. Keep an agent that was
// stopped by hand down until the units are restored. The condition also ends
// with this process. Returns a function that removes it.
export async function holdStoppedAgent(
  run = rawSystemctl,
  directory = `/run/systemd/system/${agent}.d`,
) {
  const state = run("show", "--property=ActiveState,UnitFileState", agent);
  if (
    !/^ActiveState=inactive$/m.test(state) ||
    !/^UnitFileState=enabled$/m.test(state)
  )
    return undefined;
  const path = join(directory, "90-recovery.conf");
  const release = async () => {
    await rm(path, { force: true });
    run("daemon-reload");
  };
  await mkdir(directory, { recursive: true, mode: 0o755 });
  await writeFile(path, `[Unit]\nConditionPathExists=!/proc/${process.pid}\n`, {
    mode: 0o644,
  });
  try {
    run("daemon-reload");
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
  return release;
}

// Injection is for isolated tests; the privileged CLI exposes no paths, unit
// names, executable arguments, or untrusted helper verbs.
export async function withQuiescedRecovery(
  {
    store,
    create,
    inspect = active,
    run = systemctl,
    owner = ownerIdentity,
    preflight,
    zipIntake,
    holdAgent,
  },
  action,
) {
  await store.initialize();
  const journalPath = join(store.root, "operation.json");
  try {
    const entry = await lstat(journalPath);
    if (
      !entry.isFile() ||
      entry.uid !== process.getuid() ||
      entry.mode & 0o077 ||
      entry.size > 64 * 1024
    )
      throw new Error("Unsafe recovery operation journal");
    const previous = validateJournal(
      JSON.parse(await readFile(journalPath, "utf8")),
    );
    let running;
    try {
      running = await owner(previous.owner.pid);
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error;
    }
    if (running && JSON.stringify(running) === JSON.stringify(previous.owner))
      throw new Error("RECOVERY_BUSY: previous owner is still running");
    await restoreUnits(previous.units, run);
    if (previous.pointId)
      throw new Error(
        "RECOVERY_REVIEW_REQUIRED: inspect the interrupted deployment before acknowledging its recovery point",
      );
    await rm(journalPath);
    await store.sync();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  // Reject known deployment preconditions before stopping services or making
  // a protected recovery point. A failed action after that point still needs
  // explicit operator review; this check does not weaken that boundary.
  await preflight?.();
  const original = units.filter(inspect);
  const journal = {
    format: 1,
    owner: await owner(),
    units: original,
    pointId: null,
  };
  await store.atomic("operation.json", journal);
  let point,
    releaseAgent,
    completed = false;
  try {
    // Without the active socket, the agent stopped together with it.
    if (original.includes("latex-renderer-remote-mcp.service"))
      releaseAgent = await holdAgent?.();
    for (const unit of timers) if (original.includes(unit)) run("stop", unit);
    const busy = maintenance.filter(inspect);
    if (busy.length)
      throw new Error(
        "Recovery waits for active backup/cleanup/export to finish" +
          (busy.includes("latex-renderer-backup.service")
            ? ". A scheduled backup can wait up to 30 minutes while the host is under load. Run `n624-latex admin backup create` to start it now, then retry when it has finished"
            : ""),
      );
    for (const unit of writers)
      if (original.includes(unit) || inspect(unit)) run("stop", unit);
    if (writers.some(inspect))
      throw new Error("Recovery writers did not quiesce");
    if (zipIntake) await reclaimInstalledZipIntake(zipIntake);
    point = await create();
    await store.atomic("operation.json", { ...journal, pointId: point.id });
    const result = await action(point);
    completed = true;
    return result;
  } catch (error) {
    if (point)
      throw new Error(
        `RECOVERY_REVIEW_REQUIRED: recovery point ${point.id} is protected; deployment failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    throw error;
  } finally {
    try {
      await restoreUnits(original, run);
    } finally {
      await releaseAgent?.().catch(() =>
        console.error(
          "Could not remove the temporary MCP agent start condition; it ends with this process",
        ),
      );
    }
    if (completed || !point) {
      await rm(journalPath);
      await store.sync();
      if (completed && point) {
        try {
          await store.collect({ protectedId: point.id });
        } catch {
          console.error(
            "Recovery GC failed after successful deployment; inspect the recovery store before the next update",
          );
        }
      }
    }
  }
}

async function reclaimInstalledZipIntake({
  releasePath,
  storage,
  run = execFileSync,
}) {
  const script = join(releasePath, "deploy/scripts/reclaim-zip-intake.mjs");
  try {
    await lstat(script);
  } catch (error) {
    if (error.code === "ENOENT") return; // Installed releases predating ZIP intake.
    throw error;
  }
  run(
    "/usr/sbin/runuser",
    ["-u", "latex-renderer", "--", process.execPath, script],
    {
      cwd: releasePath,
      env: { STORAGE_ROOT: storage },
      stdio: "pipe",
      timeout: 15 * 60_000,
    },
  );
}

export async function assertNormalMaintenanceForDeployment(
  databasePath = "/var/lib/latex-renderer/renderer.sqlite3",
) {
  let info;
  try {
    info = await lstat(databasePath);
  } catch (error) {
    if (error.code === "ENOENT") return; // First install has no DB yet.
    throw error;
  }
  if (!info.isFile()) throw new Error("Application database is not a file");
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = database
      .prepare(
        "SELECT value_json FROM system_settings WHERE key='maintenance_mode'",
      )
      .get();
    if (row?.value_json !== '"normal"')
      throw new Error(
        "Application update requires normal maintenance mode for its production render smoke; disable maintenance and drain active jobs first",
      );
  } finally {
    database.close();
  }
}

export async function withHostRecovery(
  action,
  { requireNormalMaintenance = false } = {},
) {
  if (process.getuid() !== 0) throw new Error("Recovery requires root");
  const current = "/opt/latex-renderer/current";
  let source;
  try {
    source = await realpath(current);
  } catch (error) {
    if (error.code === "ENOENT") return action(null);
    throw error;
  }
  if (!/^\/opt\/latex-renderer\/releases\/[A-Za-z0-9._-]+$/.test(source))
    throw new Error("Unsafe recovery release identity");
  const release = JSON.parse(
    await readFile(join(source, ".latex-renderer-release.json"), "utf8"),
  );
  if (
    !/^\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?$/.test(release.version ?? "") ||
    !/^[a-f0-9]{40}$/.test(release.commit ?? "")
  )
    throw new Error("Invalid recovery release identity");
  const store = await storeForHost();
  const recipient = "/etc/latex-renderer/secrets/backup-age-recipient",
    identity = "/etc/latex-renderer/secrets/backup-age-identity";
  for (const path of [recipient, identity]) {
    const info = await lstat(path);
    if (
      !info.isFile() ||
      info.uid !== 0 ||
      info.mode & (path === identity ? 0o077 : 0o022) ||
      (await realpath(path)) !== path
    )
      throw new Error("Recovery encryption keys must be trusted host files");
  }
  return withQuiescedRecovery(
    {
      store,
      create: () =>
        store.create({
          database: "/var/lib/latex-renderer/renderer.sqlite3",
          storage: applicationStorage,
          recipient,
          identity,
          release: { version: release.version, commit: release.commit },
        }),
      preflight: async () => {
        await assertRecoveryCollection();
        if (requireNormalMaintenance)
          await assertNormalMaintenanceForDeployment();
      },
      zipIntake: { releasePath: source, storage: applicationStorage },
      holdAgent: holdStoppedAgent,
    },
    async (point) => {
      console.log(
        JSON.stringify({
          event: "update.recovery_verified",
          id: point.id,
          bytes: point.archive.bytes,
        }),
      );
      return action(point);
    },
  );
}

if (isMainModule(import.meta.url)) {
  const verb = process.argv[2];
  if (
    process.getuid() !== 0 ||
    !(
      (process.argv.length === 3 &&
        ["create", "gc", "status"].includes(verb)) ||
      (process.argv.length === 4 &&
        verb === "acknowledge" &&
        /^rp-[0-9]{13}-[a-f0-9]{12}$/.test(process.argv[3]))
    )
  )
    throw new Error(
      "usage (root): update-recovery-host.mjs create|gc|status|acknowledge POINT_ID",
    );
  let lock;
  let helperLock;
  try {
    lock = await acquireInheritedMutationLock();
    if (verb === "gc")
      await withInheritedMutationLock(lock, assertRecoveryCollection);
    helperLock = await acquireInheritedMutationLockForPath(
      "/opt/latex-renderer/update-staging/update-helper.lock",
    );
  } catch (error) {
    await lock?.release();
    if (verb === "gc" && error.code === "MUTATION_LOCK_BUSY") {
      console.log("Recovery GC deferred: update in progress");
      process.exit(0);
    }
    throw error;
  }
  try {
    await withInheritedMutationLock(lock, async () => {
      if (verb === "create") await withHostRecovery(() => {});
      else {
        if (verb === "gc") await assertRecoveryCollection();
        const store = await storeForHost();
        await store.initialize();
        // A live or interrupted deployment journal protects its recovery point.
        // GC never resumes services or guesses that a journal is stale.
        let pending = null;
        try {
          pending = validateJournal(
            await privateJson(join(root, "operation.json")),
          );
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
        if (verb === "acknowledge") {
          if (
            pending?.format !== 1 ||
            pending.pointId !== process.argv[3] ||
            !Array.isArray(pending.units) ||
            pending.units.some((unit) => !units.includes(unit))
          )
            throw new Error(
              "Recovery acknowledgement must name the pending point exactly",
            );
          let alive;
          try {
            alive = await ownerIdentity(pending.owner.pid);
          } catch (error) {
            if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error;
          }
          if (alive && JSON.stringify(alive) === JSON.stringify(pending.owner))
            throw new Error("Recovery owner is still running");
          await restoreUnits(pending.units);
          await rm(join(root, "operation.json"));
          await store.sync();
          pending = null;
        }
        let points;
        if (verb === "gc" && !pending) {
          points = await store.collect();
          console.log(
            JSON.stringify({
              event: "release.retention_completed",
              ...(await collectHostReleaseArtifacts()),
              helperStagesRemoved: await collectHelperStages({
                root: "/opt/latex-renderer/update-staging",
              }),
            }),
          );
        }
        points ??= await store.points();
        console.log(
          JSON.stringify({
            pending: Boolean(pending),
            points: verb === "status" ? points : points.length,
            bytes: await store.usage(),
          }),
        );
      }
    });
  } finally {
    await helperLock.release();
    await lock.release();
  }
}
