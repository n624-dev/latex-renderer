import { sha256Hex } from "@latex-renderer/shared";
import { defined } from "../helpers/assert-defined.js";
import { blob, registration } from "../helpers/font-evidence.js";
import { approvalFor, release, repository } from "../helpers/font-review.js";

export const ledgerTime = 1800000000000;
export const applicationVersion = "9.2.0-rc.1";

// Fixed publisher projection and B3 transcript. No operation, inspector,
// database row or reply is needed to construct the approval.
export function ledgerReview(name = "Demo") {
  const input = release();
  input.observedAt = ledgerTime - 1000;
  input.expiresAt = ledgerTime + 100000;
  const { record, metadata } = input;
  record.chargedBytes = 8192;
  const { entry } = record;
  entry.engines = ["lualatex", "xelatex"];
  entry.filename = name + ".ttf";
  entry.source.itemId = name.toLowerCase();
  entry.source.artifact = blob(name + " archive");
  entry.original = record.output = blob(name + " original");
  defined(entry.license).rights.subsetPdf = "allow";
  const face = defined(entry.faces[0]);
  face.family = name;
  face.postScriptName = name + "-Regular";
  record.member = "fonts/別名.ttf";
  const asset = defined(metadata.assets[0]);
  asset.name = name + ".zip";
  asset.digest = "sha256:" + entry.source.artifact.sha256;
  asset.size = entry.source.artifact.size;
  record.path = "foundry/demo/releases/download/v1/" + asset.name;
  return input;
}

export function ledgerEntry(name = "Demo") {
  const review = ledgerReview(name);
  const original = blob(name + " original");
  const faces = [
    {
      width: 5,
      index: 0,
      family: name,
      style: "Regular",
      weight: 400,
      postScriptName: name + "-Regular",
      slant: "upright",
      version: "1",
      variable: false,
      colorTables: [],
      math: false,
      verticalMetrics: false,
      fsType: 0,
      outlines: "truetype",
    },
  ];
  const frame = JSON.stringify({
    format: "ttf",
    size: original.size,
    sha256: original.sha256,
    faceCount: 1,
    faces,
  });
  const row = registration();
  return {
    ...approvalFor(review),
    ...repository,
    review: JSON.stringify(review),
    evidence: [row.licenseText, "Declaration for " + row.id, "Notice"],
    inspection: {
      original,
      output: original,
      filename: name + ".ttf",
      faces,
      unpack: null,
    },
    frameSha256: sha256Hex(frame),
  };
}

export function ledger(entries = [ledgerEntry()]) {
  return {
    schemaVersion: 1,
    applicationVersion,
    complete: true,
    issuedAt: ledgerTime - 500,
    expiresAt: ledgerTime + 90000,
    entries,
  };
}

export function bundle(
  input: unknown = ledger(),
  version = applicationVersion,
) {
  return {
    version,
    commit: "a".repeat(40),
    bytes: Buffer.from(JSON.stringify(input) + "\n"),
  };
}
