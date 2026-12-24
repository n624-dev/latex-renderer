import { AppError } from "@latex-renderer/shared";

// Node timers clamp delays above this value to 1 ms, which would end the
// operation at once instead of after the requested deadline.
export const maximumClientOperationTimeoutMs = 2_147_483_647;

export function validateClientOperationTimeout(value: number): number {
  if (
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > maximumClientOperationTimeoutMs
  )
    throw new AppError(
      "INVALID_CLIENT_OPERATION_TIMEOUT",
      `Client operation timeout must be a positive integer of at most ${maximumClientOperationTimeoutMs} ms`,
      400,
    );
  return value;
}

export async function withClientOperationDeadline<T>(
  operation: (signal: AbortSignal, remainingMs: () => number) => Promise<T>,
  options: {
    signal?: AbortSignal | undefined;
    timeoutMs?: number | undefined;
  } = {},
): Promise<T> {
  const timeoutMs = validateClientOperationTimeout(
    options.timeoutMs ?? 30 * 60_000,
  );
  const deadline = performance.now() + timeoutMs;
  const controller = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;
  const timer = setTimeout(
    () =>
      controller.abort(
        new AppError(
          "CLIENT_OPERATION_TIMEOUT",
          "The local operation timed out. Check the status of any accepted Job before submitting again.",
          504,
        ),
      ),
    timeoutMs,
  );
  timer.unref();
  try {
    signal.throwIfAborted();
    return await operation(signal, () => deadline - performance.now());
  } catch (error) {
    if (signal.aborted && !(error instanceof AppError))
      signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
