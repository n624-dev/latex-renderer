import { escape } from "./html.js";

export function statusIcon(status: string) {
  switch (status) {
    case "active":
    case "succeeded":
    case "success":
      return "success";
    case "failed":
    case "timeout":
    case "rejected":
      return "failure";
    case "warning":
      return "warning";
    case "interrupted":
    case "unconfirmed":
    case "partial":
      return "partial";
    case "queued":
    case "planned":
    case "reserved":
      return "waiting";
    case "uploading":
    case "validating":
    case "running":
    case "deleting":
      return "processing";
    case "expired":
    case "canceled":
    case "skipped":
    case "not-run":
    case "disabled":
    case "deleted":
      return "stopped";
    default:
      return "info";
  }
}

export function statusBadge(status: string, label: string) {
  return `<span class="state status job-status-badge" data-icon="${statusIcon(status)}"><span>${escape(label)}</span></span>`;
}
