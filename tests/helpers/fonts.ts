import { openAsBlob } from "node:fs";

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
