import { isDeepStrictEqual } from "node:util";
import { catalogueKey, validFontSnapshot } from "@latex-renderer/database";
import {
  decodeOfflineFontReview,
  type FontSource,
} from "@latex-renderer/contracts/font-supply";
import { localFontCatalogue } from "./font-catalogue.js";
import { githubReleaseRecord } from "./font-github-releases.js";

// Internal provider observations for one operation. No lookup in the
// application release or in a restored database can authorize acquisition.
export interface ReleaseSource {
  now(): number;
  current():
    | {
        complete: boolean;
        entries: readonly (Parameters<typeof githubReleaseRecord>[1] & {
          bytes: Uint8Array;
        })[];
      }
    | undefined;
}
export type ReleaseAccess = Parameters<
  ReturnType<typeof localFontCatalogue>
>[0];

function boundedEntries(entries: readonly unknown[]) {
  return Array.isArray(entries) && entries.length <= 4096;
}

export function releaseSnapshot(
  source: ReleaseSource,
  authorize: ReleaseAccess,
  deadline: number,
) {
  const input = source.current();
  if (!input) return;
  const { entries } = input;
  const now = source.now();
  if (
    !Object.is(input.complete, true) ||
    !boundedEntries(entries) ||
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(deadline) ||
    now >= deadline
  )
    return;
  const rows: {
    record: NonNullable<ReturnType<typeof githubReleaseRecord>>;
    observedAt: number;
    expiresAt: number;
    reviewSha256: string;
  }[] = [];
  let size = 0;
  for (const item of entries) {
    if (!(item.bytes instanceof Uint8Array)) return;
    size += item.bytes.byteLength;
    if (size > 8 * 1024 ** 2) return;
    const bytes = Buffer.from(item.bytes);
    const record = githubReleaseRecord(bytes, item, now, deadline);
    if (!record) return;
    const { observedAt, expiresAt } = decodeOfflineFontReview(bytes);
    rows.push({ record, observedAt, expiresAt, reviewSha256: item.sha256 });
  }
  const records = rows.map((row) => row.record);
  if (!validFontSnapshot(records)) return;
  const view = localFontCatalogue({
    records,
    complete: true,
    enabledSources: ["github-releases"],
  })(authorize);
  const byPin = new Map(
    rows.map((row) => [catalogueKey(row.record.entry.source), row]),
  );
  function resolve(pin: FontSource) {
    const row = byPin.get(catalogueKey(pin));
    if (!row || !isDeepStrictEqual(pin, row.record.entry.source)) return;
    const selected = view.reviewed(pin);
    const binding = view.repairBinding(pin);
    if (!selected || !binding) return;
    const {
      observedAt,
      expiresAt,
      reviewSha256,
      record: { member },
    } = row;
    const { entry, output } = selected;
    return {
      review: {
        ...selected,
        reviewSha256,
        ...(member !== null && { memberSha256: binding.member }),
      },
      approval: {
        reviewSha256,
        observedAt,
        expiresAt,
        supply: { entry, output, member },
      },
    };
  }
  function catalogue(names: readonly string[]) {
    if (names.length > 64) return;
    const pages = names.map((name) => view.matches(name));
    if (pages.some((page) => !page.complete)) return;
    const reviews = new Map<
      string,
      NonNullable<ReturnType<typeof resolve>>["review"]
    >();
    for (const page of pages)
      for (const { source: pin } of page.entries) {
        const item = resolve(pin);
        if (item) reviews.set(catalogueKey(pin), item.review);
      }
    return { pages, reviews };
  }
  return { resolve, catalogue };
}
