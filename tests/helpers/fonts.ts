import { join } from "node:path";
import { openAsBlob, readFileSync } from "node:fs";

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
