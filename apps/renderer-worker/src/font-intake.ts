import {
  lstat,
  open,
  rename,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { setInterval as ticks } from "node:timers/promises";
import { dirname, resolve } from "node:path";
import {
  assertSourceWritable,
  lockdownGeneration,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  directoryPath,
  inspectionFrame,
  openFontWorkspace,
  parseDispatch,
  readFontTransfer,
  readOwnedFile,
  requestLimit,
  unavailable,
} from "@latex-renderer/database/font-handoff";
import { AppError, sha256Hex } from "@latex-renderer/shared";
import { intakeSlots } from "@latex-renderer/zip-validation";
import { tryPreviewRuntimeLock } from "../../../deploy/scripts/image-cleanup-policy.mjs";
import type { WorkerConfig } from "./config.js";
import { inspectFontIsolated } from "./font-inspection.js";
import { withFontLease } from "./font-recovery.js";
import { workerClaimsAllowed } from "./queue.js";

async function pending(directory: FileHandle, apiUid: number) {
  const data = await readOwnedFile(
    directory,
    "font-request",
    apiUid,
    requestLimit,
  );
  const request = parseDispatch(data);
  try {
    await lstat(directoryPath(directory) + "font-result");
    throw unavailable();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return { request, digest: sha256Hex(data) };
}

type Candidate = { slot: string; digest: string; expires: number };

// Only live, locked API requests count as interactive demand. Reopen and
// revalidate on claim since a slot can be reused during admission.
export async function nextFontRequest(root: string, apiUid: number) {
  let oldest: Candidate | undefined;
  for (const slot of intakeSlots) {
    try {
      const directory = await openFontWorkspace(root, slot, apiUid);
      try {
        const {
          request: { expires },
          digest,
        } = await pending(directory, apiUid);
        if (!oldest || expires < oldest.expires)
          oldest = { slot, digest, expires };
      } finally {
        await directory.close();
      }
    } catch {
      // Other intake types, canceled requests and untrusted entries are inert.
    }
  }
  return oldest;
}

export async function processFontRequest(
  db: RendererDatabase,
  config: WorkerConfig,
  candidate: Candidate,
  shutdown: AbortSignal,
) {
  const apiUid = config.fontInspection?.apiUid;
  const generation = lockdownGeneration(db);
  if (!apiUid || generation === undefined || shutdown.aborted) return false;
  // A colocated database is already covered by the exclusive storage lock.
  const colocated =
    dirname(resolve(config.databasePath)) === config.storageRoot;
  const runtime = colocated
    ? undefined
    : await tryPreviewRuntimeLock(config.databasePath, "preview");
  if (!colocated && !runtime) return false;
  try {
    await withFontLease(config, async (lease) => {
      const directory = await openFontWorkspace(
        config.storageRoot,
        candidate.slot,
        apiUid,
      );
      try {
        const { request, digest } = await pending(directory, apiUid);
        if (
          digest !== candidate.digest ||
          request.expires !== candidate.expires
        )
          throw unavailable();
        const stop = new AbortController();
        const signal = AbortSignal.any([
          shutdown,
          stop.signal,
          AbortSignal.timeout(Math.max(0, request.expires - Date.now())),
        ]);
        const active = async () => {
          signal.throwIfAborted();
          if ((await pending(directory, apiUid)).digest !== digest)
            throw unavailable();
          assertSourceWritable(db);
          if (
            generation !== lockdownGeneration(db) ||
            !workerClaimsAllowed(db) ||
            db.previews.busy() ||
            db.pdfInspections.hasRunning() ||
            db.documentProbes.running()
          )
            throw unavailable();
          signal.throwIfAborted();
        };
        await active();
        const path = directoryPath(directory);
        // A killed Worker leaves a partial file. Never resume or accept a
        // prefix, and never execute the same attempt twice.
        const output = await open(path + "font-running", "wx", 0o640).catch(
          async (error: unknown) => {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
            // The previous owner lost the exclusive lock. Discard even a fully
            // written pending result. Only its original owner may publish it.
            await writeFile(
              path + "font-result",
              digest + "\nFONT_UNAVAILABLE",
              { flag: "wx", mode: 0o640 },
            );
          },
        );
        if (!output) return;
        const watch = (async () => {
          try {
            for await (const check of ticks(500, active, { signal }))
              await check();
          } catch {
            stop.abort();
          }
        })();
        try {
          const frames: string[] = [];
          try {
            const files = await readFontTransfer(directory, apiUid, request);
            for (const [index, file] of request.files.entries()) {
              await active();
              const bytes = files[index];
              if (!bytes) throw unavailable();
              const { inspection } = await inspectFontIsolated(
                config,
                file.filename,
                bytes,
                signal,
                lease,
              );
              frames.push(
                inspectionFrame(
                  inspection.filename.slice(-3).toLowerCase(),
                  inspection.output,
                  inspection.faces,
                ) + "\n",
              );
            }
          } catch (error) {
            frames.length = 0;
            frames.push(
              error instanceof AppError && error.code === "INVALID_FONT"
                ? "INVALID_FONT"
                : "FONT_UNAVAILABLE",
            );
          }
          await active();
          await output.writeFile(digest + "\n" + frames.join(""), { signal });
          await active();
          await rename(path + "font-running", path + "font-result");
        } finally {
          stop.abort();
          await watch;
          await output.close();
        }
      } finally {
        await directory.close();
      }
    });
    return true;
  } catch {
    return false;
  } finally {
    await runtime?.release();
  }
}
