import { brotliCompressSync, deflateSync } from "node:zlib";
import { sha256Hex } from "@latex-renderer/shared";
import { evidenceFor, registration } from "./font-evidence.js";

export const identity = (bytes: Buffer) => ({
  size: bytes.length,
  sha256: sha256Hex(bytes),
});

export function declaration(filename: string, bytes: Buffer) {
  const { version, license } = evidenceFor(registration(), { unpack: "allow" });
  return { filename, version, license, original: identity(bytes) };
}

function base128(value: number) {
  const length = [value & 127];
  for (let n = value >>> 7; n; n >>>= 7) length.unshift(128 | (n & 127));
  return Buffer.from(length);
}

// WOFF2 section 5.1 for the six triangles and empty space in Axis.ttf.
// Use 12-bit triplets, implicit bounding boxes and no glyph programs.
function triangles() {
  const coordinates: number[] = [];
  for (const i of [0, 2, 3, 4, 5, 6]) {
    const width = i >= 5 ? 700 : 400;
    for (const [x, y] of [
      [0, 0],
      [width, 0],
      [width - 200, 400 + 50 * i],
    ] as const)
      coordinates.push(x >> 4, ((x & 15) << 4) | (y >> 8), y & 255);
    coordinates.push(0);
  }
  const streams = [
    Buffer.from([0, 1, 0, 0, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1]),
    Buffer.alloc(6, 3),
    Buffer.alloc(18, Buffer.from([123, 123, 122])),
    Buffer.from(coordinates),
    Buffer.alloc(0),
    Buffer.alloc(4),
    Buffer.alloc(0),
  ];
  const header = Buffer.alloc(36);
  header.writeUInt16BE(7, 4);
  streams.forEach((stream, i) =>
    header.writeUInt32BE(stream.length, 8 + i * 4),
  );
  return Buffer.concat([header, ...streams]);
}

type Transform =
  | "outlines"
  | "both"
  | "truncated"
  | "overlap"
  | "wrongFlags"
  | "unpaired"
  | "bomb"
  | "badMetrics"
  | "badPoints"
  | "duplicate";

// Encode only the checked-in geometric fixtures. Keep their table order so
// the expected result, including every missing glyph, is byte-exact.
export function wrapFixture(
  sfnt: Buffer,
  format: "woff" | "woff2",
  expand = false,
  transform?: Transform,
) {
  const count = sfnt.readUInt16BE(4);
  const records = Array.from({ length: count }, (_, i) => {
    const at = 12 + i * 16;
    const offset = sfnt.readUInt32BE(at + 8);
    const length = sfnt.readUInt32BE(at + 12);
    return {
      i,
      tag: sfnt.toString("latin1", at, at + 4),
      offset,
      sum: sfnt.readUInt32BE(at + 4),
      raw: sfnt.subarray(offset, offset + length),
    };
  }).sort((a, b) => a.offset - b.offset);
  const second = format === "woff2";
  const header = Buffer.alloc(second ? 48 : 44 + 20 * count);
  header.write(second ? "wOF2" : "wOFF");
  header.writeUInt32BE(sfnt.readUInt32BE(), 4);
  header.writeUInt16BE(count, 12);
  header.writeUInt32BE(sfnt.length, 16);
  const parts: Buffer[] = [header];
  if (second) {
    const known = new Map<string, number>([
      ["cmap", 0],
      ["head", 1],
      ["hhea", 2],
      ["hmtx", 3],
      ["maxp", 4],
      ["name", 5],
      ["OS/2", 6],
      ["post", 7],
      ["glyf", 202],
      ["loca", 203],
      ["CFF ", 13],
      ["GSUB", 28],
      ["COLR", 34],
      ["CPAL", 35],
      ["fvar", 47],
      ["gvar", 48],
    ] as const);
    const payload: Buffer[] = [];
    if (transform) {
      // Reconstruct outlines before the bearings that depend on them.
      const rank = (tag: string) => ["glyf", "loca", "hmtx"].indexOf(tag);
      records.sort((a, b) => rank(a.tag) - rank(b.tag));
    }
    for (const { tag, raw } of records) {
      let flag = known.get(tag);
      let stored: Buffer | undefined;
      if (transform && tag === "glyf") {
        flag = transform === "wrongFlags" ? 74 : 10;
        stored = triangles();
        if (transform === "truncated") stored = stored.subarray(0, -1);
        if (transform === "overlap") stored.writeUInt32BE(0xffffffff, 20);
        if (transform === "badPoints") stored[50] = 250;
      }
      if (transform && tag === "loca" && transform !== "unpaired") {
        flag = 11;
        stored = Buffer.alloc(0);
      }
      if (transform && transform !== "outlines" && tag === "hmtx") {
        flag = 67;
        // All seven left bearings equal xMin. Store only six advance widths.
        stored = Buffer.alloc(13);
        stored[0] = transform === "badMetrics" ? 7 : 3;
        for (let i = 0; i < 6; i++)
          raw.copy(stored, 1 + 2 * i, 4 * i, 4 * i + 2);
      }
      if (transform === "duplicate" && tag === "name") flag = 0;
      parts.push(
        flag === undefined
          ? Buffer.concat([Buffer.from([63]), Buffer.from(tag)])
          : Buffer.from([flag]),
      );
      parts.push(base128(raw.length));
      if (stored)
        parts.push(
          base128(
            transform === "bomb" && tag === "glyf" ? 0xffffffff : stored.length,
          ),
        );
      payload.push(stored ?? raw);
    }
    if (expand) payload.push(Buffer.alloc(1024 ** 2));
    const compressed = brotliCompressSync(Buffer.concat(payload));
    header.writeUInt32BE(compressed.length, 20);
    parts.push(compressed);
  } else {
    let offset = header.length;
    for (const { i, tag, sum, raw } of records) {
      const at = 44 + 20 * i;
      const compressed = deflateSync(
        expand && tag === "name" ? Buffer.alloc(8192) : raw,
      );
      const data = compressed.length < raw.length ? compressed : raw;
      header.write(tag, at, 4, "latin1");
      header.writeUInt32BE(offset, at + 4);
      header.writeUInt32BE(data.length, at + 8);
      header.writeUInt32BE(raw.length, at + 12);
      header.writeUInt32BE(sum, at + 16);
      const pad = Buffer.alloc((4 - (data.length % 4)) % 4);
      parts.push(data, pad);
      offset += data.length + pad.length;
    }
  }
  if (transform) {
    const size = parts.reduce((sum, part) => sum + part.length, 0);
    parts.push(Buffer.alloc((4 - (size % 4)) % 4));
  }
  const bytes = Buffer.concat(parts);
  bytes.writeUInt32BE(bytes.length, 8);
  return bytes;
}
