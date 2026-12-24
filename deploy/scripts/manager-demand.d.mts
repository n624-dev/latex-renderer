export function imageManagerNeedsRecovery(root?: string): Promise<boolean>;
export function imageActivationNeedsRecovery(root?: string): Promise<boolean>;

export function activationJournalRecord(value: {
  previousState: object;
  nextState: object;
  [key: string]: unknown;
}): unknown;
export function restoreActivationJournalRecord(value: unknown): unknown;
export function serializeManagerRecord(value: unknown): string;
export function readManagerRecord(path: string): Promise<unknown>;
export function requireInitialRuntimeInventory(
  root: string,
  image: string,
  identity: { uid: number; gid: number },
): Promise<void>;
