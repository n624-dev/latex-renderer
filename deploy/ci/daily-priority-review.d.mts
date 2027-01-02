import type { collectCisaKev, KevResult } from "./cisa-kev.mjs";
import type { collectCveDeltaLog } from "./cve-delta-log.mjs";
import type { scanPublished, Severity } from "./scan-base-vulnerabilities.mjs";
export interface DailyOptions {
  delta?: typeof collectCveDeltaLog;
  previousNotice?: unknown;
  collect?: typeof collectCisaKev;
  previous?: unknown;
  exceptions: unknown;
  now?: number;
}
type DeltaCoverage =
  | { status: "partial"; observed: number; deferred: number }
  | { status: "rate-limited"; retryAfterMs: number | null }
  | { status: "missing" | "invalid" | "stale" | "overflow" };
export type CveSelection = { delta?: DeltaCoverage } & (
  | { invalid: number; selected: number; deferred: number }
  | { status: "unavailable" }
);
export function prepareDailyReview(
  scan: Awaited<ReturnType<typeof scanPublished>>,
  options: DailyOptions,
  cves?: { ids: readonly string[]; queue?: unknown },
): Promise<{
  priorityReview: PriorityReview | { status: "unavailable" };
  ids?: string[];
  urgent?: string[];
  selection?: CveSelection;
}>;

type Category = "fixable" | "unresolved" | "investigation-only";
type Match = { dateAdded: string; dueDate: string } | false | null;
type Identity = { packages: string; id: string; binary: string; kev: Match };
type Coverage = {
  scannedGroups: number;
  notScanned: number;
  debian: string;
  tracker: string;
  unavailablePlatforms: number;
  incompletePackages: number;
  invalidExceptions: number;
};
type Priority = Identity & {
  installed: string;
  category: Category;
  trivy: { fixed: string | null; severity: Severity } | null;
  debian: {
    sourcePackage: string;
    sourceVersion: string;
    release: string;
    status: string | null;
    fixed_version: string | null;
  } | null;
};
type Catalog =
  | Exclude<KevResult, { status: "ok" }>
  | Omit<Extract<KevResult, { status: "ok" }>, "vulnerabilities">
  | { status: "missing" };
export type PriorityReview = { coverage: Coverage } & (
  | { status: "limit"; kev: { status: KevResult["status"] } }
  | {
      status: "ok" | "partial";
      kev: Catalog;
      totals: Record<Category, number> & { knownExploited: number | null };
      omitted: number;
      packageSets: {
        packages: string;
        platforms: { architecture: string; manifestDigest: string }[];
      }[];
      priorities: Priority[];
      policy: {
        id: string;
        statement: string;
        reviewed_at: string;
        expired_at: string;
        status: "active" | "expired";
      }[];
      exclusions: (Identity & { reviews: number[] })[];
    }
);
export function reviewDailyPriorities(
  scan: Awaited<ReturnType<typeof scanPublished>>,
  options: {
    collect: typeof collectCisaKev;
    previous?: unknown;
    exceptions: unknown;
    now?: number;
  },
): Promise<PriorityReview>;
