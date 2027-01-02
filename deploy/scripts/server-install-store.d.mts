import type {
  InstallationFiles,
  InstallationJournal,
  InstallationStore,
} from "./server-install-transaction.mjs";
import type { ServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";
export interface InstallationSlot {
  path: string;
  mode: number;
  maximum: number;
  gid: number;
}
export class ServerInstallStore implements InstallationStore {
  constructor(
    root: string,
    slots: Record<string, InstallationSlot>,
    uid?: number,
  );
  parents(path: string, allowMissing?: boolean): Promise<void | false>;
  privateRoot(): Promise<void>;
  journalSlot(): InstallationSlot;
  sync(path: string): Promise<void>;
  removeTemporary(slot: InstallationSlot): Promise<string>;
  slot(name: string): InstallationSlot;
  read(
    slot: InstallationSlot,
    options?: { allowMissingParents?: boolean },
  ): Promise<string | null>;
  write(
    slot: InstallationSlot,
    contents: string | null,
    beforeRename?: () => void | Promise<void>,
    beforeUnlink?: () => void | Promise<void>,
    options?: { exclusive?: boolean },
  ): Promise<void>;
  checkSetupJournals(options?: { allowSetup?: boolean }): Promise<boolean>;
  pendingTransaction(): Promise<"none" | "setup-pending" | "reload-pending">;
  journal(options?: {
    forSetup?: boolean;
  }): Promise<InstallationJournal | null>;
  saveJournal(
    value: InstallationJournal,
    beforeRename?: () => void | Promise<void>,
    atRename?: () => void,
  ): Promise<void>;
  clear(beforeUnlink?: () => void | Promise<void>): Promise<void>;
  snapshot(
    candidate: ServerSetupReview,
    options?: { allowMissingParents?: boolean },
  ): Promise<InstallationFiles>;
  snapshotFiles(entries: InstallationFiles): Promise<InstallationFiles>;
  replace(
    entries: InstallationFiles,
    beforeRename?: (name: string) => void | Promise<void>,
    beforeUnlink?: (name: string) => void | Promise<void>,
  ): Promise<void>;
  assertCompatible(journal: InstallationJournal): Promise<void>;
}
