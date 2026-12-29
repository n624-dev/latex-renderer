import type { DatabaseSync } from "node:sqlite";
import {
  fontInspectionSchema,
  fontRegistrationEvidenceSchema,
  fontRightsSchema,
  type FontRegistrationEvidence,
  type FontRights,
} from "@latex-renderer/contracts/font-supply";
import { AppError, sha256Hex } from "@latex-renderer/shared";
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

// Called only for trusted intake records. The caller verifies all referenced
// bytes before publication. A digest match cannot supply a missing review.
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
  for (const blob of [
    original,
    unpack?.options,
    license.licenseText,
    license.evidence,
    ...license.documents.map((doc) => doc.blob),
  ]) {
    if (!blob) continue;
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
  return { result, json, extraBytes: extraBytes + Buffer.byteLength(json) };
}

export function registrationRights(
  db: DatabaseSync,
  userId: string,
  id: string,
) {
  const row = db
    .prepare(
      `
    SELECT f.id,f.owner_user_id AS userId,f.origin,f.version,f.filename,
      f.license_name AS licenseName,f.license_text AS licenseText,
      f.sha256,f.size,f.faces_json AS faces,e.record_json
    FROM font_versions f LEFT JOIN font_registration_evidence e ON e.font_id=f.id
    WHERE f.owner_user_id=? AND f.id=? AND f.state IN ('ready','disabled')`,
    )
    .get(userId, id) as
    (Registration & { record_json: string | null }) | undefined;
  if (!row)
    throw new AppError("FONT_NOT_FOUND", "Font is missing or unavailable", 404);
  if (row.record_json === null) return decisions(null);
  const prepared = prepareFontEvidence(row, JSON.parse(row.record_json));
  if (prepared.json !== row.record_json) throw invalid();
  return prepared.result;
}
