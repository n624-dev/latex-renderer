type Pair = { sourcePackage: string; release: string };
type Installed = Pair & {
  binary: string;
  binaryVersion: string;
  sourceVersion: string;
};
export function debianInventory(
  osRelease: string,
  status: string,
): { status: "ok"; installed: Installed[] } | { status: "missing" | "invalid" };

type TrackerResult = { source: "debian-tracker"; checkedAt: string } & (
  | { status: "invalid" }
  | { status: "missing"; reason: string; retryAfterMs?: number | null }
  | {
      status: "ok" | "partial";
      fetchedAt: string;
      revalidated: boolean;
      etag: string | null;
      lastModified: string | null;
      groups: (Pair & {
        count: number;
        coverage: "ok" | "missing" | "unknown";
        issues: {
          id: string;
          status: string | null;
          fixed_version: string | null;
        }[];
      })[];
    }
);
export function collectDebianTracker(
  requested: readonly Pair[],
  previous?: unknown,
): Promise<TrackerResult>;
