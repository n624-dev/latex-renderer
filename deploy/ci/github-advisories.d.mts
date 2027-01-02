type Pair = { ecosystem: string; name: string };
type Advisory = {
  ghsa_id: string;
  published_at: string;
  updated_at: string;
  withdrawn_at: string | null;
  identifiers: { type: "CVE"; value: string }[];
  vulnerabilities: {
    package: Pair;
    vulnerable_version_range: string;
    first_patched_version: string | null;
  }[];
};
type Result = {
  source: "github-advisories";
  pair: Pair;
  pages: number;
  checkedAt: string | null;
  count: number;
  advisories: Advisory[];
} & (
  | {
      status: "ok";
      revalidated: boolean;
      fetchedAt: string;
      etag: string | null;
      lastModified: string | null;
    }
  | { status: "rate-limited"; retryAfterMs: number | null }
  | { status: "incomplete" | "unavailable"; reason: string }
);
export function collectGithubAdvisories(
  requested: readonly Pair[],
  previous?: unknown,
): Promise<{
  status: "ok" | "incomplete";
  reason?: string;
  unsupported?: number;
  results: Result[];
}>;
