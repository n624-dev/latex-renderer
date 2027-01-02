import {
  httpsEnglish,
  httpsStatusMessages,
  isHttpsManagement,
  unavailableHttps,
} from "../../../packages/server-setup-core/src/https-management.mjs";
import {
  idleMeasurement,
  staleReadingMessage,
  systemFinding,
} from "../../../packages/server-setup-core/src/resource-finding-view.mjs";
import { adminLabels, locale } from "./terminal.js";

export const fontsourceLabels =
  locale === "en"
    ? {
        fontsourcePaused:
          "Fontsource downloads and updates are paused after restore.",
        fontsourcePreview: "Check stored Fontsource files",
        fontsourceConfirm: "Lift the Fontsource pause",
        fontsourceRisk:
          "Records made after the backup may be missing. If a versioned file has no remaining record, its next successfully inspected download counts as its first. All remaining hashes still apply.",
        fontsourceFailed:
          "Could not confirm. Check system status and verify the stored files again.",
      }
    : adminLabels;

function resourceText(status: object) {
  if (!("rendering" in status)) return;
  const { rendering } = status;
  if (
    !rendering ||
    typeof rendering !== "object" ||
    !("admission" in rendering)
  )
    return;
  const { admission } = rendering;
  if (
    !admission ||
    typeof admission !== "object" ||
    !("findings" in admission) ||
    !Array.isArray(admission.findings)
  )
    return;
  const labels =
    locale === "en"
      ? {
          resourceRemeasure:
            "Resources will be measured again before the next render.",
          resourceQueuedStale:
            "A render is queued but has not started. Check the Worker logs.",
          resourceStale:
            "Readings are stale. If jobs stall, check the Worker logs.",
        }
      : adminLabels;
  return {
    ...rendering,
    admission: {
      ...admission,
      findings: admission.findings.filter(systemFinding),
      ...("fresh" in admission &&
        admission.fresh === false && {
          message: idleMeasurement(status)
            ? labels.resourceRemeasure
            : labels[staleReadingMessage(status)],
        }),
    },
  };
}

export function systemStatusOutput(value: unknown, text: boolean) {
  if (!value || typeof value !== "object") return;
  const notice =
    text && "fontsourcePaused" in value && value.fontsourcePaused === true
      ? {
          fontsourcePaused:
            fontsourceLabels.fontsourcePaused +
            " n624-latex admin system preview-fontsource",
        }
      : undefined;
  const rendering = text && resourceText(value);
  const presented = { ...value, ...notice, ...(rendering && { rendering }) };
  if (!("httpsManagement" in value))
    return notice || rendering ? presented : undefined;
  const status = isHttpsManagement(value.httpsManagement)
    ? value.httpsManagement
    : unavailableHttps;
  if (!text) return { ...value, httpsManagement: status };
  const labels = locale === "en" ? httpsEnglish : adminLabels;
  return {
    ...presented,
    httpsManagement: {
      ...status,
      message: httpsStatusMessages(status)
        .map((key) => labels[key])
        .join(" "),
      guidance: [labels.httpsOperator, labels.httpsConflict].join(" "),
      ...(status.recovery === "setup-pending"
        ? { [labels.httpsInterrupted]: "sudo n624-latex server config status" }
        : status.recovery === "reload-pending"
          ? {}
          : {
              [labels.httpsInspect]:
                "sudo n624-latex server config ingress-policy status --format text",
            }),
    },
  };
}
