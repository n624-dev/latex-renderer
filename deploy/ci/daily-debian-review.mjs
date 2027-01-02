import { TextDecoder } from "node:util";
import { collectDebianTracker, debianInventory } from "./debian-tracker.mjs";
import {
  reviewDebianLibraries,
  trackerLookup,
} from "./debian-library-review.mjs";

export function readInventory({ osRelease, status }) {
  try {
    if (osRelease.length > 65536 || status.length > 16 * 1024 ** 2)
      return { status: "invalid" };
    const decoder = new TextDecoder("utf-8", { fatal: true });
    return debianInventory(decoder.decode(osRelease), decoder.decode(status));
  } catch {
    return { status: "invalid" };
  }
}

const pair = ({ sourcePackage, release }) => sourcePackage + "/" + release;

// Keep issues once in the batch, versions once in the package set and
// native identities separate even when two platforms share all their files.
export async function reviewPackageSets(
  sets,
  { collect = collectDebianTracker, previous } = {},
) {
  const requested = new Map();
  let binaries = 0;
  let platforms = 0;
  for (const set of sets.values()) {
    const installed = set.inventory.installed ?? [];
    binaries += installed.length;
    platforms += set.platforms.length;
    if (binaries > 100_000 || platforms > 4096) return { status: "limit" };
    for (const { sourcePackage, release } of installed) {
      const item = { sourcePackage, release };
      requested.set(pair(item), item);
    }
  }

  let tracker = null;
  if (requested.size) {
    try {
      tracker = await collect([...requested.values()], previous);
    } catch {
      tracker = {
        source: "debian-tracker",
        status: "missing",
        checkedAt: new Date().toISOString(),
        reason: "collection",
      };
    }
  }
  const lookup = trackerLookup(tracker);
  let complete = tracker?.status === "ok";
  const packageSets = [];
  for (const [packages, { inventory, platforms }] of sets) {
    if (inventory.status !== "ok") complete = false;
    const installed = (inventory.installed ?? []).map((pkg) => {
      const { coverage, trackerGroup } = lookup(pkg);
      if (coverage !== "ok") complete = false;
      return { ...pkg, coverage, trackerGroup };
    });
    let libraries = null;
    const native = platforms.map((platform) => {
      try {
        const review = reviewDebianLibraries(
          platform,
          inventory,
          tracker,
          lookup,
        );
        // The table matches source and binary, independently of CPU.
        libraries ??= review.libraries.map(
          ({ product, sourcePackage, release, binaries }) => ({
            product,
            sourcePackage,
            release,
            binaries: binaries.map(({ binary }) => binary),
          }),
        );
        return {
          architecture: review.architecture,
          manifestDigest: review.manifestDigest,
          status: "identified",
        };
      } catch {
        complete = false;
        return { architecture: platform.architecture, status: "unavailable" };
      }
    });
    packageSets.push({
      packages,
      inventoryStatus: inventory.status,
      installed,
      platforms: native,
      libraries,
    });
  }
  const result = {
    status: complete ? "ok" : "partial",
    tracker,
    packageSets,
    bundledTexLibraries: "unassessed",
  };
  return Buffer.byteLength(JSON.stringify(result)) > 32 * 1024 ** 2
    ? { status: "limit" }
    : result;
}
