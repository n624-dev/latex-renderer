import type { PublishedPlatform } from "./scan-base-vulnerabilities.mjs";
import type {
  collectDebianTracker,
  debianInventory,
} from "./debian-tracker.mjs";
import type { reviewDebianLibraries } from "./debian-library-review.mjs";

type Inventory = ReturnType<typeof debianInventory>;
type Installed = Extract<Inventory, { status: "ok" }>["installed"][number];
type Library = ReturnType<typeof reviewDebianLibraries>["libraries"][number];

export interface ReviewOptions {
  collect?: typeof collectDebianTracker;
  previous?: unknown;
}
export type DebianReview =
  | { status: "limit" | "unavailable" }
  | {
      status: "ok" | "partial";
      tracker: Awaited<ReturnType<typeof collectDebianTracker>> | null;
      bundledTexLibraries: "unassessed";
      packageSets: {
        packages: string;
        inventoryStatus: Inventory["status"];
        installed: (Installed & {
          coverage: Library["coverage"];
          trackerGroup: number | null;
        })[];
        platforms: (
          | { architecture: string; status: "unavailable" }
          | {
              architecture: "amd64" | "arm64";
              manifestDigest: string;
              status: "identified";
            }
        )[];
        libraries:
          | (Pick<Library, "product" | "sourcePackage" | "release"> & {
              binaries: string[];
            })[]
          | null;
      }[];
    };
export function readInventory(files: {
  osRelease: Uint8Array;
  status: Uint8Array;
}): Inventory;
export function reviewPackageSets(
  sets: ReadonlyMap<
    string,
    { inventory: Inventory; platforms: PublishedPlatform[] }
  >,
  options?: ReviewOptions,
): Promise<DebianReview>;
