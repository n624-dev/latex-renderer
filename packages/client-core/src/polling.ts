import type {
  JobResponse,
  SourceRenderResponse,
} from "@latex-renderer/contracts";
import {
  abortable,
  AppError,
  isRetryableConnectionFailure,
  retryAfterOf,
} from "@latex-renderer/shared";
import type { ClientTransport, RenderOptions } from "./index.js";
import { createJobTicketAccess } from "./job-ticket-access.js";
import {
  createStatusInterval,
  defaultStatusIntervalMs,
  isHostResourceWait,
} from "./status-interval.js";

const terminalStatuses = new Set([
  "succeeded",
  "failed",
  "timeout",
  "canceled",
  "rejected",
  "deleted",
  "expired",
]);

/**
 * Keep both the status request and any injected/custom transport bounded.
 * Without an explicit interval, status reads become less frequent while the
 * Job waits for host resources.
 */
export async function pollUntilTerminal(
  client: Pick<ClientTransport, "job" | "renewJobTicket">,
  ticket: SourceRenderResponse,
  options: RenderOptions,
  ready?: (job: JobResponse) => boolean,
): Promise<{ job: JobResponse; jobTicket: string; ticketExpiresAt: string }> {
  const interval = options.pollIntervalMs ?? defaultStatusIntervalMs,
    timeout = options.pollTimeoutMs,
    now = options.now ?? Date.now,
    customSleep = options.sleep;
  if (timeout !== undefined && (!Number.isSafeInteger(timeout) || timeout <= 0))
    throw new AppError(
      "INVALID_POLL_TIMEOUT",
      "Poll timeout must be a positive integer",
      400,
    );
  if (
    !Number.isSafeInteger(interval) ||
    interval < 0 ||
    interval > 2_147_483_647
  )
    throw new AppError(
      "INVALID_POLL_INTERVAL",
      "Poll interval must be a nonnegative integer",
      400,
    );
  const startedAt = now(),
    controller = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;
  let lastStatus: JobResponse["status"] | undefined;
  const timeoutError = () =>
    new AppError(
      "RENDER_POLL_TIMEOUT",
      "Local status-wait timeout. This client did not cancel the server Job; check its status or cancel it explicitly",
      504,
      { jobId: ticket.jobId, lastStatus: lastStatus ?? null },
    );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const assertDeadline = () => {
    if (timeout !== undefined && now() - startedAt >= timeout)
      controller.abort(timeoutError());
    signal.throwIfAborted();
  };
  const scheduleDeadline = () => {
    if (timeout === undefined) return;
    // Node timers clamp oversized delays to 1 ms; schedule long deadlines in
    // bounded slices rather than accidentally timing out immediately.
    timer = setTimeout(
      () => {
        const remaining = timeout - (now() - startedAt);
        if (remaining <= 0) controller.abort(timeoutError());
        else scheduleDeadline();
      },
      Math.max(1, Math.min(timeout - (now() - startedAt), 2_147_483_647)),
    );
  };
  const access = createJobTicketAccess(client, ticket, { now, signal });
  const wait = (milliseconds: number) =>
    waitFor(milliseconds, signal, customSleep);
  const readStatus = (jobTicket: string): Promise<JobResponse> =>
    readStatusWithRetry(
      () => client.job(ticket.jobId, jobTicket, { signal }),
      {
        signal,
        assertDeadline,
        remainingMs: () =>
          timeout === undefined ? undefined : timeout - (now() - startedAt),
        wait,
      },
    );
  const adaptiveInterval = createStatusInterval({
    now,
    random: options.random,
  });
  const nextDelay = (job: JobResponse): number => {
    if (options.pollIntervalMs !== undefined) return interval;
    const delay = adaptiveInterval(job, interval);
    if (delay <= interval) return delay;
    // Still read the status once shortly before a known deadline, as with the
    // normal interval.
    const remaining = Math.min(
      timeout === undefined ? Infinity : timeout - (now() - startedAt),
      options.remainingMs?.() ?? Infinity,
    );
    return Math.min(delay, Math.max(interval, remaining - interval));
  };
  scheduleDeadline();
  try {
    for (;;) {
      assertDeadline();
      const job = await access.read(readStatus);
      assertDeadline();
      lastStatus = job.status;
      options.onEvent?.({
        type: "job.status",
        jobId: ticket.jobId,
        status: job.status,
        ...(isHostResourceWait(job) && job.errorMessage
          ? { resourceWait: job.errorMessage }
          : {}),
      });
      if (terminalStatuses.has(job.status) || ready?.(job) === true)
        return {
          job,
          jobTicket: access.credential.jobTicket,
          ticketExpiresAt: access.credential.expiresAt,
        };
      await wait(nextDelay(job));
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface StatusReadRetryOptions {
  signal?: AbortSignal | undefined;
  /** Throw when the caller's deadline or signal has ended. */
  assertDeadline: () => void;
  /** Milliseconds left before the caller's deadline, if it has one. */
  remainingMs?: () => number | undefined;
  wait: (milliseconds: number) => Promise<void>;
}

const maxStatusReadRetries = 5;
const maxBackoffMs = 8000;
/** Upper bound for a server-requested delay before the next status read. */
export const maxStatusRetryAfterMs = 30_000;

/**
 * Read Job status, repeating only this read-only request after a transient
 * failure. Job creation, upload, ticket renewal and artifact verification are
 * never repeated here. Retries stay bounded even without an overall deadline.
 */
export async function readStatusWithRetry<T>(
  read: () => Promise<T>,
  options: StatusReadRetryOptions,
): Promise<T> {
  for (let retries = 0; ; retries++) {
    options.assertDeadline();
    try {
      return await abortable(options.signal, read);
    } catch (error) {
      options.assertDeadline();
      const remaining = options.remainingMs?.();
      if (
        retries >= maxStatusReadRetries ||
        !isTransientStatusError(error) ||
        (remaining !== undefined && remaining <= 0)
      )
        throw error;
      let delay = Math.min(1000 * 2 ** retries, maxBackoffMs);
      const requested = retryAfterMs(retryAfterOf(error));
      if (requested !== undefined)
        delay = Math.max(delay, Math.min(requested, maxStatusRetryAfterMs));
      if (remaining !== undefined) delay = Math.min(delay, remaining);
      await options.wait(delay);
    }
  }
}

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
  const asctime = /^[A-Za-z]{3} [A-Za-z]{3} [ 0-9]{2} [0-9:]{8} [0-9]{4}$/.test(text);
  if (!asctime && !/^[A-Za-z]{3,9}, [0-9A-Za-z :-]+ GMT$/.test(text))
    return undefined;
  const at = Date.parse(asctime ? `${text} GMT` : text);
  if (!Number.isFinite(at)) return undefined;
  return Math.max(0, at - wallClock());
}

/** Wait for a retry delay, ending early when the signal is aborted. */
export async function waitFor(
  milliseconds: number,
  signal: AbortSignal | undefined,
  customSleep?: (milliseconds: number) => Promise<void>,
): Promise<void> {
  if (customSleep !== undefined)
    await abortable(signal, () => customSleep(milliseconds));
  else await sleep(milliseconds, signal);
}

// GATEWAY_ERROR and GATEWAY_TIMEOUT are the structured failures a gateway
// returns when it cannot reach, or times out waiting for, its upstream.
const transientStatusCodes = new Set([
  "HTTP_ERROR",
  "INVALID_RESPONSE",
  "GATEWAY_ERROR",
  "GATEWAY_TIMEOUT",
]);
// Unstructured codes for a response that is not one of this service's JSON
// errors, such as an HTML page from a proxy or CDN in front of the server.
const unstructuredStatusCodes = new Set(["HTTP_ERROR", "INVALID_RESPONSE"]);
// The renderer reports planned maintenance with this 503 code.
const unavailableStatusCodes = new Set(["MAINTENANCE"]);
// Request rate limits from the renderer's forwarding route, or an unstructured
// 429 page from a reverse proxy.
const rateLimitStatusCodes = new Set([
  "RATE_LIMITED",
  "HTTP_ERROR",
  "INVALID_RESPONSE",
]);

export function isTransientStatusError(error: unknown): boolean {
  if (isRetryableConnectionFailure(error)) return true;
  if (!(error instanceof AppError)) return false;
  if ([502, 503, 504].includes(error.status) && transientStatusCodes.has(error.code))
    return true;
  // 520-524 are CDN origin connection and timeout failures.
  if (error.status >= 520 && error.status <= 524)
    return unstructuredStatusCodes.has(error.code);
  if (error.status === 503) return unavailableStatusCodes.has(error.code);
  if (error.status === 429) return rateLimitStatusCodes.has(error.code);
  return false;
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error("Polling aborted");
}

function sleep(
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
