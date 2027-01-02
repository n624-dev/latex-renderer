import type { ServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";
import type { ServerInstallStore } from "./server-install-store.mjs";
import type {
  InstallationHost,
  InstallationJournal,
} from "./server-install-transaction.mjs";

interface AddressChange {
  machineId: string;
  generation: string;
  before: string;
  after: string;
  installationSha256?: string;
}

export type ReturnTransition = Readonly<
  { transitionSha256: string } & (
    | {
        replacesSha256: string | null;
        consumedGeneration: null;
        contents: string;
      }
    | { replacesSha256: string; consumedGeneration: string; contents: null }
  )
>;

export type InstallationReturnReview = Readonly<{
  operation: "publish" | "consume";
  generation: string;
  currentOrigin: string;
  destinationOrigin: string;
  recordSha256: string | null;
  reviewSha256: string;
}>;
type ReturnSupport = {
  destinationHealth: boolean;
};
export type DestinationChallenge = Readonly<{
  origin: string;
  accessScope: string;
  generation: string;
  issuedAt: number;
  expiresAt: number;
  challengeSha256: string;
}>;
type OwnerEvent = Readonly<{
  challengeSha256: string;
  ownerIdSha256: string;
  sessionSha256: string;
  at: number;
}>;
export type DestinationEvidence = DestinationChallenge &
  Readonly<{
    trustedLeaf: string;
    adminApiUrl: string | null;
    password: (OwnerEvent & { event: "password-login" }) | null;
    oidc:
      | (OwnerEvent & {
          event: "oidc-callback";
          callback: string;
          clientSha256: string;
        })
      | null;
    admin: OwnerEvent & {
      method: "GET";
      url: string;
      status: 200;
      role: "owner";
    };
  }>;
export type ConfirmDestination = (
  this: void,
  review: Readonly<{
    currentOrigin: string;
    destinationOrigin: string;
    generation: string;
    accessScope: string;
    methods: readonly ("password" | "oidc")[];
    adminRead: string;
    expiresAt: number;
    confirmationSha256: string;
  }>,
  signal: AbortSignal,
) => Promise<string | null>;
export type OwnerProbe = (
  nonce: string,
  signal: AbortSignal,
) => Promise<string>;
export interface DestinationObserver {
  serving(this: void, origin: string): object;
  request(this: void, url: string, options: RequestInit): Promise<Response>;
  attest(
    this: void,
    challenge: DestinationChallenge,
    signal: AbortSignal,
    operation: "collect" | "recheck",
    probe?: OwnerProbe,
  ): Promise<unknown>;
}
export interface InstallationDestination {
  serving?: never;
  request?: never;
  attest: DestinationObserver["attest"];
  open(journal: InstallationJournal): Pick<
    DestinationObserver,
    "serving" | "request"
  > & {
    ownerProbe: OwnerProbe;
  };
}
interface DestinationBinding {
  installationSha256: string;
  ownerSha256: string;
  confirm?: ConfirmDestination;
  recheck(ownerIdSha256?: string): Promise<void>;
  observer: DestinationObserver | InstallationDestination;
}
export interface InstallationReturnRequest {
  operation: InstallationReturnReview["operation"];
  planSha256?: string;
  approve(
    this: void,
    review: InstallationReturnReview,
  ): string | Promise<string>;
  compatibility(
    this: void,
    review: InstallationReturnReview,
  ): ReturnSupport | Promise<ReturnSupport>;
}

export function selectInstallationHostname(
  setup: ServerInstallStore,
  host: InstallationHost,
  input: unknown,
): Promise<{
  operation: InstallationReturnReview["operation"];
  candidate: ServerSetupReview;
  previousOrigin: string | null;
  recheck(
    review: InstallationReturnReview,
    before: InstallationJournal["before"],
  ): Promise<void>;
}>;
export function prepareInstallationReturn(
  setup: ServerInstallStore,
  host: InstallationHost,
  journal: InstallationJournal,
  envelope: { candidate: ServerSetupReview; baseSha256: string },
  request: InstallationReturnRequest,
): Promise<{
  change: ReturnTransition;
  beforeRename(): Promise<void>;
  destination: DestinationBinding;
}>;

export function installationReturnContext(
  machineId: string,
  journal: InstallationJournal,
): Readonly<Required<AddressChange>>;
export function verifyInstallationReturn(
  journal: InstallationJournal,
): Promise<void>;
export function installationReturnRecovery(
  setup: ServerInstallStore,
  host: InstallationHost,
  journal: InstallationJournal,
): Promise<{
  compatible(): Promise<void>;
  unpublished(): Promise<void>;
  bindDestination(approved?: DestinationBinding): Promise<
    () => Promise<void | {
      beforeRename(): Promise<void>;
      atRename(): void;
    }>
  >;
  rollback(): Promise<void>;
  clearRollback(): Promise<void>;
  complete(): Promise<void>;
}>;

export function publicAddressReturnStore(setup?: ServerInstallStore): {
  read(machineId: string, environment: string): Promise<string | null>;
  preparePublication(
    context: AddressChange,
    expectedSha256: string | null,
  ): Promise<ReturnTransition>;
  prepareConsumption(
    context: AddressChange,
    reviewSha256: string,
  ): Promise<ReturnTransition>;
  assertState(
    context: AddressChange,
    change: unknown,
    state: "prior" | "committed" | "result",
  ): Promise<void>;
  complete(
    context: AddressChange,
    change: unknown,
    beforeMutation?: () => void | Promise<void>,
  ): Promise<void>;
};
