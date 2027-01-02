import { sha256Hex } from "@latex-renderer/shared";
import type { RenderEngine } from "@latex-renderer/contracts";
import type {
  FontBlob,
  FontRegistrationEvidence,
} from "@latex-renderer/contracts/font-supply";
import { unavailable } from "./font-inspection-result.js";
import { registrationBlobs } from "./font-evidence.js";
import { verifyStorageFile } from "./storage-file.js";
import type { RendererDatabase } from "./index.js";
import type { FontReservation } from "./repositories/fonts.js";
import { claimGenerationSql } from "./maintenance.js";
import {
  assertMinimumFreeStorage,
  assertUserStorageQuota,
  type RenderStorageLimits,
} from "./render-admission.js";
import { assertSourceWritable } from "./source-lifecycle.js";

export const fontStagingLifetimeMs = 600_000;

// Expiry and emergency stops release capacity even after process loss.
// Neither grants permission to reinsert the preparation.
const currentWindow = `expires_at>:now AND lockdown_generation=${claimGenerationSql}`;
export const pendingPreparationBytesSql = `SELECT COALESCE(SUM(reserved_bytes),0)
  FROM font_preparation_claims WHERE released=0 AND ${currentWindow}`;

// Worker-side corroboration of an independently authorized plan. This
// read can never reconstruct the issuer's exchange or release capability.
export function hasFontPreparationHold(
  db: RendererDatabase,
  preparationId: string,
  digest: string,
  userId: string,
  charge: number,
) {
  return !!db.raw
    .prepare(
      `SELECT 1 FROM font_preparation_claims
    WHERE preparation_hash=:key AND plan_hash=:digest AND owner_user_id=:userId
    AND reserved_bytes=:charge AND released=0 AND ${currentWindow}`,
    )
    .get({
      key: sha256Hex(preparationId),
      digest,
      userId,
      charge,
      now: Date.now(),
    });
}

export interface PreparationLoadApproval {
  preparationId: string;
  actor: { type: string; id: string; userId: string };
  selected: readonly { id: string; output: FontBlob }[];
  planDigest: string;
  expiresAt: number;
}

export interface PreparationLoadBatch extends PreparationLoadApproval {
  engine: RenderEngine;
  runtimeDigest: string;
  registrationDigest: string;
  added: { id: string; output: FontBlob; faceIndices: number[] }[];
}

export function preparationRegistrations(db: RendererDatabase, ids: string[]) {
  const read = db.raw
    .prepare(`SELECT f.*,e.record_json,e.record_sha256 FROM font_versions f
    LEFT JOIN font_registration_evidence e ON e.font_id=f.id WHERE f.id=?`);
  const rows = ids.map((id) => {
    const row = read.get(id);
    if (!row) throw unavailable();
    return row;
  });
  return { rows, registrationDigest: sha256Hex(JSON.stringify(rows)) };
}

// Snapshot all roles alongside the registrations. Both the store and a
// separate Worker verify the distinct files outside the SQLite transaction.
export function preparationFiles(db: RendererDatabase, ids: string[]) {
  const blobs = new Map<string, FontBlob>();
  for (const id of ids) {
    for (const blob of registrationBlobs(db.raw, id)) {
      const prior = blobs.get(blob.sha256);
      if (prior && prior.size !== blob.size) throw unavailable();
      blobs.set(blob.sha256, blob);
    }
  }
  return async (root: string, signal: AbortSignal) => {
    for (const blob of blobs.values()) {
      signal.throwIfAborted();
      await verifyStorageFile(root, `fonts/${blob.sha256}`, blob, "Font", () =>
        signal.throwIfAborted(),
      );
    }
  };
}

// Only the exchanging handle can bind the live store callback. A copied
// batch or a replacement recheck cannot reconstruct this in-process link.
type Recheck = () => Promise<void>;
export const committedLoads = new WeakSet<Recheck>();
const loads = new WeakMap<
  Recheck,
  {
    db: RendererDatabase;
    storageRoot: string;
    batch: PreparationLoadBatch;
    signal: AbortSignal;
    validateLocked: () => void;
    personal: boolean;
  }
>();

export function takePreparationLoad(
  db: RendererDatabase,
  storageRoot: string,
  batch: PreparationLoadBatch,
  signal: AbortSignal,
  recheck: Recheck,
  registering = false,
) {
  const bound = loads.get(recheck);
  loads.delete(recheck);
  if (
    !bound ||
    (registering && !bound.personal) ||
    bound.db !== db ||
    bound.storageRoot !== storageRoot ||
    bound.batch !== batch ||
    bound.signal !== signal ||
    signal.aborted
  )
    throw unavailable();
  return bound.validateLocked;
}

interface Reservation extends RenderStorageLimits {
  maxUserStorageBytes: number;
  storageRoot: string;
}

// Only the winning insert returns a handle. Never recover one by digest.
export function claimFontPreparation(
  db: RendererDatabase,
  limits: Reservation,
  preparationId: string,
  {
    digest,
    userId,
    charge,
  }: { digest: string; userId: string; charge: number },
  current: () => boolean,
) {
  if (
    db.readOnly ||
    db.raw.isTransaction ||
    !db.raw.location() ||
    !preparationId
  )
    return;
  const key = sha256Hex(preparationId);
  const {
    storageRoot,
    minFreeStorageBytes = 0,
    maxUserStorageBytes,
    readFreeStorageBytes,
  } = limits;
  function capacity() {
    // The reservation is already included in both totals.
    assertUserStorageQuota(db, userId, maxUserStorageBytes, 0);
    const minimum = minFreeStorageBytes + db.fonts.pendingBytes();
    if (!Number.isSafeInteger(minimum))
      throw new Error("Invalid storage limit");
    assertMinimumFreeStorage(
      storageRoot,
      minimum,
      readFreeStorageBytes &&
        ((root) => {
          const free = readFreeStorageBytes(root);
          if (!Number.isSafeInteger(free))
            throw new Error("Unknown free storage");
          return free;
        }),
    );
  }
  return db.transaction(() => {
    assertSourceWritable(db);
    if (!current()) return;
    const expiresAt = Date.now() + fontStagingLifetimeMs;
    const inserted = db.raw
      .prepare(
        `INSERT INTO font_preparation_claims
        (preparation_hash,plan_hash,owner_user_id,reserved_bytes,lockdown_generation,expires_at)
       VALUES (?,?,?,?,${claimGenerationSql},?) ON CONFLICT(preparation_hash) DO NOTHING`,
      )
      .run(key, digest, userId, charge, expiresAt);
    if (!inserted.changes) return;
    capacity();
    const deadline = AbortSignal.timeout(fontStagingLifetimeMs);
    let released = false;
    let staged: string[] | undefined;
    let bound: Recheck | undefined;
    const committed = () => !!bound && committedLoads.has(bound);
    const match = `preparation_hash=:key AND plan_hash=:digest AND owner_user_id=:userId
      AND reserved_bytes=:charge AND expires_at=:expiresAt AND ${currentWindow}`;
    const params = () => ({
      key,
      digest,
      userId,
      charge,
      expiresAt,
      now: Date.now(),
    });
    function active() {
      if (
        released ||
        deadline.aborted ||
        !db.raw
          .prepare(
            `SELECT 1 FROM font_preparation_claims WHERE ${match} AND released=:spent AND exchanged=:spent`,
          )
          .get({ ...params(), spent: Number(!!staged) })
      )
        return false;
      if (staged) {
        for (const id of staged) db.fonts.requireStaging(id);
        assertUserStorageQuota(db, userId, maxUserStorageBytes, 0);
      } else capacity();
      return true;
    }
    return {
      deadline,
      expiresAt,
      charge,
      committed,
      held: () => !staged && active(),
      active,
      // Called only inside the winning store's reservation transaction. The
      // original claim committed separately and survives any rollback here.
      exchange(
        store: RendererDatabase,
        planHash: string,
        files: readonly {
          row: FontReservation;
          record: FontRegistrationEvidence;
          chargedBytes: number;
        }[],
      ) {
        if (
          store !== db ||
          planHash !== digest ||
          !db.raw.isTransaction ||
          released ||
          staged ||
          !files.length ||
          files.length > 16 ||
          !current() ||
          deadline.aborted ||
          db.raw
            .prepare(
              `UPDATE font_preparation_claims SET released=1,exchanged=1
            WHERE ${match} AND released=0`,
            )
            .run(params()).changes !== 1
        )
          throw new Error("Invalid font preparation hold");
        let remaining = charge;
        const cost = db.raw.prepare(
          "SELECT charged_bytes FROM font_versions WHERE id=? AND owner_user_id=? AND scope='private' AND state='staging'",
        );
        const blobs = files.flatMap(({ row, record, chargedBytes }) => {
          db.fonts.reserve(row, record);
          const actual = cost.get(row.id, userId)?.charged_bytes;
          if (
            typeof actual !== "number" ||
            !Number.isSafeInteger(actual) ||
            !Number.isSafeInteger(chargedBytes) ||
            actual > chargedBytes ||
            chargedBytes > remaining
          )
            throw new Error("Invalid font preparation charge");
          remaining -= chargedBytes;
          return [...registrationBlobs(db.raw, row.id)].map((blob) => ({
            id: row.id,
            ...blob,
          }));
        });
        if (remaining !== 0) throw new Error("Incomplete font preparation");
        staged = files.map(({ row }) => row.id);
        capacity();
        if (!current()) throw new Error("Stale font preparation");
        return blobs;
      },
      bindLoad(
        batch: PreparationLoadBatch,
        signal: AbortSignal,
        recheck: Recheck,
        validateLocked: () => void,
        personal = false,
      ) {
        if (
          bound ||
          !staged ||
          signal.aborted ||
          !active() ||
          batch.preparationId !== preparationId ||
          batch.planDigest !== digest ||
          batch.actor.userId !== userId ||
          batch.expiresAt > expiresAt ||
          batch.added.length !== staged.length ||
          !staged.every((id, i) => batch.added[i]?.id === id)
        )
          throw unavailable();
        bound = recheck;
        loads.set(recheck, {
          db,
          storageRoot,
          batch,
          signal,
          validateLocked,
          personal,
        });
        signal.addEventListener(
          "abort",
          () => {
            loads.delete(recheck);
          },
          { once: true },
        );
      },
      release() {
        released = true;
        if (committed()) return; // Exchange already released the hold.
        db.cleanupTransaction(() => {
          db.raw
            .prepare(
              `UPDATE font_preparation_claims SET released=1
             WHERE preparation_hash=? AND plan_hash=? AND released=0`,
            )
            .run(key, digest);
        });
      },
    };
  });
}
