import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import { maxAdvisoryBytes } from "./security-advisories.mjs";

// Each fix's CVE and advisory IDs come from the append-only catalog. Allow
// room for every Runtime in both activation snapshots, plus state metadata
// and platform bindings derived from pre-v2 catalogs.
const maxManagerRecordBytes = 16 * maxAdvisoryBytes;
const runtimeSlots = ["current", "previous", "pendingInitialRuntime"];
// The log cleanup unit and the tmpfiles age rule both keep an operation record
// for at least 30 days after its last write. The record is first written when
// its identity is issued, so retention can only have removed a record whose
// identity is older than that.
const operationRecordRetentionMs = 30 * 24 * 60 * 60 * 1000;

export function activationJournalRecord({
  previousState,
  nextState,
  ...journal
}) {
  const evidence = new Map();
  function snapshot(state) {
    const copy = { ...state };
    delete copy.securityCatalog;
    for (const slot of runtimeSlots) {
      const runtime = copy[slot];
      if (!runtime?.securityUpdate) continue;
      const { securityUpdate, ...fields } = runtime;
      const key = JSON.stringify(securityUpdate);
      if (!evidence.has(key)) evidence.set(key, evidence.size);
      copy[slot] = { ...fields, securityUpdateRef: evidence.get(key) };
    }
    return copy;
  }
  return {
    ...journal,
    version: 2,
    previousState: snapshot(previousState),
    nextState: snapshot(nextState),
    securityUpdates: [...evidence.keys()].map((key) => JSON.parse(key)),
  };
}

export function restoreActivationJournalRecord(journal) {
  if (journal.version === 1) return journal;
  if (journal.version !== 2 || !Array.isArray(journal.securityUpdates))
    throw new Error("Invalid activation journal evidence");
  function snapshot(state) {
    const copy = { ...state };
    for (const slot of runtimeSlots) {
      const runtime = copy[slot];
      if (runtime?.securityUpdateRef === undefined) continue;
      const { securityUpdateRef, ...fields } = runtime;
      const evidence = journal.securityUpdates[securityUpdateRef];
      if (
        !Number.isSafeInteger(securityUpdateRef) ||
        !evidence ||
        typeof evidence !== "object"
      )
        throw new Error("Invalid activation journal evidence reference");
      copy[slot] = { ...fields, securityUpdate: evidence };
    }
    return copy;
  }
  return {
    ...journal,
    previousState: snapshot(journal.previousState),
    nextState: snapshot(journal.nextState),
  };
}

export function serializeManagerRecord(value) {
  const contents = JSON.stringify(value) + "\n";
  if (Buffer.byteLength(contents) > maxManagerRecordBytes)
    throw new Error("Manager operation state exceeds the size limit");
  return contents;
}

/** The boot restoration receipt is written last, after both derived files.
 * Initial setup must not report success for a missing/different Runtime. */
export async function requireInitialRuntimeInventory(root, image, identity) {
  if (!/^sha256:[a-f0-9]{64}$/.test(image) || (await realpath(root)) !== root)
    throw new Error("Initial Runtime inventory identity is invalid");
  const directory = await lstat(root);
  if (
    !directory.isDirectory() ||
    directory.uid !== identity.uid ||
    directory.gid !== identity.gid ||
    (directory.mode & 0o7777) !== 0o750
  )
    throw new Error(
      "Runtime inventory directory has unsafe ownership or permissions",
    );
  for (const name of ["packages.txt", "fonts.txt", "runtime-image.txt"]) {
    const handle = await open(
      `${root}/${name}`,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await handle.stat();
      if (
        !info.isFile() ||
        info.nlink !== 1 ||
        info.dev !== directory.dev ||
        info.uid !== identity.uid ||
        info.gid !== identity.gid ||
        (info.mode & 0o7777) !== 0o640 ||
        info.size < 1 ||
        info.size > 8 * 1024 ** 2
      )
        throw new Error("Initial Runtime inventory file is unsafe or empty");
      const text = (await handle.readFile("utf8")).trim();
      if (!text || (name === "runtime-image.txt" && text !== image))
        throw new Error(
          "Initial Runtime inventory does not match the selected image",
        );
    } finally {
      await handle.close();
    }
  }
}

export async function readManagerRecord(path) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await file.stat();
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.uid !== process.getuid() ||
      info.mode & 0o022 ||
      info.size > maxManagerRecordBytes ||
      (await realpath(path)) !== path
    )
      throw new Error("Unsafe Manager operation state");
    return JSON.parse(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
}
export async function imageActivationNeedsRecovery(
  root = "/var/lib/latex-renderer-image-manager",
) {
  try {
    const journal = await readManagerRecord(
      join(root, "activation-journal.json"),
    );
    if (
      ![1, 2].includes(journal?.version) ||
      typeof journal.oldEnv !== "string" ||
      typeof journal.newImageId !== "string"
    )
      throw new Error("Corrupt image activation journal");
    return true;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return false;
  }
}

export async function imageManagerNeedsRecovery(
  root = "/var/lib/latex-renderer-image-manager",
) {
  if (await imageActivationNeedsRecovery(root)) return true;
  const state = await readManagerRecord(join(root, "state.json"));
  if (
    state?.version !== 1 ||
    !state.desired ||
    typeof state.desired !== "object"
  )
    throw new Error("Corrupt Image Manager state");
  if (state.lastOperationId === null || state.lastOperationId === undefined)
    return false;
  if (
    typeof state.lastOperationId !== "string" ||
    !/^imgop_[0-9]{13}_[a-z0-9]{1,16}$/.test(state.lastOperationId)
  )
    throw new Error("Invalid image operation identity");
  let operation;
  try {
    operation = await readManagerRecord(
      join(root, "operations", `${state.lastOperationId}.json`),
    );
  } catch (error) {
    // After a long idle period the state still names the last operation, but
    // retention has removed its record. The manager has nothing to recover
    // for it. A record that is missing before retention applies is reported.
    const issuedAt = Number(state.lastOperationId.slice(6, 19));
    if (
      error.code !== "ENOENT" ||
      Date.now() - issuedAt <= operationRecordRetentionMs
    )
      throw error;
    return false;
  }
  if (
    operation.id !== state.lastOperationId ||
    !["running", "succeeded", "failed"].includes(operation.status)
  )
    throw new Error("Corrupt image operation record");
  return operation.status === "running";
}
