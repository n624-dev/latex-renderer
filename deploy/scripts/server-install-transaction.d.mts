import type { ServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";
import type {
  InstallationReturnRequest,
  ReturnTransition,
} from "./public-address-return-store.mjs";
export type InstallationFiles = Record<string, string | null>;
export function installationUnitActive(
  loadState: unknown,
  activeState: unknown,
): boolean;
export type InstallationJournal = {
  format: 1;
  id: string;
  before: InstallationFiles;
  after: InstallationFiles;
  units: string[];
} & (
  | {
      kind: "initial";
      phase: "pending" | "owner-ready" | "committed";
      recoverForward?: never;
      rollback?: never;
      publicAddressReturn?: never;
    }
  | ({
      kind: "ingress";
      phase: "pending" | "owner-ready" | "committed" | "restoring-activation";
    } & (
      | { recoverForward: true; rollback?: never; publicAddressReturn?: never }
      | {
          recoverForward?: never;
          rollback?: InstallationFiles;
          publicAddressReturn?: ReturnTransition;
        }
    ))
);
export interface InstallationStore {
  journal(options?: {
    forSetup?: boolean;
  }): Promise<InstallationJournal | null>;
  snapshot(candidate: ServerSetupReview): Promise<InstallationFiles>;
  snapshotFiles(entries: InstallationFiles): Promise<InstallationFiles>;
  assertCompatible(journal: InstallationJournal): Promise<void>;
  replace(
    entries: InstallationFiles,
    beforeRename?: (name: string) => void | Promise<void>,
    beforeUnlink?: (name: string) => void | Promise<void>,
  ): Promise<void>;
  saveJournal(
    value: InstallationJournal,
    beforeRename?: () => void | Promise<void>,
    atRename?: () => void,
  ): Promise<void>;
  clear(beforeUnlink?: () => void | Promise<void>): Promise<void>;
}
export interface InstallationHost {
  checkReturnConfirmation?: () => void;
  confirmReturnDestination?: import("./public-address-return-store.mjs").ConfirmDestination;
  attestReturnDestination?: import("./public-address-return-store.mjs").DestinationObserver["attest"];
  returnDestination?:
    | import("./public-address-return-store.mjs").DestinationObserver
    | import("./public-address-return-store.mjs").InstallationDestination;
  assertReturnLock?(store: InstallationStore): void | Promise<void>;
  returnReaderEvidence?(store: InstallationStore): Promise<string>;
  returnOwnerEvidence?(
    store: InstallationStore,
    before: string,
    after: string,
    ownerIdSha256?: string,
  ): Promise<string>;
  refreshTimers?: ReturnType<
    typeof import("./http-services.mjs").refreshTimerGuard
  >;
  kind?: "initial" | "ingress";
  preflight(
    this: void,
    candidate: ServerSetupReview,
    before?: InstallationFiles,
    after?: InstallationFiles,
  ): unknown | Promise<unknown>;
  validateCredentials(
    this: void,
    candidate: ServerSetupReview,
    credentials: unknown,
    before: InstallationFiles,
  ): unknown | Promise<unknown>;
  files(
    this: void,
    candidate: ServerSetupReview,
    credentials: unknown,
    before: InstallationFiles,
    pending?: InstallationJournal | null,
  ): InstallationFiles | Promise<InstallationFiles>;
  validateReview?(
    this: void,
    candidate: ServerSetupReview,
  ): unknown | Promise<unknown>;
  unchanged?(
    this: void,
    before: InstallationFiles,
    after: InstallationFiles,
  ): boolean | Promise<boolean>;
  units(
    this: void,
    candidate: ServerSetupReview,
    before?: InstallationFiles,
    after?: InstallationFiles,
  ): string[];
  active(this: void, unit: string): boolean | Promise<boolean>;
  stop(this: void, unit: string): unknown | Promise<unknown>;
  start(this: void, unit: string): unknown | Promise<unknown>;
  prepareServices?(
    this: void,
    files: InstallationFiles,
    units: string[],
    beforeStart?: boolean,
  ): unknown | Promise<unknown>;
  activateEngine?(
    this: void,
    files: InstallationFiles,
    units: string[],
  ): unknown | Promise<unknown>;
  finishServices?(
    this: void,
    files: InstallationFiles,
    units: string[],
  ): unknown | Promise<unknown>;
  ownerState(
    this: void,
    id: string,
  ): "none" | "ours" | "foreign" | Promise<"none" | "ours" | "foreign">;
  ensureSecrets(
    this: void,
    candidate: ServerSetupReview,
    credentials: unknown,
  ): unknown | Promise<unknown>;
  createOwner(
    this: void,
    id: string,
    candidate: ServerSetupReview,
    credentials: unknown,
  ): unknown | Promise<unknown>;
  replaceAffectedInitialRuntime?(
    files: InstallationFiles,
  ): InstallationFiles | Promise<InstallationFiles>;
  confirmInitialRuntime?(files: InstallationFiles): void | Promise<void>;
  validatePublished(
    this: void,
    files: InstallationFiles,
    beforeStart?: boolean,
  ): unknown | Promise<unknown>;
  queueRecoveryActivation?(this: void): unknown | Promise<unknown>;
  operational?(this: void, unit: string): boolean | Promise<boolean>;
  verifyActivation?(
    this: void,
    files: InstallationFiles,
    units: string[],
  ): unknown | Promise<unknown>;
  health(this: void, files: InstallationFiles): unknown | Promise<unknown>;
  finalize?(this: void, units: string[]): unknown | Promise<unknown>;
}
export function installationSnapshotDigest(files: InstallationFiles): string;
export function validateInstallationJournal(
  value: unknown,
): InstallationJournal;
export function validateStoredInstallationJournal(
  value: unknown,
): Promise<InstallationJournal>;
export function reviewInstallation(
  store: InstallationStore,
  host: InstallationHost,
  candidate: ServerSetupReview,
  options?: { readOnly?: boolean },
): Promise<{ candidate: ServerSetupReview; baseSha256: string }>;
export function inspectInstallation(
  store: InstallationStore,
  host: InstallationHost,
  candidate: ServerSetupReview,
  options?: { readOnly?: boolean },
): Promise<{
  envelope: { candidate: ServerSetupReview; baseSha256: string };
  before: InstallationFiles;
  pending: InstallationJournal | null;
}>;
export function installationReadyForConsumerStart(
  store: InstallationStore,
  host: InstallationHost,
): Promise<boolean>;
export function applyInstallation(
  store: InstallationStore,
  host: InstallationHost,
  envelope: unknown,
  credentials: unknown,
  verifyQuiesced?: (before: InstallationFiles) => void | Promise<void>,
  returnRequest?: InstallationReturnRequest,
): Promise<{ installed: boolean; unchanged?: boolean }>;
export function recoverInstallation(
  store: InstallationStore,
  host: InstallationHost,
  beforeStart?: boolean,
  activationOnly?: boolean,
  expected?: InstallationJournal | null,
): Promise<{
  recovered: boolean;
  committed?: boolean;
  rolledBack?: boolean;
  awaitingCredentials?: boolean;
  pendingHealth?: boolean;
}>;
