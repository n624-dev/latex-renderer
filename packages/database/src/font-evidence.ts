import type { DatabaseSync } from "node:sqlite";
import { withWriteTransaction } from "./write-transaction.js";
import {
  fontBlobSchema,
  fontInspectionSchema,
  texFontFilename,
  fontRegistrationEvidenceSchema,
  fontRightsSchema,
  fontSourceSchema,
  type FontBlob,
  type FontRegistrationEvidence,
  type FontRights,
} from "@latex-renderer/contracts/font-supply";
import { AppError, sha256Hex } from "@latex-renderer/shared";
import { brokenFontReferences } from "./font-selection.js";
import type { FontReservation } from "./repositories/fonts.js";

type Decision = FontRights[keyof FontRights];
function requireAll(...checks: Decision[]): Decision {
  if (checks.includes("deny")) return "deny";
  return checks.every((check) => check === "allow") ? "allow" : "unknown";
}

const unknownRights = fontRightsSchema.parse(
  Object.fromEntries(
    Object.keys(fontRightsSchema.shape).map((use) => [use, "unknown"]),
  ),
);

export interface FontDecisions {
  record: FontRegistrationEvidence | null;
  rights: FontRights;
  persist: Decision;
  share: Decision;
}

function decisions(record: FontRegistrationEvidence | null): FontDecisions {
  const rights = record?.license?.rights ?? { ...unknownRights };
  const persist = requireAll(rights.backup, rights.restore);
  return {
    record,
    rights,
    persist,
    // TeX can read the selected file, including an unpacked copy.
    share: requireAll(
      persist,
      rights.server,
      rights.thirdPartyRender,
      rights.sharedUse,
      rights.distributeOriginal,
    ),
  };
}

type Registration = Omit<FontReservation, "charge">;

function invalid() {
  return new AppError(
    "FONT_DECLARATION",
    "Invalid font registration evidence",
    400,
  );
}

// Intake and recovery use the same registration checks. The caller verifies
// the bytes separately. Optional licence data never grants access.
export function prepareFontEvidence(row: Registration, input: unknown) {
  const parsed = fontRegistrationEvidenceSchema.safeParse(input);
  if (!parsed.success) throw invalid();
  const record = parsed.data;
  const { source, original, output, unpack, license } = record;
  if (
    (record.originalFilename !== undefined &&
      (unpack !== null ||
        (texFontFilename(record.originalFilename) !== row.filename &&
          !(
            source?.source === "github-releases" &&
            source.artifact.sha256 === original.sha256 &&
            !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}\.otc$/i.test(
              record.originalFilename,
            ) &&
            row.filename ===
              "asset-" + sha256Hex(record.originalFilename) + ".ttc"
          )))) ||
    record.fontId !== row.id ||
    record.ownerUserId !== row.userId ||
    record.origin !== (row.origin ?? "manual") ||
    record.version !== row.version ||
    Buffer.byteLength(row.version) > 256 ||
    output.sha256 !== row.sha256 ||
    output.size !== row.size ||
    (license
      ? license.licenseName !== row.licenseName ||
        !row.licenseText.trim() ||
        row.licenseText.includes("\0") ||
        /\p{Cs}/u.test(row.licenseText) ||
        license.licenseText.size !== Buffer.byteLength(row.licenseText) ||
        license.licenseText.sha256 !== sha256Hex(row.licenseText)
      : row.licenseName !== "" || row.licenseText !== "") ||
    !fontInspectionSchema.safeParse({
      original,
      output,
      unpack,
      filename: row.filename,
      faces: JSON.parse(row.faces) as unknown,
    }).success ||
    (unpack && original.sha256 === output.sha256)
  )
    throw invalid();
  const result = decisions(record);

  // Charge distinct stored bytes within this registration only. The outer
  // artifact may be remote and the output is already charged by the store.
  const sizes = new Map([[output.sha256, output.size]]);
  let extraBytes = 0;
  const blobs = [
    { role: "output", ...output },
    { role: "original", ...original },
    ...(unpack ? [{ role: "options", ...unpack.options }] : []),
    ...(license
      ? [
          { role: "license", ...license.licenseText },
          { role: "evidence", ...license.evidence },
          ...license.documents.map(({ blob }) => ({
            role: "document",
            ...blob,
          })),
        ]
      : []),
  ];
  for (const blob of blobs) {
    const size = sizes.get(blob.sha256);
    if (size !== undefined && size !== blob.size) throw invalid();
    if (size === undefined) extraBytes += blob.size;
    sizes.set(blob.sha256, blob.size);
  }
  if (
    source &&
    sizes.has(source.artifact.sha256) &&
    sizes.get(source.artifact.sha256) !== source.artifact.size
  )
    throw invalid();
  const json = JSON.stringify(record);
  return {
    result,
    json,
    blobs,
    digest: sha256Hex(JSON.stringify([row.filename, row.faces, json])),
    extraBytes: extraBytes + Buffer.byteLength(json) + 64,
  };
}

const registrationSql = `
    SELECT f.id,f.owner_user_id AS userId,f.origin,f.version,f.filename,
      f.license_name AS licenseName,f.license_text AS licenseText,
      f.sha256,f.size,f.faces_json AS faces,e.record_sha256,e.record_json
    FROM font_versions f LEFT JOIN font_registration_evidence e ON e.font_id=f.id`;
type StoredRegistration = Registration & {
  record_json: string | null;
  record_sha256: string | null;
};

// Retired declarations are already sealed by the generation digest.
export function readEvidence(row: Omit<StoredRegistration, "record_sha256">) {
  if (row.record_json === null) return null;
  const prepared = prepareFontEvidence(row, JSON.parse(row.record_json));
  if (prepared.json !== row.record_json) throw invalid();
  return prepared;
}

function liveEvidence(row: StoredRegistration) {
  const data = readEvidence(row);
  if ((data?.digest ?? null) !== row.record_sha256) throw invalid();
  return data;
}

export function registrationRights(
  db: DatabaseSync,
  userId: string,
  id: string,
  includeReservation = false,
) {
  const row = db
    .prepare(
      `${registrationSql}
    WHERE f.owner_user_id=? AND f.id=? AND (f.state IN ('ready','disabled') OR (? AND f.state='staging'))`,
    )
    .get(userId, id, Number(includeReservation)) as
    StoredRegistration | undefined;
  if (!row)
    throw new AppError("FONT_NOT_FOUND", "Font is missing or unavailable", 404);
  return liveEvidence(row)?.result ?? decisions(null);
}

// Use the same inventory for file leases, update verification and restoration.
// A completed preparation remains durable even after its switch deadline.
export const fontBackupCondition = `(f.state IN ('ready','disabled') OR (f.state='staging' AND f.id IN
    (SELECT font_id FROM font_update_staging WHERE stage_prepared=1)))`;

// Collection and verification supply an exact ID, including incomplete rows.
export function* registrationBlobs(db: DatabaseSync, pendingId?: string) {
  if (pendingId === undefined && brokenFontReferences(db).length)
    throw new Error("Invalid saved font selection");
  const registrations =
    pendingId === undefined
      ? db.prepare(`${registrationSql} WHERE ${fontBackupCondition}`).iterate()
      : db.prepare(`${registrationSql} WHERE f.id=?`).iterate(pendingId);
  const references = db.prepare(
    "SELECT role,sha256,size FROM font_storage_blobs WHERE font_id=?",
  );
  for (const registration of registrations) {
    const row = registration as unknown as StoredRegistration;
    const evidence = liveEvidence(row);
    if (
      !evidence &&
      fontSourceSchema.shape.source.safeParse(row.origin).success
    )
      throw invalid();
    const expected = evidence?.blobs ?? [
      {
        role: "output",
        ...fontBlobSchema.parse({ sha256: row.sha256, size: row.size }),
      },
    ];
    // Match every occurrence before collapsing shared digests. The view
    // alone can silently omit malformed optional JSON objects.
    for (const { role, sha256, size } of references.iterate(row.id)) {
      const index = expected.findIndex(
        (blob) =>
          blob.role === role && blob.sha256 === sha256 && blob.size === size,
      );
      if (index < 0) throw invalid();
      const [blob] = expected.splice(index, 1);
      if (!blob) throw invalid();
      yield blob;
    }
    if (expected.length) throw invalid();
  }
}

export function fontsourceContinuity(db: DatabaseSync) {
  const row = db
    .prepare(
      "SELECT generation,paused FROM main.fontsource_continuity WHERE singleton=1",
    )
    .get();
  if (
    typeof row?.generation !== "string" ||
    !/^[a-f0-9]{64}$/.test(row.generation) ||
    (row.paused !== 0 && row.paused !== 1)
  )
    throw new Error("Invalid Fontsource continuity state");
  return { generation: row.generation, paused: row.paused === 1 };
}

export function requireFontsourceContinuity(db: DatabaseSync) {
  const state = fontsourceContinuity(db);
  if (state.paused) throw new Error("Fontsource downloads paused");
  return state.generation;
}

// A provider file can have several opaque item IDs and registrations. Use
// the canonical versioned package path across owners, reviews and restarts.
export function checkFontsourcePin(
  db: DatabaseSync,
  path: string,
  expected: FontBlob,
) {
  const main = db
    .prepare("SELECT file FROM pragma_database_list WHERE name='main'")
    .get();
  if (!main?.file) throw new Error("Missing durable Fontsource authority");
  const row = db
    .prepare("SELECT * FROM main.fontsource_pins WHERE path=?")
    .get(path);
  if (
    row &&
    (row.origin !== "fontsource" ||
      row.publisher !== "unsigned" ||
      row.sha256 !== expected.sha256 ||
      row.size !== expected.size)
  )
    throw new Error("Changed Fontsource artifact");
  return !!row;
}

export function bindInspectedFontsource(
  db: DatabaseSync,
  path: string,
  expected: FontBlob,
  review: string,
  current: () => boolean,
) {
  // Never return a provisional binding that an outer transaction can undo.
  if (db.isTransaction) throw new Error("Uncommitted Fontsource authority");
  withWriteTransaction(db, () => {
    if (!current()) throw new Error("Stale Fontsource operation");
    requireFontsourceContinuity(db);
    if (!checkFontsourcePin(db, path, expected))
      db.prepare(
        "INSERT INTO main.fontsource_pins(path,origin,publisher,sha256,size,review_sha256) VALUES (?,'fontsource','unsigned',?,?,?)",
      ).run(path, expected.sha256, expected.size, review);
    if (!checkFontsourcePin(db, path, expected))
      throw new Error("Missing Fontsource pin");
  });
}
