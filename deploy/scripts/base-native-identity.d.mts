import type { Registry } from "./ghcr-base-publication.mjs";
import type { AdvisoryCatalog, BaseIdentity } from "./security-advisories.mjs";

export function nativeManifestFromDocker(
  info: unknown, ref: string, indexDigest: string, arch: string,
): string | null;

export function readLocalBaseMetadata(
  ref: string, digests: string[], options: { env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<Map<string, Buffer>>;

export function resolveBaseNativeIdentity(
  base: BaseIdentity & { os?: string | undefined; architecture?: string | undefined; localMissing?: boolean },
  options: {
    catalog?: AdvisoryCatalog | undefined;
    arch: string;
    registry: Pick<Registry, "manifest">;
    inspectManifest?: (ref: string, indexDigest: string, arch: string) => Promise<string | null>;
    readMetadata?: (ref: string, digests: string[], timeoutMs: number) => Promise<Map<string, Buffer>>;
    metadataTimeoutMs: number;
  },
): Promise<void>;
