import type { ServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";
import type { ServerInstallStore } from "./server-install-store.mjs";
export const installationJournal: ServerInstallStore;
export function installationStore(gid: number): ServerInstallStore;
export function freshInstallationBinding(
  store: ServerInstallStore,
  candidate: ServerSetupReview,
  deploymentUser: string,
  hostId?: string,
): Promise<{
  hostId: string;
  envelope: { candidate: ServerSetupReview; baseSha256: string };
  pendingId: null;
  preparedBaseSha256: string;
}>;
export function assertFreshInstallationBinding(
  reviewed: Awaited<ReturnType<typeof freshInstallationBinding>>,
  actual: Awaited<ReturnType<typeof freshInstallationBinding>>,
): void;
export function readSetupMachineId(): Promise<string>;
