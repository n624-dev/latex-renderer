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
      | ((
          current: Readonly<T>,
        ) => Partial<T> | null | Promise<Partial<T> | null>),
  ): Promise<T & { updatedAt: string }>;
};

export type ProgressStepStatus =
  | "planned"
  | "running"
  | "succeeded"
  | "skipped"
  | "not-run"
  | "failed"
  | "interrupted"
  | "unconfirmed";
export interface ProgressStep {
  id: string;
  status: ProgressStepStatus;
  startedAt?: string;
  finishedAt?: string;
  receivedBytes?: number;
  totalBytes?: number;
}
export interface OperationProgress {
  fromVersion?: string;
  toVersion?: string;
  steps: ProgressStep[];
}
export const helperProgressPath: string;
export function createProgress(ids: readonly string[]): OperationProgress;
export function startStep(
  progress: OperationProgress | undefined,
  id: string,
  options?: { at?: string; previous?: ProgressStepStatus },
): void;
export function settleProgress(
  progress: OperationProgress | undefined,
  status: ProgressStepStatus,
  at?: string,
): void;
export function storedProgress(value: unknown): OperationProgress | undefined;
export function mergeHelperProgress(
  progress: OperationProgress | undefined,
  operationId: string,
  contents: string,
): boolean;
export function dropUnreported(
  progress: OperationProgress | undefined,
  before?: string,
): void;
export function createHelperProgress(
  operationId: unknown,
  path: string,
  files: {
    writeFileSync(
      path: string,
      contents: string,
      options: { mode: number },
    ): void;
    appendFileSync(path: string, contents: string): void;
    rmSync(path: string, options: { force: true }): void;
  },
): (id: string) => void;
export function createProgressFile(
  path: string,
  files: {
    readFile(path: string, encoding: "utf8"): Promise<string>;
    writeFile(
      path: string,
      contents: string,
      options: { mode: number },
    ): Promise<void>;
  },
): {
  save(id: string, progress: OperationProgress | undefined): Promise<void>;
  load(id: string): Promise<OperationProgress | undefined>;
};
