import {
  httpsEnglish,
  httpsStatusMessages,
  isHttpsManagement,
  unavailableHttps,
} from "../../../packages/server-setup-core/src/https-management.mjs";
import { adminLabels, locale } from "./terminal.js";

export function systemStatusOutput(value: unknown, text: boolean) {
  if (!value || typeof value !== "object" || !("httpsManagement" in value))
    return;
  const status = isHttpsManagement(value.httpsManagement)
    ? value.httpsManagement
    : unavailableHttps;
  if (!text) return { ...value, httpsManagement: status };
  const labels = locale === "en" ? httpsEnglish : adminLabels;
  return {
    ...value,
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
