import {
  sameIdentity,
  sessionMatches,
  type Identity,
} from "../session-recovery.js";
import type { BrowserSourceRenderTicket } from "./api.js";
import { RenderDiagnostic } from "../render/diagnostics.js";
import {
  type RenderFetch,
  responseError,
  responseJson,
} from "../render/responses.js";

export interface RenewableAdminJobTicket {
  jobId: string;
  jobTicket: string;
  expiresAt?: string;
  renewal?: Promise<void>;
}

// Shared by polling, cancellation and both artifact download paths. An expired
// bearer is retried once; concurrent operations share the same renewal.
export async function withAdminJobTicket<T>(
  fetcher: RenderFetch,
  origin: string,
  csrfToken: string,
  access: RenewableAdminJobTicket,
  operation: (ticket: string) => Promise<T>,
  onCsrfToken?: (csrfToken: string) => void,
  owner?: Identity,
  signal?: AbortSignal | null,
  background = false,
): Promise<T> {
  const renew = async () => {
    signal?.throwIfAborted();
    access.renewal ??= (async () => {
      const deadline = AbortSignal.timeout(30_000);
      const headers: Record<string, string> = background
        ? { "X-Background-Refresh": "1" }
        : {};
      const request = (csrf: string) =>
        fetcher(
          new URL(
            `/admin/api/v1/jobs/${encodeURIComponent(access.jobId)}/access-ticket`,
            origin,
          ),
          {
            method: "POST",
            signal: deadline,
            credentials: "same-origin",
            cache: "no-store",
            redirect: "error",
            referrerPolicy: "no-referrer",
            headers: {
              ...headers,
              "X-CSRF-Token": csrf,
              "Content-Type": "application/json",
            },
            body: "{}",
          },
        );
      let response = await request(csrfToken);
      if (response.status === 403) {
        const error = await responseError(response);
        if ((error as Error & { code?: string }).code !== "CSRF_TOKEN_REQUIRED")
          throw error;
        const read = async (path: string) =>
          responseJson(
            await fetcher(new URL(path, origin), {
              headers,
              signal: deadline,
              credentials: "same-origin",
              cache: "no-store",
              redirect: "error",
            }),
          );
        const session = (await read("/auth/session")) as {
          csrfToken?: unknown;
        } | null;
        if (
          typeof session?.csrfToken !== "string" ||
          !session.csrfToken ||
          (owner &&
            (!sessionMatches(owner, session) ||
              !sameIdentity(owner, await read("/admin/api/v1/me"))))
        )
          throw new RenderDiagnostic(
            "SESSION_UNCONFIRMED",
            "Session could not be confirmed after signing in again",
          );
        deadline.throwIfAborted();
        onCsrfToken?.(session.csrfToken);
        response = await request(session.csrfToken);
      }
      const value = (await responseJson(
        response,
      )) as Partial<BrowserSourceRenderTicket>;
      if (
        value.jobId !== access.jobId ||
        typeof value.jobTicket !== "string" ||
        !value.jobTicket ||
        typeof value.expiresAt !== "string" ||
        !Number.isFinite(Date.parse(value.expiresAt)) ||
        Date.parse(value.expiresAt) <= Date.now()
      )
        throw new RenderDiagnostic(
          "INVALID_RESPONSE",
          "Invalid job ticket renewal",
        );
      deadline.throwIfAborted();
      access.jobTicket = value.jobTicket;
      access.expiresAt = value.expiresAt;
    })().finally(() => {
      delete access.renewal;
    });
    const pending = access.renewal;
    if (!signal) return pending;
    // A hidden tab can interrupt the first waiter while other callers
    // still need the same renewal.
    let stop!: () => void;
    const interrupted = new Promise<void>((resolve) => {
      stop = resolve;
      signal.addEventListener("abort", stop, { once: true });
    });
    try {
      await Promise.race([pending, interrupted]);
      signal.throwIfAborted();
    } finally {
      signal.removeEventListener("abort", stop);
    }
  };
  signal?.throwIfAborted();
  if (access.expiresAt && Date.parse(access.expiresAt) <= Date.now())
    await renew();
  const used = access.jobTicket;
  try {
    return await operation(used);
  } catch (error) {
    if ((error as { status?: number } | null)?.status !== 401) throw error;
    if (access.jobTicket === used) await renew();
    signal?.throwIfAborted();
    return operation(access.jobTicket);
  }
}
