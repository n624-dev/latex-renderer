import { spawnSync } from "node:child_process";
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
  transformed?: boolean;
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
    const version = flags >> 6;
    const outlines = tag === "glyf" || tag === "loca";
    valid(
      version === 0 ||
        (outlines ? version === 3 : tag === "hmtx" && version === 1),
    );
    const transformed = outlines ? version === 0 : version === 1;
    const length = base128();
    const stored = transformed ? base128() : length;
    valid(transformed && tag === "loca" ? stored === 0 : stored > 0);
    tables.push({ tag, offset: size, length, stored, transformed });
    size += stored;
    valid(size <= maxFontBytes);
  }
  const end = at + data.readUInt32BE(20);
  padding(data, end, data.length);
  return { tables, compressed: data.subarray(at, end), size };
}

// The native library may choose a different glyph encoding and padding.
// Check the expanded directory and untouched tables against our own bounded
// Brotli stream. inspectStructure still checks spans, checksums and faces.
function reconstruct(data: Buffer, tables: Table[], source: Buffer) {
  const table = (tag: string, minimum: number) => {
    const record = tables.find((entry) => entry.tag === tag);
    valid(record && record.stored >= minimum);
    return source.subarray(record.offset, record.offset + record.stored);
  };
  const glyf = tables.findIndex((entry) => entry.tag === "glyf");
  const loca = tables.findIndex((entry) => entry.tag === "loca");
  const metrics = tables.find((entry) => entry.tag === "hmtx")?.transformed;
  valid(data.readUInt32BE(4) === 65536 && glyf >= 0 && loca > glyf);
  valid(tables[glyf]?.transformed === tables[loca]?.transformed);
  const count = table("maxp", 6).readUInt16BE(4);
  const index = table("head", 54).readUInt16BE(50);
  valid(
    count &&
      index <= 1 &&
      tables[loca]?.length === (count + 1) * (index ? 4 : 2),
  );
  if (tables[glyf]?.transformed) {
    const raw = table("glyf", 36);
    const options = raw.readUInt16BE(2);
    valid(
      !raw.readUInt16BE() &&
        options <= 1 &&
        raw.readUInt16BE(4) === count &&
        raw.readUInt16BE(6) === index &&
        raw.readUInt32BE(8) === 2 * count,
    );
    let end = 36 + (options ? Math.ceil(count / 8) : 0);
    for (let at = 8; at < 36; at += 4) end += raw.readUInt32BE(at);
    valid(
      end === raw.length && raw.readUInt32BE(28) >= 4 * Math.ceil(count / 32),
    );
  }
  if (metrics) {
    const raw = table("hmtx", 1);
    const flags = raw.readUInt8();
    const widths = table("hhea", 36).readUInt16BE(34);
    valid(
      flags >= 1 &&
        flags <= 3 &&
        widths &&
        widths <= count &&
        raw.length ===
          1 +
            2 *
              (widths +
                (flags & 1 ? 0 : widths) +
                (flags & 2 ? 0 : count - widths)) &&
        tables.find((entry) => entry.tag === "hmtx")?.length ===
          2 * (widths + count),
    );
  }

  const helper = "/opt/renderer/woff2-reader";
  const pin = readFileSync(helper + ".pin", "ascii").trimEnd();
  if (pin.length > 400 || !pin.endsWith(" " + hash(readFileSync(helper))))
    throw new Error("Unverified decoder");
  const result = spawnSync(helper, [], {
    input: data,
    env: {},
    maxBuffer: maxFontBytes,
    timeout: 30000,
    killSignal: "SIGKILL",
    stdio: ["pipe", "pipe", "ignore"],
  });
  if (result.error || result.signal || result.status === null)
    throw new Error("Decoder unavailable");
  valid(result.status !== 65);
  if (result.status !== 0) throw new Error("Decoder failed");
  const output = result.stdout;
  valid(
    output.length >= 12 + tables.length * 16 &&
      output.length <= maxFontBytes &&
      output.readUInt32BE() === 65536 &&
      output.readUInt16BE(4) === tables.length,
  );
  const expected = new Map(tables.map((entry) => [entry.tag, entry]));
  for (let i = 0; i < tables.length; i++) {
    const at = 12 + 16 * i;
    const tag = output.toString("latin1", at, at + 4);
    const entry = expected.get(tag);
    valid(entry);
    expected.delete(tag);
    const start = output.readUInt32BE(at + 8);
    const length = output.readUInt32BE(at + 12);
    valid(start + length <= output.length);
    if (entry.transformed && tag === "glyf") continue;
    valid(length === entry.length);
    if (entry.transformed) continue;
    const original = source.subarray(entry.offset, entry.offset + length);
    const actual = output.subarray(start, start + length);
    valid(
      tag === "head"
        ? original.subarray(0, 8).equals(actual.subarray(0, 8)) &&
            original.subarray(12).equals(actual.subarray(12))
        : original.equals(actual),
    );
  }
  const transforms = tables[glyf]?.transformed
    ? metrics
      ? "glyf+loca+hmtx"
      : "glyf+loca"
    : "hmtx";
  return { output, ext: "ttf", decoder: transforms + " " + pin };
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
  if (stream && tables.some((entry) => entry.transformed))
    return reconstruct(data, tables, source);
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
  return { output, ext: flavor === 65536 ? "ttf" : "otf", decoder: undefined };
}

async function inspect() {
  const format = process.argv[2];
  const size = Number(process.argv[3]);
  if (
    !restricted() ||
    !format ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > (format.startsWith("load-family-") ? 2 : 1) * maxFontBytes
  )
    throw new Error("Invalid inspection environment");
  if (format === "server-icon") {
    if (size > 45056) throw new InvalidFont();
    try {
      await import(new URL("./server-icon.mjs", import.meta.url).href);
    } catch {
      process.exitCode = 65;
    }
    return;
  }
  if (format.startsWith("load-")) {
    const { probeFont } = await import("./font-load-probe.js");
    probeFont(format.slice(5), size);
    return;
  }
  const fetched = format === "fetched-zip" || format === "fetched-deb";
  const prefix =
    format === "zip" || fetched
      ? 32
      : format === "reviewed-zip" || format === "debian-main"
        ? 100
        : 0;
  const buffer = Buffer.alloc(prefix + size + 1);
  let received = 0;
  while (received <= prefix + size) {
    const count = readSync(0, buffer, received, buffer.length - received, null);
    if (!count) break;
    received += count;
  }
  if (received !== prefix + size) throw new Error("Invalid input length");
  if (prefix) {
    const { archiveFonts, writeArchive } = await import("./font-archive.js");
    // Fixed, read-only mount of the same shared path policy used by B6.
    const paths = (await import(
      new URL("./source-path.js", import.meta.url).href
    )) as typeof import("@latex-renderer/shared/source-path");
    const files = archiveFonts(
      format,
      buffer.subarray(0, prefix),
      buffer.subarray(prefix, received),
      paths,
    );
    // Release the digest only after the last member passes inspection.
    writeArchive(
      files,
      inspectFile,
      fetched ? buffer.subarray(0, prefix) : undefined,
    );
    return;
  }
  const bytes = buffer.subarray(0, size);
  const { frame, payload } = inspectFile(format, bytes);
  process.stdout.write(frame);
  if (payload) process.stdout.write(payload);
}

function inspectFile(
  format: string,
  bytes: Buffer,
): { frame: Buffer; payload?: Buffer } {
  const extended = ["woff", "woff2", "otc"].includes(format);
  const { output, ext, decoder } =
    extended && format !== "otc"
      ? unpack(bytes, format === "woff2")
      : {
          output: bytes,
          ext: format === "otc" ? "ttc" : format,
          decoder: undefined,
        };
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
  if (!extended) return { frame: Buffer.from(frame) };
  const codec =
    format === "woff2"
      ? process.versions.brotli
      : format === "woff"
        ? process.versions.zlib
        : "-";
  if (!codec) throw new Error("Missing codec");
  const receipt = Buffer.from(
    [
      decoder ? "2" : "1",
      format,
      bytes.length,
      hash(bytes),
      process.versions.node,
      codec,
      ext,
      ...(decoder ? [decoder] : []),
      ...glyphs,
    ].join(" ") +
      "\n" +
      frame +
      "\n",
  );
  return format === "otc"
    ? { frame: receipt }
    : { frame: receipt, payload: output };
}

try {
  await inspect();
} catch (error) {
  // Keep parser details, names and host diagnostics off both streams.
  process.exitCode = error instanceof InvalidFont ? 65 : 70;
}
