import type { RenderEngine, RenderOutput } from "@latex-renderer/contracts";
import type { ResourceLimits } from "@latex-renderer/shared/resource-limits";
import { sha256Hex } from "../render/bytes.js";
import { readSourceLimits } from "../render/capabilities.js";
import { RenderDiagnostic } from "../render/diagnostics.js";
import {
  type BrowserJobArtifact,
  type BrowserJobStatus,
  JOB_ID_PATTERN,
  parseJobStatus,
} from "../render/job-status.js";
import {
  type RenderFetch,
  responseError,
  responseJson,
} from "../render/responses.js";
import {
  type BrowserSourceTicket,
  parseSourceTicket,
} from "../render/source-ticket.js";

export interface BrowserSourceRenderTicket {
  jobId: string;
  jobTicket: string;
  expiresAt: string;
}

export interface BrowserSourceRef {
  sourceRef: string;
  expiresAt: string;
}

export interface BrowserRenderTicket {
  jobId: string;
  uploadTicket: string;
  jobTicket: string;
  uploadUrl: string;
  expiresAt: string;
}

export interface AdminRenderTarget {
  apiKeyId: string;
  apiKeyName: string;
  serviceAccountId: string;
  serviceAccountName: string;
  userId: string;
  userLabel: string;
}

export function parseRenderTicket(
  value: unknown,
  expectedOrigin: string,
): BrowserRenderTicket {
  if (typeof value !== "object" || value === null)
    throw new RenderDiagnostic(
      "INVALID_RESPONSE",
      "Invalid render ticket response",
    );
  const record = value as Record<string, unknown>;
  const jobId = record.jobId;
  const uploadTicket = record.uploadTicket;
  const jobTicket = record.jobTicket;
  const uploadUrl = record.uploadUrl;
  const expiresAt = record.expiresAt;
  if (
    typeof jobId !== "string" ||
    !JOB_ID_PATTERN.test(jobId) ||
    typeof uploadTicket !== "string" ||
    uploadTicket.length < 16 ||
    typeof jobTicket !== "string" ||
    jobTicket.length < 16 ||
    typeof uploadUrl !== "string" ||
    typeof expiresAt !== "string" ||
    !Number.isFinite(Date.parse(expiresAt))
  ) {
    throw new RenderDiagnostic(
      "INVALID_RESPONSE",
      "Invalid render ticket response",
    );
  }
  const url = new URL(uploadUrl);
  const expected = new URL(
    `/api/v1/jobs/${encodeURIComponent(jobId)}/source`,
    expectedOrigin,
  );
  if (
    url.origin !== expected.origin ||
    url.pathname !== expected.pathname ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new RenderDiagnostic(
      "UNEXPECTED_ENDPOINT",
      "Upload URL does not match the public renderer API",
    );
  }
  return {
    jobId,
    uploadTicket,
    jobTicket,
    uploadUrl: url.toString(),
    expiresAt,
  };
}

export function parseAdminRenderTargets(value: unknown): AdminRenderTarget[] {
  if (
    typeof value !== "object" ||
    value === null ||
    !("items" in value) ||
    !Array.isArray((value as { items?: unknown }).items)
  )
    throw new RenderDiagnostic(
      "INVALID_RESPONSE",
      "Invalid render target response",
    );
  return (value as { items: unknown[] }).items.map((item) => {
    if (typeof item !== "object" || item === null)
      throw new RenderDiagnostic(
        "INVALID_RESPONSE",
        "Invalid render target response",
      );
    const row = item as Record<string, unknown>;
    for (const key of [
      "apiKeyId",
      "apiKeyName",
      "serviceAccountId",
      "serviceAccountName",
      "userId",
      "userLabel",
    ] as const)
      if (typeof row[key] !== "string" || row[key].length === 0)
        throw new RenderDiagnostic(
          "INVALID_RESPONSE",
          "Invalid render target response",
        );
    return row as unknown as AdminRenderTarget;
  });
}

export async function fetchAdminRenderTargets(
  fetcher: RenderFetch,
  origin: string,
): Promise<{
  items: AdminRenderTarget[];
  sourceLimits: Readonly<ResourceLimits>;
}> {
  const response = await fetcher(
    new URL("/admin/api/v1/jobs/render-targets", origin),
    {
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      headers: { "Cache-Control": "no-store", Pragma: "no-cache" },
    },
  );
  return readAdminRenderTargets(await responseJson(response));
}

export function readAdminRenderTargets(value: unknown) {
  return {
    items: parseAdminRenderTargets(value),
    sourceLimits: readSourceLimits(
      (value as { sourceLimits?: unknown }).sourceLimits,
    ),
  };
}

export async function createAdminRenderTicket(
  fetcher: RenderFetch,
  origin: string,
  apiKeyId: string,
  size: number,
  sha256: string,
  idempotencyKey: string,
  csrfToken: string,
  outputs: ("pdf" | "svg")[] = ["pdf"],
): Promise<BrowserRenderTicket> {
  const response = await fetcher(
    new URL("/admin/api/v1/jobs/render-tickets", origin),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({ apiKeyId, size, sha256, outputs }),
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      referrerPolicy: "no-referrer",
    },
  );
  return parseRenderTicket(await responseJson(response), origin);
}

export async function createAdminSourceTicket(
  fetcher: RenderFetch,
  origin: string,
  apiKeyId: string,
  size: number,
  sha256: string,
  idempotencyKey: string,
  csrfToken: string,
): Promise<BrowserSourceTicket> {
  const response = await fetcher(
    new URL("/admin/api/v1/jobs/source-tickets", origin),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({ apiKeyId, size, sha256 }),
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      referrerPolicy: "no-referrer",
    },
  );
  return parseSourceTicket(await responseJson(response), origin);
}

export async function createAdminSourceRef(
  fetcher: RenderFetch,
  origin: string,
  apiKeyId: string,
  sourceId: string,
  csrfToken: string,
): Promise<BrowserSourceRef> {
  const response = await fetcher(
      new URL("/admin/api/v1/jobs/source-refs", origin),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify({ apiKeyId, sourceId }),
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
        referrerPolicy: "no-referrer",
      },
    ),
    value = await responseJson(response);
  if (typeof value !== "object" || value === null)
    throw new RenderDiagnostic(
      "INVALID_RESPONSE",
      "Invalid source reference response",
    );
  const row = value as Record<string, unknown>;
  if (
    typeof row.sourceRef !== "string" ||
    !/^source_ref_[a-f0-9]{32}$/.test(row.sourceRef) ||
    typeof row.expiresAt !== "string" ||
    !Number.isFinite(Date.parse(row.expiresAt))
  )
    throw new RenderDiagnostic(
      "INVALID_RESPONSE",
      "Invalid source reference response",
    );
  return { sourceRef: row.sourceRef, expiresAt: row.expiresAt };
}

export async function createAdminSourceRenderTicket(
  fetcher: RenderFetch,
  origin: string,
  apiKeyId: string,
  sourceId: string,
  entrypoint: string,
  idempotencyKey: string,
  csrfToken: string,
  outputs: RenderOutput[] = ["pdf"],
  engine?: RenderEngine,
  fontIds?: readonly string[],
): Promise<BrowserSourceRenderTicket> {
  const response = await fetcher(
      new URL("/admin/api/v1/jobs/render-tickets", origin),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          apiKeyId,
          sourceId,
          entrypoint,
          outputs,
          engine,
          fontIds,
        }),
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
        referrerPolicy: "no-referrer",
      },
    ),
    value = await responseJson(response);
  if (typeof value !== "object" || value === null)
    throw new RenderDiagnostic("INVALID_RESPONSE", "Invalid job response");
  const row = value as Record<string, unknown>;
  if (
    typeof row.jobId !== "string" ||
    !JOB_ID_PATTERN.test(row.jobId) ||
    typeof row.jobTicket !== "string" ||
    row.jobTicket.length < 16 ||
    typeof row.expiresAt !== "string" ||
    !Number.isFinite(Date.parse(row.expiresAt))
  )
    throw new RenderDiagnostic("INVALID_RESPONSE", "Invalid job response");
  return {
    jobId: row.jobId,
    jobTicket: row.jobTicket,
    expiresAt: row.expiresAt,
  };
}

export async function uploadRenderZip(
  fetcher: RenderFetch,
  ticket: BrowserRenderTicket,
  file: File,
): Promise<void> {
  const response = await fetcher(ticket.uploadUrl, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${ticket.uploadTicket}`,
      "Content-Type": "application/zip",
    },
    body: file,
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) throw await responseError(response);
}

export async function fetchRenderJob(
  fetcher: RenderFetch,
  origin: string,
  jobId: string,
  jobTicket: string,
): Promise<BrowserJobStatus> {
  return parseJobStatus(
    await responseJson(
      await renderJobResponse(fetcher, origin, jobId, jobTicket),
    ),
    jobId,
  );
}

export async function renderJobResponse(
  fetcher: RenderFetch,
  origin: string,
  jobId: string,
  jobTicket: string,
  init: RequestInit = {},
) {
  const url = new URL(`/api/v1/jobs/${encodeURIComponent(jobId)}`, origin);
  url.searchParams.set(
    "fresh",
    `${Date.now()}-${globalThis.crypto.randomUUID()}`,
  );
  const response = await fetcher(url, {
    ...init,
    headers: {
      ...Object.fromEntries(new Headers(init.headers)),
      Authorization: `Bearer ${jobTicket}`,
      "Cache-Control": "no-store",
      Pragma: "no-cache",
    },
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (response.status === 401) throw await responseError(response);
  return response;
}

export async function cancelRenderJob(
  fetcher: RenderFetch,
  origin: string,
  jobId: string,
  jobTicket: string,
): Promise<void> {
  const response = await fetcher(
    new URL(`/api/v1/jobs/${encodeURIComponent(jobId)}/cancel`, origin),
    {
      method: "POST",
      headers: { Authorization: `Bearer ${jobTicket}` },
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
    },
  );
  if (!response.ok) throw await responseError(response);
}

export async function fetchRenderArtifact(
  fetcher: RenderFetch,
  origin: string,
  jobTicket: string,
  artifact: BrowserJobArtifact,
): Promise<Blob> {
  const url = new URL(artifact.downloadUrl, origin);
  if (url.origin !== new URL(origin).origin)
    throw new RenderDiagnostic(
      "UNEXPECTED_ENDPOINT",
      "Artifact origin does not match the public renderer API",
    );
  url.searchParams.set(
    "fresh",
    `${Date.now()}-${globalThis.crypto.randomUUID()}`,
  );
  const response = await fetcher(url, {
    headers: {
      Authorization: `Bearer ${jobTicket}`,
      "Cache-Control": "no-store",
      Pragma: "no-cache",
    },
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) throw await responseError(response);
  const blob = await response.blob();
  if (blob.size !== artifact.size)
    throw new RenderDiagnostic(
      "ARTIFACT_MISMATCH",
      "Artifact size does not match",
    );
  const digest = await sha256Hex(new Uint8Array(await blob.arrayBuffer()));
  if (digest !== artifact.sha256)
    throw new RenderDiagnostic(
      "ARTIFACT_MISMATCH",
      "Artifact SHA-256 does not match",
    );
  return blob;
}
