import {
  fontInspectionSchema,
  texFontFilename,
  fontSourceSchema,
  type FontInspection,
  type FontSource,
} from "@latex-renderer/contracts/font-supply";
import { AppError, sha256Hex } from "@latex-renderer/shared";
import type { FontFace } from "./repositories/fonts.js";

export function checkCollectionNames(names: readonly string[]) {
  const seen = new Set<string>();
  for (const name of names) {
    const key = texFontFilename(name).toLowerCase();
    if (seen.has(key))
      throw new AppError(
        "FONT_FILENAME_CONFLICT",
        "Two files have the same name. Choose files with different names.",
        422,
      );
    seen.add(key);
  }
}

export const maxFamilyMembers = 64;
export function assertFamilyFileCount(count: number) {
  if (count > maxFamilyMembers)
    throw new AppError(
      "FONT_LIMIT",
      "A font group can contain up to 64 files",
      422,
      { unit: "files", limit: maxFamilyMembers, count },
    );
}

export function isFamilyItem(item: string) {
  return /^family_[a-f0-9]{57}$/.test(item);
}

export interface FamilyMember {
  source: FontSource;
  inspection: FontInspection;
}

// A collection can bridge two other files even if they share no name
// directly. Close over every bridge before offering a choice.
export function fontFamilyGroups(
  files: readonly { faces: readonly FontFace[] }[],
) {
  assertFamilyFileCount(files.length);
  for (const file of files)
    if (file.faces.length > 32)
      throw new AppError(
        "FONT_LIMIT",
        "A font file can contain up to 32 faces",
        422,
        { unit: "faces", limit: 32, count: file.faces.length },
      );
  const remaining = new Set(files.keys());
  const groups = [];
  for (const first of remaining) {
    const names = new Set<string>();
    const positions = new Set([first]);
    for (const index of positions) {
      remaining.delete(index);
      const file = files[index];
      if (!file?.faces.length) throw new Error("Missing font family");
      for (const face of file.faces) names.add(face.family);
      for (const next of remaining)
        if (files[next]?.faces.some((face) => names.has(face.family)))
          positions.add(next);
    }
    const indices = [...positions].sort((a, b) => a - b);
    const faces = indices.flatMap((index) => files[index]?.faces ?? []);
    const families = [...names].map((name) => familyDetails(name, faces));
    groups.push({
      positions: indices,
      names: [...names],
      families,
      fileCount: indices.length,
      faceCount: faces.length,
    });
  }
  return groups;
}

export function familyItemId(
  namespace: string,
  name: string | readonly string[],
) {
  if (typeof name !== "string")
    name = name.length === 1 ? name.join("") : [...name].sort();
  return "family_" + sha256Hex(JSON.stringify([namespace, name])).slice(0, 57);
}

// This pin describes a canonical manifest, never a replacement source pin.
// Reconstruct it from every declaration at stage, activation, restore and GC.
export function familyPin(itemId: string, members: readonly FamilyMember[]) {
  assertFamilyFileCount(members.length);
  const first = members[0];
  const name = first?.inspection.faces[0]?.family;
  const invalid = () => new Error("Invalid font family manifest");
  if (!isFamilyItem(itemId) || !first || !name) throw invalid();
  checkCollectionNames(members.map(({ inspection }) => inspection.filename));
  const groups = fontFamilyGroups(members.map((member) => member.inspection));
  if (groups.length !== 1) throw invalid();
  const { source, version } = first.source;
  const ids = new Set<string>();
  const manifest = members.map((member) => {
    const pin = fontSourceSchema.parse(member.source);
    const inspection = fontInspectionSchema.parse(member.inspection);
    if (
      pin.source !== source ||
      pin.version !== version ||
      ids.has(pin.itemId) ||
      isFamilyItem(pin.itemId)
    )
      throw invalid();
    ids.add(pin.itemId);
    return [pin, inspection];
  });
  const bytes = Buffer.from(JSON.stringify([itemId, name, manifest]));
  return fontSourceSchema.parse({
    source,
    version,
    itemId,
    artifact: { sha256: sha256Hex(bytes), size: bytes.length },
  });
}

// Expose common weight stops inside a continuous axis, including the actual
// default, without manufacturing extra registration IDs or losing the range.
export function familyDetails(name: string, faces: readonly FontFace[]) {
  const variants = faces
    .filter((face) => face.family === name)
    .flatMap((face) => {
      const range = face.axes?.find((axis) => axis.tag === "wght");
      const weights = new Set([face.weight]);
      if (range) {
        for (let w = 100; w <= 1000; w += 100)
          if (w >= range.min && w <= range.max) weights.add(w);
      }
      const slants = new Set([face.slant]);
      for (const axis of face.axes ?? []) {
        if (axis.tag !== "ital" && axis.tag !== "slnt") continue;
        if (axis.min <= 0 && axis.max >= 0) slants.add("upright");
        if (axis.tag === "ital" && axis.max >= 1 && axis.min <= 1)
          slants.add("italic");
        if (axis.tag === "slnt" && (axis.min < 0 || axis.max > 0))
          slants.add("oblique");
      }
      return [...weights].flatMap((weight) =>
        [...slants].map((slant) => ({
          weight,
          slant,
          width: face.width,
          style: face.style,
          ...(range && { range: { min: range.min, max: range.max } }),
        })),
      );
    })
    .sort(
      (a, b) =>
        a.weight - b.weight ||
        Number(a.slant !== "upright") - Number(b.slant !== "upright"),
    );
  return { name, count: variants.length, variants };
}
