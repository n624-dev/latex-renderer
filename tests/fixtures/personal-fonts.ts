import type { FontPreparationView } from "../../packages/contracts/src/font-preparation.js";

export function privatePlan(): FontPreparationView {
  return {
    status: "confirmation_required",
    reference: "R".repeat(43),
    digest: "a".repeat(64),
    expiresAt: Date.now() + 60000,
    details: {
      engine: "lualatex",
      outputs: ["pdf", "svg"],
      scope: "private",
      thirdPartyRender: false,
      server: true,
      backup: true,
      restore: true,
      embedPdf: true,
      subsetPdf: true,
      files: [
        {
          source: "debian-main",
          sourceVersion: "2.0-1",
          filename: "Example.ttc",
          version: "1.2",
          licenseName: "Example License",
          unpack: true,
          originalBytes: 101,
          outputBytes: 202,
          chargedBytes: 303,
          faces: [
            {
              index: 0,
              family: "Example",
              style: "Regular",
              weight: 400,
              requested: false,
            },
            {
              index: 1,
              family: "Example",
              style: "Bold",
              weight: 700,
              requested: true,
            },
          ],
        },
      ],
      selectedFiles: 1,
      batchFaces: 3,
      jobBytes: 404,
      chargedBytes: 303,
    },
  };
}
