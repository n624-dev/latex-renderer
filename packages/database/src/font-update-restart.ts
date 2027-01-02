import { lstatSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fontSourceSchema } from "@latex-renderer/contracts/font-supply";
import { AppError, nowIso, randomSecret } from "@latex-renderer/shared";
import { acquireMutationLockOnHandle } from "../../../deploy/scripts/mutation-lock.mjs";
import { readFontLookup } from "./font-lookup.js";
import { isFamilyItem } from "./font-family.js";
import { fontsourceContinuity } from "./font-evidence.js";
import { brokenFontReferences } from "./font-selection.js";
import {
  familyGeneration,
  FontUpdates,
  validateFontUpdates,
  runningFontUpdate,
  readFontAdmission,
  fontOperationId,
  checkRefresh,
  fontChecksum,
  type Admission,
} from "./font-updates.js";
import type { RendererDatabase } from "./index.js";
import { lockdownGeneration } from "./maintenance.js";
import {
  assertMinimumFreeStorage,
  assertUserStorageQuota,
} from "./render-admission.js";
import { assertSourceWritable } from "./source-lifecycle.js";
import { openStorageDirectory } from "./storage-file.js";

type Request = Parameters<FontUpdates["start"]>[2];
interface Candidate {
  targetId: number;
  revision: number;
  ownerId: string;
  securityVersion: number;
  pin: Request["pin"];
  reviewSha256: string;
}

// The scheduled grant identifies the successful refresh. Only the writer
// can append the checksums for this particular admission and directory.
export type FontUpdateAttempt = Candidate &
  (
    | { type: "apply"; operationId?: never }
    | { type: "automatic-apply"; operationId: string }
  );

// Independent, synchronous policy lookup on the writer's snapshot. The
// revision here is the current target revision, including the spent attempt.
export interface FontRetryReview extends Candidate {
  type: Request["type"];
  observedAt: number;
  expiresAt: number;
  requestedBytes: number;
  maxUserStorageBytes: number;
  minFreeStorageBytes: number;
}
type Resolve = (targetId: number) => FontRetryReview | "denied" | undefined;
type Outcome =
  | { status: "idle" | "busy" | "blocked" }
  | { status: "completed" | "retry" | "cancelled"; id: string };

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Unconfirmed font update");
}

function requireIdleWriter(db: RendererDatabase) {
  check(!db.readOnly && db.raw.location() && !db.raw.isTransaction);
}

function directoryId(info: { dev: bigint; ino: bigint }) {
  return String(info.dev) + "/" + String(info.ino);
}

function checkDirectory(root: string, directory: string) {
  const info = lstatSync(join(root, "fonts"), { bigint: true });
  check(info.isDirectory() && directoryId(info) === directory);
}

// Each process opens its own description. A surviving Worker must keep its
// share even if the admitting process dies. Repair takes this lock exclusively.
async function withDirectory<T>(
  db: RendererDatabase,
  root: string,
  shared: boolean,
  work: (directory: string) => Promise<T> | T,
) {
  requireIdleWriter(db);
  const handle = await openStorageDirectory(root, ["fonts"]);
  const lock = await acquireMutationLockOnHandle(handle, { shared });
  try {
    const info = await handle.stat({ bigint: true });
    requireIdleWriter(db);
    check(lock.fd === handle.fd && info.nlink > 0n);
    return await work(directoryId(info));
  } finally {
    await lock.release();
  }
}

function validate(db: RendererDatabase) {
  const state = validateFontUpdates(db.raw);
  check(!brokenFontReferences(db.raw).length);
  check(
    db.raw.prepare("PRAGMA main.quick_check(font_update_operations)").get()
      ?.quick_check === "ok",
  );
  return state;
}

function encode(pin: Candidate["pin"]) {
  return JSON.stringify(fontSourceSchema.parse(pin));
}

function reviewKey(
  db: RendererDatabase,
  candidate: Candidate,
  privateAddition?: () => boolean,
) {
  const { ownerId, securityVersion, reviewSha256, pin } = candidate;
  check(
    /^[a-f0-9]{64}$/.test(reviewSha256) &&
      Number.isSafeInteger(securityVersion) &&
      securityVersion > 0,
  );
  const actor = db.users.get(ownerId);
  const generation = lockdownGeneration(db);
  if (
    !actor ||
    actor.status !== "active" ||
    actor.security_version !== securityVersion ||
    (actor.role !== "owner" &&
      actor.role !== "admin" &&
      !(
        Object.is(actor.role, "user") &&
        isFamilyItem(pin.itemId) &&
        privateAddition?.() === true
      )) ||
    generation === undefined
  )
    return;
  const continuity =
    "source" in pin && pin.source === "fontsource"
      ? fontsourceContinuity(db.raw)
      : null;
  if (continuity?.paused) return;
  return fontChecksum([
    ownerId,
    actor.role,
    securityVersion,
    generation,
    continuity?.generation,
    reviewSha256,
  ]);
}

// Use the existing 128-bit attempt slot. Only a server-derived digest
// goes into the operation ID, never a credential or a raw MCP reference.
function personalKey(attempt: string) {
  check(/^[a-f0-9]{64}$/.test(attempt));
  return (
    "updop_f1_" + Buffer.from(attempt.slice(0, 32), "hex").toString("base64url")
  );
}

export function personalFamilyResult(
  db: RendererDatabase,
  owner: string,
  attempt: string,
) {
  const row = db.raw
    .prepare(
      `
 SELECT o.id,r.font_id FROM font_update_operations o
 JOIN font_update_targets t ON t.id=o.target_id
 JOIN font_update_registrations r ON r.operation_id=o.id AND r.position=0
 JOIN font_versions f ON f.id=r.font_id
 WHERE o.id GLOB ? AND o.type='apply' AND o.role='active' AND o.status='succeeded'
 AND t.owner_user_id=? AND f.owner_user_id=? AND f.scope='private' AND f.state='ready'`,
    )
    .get(personalKey(attempt) + "_*", owner, owner);
  if (!row || typeof row.font_id !== "string") return;
  const generation = familyGeneration(db.raw, row.font_id);
  if (
    !generation?.target ||
    generation.op.id !== row.id ||
    !isFamilyItem(generation.target.item_id) ||
    readFontLookup(db.raw, generation.op.id)?.source !==
      generation.target.provider
  )
    return;
  return { id: row.font_id, provider: generation.target.provider };
}

function attemptKey(db: RendererDatabase, candidate: FontUpdateAttempt) {
  if (candidate.type === "apply") {
    check(!("operationId" in candidate));
    return "updop_f1_" + randomSecret(16);
  }
  checkRefresh(db.raw, candidate.operationId, null);
  return candidate.operationId;
}

function owned(
  db: RendererDatabase,
  directory: string,
  id: string,
  interrupted = false,
) {
  if (!interrupted) check(runningFontUpdate(db.raw)?.id === id);
  const op = readFontAdmission(db.raw, id, interrupted);
  check(op.directory === directory);
  return op;
}

// Read application state after acquiring the share, before BEGIN IMMEDIATE.
// The synchronous admission body checks the grant ID and starts the exact
// storage ID in this transaction. Join all local work before returning.
export async function withFontUpdateOwner<T>(
  db: RendererDatabase,
  root: string,
  input: FontUpdateAttempt | (() => Promise<FontUpdateAttempt>),
  admit: (
    id: string,
    startedAt: string,
    grantId: string,
    directoryId: string,
  ) => string,
  work: (id: string, checkOwner: () => void) => Promise<T>,
  // Live private grant, never serialized into an attempt or reused at restart.
  privateAddition?: () => boolean,
  personalAttempt?: string,
) {
  requireIdleWriter(db);
  const prepare = typeof input === "function" ? input : structuredClone(input);
  await mkdir(join(root, "fonts"), { recursive: true, mode: 0o770 });
  return withDirectory(db, root, true, async (directory) => {
    const candidate =
      typeof prepare === "function"
        ? structuredClone(await prepare())
        : prepare;
    requireIdleWriter(db);
    const id = db.transaction(() => {
      // In particular, do not let start retire a live paused Fontsource claim.
      check(validate(db).pending === undefined);
      assertSourceWritable(db);
      const { targetId, revision, type, pin } = candidate;
      const target = new FontUpdates(db.raw).target(targetId);
      if (privateAddition)
        check(
          type === "apply" &&
            isFamilyItem(target.item_id) &&
            !db.raw
              .prepare(
                "SELECT 1 FROM font_update_operations WHERE target_id=? AND role='active'",
              )
              .get(targetId),
        );
      const review = reviewKey(db, candidate, privateAddition);
      check(
        review &&
          target.owner_user_id === candidate.ownerId &&
          target.revision === revision,
      );
      const startedAt = nowIso();
      let key: string;
      if (personalAttempt !== undefined) {
        check(privateAddition?.() === true && type === "apply");
        key = personalKey(personalAttempt);
        check(
          !db.raw
            .prepare(
              "SELECT 1 FROM font_update_operations WHERE id GLOB ? LIMIT 1",
            )
            .get(key + "_*"),
        );
      } else key = attemptKey(db, candidate);
      const storageId = fontOperationId(db.raw, target, directory, key, {
        review,
        targetId,
        revision: revision + 1,
        type,
        startedAt,
        pin: encode(pin),
      });
      check(
        admit(
          storageId,
          startedAt,
          candidate.operationId ?? storageId,
          directory,
        ) === storageId,
      );
      // The synchronous resolver can take us past an approval deadline.
      // Roll back the start and refresh together if authority changed.
      check(reviewKey(db, candidate, privateAddition) === review);
      owned(db, directory, storageId);
      checkDirectory(root, directory);
      return storageId;
    });
    // Only valid while the operation is running under this directory share.
    // Also usable from inside the stage and switch write transactions.
    let held = true;
    const checkOwner = () =>
      db.readSnapshot(() => {
        check(held);
        const op = owned(db, directory, id);
        check(reviewKey(db, candidate, privateAddition) === op.review);
        checkDirectory(root, directory);
      });
    let result: T;
    try {
      result = await work(id, checkOwner);
    } finally {
      held = false;
    }
    check(
      db.raw
        .prepare(
          "SELECT 1 FROM font_update_operations WHERE id=? AND status IN ('succeeded','failed')",
        )
        .get(id),
    );
    return result;
  });
}

// Enter only from a freshly authenticated handoff. Reuse the same check
// inside the final switch transaction, before the operation changes roles.
export function withFontUpdateWorker<T>(
  db: RendererDatabase,
  root: string,
  id: string,
  current: () => boolean,
  work: (recheck: () => void) => Promise<T>,
  action: "activate" | "rollback" = "activate",
) {
  return withDirectory(db, root, true, async (directory) => {
    let held = true;
    const recheck = () =>
      db.readSnapshot(() => {
        check(held);
        if (action === "activate") owned(db, directory, id);
        else {
          // A previous success has no live admission binding. Never borrow
          // the running slot (even on a different target) for a rollback.
          check(Object.is(action, "rollback"));
          check(runningFontUpdate(db.raw) === undefined);
          check(
            db.raw
              .prepare(
                "SELECT 1 FROM font_update_operations WHERE id=? AND status='succeeded' AND role='last_good'",
              )
              .get(id),
          );
        }
        check(Object.is(current(), true));
        checkDirectory(root, directory);
      });
    try {
      recheck();
      return await work(recheck);
    } finally {
      held = false;
    }
  });
}

function retryable(
  db: RendererDatabase,
  root: string,
  op: Admission,
  resolve: Resolve,
  moved = false,
) {
  const target = new FontUpdates(db.raw).target(op.targetId);
  // A paused actor view cannot supply a live review. The durable pause
  // already rules out retry once the exclusive lock proves the owner left.
  if (target.provider === "fontsource" && fontsourceContinuity(db.raw).paused)
    return false;
  // Moving storage still requires intact local evidence. Never consult a
  // live grant when the original directory no longer matches.
  if (moved) return false;
  const grant = resolve(op.targetId);
  check(grant !== undefined);
  if (grant === "denied") return false;
  // An incomplete lookup cannot stand in for an explicit withdrawal.
  check(
    Number.isSafeInteger(grant.targetId) &&
      Number.isSafeInteger(grant.revision) &&
      Number.isSafeInteger(grant.securityVersion) &&
      typeof grant.ownerId === "string" &&
      grant.ownerId.length > 0 &&
      ["apply", "automatic-apply"].includes(grant.type) &&
      /^[a-f0-9]{64}$/.test(grant.reviewSha256),
  );
  const pin = encode(grant.pin);
  const {
    requestedBytes,
    maxUserStorageBytes,
    minFreeStorageBytes,
    observedAt,
    expiresAt,
  } = grant;
  check(
    [
      requestedBytes,
      maxUserStorageBytes,
      minFreeStorageBytes,
      observedAt,
      expiresAt,
    ].every((value) => Number.isSafeInteger(value) && value >= 0) &&
      requestedBytes > 0 &&
      observedAt < expiresAt,
  );
  if (
    target.revision !== op.revision ||
    !target.enabled ||
    (op.type === "automatic-apply" && !target.normal_updates) ||
    grant.targetId !== op.targetId ||
    grant.revision !== op.revision ||
    grant.ownerId !== target.owner_user_id ||
    grant.type !== op.type ||
    pin !== op.pin ||
    reviewKey(db, grant) !== op.review
  )
    return false;
  try {
    assertSourceWritable(db);
    assertUserStorageQuota(
      db,
      grant.ownerId,
      maxUserStorageBytes,
      requestedBytes,
    );
    const minimum =
      minFreeStorageBytes + db.fonts.pendingBytes() + requestedBytes;
    check(Number.isSafeInteger(minimum));
    assertMinimumFreeStorage(root, minimum);
  } catch (error) {
    if (
      error instanceof AppError &&
      ["USER_STORAGE_QUOTA", "STORAGE_PRESSURE", "MAINTENANCE"].includes(
        error.code,
      )
    )
      return false;
    throw error;
  }
  const now = Date.now();
  return observedAt <= now && now < expiresAt;
}

// Startup scans the single pending slot. A caller resolving a lost reply can
// name an exact ID, including an older success now retained after rollback.
export async function reconcileFontUpdate(
  db: RendererDatabase,
  root: string,
  resolve: Resolve,
  expectedId?: string,
): Promise<Outcome> {
  try {
    // No directory is required on a new installation with no update history.
    requireIdleWriter(db);
    if (
      expectedId === undefined &&
      db.readSnapshot(() => {
        if (
          db.raw.prepare("SELECT 1 FROM font_update_operations LIMIT 1").get()
        )
          return false;
        validate(db);
        return true;
      })
    )
      return { status: "idle" };
    return await withDirectory<Outcome>(db, root, false, (directory) =>
      db.cleanupTransaction<Outcome>(() => {
        const { pending, admission: op } = validate(db);
        const id = expectedId ?? pending;
        if (id === undefined) return { status: "idle" };
        check(typeof id === "string");
        const row = db.raw
          .prepare(
            "SELECT status,error,target_id,revision FROM font_update_operations WHERE id=?",
          )
          .get(id);
        check(row);
        if (row.status === "succeeded") return { status: "completed", id };
        if (row.status === "failed") {
          if (
            row.error !== "interrupted" ||
            pending !== undefined ||
            new FontUpdates(db.raw).target(Number(row.target_id)).revision !==
              row.revision
          )
            return { status: "cancelled", id };
          const previous = owned(db, directory, id, true);
          return {
            status: retryable(db, root, previous, resolve)
              ? "retry"
              : "cancelled",
            id,
          };
        }
        check(pending === id && op?.id === id);
        const moved = op.directory !== directory;
        // Only this exclusive writer may retire an admission from another
        // directory. It cannot use it to authorize work or a retry.
        const retry = retryable(db, root, op, resolve, moved);
        const at = nowIso();
        checkDirectory(root, directory);
        new FontUpdates(db.raw).fail(
          id,
          retry ? "interrupted" : "cancelled",
          at < op.startedAt ? op.startedAt : at,
          moved ? "storage_changed" : null,
        );
        check(validate(db).pending === undefined);
        checkDirectory(root, directory);
        return { status: retry ? "retry" : "cancelled", id };
      }),
    );
  } catch (error) {
    return {
      status:
        (error as NodeJS.ErrnoException | null)?.code === "MUTATION_LOCK_BUSY"
          ? "busy"
          : "blocked",
    };
  }
}
