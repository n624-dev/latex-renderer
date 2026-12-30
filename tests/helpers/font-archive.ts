import { sha256Hex } from "@latex-renderer/shared";
import { crc32, gzipSync } from "node:zlib";
import type { ReviewedFontRecord } from "@latex-renderer/contracts/font-supply";
import { declaration, identity } from "./web-font.js";

export function reviewAxis(
  artifact: Buffer,
  member: string,
  original: Buffer,
  output = original,
  source: "github-releases" | "debian-main" = "github-releases",
): Pick<ReviewedFontRecord, "entry" | "member" | "output"> {
  const file = declaration(
    "Published" + member.slice(member.lastIndexOf(".")),
    original,
  );
  file.license.basis = "review";
  return {
    member,
    entry: {
      ...file,
      faces: [
        {
          index: 0,
          family: "ProofAxis",
          style: "Regular",
          postScriptName: "ProofAxis-Regular",
          weight: 400,
        },
      ],
      engines: ["lualatex"],
      source: {
        source,
        itemId: "axis",
        version: "1",
        artifact: identity(artifact),
      },
    },
    output: identity(output),
  };
}

export function tarRecord(
  name: string,
  bytes = Buffer.alloc(0),
  type = "0",
  mode = "0644",
  link = "",
) {
  const header = Buffer.alloc(512);
  header.write(name);
  header.write(mode.padStart(7, "0"), 100);
  header.write("0000000\0" + "0000000\0", 108);
  header.write(bytes.length.toString(8).padStart(11, "0"), 124);
  header.write("00000000000", 136);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write(link, 157);
  header.write("ustar  \0", 257);
  const sum = header.reduce((n, b) => n + b, 0);
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return Buffer.concat([
    header,
    bytes,
    Buffer.alloc((512 - (bytes.length % 512)) % 512),
  ]);
}

function ar(name: string, bytes: Buffer) {
  return Buffer.concat([
    Buffer.from(
      name.padEnd(16) +
        "0".padEnd(12) +
        "0".padEnd(6).repeat(2) +
        "100644  " +
        String(bytes.length).padEnd(10) +
        "\x60\n",
    ),
    bytes,
    Buffer.alloc(bytes.length % 2, 10),
  ]);
}

// A single uncompressed LZMA2 chunk with CRC32. No host codec or subprocess.
function xz(input: Buffer) {
  function word(value: number) {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32LE(value);
    return bytes;
  }
  function vli(value: number) {
    const bytes: number[] = [];
    while (value >= 128) {
      bytes.push(128 | (value & 127));
      value >>>= 7;
    }
    return Buffer.from([...bytes, value]);
  }
  const flags = Buffer.from([0, 1]);
  const block = Buffer.from([2, 0, 0x21, 1, 0, 0, 0, 0]);
  const chunk = Buffer.alloc(3);
  chunk[0] = 1;
  chunk.writeUInt16BE(input.length - 1, 1);
  const index = Buffer.concat([
    Buffer.from([0, 1]),
    vli(input.length + 20),
    vli(input.length),
  ]);
  const padded = Buffer.concat([
    index,
    Buffer.alloc((4 - (index.length % 4)) % 4),
  ]);
  const footer = Buffer.concat([word(padded.length / 4), flags]);
  return Buffer.concat([
    Buffer.from("fd377a585a00", "hex"),
    flags,
    word(crc32(flags)),
    block,
    word(crc32(block)),
    chunk,
    input,
    Buffer.from([0]),
    word(crc32(input)),
    padded,
    word(crc32(padded)),
    word(crc32(footer)),
    footer,
    Buffer.from("YZ"),
  ]);
}

export function deb(data: Buffer, method = "gz") {
  const scripts = Buffer.concat([
    tarRecord("./postinst", Buffer.from("#!/bin/sh\nexit 99\n"), "0", "0755"),
    Buffer.alloc(1024),
  ]);
  return Buffer.concat([
    Buffer.from("!<arch>\n"),
    ar("debian-binary", Buffer.from("2.0\n")),
    ar("control.tar.gz", gzipSync(scripts)),
    ar(
      "data.tar" + (method ? "." + method : ""),
      method === "xz" ? xz(data) : method === "gz" ? gzipSync(data) : data,
    ),
  ]);
}

export function archiveResponse(name: string, report: Buffer, bytes: Buffer) {
  const header = Buffer.alloc(43);
  header[0] = 1;
  header.writeUInt16BE(Buffer.byteLength(name), 1);
  header.writeUInt32BE(bytes.length, 3);
  header.writeUInt32BE(report.length, 7);
  header.write(sha256Hex(bytes), 11, "hex");
  return Buffer.concat([header, Buffer.from(name), bytes, report]);
}
