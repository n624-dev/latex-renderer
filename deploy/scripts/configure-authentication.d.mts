import type { DatabaseSync } from "node:sqlite";
import type { ProductionAuthenticationPlan } from "../../packages/server-setup-core/src/index.mjs";
import type {
  AuthenticationChangeHost,
  ExistingActivation,
  AuthenticationChangeStore,
  AuthenticationJournal,
  DiscardJournal,
} from "./authentication-change.mjs";
export function existingSettingsActivation(
  units: readonly string[],
  contents: string,
  services: { source: string; run: (...args: string[]) => string },
  prepareOutput?: (env: Record<string, string>) => void,
): ExistingActivation;
export function createAuthenticationChangeHost(setupOperation?: boolean): {
  store: AuthenticationChangeStore;
  host: AuthenticationChangeHost;
  gid: number;
};
export function authenticationFailureDiagnostic(phase: unknown): string;
export function authenticationChangeStatus(): Promise<
  | Pick<AuthenticationJournal, "format" | "phase">
  | Pick<DiscardJournal, "format" | "phase">
  | null
>;
export function requireServerSetupRecoveryOrdering(
  before: unknown,
  apiRequires: unknown,
  consumers?: readonly string[],
): void;
export function checkAuthenticationHealth(
  contents: string,
  runtime?: boolean,
  fetchImpl?: typeof fetch,
  wait?: (milliseconds: number) => Promise<unknown>,
): Promise<void>;
export function requireAuthenticationOwner(
  database: DatabaseSync,
  plan: ProductionAuthenticationPlan,
): void;
