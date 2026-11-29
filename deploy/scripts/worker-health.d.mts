import type { WorkerQueueStatus } from "@latex-renderer/database";

export function writeWorkerHealth(
  path: string,
  value: {
    at: string;
    mode: string;
    stopping: boolean;
    queues?: WorkerQueueStatus;
  },
): void;
export function isWorkerHeartbeatFresh(at: unknown, now?: number): boolean;
export interface WorkerHealth {
  operational: boolean;
  state: string;
  reason?: "activation_wait" | "service_failed";
}
export function readPassiveWorkerHealth(): Promise<WorkerHealth>;
export function readWorkerHealth(options?: {
  path?: string;
  now?: number;
  databasePath?: string | undefined;
  run?: (...args: string[]) => string;
}): WorkerHealth;
