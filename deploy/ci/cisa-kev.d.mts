export type KevResult = {
  source: "cisa-kev";
  checkedAt: string;
} & (
  | {
      status: "ok";
      etag: string | null;
      revalidated: boolean;
      dateReleased: string;
      count: number;
      vulnerabilities: { cveID: string; dateAdded: string; dueDate: string }[];
    }
  | { status: "invalid" }
  | {
      status: "missing";
      reason: "destination" | "network" | "timeout" | "http" | "unusable-cache";
    }
  | { status: "missing"; reason: "rate-limit"; retryAfterMs: number | null }
);
export function collectCisaKev(previous?: unknown): Promise<KevResult>;
