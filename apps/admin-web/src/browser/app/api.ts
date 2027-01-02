import { requestError } from "../request-error.js";
import { loginLink, recordSignIn } from "../login-link.js";
import { redirectSessionError } from "../session-gate.js";
import {
  sessionRecovery,
  sessionMatches,
  type SessionRecovery,
} from "../session-recovery.js";
import { storageDiagnosticsPreference } from "@latex-renderer/contracts/storage-diagnostics";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { showAccount } from "../account.js";
import { appLanguage, appMessage } from "./messages.js";
import { sha256Hex } from "../render/bytes.js";
import { storageDiagnosticMessage } from "../render/responses.js";
import { parseSourceTicket, uploadSourceZip } from "../render/source-ticket.js";

export type Fetcher = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

// Importers read the current token. Only this module changes it.
export let csrfToken = "";
export let recoverSession: SessionRecovery;

export function renewCsrfToken(token: string): void {
  csrfToken = token;
}

export function clearCsrfToken(): void {
  csrfToken = "";
}

export async function json(
  fetcher: Fetcher,
  path: string,
  init: RequestInit = {},
  mutationCsrf = csrfToken,
): Promise<unknown> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  headers.set("Accept-Language", appLanguage());
  headers.set("Prefer", storageDiagnosticsPreference);
  headers.set("Cache-Control", "no-store");
  const method = init.method ?? "GET";
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    if (mutationCsrf.length === 0)
      throw new Error(appMessage("reloadThePageToRefreshYour"));
    headers.set("X-CSRF-Token", mutationCsrf);
  }
  const response = await fetcher(path, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    ...init,
    headers,
  });
  if (!response.ok) {
    let cleanupRetention: unknown;
    let code = "HTTP_ERROR",
      message = appMessage("theServerReturnedHttpStatus", {
        status: response.status,
      });
    try {
      const body = (await response.json().catch(requestError)) as {
        error?: {
          code?: string;
          message?: string;
          details?: unknown;
          cleanupRetention?: unknown;
        };
      };
      cleanupRetention = body.error?.cleanupRetention;
      code = body.error?.code ?? code;
      message = storageDiagnosticMessage(
        body.error?.message ?? message,
        body.error?.details,
      );
    } catch {
      // Use the safe status message.
    }
    const error = new Error(message) as Error & {
      code: string;
      status: number;
    };
    if (cleanupRetention) Object.assign(error, { cleanupRetention });
    error.code = code;
    error.status = response.status;
    throw error;
  }
  return response.status === 204
    ? null
    : ((await response.json().catch(requestError)) as unknown);
}

export async function establishSession(fetcher: Fetcher) {
  const response = await fetcher("/auth/session", {
    credentials: "same-origin",
    cache: "no-store",
  });
  if (response.status === 401) {
    location.replace(loginLink());
    return false;
  }
  const session = (await response.json().catch(requestError)) as {
    csrfToken?: string;
    error?: { message?: string; code?: string };
  };
  if (session.error?.code === "IDENTITY_NOT_PROVISIONED") {
    location.replace(loginLink(403) + "&request=1");
    return false;
  }
  if (
    !response.ok ||
    typeof session.csrfToken !== "string" ||
    !session.csrfToken
  )
    throw new Error(session.error?.message ?? appMessage("couldNotSignIn"));
  let profile: unknown;
  try {
    profile = await json(fetcher, "/app/api/v1/me");
  } catch (error) {
    if (redirectSessionError(error)) return false;
    throw error;
  }
  if (!profile || typeof profile !== "object" || Array.isArray(profile))
    throw new Error(appMessage("couldNotSignIn"));
  const me = profile as {
    isAdmin: boolean;
    displayName?: string;
    role?: string;
    userId?: string;
    displayLocale?: DisplayLocale | null;
    resolvedDisplayLocale?: string;
    sourceLimits?: unknown;
  };
  if (!sessionMatches(me, session))
    throw new Error(appMessage("couldNotSignIn"));
  recordSignIn();
  recoverSession = sessionRecovery(
    me,
    "/app/api/v1/me",
    (token, profile) => {
      csrfToken = token;
      showAccount(profile);
    },
    fetcher,
  );
  csrfToken = session.csrfToken;
  const admin = document.querySelector<HTMLElement>("#admin-link");
  if (admin) admin.hidden = !me.isAdmin;
  const phone = document.querySelector<HTMLElement>("#admin-phone");
  if (phone) phone.hidden = !me.isAdmin;
  showAccount(me);
  return me;
}

const requestKeys = new WeakMap<object, Map<string, string>>();
// The earlier request was accepted, but its result can no longer be used.
const goneCodes = [
  "IDEMPOTENT_RESOURCE_GONE",
  "SOURCE_NOT_FOUND",
  "JOB_NOT_FOUND",
];

/**
 * Sends a request with an idempotency key that stays the same for the same
 * owner and body, so that a repeat after a lost response does not run twice.
 * Call `forget` once a repeat must be a new request.
 */
export async function withRequestKey<T>(
  owner: object,
  prefix: string,
  body: string,
  send: (key: string, forget: () => void) => Promise<T>,
): Promise<T> {
  const keys = requestKeys.get(owner) ?? new Map<string, string>();
  requestKeys.set(owner, keys);
  const forget = () => {
    keys.delete(body);
  };
  for (;;) {
    const known = keys.get(body),
      key = known ?? `${prefix}-${crypto.randomUUID()}`;
    keys.set(body, key);
    try {
      return await send(key, forget);
    } catch (error) {
      const { code } = error as { code?: string };
      if (code === undefined || !goneCodes.includes(code)) throw error;
      forget();
      if (known === undefined) throw error;
    }
  }
}

export function createProject(
  fetcher: Fetcher,
  owner: object,
  displayName: string,
) {
  const body = JSON.stringify({ displayName });
  return withRequestKey(owner, "app-project", body, async (key, forget) => {
    const project = (await json(fetcher, "/app/api/v1/projects", {
      method: "POST",
      headers: { "Idempotency-Key": key },
      body,
    })) as { id?: unknown } | null;
    if (typeof project?.id !== "string" || !project.id)
      throw new Error(appMessage("theServerReturnedAnInvalidResponse"));
    forget();
    return { id: project.id, displayName };
  });
}

export async function createSource(
  fetcher: Fetcher,
  bytes: Uint8Array<ArrayBuffer>,
) {
  const sha256 = await sha256Hex(bytes),
    body = JSON.stringify({ size: bytes.length, sha256 });
  return withRequestKey(bytes, "app-source", body, async (key) => {
    const value = await json(fetcher, "/app/api/v1/source-tickets", {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body,
      }),
      ticket = parseSourceTicket(value, location.origin);
    if (ticket.uploadRequired)
      await uploadSourceZip(
        fetcher,
        ticket,
        new Blob([bytes], { type: "application/zip" }),
      );
    return ticket.sourceId;
  });
}

export function parseRender(value: unknown) {
  const row = value as Record<string, unknown>;
  if (
    typeof row.jobId !== "string" ||
    !/^job_[a-f0-9]{32}$/.test(row.jobId) ||
    typeof row.jobTicket !== "string" ||
    typeof row.expiresAt !== "string"
  )
    throw new Error(appMessage("invalidResponseWhenStartingConversion"));
  return {
    jobId: row.jobId,
    jobTicket: row.jobTicket,
    expiresAt: row.expiresAt,
  };
}

export async function retryTicket(fetcher: Fetcher, id: string, key: string) {
  const value = await json(
    fetcher,
    `/app/api/v1/jobs/${encodeURIComponent(id)}/retry`,
    {
      method: "POST",
      headers: { "Idempotency-Key": key },
      body: "{}",
    },
  );
  const retry = parseRender(value);
  if (
    (value as { retryOfJobId?: unknown }).retryOfJobId !== id ||
    retry.jobId === id
  )
    throw new Error(appMessage("invalidResponseWhenStartingConversion"));
  return retry;
}
export async function retryWholeJob(fetcher: Fetcher, id: string, key: string) {
  const retry = await retryTicket(fetcher, id, key);
  location.assign(`/app/jobs/${encodeURIComponent(retry.jobId)}/`);
}

// Only explicit, pre-admission capacity rejections are safe to retry. Keep
// the caller's request body and idempotency key unchanged across attempts.
export async function retryRenderCapacity<T>(
  operation: () => Promise<T>,
  onWait: () => void,
  wait: (milliseconds: number) => Promise<void> = (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const value = error as { code?: string; status?: number } | null;
      const capacity =
        (value?.code === "QUEUE_FULL" && value.status === 503) ||
        (["ACCOUNT_QUEUE_LIMIT", "USER_QUEUE_LIMIT"].includes(
          value?.code ?? "",
        ) &&
          value?.status === 429);
      if (!capacity || attempt >= 5) throw error;
      onWait();
      await wait(Math.min(8_000, 1_000 * 2 ** attempt));
    }
  }
}
