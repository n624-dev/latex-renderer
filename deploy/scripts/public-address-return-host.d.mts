import type { hostnameEvidenceEndpoint } from "@latex-renderer/auth";
import type { HostnameTerminal } from "./public-address-return-terminal.mjs";
import type { InstallationDestination } from "./public-address-return-store.mjs";
import type { ServerInstallStore } from "./server-install-store.mjs";
import type { baselineWorker } from "./public-address-return-observer.mjs";
import type { ServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";
export function hostnameMethodsProven(auth: {
  backend: string;
  passwordEnabled?: boolean;
  oidcEnabled?: boolean;
}): boolean;
export function rehearsalPair(
  manifest: object,
  deployment: ServerSetupReview["deployment"],
  target: string,
  bridge: string,
): boolean;
export function requireHostnameAdmission(
  store: ServerInstallStore,
  release: string,
  command: import("./public-address-return-terminal.mjs").HostnameCommand,
  rehearsal?: () => void,
): Promise<void>;
export function hostnameOrigin(origin: string): URL;
export function hostnameAddresses(
  ingress: {
    mode: string;
    tlsProvider: string;
    listenAddress: string;
    publicOrigin: string;
  },
  destination: string,
  resolve?: (
    host: string,
    options: { all: true },
  ) => Promise<{ address: string }[]>,
  interfaces?: () => Record<string, { address: string; internal: boolean }[]>,
): Promise<string>;
export function hostnameOperation(
  store: Pick<ServerInstallStore, "journal" | "slot" | "read" | "snapshot">,
  identity: { uid: number; gid: number; databasePath: string; release: string },
  terminal: Pick<HostnameTerminal, "check" | "ready" | "signal">,
  io?: {
    endpoint: ReturnType<typeof hostnameEvidenceEndpoint>;
    current: () => string;
    checkChannel: (gid: number) => void;
    baselineWorker: typeof baselineWorker;
    addresses: typeof hostnameAddresses;
  },
): {
  bind(host: {
    activationStage?: (name: string | null) => void;
    assertReturnLock: () => void | Promise<void>;
    returnDestination: InstallationDestination;
  }): void;
  available(
    input: { origin: string; generation: string },
    signal: AbortSignal,
  ): Promise<boolean>;
  attest: InstallationDestination["attest"];
};
