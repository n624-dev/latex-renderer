import type { RuntimeBuildProof } from "./runtime-image-identity.mjs";
export function verifyBuilderImage(
  info: unknown,
  proof: RuntimeBuildProof,
  id: string,
): void;
export function activeRuntimeBuilder(
  current: unknown,
): "manager" | "worker" | "unknown";
