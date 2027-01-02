import { sha256Hex } from "@latex-renderer/shared";
import type { GoogleFontReview } from "../../packages/renderer-core/src/google-font-review.js";
import { blob, evidenceFor, registration } from "../helpers/font-evidence.js";

export function fixture(commit = "a".repeat(40)) {
  const metadata =
    'name: "Test"\nfonts { filename: "Regular.ttf" }\nfonts { filename: "Bold.ttf" }\n';
  const evidence = new Map<string, Buffer>();
  const review: GoogleFontReview = {
    complete: true,
    directory: "ofl/test",
    commit,
    metadata: blob(metadata),
    licenseFile: "OFL.txt",
    styles: ["Regular", "Bold"].map((style, index) => {
      const filename = style + ".ttf";
      const original = blob(style + commit);
      const face = {
        index: 0,
        family: "Test",
        style,
        weight: index ? 700 : 400,
        postScriptName: "Test-" + style,
      };
      const license = evidenceFor(registration(), {
        sharedUse: "deny",
      }).license;
      license.basis = "review";
      const proof = "Review " + style + commit;
      license.evidence = blob(proof);
      evidence.set(license.evidence.sha256, Buffer.from(proof));
      return {
        record: {
          entry: {
            filename,
            version: "1",
            original,
            faces: [face],
            license,
            engines: ["lualatex", "xelatex"],
            source: {
              source: "google-fonts",
              itemId: style.toLowerCase(),
              version: commit,
              artifact: original,
            },
          },
          output: original,
          chargedBytes: 4096,
          path: "ofl/test/" + filename,
          releaseAssetPath: null,
          member: null,
        },
        inspection: {
          filename,
          original,
          output: original,
          unpack: null,
          faces: [
            {
              ...face,
              version: "1",
              width: 5,
              slant: "upright",
              variable: false,
              colorTables: [],
              math: false,
              verticalMetrics: false,
              fsType: 0,
              outlines: "truetype",
            },
          ],
        },
      };
    }),
  };
  function approved() {
    return {
      review,
      evidence,
      approvedSha256: sha256Hex(JSON.stringify(review)),
    };
  }
  return {
    review,
    approved,
    bodies: [metadata, "Licence\n", "Notice", "Bold" + commit],
  };
}
