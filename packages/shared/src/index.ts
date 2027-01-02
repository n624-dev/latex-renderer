import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PUBLIC_ORIGIN } from "./version.js";

export * from "./version.js";
export * from "./branding.js";
export * from "./content-disposition.js";
export * from "./pagination.js";
export * from "./resource-limits.js";
export * from "./retry.js";
import { sleep } from "./retry.js";
export * from "./standalone-proxy.js";
export {
  ApiKeyReceiptUncertainError,
  readApiKeyReceipt,
} from "./api-key-receipt.js";
import {
  DEFAULT_RESOURCE_LIMITS,
  type ResourceLimits,
} from "./resource-limits.js";

/** Keep the direct client, MCP server, and managed launcher fallback order aligned. */
export function clientRendererBaseUrl(
  environment: Readonly<Record<string, string | undefined>>,
): string {
  return clientRendererOverride(environment) ?? PUBLIC_ORIGIN;
}

export function clientRendererOverride(
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined {
  return (
    environment.LATEX_RENDER_BASE_URL ??
    environment.LATEX_RENDER_RENDERER_URL ??
    environment.LATEX_RENDER_GATEWAY_URL
  );
}

export function boundedIntegerEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (
    !Number.isSafeInteger(fallback) ||
    !Number.isSafeInteger(minimum) ||
    !Number.isSafeInteger(maximum) ||
    minimum > maximum ||
    fallback < minimum ||
    fallback > maximum
  )
    throw new Error(`${name} integer environment schema is invalid`);
  const raw = environment[name];
  if (raw === undefined) return fallback;
  if (!/^(?:0|[1-9][0-9]*)$/.test(raw))
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum)
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  return value;
}

export function positiveIntegerEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
  fallback: number,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  return boundedIntegerEnvironment(environment, name, fallback, 1, maximum);
}

export function positiveBytesEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
  fallback: number,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  return positiveIntegerEnvironment(environment, name, fallback, maximum);
}

export function positiveDurationEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
  fallback: number,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  return positiveIntegerEnvironment(environment, name, fallback, maximum);
}

export function validPortEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
  fallback: number,
): number {
  return boundedIntegerEnvironment(environment, name, fallback, 1, 65_535);
}

export function loadResourceLimits(
  environment: Readonly<Record<string, string | undefined>>,
): ResourceLimits {
  const limits = {
    maxUploadBytes: positiveBytesEnvironment(
      environment,
      "MAX_UPLOAD_BYTES",
      DEFAULT_RESOURCE_LIMITS.maxUploadBytes,
    ),
    maxExtractedBytes: positiveBytesEnvironment(
      environment,
      "MAX_EXTRACTED_BYTES",
      DEFAULT_RESOURCE_LIMITS.maxExtractedBytes,
    ),
    maxFileCount: positiveIntegerEnvironment(
      environment,
      "MAX_FILE_COUNT",
      DEFAULT_RESOURCE_LIMITS.maxFileCount,
    ),
    maxZipEntries: positiveIntegerEnvironment(
      environment,
      "MAX_ZIP_ENTRIES",
      DEFAULT_RESOURCE_LIMITS.maxZipEntries,
    ),
  };
  if (limits.maxExtractedBytes < limits.maxUploadBytes)
    throw new Error("MAX_EXTRACTED_BYTES must be at least MAX_UPLOAD_BYTES");
  if (limits.maxZipEntries < limits.maxFileCount)
    throw new Error("MAX_ZIP_ENTRIES must be at least MAX_FILE_COUNT");
  return limits;
}

export type ActorType =
  "user" | "service_account" | "admin_key" | "local" | "system";

export const lockdownError = {
  code: "LOCKDOWN",
  message: "Service temporarily stopped for maintenance.",
} as const;

export function lockdownResponse(requestId?: string): Response {
  return Response.json(
    { error: { ...lockdownError, requestId } },
    {
      status: 503,
      headers: {
        "Cache-Control": "private, no-store",
        "X-Renderer-Error": lockdownError.code,
      },
    },
  );
}

export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number = 500,
    public readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = "AppError";
  }
}

/** Stable code for a request that failed at the connection level. */
export const RENDERER_CONNECTION_FAILED = "RENDERER_CONNECTION_FAILED";

// Connection-level causes that are usually temporary. A read-only request may
// be repeated after one of these.
const retryableConnectionCauses: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "ENETDOWN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);
// Connection failures that are reported with the stable code but not retried,
// because repeating the request soon will not change the answer.
const permanentConnectionCauses: ReadonlySet<string> = new Set([
  "ENOTFOUND",
  "EAI_FAIL",
]);

export function isKnownConnectionCause(value: unknown): value is string {
  return (
    typeof value === "string" &&
    (retryableConnectionCauses.has(value) ||
      permanentConnectionCauses.has(value))
  );
}

/**
 * Return the connection-level cause code of a failed fetch or body read, or
 * undefined for any other error. Aborts, timeouts requested by the caller and
 * unexpected exceptions are never classified as connection failures.
 */
export function connectionFailureCause(error: unknown): string | undefined {
  if (!(error instanceof TypeError)) return undefined;
  const cause: unknown = error.cause;
  if (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    isKnownConnectionCause(cause.code)
  )
    return cause.code;
  return undefined;
}

export const RENDERER_CONNECTION_FAILED_MESSAGE =
  "Connection to the renderer server failed. Check the server URL and network, then retry.";

/**
 * Convert an identifiable connection failure into a stable AppError that
 * keeps the original exception as its cause and the cause code in
 * details.cause. Other errors are returned as is.
 */
export function normalizeConnectionFailure(error: unknown): unknown {
  const cause = connectionFailureCause(error);
  if (cause === undefined) return error;
  const normalized = new AppError(
    RENDERER_CONNECTION_FAILED,
    RENDERER_CONNECTION_FAILED_MESSAGE,
    503,
    { cause },
  );
  Object.defineProperty(normalized, "cause", {
    value: error,
    configurable: true,
    writable: true,
  });
  return normalized;
}

/** Cause code of a normalized or raw connection failure. */
export function connectionFailureCode(error: unknown): string | undefined {
  if (error instanceof AppError) {
    if (error.code !== RENDERER_CONNECTION_FAILED) return undefined;
    const cause = error.details?.cause;
    return typeof cause === "string" ? cause : undefined;
  }
  return connectionFailureCause(error);
}

/**
 * Connection cause code reported by an error: a connection failure itself, or
 * another AppError (such as an uncertain admission) that kept the cause in
 * details.cause.
 */
export function reportedConnectionCause(error: unknown): string | undefined {
  const direct = connectionFailureCode(error);
  if (direct !== undefined || !(error instanceof AppError)) return direct;
  const cause = error.details?.cause;
  return isKnownConnectionCause(cause) ? cause : undefined;
}

/** True when the error is a normalized or raw connection-level failure. */
export function isConnectionFailure(error: unknown): boolean {
  return error instanceof AppError
    ? error.code === RENDERER_CONNECTION_FAILED
    : connectionFailureCause(error) !== undefined;
}

/** True for a connection failure whose cause is usually temporary. */
export function isRetryableConnectionFailure(error: unknown): boolean {
  const cause = connectionFailureCode(error);
  return cause !== undefined && retryableConnectionCauses.has(cause);
}

const retryAfterProperty = Symbol.for("latex-renderer.retryAfter");

/** Keep a response Retry-After value without adding it to public details. */
export function withRetryAfter<T>(error: T, value: string | null): T {
  if (value !== null && typeof error === "object" && error !== null)
    Object.defineProperty(error, retryAfterProperty, {
      value,
      configurable: true,
    });
  return error;
}

/** Read the Retry-After value kept by withRetryAfter. */
export function retryAfterOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const value: unknown = (error as Record<symbol, unknown>)[retryAfterProperty];
  return typeof value === "string" ? value : undefined;
}

/** Bound the wait even when the underlying operation ignores the signal. */
export async function abortable<T>(
  signal: AbortSignal | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  if (!signal) return operation();
  signal.throwIfAborted();
  let onAbort = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      const reason: unknown = signal.reason;
      reject(
        reason instanceof Error
          ? reason
          : new Error("Client operation aborted", { cause: reason }),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([operation(), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export const terminalJobStatuses: ReadonlySet<string> = new Set([
  "succeeded",
  "failed",
  "timeout",
  "canceled",
  "rejected",
  "deleted",
  "expired",
]);

/** List responses may omit artifact inventories. Explicit availability and
 * retention always take precedence over a successful historical stage. */
export function canSelectJobResult(
  job: Record<string, unknown>,
  requirePdf = false,
) {
  const status = String(job.status);
  const explicitPdf = job.pdfAvailable ?? job.pdf_available;
  const pdf =
    explicitPdf === undefined
      ? (job.stages as { pdf?: { status?: string } } | undefined)?.pdf
          ?.status === "succeeded"
      : explicitPdf === true;
  if (
    !(
      ["succeeded", "failed", "timeout", "canceled", "rejected"].includes(
        status,
      ) ||
      (pdf && ["queued", "validating", "running"].includes(status))
    ) ||
    (job.detailAccess !== undefined && job.detailAccess !== "available") ||
    (job.deletion_status !== undefined && job.deletion_status !== "retained") ||
    job.expiredAt != null ||
    job.history_expired_at != null ||
    job.deleted_at != null ||
    job.outputs_expired ||
    job.artifacts_available === false ||
    job.artifactsAvailable === false ||
    (requirePdf && (job.pdf_available === false || job.pdfAvailable === false))
  )
    return false;
  const retention = job.retention as
    { state?: string; deadline?: unknown } | undefined;
  const deadline =
    retention?.deadline ?? job.retentionExpiresAt ?? job.retention_expires_at;
  if (
    retention?.state !== "none" &&
    (deadline != null || retention?.state === "timed") &&
    !(typeof deadline === "string" && Date.parse(deadline) > Date.now())
  )
    return false;
  if (explicitPdf === true) return true;
  if (requirePdf && !pdf && status !== "succeeded") return false;
  if (Array.isArray(job.artifacts) && Array.isArray(job.previews)) {
    if (requirePdf)
      return job.artifacts.some(
        (item: unknown) => (item as { type?: string } | null)?.type === "pdf",
      );
    return job.artifacts.length + job.previews.length > 0;
  }
  return (
    job.artifactsAvailable === true ||
    job.artifacts_available === true ||
    (explicitPdf === undefined && (status === "succeeded" || pdf))
  );
}

export function nextStatusCheck(status: string) {
  return terminalJobStatuses.has(status) ? {} : { nextCheckSeconds: 2 };
}

/** A status read may wait for completion, but expiry returns the last observation.
 * Each read owns its resources only until it resolves. A custom wait may
 * decline the next read by returning false. */
export async function waitForJobStatus<T>(
  read: (signal: AbortSignal) => Promise<T>,
  status: (value: T) => string | undefined,
  seconds: number | undefined,
  signal: AbortSignal,
  waitForNext?: (signal: AbortSignal) => Promise<boolean>,
): Promise<T> {
  signal.throwIfAborted();
  if (!seconds) return read(signal);
  const deadline = new AbortController();
  const combined = AbortSignal.any([signal, deadline.signal]);
  const timer = setTimeout(() => deadline.abort(), seconds * 1000);
  let latest: T | undefined;
  try {
    for (;;) {
      // The deadline limits the waiting. The first read always gets an answer.
      const reading = latest === undefined ? signal : combined;
      latest = await abortable(reading, () => read(reading));
      const state = status(latest);
      if (!state || terminalJobStatuses.has(state)) return latest;
      if (waitForNext) {
        if (!(await waitForNext(combined))) {
          signal.throwIfAborted();
          return latest;
        }
      } else await sleep(seconds === 1 ? 500 : 1000, combined);
    }
  } catch (error) {
    signal.throwIfAborted();
    if (deadline.signal.aborted && latest !== undefined) return latest;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Allowlisted public recovery metadata for preview errors. */
export function publicPreviewErrorDetails(
  error: unknown,
): { previewErrorCode?: string; retryable: boolean } | undefined {
  if (!(error instanceof AppError)) return undefined;
  if (error.code === "PREVIEW_EXPIRED") return { retryable: false };
  if (error.code !== "PREVIEW_FAILED") return undefined;
  const { previewErrorCode, retryable } = error.details ?? {};
  if (typeof previewErrorCode !== "string" || typeof retryable !== "boolean")
    return undefined;
  return { previewErrorCode, retryable };
}

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll("-", "")}`;
}

export function randomSecret(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function parseBearer(header: string | undefined): string {
  if (header === undefined) {
    throw new AppError("UNAUTHORIZED", "Bearer credential is required", 401);
  }
  // HTTP authentication schemes are case-insensitive; RFC 6750 requires
  // one or more SP separators, not arbitrary Unicode/embedded whitespace.
  const parsed = /^[ \t]*Bearer +([A-Za-z0-9._~+/-]+=*)[ \t]*$/i.exec(header);
  const token = parsed?.[1];
  // JavaScript's $ can match immediately before a final newline.
  if (parsed === null || parsed[0] !== header || token === undefined) {
    throw new AppError("UNAUTHORIZED", "Bearer credential is malformed", 401);
  }
  return token;
}

export function exactHttpsOrigin(value: string): string {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  )
    throw new Error("PUBLIC_ORIGIN must be an exact HTTPS origin");
  return url.origin;
}

export function credentialUrl(value: string | URL): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AppError(
      "INVALID_CREDENTIAL_URL",
      "Credential target URL is invalid",
      400,
    );
  }
  if (url.username !== "" || url.password !== "")
    throw new AppError(
      "INVALID_CREDENTIAL_URL",
      "Credential target URL must not contain user information",
      400,
    );
  const hostname = url.hostname.toLowerCase();
  const loopback =
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    throw new AppError(
      "INSECURE_CREDENTIAL_URL",
      "Credential target URL must use HTTPS (HTTP is allowed only for loopback)",
      400,
    );
  return url;
}

export function trustedCredentialUrl(
  value: string | URL,
  trustedOrigins: readonly string[],
): URL {
  const url = credentialUrl(value);
  const origins = new Set(
    trustedOrigins.map((origin) => credentialUrl(origin).origin),
  );
  if (!origins.has(url.origin))
    throw new AppError(
      "UNTRUSTED_CREDENTIAL_ORIGIN",
      "Credential target origin is not trusted",
      400,
    );
  return url;
}

export function assertNever(value: never): never {
  throw new AppError("INTERNAL_ERROR", `Unexpected value: ${String(value)}`);
}

export function safeError(error: unknown): {
  code: string;
  message: string;
  status: number;
} {
  if (error instanceof AppError) {
    return { code: error.code, message: error.message, status: error.status };
  }
  return {
    code: "INTERNAL_ERROR",
    message: "Internal server error",
    status: 500,
  };
}
