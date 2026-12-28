// A queued Job that waits for host resources stores this language-neutral
// record in its error message. The parenthesized part carries the reason code.
// The rest is a neutral English fallback for clients that show the message as
// text. Clients localize the record with their own catalogs. Measured host
// values are only available to administrators, so the record has none.

export const hostResourceWaitReasons = [
  "memory_low",
  "memory_pressure",
  "io_pressure",
  "metrics_unavailable",
  "storage_low",
  "storage_unavailable",
] as const;
export type HostResourceWaitReason = (typeof hostResourceWaitReasons)[number];

export function isHostBusy(reason: unknown): boolean {
  return reason === "memory_low" || reason === "memory_pressure" ||
    reason === "io_pressure" || reason === "storage_low";
}

export interface HostResourceWait {
  reason: HostResourceWaitReason;
  /** Whether the Job has waited longer than the configured wait threshold. */
  longWait: boolean;
}

const startsAutomatically =
  "The Job starts automatically when resources are available. Cancel it if it is no longer needed.";
const waitedLong =
  "The Job has waited a long time; waiting alone does not fail it. Cancel it if it is no longer needed.";

export function formatHostResourceWait(wait: HostResourceWait): string {
  return `Waiting for host resources (reason=${wait.reason}; longWait=${wait.longWait}). ${wait.longWait ? waitedLong : startsAutomatically}`;
}

// Workers before v1.10.0 also stored the available and required memory.
const canonical = new RegExp(
  `^Waiting for host resources \\(reason=(${hostResourceWaitReasons.join("|")}); (?:availableMiB=(?:[0-9]+|unknown); requiredMiB=[0-9]+; )?longWait=(true|false)\\)\\.`,
);

// Earlier Workers stored a Japanese sentence. Existing databases still contain
// it, so it is read back into the same record.
const legacyReasons: Readonly<Record<string, HostResourceWaitReason>> = {
  空きメモリ不足: "memory_low",
  メモリ回収の負荷が高い: "memory_pressure",
  "ディスクI/Oの負荷が高い": "io_pressure",
  メモリ情報を取得できない: "metrics_unavailable",
};
const legacy =
  /^(空きメモリ不足|メモリ回収の負荷が高い|ディスクI\/Oの負荷が高い|メモリ情報を取得できない)のため開始待機中です。利用可能メモリ: (?:[0-9]+MiB|不明)、開始条件: [0-9]+MiB。(長時間待機しています)?/;

export function parseHostResourceWait(
  message: string | null | undefined,
): HostResourceWait | undefined {
  if (!message) return undefined;
  const current = canonical.exec(message);
  if (current)
    return {
      reason: current[1] as HostResourceWaitReason,
      longWait: current[2] === "true",
    };
  const previous = legacy.exec(message);
  const reason = previous?.[1] === undefined ? undefined : legacyReasons[previous[1]];
  if (!previous || !reason) return undefined;
  return { reason, longWait: previous[2] !== undefined };
}

export const hostResourceWaitMessageKeys = [
  "resourceWaitGeneric",
  "resourceWaitUnrecognized",
  "resourceWaitMemoryLow",
  "resourceWaitMemoryPressure",
  "resourceWaitIoPressure",
  "resourceWaitMetricsUnavailable",
  "resourceWaitStorageLow",
  "resourceWaitStorageUnavailable",
  "resourceWaitStartsAutomatically",
  "resourceWaitLong",
] as const;
export type HostResourceWaitMessage =
  (typeof hostResourceWaitMessageKeys)[number];

const reasonMessages: Readonly<
  Record<HostResourceWaitReason, HostResourceWaitMessage>
> = {
  memory_low: "resourceWaitMemoryLow",
  memory_pressure: "resourceWaitMemoryPressure",
  io_pressure: "resourceWaitIoPressure",
  metrics_unavailable: "resourceWaitMetricsUnavailable",
  storage_low: "resourceWaitStorageLow",
  storage_unavailable: "resourceWaitStorageUnavailable",
};

/**
 * Builds the localized wait description from a stored error message.
 * `template` returns the catalog text for a key in the display language.
 * Text that is not a recognized record is shown as untranslated details.
 */
export function describeHostResourceWait(
  message: string | null | undefined,
  template: (key: HostResourceWaitMessage) => string,
  locale: string,
): string {
  const wait = parseHostResourceWait(message);
  if (!wait)
    return message
      ? template("resourceWaitUnrecognized").replace("{details}", () => message)
      : template("resourceWaitGeneric");
  const sentences = [
    template(reasonMessages[wait.reason]),
    template(wait.longWait ? "resourceWaitLong" : "resourceWaitStartsAutomatically"),
  ];
  // Chinese and Japanese sentences end with a full-width stop and are not
  // separated by spaces.
  return sentences.join(/^(?:ja|zh)\b/i.test(locale) ? "" : " ");
}

export const hostResourceWaitEnglish: Readonly<
  Record<HostResourceWaitMessage, string>
> = {
  resourceWaitGeneric: "Waiting for server resources.",
  resourceWaitUnrecognized: "Waiting for server resources: {details}",
  resourceWaitMemoryLow: "Waiting for server resources because free memory is low.",
  resourceWaitMemoryPressure:
    "Waiting for server resources because memory reclaim pressure is high.",
  resourceWaitIoPressure:
    "Waiting for server resources because disk I/O pressure is high.",
  resourceWaitMetricsUnavailable:
    "Waiting for server resources because resource information is unavailable.",
  resourceWaitStorageLow:
    "Waiting for server resources because free storage is low.",
  resourceWaitStorageUnavailable:
    "Waiting for server resources because storage is not writable.",
  resourceWaitStartsAutomatically:
    "The Job starts automatically when resources are available. You can cancel it if it is no longer needed.",
  resourceWaitLong:
    "The Job has been waiting a long time, but waiting alone does not make it fail. You can cancel it if it is no longer needed.",
};

/** MCP never needs the raw Worker record, even from a legacy database. */
export function mcpJobWait(job: { status?: unknown; errorCode?: unknown; errorMessage?: unknown }, busy: string) {
  if (job.status !== "queued" || job.errorCode !== "HOST_RESOURCE_WAIT") return;
  const wait = typeof job.errorMessage === "string" ? parseHostResourceWait(job.errorMessage) : undefined;
  job.errorMessage = isHostBusy(wait?.reason) ? busy : null;
}
