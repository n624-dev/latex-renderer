import { listBackupArchives } from "./backup-retention.mjs";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { syncDirectory, writeAtomic } from "./durable-storage.mjs";
import { withInheritedMutationLock } from "./inherited-mutation-lock.mjs";
import { restoreInProgress } from "./mutation-lock.mjs";
import {
  restoreAuthenticationSnapshot,
  restoreOwnerMethods,
  inspectCurrent,
  optional,
  previewRestore,
  restoreTargets,
  requireRestore,
  stageRestore,
  verifyInstalled,
} from "./restore-preview.mjs";

const workspace = (host) => host.state + ".stage";
const token = /^[a-f0-9]{64}$/;
const pending = "pending.json",
  resuming = "resume.json",
  last = "last.json";

const identity = (info) => String(info.dev) + ":" + String(info.ino);
async function move(from, to) {
  await rename(from, to);
  await syncDirectory(dirname(to));
  if (dirname(from) !== dirname(to)) await syncDirectory(dirname(from));
}

async function record(host, name) {
  const path = join(host.state, name);
  const info = await optional(path);
  if (!info) return null;
  requireRestore(
    info.isFile() &&
      info.uid === process.getuid() &&
      info.nlink === 1 &&
      !(info.mode & 0o077) &&
      info.size <= 65536,
  );
  const entry = JSON.parse(await readFile(path, "utf8"));
  requireRestore(
    entry.format === 1 &&
      typeof entry.approval === "string" &&
      token.test(entry.approval) &&
      ["stopping", "switching", "rolledBack", "committed"].includes(
        entry.phase,
      ) &&
      Array.isArray(entry.units) &&
      entry.units.every((unit) => host.units.includes(unit)) &&
      (entry.restoreFonts === undefined ||
        typeof entry.restoreFonts === "boolean") &&
      (entry.fontsourcePaused === undefined ||
        (entry.phase === "committed" && entry.fontsourcePaused === true)) &&
      Array.isArray(entry.original) &&
      entry.original.every((name) =>
        restoreTargets(entry.restoreFonts).targets.includes(name),
      ) &&
      (entry.phase !== "switching" ||
        (entry.original.includes("renderer.sqlite3") &&
          entry.original.every((name) =>
            /^\d+:\d+$/.test(entry.identities?.[name]),
          ))),
  );
  return entry;
}

async function directory(path) {
  const info = await lstat(path);
  requireRestore(
    info.isDirectory() &&
      info.uid === process.getuid() &&
      !(info.mode & 0o077) &&
      (await realpath(path)) === path,
  );
}

async function save(host, entry) {
  await writeAtomic(join(host.state, pending), JSON.stringify(entry), 0o600);
  await host.step?.(entry.phase);
}

// Old is populated before publishing anything. After an interrupted undo,
// a missing old entry means that original either never moved or is back.
// Move rejected replacements out of the way instead of deleting live paths.
async function undo(host, entry) {
  const old = join(host.state, entry.approval);
  const work = workspace(host);
  await directory(old);
  for (const parent of [
    host.data,
    join(host.data, "storage"),
    join(old, "storage"),
    join(work, "storage"),
  ]) {
    requireRestore(
      (await realpath(parent)) === parent &&
        (await lstat(parent)).isDirectory(),
    );
  }
  await directory(work);
  await host.assertStopped();
  // Old journals never switched fonts. An absent original directory alone
  // cannot tell us whether this operation installed one.
  const { targets, replacements } = restoreTargets(entry.restoreFonts);
  for (const target of [...targets].reverse()) {
    const live = join(host.data, target),
      saved = join(old, target);
    const present = await optional(live);
    const preserved = await optional(saved);
    if (entry.original.includes(target)) {
      const original = preserved ?? present;
      requireRestore(
        original && identity(original) === entry.identities[target],
      );
    } else requireRestore(!preserved);
    if (present && (preserved || !entry.original.includes(target))) {
      requireRestore(
        replacements.includes(target) && !(await optional(join(work, target))),
      );
      await move(live, join(work, target));
      await host.step?.("reject:" + target);
    }
    if (preserved) {
      await move(saved, live);
      await host.step?.("undo:" + target);
    } else if (entry.original.includes(target)) requireRestore(present);
  }
  for (const path of [
    host.data,
    join(host.data, "storage"),
    old,
    join(old, "storage"),
  ])
    await syncDirectory(path);
}

async function finish(host) {
  const stopping = await record(host, pending);
  const restart = await record(host, resuming);
  requireRestore(!stopping || !restart);
  let entry = stopping ?? restart;
  if (!entry) return { phase: "idle" };
  if (restart)
    requireRestore(["committed", "rolledBack"].includes(entry.phase));
  // An interrupted stop may have written only some conditions. Upgrade
  // pending-only drop-ins before the handoff, even for older journals.
  await host.protect?.();
  if (stopping) {
    if (entry.phase === "switching") await undo(host, entry);
    if (!["committed", "rolledBack"].includes(entry.phase)) {
      entry = { ...entry, phase: "rolledBack" };
      await save(host, entry);
    }
    // The decision must be durable before systemd can admit another writer.
    await syncDirectory(host.state);
    await move(join(host.state, pending), join(host.state, resuming));
    await host.step?.("release");
  }
  const work = workspace(host);
  const staged = await optional(work);
  if (staged) await directory(work);
  try {
    await host.resume(entry.units);
  } catch (error) {
    // The approval is consumed. Direct the operator to recovery even if
    // the immediate cause was a busy service or a failed systemctl call.
    throw Object.assign(error, { code: "RESTORE_RECOVER" });
  }
  await host.step?.("resumed");
  if (entry.phase === "rolledBack") {
    // Never recursively remove the preserved tree, even on failed recovery.
    for (const path of [
      join(host.state, entry.approval, "storage"),
      join(host.state, entry.approval),
    ]) {
      if (await optional(path)) await rmdir(path);
    }
  }
  // Keep the empty workspace as the controller's visible guard until the
  // receipt is durable. The journal stays in place throughout deletion.
  if (staged) {
    for (const file of await readdir(work))
      await rm(join(work, file), { recursive: true, force: true });
    await syncDirectory(work);
  }
  await move(join(host.state, resuming), join(host.state, last));
  await host.step?.("recorded");
  // Only now may maintenance run. Any remaining conditions are inert.
  await host.complete?.();
  if (staged) await rmdir(work);
  await host.step?.("complete");
  return {
    phase: entry.phase,
    approval: entry.approval,
    ...(entry.phase === "committed" &&
      entry.fontsourcePaused === true && { fontsourcePaused: true }),
  };
}

async function apply(host, work, candidate) {
  const approval = candidate.preview.approval;
  const old = join(host.state, approval);
  requireRestore(!(await optional(old)));
  const entry = {
    format: 1,
    phase: "stopping",
    approval,
    archive: candidate.preview.archive,
    restoreFonts: candidate.preview.restoreFonts,
    sha256: candidate.preview.sha256,
    startedAt: new Date().toISOString(),
    units: await host.active(),
    original: [],
  };
  await host.checkJournals();
  await mkdir(host.state, { mode: 0o700, recursive: true });
  await directory(host.state);
  await syncDirectory(dirname(host.state));
  await restoreAuthenticationSnapshot(host, candidate.authentication);
  await save(host, entry);
  await host.stop(entry.units);
  await host.assertStopped();
  await host.step?.("stopped");
  const current = await inspectCurrent(
    host,
    work,
    candidate.backup,
    candidate.preview.createdAt,
    entry.restoreFonts,
  );
  requireRestore(
    current.fingerprint === candidate.fingerprint,
    "RESTORE_CHANGED",
  );
  const staged = await stageRestore(host, work, candidate);
  await host.step?.("staged");
  await mkdir(old, { mode: 0o700 });
  await mkdir(join(old, "storage"), { mode: 0o700 });
  await syncDirectory(old);
  await host.assertStopped();
  const identities = {};
  for (const name of current.original)
    identities[name] = identity(await lstat(join(host.data, name)));
  const { plan } = await restoreAuthenticationSnapshot(
    host,
    candidate.authentication,
  );
  restoreOwnerMethods(candidate.backup, plan, candidate.preview.ownerReadiness);
  await save(host, {
    ...entry,
    phase: "switching",
    original: current.original,
    identities,
  });
  for (const target of current.original) {
    await move(join(host.data, target), join(old, target));
    requireRestore(
      identity(await lstat(join(old, target))) === identities[target],
    );
    await host.step?.("save:" + target);
  }
  for (const target of restoreTargets(entry.restoreFonts).replacements) {
    requireRestore(!(await optional(join(host.data, target))));
    await move(join(work, target), join(host.data, target));
    await host.step?.("install:" + target);
  }
  await verifyInstalled(host, staged);
  await host.step?.("verified");
  await save(host, {
    ...entry,
    phase: "committed",
    ...(staged.fontsourcePaused && { fontsourcePaused: true }),
    original: current.original,
  });
}

export function listRestoreArchives(host) {
  return restoreOperation(host, { action: "list" });
}
export async function runRestore(host, request) {
  requireRestore(["preview", "apply", "recover"].includes(request.action));
  return restoreOperation(host, request);
}
async function restoreOperation(host, { action, name, approval }) {
  if (action === "apply")
    requireRestore(
      typeof approval === "string" && token.test(approval),
      "RESTORE_CHANGED",
    );
  const lock = await host.lock();
  try {
    return await withInheritedMutationLock(lock, async () => {
      if (await optional(host.state)) await directory(host.state);
      if (action === "recover") {
        // Recovery still owns its restore records and scratch directory. It
        // must not require a usable backup or a fresh installation preflight.
        await host.checkJournals();
        const result = await finish(host);
        // A kill while decrypting can precede the first durable transaction.
        if (result.phase === "idle" && (await optional(workspace(host)))) {
          await directory(workspace(host));
          if (await optional(join(host.state, last))) await host.complete?.();
          await rm(workspace(host), { recursive: true });
        }
        return result;
      }
      requireRestore(
        !(await restoreInProgress(host.state, true)),
        "RESTORE_RECOVER",
      );
      await host.preflight();
      const previous = (await record(host, last))?.approval ?? null;
      const work = workspace(host);
      requireRestore(!(await optional(work)), "RESTORE_RECOVER");
      await host.checkJournals();
      if (action === "list")
        return (await listBackupArchives(host.backups))
          .filter((a) => a.bytes > 0)
          .sort((a, b) => b.name.localeCompare(a.name));
      await mkdir(work, { mode: 0o700 });
      try {
        await host.step?.("scratch");
        const candidate = await previewRestore(host, name, work, previous);
        await host.step?.("previewed");
        if (action === "preview") return candidate.preview;
        requireRestore(
          approval === candidate.preview.approval,
          "RESTORE_CHANGED",
        );
        await host.preflight();
        try {
          await apply(host, work, candidate);
        } catch (error) {
          const result = await finish(host);
          if (result.phase === "committed") return result;
          throw error;
        }
        return await finish(host);
      } finally {
        if (!(await restoreInProgress(host.state, true)))
          await rm(work, { recursive: true, force: true });
      }
    });
  } finally {
    await lock.release();
  }
}
