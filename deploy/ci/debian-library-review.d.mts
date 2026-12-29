import type { PublishedPlatform } from "./scan-base-vulnerabilities.mjs";
import type {
  collectDebianTracker,
  debianInventory,
} from "./debian-tracker.mjs";

type Inventory = ReturnType<typeof debianInventory>;
type Installed = Extract<Inventory, { status: "ok" }>["installed"][number];
type Tracker = Awaited<ReturnType<typeof collectDebianTracker>>;
type WithGroups = Extract<Tracker, { groups: unknown }>;
type Group = WithGroups["groups"][number];

export function trackerLookup(tracker: Tracker | null): (
  pkg: Pick<Installed, "sourcePackage" | "release">,
) => {
  trackerGroup: number | null;
  coverage: Group["coverage"] | "ambiguous";
  issues: Group["issues"] | null;
};
export function reviewDebianLibraries(
  platform: Pick<PublishedPlatform, "architecture" | "manifestDigest">,
  inventory: Inventory,
  tracker: Tracker | null,
  lookup?: ReturnType<typeof trackerLookup>,
): {
  architecture: "amd64" | "arm64";
  manifestDigest: string;
  inventoryStatus: Inventory["status"];
  tracker: Exclude<Tracker, WithGroups> | Omit<WithGroups, "groups"> | null;
  bundledTexLibraries: "unassessed";
  libraries: {
    product: string;
    sourcePackage: string;
    release: string;
    binaries: Pick<Installed, "binary" | "binaryVersion" | "sourceVersion">[];
    coverage: Group["coverage"] | "ambiguous";
    issues: Group["issues"] | null;
  }[];
  unmapped: Installed[];
};

export function reviewedPublicReleases(): readonly (Installed & {
  architecture: "amd64" | "arm64";
  manifestDigest: string;
  ecosystem: "npm" | "pip" | "maven" | "go";
  name: string;
  version: string;
})[];
