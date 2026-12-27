import type {
  ImageConfig,
  Manifest,
  RegistryClient,
} from "../scripts/ghcr-base-publication.mjs";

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
): Promise<{
  platforms: (PublishedPlatform & { layers: Layer[] })[];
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
): Promise<{ groups: ScanGroup[]; notScanned: NotScanned[] }>;
export function recordScan(
  result: { groups: ScanGroup[]; notScanned?: NotScanned[] },
  options: { databaseUpdatedAt: string; output: string; summary: string },
): Promise<void>;
