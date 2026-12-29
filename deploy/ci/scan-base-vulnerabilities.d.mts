import type {
  LibraryReview,
  LibraryCollectors,
} from "./daily-library-review.mjs";
import type { CtanReview, CtanCollector } from "./ctan-announcements.mjs";
import type { NoticeState, NoticeDecision } from "./daily-notice.mjs";
import type { QueueState } from "./cve-queue.mjs";
import type { TexBundleLoader } from "./tex-inventory-bundle.mjs";
import type { TexIndexPins } from "./pinned-tex-index.mjs";
import type {
  TexReview,
  TexReviewOptions,
  TexPlatform,
  PublicationEvidence,
} from "./daily-tex-review.mjs";
import type { DebianReview, ReviewOptions } from "./daily-debian-review.mjs";
import type {
  DailyOptions,
  CveSelection,
  PriorityReview,
} from "./daily-priority-review.mjs";
import type {
  ImageConfig,
  Manifest,
  RegistryClient,
} from "../scripts/ghcr-base-publication.mjs";
import type { NativeReceipt, BaseTexInventory } from "./base-tex-inventory.mjs";

export type Severity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "UNKNOWN";
export interface ScanSummary {
  counts: Record<Severity, { total: number; fixable: number }>;
  findings: {
    id: string;
    package: string;
    installed: string;
    fixed: string | null;
    status: string;
    severity: Severity;
  }[];
  excluded: { id: string; package: string; statement: string }[];
}
export interface NotScanned {
  digest?: string;
  tags: string[];
  architecture?: string;
  reason: string;
}
export function checkScanReceipts(receipts: unknown[], now?: number): string;
export const maxInventoryBytes: number;
export function inventoryPath(
  directory: string,
  architecture: NativeReceipt["architecture"],
): string;
export function verifyPublishedInventory(
  platform: TexPlatform,
  evidence: PublicationEvidence | null,
): {
  receipt: NativeReceipt;
  inventory: BaseTexInventory;
  digest: string;
} | null;
export function checkInventory(
  directory: string,
  receipt: NativeReceipt & { scan: { texInventoryDigest?: string } },
): Promise<string>;
export function activeExceptions(
  input: unknown,
  now?: number,
): { id: string; statement: string; expired_at: string }[];
export function verifyRemediation(
  summary: ScanSummary,
  requested?: string,
): void;
export function summarizeReport(report: unknown): ScanSummary;
export function requireCurrentDatabase(version: unknown, now?: number): string;
export function formatSummary(report: {
  notice?: NoticeDecision | { notify: true; status: "unavailable" };
  debianReview?: DebianReview;
  priorityReview?: PriorityReview | { status: "unavailable" };
  cveSelection?: CveSelection;
  texReview?: TexReview;
  ctanReview?: CtanReview;
  libraryReview?: LibraryReview;
  scannedAt: string;
  databaseUpdatedAt: string;
  groups: ScanGroup[];
  notScanned: NotScanned[];
}): string;
export interface PublishedPlatform {
  manifestDigest?: string;
  digest: string;
  tags: string[];
  architecture: string;
}
export interface ScanGroup extends ScanSummary {
  packages?: string;
  images: string[];
  platforms?: PublishedPlatform[];
}
export type Layer = NonNullable<Manifest["layers"]>[number];
export function debianLayers(manifest: Manifest, config: ImageConfig): Layer[];
export function retainedPlatforms(
  registry: Pick<RegistryClient, "tags" | "manifest" | "config">,
  options?: { includeConfig?: boolean },
): Promise<{
  platforms: (PublishedPlatform & { layers: Layer[]; configDigest?: string })[];
  notScanned: NotScanned[];
}>;
export function extractPackages(
  registry: Pick<RegistryClient, "layer">,
  layers: Layer[],
  target: string,
  work: string,
): Promise<string>;
export function scanPublished(
  work: string,
  registry?: Pick<RegistryClient, "tags" | "manifest" | "config" | "layer">,
  scan?: (kind: "image" | "rootfs", target: string) => unknown,
  options?: ReviewOptions & {
    debianReview?: boolean;
    dailyReview?: DailyOptions & {
      ctan?: CtanCollector;
      libraries?: LibraryCollectors;
    };
    texReview?: Omit<TexReviewOptions, "read"> &
      (
        | {
            read: TexReviewOptions["read"];
            loadBundle?: never;
            indexPins?: never;
          }
        | { read?: never; loadBundle?: TexBundleLoader; indexPins?: never }
        | { read?: never; loadBundle?: never; indexPins: TexIndexPins }
      );
  },
): Promise<{
  groups: ScanGroup[];
  notScanned: NotScanned[];
  debianReview?: DebianReview;
  priorityReview?: PriorityReview | { status: "unavailable" };
  cveSelection?: CveSelection;
  texReview?: TexReview;
  ctanReview?: CtanReview;
  libraryReview?: LibraryReview;
  readonly queueState?: QueueState | null;
  readonly noticeState?: NoticeState;
  notice?: NoticeDecision | { notify: true; status: "unavailable" };
}>;
export function scanPublishedCommand(
  work: string,
  registry: Parameters<typeof scanPublished>[1],
  scan: Parameters<typeof scanPublished>[2],
  options: {
    flag?: string;
    previousNotice?: unknown;
    exceptions: unknown;
    now: number;
    fetchImpl?: typeof fetch;
    tracker?: ReviewOptions["collect"];
    ctan?: CtanCollector;
    libraries?: LibraryCollectors;
    kev?: DailyOptions["collect"];
    delta?: DailyOptions["delta"];
    upstream?: TexReviewOptions["collect"];
    records?: NonNullable<TexReviewOptions["cves"]>["collect"];
  },
): ReturnType<typeof scanPublished>;
export function scanOutputs(
  result: Awaited<ReturnType<typeof scanPublished>>,
  options?: { dailyReview?: boolean },
): string;
export function recordScan(
  result: {
    groups: ScanGroup[];
    notScanned?: NotScanned[];
    debianReview?: DebianReview;
    priorityReview?: PriorityReview | { status: "unavailable" };
    cveSelection?: CveSelection;
    texReview?: TexReview;
    ctanReview?: CtanReview;
    libraryReview?: LibraryReview;
    notice?: NoticeDecision | { notify: true; status: "unavailable" };
  },
  options: { databaseUpdatedAt: string; output: string; summary: string },
): Promise<void>;
