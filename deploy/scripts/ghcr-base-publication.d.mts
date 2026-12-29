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
  layers?: Descriptor[];
}
export interface ImageConfig {
  os: string;
  architecture: string;
  config: { Labels?: Record<string, string> };
  history?: { created_by?: string; empty_layer?: boolean }[];
}
export interface Identity {
  date: string;
  installer: string;
  canonical: string;
  commit: string;
  runId: string;
  attempt: string;
  tag?: string;
  inputs?: string;
}
export interface Receipt extends Identity {
  schema: number;
  validated: boolean;
  architecture: Architecture;
  imageId: string;
  manifest: Descriptor;
}
export function publicationIdentity(expected: Identity): Identity;
export function validateBaseReceipt(
  record: unknown,
  pin: Partial<Identity>,
): Descriptor;
export const maxReceiptBytes: number;
export function readReceipt(
  directory: string,
  arch: Architecture,
): Promise<Receipt>;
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
export interface RegistryClient extends Registry {
  layer(digest: string): Promise<ReadableStream<Uint8Array>>;
  tags(): Promise<string[]>;
}
export interface PeriodPins {
  read(tag: string): Promise<string | null>;
  claim(tag: string, digest: string): Promise<string>;
}
export interface PublicationPins extends PeriodPins {
  claimNew(tag: string, digest: string): Promise<string>;
}
type BasePins = PeriodPins & Partial<Pick<PublicationPins, "claimNew">>;
export class InvalidPublicationPin extends Error {}
export function publicationPinReaders(options?: {
  token?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  signal?: AbortSignal;
}): Record<"daily" | "revision" | "period", Pick<PeriodPins, "read">>;
export function periodPinStore(options: {
  token?: string;
  commit?: string;
  fetchImpl?: typeof fetch;
}): PeriodPins;
export function revisionPinStore(options: {
  token?: string;
  commit?: string;
  fetchImpl?: typeof fetch;
}): PublicationPins;
export function requireCurrentMain(options: {
  token?: string;
  commit: string;
  fetchImpl?: typeof fetch;
}): Promise<void>;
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
}): BaseBindingArchive & {
  readIndex(digest: string): Promise<{
    bytes: string;
    platforms: Record<
      Architecture,
      {
        bytes: string;
        manifestDigest: string;
        configDigest: string;
      }
    >;
  } | null>;
};
export const baseRepository: string;
export const baseInputsLabel: string;
export function parseBaseTag(value: unknown): {
  date: string;
  revision: number;
};
export function isBaseRevisionTag(value: unknown): boolean;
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
}): RegistryClient;
export function planBase(
  date: string,
  registry?: Registry,
  // The revision pins are needed as soon as build inputs are compared.
  options?:
    | { inputs?: undefined }
    | {
        inputs: string;
        requireLabeledInputs?: boolean;
        pins: Pick<PeriodPins, "read"> & { daily?: Pick<PeriodPins, "read"> };
        authorizeRevision?: () => Promise<void>;
      },
): Promise<{
  tag: string;
  inputs?: string;
  mode: "create" | "reuse" | "legacy";
  digest: string;
  architectures: Architecture[];
  manifests: Partial<Record<Architecture, Descriptor>>;
}>;
export function verifyBaseConfig(
  config: ImageConfig,
  arch: string,
  expected: Pick<Identity, "canonical" | "installer" | "inputs">,
): void;
export function publicationIndex(records: unknown, expected: Identity): string;
export const texInventoryPrefix: "jp.n624.latex-renderer.tex-inventory.v1.";
interface ValidatedChild {
  readonly bytes: string;
  readonly manifestDigest: string;
  readonly configDigest: string;
  readonly receipt: Uint8Array | undefined;
}
export interface TexInventoryAssembly {
  trustedTexAnnotations: (
    bytes: string,
    children: Readonly<Record<Architecture, ValidatedChild>>,
  ) => Promise<
    | Partial<Record<`${typeof texInventoryPrefix}${Architecture}`, string>>
    | undefined
  >;
}
export interface PublicationServices {
  registry: Registry;
  archive: BaseBindingArchive;
  pins: PublicationPins & { daily: PublicationPins };
}
export function publishReceipts(
  directory: string,
  env: NodeJS.ProcessEnv,
  services?: PublicationServices,
  assembly?: TexInventoryAssembly,
): Promise<void>;
export function publicationFailed(error: Error): void;
export function publishBase(
  records: Receipt[],
  expected: Identity,
  registry?: Registry,
  archive?: BaseBindingArchive,
  pins?: BasePins & { daily?: BasePins },
  options?: TexInventoryAssembly,
): Promise<string>;
export function promoteBase(
  digest: string,
  published: string,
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
