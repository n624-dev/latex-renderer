import type { collectCveRecords } from "./cvelist-v5.mjs";
import type { compareTexUpstream } from "./tex-upstream.mjs";

type Comparison = ReturnType<typeof compareTexUpstream>;
type Engine = Comparison["engines"][number];
type Batch = Awaited<ReturnType<typeof collectCveRecords>>;
type Reference = { id: string; productIndex: number };

export function isTexEngineProduct(product: string): boolean;

export function matchTexEngineCves(
  comparison: Comparison,
  batch: Batch,
): Pick<Comparison, "architecture" | "imageId" | "manifestDigest"> & {
  batch: Batch;
  binaries: {
    binary: string;
    aliases: Engine[];
    findings: (Reference & {
      evidence: "explicit" | "ambiguous" | "unknown-version" | "product-only";
      exactRows: number[];
    })[];
  }[];
  unresolved: Engine[];
  unmatched: Reference[];
};
