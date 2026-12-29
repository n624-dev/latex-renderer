import {
  fontCatalogueEntrySchema,
  fontInspectionSchema,
  fontLicenseEvidenceSchema,
  fontRegistrationEvidenceSchema,
  reviewedFontRecordSchema,
  type FontBlob,
  type FontCatalogueEntry,
  type FontInspection,
  type FontLicenseEvidence,
  type ReviewedFontRecord,
} from "@latex-renderer/contracts/font-supply";
import { AppError, sha256Hex } from "@latex-renderer/shared";
import {
  maxInspectionResponseBytes,
  verifyFontInspection,
} from "./font-inspection-result.js";

const manual = fontCatalogueEntrySchema
  .pick({ filename: true, original: true })
  .extend({
    version: fontRegistrationEvidenceSchema.shape.version,
    license: fontLicenseEvidenceSchema,
  });
const reviewed = reviewedFontRecordSchema.pick({
  entry: true,
  output: true,
  member: true,
});

const supply = manual.or(reviewed);
export type FontSupplyInput =
  | {
      filename: string;
      original: FontBlob;
      version: string;
      license: FontLicenseEvidence;
    }
  | Pick<ReviewedFontRecord, "entry" | "output" | "member">;

const headerLimit = 4096;
const maxOutput = 32 * 1024 ** 2;
const invalid = () =>
  new AppError("INVALID_FONT", "Invalid or unsupported font", 400);
const badReply = () =>
  new AppError("FONT_UNAVAILABLE", "Invalid font inspection response", 503);
const blob = (bytes: Buffer) => ({
  size: bytes.length,
  sha256: sha256Hex(bytes),
});
const matches = (a: FontBlob, b: FontBlob) =>
  a.size === b.size && a.sha256 === b.sha256;

function matchesReview(
  entry: FontCatalogueEntry,
  faces: FontInspection["faces"],
  engines: readonly string[] | undefined,
) {
  return (
    engines &&
    engines.length === entry.engines.length &&
    engines.every((engine) =>
      entry.engines.some((expected) => expected === engine),
    ) &&
    entry.faces.length === faces.length &&
    faces.every((face, i) => {
      const expected = entry.faces[i];
      return (
        face.index === expected?.index &&
        face.family === expected.family &&
        face.style === expected.style &&
        face.postScriptName === expected.postScriptName &&
        face.weight === expected.weight
      );
    })
  );
}

function glyphRecord(record: string, index: number) {
  const match = /^([1-9][0-9]{0,4}):([a-f0-9]{64})$/.exec(record);
  if (!match?.[2] || Number(match[1]) > 65535) throw badReply();
  return { index, count: Number(match[1]), cmapSha256: match[2] };
}

// Only trusted declarations and resolved B6 records. Archive members need
// the separate extraction boundary before they can be admitted here.
export function prepareFontSupply(input: FontSupplyInput, data: Buffer) {
  const parsed = supply.safeParse(input);
  if (!parsed.success || !Buffer.isBuffer(data)) throw invalid();
  const provenance = parsed.data;
  const review = "entry" in provenance ? provenance : undefined;
  const { filename, original, license } =
    "entry" in provenance ? provenance.entry : provenance;
  const format = filename.slice(filename.lastIndexOf(".") + 1).toLowerCase();
  if (
    (format !== "woff" && format !== "woff2" && format !== "otc") ||
    data.length !== original.size ||
    !license ||
    license.basis !== (review ? "review" : "declaration") ||
    (review &&
      (review.member !== null ||
        !matches(review.entry.source.artifact, original) ||
        (format === "otc"
          ? !matches(review.output, original)
          : review.output.sha256 === original.sha256)))
  )
    throw invalid();
  if (format !== "otc" && license.rights.unpack !== "allow")
    throw new AppError("FORBIDDEN", "Font use is not permitted", 403);
  const codec =
    format === "woff"
      ? process.versions.zlib
      : format === "woff2"
        ? process.versions.brotli
        : "-";
  if (!codec)
    throw new AppError("FONT_UNAVAILABLE", "Font inspection unavailable", 503);
  const optionsBytes =
    format === "otc"
      ? null
      : Buffer.from(
          JSON.stringify({
            format,
            codec: format === "woff" ? "zlib" : "brotli",
            codecVersion: codec,
            node: process.versions.node,
            transforms: "none",
            order: format === "woff" ? "physical" : "directory",
            checksumAdjustment: "recompute",
            maxSfntBytes: maxOutput,
            maxOutputLength:
              format === "woff" ? "tableLength" : "sumOfTableLengths",
            rejectGarbageAfterEnd: true,
          }),
        );
  const unpack =
    format === "otc" || !optionsBytes
      ? null
      : {
          format,
          tool: { name: "sfnt-unpack", version: "1" },
          options: blob(optionsBytes),
        };
  const outputLimit = format === "otc" ? 0 : (review?.output.size ?? maxOutput);
  return {
    format,
    limit: headerLimit + maxInspectionResponseBytes + 2 + outputLimit,
    checkInput(bytes: Buffer) {
      if (!matches(blob(bytes), original)) throw invalid();
    },
    verify(originalBytes: Buffer, response: Buffer) {
      // An ASCII receipt, a legacy inspection frame and exactly one raw
      // output for web fonts. Never inspect a font signature on the host.
      const first = response.indexOf(10);
      const second = response.indexOf(10, first + 1);
      if (
        first < 1 ||
        first > headerLimit ||
        second <= first ||
        response.length - second - 1 > outputLimit
      )
        throw badReply();
      const receipt = response.toString("latin1", 0, first);
      const prefix = [
        "1",
        format,
        original.size,
        original.sha256,
        process.versions.node,
        codec,
        "",
      ].join(" ");
      if (!receipt.startsWith(prefix)) throw badReply();
      const [ext, ...records] = receipt.slice(prefix.length).split(" ");
      if (!ext) throw badReply();
      if (
        (format === "otc" ? ext !== "ttc" : ext !== "ttf" && ext !== "otf") ||
        records.length > 32
      )
        throw badReply();
      const glyphs = records.map(glyphRecord);
      const bytes =
        format === "otc"
          ? originalBytes
          : Buffer.from(response.subarray(second + 1));
      const texName = filename.slice(0, filename.lastIndexOf(".") + 1) + ext;
      const { inspection: result, engines } = verifyFontInspection(
        texName,
        bytes,
        response.subarray(first + 1, second),
      );
      const { output, faces } = result;
      if (
        glyphs.length !== faces.length ||
        (unpack && output.sha256 === original.sha256)
      )
        throw badReply();
      if (
        review &&
        (!matches(output, review.output) ||
          !matchesReview(review.entry, faces, engines))
      )
        throw invalid();
      const inspection = fontInspectionSchema.parse({
        ...result,
        original,
        unpack,
      });
      return {
        provenance,
        originalBytes,
        bytes,
        optionsBytes,
        inspection,
        glyphs,
        engines,
      };
    },
  };
}
