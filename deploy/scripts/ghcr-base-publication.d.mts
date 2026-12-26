export type Architecture = "amd64" | "arm64";
export interface Descriptor {
  mediaType: string;
  digest: string;
  size: number;
  platform?: { os: string; architecture: string; variant?: string };
}
export interface Manifest {
  schemaVersion: number;
  mediaType: string;
  manifests?: Descriptor[];
  config?: { digest: string };
}
export interface ImageConfig {
  os: string;
  architecture: string;
  config: { Labels?: Record<string, string> };
}
export interface Identity {
  date: string;
  installer: string;
  canonical: string;
  commit: string;
  runId: string;
  attempt: string;
}
export interface Receipt extends Identity {
  schema: number;
  validated: boolean;
  architecture: Architecture;
  imageId: string;
  manifest: Descriptor;
}
export interface Registry {
  manifest(reference: string): Promise<{
    manifest: Manifest;
    digest: string;
    bytes: string;
    size: number;
  } | null>;
  config(digest: string): Promise<ImageConfig>;
  put(tag: string, bytes: string): Promise<void>;
}
export interface PeriodPins {
  read(tag: string): Promise<string | null>;
  claim(tag: string, digest: string): Promise<string>;
}
export function periodPinStore(options: {
  token?: string;
  commit?: string;
  fetchImpl?: typeof fetch;
}): PeriodPins;
export interface BaseBindingArchive {
  read(digest: string): Promise<string[] | null>;
  save(
    manifestBytes: string,
    registry: Pick<Registry, "manifest">,
  ): Promise<void>;
}
export function baseBindingArchive(options?: {
  readHistorical?: (digest: string) => string | null | Promise<string | null>;
  token?: string;
  commit?: string;
  fetchImpl?: typeof fetch;
}): BaseBindingArchive;
export const baseRepository: string;
export const advisoryKeepTagPattern: RegExp;
export const releasedAdvisoryIndex: string;
export const releasedAdvisoryDigest: string;
export function basePlatforms(
  manifest: unknown,
): Record<Architecture, Descriptor>;
export function baseDigestIdentities(
  digest: string,
  registry: Pick<Registry, "manifest">,
): Promise<string[]>;
export function nativeBaseIdentities(
  digest: string,
  arch: Architecture,
  registry: Pick<Registry, "manifest">,
  options?: { local?: boolean },
): Promise<{ index?: string; manifest: string; config: string }>;
export function registryClient(options?: {
  fetchImpl?: typeof fetch;
  repository?: string;
  actor?: string;
  token?: string;
}): Registry;
export function planBase(
  date: string,
  registry?: Registry,
): Promise<{
  mode: "create" | "reuse" | "legacy";
  digest: string;
  architectures: Architecture[];
  manifests: Partial<Record<Architecture, Descriptor>>;
}>;
export function verifyBaseConfig(
  config: ImageConfig,
  arch: string,
  expected: Pick<Identity, "canonical" | "installer">,
): void;
export function publicationIndex(records: unknown, expected: Identity): string;
export function publishBase(
  records: Receipt[],
  expected: Identity,
  registry?: Registry,
  archive?: BaseBindingArchive,
): Promise<string>;
export function promoteBase(
  digest: string,
  date: string,
  registry: Registry,
  pins: PeriodPins,
  pause?: (delay: number) => Promise<unknown>,
  now?: () => Date,
): Promise<void>;
export function stageBase(
  base: string,
  arch: Architecture,
  expected: Identity,
  existingDigest: string,
  registry: Registry,
  options?: {
    run?: (
      program: string,
      args: string[],
      options?: Record<string, unknown>,
    ) => string;
    temporaryRoot?: string;
    transferDirectory?: string;
    space?: (path: string) => Promise<{ bavail: number; bsize: number }>;
  },
): Promise<Receipt>;
export function uploadBase(
  layout: string,
  record: Receipt,
  arch: Architecture,
  expected: Identity,
  registry: Registry,
  run?: (
    program: string,
    args: string[],
    options?: Record<string, unknown>,
  ) => void,
): Promise<void>;
export function nativeBaseDigest(
  arch: Architecture,
  registry?: Registry,
): Promise<string>;

export function verifyPeriodTag(
  tag: string,
  registry: Registry,
  pins: ReturnType<typeof periodPinStore>,
  inventoryDigest: string,
): Promise<void>;
