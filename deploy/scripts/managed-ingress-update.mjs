import { rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { syncDirectory, writeAtomic } from "./durable-storage.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { acquireMutationLock } from "./mutation-lock.mjs";
import { planManagedIngressMigration } from "./managed-ingress-layout.mjs";
import {
  assertManagedIngressRestored,
  ingressDigest,
  managedIngressBackup,
  managedIngressJournalPath,
  managedIngressPath,
  managedIngressPending,
  readManagedIngressFile,
  readManagedIngressJournal,
} from "./managed-ingress-state.mjs";

export {
  managedIngressBackup,
  managedIngressPath,
  managedIngressPending,
} from "./managed-ingress-state.mjs";

async function forgetPending(path) {
  await rm(managedIngressJournalPath(path), { force: true });
  await syncDirectory(dirname(path));
}

// A pending journal permits only predecessor bytes at Nginx startup. Live
// verification commits the candidate. Rollback restores the predecessor and
// foreground recovery restarts and verifies it before clearing the journal.
// A durable setup repair journal can also take over from that predecessor.
/** @param {{path: string, gid?: number, activate?: () => Promise<void>}} options */
export async function recoverManagedIngress({ path, gid, activate }) {
  const record = await readManagedIngressJournal(path);
  if (!record) return false;
  const { previous, candidate } = record;
  const current = await readManagedIngressFile(path, 0o640, gid);
  const actual = ingressDigest(current.contents);
  if (actual !== previous) {
    if (actual !== candidate)
      throw new Error("Managed Nginx config changed after the update began");
    const backup = await readManagedIngressFile(
      managedIngressBackup(path),
      0o640,
      current.info.gid,
    );
    if (ingressDigest(backup.contents) !== previous)
      throw new Error("Invalid managed Nginx update backup or journal");
    await writeAtomic(path, backup.contents, 0o640, undefined, backup.info);
    await assertManagedIngressRestored(path);
  }
  if (activate) {
    await activate();
    const activated = await readManagedIngressFile(path, 0o640, gid);
    if (ingressDigest(activated.contents) !== previous)
      throw new Error("Managed Nginx config changed during recovery");
    await rm(`${path}.update-candidate`, { force: true });
    await forgetPending(path);
  }
  return true;
}

// Called from ExecStartPre. A foreground restart already holds the lock and
// has confirmed the predecessor. Interrupted publication needs the lock to
// restore bytes, and fails this listener's startup if the lock is busy.
export async function restoreManagedIngressBeforeStart(
  path = managedIngressPath,
  acquire = acquireMutationLock,
) {
  try {
    await assertManagedIngressRestored(path);
  } catch {
    const lock = await acquire();
    try {
      await recoverManagedIngress({ path });
    } finally {
      await lock.release();
    }
  }
}

// The caller holds the mutation lock and has saved the setup repair journal.
export async function handoffManagedIngress(path, predecessor) {
  const record = await readManagedIngressJournal(path);
  if (!record) return;
  if (
    typeof predecessor !== "string" ||
    ingressDigest(predecessor) !== record.previous
  )
    throw new Error("Setup repair does not start from the Nginx predecessor");
  await assertManagedIngressRestored(path);
  await rm(`${path}.update-candidate`, { force: true });
  await forgetPending(path);
}

// The host mutation lock serializes publication with setup and startup recovery.
export async function migrateManagedIngress({
  path,
  gid,
  ingress,
  validate,
  reload,
  verify,
  restore,
}) {
  if (await managedIngressPending(path))
    throw new Error("Managed Nginx update recovery is pending");
  if (!ingress) return { status: "manual-merge" };
  const previous = await readManagedIngressFile(path, 0o640, gid, true).catch(
    () => null,
  );
  if (!previous) return { status: "manual-merge" };
  const plan = planManagedIngressMigration(previous.contents, ingress);
  if (plan.status !== "migrated") return plan;
  const candidatePath = `${path}.update-candidate`;
  const previousDigest = ingressDigest(previous.contents);
  const journal = `${previousDigest}\n${ingressDigest(plan.contents)}\n`;
  let published = false;
  const recovery = { path, gid, activate: restore };
  try {
    await writeAtomic(
      managedIngressBackup(path),
      previous.contents,
      0o640,
      undefined,
      previous.info,
    );
    await writeAtomic(
      candidatePath,
      plan.contents,
      0o640,
      undefined,
      previous.info,
    );
    await validate(candidatePath);
    const current = await readManagedIngressFile(path, 0o640, gid, true).catch(
      () => null,
    );
    if (
      !current ||
      current.info.ino !== previous.info.ino ||
      current.info.ctimeMs !== previous.info.ctimeMs ||
      ingressDigest(current.contents) !== previousDigest
    )
      return { status: "manual-merge" };
    await writeAtomic(managedIngressJournalPath(path), journal, 0o600);
    await rename(candidatePath, path);
    published = true;
    await syncDirectory(dirname(path));
    await reload();
    await verify(plan);
    await forgetPending(path);
    return { status: "migrated", mode: plan.mode };
  } catch (error) {
    try {
      if (published && !(await managedIngressPending(path))) {
        // Commit unlinked the journal, but syncing the directory failed.
        await writeAtomic(managedIngressJournalPath(path), journal, 0o600);
      }
      await recoverManagedIngress(recovery);
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        "Managed Nginx update and restoration failed",
        { cause: rollbackError },
      );
    }
    throw error;
  } finally {
    await rm(candidatePath, { force: true }).catch(() => {});
  }
}

if (isMainModule(import.meta.url)) {
  try {
    await restoreManagedIngressBeforeStart();
  } catch (error) {
    console.error(
      `Cannot restore managed ingress before startup: ${error.message}`,
    );
    process.exitCode = 1;
  }
}
