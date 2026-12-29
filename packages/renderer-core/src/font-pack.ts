import { fontPackManifestSchema as manifest } from "@latex-renderer/contracts";
import { maxFontHeaderBytes as maxHeader } from "@latex-renderer/contracts/font-upload";
import { AppError, sha256Hex } from "@latex-renderer/shared";

export { maxHeader };
export const invalidPack = () =>
  new AppError("FONT_DECLARATION", "Invalid font pack", 400);

// Canonical JSON also excludes duplicate keys. No paths, offsets, links,
// decompression, external references or trust assertions in this format.
export function unpack(data: Buffer, lf: number) {
  try {
    const header = data.subarray(0, lf);
    const value: unknown = JSON.parse(header.toString("utf8"));
    // Bound the number of validation errors even for a line full of tiny values.
    if (
      !value ||
      typeof value !== "object" ||
      !("files" in value) ||
      !Array.isArray(value.files) ||
      value.files.length > 16
    )
      throw invalidPack();
    const parsed = manifest.parse(value);
    if (!header.equals(Buffer.from(JSON.stringify(parsed))))
      throw invalidPack();
    let offset = lf + 1;
    const files = parsed.files.map(({ size, sha256, ...declaration }) => {
      const bytes = data.subarray(offset, offset + size);
      offset += size;
      if (bytes.length !== size || sha256Hex(bytes) !== sha256)
        throw invalidPack();
      return { declaration, bytes };
    });
    if (offset !== data.length) throw invalidPack();
    return files;
  } catch {
    throw invalidPack();
  }
}

export function packHeader(files: ReturnType<typeof manifest.parse>["files"]) {
  const header = Buffer.from(
    JSON.stringify(manifest.parse({ format: "font-pack-v1", files })) + "\n",
  );
  if (header.length > maxHeader + 1) throw invalidPack();
  return header;
}
