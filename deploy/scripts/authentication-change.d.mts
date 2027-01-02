import type {
  ProductionAuthenticationPlan,
  ServerSetupAuthenticationReview,
  ServerSetupReview,
} from "../../packages/server-setup-core/src/index.mjs";
export const authenticationUnits: readonly [
  "latex-renderer-admin-api.service",
  "latex-renderer-remote-mcp.service",
];
export const serverSetupUnits: readonly string[];
export const setupSockets: readonly string[];
export function serverSetupChangeUnits(
  before: string,
  after: string,
): readonly string[];
export function serverSetupConsumerUnits(contents: string): readonly string[];
export interface ServerSetupChangeEnvelope {
  readonly format: 2;
  readonly baseSha256: string;
  readonly candidateSha256: string;
  readonly review: ServerSetupReview;
}
export function serverSetupChangeReview(
  contents: string,
  input: unknown,
): {
  envelope: Readonly<ServerSetupChangeEnvelope>;
  after: string;
  unchanged: boolean;
};
export function authenticationEnvironmentHash(contents: string): string;
type OidcProvider = { issuer: string; clientId: string };
export function sameOidcProvider(
  previous?: OidcProvider,
  target?: OidcProvider,
): boolean;
export function oidcSecretBinding(
  provider: OidcProvider,
  secret: string,
): string;
export function needsOidcSecret(
  previous: OidcProvider | undefined,
  target: OidcProvider | undefined,
  secret: string | null,
  binding?: string | null,
): boolean;
export function requireInactiveOidcSwitch(
  previous?: OidcProvider,
  target?: OidcProvider,
): void;
export function requireManagedOidcSecretSlot(
  store: AuthenticationChangeStore,
  contents: string,
): void;
export function ownerPreparationFailure(
  outcome: "committed" | "indeterminate",
  cause: unknown,
): Error;
export interface AuthenticationChangeEnvelope {
  format: 1;
  baseSha256: string;
  candidateSha256: string;
  review: ServerSetupAuthenticationReview;
}
export function authenticationChangeReview(
  contents: string,
  input: unknown,
): {
  envelope: Readonly<AuthenticationChangeEnvelope>;
  after: string;
};
interface OwnerConsumerState {
  active: boolean;
  enabled: string;
}
interface OidcGeneration {
  id: string;
  binding: string;
  activatedAt: string;
  confirmation: {
    generationId: string;
    at: string;
    policy: ServerSetupAuthenticationReview;
    policySha256: string;
  } | null;
}
interface OwnerUnitStatus extends OwnerConsumerState {
  failed?: boolean;
  stopped?: boolean;
}
export interface AuthenticationJournal {
  format: 1 | 2 | 3 | 4 | 5;
  offline?: true;
  phase: "pending" | "committed" | "restoring-activation";
  openSockets?: string[];
  consumerStates?: Record<string, OwnerConsumerState>;
  bootId?: string;
  secretBefore?: string | null;
  secretAfter?: string;
  secretBindingBefore?: string | null;
  secretBindingAfter?: string;
  retainedReturn?: string;
  policyReturn?: {
    environmentSha256: string;
    candidateSha256: string;
    credentialsSha256: string;
    recordSha256: string;
  };
  returnChange?: {
    credentials: {
      pepperSha256?: string;
      oidc?: { binding: string; bound: boolean };
    };
    generation: OidcGeneration | null;
    retained: {
      secret: string;
      generation: OidcGeneration;
      since: string;
    } | null;
    replacesSha256: string | null;
    recordSha256: string;
  };
  before: string;
  after: string;
}
export interface DiscardJournal {
  format: 6;
  phase: "committed";
  replacesSha256: string;
  recordSha256: string | null;
  consumerStates?: never;
  bootId?: never;
  returnChange?: never;
  policyReturn?: never;
  retainedReturn?: never;
}
export function oidcRetentionStatus(store: AuthenticationChangeStore): Promise<{
  present: boolean;
  since: string | null;
  currentConfirmed: boolean;
}>;
export interface OidcConfirmationPrompts {
  waitForSignIn(): Promise<void>;
  approve(review: symbol): Promise<symbol | null>;
}
interface OidcReviewHost {
  databasePath: string;
  uid: number;
  readHost(): Promise<string>;
  readSlot?(): Promise<string>;
}
export function confirmOidcGeneration(
  store: AuthenticationChangeStore,
  ownerId: string,
  prompts: OidcConfirmationPrompts,
  host: OidcReviewHost,
): Promise<boolean>;
export function verifyRetainedOidc(
  store: AuthenticationChangeStore,
  recordSha256: string,
  ownerId: string,
  host: OidcReviewHost,
  interact: (
    authorizationUrl: string,
    signal: AbortSignal,
    review: { state: string; issuer: string; remainingMs(): number },
  ) => Promise<{ code: string; state: string; stateCookie: string }>,
): Promise<symbol>;
export function consumeRetainedOidc(
  store: AuthenticationChangeStore,
  recordSha256: string,
  ownerId: string,
  proof: symbol,
): Promise<void>;
export interface AuthenticationReturnReview {
  readonly kind: "policy" | "retained-secret";
  readonly authMode: ProductionAuthenticationPlan["authMode"];
}
export interface AuthenticationReturnOidc {
  ownerId: string;
  interact: Parameters<typeof verifyRetainedOidc>[4];
}
export function planAuthenticationReturn(
  store: AuthenticationChangeStore,
  host: OidcReviewHost,
  oidc?: AuthenticationReturnOidc | (() => Promise<AuthenticationReturnOidc>),
  policyOnly?: boolean,
): Promise<AuthenticationReturnReview>;
export function applyAuthenticationReturn(
  store: AuthenticationChangeStore,
  host: AuthenticationChangeHost,
  review: AuthenticationReturnReview,
  approve: (
    review: AuthenticationReturnReview,
  ) => Promise<AuthenticationReturnReview | null>,
): Promise<boolean>;
export function planRetainedOidcReturn(
  store: AuthenticationChangeStore,
  host: OidcReviewHost,
  oidc: NonNullable<Parameters<typeof planAuthenticationReturn>[2]>,
): Promise<AuthenticationReturnReview>;
export const applyRetainedOidcReturn: typeof applyAuthenticationReturn;
export function consumeAuthenticationReturnReview(
  store: AuthenticationChangeStore,
  review: AuthenticationReturnReview,
): Promise<void>;
export function discardRetainedOidc(
  store: AuthenticationChangeStore,
): Promise<void>;
export function discardRetainedOidc(
  store: AuthenticationChangeStore,
  approve: (since: string) => Promise<boolean>,
): Promise<"unchanged" | "discarded" | "cancelled">;
export function completeAuthenticationReturn(
  store: AuthenticationChangeStore,
  usedRecordSha256: string,
): Promise<void>;
export class AuthenticationChangeStore {
  constructor(
    environmentPath: string,
    root: string,
    uid?: number,
    gid?: number,
  );
  environmentPath: string;
  root: string;
  uid: number;
  gid: number;
  initialize(): Promise<void>;
  read(
    path: string,
    mode: number,
    gid: number,
    maximum?: number,
    minimum?: number,
  ): Promise<string>;
  environment(): Promise<string>;
  passwordPepperHash(contents: string): Promise<string>;
  readReturn(): Promise<string | null>;
  returnHash(): Promise<string | null>;
  saveReturn(
    contents: string | null,
    beforeRename: () => Promise<void>,
  ): Promise<void>;
  oidcSecret(): Promise<string | null>;
  replaceOidcSecret(
    value: string | null,
    beforeRename?: () => Promise<void>,
  ): Promise<void>;
  oidcSecretBinding(): Promise<string | null>;
  replaceOidcSecretBinding(
    value: string | null,
    beforeRename?: () => Promise<void>,
  ): Promise<void>;
  clearOidcTemporaries(): Promise<void>;
  journal(): Promise<AuthenticationJournal | DiscardJournal | null>;
  sync(path: string): Promise<void>;
  saveJournal(
    journal: AuthenticationJournal | DiscardJournal,
    beforeRename?: () => Promise<void>,
  ): Promise<void>;
  replaceEnvironment(
    contents: string,
    beforeRename?: () => Promise<void>,
  ): Promise<void>;
  clear(): Promise<void>;
}
export interface ExistingActivation {
  run: AuthenticationChangeHost["run"];
  prepareServices: NonNullable<AuthenticationChangeHost["prepareServices"]>;
  openSockets(): string[];
  restoreWorkerSocket(sockets: readonly string[]): void;
}
export interface AuthenticationChangeHost {
  existingActivation?(
    units: readonly string[],
    contents: string,
  ): ExistingActivation;
  refreshTimers?: ReturnType<
    typeof import("./http-services.mjs").refreshTimerGuard
  >;
  prepareBackupSchedule?(contents: string): Promise<void>;
  prepareServices?(
    this: void,
    units: readonly string[],
    contents: string,
    beforeStart?: boolean,
  ): void | Promise<void>;
  activateEngine?(
    this: void,
    units: string[],
    contents: string,
  ): unknown | Promise<unknown>;
  finishServices?(
    this: void,
    units: readonly string[],
    contents: string,
  ): void | Promise<void>;
  queueRecoveryActivation?(this: void): void | Promise<void>;
  operational?(this: void, unit: string): boolean | Promise<boolean>;
  verifyActivation?(
    this: void,
    units: readonly string[],
    contents: string,
  ): void | Promise<void>;
  ownerUnitStatus?(
    this: void,
    unit: string,
  ): OwnerUnitStatus | null | Promise<OwnerUnitStatus | null>;
  reloadUnits?(): void | Promise<void>;
  runOwnerUnit?(
    this: void,
    action: string,
    unit: string,
  ): unknown | Promise<unknown>;
  ownerHealth?(
    this: void,
    contents: string,
    units: readonly string[],
  ): void | Promise<void>;
  active(this: void, unit: string): boolean | Promise<boolean>;
  run(this: void, action: string, unit: string): void | Promise<void>;
  health(this: void, contents: string): void | Promise<void>;
  requireOwner(this: void, contents: string): void | Promise<void>;
  /** Required for either return, including on the authentication-only host. */
  requireRecoveryOrdering?(
    this: void,
    units: readonly string[],
  ): void | Promise<void>;
  preflight(
    this: void,
    contents: string,
    units: readonly string[],
    options?: { relayOnly?: boolean },
  ): void | Promise<void>;
}
export function recoverAuthenticationChange(
  store: AuthenticationChangeStore,
  host: AuthenticationChangeHost,
  beforeStart?: boolean,
  activationOnly?: boolean,
): Promise<boolean>;
export function applyAuthenticationChange(
  store: AuthenticationChangeStore,
  host: AuthenticationChangeHost,
  envelope: unknown,
): Promise<ProductionAuthenticationPlan>;
export function applyServerSetupChange(
  store: AuthenticationChangeStore,
  host: AuthenticationChangeHost,
  envelope: unknown,
): Promise<ServerSetupReview>;
export function applyOwnerPreparation(
  store: AuthenticationChangeStore,
  host: AuthenticationChangeHost,
  plan: {
    before: string;
    secretBefore: string | null;
    secretAfter?: string;
    secretBindingBefore?: string | null;
    secretBindingAfter?: string;
  },
  provision: () => Promise<void | "committed">,
): Promise<void>;
