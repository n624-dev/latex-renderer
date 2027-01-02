import type { BaseTexInventory, NativeReceipt } from "./base-tex-inventory.mjs";

type Fix = { issue: string; revision: string; reference: string };
export function reviewedTexFixes(): readonly (Fix & { name: string })[];
export function validTexFix(fix: unknown): fix is Fix;
type Package = { name: string; revision: string | null };
export interface VerifiedTexMetadata {
  architecture: BaseTexInventory["architecture"];
  packages: readonly (Package & { fixes?: readonly Fix[] })[];
}

export function compareTexUpstream(
  receipt: NativeReceipt,
  inventory: BaseTexInventory,
  upstream: VerifiedTexMetadata | null,
): Omit<BaseTexInventory, "engines" | "packages"> & {
  upstreamAvailable: boolean;
  engines: (BaseTexInventory["engines"][number] & {
    mapping:
      | "mapped"
      | "missing-binary"
      | "missing-owner"
      | "ambiguous-owner"
      | "unmapped";
    product: string | null;
    versionStatus: "known" | "missing" | "unknown" | "ambiguous";
  })[];
  packages:
    | (Package & {
        upstreamRevision: string | null;
        comparison:
          "missing" | "ambiguous" | "unknown" | "same" | "newer" | "older";
        fixEvidence: "missing" | "unconfirmed" | "explicit";
        fixes: Fix[];
      })[]
    | null;
};
