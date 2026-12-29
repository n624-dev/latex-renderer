import type { VerifiedTexMetadata } from "./tex-upstream.mjs";

type DatabaseInput = {
  expectedRelease: number;
  publicKey: Uint8Array;
  signature: Uint8Array;
  checksum: Uint8Array;
  database: Uint8Array;
};
type Metadata = {
  primaryFingerprint: string;
  signerFingerprint: string;
  databaseSha512: string;
  release: number;
  packages: { name: string; revision: string }[];
};

type Platform = Pick<VerifiedTexMetadata, "architecture">;
export function verifyTexUpstream(
  input: DatabaseInput & Platform,
): Metadata & Platform;
export function verifyTexDatabase(input: DatabaseInput): {
  signedAt: string;
  metadata: Metadata;
};
export function texLiveKeyUrl(): string;
export const texLiveLimits: Readonly<
  Record<Exclude<keyof DatabaseInput, "expectedRelease">, number>
>;
