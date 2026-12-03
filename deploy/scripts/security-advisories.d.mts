export interface Advisory {
  id: string;
  cves: string[];
  affected:
    | { digests: string[]; snapshotRange?: never }
    | { digests?: never; snapshotRange: { from: string; through: string } };
  fixedDigest: string;
  publishedAt: string;
  expiresAt: string;
  supersedes?: string[];
  withdrawsAffectedScope?: string[];
}
export type AdvisoryCatalog = {
  advisories: Advisory[];
  publishedAt: string;
} & ({ version: 1 } | { version: 2; sourceCommit: string });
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
): Advisory[];
export function advisoryAffects(
  entry: Advisory,
  base: { digest: string; snapshotDate?: string | null },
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
