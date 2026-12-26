import type { Registry } from "./ghcr-base-publication.mjs";
import type { BaseIdentity } from "./security-advisories.mjs";

type Platform = { os: string; architecture: string };
type LocalImage = {
  Id: string;
  Os?: string;
  Architecture?: string;
  RepoDigests?: string[];
};
type VerifiedIdentity = {
  index?: string;
  manifest: string | null;
  config: string;
  platform: Platform;
  kind: "index" | "manifest" | "config" | "local-build";
};

export function readLocalBaseMetadata(
  ref: string,
  digests: string[],
  options: { env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<Map<string, Buffer>>;

export function resolveBaseIdentity<Image extends LocalImage>(
  imageId: string | undefined,
  saved: BaseIdentity | undefined,
  platform: Platform,
  options: {
    inspect: (id: string) => Promise<Image>;
    validateLocal?: (image: Image) => void;
    inspectIndex?: (id: string) => Promise<unknown>;
    registry?: Pick<Registry, "manifest">;
    bindings?: Record<string, string[]> | undefined;
    readMetadata?: (
      id: string,
      digests: string[],
      timeoutMs: number,
    ) => Promise<Map<string, Buffer>>;
    metadataTimeoutMs?: number;
    repository?: string;
    requestedDigest?: string;
    resolveMetadata?: boolean;
  },
): Promise<
  BaseIdentity & {
    identity: VerifiedIdentity | null;
    local: Image | null;
    localMissing: boolean;
    buildRef?: string;
  }
>;
