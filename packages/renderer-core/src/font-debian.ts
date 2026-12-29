import { spawnSync } from "node:child_process";
import { crc32, inflateRawSync } from "node:zlib";
import { InvalidFont, maxFontBytes } from "./font-structure.js";

const maxData = 64 * 1024 ** 2;

function check(ok: unknown): asserts ok {
  if (!ok) throw new InvalidFont("Invalid Debian font package");
}

// Only the fixed Debian 2.0 sequence. Control contents stay opaque, including
// any maintainer scripts. No symbol tables, extended names or optional members.
function dataMember(bytes: Buffer) {
  check(bytes.toString("latin1", 0, 8) === "!<arch>\n");
  let at = 8;
  function next(pattern: RegExp) {
    check(at + 60 <= bytes.length);
    const header = bytes.toString("latin1", at, at + 60);
    const name = header.slice(0, 16).trimEnd().replace(/\/$/, "");
    const length = header.slice(48, 58);
    check(
      pattern.test(name) &&
        /^[-a-z0-9.]+\/? *$/.test(header.slice(0, 16)) &&
        /^\d+ *$/.test(header.slice(16, 28)) &&
        /^\d+ *$/.test(header.slice(28, 34)) &&
        /^\d+ *$/.test(header.slice(34, 40)) &&
        /^(?:100)?[0-7][0-7][0-7] *$/.test(header.slice(40, 48)) &&
        /^\d+ *$/.test(length) &&
        header.endsWith("\x60\n"),
    );
    at += 60;
    const stop = at + Number(length);
    check(stop > at && stop <= bytes.length);
    const body = bytes.subarray(at, stop);
    at = stop;
    if (at % 2) check(bytes[at++] === 10);
    return { name, body };
  }
  check(next(/^debian-binary$/).body.equals(Buffer.from("2.0\n")));
  next(/^control\.tar(?:\.xz|\.gz)?$/);
  const member = next(/^data\.tar(?:\.xz|\.gz)?$/);
  check(at === bytes.length);
  return member;
}

function hasSimpleGzipHeader(input: Buffer) {
  // Fixed ten-byte header, at least two DEFLATE bytes and an eight-byte trailer.
  return input.length >= 20 && input.readUInt32LE() === 0x00088b1f;
}

// Match the binary package component used by the Debian tracker. Only
// checked regular files reach this point. Never open the nested stream.
export function isDebianChangelog(name: string, bytes: Buffer) {
  return (
    /^usr\/share\/doc\/[a-z0-9][a-z0-9+.-]{1,254}\/changelog(?:\.Debian)?\.gz$/.test(
      name,
    ) &&
    bytes.length <= 256 * 1024 &&
    hasSimpleGzipHeader(bytes)
  );
}

// Exactly one simple gzip stream, with no optional name or concatenation.
function gzip(input: Buffer) {
  check(hasSimpleGzipHeader(input));
  let data: Buffer;
  try {
    data = inflateRawSync(input.subarray(10, -8), {
      maxOutputLength: maxData,
      rejectGarbageAfterEnd: true,
    });
  } catch {
    throw new InvalidFont("Invalid Debian gzip stream");
  }
  check(
    input.readUInt32LE(input.length - 8) === crc32(data) &&
      input.readUInt32LE(input.length - 4) === data.length,
  );
  return data;
}

function expand(bytes: Buffer) {
  const { name, body } = dataMember(bytes);
  if (name === "data.tar") return body;
  if (name === "data.tar.gz") return gzip(body);
  const result = spawnSync(
    "/usr/bin/xz",
    [
      "--decompress",
      "--stdout",
      "--format=xz",
      "--threads=1",
      "--memlimit-decompress=64MiB",
    ],
    {
      env: {},
      input: body,
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 30000,
      killSignal: "SIGKILL",
      maxBuffer: maxData,
    },
  );
  if (result.error && "code" in result.error && result.error.code === "ENOBUFS")
    throw new InvalidFont("Oversized data archive");
  if (result.error || result.signal || result.status === null)
    throw new Error("Debian decoder unavailable");
  check(result.status === 0 && result.stdout.length <= maxData);
  return result.stdout;
}

function octal(field: Buffer) {
  const terminator = field.indexOf(0);
  const text = field.toString(
    "latin1",
    0,
    terminator < 0 ? field.length : terminator,
  );
  check(
    /^ *[0-7]+ *$/.test(text) &&
      (terminator < 0
        ? text.endsWith(" ")
        : field.subarray(terminator).every((b) => !b || b === 32)),
  );
  return Number.parseInt(text, 8);
}

// Only the data member of a pinned .deb reaches this walk. Accept short,
// non-extended GNU or ustar records. Reject every kind of redirection,
// including pax, long names, sparse records and prefixes.
export function readDebianFonts(
  bytes: Buffer,
  visit: (name: string, data: Buffer) => void,
) {
  const data = expand(bytes);
  check(data.length % 512 === 0 && data.length <= maxData);
  let at = 0;
  const dotted = data.toString("latin1", 0, 2) === "./";
  for (let count = 0; ; count++) {
    check(at + 1024 <= data.length);
    const header = data.subarray(at, at + 512);
    if (!header.some(Boolean)) {
      check(!data.subarray(at).some(Boolean));
      return;
    }
    const magic = header.toString("latin1", 257, 265);
    const directory = header[156] === 53;
    check(
      count < 256 &&
        (magic === "ustar  \0" || magic === "ustar\0" + "00") &&
        (directory || header[156] === 48 || header[156] === 0) &&
        !header.subarray(157, 257).some(Boolean) &&
        !header.subarray(345).some(Boolean),
    );
    const checksum = header.reduce(
      (sum, b, i) => sum + (i >= 148 && i < 156 ? 32 : b),
      0,
    );
    check(checksum === octal(header.subarray(148, 156)));
    const mode = octal(header.subarray(100, 108));
    octal(header.subarray(108, 116));
    octal(header.subarray(116, 124));
    octal(header.subarray(136, 148));
    const size = octal(header.subarray(124, 136));
    check(
      mode <= 0o777 &&
        (directory ? !size : !(mode & 0o111)) &&
        size <= maxFontBytes,
    );
    const end = header.indexOf(0);
    check(end > 0 && end <= 100 && !header.subarray(end, 100).some(Boolean));
    const raw = header.subarray(0, end);
    const name = raw.toString("utf8");
    check(
      Buffer.from(name).equals(raw) &&
        name.startsWith("./") === dotted &&
        name.endsWith("/") === directory,
    );
    at += 512;
    const next = at + Math.ceil(size / 512) * 512;
    check(next <= data.length && !data.subarray(at + size, next).some(Boolean));
    if (name === "./") check(count === 0);
    else visit(dotted ? name.slice(2) : name, data.subarray(at, at + size));
    at = next;
  }
}
