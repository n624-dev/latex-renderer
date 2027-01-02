import { acquireMutationLockOnHandle } from "../../../deploy/scripts/mutation-lock.mjs";
import { readFileSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { fontIdSchema, type RenderEngine } from "@latex-renderer/contracts";
import type { FontUpdates } from "./font-updates.js";
import {
  fontArchiveDispatchSchema,
  iconDispatchSchema,
  fetchedDispatchSchema,
  familyProbeSchema,
  fontDispatchSchema,
  fontFamilyDispatchSchema,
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
export {
  prepareFontArchive,
  planFetchedFont,
} from "./font-archive-inspection.js";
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

export function workerFontInspection(apiUid = fontPeerUid("worker")) {
  return { apiUid, ...(apiUid > 0 && { familyIntake: true }) };
}

export const requestLimit = 8192;
export const familyRequestLimit = 32768;
export const maxFontTransferBytes = maxFontUploadBytes - maxFontHeaderBytes - 1;
export const replyLimit = (count: number) =>
  128 + count * (maxInspectionResponseBytes + 1);

// Resolve only the two local service accounts. Zero disables transfers
// without selecting the in-process parser or disabling unrelated services.
export function fontPeerUid(role: "api" | "worker") {
  try {
    const rows = readFileSync("/etc/passwd", "utf8")
      .split("\n")
      .map((line) => line.split(":"));
    const account = (name: string) => {
      const entries = rows.filter((row) => row[0] === name);
      const raw = entries[0]?.[2] ?? "";
      const uid = Number(raw);
      if (
        entries.length !== 1 ||
        !/^[1-9]\d*$/.test(raw) ||
        uid >= 0xffffffff ||
        rows.filter((row) => Number(row[2]) === uid).length !== 1
      )
        throw unavailable();
      return uid;
    };
    const api = account("latex-renderer");
    const worker = account("latex-render-worker");
    const self = role === "api" ? api : worker;
    if (process.getuid?.() === self && process.geteuid?.() === self)
      return role === "api" ? worker : api;
  } catch {
    // Missing, ambiguous or inaccessible account database.
  }
  return 0;
}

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
  name:
    | "font-ready"
    | "font-challenge"
    | "upload"
    | "font-request"
    | "font-result"
    | ".font-inspection",
  owner: number,
  limit: number,
  locked = false,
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
    if (name === "font-request" || locked) {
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
} & (Registration | { members: readonly Registration[] });

function checkFamilySize(members: unknown) {
  if (!Array.isArray(members) || members.length < 2 || members.length > 64)
    throw unavailable();
}

export function fontSwitchRegistrations(
  selection: FontSwitchSelection,
): readonly Registration[] {
  if ("registrations" in selection) throw unavailable();
  const family = "members" in selection;
  const members: readonly Registration[] = family
    ? selection.members
    : [selection];
  if (family) {
    if ("scope" in selection || "fontId" in selection) throw unavailable();
    checkFamilySize(members);
  }
  const ids = new Set<string>();
  for (const { fontId, scope } of members) {
    if (
      !["private", "shared"].includes(scope) ||
      scope !== members[0]?.scope ||
      ids.has(fontId)
    )
      throw unavailable();
    ids.add(fontIdSchema.parse(fontId));
  }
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
      members.length === 1 ? "font-load-v1" : "font-family-v1",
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
  .or(iconDispatchSchema)
  .or(fetchedDispatchSchema)
  .or(familyProbeSchema)
  .or(fontFamilyDispatchSchema)
  .or(fontSupplyDispatchSchema)
  .or(fontArchiveDispatchSchema);

export function parseDispatch(data: Buffer) {
  if (data.length > familyRequestLimit) throw unavailable();
  const request = requestSchema.parse(JSON.parse(data.toString("utf8")));
  const family =
    "kind" in request &&
    (request.kind === "font-family-v1" || request.kind === "font-probe-v1");
  if (!family && data.length > requestLimit) throw unavailable();
  const remaining = request.expires - Date.now();
  if (
    !data.equals(dispatchBytes(request)) ||
    remaining <= 0 ||
    remaining > fontUploadTimeoutMs ||
    request.files.reduce((sum, file) => sum + file.size, 0) >
      (family ? 2 : 1) * maxFontTransferBytes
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
    maxFontUploadBytes +
      ("kind" in dispatch &&
      (dispatch.kind === "font-family-v1" || dispatch.kind === "font-probe-v1")
        ? maxFontTransferBytes
        : 0),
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
