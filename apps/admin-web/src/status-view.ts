import type { StatusSnapshot } from "./status-probe.js";

export const statusKeys = [
  "healthy",
  "otherProblem",
  "renderProblem",
  "statusOnline",
  "statusOffline",
  "statusIdle",
  "disconnected",
  "reconnected",
] as const;

export function statusSummary(status: StatusSnapshot) {
  return !status.rendering
    ? "renderProblem"
    : !status.api || !status.downloads
      ? "otherProblem"
      : "healthy";
}

export function serviceStates(status: StatusSnapshot) {
  const available = (online: boolean) =>
    online ? "statusOnline" : "statusOffline";
  return [
    "statusOnline",
    status.apiIdle ? "statusIdle" : available(status.api),
    available(status.rendering),
    available(status.downloads),
  ] as const;
}
export type ServiceState = ReturnType<typeof serviceStates>[number];

export function serviceIcon(
  state: ServiceState | ReturnType<typeof statusSummary>,
) {
  if (state === "statusIdle") return "waiting";
  return state === "healthy" || state === "statusOnline"
    ? "success"
    : "warning";
}
