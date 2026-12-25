import { RenderDiagnostic } from "./diagnostics.js";
import { type RenderFetch, responseError } from "./responses.js";

export interface BrowserSourceTicket {
  sourceId: string;
  uploadRequired: boolean;
  uploadTicket?: string;
  uploadUrl?: string;
  expiresAt: string;
}

export function parseSourceTicket(
  value: unknown,
  expectedOrigin: string,
): BrowserSourceTicket {
  if (typeof value !== "object" || value === null)
    throw new RenderDiagnostic("INVALID_RESPONSE", "Invalid source response");
  const row = value as Record<string, unknown>;
  if (
    typeof row.sourceId !== "string" ||
    !/^source_[a-f0-9]{32}$/.test(row.sourceId) ||
    typeof row.uploadRequired !== "boolean" ||
    typeof row.expiresAt !== "string" ||
    !Number.isFinite(Date.parse(row.expiresAt))
  )
    throw new RenderDiagnostic("INVALID_RESPONSE", "Invalid source response");
  if (!row.uploadRequired)
    return {
      sourceId: row.sourceId,
      uploadRequired: false,
      expiresAt: row.expiresAt,
    };
  if (
    typeof row.uploadTicket !== "string" ||
    row.uploadTicket.length < 16 ||
    typeof row.uploadUrl !== "string"
  )
    throw new RenderDiagnostic("INVALID_RESPONSE", "Invalid source response");
  const url = new URL(row.uploadUrl),
    expected = new URL(
      `/api/v1/sources/${encodeURIComponent(row.sourceId)}/content`,
      expectedOrigin,
    );
  if (
    url.origin !== expected.origin ||
    url.pathname !== expected.pathname ||
    url.search !== "" ||
    url.hash !== "" ||
    url.username !== "" ||
    url.password !== ""
  )
    throw new RenderDiagnostic(
      "UNEXPECTED_ENDPOINT",
      "Upload URL does not match the public renderer API",
    );
  return {
    sourceId: row.sourceId,
    uploadRequired: true,
    uploadTicket: row.uploadTicket,
    uploadUrl: url.toString(),
    expiresAt: row.expiresAt,
  };
}

export async function uploadSourceZip(
  fetcher: RenderFetch,
  ticket: BrowserSourceTicket,
  body: Blob,
): Promise<void> {
  if (!ticket.uploadRequired) return;
  if (ticket.uploadUrl === undefined || ticket.uploadTicket === undefined)
    throw new RenderDiagnostic(
      "INVALID_RESPONSE",
      "Missing source upload ticket",
    );
  const response = await fetcher(ticket.uploadUrl, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${ticket.uploadTicket}`,
      "Content-Type": "application/zip",
    },
    body,
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) throw await responseError(response);
}
