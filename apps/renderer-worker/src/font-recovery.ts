import { lstat, open, rename, unlink, type FileHandle } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { openStorageDirectory } from "@latex-renderer/database";
import {
  directoryPath,
  readOwnedFile,
  unavailable,
} from "@latex-renderer/database/font-handoff";
import { acquireMutationLockOnHandle } from "../../../deploy/scripts/mutation-lock.mjs";
import { withContainerEngine } from "../../../deploy/scripts/on-demand-engine.mjs";
import { recoverFontContainer } from "./font-inspection.js";
import type { WorkerConfig } from "./config.js";

// The upload slot belongs to the API. Container ownership must survive its
// reclamation and a Worker restart, even between Docker create and start.
function journal(root: FileHandle) {
  const path = directoryPath(root) + ".font-inspection";
  return {
    async record(attempt: string) {
      const file = await open(path + ".new", "wx", 0o600);
      try {
        await file.writeFile(attempt);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(path + ".new", path);
      await root.sync();
    },
    async clear() {
      await unlink(path);
      await root.sync();
    },
  };
}

async function exists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return false;
  }
}

type FontLease = ReturnType<typeof journal>;
const live = new WeakMap<FontLease, { config: WorkerConfig; id: string }>();

// A receipt, heartbeat or reused workerId cannot recreate this capability.
export function fontLeaseId(config: WorkerConfig, lease: FontLease) {
  const held = live.get(lease);
  return held?.config === config ? held.id : undefined;
}

// Hold an exclusive flock on the stable storage directory inode through
// recovery, admission of the attempt and confirmed removal. Never lock SQLite.
export async function withFontLease(
  config: WorkerConfig,
  operation?: (lease: FontLease) => Promise<void>,
) {
  const root = await openStorageDirectory(config.storageRoot, []);
  const path = directoryPath(root) + ".font-inspection";
  const lock = await acquireMutationLockOnHandle(root);
  try {
    const lease = journal(root);
    if (await exists(path + ".new")) {
      const pending = await lstat(path + ".new");
      if (
        !pending.isFile() ||
        pending.uid !== process.geteuid?.() ||
        pending.nlink !== 1
      )
        throw unavailable();
      await unlink(path + ".new");
    }
    if (await exists(path)) {
      const attempt = await readOwnedFile(
        root,
        ".font-inspection",
        process.geteuid?.() ?? 0,
        36,
      );
      await withContainerEngine(() =>
        recoverFontContainer(config, attempt.toString("utf8")),
      );
      await lease.clear();
    }
    if (operation)
      await withContainerEngine(async () => {
        live.set(lease, { config, id: randomUUID() });
        try {
          await operation(lease);
        } finally {
          live.delete(lease);
        }
      });
  } finally {
    await lock.release();
  }
}

export async function recoverFontLease(config: WorkerConfig) {
  const path = config.storageRoot + "/.font-inspection";
  if ((await exists(path)) || (await exists(path + ".new")))
    await withFontLease(config);
}
