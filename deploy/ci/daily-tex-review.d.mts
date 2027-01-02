import type { QueueInput, QueueState, QueueSummary } from "./cve-queue.mjs";
import type { Architecture } from "../scripts/ghcr-base-publication.mjs";
import type { collectTexUpstream } from "./collect-tex-upstream.mjs";
import type { collectCveRecords } from "./cvelist-v5.mjs";
import type { matchTexEngineCves } from "./tex-engine-cves.mjs";
import type { compareTexUpstream } from "./tex-upstream.mjs";

export type Key = { architecture: Architecture; manifestDigest: string };
export class InvalidPublicationEvidence extends Error {}
export function indexTexPlatforms(platforms: readonly TexPlatform[]): {
  unique: Map<string, Key & { configDigest?: string | null }>;
  invalidIdentities: number;
} | null;
export type TexPlatform = {
  architecture: string;
  manifestDigest?: string;
  configDigest?: string;
};
export type PublicationEvidence = {
  receipt: Uint8Array;
  inventory?: Uint8Array | null;
};
export interface TexReviewOptions {
  read: (key: Key) => Promise<PublicationEvidence | null>;
  collect?: typeof collectTexUpstream;
  cves?: {
    ids: readonly string[];
    queue?: QueueInput;
    now?: number;
    urgent?: readonly string[];
    discovery?: "complete" | "partial" | "missing";
    collect?: typeof collectCveRecords;
    previous?: Record<string, unknown>;
  };
}
type CandidateStatus = Awaited<
  ReturnType<typeof collectCveRecords>
>["records"][string]["status"];
type CveBatchSummary = {
  queue?: QueueSummary;
  discovery: "complete" | "partial" | "missing";
} & (
  | { status: "invalid" | "empty" | "unavailable" | "not-requested" | "limit" }
  | {
      status: "ok" | "partial";
      counts: Record<CandidateStatus, number>;
      samples: { id: string; status: CandidateStatus }[];
      invalidCount: number;
      retryAfterMs: number | null;
      rateLimited?: number;
    }
);
type Matches = ReturnType<typeof matchTexEngineCves>;
type Finding = Matches["binaries"][number]["findings"][number];
type EngineSummary =
  | { status: "unavailable" }
  | {
      status: "ok" | "partial";
      counts: Record<Finding["evidence"], number>;
      samples: (Finding & { binary: string })[];
      unknownStatuses: number;
      unresolved: number;
      unmatched: number;
      unmatchedSamples: Matches["unmatched"];
    };
type Snapshot = Awaited<ReturnType<typeof collectTexUpstream>>;
type Metadata<T> = T extends unknown ? Omit<T, "upstream"> : never;
type Comparison = ReturnType<typeof compareTexUpstream>;
type Package = NonNullable<Comparison["packages"]>[number];
export type TexReview =
  | { status: "limit" | "unavailable" }
  | {
      status: "ok" | "partial";
      readonly queueState?: QueueState | null;
      upstream: Metadata<Snapshot> | { status: "unavailable" } | null;
      cves?: CveBatchSummary;
      invalidIdentities: number;
      platforms: (Key & { imageId?: string } & (
          | { inventoryStatus: "invalid" | "missing" | "unavailable" }
          | {
              inventoryStatus: "ok" | "incomplete";
              inventoryDigest: string;
              cves?: EngineSummary;
              engines: Pick<
                Comparison["engines"][number],
                "command" | "mapping" | "versionStatus"
              >[];
              packages: number | null;
              comparison: {
                counts: Record<Package["comparison"], number>;
                fixEvidence: {
                  counts: Record<Package["fixEvidence"], number>;
                  statements: number;
                  samples: (Pick<
                    Package,
                    "name" | "revision" | "upstreamRevision"
                  > &
                    Pick<Package["fixes"][number], "issue" | "reference">)[];
                };
                changes: Pick<
                  Package,
                  "name" | "revision" | "upstreamRevision"
                >[];
              } | null;
            }
        ))[];
    };
export function reviewPublishedTex(
  platforms: readonly TexPlatform[],
  options: TexReviewOptions,
): Promise<TexReview>;
