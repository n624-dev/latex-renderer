// A queued Job that waits for host resources stores this language-neutral
// record in its error message. The parenthesized part carries the reason code
// and numbers. The rest is a neutral English fallback for clients that show
// the message as text. Clients localize the record with their own catalogs.

export const hostResourceWaitReasons = [
  "memory_low",
  "memory_pressure",
  "io_pressure",
  "metrics_unavailable",
] as const;
export type HostResourceWaitReason = (typeof hostResourceWaitReasons)[number];

export interface HostResourceWait {
  reason: HostResourceWaitReason;
  /** Available memory in MiB, or null when the host cannot report it. */
  availableMiB: number | null;
  /** Memory in MiB that must be available before the Job starts. */
  requiredMiB: number;
  /** Whether the Job has waited longer than the configured wait threshold. */
  longWait: boolean;
}

const startsAutomatically =
  "The Job starts automatically when resources are available. Cancel it if it is no longer needed.";
const waitedLong =
  "The Job has waited a long time; waiting alone does not fail it. Cancel it if it is no longer needed.";

export function formatHostResourceWait(wait: HostResourceWait): string {
  const available =
    wait.availableMiB === null ? "unknown" : String(wait.availableMiB);
  return `Waiting for host resources (reason=${wait.reason}; availableMiB=${available}; requiredMiB=${wait.requiredMiB}; longWait=${wait.longWait}). ${wait.longWait ? waitedLong : startsAutomatically}`;
}

const canonical =
  /^Waiting for host resources \(reason=(memory_low|memory_pressure|io_pressure|metrics_unavailable); availableMiB=(0|[1-9][0-9]*|unknown); requiredMiB=(0|[1-9][0-9]*); longWait=(true|false)\)\./;

// Earlier Workers stored a Japanese sentence. Existing databases still contain
// it, so it is read back into the same record.
const legacyReasons: Readonly<Record<string, HostResourceWaitReason>> = {
  空きメモリ不足: "memory_low",
  メモリ回収の負荷が高い: "memory_pressure",
  "ディスクI/Oの負荷が高い": "io_pressure",
  メモリ情報を取得できない: "metrics_unavailable",
};
const legacy =
  /^(空きメモリ不足|メモリ回収の負荷が高い|ディスクI\/Oの負荷が高い|メモリ情報を取得できない)のため開始待機中です。利用可能メモリ: (?:([0-9]+)MiB|不明)、開始条件: ([0-9]+)MiB。(長時間待機しています)?/;

export function parseHostResourceWait(
  message: string | null | undefined,
): HostResourceWait | undefined {
  if (!message) return undefined;
  const current = canonical.exec(message);
  if (current)
    return waitRecord(
      current[1] as HostResourceWaitReason,
      current[2] === "unknown" ? undefined : current[2],
      current[3],
      current[4] === "true",
    );
  const previous = legacy.exec(message);
  const reason = previous?.[1] === undefined ? undefined : legacyReasons[previous[1]];
  if (!previous || !reason) return undefined;
  return waitRecord(reason, previous[2], previous[3], previous[4] !== undefined);
}

function waitRecord(
  reason: HostResourceWaitReason,
  available: string | undefined,
  required: string | undefined,
  longWait: boolean,
): HostResourceWait | undefined {
  const availableMiB = available === undefined ? null : Number(available);
  const requiredMiB = Number(required);
  if (
    !Number.isSafeInteger(requiredMiB) ||
    (availableMiB !== null && !Number.isSafeInteger(availableMiB))
  )
    return undefined;
  return { reason, availableMiB, requiredMiB, longWait };
}

export const hostResourceWaitMessageKeys = [
  "resourceWaitGeneric",
  "resourceWaitUnrecognized",
  "resourceWaitMemoryLow",
  "resourceWaitMemoryPressure",
  "resourceWaitIoPressure",
  "resourceWaitMetricsUnavailable",
  "resourceWaitMemory",
  "resourceWaitMemoryUnknown",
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
  const numbers = new Intl.NumberFormat(locale);
  const fill = (
    key: HostResourceWaitMessage,
    values: Readonly<Record<string, string>> = {},
  ) =>
    template(key).replaceAll(
      /\{([a-zA-Z][a-zA-Z0-9]*)\}/g,
      (match, name: string) =>
        Object.hasOwn(values, name) ? (values[name] ?? match) : match,
    );
  const wait = parseHostResourceWait(message);
  if (!wait)
    return message
      ? fill("resourceWaitUnrecognized", { details: message })
      : fill("resourceWaitGeneric");
  const required = numbers.format(wait.requiredMiB);
  const sentences = [
    fill(reasonMessages[wait.reason]),
    wait.availableMiB === null
      ? fill("resourceWaitMemoryUnknown", { required })
      : fill("resourceWaitMemory", {
          available: numbers.format(wait.availableMiB),
          required,
        }),
    fill(wait.longWait ? "resourceWaitLong" : "resourceWaitStartsAutomatically"),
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
    "Waiting for server resources because memory information is unavailable.",
  resourceWaitMemory:
    "Available memory: {available} MiB. Required to start: {required} MiB.",
  resourceWaitMemoryUnknown:
    "Available memory: unknown. Required to start: {required} MiB.",
  resourceWaitStartsAutomatically:
    "The Job starts automatically when resources are available. You can cancel it if it is no longer needed.",
  resourceWaitLong:
    "The Job has been waiting a long time, but waiting alone does not make it fail. You can cancel it if it is no longer needed.",
};
