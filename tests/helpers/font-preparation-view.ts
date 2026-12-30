import type { FontPreparationSnapshot } from "../../packages/renderer-core/src/font-preparation.js";
import { defined } from "./assert-defined.js";
import { record } from "./font-review.js";

export function reviewedSnapshot(actor: FontPreparationSnapshot["actor"]) {
  const review = record(false);
  const license = defined(review.entry.license);
  license.rights.subsetPdf = license.rights.deliverSvg = "allow";
  license.copyright = "https://secret.example/private";
  review.entry.source.itemId = "internal-item";
  const runtimeDigest = "sha256:" + "a".repeat(64);
  const state: FontPreparationSnapshot = {
    actor: { ...actor },
    scopes: new Set([
      "render:create",
      "render:project:read",
      "render:fonts:read",
      "render:fonts:write",
      "render:fonts:share",
    ]),
    administrator: true,
    phase: "preparation",
    origin: "document",
    inputDigest: "b".repeat(64),
    runtimeDigest,
    authorizationDigest: "c".repeat(64),
    enabledSources: ["github-releases"],
    scope: "private",
    thirdParty: true,
    outputs: ["pdf", "svg"],
    remainingBytes: review.chargedBytes,
    selected: [],
    report: {
      engine: "lualatex",
      truncated: false,
      unavailable: [],
      selectionIssues: [],
      candidates: [],
      items: [
        {
          path: "private/input.tex",
          line: 1,
          command: "\\setmainfont",
          name: "Demo",
          status: "missing",
          runtime: "not_found",
          candidates: [],
        },
      ],
    },
    local: {
      runtimeDigest,
      requests: new Map([
        [0, { catalogue: { complete: true, entries: [review.entry] } }],
      ]),
    },
    reviewed: () => ({ ...review, archive: true }),
  };
  return { review, license, state };
}
