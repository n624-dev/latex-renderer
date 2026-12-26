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
    engine?: ContainerEngineState | undefined;
  },
): void;
/** Result of the last Docker operation of the Worker. */
export interface ContainerEngineState {
  state: "ready" | "failed";
  checkedAt: string;
}
export function writeWorkerMetrics(
  healthPath: string,
  record: { at: string; stopping: boolean } & Readonly<Record<string, unknown>>,
): void;
export interface HealthComponent {
  state: string;
  reason?: string;
  reasons?: string[];
  checkedAt?: string;
}
export interface HealthComponents {
  checkedAt: string;
  api: HealthComponent;
  authentication: HealthComponent;
  /** Standalone deployments only. */
  gateway?: HealthComponent;
  worker: HealthComponent;
  docker: HealthComponent;
  jobIntake: HealthComponent;
  renderStart: HealthComponent;
  metrics: { enabled: boolean; access: string };
}
export function readHealthComponents(): Promise<HealthComponents | null>;
export function isWorkerHeartbeatFresh(at: unknown, now?: number): boolean;
export function isWorkerOutputUnavailable(
  output?: RendererOutputState,
): boolean;
export interface WorkerHealth {
  operational: boolean;
  state: string;
  reason?: "activation_wait" | "service_failed" | "output_unavailable";
  output?: RendererOutputState;
}
export function readWorkerOutputState(
  path?: string,
): RendererOutputState | undefined;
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
