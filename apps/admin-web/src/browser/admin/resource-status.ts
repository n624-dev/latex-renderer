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
  const mib = (bytes: number | null) =>
    bytes === null ? t("unknown") : `${Math.floor(bytes / 1024 ** 2)} MiB`;
  const time = (value: string) => new Date(value).toLocaleString(locale);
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
  const join = (...parts: (string | false | undefined)[]) =>
    parts.filter(Boolean).join(" · ");
  const pressure = ({
    percent,
    limit,
    result: state,
    failingSince,
  }: PsiAssessment) =>
    join(
      percent === null ? undefined : `${percent}%`,
      limit !== "off" && t("resourceLimit", { value: `${limit}%` }),
      result(state),
      failingSince !== undefined &&
        t("resourceFailingSince", { time: time(failingSince) }),
    );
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
              : join(
                  t(
                    shortageLimit.active
                      ? "shortageLimitActive"
                      : "shortageLimitInactive",
                  ),
                  t("resourceLimit", {
                    value: new Intl.NumberFormat(locale, {
                      style: "unit",
                      unit: "minute",
                    }).format(shortageLimit.minutes),
                  }),
                ),
          ] satisfies [string, string],
        ]),
    [
      t("resourceMeasuredAt"),
      join(
        time(admission.checkedAt),
        !admission.fresh && t("resourceNotCurrent"),
      ),
    ],
    [
      t("resourceAvailableMemory"),
      join(
        mib(memory.availableBytes),
        t("resourceRequired", { value: mib(memory.requiredBytes) }),
        result(memory.result),
      ),
    ],
    [t("resourceMemoryPsi"), pressure(admission.memoryPsi)],
    [t("resourceIoPsi"), pressure(admission.ioPsi)],
    [
      t("resourceContainerLimit"),
      cgroup.status === "unsupported"
        ? t("resourceUnsupported")
        : join(
            cgroup.limitBytes !== null &&
              `${mib(cgroup.availableBytes)} / ${mib(cgroup.limitBytes)}`,
            result(cgroup.result),
          ),
    ],
    ...admission.storage.map((entry): [string, string] => [
      `${t("resourceFreeStorage")} (${entry.roles.join(", ")})`,
      join(
        mib(entry.availableBytes),
        t("resourceRequired", { value: mib(entry.requiredBytes) }),
        result(entry.result),
      ),
    ]),
  ];
  return `<dl class="details">${rows.map(([name, value]) => `<dt>${esc(name)}</dt><dd>${esc(value)}</dd>`).join("")}</dl>${admission.findings
    .map(
      (finding) =>
        `<p class="notice warning">${esc(resourceFindingText(finding, t))}</p>`,
    )
    .join("")}`;
}
