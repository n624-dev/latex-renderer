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
  sync(path: string): Promise<void>;
  slot(name: string): InstallationSlot;
  read(
    slot: InstallationSlot,
    options?: { allowMissingParents?: boolean },
  ): Promise<string | null>;
  write(
    slot: InstallationSlot,
    contents: string | null,
    beforeRename?: () => void | Promise<void>,
  ): Promise<void>;
  journal(): Promise<InstallationJournal | null>;
  saveJournal(value: InstallationJournal): Promise<void>;
  clear(): Promise<void>;
  snapshot(
    candidate: ServerSetupReview,
    options?: { allowMissingParents?: boolean },
  ): Promise<InstallationFiles>;
  snapshotFiles(entries: InstallationFiles): Promise<InstallationFiles>;
  replace(
    entries: InstallationFiles,
    beforeRename?: (name: string) => void | Promise<void>,
  ): Promise<void>;
  assertCompatible(journal: InstallationJournal): Promise<void>;
}
