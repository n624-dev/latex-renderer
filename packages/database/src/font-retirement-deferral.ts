import { newId, nowIso } from "@latex-renderer/shared";
import { fontChecksum } from "./font-updates.js";
import type { RendererDatabase } from "./index.js";
import { lockdownGeneration } from "./maintenance.js";
import { withWriteTransaction } from "./write-transaction.js";

const reasons = [
  "legacy_writers_unknown",
  "writers_unknown",
  "upload_protection_unknown",
  "exclusion_unavailable",
  "run_record_unknown",
  "lease_unknown",
  "backup_running",
  "unknown",
] as const;
export type FontRetirementDeferralReason = (typeof reasons)[number];

const writer = "font-retirement";
type RecordingDatabase = Pick<
  RendererDatabase,
  "raw" | "readOnly" | "settings"
>;
const key = (targetId: number) => `font_retirement_deferral:${targetId}`;

// This identifies a historical check for display only. The observation
// may be absent, e.g. when coordination is unavailable before a scan.
function binding(
  db: RecordingDatabase,
  owner: string,
  targetId: number,
  operation: string | number,
) {
  const generation = lockdownGeneration(db);
  if (generation === undefined) return;
  const row = db.raw
    .prepare(
      `SELECT t.id,t.owner_user_id,t.revision,o.id AS operation_id,o.revision AS operation_revision,
        o.registrations_sha256,w.observation_id
      FROM font_update_targets t JOIN font_update_operations o ON o.target_id=t.id
      LEFT JOIN font_generation_retention w ON w.operation_id=o.id
      WHERE t.id=? AND t.owner_user_id=? AND ${typeof operation === "string" ? "o.id" : "o.revision"}=?
        AND o.status='succeeded' AND o.role='retained'
        AND NOT EXISTS (SELECT 1 FROM font_generation_retirements WHERE operation_id=o.id)
        AND EXISTS (SELECT 1 FROM font_update_registrations r
          JOIN font_versions f ON f.id=r.font_id
          WHERE r.operation_id=o.id AND r.position=0 AND f.owner_user_id=t.owner_user_id)`,
    )
    .get(targetId, owner, operation);
  if (typeof row?.operation_revision === "number")
    return {
      revision: row.operation_revision,
      observation: row.observation_id,
      identity: fontChecksum([generation, row]),
    };
}

function entry(
  { revision, identity }: { revision: number; identity: string },
  reason: FontRetirementDeferralReason,
  checkedAt: string,
) {
  return {
    revision,
    reason,
    checksum: fontChecksum([identity, reason, checkedAt]),
  };
}

function record<T>(db: RecordingDatabase, write: () => T) {
  try {
    if (!db.raw.isTransaction && !db.readOnly)
      return withWriteTransaction(db.raw, write);
  } catch {
    // A diagnostic failure must never propagate to a backup or a decision.
  }
}

// Call before taking any backup locks, only for an actual retirement attempt.
// Always return the same kind of callback, even if recording is unavailable.
// Invoke once after a deferral, outside all locks and the safety transaction.
export function beginFontRetirementCheck(
  db: RecordingDatabase,
  owner: string,
  targetId: number,
  operationId: string,
  expectedObservation?: string,
): (reason?: FontRetirementDeferralReason) => void {
  const slot = key(targetId);
  let pending = record(db, () => {
    const current = binding(db, owner, targetId, operationId);
    if (
      !current ||
      (expectedObservation !== undefined &&
        current.observation !== expectedObservation)
    )
      return;
    // A new start supersedes any prior result, including across processes.
    // An interrupted check leaves no reportable reason.
    const token = newId("check");
    db.settings.upsert(slot, token, writer, nowIso());
    return { token, current };
  });
  return (input) => {
    const expected = pending;
    pending = undefined;
    if (!expected) return;
    record(db, () => {
      const row = db.settings.get(slot);
      if (
        row?.updated_by !== writer ||
        row.value_json !== JSON.stringify(expected.token) ||
        binding(db, owner, targetId, operationId)?.identity !==
          expected.current.identity
      )
        return;
      const checkedAt = nowIso();
      const reason = reasons.find((value) => value === input) ?? "unknown";
      db.settings.upsert(
        slot,
        entry(expected.current, reason, checkedAt),
        writer,
        checkedAt,
      );
    });
  };
}

function lastDeferral(db: RendererDatabase, owner: string, targetId: number) {
  const row = db.settings.get(key(targetId));
  if (row?.updated_by !== writer || row.value_json.length > 512) return;
  let saved: unknown;
  try {
    saved = JSON.parse(row.value_json);
  } catch {
    return;
  }
  if (
    !saved ||
    typeof saved !== "object" ||
    !("revision" in saved) ||
    !("reason" in saved)
  )
    return;
  const { revision } = saved;
  const reason = reasons.find((value) => value === saved.reason);
  const checkedAt = row.updated_at;
  if (
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    !reason ||
    checkedAt.length !== 24 ||
    !Number.isFinite(Date.parse(checkedAt)) ||
    new Date(checkedAt).toISOString() !== checkedAt
  )
    return;
  const current = binding(db, owner, targetId, revision);
  if (
    current &&
    row.value_json === JSON.stringify(entry(current, reason, checkedAt))
  )
    return { reason, checkedAt };
}

// No history window and no live backup status. Keep the policy independent
// of whether this target has a recorded offline deferral.
export function fontRetirementStatus(
  db: RendererDatabase,
  owner: string,
  targetId: number,
) {
  try {
    return db.readSnapshot(() => {
      if (
        !db.raw
          .prepare(
            "SELECT 1 FROM font_update_targets WHERE id=? AND owner_user_id=?",
          )
          .get(targetId, owner)
      )
        return;
      return {
        collection: "disabled" as const,
        lastDeferral: lastDeferral(db, owner, targetId) ?? null,
      };
    });
  } catch {
    return undefined;
  }
}
