import { isDeepStrictEqual } from "node:util";
import { checkCollectionNames } from "@latex-renderer/database";
import { fontEngines } from "@latex-renderer/contracts";
import {
  fontBlobSchema,
  fontInspectionSchema,
  texFontFilename,
  type FontInspection,
  type ReviewedFontRecord,
} from "@latex-renderer/contracts/font-supply";
import {
  matchesFontReview,
  unavailable,
  verifyFontInspection,
} from "@latex-renderer/database/font-handoff";
import { sha256Hex } from "@latex-renderer/shared";
import type { FontPreparationPlan } from "./font-preparation.js";

// Only the restricted adapter supplies these results. Keep the B3 output
// frame alongside the verified B4 recipe and B5 member identity.
export interface PreparationEvidence {
  files: readonly {
    inspection: FontInspection;
    frame: Buffer;
    member: string | null;
  }[];
  blobs: ReadonlyMap<string, Buffer>;
}

export function matchesPreparationFilename(
  source: string,
  { filename, unpack, originalFilename }: FontInspection,
) {
  if (!unpack)
    return (
      texFontFilename(source) === filename &&
      (originalFilename === undefined || originalFilename === source)
    );
  return (
    source.toLowerCase().endsWith("." + unpack.format) &&
    /\.(ttf|otf)$/.test(filename) &&
    source.replace(/\.woff2?$/i, "") === filename.slice(0, -4)
  );
}

export function matchesSupplyInspection(
  { entry, output }: Pick<ReviewedFontRecord, "entry" | "output">,
  archive: boolean,
  inspection: FontInspection,
) {
  const { faces, unpack } = inspection;
  const web = /\.woff2?$/i.test(entry.filename);
  return (
    (archive || web || /\.otc$/i.test(entry.filename)) &&
    isDeepStrictEqual(entry.original, inspection.original) &&
    isDeepStrictEqual(output, inspection.output) &&
    matchesFontReview(entry, faces, fontEngines(faces)) &&
    matchesPreparationFilename(entry.filename, inspection) &&
    (web
      ? unpack?.tool.name === "sfnt-unpack" &&
        (unpack.tool.version === "1" ||
          (unpack.format === "woff2" && unpack.tool.version === "2"))
      : unpack === null)
  );
}

// Copy and hash outside the SQLite lock. The store matches every required
// role and size against this private snapshot before committing reservations.
export function checkedPreparation(
  plan: FontPreparationPlan,
  evidence: PreparationEvidence,
) {
  const { files } = evidence;
  if (!Array.isArray(files) || files.length !== plan.files.length)
    throw unavailable();
  const blobs = new Map<string, Buffer>();
  let remaining = plan.charge;
  for (const [hash, data] of evidence.blobs) {
    if (
      !Buffer.isBuffer(data) ||
      data.length > remaining ||
      !fontBlobSchema.shape.size.safeParse(data.length).success ||
      blobs.has(hash)
    )
      throw unavailable();
    remaining -= data.length;
    const copy = Buffer.from(data);
    if (sha256Hex(copy) !== hash) throw unavailable();
    blobs.set(hash, copy);
  }
  checkCollectionNames(plan.files.map(({ entry }) => entry.filename));
  const inputs = plan.files.map(
    (
      {
        entry,
        output,
        inspection: expected,
        frameSha256,
        archive,
        memberSha256,
        chargedBytes,
      },
      index,
    ) => {
      const result = evidence.files[index];
      const { license, source, version } = entry;
      const bytes = blobs.get(output.sha256);
      if (
        !result ||
        !expected ||
        !bytes ||
        !Buffer.isBuffer(result.frame) ||
        (frameSha256 !== undefined &&
          sha256Hex(result.frame) !== frameSha256) ||
        (archive
          ? typeof result.member !== "string" ||
            !result.member ||
            result.member.length > 512 ||
            sha256Hex(JSON.stringify(result.member)) !== memberSha256
          : result.member !== null || memberSha256 !== undefined)
      )
        throw unavailable();
      const inspection = fontInspectionSchema.parse(result.inspection);
      const { filename, faces } = inspection;
      const verified = verifyFontInspection(filename, bytes, result.frame);
      const engines = verified.engines;
      if (
        !isDeepStrictEqual(inspection, expected) ||
        !isDeepStrictEqual(inspection.original, entry.original) ||
        !isDeepStrictEqual(inspection.output, output) ||
        !isDeepStrictEqual(verified.inspection.output, output) ||
        !isDeepStrictEqual(verified.inspection.faces, faces) ||
        !engines?.includes(plan.engine) ||
        !matchesFontReview(entry, faces, engines) ||
        !matchesPreparationFilename(entry.filename, inspection)
      )
        throw unavailable();
      return { inspection, license, source, version, chargedBytes };
    },
  );
  checkCollectionNames(inputs.map(({ inspection }) => inspection.filename));
  return { inputs, blobs };
}
