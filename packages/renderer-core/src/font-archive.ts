import { createHash } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { InvalidFont, maxFontBytes } from "./font-structure.js";
import { readFontZip } from "./font-zip.js";
import { isDebianChangelog, readDebianFonts } from "./font-debian.js";

const digest = (data: Buffer | string) =>
  createHash("sha256").update(data).digest();

function check(ok: unknown): asserts ok {
  if (!ok) throw new InvalidFont("Invalid font archive");
}

function fontFormat(name: string, bytes: Buffer) {
  const format = name.slice(name.lastIndexOf(".")).toLowerCase();
  const signature = bytes.toString("latin1", 0, 4);
  switch (format) {
    case ".ttf":
      check(signature === "\0\x01\0\0");
      break;
    case ".otf":
      check(signature === "OTTO");
      break;
    case ".ttc":
    case ".otc":
      check(signature === "ttcf");
      break;
    case ".woff":
      check(signature === "wOFF");
      break;
    case ".woff2":
      check(signature === "wOF2");
      break;
    default:
      // A small set of inert accompanying texts. No arbitrary binaries,
      // executable scripts or nested containers, even when unselected.
      check(
        /(?:^|\/)(?:(?:readme|license|copying|ofl|notice|copyright|changelog)(?:\.(?:txt|md))?|[^/]+\.txt)$/i.test(
          name,
        ) &&
          bytes.length <= 256 * 1024 &&
          isUtf8(bytes) &&
          !bytes.some((b) => b < 32 && b !== 9 && b !== 10 && b !== 13) &&
          !/^(?:#!|!<arch>|MZ)/.test(bytes.toString("utf8").trimStart()),
      );
      return;
  }
  return format.slice(1);
}

type File = { name: string; format: string; bytes: Buffer; sha256: Buffer };

// The Worker sends only digests and a size, never an extraction path. A
// complete walk must succeed before any selected web font can be unpacked.
export function archiveFonts(
  mode: string,
  pin: Buffer,
  input: Buffer,
  paths: typeof import("@latex-renderer/shared/source-path"),
) {
  const fetched = mode === "fetched-zip" || mode === "fetched-deb";
  const manual = mode === "zip" || fetched;
  const debian = mode === "debian-main" || mode === "fetched-deb";
  check(
    input.length <= maxFontBytes &&
      pin.length === (manual ? 32 : 100) &&
      digest(input).equals(pin.subarray(0, 32)),
  );
  const names = new paths.SourcePathIndex();
  const files: File[] = [];
  const visit = (name: string, bytes: Buffer) => {
    check(
      name.length <= 512 &&
        !/[\\:%\p{Cc}\p{Cf}\uFFFD]/u.test(name) &&
        !paths.sourcePathIssue(name) &&
        names.add(name) === undefined,
    );
    if (name.endsWith("/")) return;
    if (debian && isDebianChangelog(name, bytes)) return;
    const format = fontFormat(name, bytes);
    if (!format || (!manual && !digest(name).equals(pin.subarray(32, 64))))
      return;
    const sha256 = digest(bytes);
    check(
      manual
        ? files.length < (fetched ? 64 : 16)
        : !files.length &&
            sha256.equals(pin.subarray(64, 96)) &&
            bytes.length === pin.readUInt32BE(96),
    );
    files.push({ name, format, bytes, sha256 });
  };
  if (debian) readDebianFonts(input, visit);
  else {
    check(manual || mode === "reviewed-zip");
    readFontZip(input, paths.zipEntryTypeIssue, visit);
  }
  check(files.length);
  return files;
}

export function writeArchive(
  files: File[],
  inspect: (
    format: string,
    bytes: Buffer,
  ) => { frame: Buffer; payload?: Buffer },
  artifactDigest?: Buffer,
) {
  let remaining = 64 * 1024 ** 2;
  const records: Buffer[] = [Buffer.from([files.length])];
  for (const { name, format, bytes, sha256 } of files) {
    const { frame, payload } = inspect(format, bytes);
    remaining -= (payload ?? bytes).length;
    check(remaining >= 0 && frame.length <= 512 * 1024 + 4098);
    const path = Buffer.from(name);
    const header = Buffer.alloc(42);
    header.writeUInt16BE(path.length);
    header.writeUInt32BE(bytes.length, 2);
    header.writeUInt32BE(frame.length + (payload?.length ?? 0), 6);
    sha256.copy(header, 10);
    records.push(header, path, bytes, frame);
    if (payload) records.push(payload);
  }
  // A bad final font must not release even the first member.
  if (artifactDigest) process.stdout.write(artifactDigest);
  for (const record of records) process.stdout.write(record);
}
