import { rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { syncDirectory, writeAtomic } from "./durable-storage.mjs";
import { planManagedIngressMigration } from "./managed-ingress-layout.mjs";
import {
  ingressDigest,
  managedIngressBackup,
  managedIngressJournalPath,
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

// A durable journal precedes publication. Recovery replaces only the bytes
// published by that transaction, preserving any subsequent operator changes.
/** @param {{path: string, gid: number, activate?: () => Promise<void>}} options */
export async function recoverManagedIngress({ path, gid, activate }) {
  const record = await readManagedIngressJournal(path);
  if (!record) return false;
  const { previous, candidate } = record;
  const current = await readManagedIngressFile(path, 0o640, gid);
  const backup = await readManagedIngressFile(
    managedIngressBackup(path),
    0o640,
    gid,
  );
  if (ingressDigest(backup.contents) !== previous)
    throw new Error("Invalid managed Nginx update backup or journal");
  const actual = ingressDigest(current.contents);
  if (actual === candidate)
    await writeAtomic(path, backup.contents, 0o640, undefined, backup.info);
  else if (actual !== previous)
    throw new Error("Managed Nginx config changed after the update began");
  // Confirm the bytes on disk before allowing any consumer to start.
  const restored = await readManagedIngressFile(path, 0o640, gid);
  if (ingressDigest(restored.contents) !== previous)
    throw new Error("Managed Nginx config changed during restoration");
  // The boot guard runs before the listener. Finish after the guard exits.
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

// Callers reconcile setup and migration journals under the host mutation lock.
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
