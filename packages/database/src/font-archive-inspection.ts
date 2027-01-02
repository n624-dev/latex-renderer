import {
  fontBlobSchema,
  type FontSupplyReview,
} from "@latex-renderer/contracts/font-supply";
import {
  checkCollectionNames,
  assertFamilyFileCount,
  maxFamilyMembers,
} from "./font-family.js";
import { AppError, sha256Hex } from "@latex-renderer/shared";
import {
  SourcePathIndex,
  sourcePathIssue,
} from "@latex-renderer/shared/source-path";
import {
  fetchedFilePlan,
  type FetchedFile,
  parseArchiveSupply,
  inspectionLines,
  maxSupplyMetadata,
  verifyArchiveFile,
  type FontSupplyInput,
} from "./font-supply-inspection.js";

const invalid = () =>
  new AppError("INVALID_FONT", "Invalid or unsupported font", 400);
const badReply = () =>
  new AppError("FONT_UNAVAILABLE", "Invalid font inspection response", 503);
const maxFile = 32 * 1024 ** 2;
const maxBatch = 64 * 1024 ** 2;
const overhead = 42 + 2048 + maxSupplyMetadata;
const unsafe = (name: string) =>
  name.length > 512 ||
  sourcePathIssue(name) ||
  /[\\:%\p{Cc}\p{Cf}\uFFFD]/u.test(name);

// Accept a trusted declaration for the entire ZIP or the exact fields from
// B6 acquire. Only a resolved review can select a single member or Debian.
export function prepareFontArchive(input: FontSupplyInput, data: Buffer) {
  if (!Buffer.isBuffer(data)) throw invalid();
  return planFontArchive(input, data.length);
}

// Size the B3 reservation from trusted pins before allocating a slot.
export function planFontArchive(input: FontSupplyInput, size?: number) {
  const provenance = parseArchiveSupply(input);
  const review = "entry" in provenance ? provenance : undefined;
  const artifact =
    "entry" in provenance
      ? provenance.entry.source.artifact
      : provenance.original;
  if (size !== undefined && size !== artifact.size) throw invalid();

  let format = "zip",
    limit = 1 + 16 * overhead + 2 * maxBatch;
  const prefix = Buffer.alloc(review ? 100 : 32);
  prefix.write(artifact.sha256, 0, "hex");
  if (review) {
    const { entry, member, output } = review;
    const { source, original, filename } = entry;
    const ext = filename.slice(filename.lastIndexOf(".")).toLowerCase();
    const web = /^\.woff2?$/.test(ext);
    if (
      !member ||
      unsafe(member) ||
      !member.toLowerCase().endsWith(ext) ||
      (source.source !== "github-releases" &&
        source.source !== "debian-main") ||
      artifact.sha256 === original.sha256 ||
      new Set(entry.engines).size !== entry.engines.length ||
      (web
        ? output.sha256 === original.sha256
        : output.sha256 !== original.sha256 || output.size !== original.size)
    )
      throw invalid();
    format = source.source === "debian-main" ? "debian-main" : "reviewed-zip";
    prefix.write(sha256Hex(member), 32, "hex");
    prefix.write(original.sha256, 64, "hex");
    prefix.writeUInt32BE(original.size, 96);
    limit = 1 + overhead + original.size + (web ? output.size : 0);
  }
  return archivePlan(
    provenance,
    review,
    artifact,
    format,
    limit,
    prefix,
    (file, bytes, frame) =>
      verifyArchiveFile(
        "entry" in provenance ? provenance : { ...provenance, ...file },
        bytes,
        frame,
      ),
  );
}

export function planFetchedFont(input: FetchedFile) {
  const { filename } = input;
  const original = fontBlobSchema.parse(input.original);
  if (
    typeof filename !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,120}\.(ttf|otf|ttc|otc|woff2?|zip|deb)$/i.test(
      filename,
    )
  )
    throw invalid();
  const file = { filename, original };
  if (!/\.(zip|deb)$/i.test(filename)) {
    const plan = fetchedFilePlan(file);
    return {
      ...plan,
      verify(bytes: Buffer, response: Buffer) {
        return {
          artifactBytes: bytes,
          files: [{ ...plan.verify(bytes, response), member: null }],
        };
      },
    };
  }
  const prefix = Buffer.from(original.sha256, "hex");
  const plan = archivePlan(
    file,
    undefined,
    original,
    /\.deb$/i.test(filename) ? "fetched-deb" : "fetched-zip",
    1 + maxFamilyMembers * overhead + 2 * maxBatch,
    prefix,
    (member, bytes, frame) => fetchedFilePlan(member).verify(bytes, frame),
  );
  return {
    ...plan,
    limit: plan.limit + 32,
    verify(bytes: Buffer, response: Buffer) {
      if (response.toString("hex", 0, 32) !== original.sha256) throw badReply();
      return plan.verify(bytes, response.subarray(32));
    },
  };
}

function archivePlan<
  P extends FontSupplyInput | FetchedFile,
  R extends {
    inspection: { filename: string };
    bytes: Buffer;
    glyphs: unknown;
  },
>(
  provenance: P,
  review: FontSupplyReview["supply"] | undefined,
  artifact: FetchedFile["original"],
  format: string,
  limit: number,
  prefix: Buffer,
  verifyMember: (file: FetchedFile, bytes: Buffer, frame: Buffer) => R,
) {
  function checkInput(bytes: Buffer) {
    if (bytes.length !== artifact.size || sha256Hex(bytes) !== artifact.sha256)
      throw invalid();
  }
  return {
    format,
    limit,
    prefix,
    checkInput,
    verify(artifactBytes: Buffer, response: Buffer) {
      checkInput(artifactBytes);
      let at = 0,
        originals = 0,
        outputs = 0;
      function take(length: number) {
        if (at + length > response.length) throw badReply();
        const slice = response.subarray(at, at + length);
        at += length;
        return slice;
      }
      const count = take(1).readUInt8();
      if (format.startsWith("fetched-")) assertFamilyFileCount(count);
      if (
        response.length > limit ||
        !count ||
        count >
          (review ? 1 : format.startsWith("fetched-") ? maxFamilyMembers : 16)
      )
        throw badReply();
      const names = new SourcePathIndex();
      const filenames: string[] = [];
      const originalsByName: string[] = [];
      const files = Array.from({ length: count }, () => {
        const header = take(42);
        const length = header.readUInt16BE();
        const size = header.readUInt32BE(2);
        const report = header.readUInt32BE(6);
        const sha256 = header.toString("hex", 10);
        originals += size;
        if (
          !length ||
          length > 2048 ||
          !size ||
          size > maxFile ||
          originals > maxBatch ||
          !report ||
          report > maxSupplyMetadata + maxFile
        )
          throw badReply();
        const member = take(length).toString("utf8");
        if (
          unsafe(member) ||
          names.add(member) !== undefined ||
          (review &&
            (member !== review.member ||
              sha256 !== review.entry.original.sha256 ||
              size !== review.entry.original.size))
        )
          throw badReply();
        const raw = take(size);
        const frame = take(report);
        if (sha256Hex(raw) !== sha256) throw badReply();
        if (format === "fetched-deb" && !member.startsWith("usr/share/fonts/"))
          throw invalid();
        const file = {
          filename: member.slice(member.lastIndexOf("/") + 1),
          original: { sha256, size },
        };
        originalsByName.push(file.filename);
        checkCollectionNames(originalsByName);
        const result = verifyMember(file, Buffer.from(raw), frame);
        outputs += result.bytes.length;
        if (outputs > maxBatch) throw invalid();
        filenames.push(result.inspection.filename);
        checkCollectionNames(filenames);
        return {
          member,
          ...result,
          ...(review && inspectionLines(frame, result.glyphs !== null)),
        };
      });
      if (at !== response.length) throw badReply();
      return { artifactBytes, provenance, files };
    },
  };
}
