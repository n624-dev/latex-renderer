import {
  fontLookupSchema,
  type FontLookup,
} from "@latex-renderer/contracts/font-supply";
import type { FontAcquisition } from "@latex-renderer/renderer-core";
import { catalogueKey, type RendererDatabase } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";

// Bind each provider's immutable identity, including unselected archive members.
// Recheck the same rows from the activation transaction. A missing observation
// after the first verified read cannot silently establish a new baseline.
export function fontObservations(
  db: RendererDatabase,
  authorize: () => void,
  observed?: Set<string>,
): FontAcquisition["accepts"] {
  const seen = new Map<string, string>();
  return (pin, evidence, inspection) => {
    authorize();
    if (
      pin.source !== evidence.source ||
      pin.artifact.sha256 !== evidence.artifact.sha256 ||
      pin.artifact.size !== evidence.artifact.size
    )
      return false;
    const identity = sha256Hex(
      pin.source === "github-releases" ? pin.itemId : catalogueKey(pin),
    );
    const artifact = sha256Hex(JSON.stringify(pin));
    const digest = sha256Hex(JSON.stringify([pin, evidence]));
    const previous = seen.get(identity);
    if (previous && digest !== previous) return false;
    const check = () => {
      authorize();
      // The Debian resolver rechecks the signed release before every
      // observation. Only that resolver can advance the codename's floor.
      const stored = db.raw
        .prepare(
          "SELECT artifact,inspection FROM font_fetch_observations WHERE identity=?",
        )
        .get(identity);
      if (
        stored &&
        (stored.artifact !== artifact ||
          (inspection !== undefined && stored.inspection !== inspection))
      )
        return false;
      if (inspection) {
        if (!stored) {
          if (previous) return false;
          db.raw
            .prepare("INSERT INTO font_fetch_observations VALUES(?,?,?)")
            .run(identity, artifact, inspection);
        }
        seen.set(identity, digest);
        observed?.add(identity);
      }
      return true;
    };
    return inspection && !previous && !db.raw.isTransaction
      ? db.transaction(check)
      : check();
  };
}

// Copy only stable provider identifiers. Search text, offsets, URLs,
// repository paths and version-specific asset IDs stay outside storage.
export function fontProviderLookup(
  request:
    | { source: "google-fonts" }
    | Exclude<FontLookup, { source: "google-fonts" }>,
  names: readonly string[],
): FontLookup {
  switch (request.source) {
    case "google-fonts":
      return fontLookupSchema.parse({
        source: request.source,
        family: names[0],
      });
    case "github-releases":
      return fontLookupSchema.parse({
        source: request.source,
        repositoryId: request.repositoryId,
      });
    case "debian-main":
      return fontLookupSchema.parse({
        source: request.source,
        packageName: request.packageName,
      });
    case "fontsource":
      return fontLookupSchema.parse({
        source: request.source,
        id: request.id,
        subset: request.subset,
        format: request.format,
      });
  }
}
