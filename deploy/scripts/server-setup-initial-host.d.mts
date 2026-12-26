import type {
  ServerSetupSessionHost,
  ServerSetupReview,
  ServerInitialCredentials,
  ServerIngressCredentials,
} from "../../packages/server-setup-core/src/index.mjs";
export const supportsRecoveryRoot: true;
export function controlledServerSetupRelease(
  recoveryRoot?: string,
): Promise<string>;
export function requireInitialRuntimeInventory(
  root: string,
  image: string,
  identity: { uid: number; gid: number },
): Promise<void>;
/** Failures carry a sanitized `setupDiagnostic`. */
export function restoreRuntimeInventory(
  release: string,
  recoveryArgs?: string[],
): void;
export function serverSetupEnvironmentFile(
  kind: "initial" | "ingress",
  contents: string,
  review: ServerSetupReview,
  workerUid: number,
  pendingEnvironment?: string,
): string;
export function inspectInitialSetupDatabase(
  path: string,
  id: string,
  identity: { uid: number; gid: number },
  journal: {
    id: string;
    kind: "initial" | "ingress";
    phase: "pending" | "owner-ready" | "committed" | "restoring-activation";
  } | null,
): Promise<"none" | "ours" | "foreign">;
export function serverSetupIngressCheckArgs(
  configuration?: string,
  unit?: string,
): string[];
export function prepareServerSetupDirectory(
  path: string,
  gid: number,
  mode: number,
  uid?: number,
): Promise<void>;
type IngressInspection = {
  envelope: { candidate: ServerSetupReview; baseSha256: string };
  pendingId: string | null;
  current: ServerSetupReview;
  overrides: Record<string, number | null>;
  unchanged: boolean;
  units: string[];
  credentialChanges: string[];
  generatedConfigChanges: string[];
};
export function createIngressSetupWizard(
  inspect: (
    candidate: ServerSetupReview,
    credentials: unknown,
  ) => Promise<IngressInspection>,
  applyConfirmed: (
    candidate: ServerSetupReview,
    credentials: unknown,
    confirm: (inspection: IngressInspection) => void,
  ) => unknown | Promise<unknown>,
): Pick<ServerSetupSessionHost, "preview" | "apply">;
export function createInitialServerSetupHost(
  kind?: "initial" | "ingress" | "auto",
  options?: {
    readOnly?: boolean;
    bootRecovery?: boolean;
    recoveryRoot?: string;
  },
): Promise<
  ServerSetupSessionHost & {
    current(): Promise<ServerSetupReview>;
    apply(
      envelope: unknown,
      credentials: ServerInitialCredentials | ServerIngressCredentials,
    ): Promise<{ installed: boolean; unchanged?: boolean }>;
    applyConfirmed(
      candidate: ServerSetupReview,
      credentials: unknown,
      confirm: (review: unknown) => void | Promise<void>,
      options?: { reason?: string },
    ): Promise<{
      installed: boolean;
      unchanged?: boolean;
      audit?: "recorded" | "failed";
    }>;
    recover(
      beforeStart?: boolean,
      activationOnly?: boolean,
    ): Promise<{
      recovered: boolean;
      committed?: boolean;
      awaitingCredentials?: boolean;
      pendingHealth?: boolean;
      audit?: "recorded" | "failed";
    }>;
  }
>;
export function installationSettingsUnchanged(
  before: Record<string, string | null>,
  after: Record<string, string | null>,
): boolean;
export function installationGeneratedConfigChanges(
  before: Record<string, string | null>,
  after: Record<string, string | null>,
): string[];
export function installationIngressNeedsRepair(
  before: Record<string, string | null>,
  after: Record<string, string | null>,
): boolean;
export function preflightStagedInstallationIngress(
  files: Record<string, string | null>,
  checkNginx: (
    files: Record<string, string | null>,
    staged: boolean,
  ) => void | Promise<void>,
): Promise<void>;
export function preflightIngressRecovery(
  before: Record<string, string | null>,
  after: Record<string, string | null>,
  checkNginx: (
    files: Record<string, string | null>,
    staged: boolean,
  ) => void | Promise<void>,
  checkAutomaticHttps?: (publicOrigin: string) => void | Promise<void>,
  checkRollbackAuthority?: (
    files: Record<string, string | null>,
  ) => void | Promise<void>,
): Promise<{
  recoverForward: boolean;
  rollback?: Record<string, string | null>;
}>;
