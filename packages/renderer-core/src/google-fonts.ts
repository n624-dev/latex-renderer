import { isDeepStrictEqual } from "node:util";
import {
  fontInspectionSchema,
  fontSourceSchema,
  type FontBlob,
  type FontSource,
} from "@latex-renderer/contracts/font-supply";
import { sha256Hex } from "@latex-renderer/shared";
import {
  localFontCatalogue,
  retrieveGoogleFontDocument,
} from "./font-catalogue.js";
import type { FontPackPreparation } from "./font-pack-cache.js";
import {
  checkGoogleFontReview,
  requireReview,
  type GoogleFontReview,
} from "./google-font-review.js";

interface Input {
  review: GoogleFontReview;
  approvedSha256: string;
  evidence: ReadonlyMap<string, Buffer>;
}

type Authorize = Parameters<ReturnType<typeof localFontCatalogue>>[0];

type Family = ReturnType<typeof checkGoogleFontReview>;
interface Snapshot {
  forActor(
    authorize: Authorize,
    enabled?: boolean,
  ): Omit<ReturnType<ReturnType<typeof actorView>>, "retrieveBatch">;
  update(next: Input): Snapshot;
}

function actorView({
  records,
  inspections,
  proofs,
  directory,
  metadata,
  licenseFile,
}: Family) {
  return function forActor(authorize: Authorize, enabled = false) {
    const view = localFontCatalogue({
      complete: true,
      records,
      enabledSources: Object.is(enabled, true) ? ["google-fonts"] : [],
    })(authorize);

    async function retrieve(
      requested: FontSource,
      signal: AbortSignal,
      blobs: Map<string, Buffer>,
      companions: boolean,
    ) {
      signal.throwIfAborted();
      const pin = fontSourceSchema.parse(requested);
      const review = view.reviewed(pin);
      const license = review?.entry.license;
      requireReview(review && license);
      const expected =
        inspections[
          records.findIndex((row) => row.entry.source.itemId === pin.itemId)
        ];
      const current = () => !!view.reviewed(pin);
      const check = () => {
        signal.throwIfAborted();
        requireReview(current());
      };
      const proof = proofs.get(license.evidence.sha256);
      requireReview(proof);
      blobs.set(license.evidence.sha256, Buffer.from(proof));
      async function read(name: string, artifact: FontBlob) {
        check();
        const { bytes } = await retrieveGoogleFontDocument(
          { ...pin, artifact },
          directory + "/" + name,
          signal,
          current,
        );
        check();
        const text = new TextDecoder("utf8", { fatal: true }).decode(bytes);
        requireReview(text.trim() && !text.includes("\0"));
        blobs.set(artifact.sha256, bytes);
      }
      if (companions) {
        await read("METADATA.pb", metadata);
        await read(licenseFile, license.licenseText);
        for (const { name, blob } of license.documents) await read(name, blob);
      }
      const { bytes, entry } = await view.acquire(pin, signal);
      check();
      blobs.set(pin.artifact.sha256, bytes);
      return { entry, bytes, pin, expected, license, check };
    }

    async function retrieveBatch(pins: FontSource[], signal: AbortSignal) {
      const blobs = new Map<string, Buffer>();
      for (const [index, pin] of pins.entries())
        await retrieve(pin, signal, blobs, index === 0);
      return blobs;
    }

    async function prepare(
      requested: FontSource,
      signal: AbortSignal,
      inspect: FontPackPreparation["inspect"],
    ) {
      const blobs = new Map<string, Buffer>();
      const { entry, bytes, pin, expected, license, check } = await retrieve(
        requested,
        signal,
        blobs,
        true,
      );
      check();
      const result = await inspect(entry.filename, bytes, signal);
      check();
      const inspection = fontInspectionSchema.parse(result.inspection);
      requireReview(
        isDeepStrictEqual(inspection, expected) &&
          Buffer.isBuffer(result.bytes) &&
          result.bytes.length === pin.artifact.size &&
          sha256Hex(result.bytes) === pin.artifact.sha256,
      );
      blobs.set(pin.artifact.sha256, Buffer.from(result.bytes));
      return {
        input: { inspection, license, source: pin, version: entry.version },
        blobs,
      };
    }
    return {
      matches: view.matches,
      reviewed: view.reviewed,
      prepare,
      retrieveBatch,
    };
  };
}

// Only expose batch retrieval alongside the independently checked family.
// Keep the legacy actor view limited to its existing single-file capability.
export function googlePreparationSource(input: Input) {
  const family = checkGoogleFontReview(
    input.review,
    input.approvedSha256,
    input.evidence,
  );
  function style(pin: FontSource) {
    const index = family.records.findIndex(({ entry }) =>
      isDeepStrictEqual(entry.source, pin),
    );
    const record = family.records[index];
    const inspection = family.inspections[index];
    requireReview(record && inspection);
    return structuredClone({ record, inspection });
  }
  return { forActor: actorView(family), style, metadata: family.metadata };
}

// One immutable family snapshot. Keep old handles for exact repair and
// saved pins. A candidate alone never selects, registers or enables a font.
export function googleFontFamily(input: Input): Snapshot {
  function checked(value: Input) {
    return checkGoogleFontReview(
      value.review,
      value.approvedSha256,
      value.evidence,
    );
  }
  function snapshot(family: Family, earlier: ReadonlySet<string>): Snapshot {
    return {
      forActor(authorize, enabled) {
        const { matches, reviewed, prepare } = actorView(family)(
          authorize,
          enabled,
        );
        return { matches, reviewed, prepare };
      },
      update(next) {
        const candidate = checked(next);
        requireReview(
          candidate.directory === family.directory &&
            candidate.commit !== family.commit &&
            !earlier.has(candidate.commit),
        );
        for (const { entry } of family.records) {
          const replacement = candidate.records.find(
            (row) => row.entry.source.itemId === entry.source.itemId,
          );
          requireReview(
            replacement &&
              isDeepStrictEqual(replacement.entry.faces, entry.faces),
          );
        }
        return snapshot(candidate, new Set(earlier).add(family.commit));
      },
    };
  }
  return snapshot(checked(input), new Set());
}
