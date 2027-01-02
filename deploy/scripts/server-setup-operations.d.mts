import type { runServerSetupChild } from "./server-setup-child.mjs";
import type { SetupBackupRetention } from "./server-setup-backup.mjs";
import type { SetupDiagnostics } from "./server-setup-diagnostics.mjs";
import type {
  AuthenticationReturnReview,
  OidcConfirmationPrompts,
  planAuthenticationReturn,
} from "./authentication-change.mjs";
export function returnSetupAuthentication(
  approve: (
    review: AuthenticationReturnReview,
  ) => Promise<AuthenticationReturnReview | null>,
  oidc?: Parameters<typeof planAuthenticationReturn>[2],
): Promise<boolean>;
export function returnSetupRetainedOidc(
  approve: Parameters<typeof returnSetupAuthentication>[0],
  oidc: NonNullable<Parameters<typeof planAuthenticationReturn>[2]>,
): Promise<boolean>;
export const setupBackupRetention: SetupBackupRetention;
export function setupOidcRetentionStatus(): Promise<{
  present: boolean;
  since: string | null;
  currentConfirmed: boolean;
}>;
export function discardSetupOidcRetention(): Promise<void>;
export function reviewSetupOidcDiscard(
  approve: (since: string) => Promise<boolean>,
): Promise<"unchanged" | "discarded" | "cancelled">;
/**
 * Returns true when the live generation is durably confirmed, including a
 * revalidated retry without prompts. A cancelled or mismatched approval
 * returns false. Stale evidence, configuration drift and I/O failures throw.
 */
export function confirmSetupOidcGeneration(
  ownerId: string,
  prompts: OidcConfirmationPrompts,
): Promise<boolean>;
export function setupDiagnostics(): Promise<SetupDiagnostics | null>;
import type {
  ServerSetupReview,
  ServerSetupSessionHost,
  SetupOwnerRequest,
} from "../../packages/server-setup-core/src/index.mjs";
export function applySetupOperation(
  scope: "initial" | "ingress" | "existing",
  candidate: ServerSetupReview,
  credentials: unknown,
  confirm: (review: unknown) => void | Promise<void>,
  release: string,
  options?: { reason?: string },
): Promise<{
  installed?: boolean;
  unchanged?: boolean;
  audit?: "recorded" | "failed";
}>;
export function recoverSetupOperation(): Promise<{
  recovered: boolean;
  committed?: boolean;
  awaitingCredentials?: boolean;
  audit?: "recorded" | "failed";
}>;
export function provisionSetupOwner(
  release: string,
  request: { ownerId: string } & (
    | { method: "password"; password: string; loginName: string }
    | { method: "oidc" | "cloudflare-access"; subject: string }
  ),
  issuer: string,
  options?: {
    runChild?: typeof runServerSetupChild;
    databasePath?: string;
    pepperPath?: string;
  },
): Promise<"committed">;

type ExistingSetupReview = {
  current: ServerSetupReview;
  overrides: Record<string, number | null>;
  binding: {
    envelope: unknown;
    oidcSecret: string | null;
    oidcSecretBinding?: string | null;
    ownerReady: boolean;
  };
  unchanged: boolean;
  units: string[];
  ownerReady: boolean;
};
type OwnerPreparationReview = {
  binding: {
    envelope: unknown;
    secretBefore: string | null;
    secretBindingBefore?: string | null;
  };
  overrides: Record<string, number | null>;
  units: string[];
  secretChanged: boolean;
  unchanged: boolean;
};
export function createExistingSetupWizardHost(
  release: string,
  current: ServerSetupSessionHost["current"],
  operations?: {
    inspect?: (
      scope: "existing",
      candidate: ServerSetupReview,
    ) => Promise<ExistingSetupReview>;
    prepare?: (
      candidate: ServerSetupReview,
      credentials: SetupOwnerRequest,
      confirm?: (review: OwnerPreparationReview) => void,
      release?: string,
    ) => Promise<OwnerPreparationReview | { unchanged: boolean }>;
    apply?: (
      scope: "existing",
      candidate: ServerSetupReview,
      credentials: undefined,
      confirm: (review: ExistingSetupReview) => void,
      release: string,
    ) => Promise<{ unchanged: boolean }>;
    requireIdle?: () => void | Promise<void>;
    settings?: ServerSetupSessionHost["settings"];
  },
): ServerSetupSessionHost;

export function setupLocalRecovery(
  action: string,
  input?: unknown,
): Promise<unknown>;
