import type {
  UpdaterSlots,
  UpdaterEnvelope,
  UpdaterState,
} from "./updater-slots.mjs";
export interface UpdaterIdentity {
  version: string;
  commit: string;
  slotId: string;
}
export interface UpdaterStatus {
  status: string;
  running: UpdaterIdentity | null;
  selectedSlotId: string | null;
  candidateSlotId: string | null;
  pending: boolean;
  bootstrap?: boolean;
}
export function expectedUpdater(envelope: UpdaterEnvelope): UpdaterIdentity;
export function hasPendingSlot(): Promise<boolean>;
export function hasPendingUpdaterActivation(
  slots?: UpdaterSlots,
  state?: UpdaterState,
): Promise<boolean>;
export function readExpectedUpdater(source: string): Promise<UpdaterIdentity>;
export function updaterStatus(options?: {
  slots?: UpdaterSlots;
  runningRoot?: string;
}): Promise<UpdaterStatus>;
export function applicationOutcome(operation: {
  status: string;
  interrupted?: boolean;
}): string;
export function updateOutcome(
  operation: {
    status: string;
    interrupted?: boolean;
    type: string;
    finishedAt?: string | null;
    expectedUpdater?: UpdaterIdentity | null;
  },
  updater: UpdaterStatus,
  now?: number,
): { application: string; updater: string; complete: boolean };
export function requireTargetUpdater(
  installed: string,
  version: string,
  source?: string,
  status?: () => Promise<UpdaterStatus>,
): Promise<void>;
