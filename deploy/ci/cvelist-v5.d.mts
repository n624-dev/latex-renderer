type Status = "affected" | "unaffected" | "unknown";
type Product = {
  vendor: string;
  product: string;
  packageName?: string;
  platforms?: string[];
  defaultStatus?: Status;
  versions?: {
    version: string;
    status: Status;
    versionType?: string;
    lessThan?: string;
    lessThanOrEqual?: string;
    changes?: { at: string; status: Status }[];
  }[];
};
type Candidate = { source: "cvelistV5"; id: string } & (
  | {
      status: "invalid" | "missing" | "deferred";
      reason?: string;
      checkedAt?: string;
      retryAfterMs?: number | null;
    }
  | {
      status: "ok" | "rejected";
      checkedAt: string;
      fetchedAt: string;
      revalidated: boolean;
      etag: string | null;
      lastModified: string | null;
      record: {
        dataType: "CVE_RECORD";
        dataVersion: string;
        cveMetadata: {
          cveId: string;
          state: "PUBLISHED" | "REJECTED";
          datePublished?: string;
          dateUpdated: string;
          dateRejected?: string;
        };
        containers?: { cna: { affected: Product[] } };
      };
    }
);
export function collectCveRecords(
  candidates: readonly string[],
  previous?: Record<string, unknown>,
): Promise<{
  status: "ok" | "partial" | "invalid";
  reason?: string;
  invalidCount?: number;
  records: Record<string, Candidate>;
}>;
export const cveRequestLimit: number;
export function projectCveRecord(
  id: string,
  data: unknown,
  through?: number,
): Extract<Candidate, { record: unknown }>["record"] | null;
