import { isDeepStrictEqual } from "node:util";
import { fontEngines } from "@latex-renderer/contracts";
import {
  fontBlobSchema,
  fontInspectionSchema,
  reviewedFontRecordSchema,
  type FontBlob,
  type FontInspection,
  type ReviewedFontRecord,
} from "@latex-renderer/contracts/font-supply";
import { assertDistinctFontFaces } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { validFontSnapshot } from "./font-catalogue.js";

// The local reviewer supplies the complete projection of one METADATA.pb
// and the expected restricted inspection of every approved original.
export interface GoogleFontReview {
  complete: boolean;
  commit: string;
  directory: string;
  metadata: FontBlob;
  licenseFile: string;
  styles: { record: ReviewedFontRecord; inspection: FontInspection }[];
}

export function requireReview(value: unknown): asserts value {
  if (!value) throw new Error("Invalid Google Fonts review");
}

export function checkGoogleFontReview(
  review: GoogleFontReview,
  approvedSha256: string,
  evidence: ReadonlyMap<string, Buffer>,
) {
  const { directory, commit, styles, licenseFile } = review;
  requireReview(
    Object.is(review.complete, true) &&
      typeof directory === "string" &&
      typeof licenseFile === "string" &&
      Array.isArray(styles) &&
      /^(ofl|apache|ufl)\/[a-z0-9_-]{1,128}$/.test(directory) &&
      styles.length > 0 &&
      styles.length <= 64,
  );
  const metadata = fontBlobSchema.parse(review.metadata);
  const documents = new Map<string, FontBlob>();
  function document(name: string, blob: FontBlob) {
    requireReview(
      /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(name) &&
        !/\.(ttf|otf)$/i.test(name) &&
        !documents.has(name.toLowerCase()),
    );
    documents.set(name.toLowerCase(), blob);
  }
  document("METADATA.pb", metadata);
  const records: ReviewedFontRecord[] = [];
  const originals = new Set<string>();
  const inspections: FontInspection[] = [];
  const proofs = new Map<string, Buffer>();
  let localBytes = 0;
  for (const style of styles) {
    const record = reviewedFontRecordSchema.parse(style.record);
    const inspection = fontInspectionSchema.parse(style.inspection);
    const { entry } = record;
    const { source, filename, license, faces } = entry;
    const face = inspection.faces[0];
    const engines = fontEngines(inspection.faces);
    requireReview(
      source.source === "google-fonts" &&
        source.version === commit &&
        record.path === directory + "/" + filename &&
        /\.(ttf|otf)$/i.test(filename) &&
        inspection.filename === filename &&
        inspection.unpack === null &&
        isDeepStrictEqual(inspection.original, entry.original) &&
        isDeepStrictEqual(inspection.output, record.output) &&
        face &&
        faces.length === 1 &&
        faces[0]?.family === face.family &&
        faces[0].style === face.style &&
        faces[0].weight === face.weight &&
        faces[0].postScriptName === face.postScriptName &&
        engines?.length &&
        engines.length === entry.engines.length &&
        entry.engines.every((engine) => engines.includes(engine)) &&
        license?.basis === "review",
    );
    const first = records[0]?.entry;
    if (first) {
      requireReview(
        first.faces[0]?.family === face.family &&
          isDeepStrictEqual(first.license?.licenseText, license.licenseText) &&
          isDeepStrictEqual(first.license?.documents, license.documents),
      );
    } else {
      document(licenseFile, license.licenseText);
      for (const { name, blob } of license.documents) document(name, blob);
    }
    const proof = license.evidence;
    const companions = [...documents.values()].reduce(
      (sum, file) => sum + file.size,
      0,
    );
    requireReview(
      !originals.has(entry.original.sha256) &&
        companions + proof.size + entry.original.size <= 64 * 1024 ** 2,
    );
    originals.add(entry.original.sha256);
    if (!proofs.has(proof.sha256)) {
      localBytes += proof.size;
      const bytes = evidence.get(proof.sha256);
      requireReview(
        localBytes <= 8 * 1024 ** 2 &&
          bytes?.length === proof.size &&
          sha256Hex(bytes) === proof.sha256,
      );
      proofs.set(proof.sha256, Buffer.from(bytes));
    }
    records.push(record);
    inspections.push(inspection);
  }
  requireReview(validFontSnapshot(records));
  assertDistinctFontFaces(inspections);
  // The independently approved digest covers membership, paths, expected
  // faces, evidence and every use decision. Never derive it from a download.
  const encoded = JSON.stringify(review);
  requireReview(
    Buffer.byteLength(encoded) <= 8 * 1024 ** 2 &&
      sha256Hex(encoded) === approvedSha256,
  );
  return {
    records,
    inspections,
    proofs,
    directory,
    metadata,
    licenseFile,
    commit,
  };
}
