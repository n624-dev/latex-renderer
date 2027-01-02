import { isDeepStrictEqual } from "node:util";
import { fontEngines, isFontFilename } from "@latex-renderer/contracts";
import {
  fontBlobSchema,
  fontInspectionSchema,
  type FontBlob,
  type FontCatalogueEntry,
  type FontInspection,
} from "@latex-renderer/contracts/font-supply";
import { AppError, sha256Hex } from "@latex-renderer/shared";

// Covers 32 faces with five full UTF-16 names each and 64 signed axes.
export const maxInspectionResponseBytes = 512 * 1024;
export const unavailable = () =>
  new AppError("FONT_UNAVAILABLE", "Font inspection unavailable", 503);

export function fontInputFormat(filename: string, bytes: Buffer) {
  if (
    typeof filename !== "string" ||
    !isFontFilename(filename) ||
    !Buffer.isBuffer(bytes) ||
    !fontBlobSchema.shape.size.safeParse(bytes.length).success
  )
    throw new AppError("INVALID_FONT", "Invalid or unsupported font", 400);
  return filename.slice(-3).toLowerCase();
}

// Bound validation work before asking the contract for detailed field checks.
function boundedFace(face: unknown) {
  return (
    !!face &&
    typeof face === "object" &&
    (!("axes" in face) ||
      (Array.isArray(face.axes) && face.axes.length <= 64)) &&
    "colorTables" in face &&
    Array.isArray(face.colorTables) &&
    face.colorTables.length <= 4
  );
}

export function inspectionFrame(
  format: string,
  { size, sha256 }: FontBlob,
  faces: readonly unknown[],
) {
  return JSON.stringify({
    format,
    size,
    sha256,
    faceCount: faces.length,
    faces,
  });
}

// Only for re-reading the same pinned bytes. A new reader can discover
// metadata that was absent at registration. Never discard a recorded value.
export function matchesStoredFaces(
  observed: FontInspection["faces"],
  stored: FontInspection["faces"],
) {
  return (
    observed.length === stored.length &&
    observed.every((face, i) => {
      const expected = stored[i];
      if (!expected) return false;
      const current = { ...face };
      if (expected.licenseName === undefined) delete current.licenseName;
      if (expected.licenseText === undefined) delete current.licenseText;
      if (expected.version === "") current.version = "";
      return isDeepStrictEqual(current, expected);
    })
  );
}

export function matchesFontReview(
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

export function verifyFontInspection(
  filename: string,
  bytes: Buffer,
  response: Buffer,
) {
  const format = fontInputFormat(filename, bytes);
  const invalid = () =>
    new AppError("FONT_UNAVAILABLE", "Invalid font inspection response", 503);
  if (response.length > maxInspectionResponseBytes) throw invalid();
  try {
    const value: unknown = JSON.parse(
      new TextDecoder("utf8", { fatal: true }).decode(response),
    );
    if (
      !value ||
      typeof value !== "object" ||
      !("faces" in value) ||
      !Array.isArray(value.faces)
    )
      throw invalid();
    const faces: unknown[] = value.faces;
    if (!faces.length || faces.length > 32 || !faces.every(boundedFace))
      throw invalid();
    const original = { sha256: sha256Hex(bytes), size: bytes.length };
    const inspection = fontInspectionSchema.parse({
      original,
      output: original,
      filename,
      faces,
      unpack: null,
    });
    // Compare the entire frame against local observations. This also rejects
    // duplicate keys, BOMs, trailing frames and any attempted unpack claims.
    if (!response.equals(Buffer.from(inspectionFrame(format, original, faces))))
      throw invalid();
    return { inspection, engines: fontEngines(inspection.faces) };
  } catch {
    throw invalid();
  }
}
