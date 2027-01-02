type Coordinate = {
  verifiedPublic: boolean;
  ecosystem: string;
  name: string;
  version: string;
};
type Package = { ecosystem: "npm" | "Maven" | "PyPI" | "Go"; name: string };
type Advisory = {
  id: string;
  aliases: string[];
  published: string | null;
  modified: string;
  withdrawn: string | null;
  affected: {
    package: Package;
    versions: string[];
    ranges: {
      type: "SEMVER" | "ECOSYSTEM" | "GIT";
      events: (
        | { introduced: string }
        | { fixed: string }
        | { last_affected: string }
        | { limit: string }
      )[];
    }[];
  }[];
};
type Result = {
  source: "osv";
  query: { package: Package; version: string };
  pages: number;
  checkedAt: string | null;
  advisories: Advisory[];
} & (
  | { status: "ok" }
  | { status: "rate-limited"; retryAfterMs: number | null }
  | { status: "incomplete" | "unavailable"; reason: string }
);
export function collectOsv(requested: readonly Coordinate[]): Promise<{
  status: "ok" | "incomplete";
  reason?: string;
  unsupported?: number;
  results: Result[];
}>;
