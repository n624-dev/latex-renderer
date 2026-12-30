import type { DatabaseSync } from "node:sqlite";
import {
  fontPackEvidenceSchema,
  type FontPackEvidence,
  type FontRegistrationEvidence,
} from "@latex-renderer/contracts/font-supply";

function requireEvidence(value: unknown): asserts value {
  if (!value) throw new Error("Invalid stored font pack evidence");
}

// Check the index even for interrupted reservations, where some files may
// never have been written. Archive verification also rebuilds it from bytes.
export function parsePackEvidence(json: unknown) {
  requireEvidence(
    typeof json === "string" && Buffer.byteLength(json) <= 1024 ** 2,
  );
  const evidence = fontPackEvidenceSchema.parse(JSON.parse(json));
  requireEvidence(JSON.stringify(evidence) === json);
  const { blobs, releases } = evidence;
  const sizes = new Map(blobs.map(({ sha256, size }) => [sha256, size]));
  // B13 permits 64 MiB plus the two detached files per release.
  const limit = (64 + 2 * releases.length) * 1024 ** 2;
  requireEvidence(
    sizes.size === blobs.length &&
      blobs.reduce((sum, b) => sum + b.size, 0) <= limit,
  );
  const subjects = new Map<string, string>();
  const required = new Set<string>();
  for (const {
    pin: { subject, bundle },
    manifestSize,
    inventory,
    dependencies,
  } of releases) {
    requireEvidence(
      !subjects.has(subject.id) &&
        sizes.get(subject.manifestSha256) === manifestSize &&
        bundle.size <= 1024 ** 2 &&
        sizes.get(bundle.sha256) === bundle.size &&
        inventory.size <= 256 * 1024 &&
        sizes.get(inventory.sha256) === inventory.size,
    );
    requireEvidence(
      new Set(dependencies.map((d) => d.id)).size === dependencies.length,
    );
    for (const dependency of dependencies) {
      requireEvidence(
        subjects.get(dependency.id) === JSON.stringify(dependency),
      );
      required.add(dependency.id);
    }
    subjects.set(subject.id, JSON.stringify(subject));
  }
  requireEvidence(required.size === subjects.size - 1);
  return evidence;
}

// Only called for a bound official generation. An operation with no
// registrations (including a failed start) has no generation to check.
export function generationEvidence(
  db: DatabaseSync,
  id: string,
  first: string | undefined,
  pin: string,
  files: string | null,
) {
  const row = db
    .prepare(
      "SELECT font_id,record_json FROM font_pack_evidence WHERE operation_id=?",
    )
    .get(id);
  if (!row) throw new Error("Missing official font update evidence");
  requireEvidence(row.font_id === first);
  return checkGenerationEvidence(row.record_json, pin, files);
}

export function checkGenerationEvidence(
  json: unknown,
  pin: string,
  files: string | null,
) {
  const evidence = parsePackEvidence(json);
  requireEvidence(
    JSON.stringify(evidence.releases.at(-1)?.pin.subject) === pin &&
      evidence.filesSha256 === files,
  );
  return evidence;
}

// Reuse across generations is allowed only for the exact same release.
export function validatePackReferences(
  db: DatabaseSync,
  candidate?: FontPackEvidence,
) {
  requireEvidence(
    !db.prepare("PRAGMA foreign_key_check(font_pack_evidence)").get(),
  );
  const pins = new Map<string, string>();
  function remember({ releases }: FontPackEvidence) {
    for (const { pin } of releases) {
      const key = JSON.stringify([pin.subject.id, pin.subject.version]);
      const value = JSON.stringify(pin);
      requireEvidence(!pins.has(key) || pins.get(key) === value);
      pins.set(key, value);
    }
  }
  if (candidate) remember(candidate);
  // Include every historical dependency even after the first registration
  // and its storage index have been collected.
  for (const row of db
    .prepare(
      `SELECT h.pack_json,t.provider,o.pin_json,o.pack_files_sha256
     FROM font_generation_retirements h JOIN font_update_operations o ON o.id=h.operation_id
     JOIN font_update_targets t ON t.id=o.target_id`,
    )
    .iterate()) {
    if (row.provider === "official-pack") {
      requireEvidence(
        typeof row.pin_json === "string" &&
          typeof row.pack_files_sha256 === "string",
      );
      remember(
        checkGenerationEvidence(
          row.pack_json,
          row.pin_json,
          row.pack_files_sha256,
        ),
      );
    } else requireEvidence(row.pack_json === null);
  }
  for (const row of db
    .prepare(
      `SELECT p.record_json,o.status,o.role,t.provider,f.state
    FROM font_pack_evidence p JOIN font_update_operations o ON o.id=p.operation_id
    JOIN font_update_targets t ON t.id=o.target_id JOIN font_versions f ON f.id=p.font_id`,
    )
    .iterate()) {
    const evidence = parsePackEvidence(row.record_json);
    requireEvidence(row.provider === "official-pack");
    if (row.status === "failed") requireEvidence(row.state === "deleting");
    else {
      requireEvidence(row.role !== null);
      remember(evidence);
    }
  }
}

// F1 already charges each unchanged original and its registration evidence.
// Charge the remaining distinct bytes and the index once to the first ID.
export function preparePackReservation(
  db: DatabaseSync,
  pack: FontPackEvidence,
  candidates: readonly { record: FontRegistrationEvidence }[],
) {
  const json = JSON.stringify(pack);
  const evidence = parsePackEvidence(json);
  validatePackReferences(db, evidence);
  const additional = new Map(
    evidence.blobs.map(({ sha256, size }) => [sha256, size]),
  );
  for (const { record } of candidates) {
    const { license } = record;
    for (const blob of [
      record.original,
      license.licenseText,
      license.evidence,
      ...license.documents.map((doc) => doc.blob),
    ])
      additional.delete(blob.sha256);
  }
  let charge = Buffer.byteLength(json);
  for (const size of additional.values()) charge += size;
  return { json, charge };
}
