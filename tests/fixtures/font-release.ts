import { defined } from "../helpers/assert-defined.js";
import { blob, registration } from "../helpers/font-evidence.js";
import { release } from "../helpers/font-review.js";

export const releaseTime = 1800000000000;
export function releaseObservation(name = "Demo") {
  const input = release();
  input.observedAt = releaseTime - 1000;
  input.expiresAt = releaseTime + 100000;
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

export function releaseEntry(name = "Demo") {
  const review = releaseObservation(name);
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
  const row = registration();
  return {
    pin: review.record.entry.source,
    evidence: [row.licenseText, "Declaration for " + row.id, "Notice"],
    inspection: {
      original,
      output: original,
      filename: name + ".ttf",
      faces,
      unpack: null,
    },
  };
}
