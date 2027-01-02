import { sha256Hex } from "@latex-renderer/shared";
import type { FontCatalogueEntry } from "../../packages/contracts/src/font-supply.js";
export const runtime = "sha256:" + "a".repeat(64);
export const describeBlob = (bytes: Uint8Array) => ({
  sha256: sha256Hex(bytes),
  size: bytes.byteLength,
});
export const original = Buffer.from("opaque original");
const text = Buffer.from("© Example licence");
const notice = Buffer.from("notice");
const evidence = Buffer.from("review record");
export const file: Omit<FontCatalogueEntry, "engines"> & {
  license: NonNullable<FontCatalogueEntry["license"]>;
} = {
  filename: "A.ttf",
  version: "2",
  original: describeBlob(original),
  faces: [
    {
      index: 0,
      family: "A",
      style: "Regular",
      postScriptName: "A",
      weight: 400,
    },
  ],
  source: {
    source: "debian-main",
    itemId: "a",
    version: "2-1",
    artifact: describeBlob(Buffer.from("upstream package, excluded")),
  },
  license: {
    licenseName: "Example",
    licenseText: describeBlob(text),
    copyright: "© Example",
    reservedNames: ["A"],
    documents: [{ role: "notice", name: "NOTICE", blob: describeBlob(notice) }],
    basis: "review",
    evidence: describeBlob(evidence),
    rights: {
      server: "allow",
      thirdPartyRender: "unknown",
      privateUse: "allow",
      sharedUse: "deny",
      distributeOriginal: "deny",
      redistributeInPack: "allow",
      unpack: "deny",
      convert: "deny",
      modify: "deny",
      embedPdf: "allow",
      subsetPdf: "allow",
      deliverSvg: "deny",
      backup: "allow",
      restore: "allow",
    },
  },
};
export const inputs = new Map<string, Uint8Array>(
  [original, text, evidence, notice].map((bytes) => [sha256Hex(bytes), bytes]),
);
