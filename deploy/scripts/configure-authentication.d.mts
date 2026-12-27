import type { DatabaseSync } from "node:sqlite";
import type { ProductionAuthenticationPlan } from "../../packages/server-setup-core/src/index.mjs";
import type {
  AuthenticationChangeHost,
  AuthenticationChangeStore,
} from "./authentication-change.mjs";
export function createAuthenticationChangeHost(setupOperation?: boolean): {
  store: AuthenticationChangeStore;
  host: AuthenticationChangeHost;
  gid: number;
};
export function authenticationFailureDiagnostic(phase: unknown): string;
export function authenticationChangeStatus(): Promise<{
  format: 1 | 2 | 3 | 4;
  phase: "pending" | "committed" | "restoring-activation";
} | null>;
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
