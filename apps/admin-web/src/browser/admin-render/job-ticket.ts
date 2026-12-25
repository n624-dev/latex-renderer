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
): Promise<T> {
  const renew = async () => {
    access.renewal ??= (async () => {
      const request = (csrf: string) =>
        fetcher(
          new URL(
            `/admin/api/v1/jobs/${encodeURIComponent(access.jobId)}/access-ticket`,
            origin,
          ),
          {
            method: "POST",
            credentials: "same-origin",
            cache: "no-store",
            redirect: "error",
            referrerPolicy: "no-referrer",
            headers: {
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
        const session = (await responseJson(
          await fetcher(new URL("/auth/session", origin), {
            credentials: "same-origin",
            cache: "no-store",
            redirect: "error",
          }),
        )) as { csrfToken?: unknown };
        if (typeof session.csrfToken !== "string" || !session.csrfToken)
          throw new RenderDiagnostic(
            "SESSION_UNCONFIRMED",
            "Session could not be confirmed after signing in again",
          );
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
      access.jobTicket = value.jobTicket;
      access.expiresAt = value.expiresAt;
    })();
    const pending = access.renewal;
    try {
      await pending;
    } finally {
      if (access.renewal === pending) delete access.renewal;
    }
  };
  if (access.expiresAt && Date.parse(access.expiresAt) <= Date.now())
    await renew();
  const used = access.jobTicket;
  try {
    return await operation(used);
  } catch (error) {
    if ((error as { status?: number } | null)?.status !== 401) throw error;
    if (access.jobTicket === used) await renew();
    return operation(access.jobTicket);
  }
}
