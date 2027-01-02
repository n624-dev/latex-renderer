import { statusBadge } from "../status.js";
import { dateHtml, formatDate, formatBytes } from "../format.js";
import type {
  AdmissionStatus,
  PsiAssessment,
} from "../../../../../deploy/scripts/host-resources.mjs";
import type { SystemStatus } from "./system-responses.js";
import {
  pressureLimitMessages,
  resourceFindingText,
  idleMeasurement,
  staleReadingMessage,
  systemFinding,
} from "../../../../../packages/server-setup-core/src/resource-finding-view.mjs";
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
  unknown: "resourceUnknown",
  unverified: "resourceNoReading",
  partial: "resourcePartial",
  unavailable: "resourceReadOnly",
};

export interface ShortageLimit {
  minutes: number;
  active: boolean;
  shortageSince: string | null;
}

function findingMessage(t: AdminView["adminMessage"], code: string) {
  const limit = pressureLimitMessages[code];
  if (limit && Object.hasOwn(pressureLimitMessages, code))
    return t("resourcePressureRisk", {
      name: t(
        limit === "memoryPsiLimit" ? "resourceMemoryPsi" : "resourceIoPsi",
      ),
    });
  return resourceFindingText({ code }, t) || t("resourceReview");
}

export function resourceIssues(
  t: AdminView["adminMessage"],
  status: SystemStatus,
) {
  const admission = status.rendering?.admission;
  const issues = new Set<string>();
  const startReasons = status.health?.renderStart.reasons ?? [];
  if (
    status.rendering?.shortageLimit?.active ||
    status.health?.jobIntake.reasons?.includes("resource_shortage")
  )
    issues.add(t("resourceIntakeStopped"));
  if (
    startReasons.includes("measurement_outdated") ||
    (admission?.fresh === false && !idleMeasurement(status))
  )
    issues.add(t(staleReadingMessage(status)));
  for (const reason of [
    ...startReasons.filter((code) =>
      Object.hasOwn(resourceReasonMessages, code),
    ),
    ...(admission?.reasons ?? []),
  ])
    issues.add(t(resourceReasonMessages[reason] ?? "resourceWaitGeneric"));
  for (const { code } of admission?.findings.filter(systemFinding) ?? [])
    issues.add(findingMessage(t, code));
  return [...issues];
}

function hasDataReading(admission: AdmissionStatus | null | undefined) {
  return admission?.storage.some(
    (item) => item.roles.includes("data") && item.availableBytes !== null,
  );
}

function omitContainer({ status, limitBytes }: AdmissionStatus["cgroup"]) {
  // Before the first container starts, only a host limit can be known.
  return (
    status === "unsupported" ||
    (limitBytes === null && (status === "ok" || status === "unidentified"))
  );
}

// The Web response reader accepts null for both values, even though the
// current Worker always reports a numeric requirement.
interface CapacityReading {
  result: string;
  availableBytes: number | null;
  requiredBytes: number | null;
}

function missingCapacity(entry: CapacityReading) {
  return entry.availableBytes === null || entry.requiredBytes === null;
}

export function incompleteReadings(
  admission: AdmissionStatus | null | undefined,
  storageLink = false,
) {
  if (!admission) return storageLink;
  const { memory, memoryPsi, ioPsi, storage, cgroup } = admission;
  return (
    (storageLink && !hasDataReading(admission)) ||
    missingCapacity(memory) ||
    memory.result === "unknown" ||
    [memoryPsi, ioPsi].some(
      (item) =>
        !["off", "unsupported"].includes(item.result) &&
        (item.percent === null ||
          item.result === "unknown" ||
          item.result === "unverified"),
    ) ||
    storage.some(
      (item) => missingCapacity(item) || item.result === "unverified",
    ) ||
    (!omitContainer(cgroup) &&
      (cgroup.status === "failed" ||
        cgroup.result === "unverified" ||
        cgroup.availableBytes === null))
  );
}

/** Renders the last Worker measurement. Unknown values stay unknown; they are
 * never shown as zero. */
export function resourceStatus(
  { adminMessage: t, esc }: Pick<AdminView, "adminMessage" | "esc">,
  admission: AdmissionStatus | null,
  shortageLimit?: ShortageLimit,
  storageLink = false,
): string {
  const locale = document.documentElement.lang || "en";
  const storageHint = storageLink
    ? `<p class="small">${esc(t(hasDataReading(admission) ? "storageAlertThreshold" : "storageReadingMissing"))}</p>`
    : "";
  if (!admission)
    return (
      storageHint || `<p class="muted">${esc(t("resourceNotMeasured"))}</p>`
    );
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
  const valueHeading = admission.fresh ? "currentValue" : "resourceLastReading";
  const resultHeading = admission.fresh ? "result" : "resourceLastResult";
  const result = (value: string) => {
    if (!admission.fresh && value === "met") return t("resourceWasMet");
    if (!admission.fresh && value === "blocked") return t("resourceWasBlocked");
    return t(resultMessages[value] ?? "unknown");
  };
  function measurement(
    label: string,
    state: string,
    current?: string,
    condition?: string,
    failingSince?: string,
  ) {
    const note = failingSince
      ? dateHtml(time(failingSince), (stamp) =>
          t("resourceFailingSince", { time: stamp }),
        )
      : "";
    const icon =
      state === "met"
        ? "success"
        : state === "blocked" || state === "unavailable"
          ? "warning"
          : state === "off"
            ? "disabled"
            : "info";
    return `<tr role="row"><td class="main" role="cell">${esc(label)}</td><td role="cell"${current === undefined ? ' colspan="3"' : ""}>${statusBadge(icon, result(state))}</td>${current === undefined ? "" : `<td class="num named" data-label="${esc(t(valueHeading))}" role="cell">${esc(current)}</td><td class="num sub named" data-label="${esc(t("resourceCondition"))}" role="cell">${esc(condition)}</td>`}</tr>${note ? `<tr class="measurement-note" role="row"><td role="cell" colspan="4">${note}</td></tr>` : ""}`;
  }
  function pressure(
    label: string,
    { percent, limit, result: state, failingSince, status }: PsiAssessment,
  ) {
    if (
      state === "unsupported" ||
      (status === "unsupported" && state === "off")
    )
      return "";
    return measurement(
      label,
      state === "met" && percent === null ? "unverified" : state,
      percent === null ||
        state === "unverified" ||
        state === "unknown" ||
        (state === "off" && status === "failed")
        ? t("unknown")
        : `${percent}%`,
      limit === "off"
        ? t("resourceOff")
        : t("resourceBelow", { value: `${limit}%` }),
      failingSince,
    );
  }
  function capacity(label: string, entry: CapacityReading) {
    return measurement(
      label,
      entry.result === "met" && missingCapacity(entry)
        ? entry.availableBytes === null
          ? "unverified"
          : "partial"
        : entry.result,
      amount(entry.availableBytes),
      entry.requiredBytes === null
        ? t("unknown")
        : t("resourceRequired", { value: amount(entry.requiredBytes) }),
    );
  }
  const { memory, cgroup } = admission;
  const container = () => {
    if (omitContainer(cgroup)) return "";
    const label = t("resourceContainerLimit");
    if (cgroup.limitBytes === null) return measurement(label, cgroup.result);
    const title = `${label} (${amount(cgroup.limitBytes)})`;
    return capacity(title, {
      result:
        cgroup.result === "unverified" && cgroup.availableBytes !== null
          ? "partial"
          : cgroup.result,
      availableBytes: cgroup.availableBytes,
      requiredBytes: memory.requiredBytes,
    });
  };
  const rows: [string, string][] = [
    ...((admission.fresh && !incompleteReadings(admission, storageLink)) ||
    admission.reasons.length
      ? [
          [
            t(admission.fresh ? "resourceCondition" : "resourceLastResult"),
            admission.reasons
              .map((reason) => t(resourceReasonMessages[reason] ?? "unknown"))
              .join(" ") || t("resourceReady"),
          ] satisfies [string, string],
        ]
      : []),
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
  ];
  const measured = `<p class="small muted">${esc(t("resourceMeasuredAt"))} <time datetime="${esc(admission.checkedAt)}">${esc(time(admission.checkedAt))}</time>${!admission.fresh ? `<br>${esc(t("resourceRemeasure"))}` : ""}</p>`;
  return `${storageHint}${measured}<table class="list stack" role="table"><thead role="rowgroup"><tr role="row">${(["target", resultHeading, valueHeading, "resourceCondition"] as const).map((key) => `<th role="columnheader">${esc(t(key))}</th>`).join("")}</tr></thead><tbody role="rowgroup">
    ${capacity(t("resourceAvailableMemory"), memory)}
    ${pressure(t("resourceMemoryPsi"), admission.memoryPsi)}
    ${pressure(t("resourceIoPsi"), admission.ioPsi)}
    ${container()}
    ${admission.storage.map((entry) => capacity(`${t("resourceFreeStorage")} (${entry.roles.map((role) => (role === "data" ? t("storageDataArea") : "Docker")).join(", ")})`, entry)).join("")}
    </tbody></table>
    ${rows.length ? `<dl class="kv">${rows.map(([name, value]) => `<dt>${esc(name)}</dt><dd>${esc(value)}</dd>`).join("")}</dl>` : ""}${admission.findings
      .filter(systemFinding)
      .map(
        (finding) =>
          `<p class="notice warning">${esc(findingMessage(t, finding.code))}${finding.requiredBytes !== undefined && finding.totalBytes !== undefined ? ` (${esc(amount(finding.requiredBytes))} &gt; ${esc(amount(finding.totalBytes))})` : ""}</p>`,
      )
      .join("")}`;
}
