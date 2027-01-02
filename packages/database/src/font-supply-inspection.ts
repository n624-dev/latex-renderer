import { maxFontFilenameBytes } from "@latex-renderer/contracts";
import {
  fontCatalogueEntrySchema,
  fontInspectionSchema,
  texFontFilename,
  fontLicenseEvidenceSchema,
  fontRegistrationEvidenceSchema,
  reviewedFontRecordSchema,
  type FontBlob,
  type FontLicenseEvidence,
  type FontSupplyReview,
} from "@latex-renderer/contracts/font-supply";
import { AppError, sha256Hex } from "@latex-renderer/shared";
import {
  maxInspectionResponseBytes,
  matchesFontReview,
  verifyFontInspection,
} from "./font-inspection-result.js";

const manual = fontCatalogueEntrySchema
  .pick({ filename: true, original: true })
  .extend({
    version: fontRegistrationEvidenceSchema.shape.version,
    license: fontLicenseEvidenceSchema.nullable(),
  });
const reviewed = reviewedFontRecordSchema.pick({
  entry: true,
  output: true,
  member: true,
});

const supply = manual.or(reviewed);
const archive = manual
  .extend({
    filename: reviewedFontRecordSchema.shape.path
      .max(maxFontFilenameBytes)
      .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*\.zip$/i),
  })
  .or(reviewed);
export type FontSupplyInput =
  | {
      filename: string;
      original: FontBlob;
      version: string;
      license: FontLicenseEvidence | null;
    }
  | FontSupplyReview["supply"];

const headerLimit = 4096;
const maxOutput = 32 * 1024 ** 2;
export const maxSupplyMetadata = headerLimit + maxInspectionResponseBytes + 2;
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

function glyphRecord(record: string, index: number) {
  const match = /^([1-9][0-9]{0,4}):([a-f0-9]{64})$/.exec(record);
  if (!match?.[2] || Number(match[1]) > 65535) throw badReply();
  return { index, count: Number(match[1]), cmapSha256: match[2] };
}

// A new signed Debian snapshot needs a matching review of the decoder.
function decoderReceipt(fields: string[]) {
  const [transforms, snapshot, woff, brotli, sha256] = fields;
  const version = /^[0-9][A-Za-z0-9.+:~-]{0,127}$/;
  if (
    !transforms ||
    !["glyf+loca", "glyf+loca+hmtx", "hmtx"].includes(transforms) ||
    snapshot !== "20261224T235959Z" ||
    !woff ||
    !version.test(woff) ||
    !brotli ||
    !version.test(brotli) ||
    !sha256 ||
    !/^[a-f0-9]{64}$/.test(sha256)
  )
    throw badReply();
  return {
    transforms,
    decoder: {
      name: "woff2-reader",
      version: "1",
      sha256,
      snapshot,
      libwoff1: woff,
      libbrotli1: brotli,
    },
  };
}

// Only trusted declarations and resolved B6 records. Archive members need
// the separate extraction boundary before they can be admitted here.
export function prepareFontSupply(input: FontSupplyInput, data: Buffer) {
  const parsed = supply.safeParse(input);
  if (!parsed.success || !Buffer.isBuffer(data)) throw invalid();
  const provenance = parsed.data;
  if (
    "entry" in provenance &&
    (provenance.member !== null ||
      !matches(provenance.entry.source.artifact, provenance.entry.original))
  )
    throw invalid();
  return prepareExtended(provenance, data);
}

export function parseArchiveSupply(input: FontSupplyInput): FontSupplyInput {
  const parsed = archive.safeParse(input);
  if (!parsed.success) throw invalid();
  return parsed.data;
}

// Only split a verified B3/B4 response. Never split the binary payload.
export function inspectionLines(response: Buffer, extended: boolean) {
  if (!extended) return { receipt: null, frame: Buffer.from(response) };
  const first = response.indexOf(10);
  const second = response.indexOf(10, first + 1);
  return {
    receipt: Buffer.from(response.subarray(0, first)),
    frame: Buffer.from(response.subarray(first + 1, second)),
  };
}

// B5 has already checked the artifact, exact member and original digest.
export function verifyArchiveFile(
  provenance: FontSupplyInput,
  bytes: Buffer,
  response: Buffer,
) {
  if (!("entry" in provenance)) {
    const parsed = manual.safeParse(provenance);
    if (!parsed.success) throw invalid();
    provenance = parsed.data;
  }
  const { filename, original } =
    "entry" in provenance ? provenance.entry : provenance;
  if (/\.(woff2?|otc)$/i.test(filename))
    return prepareExtended(provenance, bytes).verify(bytes, response);
  const result = verifyFontInspection(filename, bytes, response);
  if (!matches(result.inspection.original, original)) throw invalid();
  if (
    "entry" in provenance &&
    (!matches(result.inspection.output, provenance.output) ||
      !matchesFontReview(
        provenance.entry,
        result.inspection.faces,
        result.engines,
      ))
  )
    throw invalid();
  return {
    provenance,
    originalBytes: bytes,
    bytes,
    optionsBytes: null,
    glyphs: null,
    ...result,
  };
}

function prepareExtended(provenance: FontSupplyInput, data: Buffer) {
  const review = "entry" in provenance ? provenance : undefined;
  const { filename, original } =
    "entry" in provenance ? provenance.entry : provenance;
  const format = filename.slice(filename.lastIndexOf(".") + 1).toLowerCase();
  if (
    (format !== "woff" && format !== "woff2" && format !== "otc") ||
    data.length !== original.size ||
    (review &&
      (format === "otc"
        ? !matches(review.output, original)
        : review.output.sha256 === original.sha256))
  )
    throw invalid();
  return extendedPlan(provenance, review, { filename, original }, format);
}

// Internal transport evidence has no user declaration or rights assertion.
// This path only verifies the restricted reader's response, never registers.
export interface FetchedFile {
  filename: string;
  original: FontBlob;
}

export function fetchedFilePlan(file: FetchedFile) {
  const { filename, original } = file;
  if (!manual.shape.filename.safeParse(filename).success) throw invalid();
  const format = filename.slice(filename.lastIndexOf(".") + 1).toLowerCase();
  if (format === "woff" || format === "woff2" || format === "otc")
    return extendedPlan(file, undefined, file, format);
  if (!["ttf", "otf", "ttc"].includes(format)) throw invalid();
  return {
    format,
    limit: maxInspectionResponseBytes,
    checkInput(bytes: Buffer) {
      if (!matches(blob(bytes), original)) throw invalid();
    },
    verify(bytes: Buffer, response: Buffer) {
      const result = verifyFontInspection(filename, bytes, response);
      if (!matches(result.inspection.original, original)) throw invalid();
      return {
        provenance: file,
        originalBytes: bytes,
        bytes,
        optionsBytes: null,
        glyphs: null,
        ...result,
      };
    },
  };
}

function extendedPlan<T extends FontSupplyInput | FetchedFile>(
  provenance: T,
  review: FontSupplyReview["supply"] | undefined,
  { filename, original }: FetchedFile,
  format: "woff" | "woff2" | "otc",
) {
  const codec =
    format === "woff"
      ? process.versions.zlib
      : format === "woff2"
        ? process.versions.brotli
        : "-";
  if (!codec)
    throw new AppError("FONT_UNAVAILABLE", "Font inspection unavailable", 503);
  const outputLimit = format === "otc" ? 0 : (review?.output.size ?? maxOutput);
  function checkInput(bytes: Buffer) {
    if (bytes.length !== original.size || sha256Hex(bytes) !== original.sha256)
      throw invalid();
  }
  return {
    format,
    limit: maxSupplyMetadata + outputLimit,
    checkInput,
    verify(originalBytes: Buffer, response: Buffer) {
      // Verify the buffer returned to storage even after checking it before dispatch.
      checkInput(originalBytes);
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
      const recipe = format === "woff2" && receipt.startsWith("2 ") ? "2" : "1";
      const prefix = [
        recipe,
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
      const decoder =
        recipe === "2" ? decoderReceipt(records.splice(0, 5)) : undefined;
      if (decoder && (ext !== "ttf" || records.length !== 1)) throw badReply();
      if (
        (format === "otc" ? ext !== "ttc" : ext !== "ttf" && ext !== "otf") ||
        records.length > 32
      )
        throw badReply();
      const glyphs = records.map(glyphRecord);
      const optionsBytes =
        format === "otc"
          ? null
          : Buffer.from(
              JSON.stringify({
                format,
                codec: format === "woff" ? "zlib" : "brotli",
                codecVersion: codec,
                node: process.versions.node,
                ...(decoder ?? { transforms: "none" }),
                order: decoder
                  ? "libwoff1"
                  : format === "woff"
                    ? "physical"
                    : "directory",
                checksumAdjustment: "recompute",
                maxSfntBytes: maxOutput,
                maxOutputLength: decoder
                  ? "sumOfStoredLengths"
                  : format === "woff"
                    ? "tableLength"
                    : "sumOfTableLengths",
                rejectGarbageAfterEnd: true,
              }),
            );
      const unpack =
        format === "otc" || !optionsBytes
          ? null
          : {
              format,
              tool: { name: "sfnt-unpack", version: recipe },
              options: blob(optionsBytes),
            };
      const bytes =
        format === "otc"
          ? originalBytes
          : Buffer.from(response.subarray(second + 1));
      const texName =
        format === "otc"
          ? texFontFilename(filename)
          : filename.slice(0, filename.lastIndexOf(".") + 1) + ext;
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
          !matchesFontReview(review.entry, faces, engines))
      )
        throw invalid();
      const inspection = fontInspectionSchema.parse({
        ...result,
        ...(format === "otc" && { originalFilename: filename }),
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
