import type {
  DestinationObserver,
  InstallationDestination,
} from "./public-address-return-store.mjs";
import type { ServerInstallStore } from "./server-install-store.mjs";

type ObservationStore = Pick<
  ServerInstallStore,
  "journal" | "snapshotFiles" | "slot"
>;

export function installationDestinationObserver<T extends ObservationStore>(
  setup: T,
  assertLock: (store: T) => void | Promise<void>,
  account: { uid: number; gid: number },
  attest: DestinationObserver["attest"],
  io?: {
    proc: object;
    interfaces: object;
    connect: object;
    tlsConnect: object;
    request: object;
  },
): InstallationDestination;

export function baselineWorker(
  setup: Pick<ObservationStore, "slot">,
  account: { uid: number; gid: number },
  files: Record<string, string | null>,
  signal: AbortSignal,
  io?: Parameters<typeof installationDestinationObserver>[4],
): Promise<string>;
