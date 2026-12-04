export function imageManagerNeedsRecovery(root?: string): Promise<boolean>;

export function serializeManagerRecord(value: unknown): string;
export function readManagerRecord(path: string): Promise<unknown>;
