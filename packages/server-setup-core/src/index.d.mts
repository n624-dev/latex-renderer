import type { PsiLimit } from "./psi-limit.mjs";
export type { PsiLimit };
export interface ValidatedProductionProfile {
  authMode: "cloudflare-access" | "oidc" | "password" | "native";
  deploymentMode: "cloudflare" | "standalone";
  publicOrigin: string;
}
export function setupAuditWarning(value: unknown): { audit?: "failed" };
export class ServerSetupSessionError extends Error {
  readonly code: string;
  readonly audit?: "failed";
  /** Sanitized host diagnostic that a frontend may display. */
  readonly detail?: string;
  constructor(code: string, detail?: string, cause?: unknown);
}
interface SetupHostRecovery {
  committed?: boolean;
  awaitingCredentials?: boolean;
  audit?: "recorded" | "failed";
}
export interface ServerSetupSessionHost {
  readonly scope?:
    | "initial-prepared-host"
    | "existing-prepared-host"
    | "ingress-prepared-host";
  current(this: void): unknown | Promise<unknown>;
  settings?(): SetupHostSettings | Promise<SetupHostSettings>;
  preview(
    this: void,
    review: ServerSetupReview,
    preparation?: unknown,
  ): unknown | Promise<unknown>;
  apply(
    this: void,
    envelope: unknown,
    credentials?: ServerInitialCredentials | ServerIngressCredentials,
  ): unknown | Promise<unknown>;
  recover?(this: void): SetupHostRecovery | Promise<SetupHostRecovery>;
  /** Installed hosts restrict Web recovery under the mutation lock. */
  recoverWeb?(this: void): Promise<SetupHostRecovery>;
}
export interface ServerInitialCredentials {
  deploymentUser?: string;
  lanInvitation?: string;
  owner: {
    displayName: string;
    email?: string;
    loginName?: string;
    password?: string;
    subject?: string;
  };
  oidcClientSecret?: string;
  tls?: { certificate: string; privateKey: string };
}
export function validateServerInitialInput(
  review: unknown,
  credentials: unknown,
): ServerInitialCredentials;
export interface ServerIngressCredentials {
  lanInvitation?: string;
  tls?: { certificate: string; privateKey: string };
}
export function validateServerIngressInput(
  review: unknown,
  credentials: unknown,
  options?: { allowInstalledTls?: boolean },
): ServerIngressCredentials;
export interface SetupHostSettings {
  inventory?: {
    environment: string;
    file: string;
    default: ServerSetupSettingValue;
    effective: ServerSetupSettingValue;
    source: string;
    changes: Record<"web" | "cui" | "cli", readonly ServerSetupScope[]>;
    reason: string;
    secret: boolean;
  }[];
  overrides?: Record<string, PsiLimit | null>;
  configuredEnvironment?: string[];
}
export interface ServerSetupSession {
  status(): Promise<{
    phase: string;
    review: ServerSetupReview;
    settings?: SetupHostSettings;
    scope:
      | "existing-prepared-host"
      | "initial-prepared-host"
      | "ingress-prepared-host";
  }>;
  preview(
    input: unknown,
    options?: {
      patch?: boolean;
      preparation?: unknown;
      ingressCredentials?: unknown;
      collectIngressCredentials?: (
        review: ServerSetupReview,
      ) => unknown | Promise<unknown>;
    },
  ): Promise<{
    review: ServerSetupReview;
    readiness: ReturnType<typeof reviewServerSetupReadiness>;
    confirmation: string | null;
  }>;
  apply(
    token: unknown,
    credentials?: unknown,
  ): Promise<{ phase: "complete"; audit?: "failed" }>;
  recover(): Promise<{
    phase: string;
    awaitingCredentials: boolean;
    audit?: "failed";
  }>;
  close(): void;
}
export function createServerSetupSession(
  host: ServerSetupSessionHost,
  options?: { clock?: () => number; lifetimeMs?: number },
): ServerSetupSession;

export interface ServerRuntimeLimits {
  readonly maxUploadBytes: number;
  readonly maxExtractedBytes: number;
  readonly maxFileCount: number;
  readonly maxZipEntries: number;
  readonly maxOutputBytes: number;
  readonly maxOutputFileCount: number;
  readonly maxOutputDirectoryCount: number;
  readonly maxLogBytes: number;
  readonly maxSvgObjects: number;
  readonly maxSvgBytes: number;
  readonly maxSvgTotalBytes: number;
  readonly svgConversionTimeoutSeconds: number;
  readonly maxQueueLength: number;
  readonly maxUserStorageBytes: number;
  readonly minFreeStorageBytes: number;
  readonly jobTimeoutSeconds: number;
  readonly minimumAvailableMemoryBytes: number;
  readonly maximumMemoryBytes: number;
  readonly maximumSwapBytes: number;
  readonly admissionWaitSeconds: number;
}
import type { RendererOutputMode } from "./output-mode.mjs";
export interface ServerRuntimeReview {
  readonly databasePath: string;
  readonly storageRoot: string;
  readonly rendererImage: string;
  readonly outputMode?: RendererOutputMode;
  readonly limits: Readonly<ServerRuntimeLimits>;
}
export const SERVER_RUNTIME_LIMITS: Readonly<
  Record<keyof ServerRuntimeLimits, readonly [string, number, number?, number?]>
>;
export interface ServerSetupReview {
  readonly format: 4;
  readonly deployment: ServerSetupDeploymentReview;
  readonly runtime: Readonly<ServerRuntimeReview>;
  readonly idle?: Readonly<ServerIdleReview>;
  readonly operator?: Readonly<Record<string, number | boolean | "off" | null>>;
  readonly backupSchedule?: "daily" | "every-12-hours" | "weekly";
  readonly backupPreflight?: Readonly<{
    temporaryReserveBytes?: number;
    destinationReserveBytes?: number;
  }>;
}
export function validateServerRuntimeReview(
  input: unknown,
): Readonly<ServerRuntimeReview>;
export function importServerRuntimeReview(
  contents: string,
): Readonly<ServerRuntimeReview>;
export function serverRuntimeReviewEnvironment(
  input: unknown,
): Map<string, string>;
export function validateServerSetupReview(
  input: unknown,
  options?: { previous?: ServerSetupReview },
): Readonly<ServerSetupReview>;
export function importServerSetupReview(
  contents: string,
): Readonly<ServerSetupReview>;
export function serverSetupReviewEnvironment(
  input: unknown,
  options?: { previous?: ServerSetupReview },
): Map<string, string>;

export type ServerIngressReview =
  | Readonly<{
      format: 1;
      mode: "cloudflare";
      publicOrigin: string;
      accessScope: "internet";
      tlsProvider: "cloudflare";
    }>
  | Readonly<{
      format: 1;
      mode: "standalone";
      publicOrigin: string;
      accessScope: "local" | "lan" | "internet";
      tlsProvider: "custom" | "automatic";
      lanHttps?: Readonly<{
        format: 1;
        provider: import("./lan-https.mjs").LanHttpsProvider;
        issuerId: string;
        termsAccepted: boolean;
      }>;
      listenAddress: string;
      allowedNetworks?: readonly string[];
    }>;
export const INGRESS_PROFILE_KEYS: readonly string[];
export function serverIngressFromEnvironment(
  values: ReadonlyMap<string, string>,
): ServerIngressReview | null;
export function validateServerIngressReview(
  input: unknown,
): ServerIngressReview;
/** Ingress keys ONLY. Merge with the matching auth/deployment profile, never replace a full EnvironmentFile. */
export function serverIngressReviewEnvironment(
  input: unknown,
): Map<string, string>;
export function serverIngressContainsAddress(
  network: string,
  address: string,
): boolean;
export function validateServerIngressTls(
  input: unknown,
  certificate: Buffer,
  privateKey: Buffer,
  now?: number,
): Readonly<{
  fingerprint256: string;
  expiresAt: string;
  publicOrigin: string;
}>;
export const SERVER_INGRESS_TLS_PATHS: Readonly<{
  certificate: string;
  privateKey: string;
}>;
export function renderServerIngressNginx(input: unknown): string;
export function renderLanHttpsBackendNginx(
  input: unknown,
  provider: unknown,
): string;
export const LAN_HTTPS_BACKEND_PORT: 3180;
export interface ServerSetupDeploymentReview {
  readonly format: 3;
  readonly authentication: ServerSetupAuthenticationReview;
  readonly ingress: ServerIngressReview | null;
}
export function importServerSetupDeploymentReview(
  contents: string,
): ServerSetupDeploymentReview;
export function validateServerSetupDeploymentReview(
  input: unknown,
): ServerSetupDeploymentReview;
/** Non-secret configuration ONLY, not an installed EnvironmentFile writer. */
export function serverSetupDeploymentReviewEnvironment(
  input: unknown,
): Map<string, string>;

export type BrowserAuthenticationSelection =
  | Readonly<{ backend: "cloudflare-access" }>
  | Readonly<{
      backend: "native";
      passwordEnabled: boolean;
      oidcEnabled: boolean;
      oidcDisplayName?: string;
    }>;

export function accessRequestSetting(
  selection: BrowserAuthenticationSelection,
  read: (key: string) => string | undefined,
): boolean | undefined;
export function browserAuthenticationFromMode(
  mode: unknown,
): BrowserAuthenticationSelection;
export function parseBrowserAuthenticationSelection(
  values: ReadonlyMap<string, string>,
): BrowserAuthenticationSelection;
export function validateBrowserAuthenticationSelection(
  input: unknown,
): BrowserAuthenticationSelection;
export function isBrowserAuthenticationMethodEnabled(
  selection: BrowserAuthenticationSelection,
  method: string,
): boolean;
export interface BrowserAuthenticationRequirements {
  readonly passwordEnabled: boolean;
  readonly oidcEnabled: boolean;
  readonly bootstrapMethod: "password" | "oidc" | "cloudflare-access";
  readonly followUpOidcRegistration: boolean;
}
export function browserAuthenticationRequirements(
  input: unknown,
): Readonly<BrowserAuthenticationRequirements>;
/** Validated non-secret host plan for legacy and format-2 authentication. */
export interface ProductionAuthenticationPlan extends BrowserAuthenticationRequirements {
  readonly deploymentMode: "cloudflare" | "standalone";
  readonly publicOrigin: string;
  readonly authMode: "cloudflare-access" | "password" | "oidc" | "native";
  readonly externalIssuer: string;
}
export function productionAuthenticationPlan(
  values: ReadonlyMap<string, string>,
): Readonly<ProductionAuthenticationPlan>;
/** Legacy format-1 boundary; rejects new keys instead of losing methods. */
export function legacyBrowserAuthenticationMode(
  values: ReadonlyMap<string, string>,
): "cloudflare-access" | "password" | "oidc";

export type ServerSetupAuthentication =
  | Readonly<{ mode: "password" }>
  | Readonly<{
      mode: "oidc";
      issuer: string;
      clientId: string;
      allowedAlgorithms: readonly string[];
    }>
  | Readonly<{
      mode: "cloudflare-access";
      issuer: string;
      adminAudience: string;
      remoteMcpAudience: string;
    }>;

/** Transitional model of existing production profiles, not a completed wizard. */
export interface ServerSetupProfile {
  readonly format: 1;
  readonly deployment: Readonly<{
    mode: "cloudflare" | "standalone";
    publicOrigin: string;
    rendererPublicUrl: string;
    adminApiUrl?: string;
  }>;
  readonly authentication: ServerSetupAuthentication;
}

export function parseEnvironmentFile(contents: string): Map<string, string>;
export function validateProfileValues(
  values: ReadonlyMap<string, string>,
): ValidatedProductionProfile;
export function importServerSetupProfile(contents: string): ServerSetupProfile;
export function validateServerSetupProfile(input: unknown): ServerSetupProfile;
/** Returns only profile keys; never replace a full renderer.env with this map. */
export function serverSetupProfileEnvironment(
  input: unknown,
): Map<string, string>;

export type ServerSetupAuthenticationReviewMethod =
  | Readonly<{
      backend: "cloudflare-access";
      accessRequestsEnabled?: boolean;
      issuer: string;
      adminAudience: string;
      remoteMcpAudience: string;
    }>
  | Readonly<{
      backend: "native";
      passwordEnabled: true;
      oidcEnabled: false;
    }>
  | Readonly<{
      backend: "native";
      passwordEnabled: boolean;
      oidcEnabled: true;
      oidc: Readonly<{
        issuer: string;
        clientId: string;
        allowedAlgorithms: readonly string[];
        requestsEnabled?: boolean;
        displayName?: string;
      }>;
    }>;

/** Format 2 preserves all configured authentication methods. */
export interface ServerSetupAuthenticationReview {
  readonly format: 2;
  readonly deployment: ServerSetupProfile["deployment"];
  readonly authentication: ServerSetupAuthenticationReviewMethod;
}
export function importServerSetupAuthenticationReview(
  contents: string,
): ServerSetupAuthenticationReview;
/** Explicit conversion of validated format-1 JSON; no installed file writes. */
export function migrateServerSetupAuthenticationReview(
  input: unknown,
): ServerSetupAuthenticationReview;
export function validateServerSetupAuthenticationReview(
  input: unknown,
): ServerSetupAuthenticationReview;
/** Non-secret profile keys only; never replace a complete EnvironmentFile. */
export function serverSetupAuthenticationReviewEnvironment(
  input: unknown,
): Map<string, string>;
export function serverSetupInitialOwnerPlan(input: unknown): Readonly<{
  bootstrapMethod: "password" | "oidc" | "cloudflare-access";
  followUpOidcRegistration: boolean;
}>;
export interface ServerOidcMetadata {
  readonly issuer: string;
  readonly authorization_endpoint: string;
  readonly token_endpoint: string;
  readonly jwks_uri: string;
}
export interface ServerOidcDiscoveryOptions {
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}
export function serverOidcDiscoveryUrl(issuer: string): string;
export function validateServerOidcMetadata(
  issuer: string,
  input: unknown,
): Readonly<ServerOidcMetadata>;
/** Why discovery failed: the `kind` of the error that
 * `discoverServerOidcProvider` rejects with. It carries no provider detail. */
export type ServerOidcDiscoveryFailureKind =
  | "transport"
  | "timeout"
  | "status_5xx"
  | "status_408"
  | "status_429"
  | "status_other"
  | "body"
  | "misconfigured";
export function discoverServerOidcProvider(
  issuer: string,
  options?: ServerOidcDiscoveryOptions,
): Promise<Readonly<ServerOidcMetadata>>;
/** Whether a failed fetch refused a redirect it was told not to follow. */
export function serverOidcRedirectRefused(error: unknown): boolean;
export interface ServerSetupReadiness {
  readonly format: 1;
  readonly review: ServerSetupDeploymentReview | ServerSetupReview;
  readonly initialOwner: Readonly<{
    bootstrapMethod: "password" | "oidc" | "cloudflare-access";
    followUpOidcRegistration: boolean;
  }>;
  readonly requiredCredentialFiles: readonly Readonly<{
    id: string;
    path: string;
  }>[];
  readonly oidcDiscoveryRequired: boolean;
  readonly ingressStatus: "unreviewed" | "reviewed";
  readonly readyForApply: false;
}
export function reviewServerSetupReadiness(
  input: unknown,
  options?: { previous?: ServerSetupReview },
): Readonly<ServerSetupReadiness>;
export function checkServerSetupOidc(
  input: unknown,
  options?: ServerOidcDiscoveryOptions & { previous?: ServerSetupReview },
): Promise<
  Readonly<
    | { status: "not-required"; metadata: null }
    | { status: "checked"; metadata: Readonly<ServerOidcMetadata> }
  >
>;
export {
  normalizeLanHttpsDomain,
  lanHttpsHostname,
  LAN_HTTPS_COMMON,
  lanHttpsInterfaceChoices,
  lanHttpsAddress,
  lanHttpsOrigin,
  validateLanHttpsServerOrigin,
  validateLanHttpsProvider,
  LAN_HTTPS_AUTHORITY_DEFAULTS,
  validateLanHttpsAuthorityPolicy,
} from "./lan-https.mjs";
export type {
  LanHttpsProvider,
  LanHttpsAuthorityLimits,
  LanHttpsAuthorityPolicy,
} from "./lan-https.mjs";
export interface ServerIdleReview {
  httpEnabled: boolean;
  httpTimeoutSeconds: number;
  workerEnabled: boolean;
  workerTimeoutSeconds: number;
  managerTimeoutSeconds: number;
  runtimeMode: "classic" | "compact";
}
export const SERVER_IDLE_DEFAULTS: Readonly<ServerIdleReview>;
export const SERVER_IDLE_SETTINGS: Readonly<
  Record<keyof ServerIdleReview, readonly [string, string]>
>;
export function importServerIdleReview(
  contents: string,
): Readonly<ServerIdleReview>;
export function validateServerIdleReview(
  input: unknown,
  hostEnvironment?: NodeJS.ProcessEnv,
): Readonly<ServerIdleReview>;
export function serverIdleReviewEnvironment(
  input: unknown,
  contents?: string,
): Map<string, string>;
export function serverIdleChanged(before: string, after: string): boolean;
export function sameServerSetupReview(
  before: unknown,
  after: unknown,
  options?: { snapshots?: boolean },
): boolean;
export function initialServerSetupDefaults(
  rendererImage?: string,
): Readonly<ServerSetupReview>;
export type ServerSetupScope = "initial" | "existing" | "ingress";
export interface ServerSetupSettingSchema {
  readonly type: "string" | "integer" | "boolean" | "string[]" | "percent";
  readonly scopes: readonly ServerSetupScope[];
  readonly environment?: string;
  readonly default?: string | number | boolean | readonly string[] | null;
  readonly description?: string;
  readonly values?: readonly string[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly multipleOf?: number;
  readonly unit?: string;
  readonly allowUnset?: boolean;
}
export type ServerSetupSettingValue = Exclude<
  ServerSetupSettingSchema["default"],
  undefined
> | null;
export const SERVER_SETUP_SETTINGS: Readonly<
  Record<string, ServerSetupSettingSchema>
>;
export function patchServerSetupReview(
  base: ServerSetupReview,
  patch: Readonly<Record<string, ServerSetupSettingValue>>,
  scope: ServerSetupScope,
  options?: { preserveOmittedIdle?: boolean },
): Readonly<ServerSetupReview>;
export function setupSettingsPatch(
  input: unknown,
): Record<string, ServerSetupSettingValue>;
export function setupSettingsValues(
  review: ServerSetupReview,
): Record<string, ServerSetupSettingValue>;
export function setupSettingsView(
  review: ServerSetupReview,
  overrides?: Readonly<Record<string, PsiLimit | null>>,
  configuredEnvironment?: readonly string[],
): (ServerSetupSettingSchema & {
  name: string;
  host: ServerSetupSettingValue;
  override: PsiLimit | null;
  effective: ServerSetupSettingValue;
  hostConfigured?: boolean;
})[];
export function setupSettingsDiff(
  base: ServerSetupReview | null | undefined,
  candidate: ServerSetupReview,
  overrides?: Readonly<Record<string, PsiLimit | null>>,
): {
  name: string;
  before: ServerSetupSettingValue;
  after: ServerSetupSettingValue;
  effective: ServerSetupSettingValue;
  shadowed: boolean;
  retentionReduced?: true;
}[];
export function validateServerOidcClientSecret(input: unknown): string;

export interface SetupOwnerRequest {
  ownerId: string;
  method: "password" | "oidc" | "cloudflare-access";
  secretOnly: boolean;
  loginName?: string;
  password?: string;
  subject?: string;
  oidcClientSecret?: string;
}
export function validateSetupOwnerRequest(request: unknown): SetupOwnerRequest;
