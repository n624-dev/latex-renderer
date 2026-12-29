import { createHash } from "node:crypto";
import { readFileSync, readdirSync, readSync } from "node:fs";
import { brotliDecompressSync, inflateSync } from "node:zlib";
import {
  checksum,
  InvalidFont,
  inspectStructure,
  maxFontBytes,
} from "./font-structure.js";

// One-shot container entry point. Check effective restrictions before reading
// stdin, including limits a rootless daemon can silently fail to delegate.
function restricted() {
  const status = readFileSync("/proc/self/status", "utf8");
  const limit = (name: string) =>
    readFileSync("/sys/fs/cgroup/" + name, "utf8").trim();
  const [quota, period] = limit("cpu.max").split(" ").map(Number);
  return (
    process.argv[1] === "/work/font-inspector.mjs" &&
    !!process.getuid?.() &&
    !!process.geteuid?.() &&
    !!process.getgid?.() &&
    !!process.getegid?.() &&
    /^NoNewPrivs:\s+1$/m.test(status) &&
    /^Seccomp:\s+2$/m.test(status) &&
    /^CapBnd:\s+0+$/m.test(status) &&
    /^CapEff:\s+0+$/m.test(status) &&
    /^\S+ \/ \S+ ro[, ]/m.test(readFileSync("/proc/self/mounts", "utf8")) &&
    readdirSync("/sys/class/net").join(",") === "lo" &&
    Number(limit("memory.max")) <= 512 * 1024 ** 2 &&
    limit("memory.swap.max") === "0" &&
    Number(limit("pids.max")) <= 32 &&
    quota !== undefined &&
    period !== undefined &&
    quota > 0 &&
    quota <= period
  );
}

function valid(ok: unknown): asserts ok {
  if (!ok) throw new InvalidFont("Invalid web font");
}

const align = (size: number) => Math.ceil(size / 4) * 4;
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");

// WOFF2 section 4.1, in flag order. Index 63 introduces a literal tag.
const tags = [
  "cmap",
  "head",
  "hhea",
  "hmtx",
  "maxp",
  "name",
  "OS/2",
  "post",
  "cvt ",
  "fpgm",
  "glyf",
  "loca",
  "prep",
  "CFF ",
  "VORG",
  "EBDT",
  "EBLC",
  "gasp",
  "hdmx",
  "kern",
  "LTSH",
  "PCLT",
  "VDMX",
  "vhea",
  "vmtx",
  "BASE",
  "GDEF",
  "GPOS",
  "GSUB",
  "EBSC",
  "JSTF",
  "MATH",
  "CBDT",
  "CBLC",
  "COLR",
  "CPAL",
  "SVG ",
  "sbix",
  "acnt",
  "avar",
  "bdat",
  "bloc",
  "bsln",
  "cvar",
  "fdsc",
  "feat",
  "fmtx",
  "fvar",
  "gvar",
  "hsty",
  "just",
  "lcar",
  "mort",
  "morx",
  "opbd",
  "prop",
  "trak",
  "Zapf",
  "Silf",
  "Glat",
  "Gloc",
  "Feat",
  "Sill",
];

type Table = {
  tag: string;
  offset: number;
  length: number;
  stored: number;
  sum?: number;
};

function decode(input: Buffer, size: number, brotli: boolean) {
  const decompress = brotli ? brotliDecompressSync : inflateSync;
  let data: Buffer;
  try {
    data = decompress(input, {
      maxOutputLength: size,
      rejectGarbageAfterEnd: true,
    });
  } catch {
    throw new InvalidFont("Invalid compressed stream");
  }
  valid(data.length === size);
  return data;
}

function padding(data: Buffer, end: number, next: number) {
  valid(
    (next === end || next === align(end)) &&
      next <= data.length &&
      !data.subarray(end, next).some(Boolean),
  );
}

function woffDirectory(data: Buffer, count: number) {
  let end = 44 + 20 * count;
  valid(end <= data.length);
  let previous = "";
  const tables: Table[] = [];
  for (let at = 44; at < end; at += 20) {
    const tag = data.toString("latin1", at, at + 4);
    const offset = data.readUInt32BE(at + 4);
    const stored = data.readUInt32BE(at + 8);
    const length = data.readUInt32BE(at + 12);
    valid(tag > previous && stored > 0 && stored <= length);
    previous = tag;
    tables.push({
      tag,
      offset,
      length,
      stored,
      sum: data.readUInt32BE(at + 16),
    });
  }
  // Directory order is tag order. Reconstruct in physical order.
  tables.sort((a, b) => a.offset - b.offset);
  for (const { offset, stored } of tables) {
    valid(offset === align(end));
    padding(data, end, offset);
    end = offset + stored;
  }
  padding(data, end, data.length);
  return tables;
}

function woff2Directory(data: Buffer, count: number) {
  let at = 48;
  function byte() {
    valid(at < data.length);
    return data.readUInt8(at++);
  }
  function base128() {
    let value = 0;
    for (let i = 0; i < 5; i++) {
      const b = byte();
      valid((i !== 0 || b !== 128) && value <= 0x1ffffff);
      value = value * 128 + (b & 127);
      if (b < 128) return value;
    }
    throw new InvalidFont("Invalid length");
  }
  let size = 0;
  const tables: Table[] = [];
  for (let i = 0; i < count; i++) {
    const flags = byte();
    let tag = tags[flags & 63];
    if (tag === undefined) {
      valid(at + 4 <= data.length);
      tag = data.toString("latin1", at, at + 4);
      at += 4;
    }
    // Only null transforms. Brotli cannot reconstruct transformed tables.
    valid(flags >> 6 === (tag === "glyf" || tag === "loca" ? 3 : 0));
    const length = base128();
    tables.push({ tag, offset: size, length, stored: length });
    size += length;
  }
  const end = at + data.readUInt32BE(20);
  padding(data, end, data.length);
  return { tables, compressed: data.subarray(at, end), size };
}

function unpack(data: Buffer, brotli: boolean) {
  const header = brotli ? 48 : 44;
  valid(
    data.length >= header &&
      data.toString("latin1", 0, 4) === (brotli ? "wOF2" : "wOFF") &&
      data.readUInt32BE(8) === data.length &&
      !data.readUInt16BE(14) &&
      !data.subarray(header - 20, header).some(Boolean),
  );
  const flavor = data.readUInt32BE(4);
  const count = data.readUInt16BE(12);
  const total = data.readUInt32BE(16);
  valid(
    (flavor === 65536 || flavor === 0x4f54544f) &&
      count &&
      count <= 128 &&
      total <= maxFontBytes,
  );
  const stream = brotli ? woff2Directory(data, count) : undefined;
  const tables = stream?.tables ?? woffDirectory(data, count);
  const seen = new Set<string>();
  let offset = 12 + count * 16;
  let required = offset;
  for (const { tag, length } of tables) {
    valid(/^[ -~]{4}$/.test(tag) && tag !== "DSIG" && !seen.has(tag) && length);
    seen.add(tag);
    required += align(length);
  }
  valid(required === total && seen.has("head"));
  const source = stream ? decode(stream.compressed, stream.size, true) : data;
  const output = Buffer.alloc(total);
  output.writeUInt32BE(flavor);
  output.writeUInt16BE(count, 4);
  const selector = Math.floor(Math.log2(count));
  const range = 16 * 2 ** selector;
  output.writeUInt16BE(range, 6);
  output.writeUInt16BE(selector, 8);
  output.writeUInt16BE(16 * count - range, 10);
  const sorted = [...seen].sort();
  let adjustment = 0;
  for (const { tag, offset: start, length, stored, sum } of tables) {
    const raw = source.subarray(start, start + stored);
    const table = stored === length ? raw : decode(raw, length, false);
    const record = 12 + sorted.indexOf(tag) * 16;
    output.write(tag, record, 4, "latin1");
    // The structural reader verifies WOFF's supplied checksums independently.
    output.writeUInt32BE(sum ?? checksum(table, tag === "head"), record + 4);
    output.writeUInt32BE(offset, record + 8);
    output.writeUInt32BE(length, record + 12);
    table.copy(output, offset);
    if (tag === "head") {
      valid(length >= 12);
      adjustment = offset + 8;
      output.writeUInt32BE(0, adjustment);
    }
    offset += align(length);
  }
  output.writeUInt32BE(
    (0xb1b0afba - checksum(output, false)) >>> 0,
    adjustment,
  );
  return { output, ext: flavor === 65536 ? "ttf" : "otf" };
}

function inspect() {
  const format = process.argv[2];
  const size = Number(process.argv[3]);
  if (
    !restricted() ||
    !format ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > maxFontBytes
  )
    throw new Error("Invalid inspection environment");
  const buffer = Buffer.alloc(size + 1);
  let received = 0;
  while (received <= size) {
    const count = readSync(0, buffer, received, buffer.length - received, null);
    if (!count) break;
    received += count;
  }
  if (received !== size) throw new Error("Invalid input length");
  const bytes = buffer.subarray(0, size);
  const extended = ["woff", "woff2", "otc"].includes(format);
  const { output, ext } =
    extended && format !== "otc"
      ? unpack(bytes, format === "woff2")
      : { output: bytes, ext: format === "otc" ? "ttc" : format };
  const glyphs: string[] = [];
  const faces = inspectStructure(
    ext,
    output,
    extended
      ? (count, cmap) => {
          glyphs.push(`${count}:${hash(cmap)}`);
        }
      : undefined,
  );
  const sha256 = hash(output);
  const frame = JSON.stringify({
    format: ext,
    size: output.length,
    sha256,
    faceCount: faces.length,
    faces,
  });
  if (!extended) {
    process.stdout.write(frame);
    return;
  }
  const codec =
    format === "woff2"
      ? process.versions.brotli
      : format === "woff"
        ? process.versions.zlib
        : "-";
  if (!codec) throw new Error("Missing codec");
  process.stdout.write(
    [
      "1",
      format,
      size,
      hash(bytes),
      process.versions.node,
      codec,
      ext,
      ...glyphs,
    ].join(" ") +
      "\n" +
      frame +
      "\n",
  );
  if (format !== "otc") process.stdout.write(output);
}

try {
  inspect();
} catch (error) {
  // Keep parser details, names and host diagnostics off both streams.
  process.exitCode = error instanceof InvalidFont ? 65 : 70;
}
