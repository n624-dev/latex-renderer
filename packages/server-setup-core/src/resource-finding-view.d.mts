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
