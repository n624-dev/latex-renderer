export function systemFinding(finding: unknown): boolean;
export function staleReadingMessage(
  status: object,
): "resourceQueuedStale" | "resourceStale";
export function idleMeasurement(status: object): boolean;
export const pressureLimitMessages: Readonly<
  Partial<Record<string, "memoryPsiLimit" | "ioPsiLimit">>
>;
export type ResourceFindingMessage =
  | "resourceStartMemoryExceedsHost"
  | "resourceStartMemoryExceedsCgroup"
  | "resourceRenderMemoryExceedsHost"
  | "resourceStartMemoryBelowRenderLimit"
  | "resourceSwapMissing"
  | "resourceFreeStorageExceedsCapacity"
  | "memoryPsiLimit"
  | "ioPsiLimit"
  | "psiLimitRisk";
export function resourceFindingText(
  finding: { code: string; requiredBytes?: number; totalBytes?: number },
  text: (key: ResourceFindingMessage) => string,
): string;
