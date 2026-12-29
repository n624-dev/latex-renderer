import type { DebianReview } from "./daily-debian-review.mjs";
import type { collectGithubAdvisories } from "./github-advisories.mjs";
import type { collectOsv } from "./osv.mjs";

export interface LibraryCollectors {
  github?: typeof collectGithubAdvisories;
  osv?: typeof collectOsv;
}
type Batch<T> = T | { status: "not-requested" | "unavailable"; results: [] };
type Versions = Awaited<ReturnType<typeof collectOsv>>;
export type LibraryReview =
  | { status: "limit" | "unavailable" }
  | {
      status: "ok" | "partial";
      bundledTexLibraries: "unassessed";
      platforms: {
        packageSet: number;
        architecture: "amd64" | "arm64";
        manifestDigest: string;
        unmapped: number;
        matches: { installed: number; target: number | null }[];
      }[];
      mapped: number;
      unmapped: number;
      unavailable: number;
      deferred: number;
      queries: {
        ecosystem: string;
        name: string;
        version: string;
        query: Versions["results"][number]["query"];
      }[];
      ghsa: Batch<Awaited<ReturnType<typeof collectGithubAdvisories>>>;
      osv: Batch<Versions>;
    };
export function reviewLibraries(
  debian: DebianReview,
  collectors?: LibraryCollectors,
): Promise<LibraryReview>;
