import type { AdminMessage } from "../../admin-messages.js";

export function workerUnavailableLabel(
  state: unknown,
  reason: unknown,
  message: (key: AdminMessage) => string,
): string | undefined {
  if (state !== "unavailable") return;
  if (reason === "activation_wait") return message("workerActivationWait");
  if (reason === "service_failed") return message("workerServiceFailed");
}
