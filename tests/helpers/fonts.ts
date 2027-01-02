import { join } from "node:path";
import { openAsBlob, readFileSync } from "node:fs";
import { checksum } from "../../packages/renderer-core/src/font-structure.js";

export const fontRoot =
  "apps/admin-web/node_modules/pdfjs-dist/standard_fonts/";
export const fontFile = fontRoot + "LiberationSans-Regular.ttf";
export const fontDeclaration = {
  filename: "Regular.ttf",
  version: "test",
  licenseName: "fixture",
  licenseText: "test\n",
};

export async function fontUpload() {
  return new Blob(
    [JSON.stringify(fontDeclaration), "\n", await openAsBlob(fontFile)],
    { type: "application/octet-stream" },
  );
}

// Rebuild the name table of the geometric fixture, including both checksum
// layers, so bad record ranges cannot pass a test by failing a checksum.
export function metadataFont(
  records: [number, string | Buffer][],
  fsType = 0,
  edit?: (table: Buffer) => void,
) {
  const font = readFileSync("tests/fixtures/managed-fonts/Axis.ttf");
  const strings: Buffer[] = [];
  const directory = Buffer.alloc(6 + 12 * records.length);
  directory.writeUInt16BE(records.length, 2);
  directory.writeUInt16BE(directory.length, 4);
  let offset = 0;
  for (const [index, [id, value]] of records.entries()) {
    const bytes =
      typeof value === "string"
        ? Buffer.from(value, "utf16le").swap16()
        : value;
    [3, 1, 0x409, id, bytes.length, offset].forEach((field, n) =>
      directory.writeUInt16BE(field, 6 + index * 12 + n * 2),
    );
    offset += bytes.length;
    strings.push(bytes);
  }
  const table = Buffer.concat([directory, ...strings]);
  edit?.(table);
  const name = font.indexOf("name");
  const start = font.readUInt32BE(name + 8);
  const align = (n: number) => Math.ceil(n / 4) * 4;
  const end = start + align(font.readUInt32BE(name + 12));
  const data = Buffer.concat([
    font.subarray(0, start),
    table,
    Buffer.alloc(align(table.length) - table.length),
    font.subarray(end),
  ]);
  data.writeUInt32BE(checksum(table, false), name + 4);
  data.writeUInt32BE(table.length, name + 12);
  for (let i = 20; i < 12 + 16 * data.readUInt16BE(4); i += 16) {
    const old = data.readUInt32BE(i);
    if (old >= end) data.writeUInt32BE(old + data.length - font.length, i);
  }
  const os = data.indexOf("OS/2");
  const at = data.readUInt32BE(os + 8);
  data.writeUInt16BE(fsType, at + 8);
  data.writeUInt32BE(
    checksum(data.subarray(at, at + data.readUInt32BE(os + 12)), false),
    os + 4,
  );
  const adjustment = data.readUInt32BE(data.indexOf("head") + 8) + 8;
  data.writeUInt32BE(0, adjustment);
  data.writeUInt32BE((0xb1b0afba - checksum(data, false)) >>> 0, adjustment);
  return data;
}

export const requiredNames: [number, string][] = [
  [1, "ProofAxis"],
  [2, "Regular"],
  [6, "ProofAxis-Regular"],
];

// Give the fixture a unique name so a Runtime copy can never pass this test.
export function testFont(
  style = "Regular",
  editNames?: (table: Buffer) => void,
) {
  const data = readFileSync(join(fontRoot, "LiberationSans-" + style + ".ttf"));
  function sum(bytes: Buffer) {
    let total = 0;
    for (let i = 0; i < bytes.length; i += 4)
      total = (total + bytes.readUInt32BE(i)) >>> 0;
    return total;
  }
  const name = data.indexOf("name");
  const start = data.readUInt32BE(name + 8);
  const table = data.subarray(
    start,
    start + Math.ceil(data.readUInt32BE(name + 12) / 4) * 4,
  );
  for (let i = 6; i < 6 + 12 * table.readUInt16BE(2); i += 12) {
    if (![1, 3, 4, 6, 16].includes(table.readUInt16BE(i + 6))) continue;
    const offset = table.readUInt16BE(4) + table.readUInt16BE(i + 10);
    const record = table.subarray(offset, offset + table.readUInt16BE(i + 8));
    const wide = table.readUInt16BE(i) !== 1;
    const encode = (s: string) =>
      wide ? Buffer.from(s, "utf16le").swap16() : Buffer.from(s);
    const at = record.indexOf(encode("Liberation"));
    if (at >= 0) encode("SampleType").copy(record, at);
  }
  editNames?.(table);
  data.writeUInt32BE(sum(table), name + 4);
  const adjust = data.readUInt32BE(data.indexOf("head") + 8) + 8;
  data.writeUInt32BE(0, adjust);
  data.writeUInt32BE((0xb1b0afba - sum(data)) >>> 0, adjust);
  return data;
}
