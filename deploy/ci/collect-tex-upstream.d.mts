import type { VerifiedTexMetadata } from "./tex-upstream.mjs";
import type { verifyTexDatabase } from "./verify-tex-upstream.mjs";

type Provenance = Omit<
  ReturnType<typeof verifyTexDatabase>["metadata"],
  "packages"
> & {
  archiveDate: string;
  fetchedAt: string;
  signedAt: string;
};
export function collectTexUpstream(): Promise<
  {
    source: "texlive";
    checkedAt: string;
    archiveDate: string | null;
  } & (
    | ({
        status: "ok";
        upstream: Record<
          VerifiedTexMetadata["architecture"],
          VerifiedTexMetadata
        >;
      } & Provenance)
    | ({ status: "stale" } & Provenance)
    | { status: "invalid" }
    | {
        status: "unavailable";
        reason: "absent" | "network" | "timeout" | "destination" | "http";
      }
    | { status: "rate-limited"; retryAfterMs: number | null }
  )
>;
