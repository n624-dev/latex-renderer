// Keep runtime imports out of this module. The isolated reader mounts only
// this compiled file and its entry point, without the application or database.
import type { FontFace } from "@latex-renderer/database";

export class InvalidFont extends Error {}
export const maxFontBytes = 32 * 1024 ** 2;
function check(valid: unknown, reason: string): asserts valid {
  if (!valid) throw new InvalidFont(reason);
}

function slice(data: Buffer, start: number, length: number) {
  check(start + length <= data.length, "Font data is truncated");
  return data.subarray(start, start + length);
}

// Only decode the winning record once. Many records may point at the same
// long string. Bounds checks on *all* records happen before this step.
function decodeName(
  bytes: Buffer | undefined,
  limit: number,
  multiline = false,
) {
  if (!bytes?.length || bytes.length > limit) return;
  let value: string;
  try {
    value = new TextDecoder("utf-16be", { fatal: true }).decode(bytes);
  } catch {
    return;
  }
  const checkText = multiline ? value.replace(/[\r\n\t]/g, "") : value;
  if (value.trim() && !/[\p{Cc}\p{Cf}]/u.test(checkText)) return value;
}

// ID 13 is a description, with no separate standard field for the title.
// Keep literal headings and explicit licence names only. Never consult ID 14.
function license(bytes: Buffer | undefined) {
  const text = decodeName(bytes, 24 * 1024, true);
  if (!text) return {};
  const lines = text
    .split(/[\r\n]/)
    .map((line) => line.trim())
    .filter(Boolean);
  const title = lines[0] ?? "";
  const literal =
    /\b(?:(?:SIL )?Open Font Licen[sc]e|Apache Licen[sc]e|MIT Licen[sc]e|GNU General Public Licen[sc]e|Ubuntu Font Licen[sc]e)(?:,? (?:Version )?\d+(?:\.\d+)*)?\b/i.exec(
      text,
    )?.[0] ??
    (/^(?:(?:SIL )?OFL(?:[- ]1\.1)?|Apache-2\.0|MIT|[\p{L}\p{N} ._-]{1,80} Licen[sc]e(?: v?[\d.]+)?)$/iu.test(
      title,
    )
      ? title
      : undefined);
  const name = literal && literal.length <= 128 ? literal : undefined;
  // A reference alone is not a copy of the terms. Keep links within actual
  // prose as inert characters, including line breaks in the original.
  const reference =
    /^[<("']?(?:[a-z][a-z0-9+.-]*:|\/\/|www\.|[\w.-]+\.[a-z]{2,}(?:\/|$))/i;
  const body =
    Buffer.byteLength(text) <= 12 * 1024 &&
    lines.some((line) => {
      const content = (
        name && line.startsWith(name) ? line.slice(name.length).trim() : line
      ).replace(/^(?:see|url|license(?: url)?)[\s:]+/i, "");
      return (
        content && !content.split(/\s+/).every((word) => reference.test(word))
      );
    });
  return {
    ...(name && { licenseName: name }),
    ...(body && { licenseText: text }),
  };
}

function names(data: Buffer) {
  slice(data, 0, 6);
  const format = data.readUInt16BE();
  const count = data.readUInt16BE(2);
  const strings = data.readUInt16BE(4);
  const end = 6 + 12 * count;
  const tags = format === 1 ? slice(data, end, 2).readUInt16BE() : 0;
  check(
    format <= 1 &&
      count <= 2048 &&
      strings >= end + (format === 1 ? 2 + 4 * tags : 0) &&
      strings <= data.length,
    "Unsupported font name table",
  );
  for (let i = end + 2; i < end + 2 + 4 * tags; i += 4) {
    const length = data.readUInt16BE(i);
    check(length > 0 && length % 2 === 0, "Invalid language tag length");
    slice(data, strings + data.readUInt16BE(i + 2), length);
  }
  const selected = new Map<number, { bytes: Buffer; rank: number }>();
  for (let i = 6; i < end; i += 12) {
    const platform = data.readUInt16BE(i);
    const encoding = data.readUInt16BE(i + 2);
    const language = data.readUInt16BE(i + 4);
    if (format === 1)
      check(language < 0x8000 + tags, "Invalid language tag index");
    const id = data.readUInt16BE(i + 6);
    const bytes = slice(
      data,
      strings + data.readUInt16BE(i + 10),
      data.readUInt16BE(i + 8),
    );
    if (!(platform === 0 || (platform === 3 && [1, 10].includes(encoding))))
      continue;
    if (![1, 2, 5, 6, 13, 16, 17].includes(id)) continue;
    const rank = language === 0x409 ? 2 : platform === 0 ? 1 : 0;
    if ((selected.get(id)?.rank ?? -1) < rank)
      selected.set(id, { bytes, rank });
  }
  function name(id: number, fallback = id) {
    const bytes = (selected.get(id) ?? selected.get(fallback))?.bytes;
    const value = decodeName(bytes, 1024);
    check(value, "Missing, invalid or oversized font name");
    return value;
  }
  return {
    family: name(16, 1),
    ...(selected.has(16) && selected.has(1) && { legacyFamily: name(1) }),
    style: name(17, 2),
    version: decodeName(selected.get(5)?.bytes, 1024) ?? "",
    ...license(selected.get(13)?.bytes),
    postScriptName: name(6),
  };
}

// SFNT checksums use zero padding and a zeroed head.checkSumAdjustment.
// Each distinct span is visited once, including for shared collection tables.
export function checksum(bytes: Buffer, head: boolean) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    if (head && i === 8) continue;
    sum =
      (sum +
        (i + 4 <= bytes.length
          ? bytes.readUInt32BE(i)
          : bytes.readUIntBE(i, bytes.length - i) <<
            (8 * (4 - (bytes.length - i))))) >>>
      0;
  }
  return sum;
}

// Bound and validate the four CFF1 INDEX structures before the private
// dictionaries and glyph programs. Offsets in these structures are one-based.
function checkCff(data: Buffer) {
  check(data[0] === 1 && data[2] === 4, "Unsupported CFF header");
  let start = 4;
  for (let index = 0; index < 4; index++) {
    const count = slice(data, start, 2).readUInt16BE();
    start += 2;
    if (index < 2) check(count === 1, "Invalid CFF name or dictionary count");
    if (!count) continue;
    const width = slice(data, start, 1).readUInt8();
    check(width >= 1 && width <= 4, "Invalid CFF offset width");
    const offsets = slice(data, start + 1, (count + 1) * width);
    let previous = 1;
    for (let i = 0; i <= count; i++) {
      const offset = offsets.readUIntBE(i * width, width);
      check(i === 0 ? offset === 1 : offset >= previous, "Invalid CFF offsets");
      previous = offset;
    }
    if (index < 2) check(previous > 1, "Empty CFF name or dictionary");
    start += offsets.length + previous;
    check(start <= data.length, "Truncated CFF index");
  }
}

function variationAxes(data: Buffer) {
  const header = slice(data, 0, 16);
  const offset = header.readUInt16BE(4);
  const count = header.readUInt16BE(8);
  const size = header.readUInt16BE(10);
  const instances = header.readUInt16BE(12);
  const stride = header.readUInt16BE(14);
  check(
    header.readUInt32BE() === 65536 &&
      offset >= 16 &&
      count &&
      count <= 64 &&
      size === 20 &&
      (stride === 4 + count * 4 || stride === 6 + count * 4),
    "Invalid variation header",
  );
  slice(data, offset, size * count + instances * stride);
  const tags = new Set<string>();
  return Array.from({ length: count }, (_, i) => {
    const at = offset + i * size;
    const tag = data.toString("latin1", at, at + 4);
    const min = data.readInt32BE(at + 4) / 65536;
    const value = data.readInt32BE(at + 8) / 65536;
    const max = data.readInt32BE(at + 12) / 65536;
    check(
      /^[ -~]{4}$/.test(tag) && !tags.has(tag) && min <= value && value <= max,
      "Invalid variation axis",
    );
    tags.add(tag);
    return { tag, min, default: value, max };
  });
}

// Validate ranges without expanding code points. Bound repeated references
// to large or overlapping subtables, including across collection faces.
function checkRanges(
  sub: Buffer,
  format: number,
  records: number,
  glyphs: number,
) {
  let previous = -1;
  for (let i = 0; i < records; i++) {
    if (format === 12) {
      const at = 16 + 12 * i;
      const start = sub.readUInt32BE(at);
      const end = sub.readUInt32BE(at + 4);
      check(
        start > previous &&
          start <= end &&
          end <= 0x10ffff &&
          sub.readUInt32BE(at + 8) + end - start < glyphs,
        "Invalid character group",
      );
      previous = end;
    } else {
      const end = sub.readUInt16BE(14 + 2 * i);
      const start = sub.readUInt16BE(16 + 2 * records + 2 * i);
      const at = 16 + 6 * records + 2 * i;
      const delta = sub.readUInt16BE(at);
      check(
        start > previous &&
          start <= end &&
          (!delta ||
            (!(delta % 2) &&
              at + delta >= 16 + 8 * records &&
              at + delta + 2 * (end - start + 1) <= sub.length)),
        "Invalid character segment",
      );
      previous = end;
    }
  }
  check(format !== 4 || previous === 0xffff, "Unterminated character map");
}

type GlyphObserver = (count: number, cmap: Buffer) => void;

function inspectFace(
  index: number,
  tables: Map<string, Buffer>,
  cff: boolean,
  budget: { records: number },
  observeGlyphs?: GlyphObserver,
): FontFace {
  function required(tag: string, minimum: number) {
    const bytes = tables.get(tag);
    check(
      bytes && bytes.length >= minimum,
      `Missing or short font table: ${tag}`,
    );
    return bytes;
  }
  const head = required("head", 54);
  const units = head.readUInt16BE(18);
  check(
    head.readUInt32BE() === 0x10000 &&
      head.readUInt32BE(12) === 0x5f0f3cf5 &&
      units >= 16 &&
      units <= 16384,
    "Invalid font header",
  );
  const maxp = required("maxp", cff ? 6 : 32);
  check(
    maxp.readUInt32BE() === (cff ? 0x5000 : 0x10000),
    "Invalid font profile",
  );
  const count = maxp.readUInt16BE(4);
  const metrics = required("hhea", 36).readUInt16BE(34);
  check(metrics && metrics <= count, "Invalid glyph count");
  required("hmtx", 2 * (count + metrics));
  if (tables.has("vhea") || tables.has("vmtx")) {
    const vertical = required("vhea", 36).readUInt16BE(34);
    check(vertical && vertical <= count, "Invalid vertical metrics");
    required("vmtx", 2 * (count + vertical));
  }
  const cmap = required("cmap", 12);
  const encodings = cmap.readUInt16BE(2);
  check(
    !cmap.readUInt16BE() &&
      encodings &&
      encodings <= 128 &&
      4 + encodings * 8 <= cmap.length,
    "Invalid character map",
  );
  const checked = new Set<number>();
  for (let i = 4; i < 4 + encodings * 8; i += 8) {
    const offset = cmap.readUInt32BE(i + 4);
    check(offset >= 4 + encodings * 8, "Invalid character map offset");
    const format = slice(cmap, offset, 2).readUInt16BE();
    const platform = cmap.readUInt16BE(i);
    const encoding = cmap.readUInt16BE(i + 2);
    if (
      (platform === 0 || (platform === 3 && [1, 10].includes(encoding))) &&
      (format === 4 || format === 12)
    ) {
      const sub = slice(cmap, offset, 16);
      const length = format === 4 ? sub.readUInt16BE(2) : sub.readUInt32BE(4);
      const records =
        format === 4 ? sub.readUInt16BE(6) / 2 : sub.readUInt32BE(12);
      check(
        Number.isInteger(records) &&
          records &&
          length >= 16 + records * (format === 4 ? 8 : 12),
        "Invalid character map length",
      );
      if (!checked.has(offset)) {
        budget.records -= records;
        check(budget.records >= 0, "Too many character map records");
        checkRanges(slice(cmap, offset, length), format, records, count);
        checked.add(offset);
      }
    }
  }
  check(checked.size, "No supported Unicode character map");
  check(!tables.has("CFF2"), "CFF2 outlines are unsupported");
  if (cff) {
    check(!tables.has("glyf"), "Conflicting font outlines");
    checkCff(required("CFF ", 5));
  } else {
    const glyf = required("glyf", 10);
    const width = head.readUInt16BE(50) === 0 ? 2 : 4;
    check(
      head.readUInt16BE(50) <= 1 && !tables.has("CFF "),
      "Invalid TrueType outlines",
    );
    const loca = required("loca", width * (count + 1));
    let previous = 0;
    for (let i = 0; i <= count; i++) {
      const end = loca.readUIntBE(i * width, width) * (4 / width);
      check(
        (i === 0 ? end === 0 : end === previous || end >= previous + 10) &&
          end <= glyf.length,
        "Invalid glyph offsets",
      );
      previous = end;
    }
    check(previous > 0, "Empty font outlines");
  }
  const fvar = tables.get("fvar");
  const colorTables = ["COLR", "CBDT", "sbix", "SVG "].filter((tag) =>
    tables.has(tag),
  );
  const os2 = required("OS/2", 78);
  const version = os2.readUInt16BE();
  check(
    version <= 5 &&
      os2.length >=
        (version === 0 ? 78 : version === 1 ? 86 : version < 5 ? 96 : 100),
    "Invalid OS/2 table",
  );
  const fsType = os2.readUInt16BE(8);
  const selection = os2.readUInt16BE(62);
  const italic = (selection & 1) !== 0 || (head.readUInt16BE(44) & 2) !== 0;
  const oblique = os2.readUInt16BE() >= 4 && (selection & 512) !== 0;
  const width = os2.readUInt16BE(6);
  const weight = os2.readUInt16BE(4);
  check(
    width >= 1 && width <= 9 && weight >= 1 && weight <= 1000,
    "Invalid font width or weight",
  );
  check(!oblique || !(selection & 1), "Conflicting font slant");
  observeGlyphs?.(count, cmap);
  const face: FontFace = {
    index,
    ...names(required("name", 6)),
    weight,
    width,
    slant: oblique ? "oblique" : italic ? "italic" : "upright",
    variable: !!fvar,
    ...(fvar && { axes: variationAxes(fvar) }),
    colorTables,
    math: tables.has("MATH"),
    verticalMetrics: tables.has("vhea") && tables.has("vmtx"),
    fsType,
    outlines: cff ? "cff" : "truetype",
  };
  // Leave room for the JSON envelope on each of 32 faces, even in a
  // multi-file load. Never truncate terms or overflow the 512 KiB frame.
  if (
    face.licenseText &&
    Buffer.byteLength(JSON.stringify(face)) > 16 * 1024 - 256
  )
    delete face.licenseText;
  return face;
}

// This reads structure and names only. Glyph programs are never interpreted here.
export function inspectStructure(
  ext: string,
  data: Buffer,
  observeGlyphs?: GlyphObserver,
): FontFace[] {
  check(
    process.getuid?.() !== 0 && process.geteuid?.() !== 0,
    "Privileged font inspection",
  );
  check(data.length <= maxFontBytes, "Font exceeds 32 MiB");
  check(["ttf", "otf", "ttc"].includes(ext), "Unsupported font format");
  const collection = slice(data, 0, 12).toString("latin1", 0, 4) === "ttcf";
  check(
    collection === ext.endsWith("c"),
    "Font collection and filename disagree",
  );
  const count = collection ? data.readUInt32BE(8) : 1;
  const spans = new Map<number, { end: number; tag: string; sum: number }>();
  if (collection) {
    const version = data.readUInt32BE(4);
    check(
      count && count <= 32 && [65536, 131072].includes(version),
      "Unsupported collection version or face count",
    );
    const end = 12 + count * 4 + (version === 131072 ? 12 : 0);
    slice(data, 0, end);
    spans.set(0, { end, tag: "", sum: 0 });
    if (version === 131072 && data.subarray(end - 12, end).some(Boolean)) {
      const start = data.readUInt32BE(end - 4);
      const length = data.readUInt32BE(end - 8);
      check(
        data.toString("latin1", end - 12, end - 8) === "DSIG" &&
          start >= end &&
          !(start % 4) &&
          length >= 8,
        "Invalid collection signature",
      );
      slice(data, start, length);
      spans.set(start, { end: start + length, tag: "", sum: 0 });
    }
  }
  const directories = Array.from({ length: count }, (_, index) => {
    const offset = collection ? data.readUInt32BE(12 + 4 * index) : 0;
    const header = slice(data, offset, 12);
    const cff = header.toString("latin1", 0, 4) === "OTTO";
    check(
      (cff || header.readUInt32BE() === 65536) &&
        (collection || cff === (ext === "otf")),
      "Unsupported font signature or mismatched extension",
    );
    const n = header.readUInt16BE(4);
    check(
      n && n <= 128 && !(offset % 4) && !spans.has(offset),
      "Invalid font directory",
    );
    spans.set(offset, { end: offset + 12 + 16 * n, tag: "", sum: 0 });
    return { cff, records: slice(data, offset + 12, 16 * n) };
  });
  const budget = { records: 4 * 1024 ** 2 };
  const faces = directories.map(({ cff, records }, index) => {
    const tables = new Map<string, Buffer>();
    for (let i = 0; i < records.length; i += 16) {
      const tag = records.toString("latin1", i, i + 4);
      const sum = records.readUInt32BE(i + 4);
      const start = records.readUInt32BE(i + 8);
      const length = records.readUInt32BE(i + 12);
      check(
        /^[ -~]{4}$/.test(tag) && !tables.has(tag) && length && !(start % 4),
        "Invalid or duplicate font table",
      );
      const existing = spans.get(start);
      if (existing)
        check(
          existing.end === start + length &&
            existing.tag === tag &&
            existing.sum === sum,
          "Conflicting font tables",
        );
      else spans.set(start, { end: start + length, tag, sum });
      tables.set(tag, slice(data, start, length));
    }
    return inspectFace(index, tables, cff, budget, observeGlyphs);
  });
  let previous = 0;
  for (const [start, { end, tag, sum }] of [...spans].sort(
    ([a], [b]) => a - b,
  )) {
    check(start >= previous, "Overlapping font tables");
    if (tag)
      check(
        checksum(data.subarray(start, end), tag === "head") === sum,
        "Font table checksum mismatch",
      );
    previous = end;
  }
  check(
    data.length <= Math.ceil(previous / 4) * 4 &&
      !data.subarray(previous).some(Boolean),
    "Unexpected data after font",
  );
  if (!collection)
    check(
      checksum(data, false) === 0xb1b0afba,
      "Font checksum adjustment mismatch",
    );
  return faces;
}
