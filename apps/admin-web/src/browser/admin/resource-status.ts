import { statusBadge } from "../status.js";
import { formatDate, formatBytes } from "../format.js";
import type {
  AdmissionStatus,
  PsiAssessment,
} from "../../../../../deploy/scripts/host-resources.mjs";
import { resourceFindingText } from "../../../../../packages/server-setup-core/src/resource-finding-view.mjs";
import type { AdminMessage } from "../../admin-messages.js";
import type { AdminView } from "./view.js";

export const resourceReasonMessages: Readonly<Record<string, AdminMessage>> = {
  memory_low: "resourceWaitMemoryLow",
  memory_pressure: "resourceWaitMemoryPressure",
  io_pressure: "resourceWaitIoPressure",
  metrics_unavailable: "resourceWaitMetricsUnavailable",
  storage_low: "resourceWaitStorageLow",
  storage_unavailable: "resourceWaitStorageUnavailable",
};
const resultMessages: Readonly<Record<string, AdminMessage>> = {
  met: "resourceMet",
  blocked: "resourceBlocked",
  off: "resourceOff",
  unsupported: "resourceUnsupported",
  unknown: "resourceUnknown",
  unverified: "resourceUnverified",
  unavailable: "resourceReadOnly",
};

export interface ShortageLimit {
  minutes: number;
  active: boolean;
  shortageSince: string | null;
}

/** Renders the last Worker measurement. Unknown values stay unknown; they are
 * never shown as zero. */
export function resourceStatus(
  { adminMessage: t, esc }: Pick<AdminView, "adminMessage" | "esc">,
  admission: AdmissionStatus | null,
  shortageLimit?: ShortageLimit,
): string {
  const locale = document.documentElement.lang || "en";
  if (!admission)
    return `<p class="muted">${esc(t("resourceNotMeasured"))}</p>`;
  const amount = (bytes: number | null) =>
    bytes === null ? t("unknown") : formatBytes(bytes);
  const time = (value: string) => formatDate(value, locale);
  const duration = (seconds: number) => {
    const minutes = Math.floor(seconds / 60);
    const [value, unit] =
      seconds < 60
        ? [seconds, "second"]
        : minutes < 60
          ? [minutes, "minute"]
          : [Math.floor(minutes / 60), "hour"];
    return new Intl.NumberFormat(locale, { style: "unit", unit }).format(value);
  };
  const result = (value: string) => t(resultMessages[value] ?? "unknown");
  function measurement(
    label: string,
    state: string,
    current: string,
    condition: string,
    note = "",
  ) {
    const icon =
      state === "met"
        ? "success"
        : state === "blocked" || state === "unavailable"
          ? "warning"
          : state === "off"
            ? "disabled"
            : "info";
    return `<tr role="row"><td class="main" role="cell">${esc(label)}</td><td role="cell">${statusBadge(icon, result(state))}${note ? `<p>${esc(note)}</p>` : ""}</td><td class="num named" data-label="${esc(t("currentValue"))}" role="cell">${esc(current)}</td><td class="num sub named" data-label="${esc(t("resourceCondition"))}" role="cell">${esc(condition)}</td></tr>`;
  }
  function pressure(
    label: string,
    { percent, limit, result: state, failingSince }: PsiAssessment,
  ) {
    return measurement(
      label,
      state,
      percent === null ? t("unknown") : `${percent}%`,
      limit === "off"
        ? t("resourceOff")
        : t("resourceLimit", { value: `< ${limit}%` }),
      failingSince
        ? t("resourceFailingSince", { time: time(failingSince) })
        : "",
    );
  }
  function capacity(
    label: string,
    entry: {
      result: string;
      availableBytes: number | null;
      requiredBytes: number | null;
    },
  ) {
    return measurement(
      label,
      entry.result,
      amount(entry.availableBytes),
      t("resourceRequired", { value: "≥ " + amount(entry.requiredBytes) }),
    );
  }
  const { memory, cgroup } = admission;
  const rows: [string, string][] = [
    [
      t("resourceCondition"),
      admission.reasons
        .map((reason) => t(resourceReasonMessages[reason] ?? "unknown"))
        .join(" ") || t("resourceReady"),
    ],
    ...(admission.waitSeconds === null
      ? []
      : [
          [t("resourceWaitTime"), duration(admission.waitSeconds)] satisfies [
            string,
            string,
          ],
        ]),
    ...(shortageLimit === undefined
      ? []
      : [
          [
            t("shortageLimit"),
            shortageLimit.minutes === 0
              ? t("resourceOff")
              : t(
                  shortageLimit.active
                    ? "shortageLimitActive"
                    : "shortageLimitInactive",
                ),
          ] satisfies [string, string],
          ...(shortageLimit.minutes === 0
            ? []
            : [
                [
                  t("managementWorkLimit"),
                  new Intl.NumberFormat(locale, {
                    style: "unit",
                    unit: "minute",
                  }).format(shortageLimit.minutes),
                ] satisfies [string, string],
              ]),
        ]),
    [
      t("resourceMeasuredAt"),
      time(admission.checkedAt) +
        (admission.fresh ? "" : " (" + t("resourceNotCurrent") + ")"),
    ],
  ];
  return `<table class="list stack" role="table"><thead role="rowgroup"><tr role="row">${(["target", "result", "currentValue", "resourceCondition"] as const).map((key) => `<th role="columnheader">${esc(t(key))}</th>`).join("")}</tr></thead><tbody role="rowgroup">
    ${capacity(t("resourceAvailableMemory"), memory)}
    ${pressure(t("resourceMemoryPsi"), admission.memoryPsi)}
    ${pressure(t("resourceIoPsi"), admission.ioPsi)}
    ${measurement(t("resourceContainerLimit"), cgroup.status === "unsupported" ? "unsupported" : cgroup.result, cgroup.limitBytes === null ? "—" : amount(cgroup.availableBytes), cgroup.limitBytes === null ? "—" : amount(cgroup.limitBytes))}
    ${admission.storage.map((entry) => capacity(`${t("resourceFreeStorage")} (${entry.roles.join(", ")})`, entry)).join("")}
    </tbody></table>
    <dl class="kv">${rows.map(([name, value]) => `<dt>${esc(name)}</dt><dd>${esc(value)}</dd>`).join("")}</dl>${admission.findings
      .map(
        (finding) =>
          `<p class="notice warning">${esc(resourceFindingText(finding, t))}</p>`,
      )
      .join("")}`;
}
