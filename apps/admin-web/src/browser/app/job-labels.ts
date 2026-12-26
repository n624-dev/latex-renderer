import { appMessage } from "./messages.js";

export function jobStatusLabel(status: string, stages: unknown): string {
  if (["deleted", "expired", "deleting"].includes(status))
    return statusLabel(status);
  if (typeof stages === "object" && stages !== null) {
    const s = stages as {
      pdf?: { status?: unknown };
      svg?: { status?: unknown };
    };
    if (
      s.pdf?.status === "succeeded" &&
      typeof s.svg?.status === "string" &&
      ["failed", "timeout", "canceled"].includes(s.svg.status)
    )
      return appMessage("partialSuccessPdfSucceededSvgSvgstatus", {
        svgStatus: statusLabel(s.svg.status),
      });
  }
  return statusLabel(status);
}

export function statusLabel(value: string): string {
  return (
    {
      reserved: appMessage("preparing"),
      uploading: appMessage("uploading"),
      queued: appMessage("queued"),
      validating: appMessage("validating"),
      running: appMessage("converting"),
      succeeded: appMessage("succeeded"),
      failed: appMessage("failed"),
      timeout: appMessage("timedOut"),
      canceled: appMessage("canceled"),
      not_requested: appMessage("notRequested"),
      skipped: appMessage("notRun"),
      rejected: appMessage("rejected"),
      deleting: appMessage("deleting"),
      deleted: appMessage("deleted"),
      expired: appMessage("expired"),
    }[value] ?? value
  );
}
