// The delay between two status reads of an accepted Job. This module is also
// bundled into the web pages, so it must not import Node.js modules.

export interface ObservedJobStatus {
  status: string;
  errorCode?: string | null | undefined;
}

/** Delay between status reads when nothing suggests a longer one. */
export const defaultStatusIntervalMs = 1_000;
/** Observed resource wait after which the longest step applies. */
export const longResourceWaitAfterMs = 120_000;
// Each delay is drawn from a range, so that clients which started to wait
// together do not keep asking together.
const steps = [
  { minimumMs: 3_000, maximumMs: 5_000 },
  { minimumMs: 10_000, maximumMs: 15_000 },
] as const;

/** Whether the Job is queued until the host has enough resources. */
export function isHostResourceWait(job: ObservedJobStatus): boolean {
  return job.status === "queued" && job.errorCode === "HOST_RESOURCE_WAIT";
}

/**
 * Create the interval policy for one Job. Call the result with each observed
 * status to get the delay before the next read. Any other status ends the wait
 * for resources and returns to `normalMs`. Without a status, after a failed
 * read, the delay is `normalMs` and the observed wait is kept.
 */
export function createStatusInterval(
  options: {
    now?: (() => number) | undefined;
    /** Returns a number from 0 up to 1, like Math.random. */
    random?: (() => number) | undefined;
  } = {},
): (
  job: ObservedJobStatus | undefined,
  normalMs?: number,
  /** The page is not visible: use the next longer step. */
  hidden?: boolean,
) => number {
  const now = options.now ?? Date.now,
    random = options.random ?? Math.random;
  let waitingSince: number | undefined;
  return (job, normalMs = defaultStatusIntervalMs, hidden = false) => {
    if (job === undefined) return normalMs;
    let step = 0;
    if (isHostResourceWait(job)) {
      waitingSince ??= now();
      step = now() - waitingSince >= longResourceWaitAfterMs ? 2 : 1;
    } else waitingSince = undefined;
    if (hidden) step += 1;
    const range = steps[Math.min(step, steps.length) - 1];
    if (range === undefined) return normalMs;
    const { minimumMs, maximumMs } = range;
    return Math.max(
      normalMs,
      Math.round(minimumMs + random() * (maximumMs - minimumMs)),
    );
  };
}
