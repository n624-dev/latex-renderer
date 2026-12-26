import type { Registry } from "./ghcr-base-publication.mjs";

export interface Advisory {
  id: string;
  cves: string[];
  affected:
    | { digests: string[]; snapshotRange?: never }
    | { digests?: never; snapshotRange: { from: string; through: string } };
  severity?: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "UNKNOWN";
  fixedDigest?: string;
  publishedAt: string;
  expiresAt: string;
  supersedes?: string[];
  withdrawsAffectedScope?: string[];
}
export type AdvisoryCatalog = {
  advisories: Advisory[];
  publishedAt: string;
  platformDigests?: Record<string, string[]>;
} & ({ version: 1 } | { version: 2; sourceCommit: string });
export type BaseIdentity = {
  ref?: string | undefined;
  digest?: string | undefined;
  digests?: string[] | undefined;
  nativeDigests?: string[] | undefined;
  localBuild?: boolean | undefined;
  nativePlatform?: { os: string; architecture: string } | undefined;
  imageId?: string | undefined;
  snapshotDate?: string | null | undefined;
  legacy?: boolean | undefined;
  securityUpdate?: { cves: string[] } | undefined;
};
export type AdvisoryCheckpoint = {
  catalog: AdvisoryCatalog;
  confirmedUntil?: number | null;
  platformDigests?: Record<string, string[]>;
  admittedAdvisoryIds?: string[];
};
type VerifiedEnvelope = { catalog: AdvisoryCatalog; digest: string };
type VerifiedCatalog = VerifiedEnvelope & { commit: string; tree: string };
type Fetch = (url: string, init: RequestInit) => Response | Promise<Response>;
type Verify = (args: string[], directory: string) => void | Promise<unknown>;
type Reader = { fetchImpl: Fetch; verify: Verify; directory: string };

export const advisoryPublicationBranch: string;
export const advisoryHoldBranch: string;
export const advisoryFilename: string;
export const maxAdvisoryBytes: number;
export function parseAdvisoryCatalog(
  contents: string,
  now?: number,
): AdvisoryCatalog;
export function validateAdvisoryProgress(
  previous: AdvisoryCatalog | undefined,
  next: AdvisoryCatalog,
): void;
export function effectiveAdvisories(
  catalog?: AdvisoryCatalog | null,
  now?: number,
): Advisory[];
export function advisoryPolicy(
  checkpoint?: AdvisoryCheckpoint,
): AdvisoryCatalog | undefined;
export function admitAdvisoryEntries(
  catalog: AdvisoryCatalog,
  previousIds?: string[],
  now?: number,
): string[];
export function bindAdvisoryPlatforms(
  catalog: AdvisoryCatalog,
  previous: Record<string, string[]> | undefined,
  registry: Pick<Registry, "manifest">,
  includeFixes?: boolean,
  archive?: { read(digest: string): Promise<string[] | null> },
  now?: number,
): Promise<Record<string, string[]>>;
export function advisoryAffects(
  entry: Advisory,
  base: BaseIdentity,
  platformDigests?: Record<string, string[]>,
): boolean;
export function matchesAdvisoryBase(
  digest: string | undefined,
  base: BaseIdentity,
  platformDigests?: Record<string, string[]>,
): boolean;
export function applicableAdvisories(
  catalog: AdvisoryCatalog | undefined,
  base: BaseIdentity | null,
  knownOnly?: boolean,
  now?: number,
): Advisory[];
export function evaluateAdvisories(
  catalog: AdvisoryCatalog | undefined,
  base: BaseIdentity,
  now?: number,
): { affected: Advisory[]; unresolved: Advisory[] };
export function needsNativeBaseIdentity(base: BaseIdentity): boolean;
export function selectAndPrepareCandidate<T>(
  digests: Iterable<string>,
  prepare: (digest: string) => Promise<T>,
  onFailure: (digest: string, error: unknown) => Promise<void>,
  preferred?: string,
  snapshot?: {
    date: string;
    registry: () => {
      tags(): Promise<string[]>;
      manifest(tag: string): Promise<{ digest: string } | null>;
    };
  },
): Promise<T | null>;
export function decideReplacement(
  source: BaseIdentity | null,
  candidate: BaseIdentity | null,
  checkpoint: AdvisoryCheckpoint | undefined,
  mode?: {
    requireCheckpoint?: boolean;
    reconcileLegacy?: boolean;
    preview?: boolean;
    override?: boolean;
    candidateCanProveFix?: boolean;
    rebuildActiveBase?: boolean;
  },
  now?: number,
): {
  allowed: boolean;
  establishedCoverage: string[];
  requiredCoverage: string[];
  coverage: Advisory[];
  missingCoverage: string[];
  sameBase: boolean;
  unresolved: Advisory[];
  warnings: {
    source: AdvisoryObservation;
    candidate: AdvisoryObservation;
    affectedOnly: Advisory[];
    checkpointUnavailable: boolean;
  };
  reason: string | null;
};
type AdvisoryObservation = {
  affected: Advisory[];
  unresolved: Advisory[];
  fixes: Advisory[];
  identified: boolean;
  nativeIdentityComplete: boolean;
};
export function affectedImageWarning(entries: Advisory[]): {
  message: string;
  advisoryIds: string[];
  cves: string[];
} | null;
export function hasFreshAdvisoryCheckpoint(
  checkpoint?: AdvisoryCheckpoint,
  now?: number,
): boolean;
export function advisoryIsFresh(entry: Advisory, now?: number): boolean;
export function verifyAdvisoryEnvelope(
  contents: string | Buffer,
  directory: string,
  verify: Verify,
  options?: { allowLegacy?: boolean },
): Promise<VerifiedEnvelope>;
export function fetchAdvisoryCatalog(
  options: Reader & {
    previous?: VerifiedCatalog | undefined;
    maxAgeMs: number;
    onHead?: (
      head: { commit: string; tree: string } | null,
    ) => void | Promise<void>;
  },
): Promise<VerifiedCatalog>;
export function confirmAdvisoryHead(
  verified: VerifiedCatalog,
  fetchImpl: Fetch,
  maxAgeMs: number,
): Promise<void>;
export function advisoryHoldDigests(
  catalog?: AdvisoryCatalog | null,
  now?: number,
): string[];
export function readAdvisoryHolds(
  options: Reader & { now?: number },
): Promise<Set<string>>;
