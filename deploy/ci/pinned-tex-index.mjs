import {
  InvalidPublicationPin,
  parseBaseTag,
} from "../scripts/ghcr-base-publication.mjs";
import { periodTagExpiry } from "../scripts/ghcr-period-tags.mjs";
import { InvalidPublicationEvidence } from "./daily-tex-review.mjs";
import { bundleKey, texBundleReader } from "./tex-inventory-bundle.mjs";
import { indexLimit, readTexIndexBundle } from "./tex-index-annotations.mjs";

function pinKind(tag) {
  if (periodTagExpiry(tag)) return "period";
  try {
    return parseBaseTag(tag).revision === 1 ? "daily" : "revision";
  } catch {
    return null;
  }
}

function unavailable() {
  throw new Error("TeX publication proof unavailable");
}

// Scan-local only. Collect during registry enumeration, then consult pins
// lazily after the mandatory scans. Never expose bytes to the report.
export function pinnedTexIndexes(pins) {
  const roots = new Map();
  const tags = new Map();
  let limited = false;

  function retain({ digest, bytes }, tag) {
    if (limited) return;
    const kind = pinKind(tag);
    if (!kind) return;
    if (
      (!roots.has(digest) && roots.size >= 64) ||
      (!tags.has(tag) && tags.size >= 128)
    ) {
      limited = true;
      roots.clear();
      tags.clear();
      return;
    }
    const parent = roots.get(digest) ?? { digest, pins: new Map() };
    roots.set(digest, parent);
    if (
      typeof bytes !== "string" ||
      bytes.length > indexLimit ||
      Buffer.byteLength(bytes) > indexLimit ||
      (parent.bytes !== undefined && parent.bytes !== bytes)
    )
      parent.invalid = true;
    else parent.bytes = bytes;
    const previous = tags.get(tag);
    if (previous && previous !== parent) {
      previous.invalid = true;
      parent.invalid = true;
    }
    tags.set(tag, parent);
    parent.pins.set(tag, kind);
  }

  function checkChild(digest, descriptor, image) {
    const parent = roots.get(digest);
    if (
      parent &&
      (descriptor.digest !== image.digest ||
        descriptor.size !== image.size ||
        descriptor.mediaType !== image.manifest.mediaType)
    ) {
      parent.invalid = true;
    }
  }

  async function proof(parent) {
    if (parent.invalid) throw new InvalidPublicationEvidence();
    let matched = false;
    let failed = false;
    for (const [tag, kind] of parent.pins) {
      let pin;
      try {
        pin = await pins[kind].read(tag);
      } catch (error) {
        if (error instanceof InvalidPublicationPin)
          throw new InvalidPublicationEvidence();
        if (error instanceof InvalidPublicationEvidence) throw error;
        failed = true;
        continue;
      }
      if (pin === null) continue;
      if (pin !== parent.digest) throw new InvalidPublicationEvidence();
      matched = true;
    }
    return { matched, failed };
  }

  function reader(platforms) {
    const candidates = new Map();
    for (const platform of platforms) {
      const parent = roots.get(platform.digest);
      if (!parent) continue;
      const key = bundleKey(platform);
      if (!candidates.has(key)) candidates.set(key, []);
      candidates.get(key).push({ parent, platform });
    }
    return texBundleReader(platforms, async (key) => {
      if (limited) unavailable();
      let selected = null;
      let failed = false;
      for (const { parent, platform } of candidates.get(key) ?? []) {
        const result = await (parent.proof ??= proof(parent));
        failed ||= result.failed;
        if (!result.matched) continue;
        const bytes = await readTexIndexBundle(
          parent.bytes,
          parent.digest,
          platform,
        );
        if (!bytes) continue;
        if (selected && !selected.equals(bytes))
          throw new InvalidPublicationEvidence();
        selected = bytes;
      }
      if (failed) unavailable();
      return selected;
    });
  }
  return { retain, reader, checkChild };
}
