export class UpdateManagerWriteError extends Error {
  constructor(cause: unknown, published: boolean);
  readonly status: number;
  readonly code: string;
  readonly published: boolean;
}

export function createUpdateManagerState<T extends object>(
  initial: T,
  write: (next: T & { updatedAt: string }) => Promise<void>,
  now?: () => Date,
): {
  readonly current: T;
  readonly recoveryError: UpdateManagerWriteError | null;
  update(
    change:
      | Partial<T>
      | ((current: Readonly<T>) => Partial<T> | Promise<Partial<T>>),
  ): Promise<T & { updatedAt: string }>;
};
