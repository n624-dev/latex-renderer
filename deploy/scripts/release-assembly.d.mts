export const requiredProductionBuildOutputs: readonly string[];

export function validateBuildArtifacts(options: {
  verifiedSource: string;
  buildSource: string;
}): Promise<void>;

export function assembleBuildArtifacts(options: {
  verifiedSource: string;
  buildSource: string;
  assembly: string;
  runCommand: (command: string, args: string[]) => void | Promise<void>;
}): Promise<void>;

export function assertContainedSymlinks(
  root: string,
  directory: string,
  options?: { dependencyLinksOnly?: boolean },
): Promise<void>;

export function assertSealedControlTree(
  root: string,
  expectedUid?: number,
): Promise<void>;
export interface BuildProof {
  archiveSha256: string;
  buildOutputTreeSha256: string;
  signerSha256: string | null;
}
export function recordTrustedBuild(
  root: string,
  proof: BuildProof,
  options?: { replace?: boolean },
): Promise<void>;
export function assertTrustedBuild(
  root: string,
  releaseId: string,
): Promise<BuildProof & { outputTreeSha256: string }>;
export function readTrustedBuildReceipt(
  root: string,
  releaseId: string,
): ReturnType<typeof assertTrustedBuild>;
export function deploymentBuildFormat(
  root: string,
  releaseId: string,
): Promise<"transition" | "receipt">;
