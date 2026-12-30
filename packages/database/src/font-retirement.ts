import type { DatabaseSync } from "node:sqlite";
import { sha256Hex } from "@latex-renderer/shared";
import { readEvidence } from "./font-evidence.js";

function check(value: unknown): asserts value {
  if (!value) throw new Error("Invalid font retirement");
}

// Use explicit columns and order. The original generation digest does not
// cover the full inspection, scope, success metadata or retirement time.
export function retirementSnapshot(
  db: DatabaseSync,
  id: string,
  retiredAt: string,
  original: string,
  pack: string | null,
) {
  const operation = db
    .prepare(
      `SELECT id,target_id,revision,type,requested_version,pin_json,pack_files_sha256,
       started_at,directory_id,finished_at,status,role,registrations_sha256
     FROM font_update_operations WHERE id=?`,
    )
    .get(id);
  check(operation);
  const members = db
    .prepare(
      `SELECT position,font_id AS id,owner_user_id AS userId,scope,origin,version,filename,
       faces_json AS faces,license_name AS licenseName,license_text AS licenseText,
       sha256,size,record_json
     FROM font_retired_registrations WHERE operation_id=? ORDER BY position`,
    )
    .all(id);
  return {
    members,
    digest: sha256Hex(
      JSON.stringify([operation, retiredAt, original, pack, members]),
    ),
  };
}

export function readRetirement(db: DatabaseSync, id: string) {
  const row = db
    .prepare(
      `SELECT retired_at,original_sha256,pack_json,snapshot_sha256
     FROM font_generation_retirements WHERE operation_id=?`,
    )
    .get(id);
  if (!row) return;
  const { retired_at: at, original_sha256: original, pack_json: pack } = row;
  check(
    typeof at === "string" &&
      at.length === 24 &&
      new Date(at).toISOString() === at &&
      typeof original === "string" &&
      (pack === null || typeof pack === "string"),
  );
  const snapshot = retirementSnapshot(db, id, at, original, pack);
  check(
    snapshot.digest === row.snapshot_sha256 &&
      snapshot.members.length > 0 &&
      snapshot.members.length <= 16,
  );

  // A pending cleanup row may disappear independently of its siblings.
  // While present it must be an exact, unavailable copy, including the
  // first member's pack index. Nothing here requires any file to exist.
  check(
    !db
      .prepare(
        `SELECT 1 FROM font_retired_registrations r
     LEFT JOIN font_versions f ON f.id=r.font_id
     WHERE r.operation_id=? AND (
       EXISTS (SELECT 1 FROM font_update_registrations WHERE font_id=r.font_id)
       OR EXISTS (SELECT 1 FROM job_fonts WHERE font_id=r.font_id)
       OR EXISTS (SELECT 1 FROM revision_fonts WHERE font_id=r.font_id)
       OR EXISTS (SELECT 1 FROM font_pack_evidence WHERE font_id=r.font_id
          AND (operation_id<>r.operation_id OR r.position<>0))
       OR (f.id IS NOT NULL AND (f.state<>'deleting' OR f.expires_at IS NOT NULL OR NOT EXISTS (
         SELECT * FROM font_retention_declarations WHERE font_id=r.font_id
         INTERSECT SELECT r.font_id,r.owner_user_id,r.scope,r.origin,r.version,
           r.filename,r.faces_json,r.license_name,r.license_text,r.sha256,r.size,r.record_json)))
     ) LIMIT 1`,
      )
      .get(id),
  );
  const first = snapshot.members[0]?.id;
  check(typeof first === "string");
  const pending = db
    .prepare(
      "SELECT font_id,record_json FROM font_pack_evidence WHERE operation_id=?",
    )
    .get(id);
  if (
    pack !== null &&
    db.prepare("SELECT 1 FROM font_versions WHERE id=?").get(first)
  )
    check(pending?.font_id === first && pending.record_json === pack);
  else check(!pending);
  check(
    !db
      .prepare("SELECT 1 FROM font_generation_retention WHERE operation_id=?")
      .get(id),
  );

  const members = snapshot.members.map((saved, position) => {
    check(
      saved.position === position &&
        (saved.scope === "private" || saved.scope === "shared"),
    );
    const declaration = saved as unknown as Parameters<typeof readEvidence>[0];
    const evidence = readEvidence(declaration);
    check(evidence);
    return {
      id: declaration.id,
      filename: declaration.filename,
      faces_json: declaration.faces,
      scope: saved.scope,
      decisions: evidence.result,
    };
  });
  return { at, original, pack, members };
}
