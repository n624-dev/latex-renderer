import { acquireMutationLockOnHandle } from "../../../deploy/scripts/mutation-lock.mjs";
import type { FileHandle } from "node:fs/promises";
import { fontIdsSchema, type RenderEngine } from "@latex-renderer/contracts";
import type { FontUpdates } from "./font-updates.js";
import {
  fontArchiveDispatchSchema,
  fontDispatchSchema,
  fontSupplyDispatchSchema,
  type FontDispatch,
} from "@latex-renderer/contracts/font-supply";
import {
  fontUploadTimeoutMs,
  maxFontUploadBytes,
  maxFontHeaderBytes,
} from "@latex-renderer/contracts/font-upload";
import { sha256Hex } from "@latex-renderer/shared";
import { intakeSlots } from "@latex-renderer/zip-validation";
import { openDirectoryFile, openStorageDirectory } from "./storage-file.js";
import {
  maxInspectionResponseBytes,
  unavailable,
} from "./font-inspection-result.js";

export * from "./font-inspection-result.js";
export * from "./font-supply-inspection.js";
export * from "./font-supply-handoff.js";
export { prepareFontArchive } from "./font-archive-inspection.js";
export {
  fontSupplyGeneration,
  fontSupplyPrincipal,
  fontSupplyIdentity,
  issueFontSupply,
  fontSupplyAdmission,
  type FontSupplyOwner,
} from "./font-supply-claims.js";
export {
  preparationCandidate,
  presentPreparationLease,
  purgePreparationDispatches,
} from "./font-preparation-dispatch.js";
export * from "./font-preparation-approvals.js";
export {
  hasFontPreparationHold,
  preparationFiles,
  preparationRegistrations,
  takePreparationLoad,
  type PreparationLoadApproval,
  type PreparationLoadBatch,
} from "./font-preparation-claims.js";

export const requestLimit = 8192;
export const maxFontTransferBytes = maxFontUploadBytes - maxFontHeaderBytes - 1;
export const replyLimit = (count: number) =>
  128 + count * (maxInspectionResponseBytes + 1);

export async function openFontWorkspace(
  root: string,
  slot: string,
  apiUid: number,
) {
  if (!intakeSlots.includes(slot) || !apiUid || !process.geteuid?.())
    throw unavailable();
  return openStorageDirectory(
    root,
    [".zip-intake", slot, "work"],
    async (directory, depth) => {
      const info = await directory.stat();
      if (
        info.mode & 0o002 ||
        info.gid !== process.getegid?.() ||
        (depth === 3 && info.uid !== apiUid)
      )
        throw unavailable();
    },
  );
}

export function directoryPath(directory: FileHandle) {
  return `/proc/self/fd/${directory.fd}/`;
}

// No path from a request, no blocking FIFO opens, no unbounded readFile on
// mutable storage. Pin the inode until both identity checks have completed.
export async function readOwnedFile(
  directory: FileHandle,
  name: "upload" | "font-request" | "font-result" | ".font-inspection",
  owner: number,
  limit: number,
) {
  const file = await openDirectoryFile(directory, name);
  try {
    const before = await file.stat({ bigint: true });
    if (
      !owner ||
      before.nlink !== 1n ||
      Number(before.uid) !== owner ||
      Number(before.gid) !== process.getegid?.() ||
      before.mode & 0o027n ||
      before.size < 1n ||
      before.size > BigInt(limit)
    )
      throw unavailable();
    const data = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(
        data,
        offset,
        data.length - offset,
        offset,
      );
      if (!bytesRead) throw unavailable();
      offset += bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (
      after.ctimeNs !== before.ctimeNs ||
      after.size !== before.size ||
      after.nlink !== 1n
    )
      throw unavailable();
    if (name === "font-request") {
      // A crash drops the API lease even if the workspace has not been reclaimed.
      const abandoned = await acquireMutationLockOnHandle(file).catch(
        (error: unknown) => {
          if ((error as NodeJS.ErrnoException).code !== "MUTATION_LOCK_BUSY")
            throw error;
        },
      );
      if (abandoned) {
        await abandoned.release();
        throw unavailable();
      }
    }
    return data;
  } finally {
    await file.close();
  }
}

export function dispatchBytes(dispatch: FontDispatch) {
  return Buffer.from(JSON.stringify(dispatch));
}

type Registration = {
  fontId: string;
  scope: "private" | "shared";
};

export type FontSwitchSelection = Parameters<
  FontUpdates["switchSelection"]
>[1] & {
  owner: string;
  engine: RenderEngine;
  runtimeDigest: string;
} & (
    | (Registration & { registrations?: never })
    | {
        registrations: readonly Readonly<Registration>[];
        fontId?: never;
        scope?: never;
      }
  );

export function fontSwitchRegistrations(selection: FontSwitchSelection) {
  const batch = selection.registrations;
  if (
    batch !== undefined &&
    (!Array.isArray(batch) ||
      batch.length < 2 ||
      batch.length > 16 ||
      "fontId" in selection ||
      "scope" in selection)
  )
    throw unavailable();
  const members: readonly Registration[] =
    selection.registrations === undefined
      ? [selection]
      : selection.registrations;
  const ids = fontIdsSchema.parse(members.map((member) => member.fontId));
  if (
    new Set(ids).size !== members.length ||
    members.some((member) => !["private", "shared"].includes(member.scope))
  )
    throw unavailable();
  return members;
}

// Bind the exact selection to the B3 transfer. The Worker computes this from
// its separate admission. It never deserializes authority from the upload.
export function fontSwitchHeader(selection: FontSwitchSelection) {
  const { id, revision, expectedActive, action, owner, engine, runtimeDigest } =
    selection;
  const members = fontSwitchRegistrations(selection);
  return Buffer.from(
    JSON.stringify([
      selection.registrations ? "font-load-v2" : "font-load-v1",
      id,
      revision,
      expectedActive,
      action,
      owner,
      ...members.flatMap(({ fontId, scope }) => [fontId, scope]),
      engine,
      runtimeDigest,
    ]) + "\n",
  );
}

const requestSchema = fontDispatchSchema
  .or(fontSupplyDispatchSchema)
  .or(fontArchiveDispatchSchema);

export function parseDispatch(data: Buffer) {
  if (data.length > requestLimit) throw unavailable();
  const request = requestSchema.parse(JSON.parse(data.toString("utf8")));
  const remaining = request.expires - Date.now();
  if (
    !data.equals(dispatchBytes(request)) ||
    remaining <= 0 ||
    remaining > fontUploadTimeoutMs ||
    request.files.reduce((sum, file) => sum + file.size, 0) >
      maxFontTransferBytes
  )
    throw unavailable();
  return request;
}

export async function readFontTransfer(
  directory: FileHandle,
  owner: number,
  dispatch: FontDispatch,
  expectedHeader?: Buffer,
) {
  const data = await readOwnedFile(
    directory,
    "upload",
    owner,
    maxFontUploadBytes,
  );
  if (sha256Hex(data) !== dispatch.transfer) throw unavailable();
  let offset = data.subarray(0, maxFontHeaderBytes + 1).indexOf(10) + 1;
  if (
    !offset ||
    (expectedHeader && !data.subarray(0, offset).equals(expectedHeader))
  )
    throw unavailable();
  const files = dispatch.files.map(({ size, sha256 }) => {
    const bytes = data.subarray(offset, offset + size);
    offset += size;
    if (bytes.length !== size || sha256Hex(bytes) !== sha256)
      throw unavailable();
    return bytes;
  });
  if (offset !== data.length) throw unavailable();
  return files;
}
