import { randomUUID } from "node:crypto";
import { rename, writeFile, type FileHandle } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { fontEngines } from "@latex-renderer/contracts";
import {
  familyProbeSchema,
  fetchedDispatchSchema,
  fontProbeLeaseSchema,
} from "@latex-renderer/contracts/font-supply";
import { fontUploadTimeoutMs } from "@latex-renderer/contracts/font-upload";
import {
  assertMinimumFreeStorage,
  type FontFace,
  type FontUpdateWorker,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  directoryPath,
  dispatchBytes,
  familyRequestLimit,
  openFontWorkspace,
  planFetchedFont,
  readOwnedFile,
  replyLimit,
  unavailable,
  type FetchedFile,
} from "@latex-renderer/database/font-handoff";
import { sha256Hex, AppError } from "@latex-renderer/shared";
import { withBufferedIntake } from "@latex-renderer/zip-validation";
import { exchangeFontRequest, verifyReply } from "./font-dispatch.js";

interface Dispatch {
  database: RendererDatabase;
  storageRoot: string;
  userId: string;
  workerUid: number;
  minFreeStorageBytes: number;
  authorize: () => void;
}
interface FileInput {
  filename: string;
  bytes: Buffer;
}
interface Attempt {
  directory: FileHandle;
  data: Buffer;
  transfer: Buffer;
  digest: string;
  expires: number;
  signal: AbortSignal;
  check: () => void;
}

async function attempt<T>(
  config: Dispatch,
  kind: "font-fetched-v1" | "font-probe-v1",
  inputs: FileInput[],
  limit: number,
  caller: AbortSignal,
  run: (a: Attempt) => Promise<T>,
) {
  const { storageRoot, userId, workerUid, minFreeStorageBytes, authorize } =
    config;
  const uid = process.geteuid?.();
  if (!uid || !Number.isSafeInteger(workerUid) || workerUid <= 0)
    throw unavailable();
  const signal = AbortSignal.any([
    caller,
    AbortSignal.timeout(fontUploadTimeoutMs),
  ]);
  const expires = Date.now() + fontUploadTimeoutMs;
  const check = () => {
    signal.throwIfAborted();
    if (Date.now() >= expires) throw unavailable();
    authorize();
  };
  check();
  const transfer = Buffer.concat([
    Buffer.from(kind + "\n"),
    ...inputs.map((f) => f.bytes),
  ]);
  const schema =
    kind === "font-fetched-v1" ? fetchedDispatchSchema : familyProbeSchema;
  const data = dispatchBytes(
    schema.parse({
      kind,
      attempt: randomUUID(),
      expires,
      transfer: sha256Hex(transfer),
      files: inputs.map(({ filename, bytes }) => ({
        filename,
        size: bytes.length,
        sha256: sha256Hex(bytes),
      })),
    }),
  );
  const footprint = {
    bytes: transfer.length + familyRequestLimit + limit + 2048,
    inodes: 7,
  };
  return withBufferedIntake(
    storageRoot,
    userId,
    footprint,
    async (workspace) => {
      check();
      assertMinimumFreeStorage(
        storageRoot,
        minFreeStorageBytes + footprint.bytes,
      );
      const directory = await openFontWorkspace(
        storageRoot,
        basename(dirname(workspace)),
        uid,
      );
      try {
        await writeFile(directoryPath(directory) + "upload", transfer, {
          flag: "wx",
          mode: 0o640,
          signal,
        });
        return await run({
          directory,
          data,
          transfer,
          digest: sha256Hex(data),
          expires,
          signal,
          check,
        });
      } finally {
        await directory.close();
      }
    },
  );
}

export function dispatchFetchedFont(
  config: Dispatch,
  file: FetchedFile,
  bytes: Buffer,
  caller: AbortSignal,
) {
  const plan = planFetchedFont(file);
  plan.checkInput(bytes);
  const limit = 65 + plan.limit;
  return attempt(
    config,
    "font-fetched-v1",
    [{ filename: file.filename, bytes }],
    limit,
    caller,
    async ({ directory, data, signal, check, transfer }) => {
      const response = await exchangeFontRequest(
        directory,
        config.workerUid,
        data,
        limit,
        signal,
        check,
        (reply, digest) => {
          if (!reply.subarray(0, 65).equals(Buffer.from(digest + "\n")))
            throw unavailable();
          if (reply.subarray(65).equals(Buffer.from("INVALID_FONT")))
            throw new AppError("INVALID_FONT", "Invalid font", 400);
          if (reply.subarray(65).equals(Buffer.from("FONT_UNAVAILABLE")))
            throw unavailable();
          return reply.subarray(65);
        },
      );
      await unchanged(directory, "upload", transfer);
      check();
      return response;
    },
  );
}

async function unchanged(
  directory: FileHandle,
  name: "upload" | "font-request" | "font-challenge",
  expected: Buffer,
) {
  const data = await readOwnedFile(
    directory,
    name,
    process.geteuid?.() ?? 0,
    expected.length,
  );
  if (!data.equals(expected)) throw unavailable();
}
function missing(error: unknown): undefined {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw unavailable();
  return undefined;
}

// Warm up first. Only the API can issue the nonce for the staged IDs. No
// credentials, database operation or switch authority cross the workspace.
export async function withFamilyWorker<T>(
  config: Dispatch,
  files: (FileInput & { faces: FontFace[] })[],
  caller: AbortSignal,
  run: (worker: FontUpdateWorker) => Promise<T>,
) {
  const { database, workerUid } = config;
  const limit = replyLimit(files.length) + 65;
  const result = await attempt(
    config,
    "font-probe-v1",
    files,
    limit,
    caller,
    async ({ directory, data, digest, check, signal, expires, transfer }) => {
      const path = directoryPath(directory);
      const inputs = files.map(({ filename, bytes }) => ({
        declaration: { filename },
        bytes,
      }));
      return exchangeFontRequest<{ value: T }>(
        directory,
        workerUid,
        data,
        limit,
        signal,
        check,
        () => {
          throw unavailable();
        },
        async () => {
          const ready = await readOwnedFile(
            directory,
            "font-ready",
            workerUid,
            2048,
          ).catch(missing);
          if (!ready) return;
          if (!ready.subarray(0, 65).equals(Buffer.from(digest + "\n")))
            throw unavailable();
          const { workerId, ...lease } = fontProbeLeaseSchema.parse(
            JSON.parse(ready.toString("utf8", 65)),
          );
          if (lease.expiresAt !== expires) throw unavailable();
          const current = () => {
            check();
            const live = database.settings.value<{
              workerId: string;
              stopping: boolean;
              at: string;
            } | null>("worker_heartbeat", null);
            const age = Date.now() - Date.parse(live?.at ?? "");
            if (
              !live ||
              live.workerId !== workerId ||
              !Object.is(live.stopping, false) ||
              !(age >= 0 && age < 30000)
            )
              throw unavailable();
            return { ...lease };
          };
          let receipt: Buffer | undefined, token: Buffer | undefined;
          const read = () =>
            readOwnedFile(directory, "font-result", workerUid, limit, true);
          const recheckHandoff = async () => {
            if (!receipt || !token) throw unavailable();
            await unchanged(directory, "font-request", data);
            await unchanged(directory, "upload", transfer);
            await unchanged(directory, "font-challenge", token);
            if (
              !ready.equals(
                await readOwnedFile(directory, "font-ready", workerUid, 2048),
              ) ||
              !receipt.equals(await read())
            )
              throw unavailable();
            current();
          };
          const value = await run({
            current,
            recheckHandoff,
            async loadAndVerify(input, expiry) {
              current();
              if (
                token ||
                !isDeepStrictEqual(lease, {
                  leaseId: input.leaseId,
                  expiresAt: input.expiresAt,
                  runtimeDigest: input.runtimeDigest,
                  engine: input.engine,
                  cacheSha256: input.cacheSha256,
                })
              )
                throw unavailable();
              token = Buffer.from(
                sha256Hex(JSON.stringify([digest, input])),
                "hex",
              );
              const active = AbortSignal.any([expiry, signal]);
              await writeFile(path + "font-token", token, {
                flag: "wx",
                mode: 0o640,
                signal: active,
              });
              await rename(path + "font-token", path + "font-challenge");
              for (;;) {
                current();
                active.throwIfAborted();
                receipt = await read().catch(missing);
                if (receipt) break;
                await delay(100, undefined, { signal: active });
              }
              const prefix = Buffer.from(
                digest + "\n" + token.toString("hex") + "\n",
              );
              if (!receipt.subarray(0, prefix.length).equals(prefix))
                throw unavailable();
              const frames = verifyReply(
                receipt.subarray(65),
                token.toString("hex"),
                inputs,
              );
              let at = 0;
              const loaded = frames.flatMap(({ inspection }, i) => {
                if (
                  !isDeepStrictEqual(inspection.faces, files[i]?.faces) ||
                  !fontEngines(inspection.faces)?.includes(lease.engine)
                )
                  throw unavailable();
                return inspection.faces.map(({ index }) => {
                  const face = input.fonts[at++];
                  if (
                    !face ||
                    face.faceIndex !== index ||
                    !isDeepStrictEqual(face.output, inspection.output)
                  )
                    throw unavailable();
                  return {
                    ...face,
                    stage: "usable" as const,
                    state: "ready" as const,
                    runtimeDigest: lease.runtimeDigest,
                    engine: lease.engine,
                  };
                });
              });
              if (at !== input.fonts.length) throw unavailable();
              await recheckHandoff();
              return {
                nonce: input.nonce,
                operationId: input.operationId,
                revision: input.revision,
                leaseId: lease.leaseId,
                cacheSha256: lease.cacheSha256,
                loaded,
              };
            },
          });
          return { value };
        },
      );
    },
  );
  return result.value;
}
