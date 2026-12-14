import type { WorkerQueueStatus } from "@latex-renderer/database";
import type { RendererOutputState } from "./renderer-output-settings.mjs";

export function writeWorkerHealth(
  path: string,
  value: {
    at: string;
    mode: string;
    stopping: boolean;
    queues?: WorkerQueueStatus;
    output?: RendererOutputState;
  },
): void;
export function isWorkerHeartbeatFresh(at: unknown, now?: number): boolean;
export function isWorkerOutputUnavailable(output?: RendererOutputState): boolean;
export interface WorkerHealth {
  operational: boolean;
  state: string;
  reason?: "activation_wait" | "service_failed" | "output_unavailable";
  output?: RendererOutputState;
}
export function readWorkerOutputState(path?: string): RendererOutputState | undefined;
export function readPassiveWorkerHealth(): Promise<WorkerHealth>;
export function readWorkerHealth(options?: {
  path?: string;
  now?: number;
  databasePath?: string | undefined;
  run?: (...args: string[]) => string;
}): WorkerHealth;
export function readWorkerHealthAsync(options?: {
  path?: string;
  now?: number;
  databasePath?: string | undefined;
}): Promise<WorkerHealth>;
