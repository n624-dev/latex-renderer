import {
  lstat,
  open,
  rename,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { acquireMutationLockOnHandle } from "../../../deploy/scripts/mutation-lock.mjs";
import { fontProbeLeaseSchema } from "@latex-renderer/contracts/font-supply";
import {
  setInterval as ticks,
  setTimeout as delay,
} from "node:timers/promises";
import { dirname, resolve } from "node:path";
import {
  assertSourceWritable,
  lockdownGeneration,
  withFontUpdateWorker,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  bindFontSupply,
  directoryPath,
  inspectionFrame,
  openFontWorkspace,
  parseDispatch,
  readFontTransfer,
  readOwnedFile,
  familyRequestLimit,
  unavailable,
  type fontSupplyAdmission,
} from "@latex-renderer/database/font-handoff";
import { AppError, sha256Hex } from "@latex-renderer/shared";
import { intakeSlots } from "@latex-renderer/zip-validation";
import { tryPreviewRuntimeLock } from "../../../deploy/scripts/image-cleanup-policy.mjs";
import type { WorkerConfig } from "./config.js";
import {
  inspectServerIcon,
  inspectFetchedFontIsolated,
  loadFontsIsolated,
  inspectFontArchiveIsolated,
  inspectFontIsolated,
  inspectFontSupplyIsolated,
} from "./font-inspection.js";
import { withFontLease, fontLeaseId } from "./font-recovery.js";
import {
  switchUnderFontLease,
  runtimeGeneration,
  requireCommittedFontRuntime,
  type FontSwitchAdmission,
  type OwnedFontSwitch,
} from "./font-update.js";
import { workerClaimsAllowed } from "./queue.js";

async function pending(
  directory: FileHandle,
  apiUid: number,
  published = false,
) {
  const data = await readOwnedFile(
    directory,
    "font-request",
    apiUid,
    familyRequestLimit,
  );
  const request = parseDispatch(data);
  if (!published)
    try {
      await lstat(directoryPath(directory) + "font-result");
      throw unavailable();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  return { request, digest: sha256Hex(data) };
}

type Candidate = { slot: string; digest: string; expires: number };

export type FontSupplyAdmission = ReturnType<typeof fontSupplyAdmission>;

// Only live, locked API requests count as interactive demand. Reopen and
// revalidate on claim since a slot can be reused during admission.
export async function nextFontRequest(
  root: string,
  apiUid: number,
  iconsOnly = false,
) {
  let oldest: Candidate | undefined;
  for (const slot of intakeSlots) {
    try {
      const directory = await openFontWorkspace(root, slot, apiUid);
      try {
        const { request, digest } = await pending(directory, apiUid);
        if (
          iconsOnly &&
          (!("kind" in request) || request.kind !== "server-icon-v1")
        )
          continue;
        const { expires } = request;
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
  admission?: FontSwitchAdmission | FontSupplyAdmission,
) {
  const generation = lockdownGeneration(db);
  if (generation === undefined || shutdown.aborted) return false;
  if (!admission || !("selection" in admission))
    return runFontRequest(
      db,
      config,
      candidate,
      shutdown,
      generation,
      admission,
    );
  if ("current" in admission) return false;

  // Take our own share before Runtime and inspection admission. The API
  // may disappear at any point, including during result or lease cleanup.
  const { storageRoot } = config;
  const attempt = { ...candidate };
  const { authorized, workerId } = admission;
  const selection = Object.freeze(structuredClone(admission.selection));
  try {
    return await withFontUpdateWorker(
      db,
      storageRoot,
      selection.id,
      () =>
        !shutdown.aborted &&
        (workerId === undefined || workerId === config.workerId) &&
        config.storageRoot === storageRoot &&
        generation === lockdownGeneration(db) &&
        Date.now() < attempt.expires &&
        authorized(structuredClone(selection)),
      (checkOwnership) =>
        runFontRequest(db, config, attempt, shutdown, generation, {
          selection,
          checkOwnership,
        }),
      selection.action,
    );
  } catch {
    return false;
  }
}

async function runFontRequest(
  db: RendererDatabase,
  config: WorkerConfig,
  candidate: Candidate,
  shutdown: AbortSignal,
  generation: string,
  admission?: OwnedFontSwitch | FontSupplyAdmission,
) {
  const supply = admission && "current" in admission ? admission : undefined;
  if (supply && supply.db !== db) return false;
  const update = admission && "selection" in admission ? admission : undefined;
  const apiUid = config.fontInspection?.apiUid ?? config.iconApiUid;
  if (!apiUid) return false;
  // A colocated database is already covered by the exclusive storage lock.
  const colocated =
    dirname(resolve(config.databasePath)) === config.storageRoot;
  const runtime = colocated
    ? undefined
    : await tryPreviewRuntimeLock(config.databasePath, "preview");
  if (!colocated && !runtime) return false;
  let phase = "lease";
  try {
    await withFontLease(config, async (lease) => {
      phase = "workspace";
      const directory = await openFontWorkspace(
        config.storageRoot,
        candidate.slot,
        apiUid,
      );
      try {
        phase = "pending";
        const { request, digest } = await pending(directory, apiUid);
        if (
          digest !== candidate.digest ||
          request.expires !== candidate.expires
        )
          throw unavailable();
        const bound = supply && {
          ...bindFontSupply(() => supply.current()),
          claim: supply.claim.bind(supply),
        };
        const stop = new AbortController();
        const signal = AbortSignal.any([
          shutdown,
          ...(supply ? [supply.signal] : []),
          stop.signal,
          AbortSignal.timeout(Math.max(0, request.expires - Date.now())),
        ]);
        // Only the synchronous readiness check sets a detailed reason.
        // A concurrent workspace watch must not overwrite it.
        const checkClaim = (step?: (reason: string) => void) => {
          step?.("ready-source");
          bound?.check();
          assertSourceWritable(db);
          step?.("ready-generation");
          if (generation !== lockdownGeneration(db)) throw unavailable();
          step?.("ready-claims");
          if (!workerClaimsAllowed(db)) throw unavailable();
          step?.("ready-preview");
          if (db.previews.busy()) throw unavailable();
          step?.("ready-pdf");
          if (db.pdfInspections.hasRunning()) throw unavailable();
          step?.("ready-document");
          if (db.documentProbes.running()) throw unavailable();
          step?.("ready-abort");
          signal.throwIfAborted();
        };

        let published = false;
        const active = async () => {
          signal.throwIfAborted();
          if ((await pending(directory, apiUid, published)).digest !== digest)
            throw unavailable();
          checkClaim();
        };
        phase = "claim";
        await active();
        const path = directoryPath(directory);
        // A killed Worker leaves a partial file. Never resume or accept a
        // prefix, and never execute the same attempt twice.
        phase = "running";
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
          let probeCheck: (() => void) | undefined;
          const frames: string[] = [];
          let reply: { prefix: Buffer; response: Buffer } | undefined;
          try {
            phase = "request";
            const icon = "kind" in request && request.kind === "server-icon-v1";
            if (icon ? !!bound || !!update : !config.fontInspection)
              throw unavailable();
            const family =
              "kind" in request && request.kind === "font-family-v1";
            const intake =
              "kind" in request &&
              (request.kind === "font-fetched-v1" ||
                request.kind === "font-probe-v1")
                ? request.kind
                : undefined;
            if (
              intake &&
              (!config.fontInspection?.familyIntake || bound || update)
            )
              throw unavailable();
            const tagged = "kind" in request && !family && !icon && !intake;
            if (
              family !== Boolean(update && "members" in update.selection) ||
              tagged !== !!bound ||
              (bound && update)
            )
              throw unavailable();
            bound?.checkRequest(request);
            phase = "transfer";
            const files = await readFontTransfer(
              directory,
              apiUid,
              request,
              intake
                ? Buffer.from(intake + "\n")
                : icon
                  ? Buffer.from("server-icon-v1\n")
                  : bound?.header,
            );
            phase = "dispatch";
            if (intake === "font-fetched-v1") {
              const file = request.files[0],
                bytes = files[0];
              if (!bytes) throw unavailable();
              const response = await inspectFetchedFontIsolated(
                config,
                {
                  filename: file.filename,
                  original: { size: file.size, sha256: file.sha256 },
                },
                bytes,
                signal,
                lease,
              );
              await readFontTransfer(
                directory,
                apiUid,
                request,
                Buffer.from(intake + "\n"),
              );
              reply = { prefix: Buffer.from(digest + "\n"), response };
            } else if (intake === "font-probe-v1") {
              phase = "probe-lease";
              const leaseId = fontLeaseId(config, lease);
              const { image: runtimeDigest, workerId, storageRoot } = config;
              const generation = runtimeGeneration(config);
              if (!leaseId) throw unavailable();
              const check = (step?: (reason: string) => void) => {
                checkClaim(step);
                step?.("ready-lease");
                if (fontLeaseId(config, lease) !== leaseId) throw unavailable();
                step?.("ready-image");
                if (config.image !== runtimeDigest) throw unavailable();
                step?.("ready-worker");
                if (config.workerId !== workerId) throw unavailable();
                step?.("ready-storage");
                if (config.storageRoot !== storageRoot) throw unavailable();
                step?.("ready-intake");
                if (!Object.is(config.fontInspection?.familyIntake, true))
                  throw unavailable();
                step?.("ready-runtime");
                if (runtimeGeneration(config, generation, step) !== generation)
                  throw unavailable();
              };
              phase = "runtime";
              await requireCommittedFontRuntime(config, runtimeDigest);
              phase = "probe-check";
              check();
              const inputs = request.files.map(({ filename }, i) => {
                const bytes = files[i];
                if (!bytes) throw unavailable();
                return { filename, bytes };
              });
              let challenge: string | undefined;
              phase = "load";
              const results = await loadFontsIsolated(
                config,
                inputs,
                signal,
                lease,
                async (cache) => {
                  check((reason) => {
                    phase = reason;
                  });
                  phase = "ready-schema";
                  const parsed = fontProbeLeaseSchema.safeParse({
                    workerId,
                    leaseId,
                    expiresAt: request.expires,
                    runtimeDigest,
                    engine: "lualatex",
                    cacheSha256: sha256Hex(cache),
                  });
                  if (!parsed.success) {
                    const field = parsed.error.issues[0]?.path[0];
                    if (field === "runtimeDigest")
                      phase = "ready-schema-runtime";
                    else if (field === "workerId")
                      phase = "ready-schema-worker";
                    else if (field === "leaseId") phase = "ready-schema-lease";
                    else if (field === "expiresAt")
                      phase = "ready-schema-expiry";
                    else if (field === "cacheSha256")
                      phase = "ready-schema-cache";
                    throw parsed.error;
                  }
                  const ready = parsed.data;
                  phase = "warming";
                  await writeFile(
                    path + "font-warming",
                    digest + "\n" + JSON.stringify(ready),
                    { flag: "wx", mode: 0o640, signal },
                  );
                  phase = "ready";
                  await rename(path + "font-warming", path + "font-ready");
                  phase = "wait";
                  for (;;) {
                    check();
                    const token = await readOwnedFile(
                      directory,
                      "font-challenge",
                      apiUid,
                      32,
                    ).catch((error: unknown) => {
                      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
                        throw error;
                    });
                    if (token) {
                      if (token.length !== 32) throw unavailable();
                      challenge = token.toString("hex");
                      phase = "receipt";
                      return createHash("sha256")
                        .update(token)
                        .update(digest)
                        .update(cache)
                        .digest();
                    }
                    await delay(50, undefined, { signal });
                  }
                },
                "lualatex",
                inputs.length > 1,
              );
              phase = "recheck";
              if (!challenge || results.length !== inputs.length)
                throw unavailable();
              await readFontTransfer(
                directory,
                apiUid,
                request,
                Buffer.from(intake + "\n"),
              );
              check();
              frames.push(challenge + "\n");
              for (const { inspection } of results)
                frames.push(
                  inspectionFrame(
                    inspection.filename.slice(-3).toLowerCase(),
                    inspection.output,
                    inspection.faces,
                  ) + "\n",
                );
              probeCheck = check;
            } else if (icon) {
              if (!files[0]) throw unavailable();
              const response = await inspectServerIcon(
                config,
                files[0],
                signal,
                lease,
              );
              reply = { prefix: Buffer.from(digest + "\n"), response };
            } else if (bound) {
              const { review } = bound;
              const [bytes] = files;
              if (!bytes) throw unavailable();
              await active();
              if (!Object.is(bound.claim(review.claimId), true))
                throw unavailable();
              checkClaim();
              const inspect = bound.archive
                ? inspectFontArchiveIsolated
                : inspectFontSupplyIsolated;
              const result = await inspect(
                config,
                review.supply,
                bytes,
                signal,
                lease,
              );
              const verified = "files" in result ? result.files[0] : result;
              if (!verified || !result.response) throw unavailable();
              await readFontTransfer(directory, apiUid, request, bound.header);
              reply = {
                prefix: bound.replyPrefix(
                  digest,
                  result.response,
                  verified.optionsBytes,
                ),
                response: result.response,
              };
            } else if (update) {
              await switchUnderFontLease(
                db,
                config,
                update,
                request,
                files,
                lease,
                signal,
                {
                  active,
                  checkClaim,
                  async recheckTransfer() {
                    await readFontTransfer(directory, apiUid, request);
                    await active();
                  },
                },
              );
              frames.push("FONT_SWITCHED");
            } else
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
            if (phase.startsWith("ready-")) console.warn("font-ci ready-check");
            console.warn("font-ci " + phase);
            frames.length = 0;
            frames.push(
              error instanceof AppError && error.code === "INVALID_FONT"
                ? "INVALID_FONT"
                : "FONT_UNAVAILABLE",
            );
          }
          phase = "publish";
          await active();
          if (reply) {
            await output.writeFile(reply.prefix, { signal });
            await output.writeFile(reply.response, { signal });
          } else {
            await output.writeFile(digest + "\n" + frames.join(""), { signal });
          }
          await active();
          if (!probeCheck)
            await rename(path + "font-running", path + "font-result");
          else {
            // Keep the Runtime and Worker lease until the API finishes its
            // transaction or drops the request lock. A receipt alone is inert.
            const held = await acquireMutationLockOnHandle(output);
            try {
              published = true;
              await rename(path + "font-running", path + "font-result");
              while (!signal.aborted) {
                probeCheck();
                // The request watcher also aborts on normal API release.
                await delay(100);
              }
            } finally {
              await held.release();
            }
          }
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
    console.warn("font-ci " + phase);
    return false;
  } finally {
    await runtime?.release();
  }
}
