import type {
  ServerSetupSessionHost,
  ServerSetupReview,
  ServerInitialCredentials,
  ServerIngressCredentials,
  ServerIngressReview,
} from "../../packages/server-setup-core/src/index.mjs";
import type { LanHttpsClientConfiguration } from "../lan-https/configuration.mjs";
import type {
  DestinationObserver,
  InstallationReturnReview,
} from "./public-address-return-store.mjs";
import type { ServerInstallStore } from "./server-install-store.mjs";
import type {
  InstallationHost,
  InstallationStore,
} from "./server-install-transaction.mjs";
export function lockedInstallationHost(
  adapter: InstallationHost,
  store: InstallationStore,
  lock: { fd: number },
  identity: {
    databasePath: string;
    uid: number;
    gid: number;
    release?: string;
  },
): InstallationHost;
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
export type HostnameReview = InstallationReturnReview &
  Readonly<{
    accessScope: string;
    previousOrigin: string | null;
    units: readonly string[];
    credentialChanges: readonly string[];
    generatedConfigChanges: readonly string[];
  }>;
type ConfirmedResult = {
  installed: boolean;
  unchanged?: boolean;
  audit?: "recorded" | "failed";
};
type LockedInstallation = (
  operation: (host: InstallationHost) => Promise<ConfirmedResult>,
) => Promise<ConfirmedResult>;
export function installationConfirmation(
  store: ServerInstallStore,
  adapter: InstallationHost,
  locked: LockedInstallation,
): Pick<
  Awaited<ReturnType<typeof createInitialServerSetupHost>>,
  "applyConfirmed"
>;
// Only the dedicated adapter with the installed provider exposes this signature.
export function installationConfirmation(
  store: ServerInstallStore,
  adapter: InstallationHost,
  locked: LockedInstallation,
  provider: {
    attest: DestinationObserver["attest"];
    available(
      this: void,
      input: Readonly<{ origin: string; generation: string }>,
      signal: AbortSignal,
    ): Promise<boolean>;
  },
): {
  applyConfirmed(
    this: void,
    change:
      { operation: "publish"; publicOrigin: string } | { operation: "consume" },
    credentials: ServerIngressCredentials,
    confirm: (review: HostnameReview) => string | Promise<string>,
  ): Promise<ConfirmedResult>;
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
export function lanConfiguration(
  ingress: Required<Extract<ServerIngressReview, { mode: "standalone" }>> & {
    accessScope: "lan";
    tlsProvider: "automatic";
  },
): Required<LanHttpsClientConfiguration>;
export function installationIngressFiles(
  kind: "initial" | "ingress",
  ingress: ServerSetupReview["deployment"]["ingress"],
  before: Record<string, string | null>,
): { nginx: string; ingressManagement?: string | null };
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

export const runInstalledHostname: import("./public-address-return-terminal.mjs").HostnameTerminalHost["runInstalledHostname"];
