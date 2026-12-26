/**
 * Parse a Retry-After value given in seconds or as an HTTP-date. Returns the
 * delay in milliseconds, or undefined when the value is missing or invalid.
 */
export function retryAfterMs(
  value: string | undefined,
  wallClock: () => number = Date.now,
): number | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  if (/^[0-9]{1,10}$/.test(text)) return Number(text) * 1000;
  // Accept only the RFC 9110 date forms, not arbitrary Date.parse input. The
  // asctime form has no zone and is always GMT.
  const asctime = /^[A-Za-z]{3} [A-Za-z]{3} [ 0-9]{2} [0-9:]{8} [0-9]{4}$/.test(
    text,
  );
  if (!asctime && !/^[A-Za-z]{3,9}, [0-9A-Za-z :-]+ GMT$/.test(text))
    return undefined;
  const at = Date.parse(asctime ? `${text} GMT` : text);
  if (!Number.isFinite(at)) return undefined;
  return Math.max(0, at - wallClock());
}

/** A chosen-size conversion can use 75 seconds, plus time in the queue. */
export const chosenPreviewWaitMs = 100_000;

/** Retry-After is a minimum. Never schedule a read beyond the deadline. */
export function previewRetryDelay(
  attempt: number,
  retryAfter: string | null,
  deadline: number,
): number {
  const backoff = Math.min(2_000 * 2 ** attempt, 8_000);
  const requested = retryAfterMs(retryAfter ?? undefined) ?? 0;
  return Math.max(
    0,
    Math.min(deadline - Date.now(), Math.max(backoff, requested)),
  );
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error("Polling aborted");
}

export function sleep(
  milliseconds: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (signal === undefined)
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
