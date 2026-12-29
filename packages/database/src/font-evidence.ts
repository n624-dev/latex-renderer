import type { DatabaseSync } from "node:sqlite";
import {
  fontBlobSchema,
  fontInspectionSchema,
  fontRegistrationEvidenceSchema,
  fontRightsSchema,
  fontSourceSchema,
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
  officialPack: Decision;
}

function decisions(record: FontRegistrationEvidence | null): FontDecisions {
  const rights = record?.license.rights ?? { ...unknownRights };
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
    officialPack: requireAll(
      rights.redistributeInPack,
      record?.source && record.license.basis === "review" ? "allow" : "unknown",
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
// the bytes separately. A digest match cannot supply a missing review.
export function prepareFontEvidence(row: Registration, input: unknown) {
  const parsed = fontRegistrationEvidenceSchema.safeParse(input);
  if (!parsed.success) throw invalid();
  const record = parsed.data;
  const { source, original, output, unpack, license } = record;
  if (
    record.fontId !== row.id ||
    record.ownerUserId !== row.userId ||
    record.origin !== (row.origin ?? "manual") ||
    record.version !== row.version ||
    Buffer.byteLength(row.version) > 256 ||
    output.sha256 !== row.sha256 ||
    output.size !== row.size ||
    license.licenseName !== row.licenseName ||
    !row.licenseText.trim() ||
    row.licenseText.includes("\0") ||
    /\p{Cs}/u.test(row.licenseText) ||
    license.licenseText.size !== Buffer.byteLength(row.licenseText) ||
    license.licenseText.sha256 !== sha256Hex(row.licenseText) ||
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
  if (
    result.persist !== "allow" ||
    (unpack && result.rights.unpack !== "allow")
  )
    throw new AppError("FORBIDDEN", "Font use is not permitted", 403);

  // Charge distinct stored bytes within this registration only. The outer
  // artifact may be remote and the output is already charged by the store.
  const sizes = new Map([[output.sha256, output.size]]);
  let extraBytes = 0;
  const blobs = [
    { role: "output", ...output },
    { role: "original", ...original },
    ...(unpack ? [{ role: "options", ...unpack.options }] : []),
    { role: "license", ...license.licenseText },
    { role: "evidence", ...license.evidence },
    ...license.documents.map(({ blob }) => ({ role: "document", ...blob })),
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
    extraBytes: extraBytes + Buffer.byteLength(json),
  };
}

const registrationSql = `
    SELECT f.id,f.owner_user_id AS userId,f.origin,f.version,f.filename,
      f.license_name AS licenseName,f.license_text AS licenseText,
      f.sha256,f.size,f.faces_json AS faces,e.record_json
    FROM font_versions f LEFT JOIN font_registration_evidence e ON e.font_id=f.id`;
type StoredRegistration = Registration & { record_json: string | null };

function readEvidence(row: StoredRegistration) {
  if (row.record_json === null) return null;
  const prepared = prepareFontEvidence(row, JSON.parse(row.record_json));
  if (prepared.json !== row.record_json) throw invalid();
  return prepared;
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
  return readEvidence(row)?.result ?? decisions(null);
}

// Backups select published registrations only. Collection supplies the exact
// pending ID under the write lock, before its evidence cascades away.
export function* registrationBlobs(db: DatabaseSync, pendingId?: string) {
  if (pendingId === undefined && brokenFontReferences(db).length)
    throw new Error("Invalid saved font selection");
  const registrations =
    pendingId === undefined
      ? db
          .prepare(`${registrationSql} WHERE f.state IN ('ready','disabled')`)
          .iterate()
      : db.prepare(`${registrationSql} WHERE f.id=?`).iterate(pendingId);
  const references = db.prepare(
    "SELECT role,sha256,size FROM font_registration_blobs WHERE font_id=?",
  );
  for (const registration of registrations) {
    const row = registration as unknown as StoredRegistration;
    const evidence = readEvidence(row);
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
