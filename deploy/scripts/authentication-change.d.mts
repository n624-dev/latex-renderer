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
  before: string;
  after: string;
}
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
  oidcSecret(): Promise<string | null>;
  replaceOidcSecret(value: string | null): Promise<void>;
  oidcSecretBinding(): Promise<string | null>;
  replaceOidcSecretBinding(value: string | null): Promise<void>;
  journal(): Promise<AuthenticationJournal | null>;
  sync(path: string): Promise<void>;
  saveJournal(journal: AuthenticationJournal): Promise<void>;
  replaceEnvironment(contents: string): Promise<void>;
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
