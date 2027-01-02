import type { AdminMessage } from "../../admin-messages.js";

export const workerModes = {
  running: "running",
  paused: "paused",
  draining: "waitingForRunningJobsToFinish",
} as const;

// A worker drained through the API or CLI can still be resumed here.
export function workerActionState(action: "pause" | "resume") {
  return action === "pause" ? workerModes.paused : workerModes.running;
}

export function workerUnavailableLabel(
  state: unknown,
  reason: unknown,
  message: (key: AdminMessage) => string,
): string | undefined {
  if (state !== "unavailable") return;
  if (reason === "activation_wait") return message("workerActivationWait");
  if (reason === "service_failed") return message("workerServiceFailed");
}
