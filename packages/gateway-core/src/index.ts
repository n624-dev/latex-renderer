import {
  storageDiagnosticsPreference,
  storageLimitsPreference,
} from "@latex-renderer/contracts/storage-diagnostics";
import { maxDraftReplyBytes } from "@latex-renderer/contracts/draft-replies";
import {
  fontUploadTimeoutMs,
  isFontUpload,
  maxFontUploadBytes,
} from "@latex-renderer/contracts/font-upload";

export { requestIdOptions } from "@latex-renderer/contracts/request-id";

const MAX_JSON_BYTES = 1024;
const MAX_REQUIREMENTS_JSON_BYTES = 64 * 1024;
const MAX_PROJECT_JSON_BYTES = 4096;
// The shared diff contract allows long paths that can expand in UTF-8 or JSON.
const MAX_REVISION_DIFF_JSON_BYTES = 8 * 1024;
const MAX_DRAFT_EDIT_JSON_BYTES = 8 * 1024 * 1024;
const MAX_PROJECT_STATE_JSON_BYTES = 1024 * 1024;
// One page can contain twenty reviews with up to 100 checks each.
const MAX_PDF_REVIEWS_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
// Only the scheme is case-insensitive. The token remains byte-for-byte and
// retains its strict alphabet; RFC Bearer allows one or more ASCII spaces.
const API_KEY =
  /^[Bb][Ee][Aa][Rr][Ee][Rr] +lrk_[a-f0-9]{32}_[A-Za-z0-9_-]{43}$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{15,199}$/;

export const GATEWAY_RESPONSE_HEADERS = Object.freeze({
  "Cache-Control": "private, no-store, no-cache, max-age=0, must-revalidate",
  "Cloudflare-CDN-Cache-Control": "no-store",
  "CDN-Cache-Control": "no-store",
  Pragma: "no-cache",
  Expires: "0",
});

export async function proxyGatewayJson(input: {
  request: Request;
  upstreamPath: string;
  requestId: string;
  fetchUpstream: (input: URL, init: RequestInit) => Promise<Response>;
  idempotencyRequired?: boolean | undefined;
  /** Whether this route carries a JSON object body. Defaults to true. */
  bodyRequired?: boolean | undefined;
}): Promise<Response> {
  const started = Date.now();
  const bodyRequired = input.bodyRequired !== false;
  const fontUpload = isFontUpload(input.request.method, input.upstreamPath);
  // A preview carries the document check as JSON. Selection and confirmation
  // can each wait for the same isolated Worker as a font upload.
  const fontPreparation =
    input.request.method === "POST" &&
    input.upstreamPath === "/internal/v1/fonts/preparation";
  const pdfReviews = input.upstreamPath.endsWith("/pdf-reviews");
  const draftEdit = input.upstreamPath.endsWith("/draft/changes");
  const sourceZip = !bodyRequired && input.upstreamPath.endsWith("/source.zip");
  const sourceMetadata = /^\/internal\/v1\/sources\/downloads\/[^/]+$/.test(
    input.upstreamPath,
  );
  const sourceDownload =
    !bodyRequired &&
    !sourceMetadata &&
    input.upstreamPath.startsWith("/internal/v1/sources/downloads/");
  const sourceFile = sourceDownload && input.upstreamPath.endsWith("/file");
  const jobArchive =
    !bodyRequired &&
    /^\/internal\/v1\/jobs\/job_[a-f0-9]{32}\/archive$/.test(
      input.upstreamPath,
    );
  const downloadType =
    sourceFile || input.upstreamPath === "/internal/v1/fonts/export"
      ? "application/octet-stream"
      : sourceZip || sourceDownload || jobArchive
        ? "application/zip"
        : undefined;
  const maxRequestBytes = fontUpload
    ? maxFontUploadBytes
    : draftEdit
      ? MAX_DRAFT_EDIT_JSON_BYTES
      : pdfReviews || input.upstreamPath.endsWith("/document-state/conditions")
        ? MAX_PROJECT_STATE_JSON_BYTES
        : fontPreparation ||
            input.upstreamPath.startsWith("/internal/v1/environment/")
          ? MAX_REQUIREMENTS_JSON_BYTES
          : input.upstreamPath.endsWith("/revision-diff")
            ? MAX_REVISION_DIFF_JSON_BYTES
            : input.upstreamPath.startsWith("/internal/v1/projects") ||
                input.upstreamPath.endsWith("/render-tickets")
              ? MAX_PROJECT_JSON_BYTES
              : MAX_JSON_BYTES;
  const authorization = input.request.headers.get("Authorization");
  if (authorization === null || !API_KEY.test(authorization))
    return errorResponse(
      "UNAUTHORIZED",
      "Bearer API key is required",
      401,
      input.requestId,
    );
  const contentType = fontUpload
    ? "application/octet-stream"
    : "application/json";
  if (
    bodyRequired &&
    mediaType(input.request.headers.get("Content-Type")) !== contentType
  )
    return errorResponse(
      "UNSUPPORTED_MEDIA_TYPE",
      `Content-Type must be ${contentType}`,
      415,
      input.requestId,
    );
  const lengthText = input.request.headers.get("Content-Length");
  let length = 0;
  if (lengthText !== null) {
    if (!/^[0-9]{1,10}$/.test(lengthText))
      return errorResponse(
        "REQUEST_TOO_LARGE",
        fontUpload ? "Font upload is too large" : "JSON request is too large",
        413,
        input.requestId,
      );
    length = Number(lengthText);
    if (!Number.isSafeInteger(length) || length > maxRequestBytes)
      return errorResponse(
        "REQUEST_TOO_LARGE",
        fontUpload ? "Font upload is too large" : "JSON request is too large",
        413,
        input.requestId,
      );
    if (bodyRequired && length < 2)
      return errorResponse(
        "REQUEST_TOO_LARGE",
        fontUpload ? "Font upload is too small" : "JSON request is too small",
        413,
        input.requestId,
      );
  } else if (bodyRequired) {
    return errorResponse(
      "LENGTH_REQUIRED",
      "Content-Length is required",
      411,
      input.requestId,
    );
  }

  const idempotencyKey = input.request.headers.get("Idempotency-Key");
  if (
    (input.idempotencyRequired === true ||
      (input.upstreamPath === "/internal/v1/projects" &&
        input.request.method === "POST" &&
        idempotencyKey !== null)) &&
    (idempotencyKey === null || !IDEMPOTENCY_KEY.test(idempotencyKey))
  )
    return errorResponse(
      "IDEMPOTENCY_KEY_REQUIRED",
      "A valid Idempotency-Key is required",
      400,
      input.requestId,
    );

  if (!bodyRequired && length > 0 && input.request.body)
    return errorResponse(
      "REQUEST_BODY_NOT_ALLOWED",
      "This endpoint does not accept a request body",
      400,
      input.requestId,
    );
  // Reads and bodyless calls go straight to the Internal API's request
  // fence. Never share a cached generation between requests or origins.
  async function probe(baseline = false) {
    const response = await input
      .fetchUpstream(new URL("http://internal-api.local/health"), {
        method: "HEAD",
        redirect: "manual",
        signal: AbortSignal.any([
          input.request.signal,
          AbortSignal.timeout(1500),
        ]),
      })
      .catch(() => undefined);
    if (!response?.ok) return;
    const access = response.headers.get("X-Renderer-Access");
    if (access === "stopped") return null;
    const current = response.headers.get("X-Renderer-Generation");
    if (
      access !== "open" ||
      !current ||
      !/^(initial|stop_[a-f0-9]{32})$/.test(current)
    )
      return;
    if (baseline && current !== "initial") {
      // A complete stop may precede even the first HEAD reaching the origin.
      // Compare durations, not wall clocks on two different machines.
      const age = response.headers.get("X-Renderer-Generation-Age-Ms");
      if (!age || !/^\d+$/.test(age) || !Number.isSafeInteger(Number(age)))
        return;
      if (Number(age) <= Date.now() - started) return null;
    }
    return current;
  }
  function denied(unavailable: boolean) {
    return unavailable
      ? errorResponse(
          "GATEWAY_ERROR",
          "Gateway request failed",
          502,
          input.requestId,
        )
      : errorResponse(
          "LOCKDOWN",
          "Service temporarily stopped for maintenance.",
          503,
          input.requestId,
        );
  }
  const intake = bodyRequired || input.request.body !== null;
  const generation = intake ? await probe(true) : undefined;
  if (intake && !generation) {
    void input.request.body?.cancel().catch(() => {});
    return denied(generation === undefined);
  }
  let body: Uint8Array<ArrayBuffer>;
  try {
    body = fontUpload
      ? new Uint8Array(0)
      : await readLimited(
          input.request.body,
          maxRequestBytes,
          generation
            ? async () => {
                const current = await probe();
                return current !== undefined && current !== generation;
              }
            : undefined,
        );
  } catch (error) {
    if (error instanceof IntakeStopped) return denied(false);
    return errorResponse(
      "REQUEST_TOO_LARGE",
      "JSON request is too large",
      413,
      input.requestId,
    );
  }
  if (!fontUpload && lengthText !== null && body.byteLength !== length)
    return errorResponse(
      "CONTENT_LENGTH_MISMATCH",
      "Content-Length does not match the JSON body",
      400,
      input.requestId,
    );
  if (!bodyRequired && body.byteLength !== 0) {
    return errorResponse(
      "REQUEST_BODY_NOT_ALLOWED",
      "This endpoint does not accept a request body",
      400,
      input.requestId,
    );
  }
  if (bodyRequired && !fontUpload) {
    try {
      const value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(body),
      ) as unknown;
      if (value === null || typeof value !== "object" || Array.isArray(value))
        throw new Error("JSON root is not an object");
    } catch {
      return errorResponse(
        "INVALID_JSON",
        "Request body must be a JSON object",
        400,
        input.requestId,
      );
    }
  }

  const headers = new Headers({
    Authorization: authorization,
    "X-Request-Id": input.requestId,
  });
  if (bodyRequired) headers.set("Content-Type", contentType);
  if (fontUpload) headers.set("Content-Length", String(length));
  if (idempotencyKey !== null) headers.set("Idempotency-Key", idempotencyKey);
  const language = input.request.headers.get("Accept-Language");
  if (language !== null) headers.set("Accept-Language", language);
  const upstreamUrl = new URL(input.upstreamPath, "http://internal-api.local");
  const prefer = input.request.headers.get("Prefer");
  if (
    prefer === storageDiagnosticsPreference ||
    prefer === storageLimitsPreference ||
    upstreamUrl.pathname === "/internal/v1/environment" ||
    upstreamUrl.pathname === "/internal/v1/environment/requirements/check" ||
    upstreamUrl.pathname === "/internal/v1/environment/requirements/probe" ||
    upstreamUrl.pathname === "/internal/v1/pdf-inspections/compare" ||
    /^\/internal\/v1\/projects\/project_[a-f0-9]{32}\/revision-cleanup\/(apply|status)$/.test(
      upstreamUrl.pathname,
    ) ||
    /^\/internal\/v1\/projects\/project_[a-f0-9]{32}\/revisions\/revision_[a-f0-9]{32}\/render$/.test(
      upstreamUrl.pathname,
    ) ||
    /^\/internal\/v1\/jobs\/job_[a-f0-9]{32}\/(diagnostics|manifest|retry)$/.test(
      upstreamUrl.pathname,
    )
  ) {
    if (prefer !== null) headers.set("Prefer", prefer);
  }
  if (
    input.request.method === "GET" &&
    (sourceFile ||
      sourceMetadata ||
      upstreamUrl.pathname === "/internal/v1/fonts" ||
      upstreamUrl.pathname === "/internal/v1/jobs" ||
      upstreamUrl.pathname.startsWith("/internal/v1/projects") ||
      upstreamUrl.pathname.startsWith("/internal/v1/environment") ||
      /^\/internal\/v1\/jobs\/job_[a-f0-9]{32}\/(archive|pdf-inspection|diagnostics|log|manifest)$/.test(
        upstreamUrl.pathname,
      ))
  ) {
    const search = new URL(input.request.url).search;
    const queryLimit =
      sourceFile ||
      upstreamUrl.pathname === "/internal/v1/sources/downloads/list" ||
      upstreamUrl.pathname.endsWith("/files") ||
      upstreamUrl.pathname.endsWith("/draft/file")
        ? 8192
        : 2048;
    if (search.length > queryLimit)
      return errorResponse(
        "INVALID_QUERY",
        "Request query is too long",
        400,
        input.requestId,
      );
    upstreamUrl.search = search;
  }
  if (generation) {
    const current = await probe();
    if (current !== generation) {
      if (fontUpload) void input.request.body?.cancel().catch(() => {});
      return denied(current === undefined);
    }
    headers.set("X-Renderer-Generation", generation);
  }
  const timeout =
    downloadType === undefined
      ? AbortSignal.timeout(
          fontUpload || fontPreparation ? fontUploadTimeoutMs : 10_000,
        )
      : null;
  const signal =
    timeout === null
      ? input.request.signal
      : AbortSignal.any([input.request.signal, timeout]);
  try {
    const response = await input.fetchUpstream(upstreamUrl, {
      method: input.request.method,
      headers,
      ...(fontUpload
        ? { body: input.request.body, duplex: "half" }
        : body.byteLength === 0
          ? {}
          : { body }),
      redirect: "manual",
      signal,
    });
    return await gatewayUpstreamResponse(response, input.requestId, {
      downloadType,
      sourceZip,
      sourceDownload,
      maxBytes:
        pdfReviews && input.request.method === "GET"
          ? MAX_PDF_REVIEWS_RESPONSE_BYTES
          : MAX_RESPONSE_BYTES,
      // A successful Draft edit returns the reply within its own size limit.
      ...(draftEdit ? { okMaxBytes: maxDraftReplyBytes } : {}),
    });
  } catch (error) {
    if (timeout?.aborted && signal.reason === timeout.reason)
      return errorResponse(
        "GATEWAY_TIMEOUT",
        "Gateway request timed out",
        504,
        input.requestId,
      );
    throw error;
  }
}

async function gatewayUpstreamResponse(
  response: Response,
  requestId: string,
  {
    downloadType,
    sourceZip,
    sourceDownload,
    maxBytes,
    okMaxBytes,
  }: {
    downloadType: string | undefined;
    sourceZip: boolean;
    sourceDownload: boolean;
    maxBytes: number;
    okMaxBytes?: number;
  },
): Promise<Response> {
  if (response.status >= 300 && response.status < 400)
    return errorResponse(
      "UPSTREAM_REDIRECT_REJECTED",
      "Private upstream returned a redirect",
      502,
      requestId,
    );
  if (downloadType !== undefined && response.ok) {
    const headers = new Headers(GATEWAY_RESPONSE_HEADERS);
    if (
      response.status !== 200 ||
      response.body === null ||
      mediaType(response.headers.get("Content-Type")) !== downloadType
    ) {
      await response.body?.cancel();
      return errorResponse(
        "UPSTREAM_RESPONSE_INVALID",
        sourceZip
          ? "Private upstream returned an invalid Source archive response"
          : !sourceDownload
            ? "Private upstream returned an invalid Job archive response"
            : "Private upstream returned an invalid Source download response",
        502,
        requestId,
      );
    }
    for (const name of [
      "Content-Type",
      "Content-Length",
      "Content-Disposition",
      "ETag",
      "X-Source-Zip-Size",
      ...(sourceDownload ? ["Content-Digest", "X-Source-Download-Size"] : []),
    ]) {
      const value = response.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    if (!sourceZip) headers.set("X-Accel-Buffering", "no");
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(response.body, { status: 200, headers });
  }
  const responseBody = await readLimited(
    response.body,
    response.ok && okMaxBytes !== undefined ? okMaxBytes : maxBytes,
  );
  if (mediaType(response.headers.get("Content-Type")) !== "application/json")
    return errorResponse(
      "UPSTREAM_RESPONSE_INVALID",
      "Private upstream returned an invalid response",
      502,
      requestId,
    );
  const retryAfter = response.headers.get("Retry-After");
  return new Response(
    response.ok ? responseBody : correlateError(responseBody, requestId),
    {
      status: response.status,
      headers: {
        ...GATEWAY_RESPONSE_HEADERS,
        ...((response.status === 429 || response.status === 503) &&
          retryAfter &&
          /^\d{1,6}$/.test(retryAfter) && { "Retry-After": retryAfter }),
        "Content-Type":
          response.headers.get("Content-Type") ?? "application/json",
      },
    },
  );
}

/** Older internal APIs omit the ID from standard JSON errors. */
function correlateError(body: Uint8Array<ArrayBuffer>, requestId: string) {
  try {
    const envelope = JSON.parse(new TextDecoder().decode(body)) as {
      error?: { code?: unknown; message?: unknown; requestId?: string };
    } | null;
    const error = envelope?.error;
    if (
      typeof error?.code === "string" &&
      typeof error.message === "string" &&
      !Object.hasOwn(error, "requestId")
    ) {
      error.requestId = requestId;
      return JSON.stringify(envelope);
    }
  } catch {
    // Preserve the original bytes when the body cannot be re-encoded.
  }
  return body;
}

interface GatewayRouteDefinition {
  path: string;
  methods: readonly string[];
  aliases?: readonly string[];
  upstreamPath?: string;
  idempotencyRequired?: true;
  bodyRequired?: false;
}

const project = "/api/v1/projects/{projectId}";
const revision = `${project}/revisions/{revisionId}`;
const job = "/api/v1/job-tickets/{jobId}";
const upstreamJob = "/internal/v1/jobs/{jobId}";
const sourceDownload = "/api/v1/sources/downloads/{sourceId}";

export const gatewayRoutes: readonly Readonly<GatewayRouteDefinition>[] = [
  {
    path: "/api/v1/health",
    methods: ["GET", "HEAD"],
    aliases: ["/health"],
    upstreamPath: "health",
  },
  {
    path: "/api/v1/render-tickets",
    methods: ["POST"],
    aliases: ["/v1/render-tickets"],
    idempotencyRequired: true,
  },
  {
    path: "/api/v1/source-tickets",
    methods: ["GET", "POST"],
    aliases: ["/v1/source-tickets"],
    idempotencyRequired: true,
  },
  { path: "/api/v1/fonts/check", methods: ["POST"] },
  { path: "/api/v1/fonts/diagnose", methods: ["POST"] },
  { path: "/api/v1/fonts/export", methods: ["POST"] },
  { path: "/api/v1/fonts/import", methods: ["POST"] },
  { path: "/api/v1/fonts/preparation", methods: ["POST"] },
  { path: "/api/v1/fonts", methods: ["GET", "POST"] },
  { path: "/api/v1/fonts/{fontId}", methods: ["GET", "DELETE"] },
  {
    path: "/api/v1/fonts/{fontId}/share",
    methods: ["POST"],
    bodyRequired: false,
  },
  {
    path: "/api/v1/fonts/{fontId}/disable",
    methods: ["POST"],
    bodyRequired: false,
  },
  {
    path: "/api/v1/job-tickets/list",
    methods: ["GET"],
    upstreamPath: "/internal/v1/jobs",
  },
  { path: "/api/v1/projects", methods: ["GET", "POST"] },
  { path: project, methods: ["GET", "PATCH", "DELETE"] },
  { path: `${project}/output-retention`, methods: ["GET", "PATCH"] },
  { path: `${project}/final-version`, methods: ["GET", "PATCH"] },
  { path: `${project}/draft`, methods: ["GET"] },
  { path: `${project}/draft/file`, methods: ["GET"] },
  { path: `${project}/draft/open`, methods: ["POST"] },
  { path: `${project}/draft/changes`, methods: ["POST"] },
  { path: `${project}/draft/preview`, methods: ["POST"] },
  { path: `${project}/draft/save`, methods: ["POST"] },
  { path: `${project}/document-state`, methods: ["GET"] },
  { path: `${project}/document-state/conditions`, methods: ["PATCH"] },
  { path: `${project}/document-state/adoption`, methods: ["POST"] },
  { path: `${project}/pdf-reviews`, methods: ["GET", "POST"] },
  { path: `${project}/storage-usage`, methods: ["GET"] },
  { path: `${project}/revision-protection`, methods: ["POST"] },
  { path: `${project}/revision-cleanup/plan`, methods: ["POST"] },
  { path: `${project}/revision-cleanup/apply`, methods: ["POST"] },
  { path: `${project}/revision-cleanup/status`, methods: ["GET"] },
  { path: `${project}/revision-diff`, methods: ["POST"] },
  { path: `${project}/revisions`, methods: ["POST"] },
  // The bare revision path has always returned 405 for a valid ID.
  { path: revision, methods: [] },
  { path: `${revision}/jobs`, methods: ["GET"] },
  { path: `${revision}/files`, methods: ["GET"] },
  { path: `${revision}/source.zip`, methods: ["GET"] },
  { path: "/api/v1/sources/downloads/list", methods: ["GET"] },
  { path: sourceDownload, methods: ["GET"] },
  { path: `${sourceDownload}/archive`, methods: ["GET"] },
  { path: `${sourceDownload}/file`, methods: ["GET"] },
  { path: `${revision}/render`, methods: ["POST"], idempotencyRequired: true },
  { path: "/api/v1/environment", methods: ["GET"] },
  { path: "/api/v1/environment/profiles", methods: ["GET"] },
  { path: "/api/v1/environment/packages/check", methods: ["POST"] },
  { path: "/api/v1/environment/packages/search", methods: ["GET"] },
  { path: "/api/v1/environment/fonts/check", methods: ["POST"] },
  { path: "/api/v1/environment/fonts/search", methods: ["GET"] },
  { path: "/api/v1/environment/requirements/check", methods: ["POST"] },
  { path: "/api/v1/environment/requirements/probe", methods: ["POST"] },
  { path: "/api/v1/pdf-inspections/compare", methods: ["POST"] },
  {
    path: job,
    methods: ["POST"],
    aliases: [`${job}/ticket`, "/v1/jobs/{jobId}", "/v1/jobs/{jobId}/ticket"],
    upstreamPath: `${upstreamJob}/ticket`,
    bodyRequired: false,
  },
  {
    path: `${job}/retry`,
    methods: ["POST"],
    upstreamPath: `${upstreamJob}/retry`,
  },
  // Below job-tickets/ because proxies send jobs/ to the Renderer API.
  {
    path: `${job}/archive`,
    methods: ["GET"],
    upstreamPath: `${upstreamJob}/archive`,
  },
  {
    path: `${job}/diagnostics`,
    methods: ["GET"],
    upstreamPath: `${upstreamJob}/diagnostics`,
  },
  {
    path: `${job}/log`,
    methods: ["GET"],
    upstreamPath: `${upstreamJob}/log`,
  },
  {
    path: `${job}/manifest`,
    methods: ["GET"],
    upstreamPath: `${upstreamJob}/manifest`,
  },
  {
    path: `${job}/pdf-inspection`,
    methods: ["GET", "POST"],
    upstreamPath: `${upstreamJob}/pdf-inspection`,
  },
];

const parameterPatterns = new Map([
  ["fontId", "font_[a-f0-9]{32}"],
  ["projectId", "project_[a-f0-9]{32}"],
  ["revisionId", "revision_[a-f0-9]{32}"],
  ["jobId", "job_[a-f0-9]{32}"],
  ["sourceId", "source_[a-f0-9]{32}"],
]);
const pathParameter = /\{(\w+)\}/g;

function gatewayPathPattern(path: string): RegExp {
  const pattern = path
    .split("/")
    .map((segment) => {
      const name = /^\{(\w+)\}$/.exec(segment)?.[1];
      if (name === undefined)
        return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const pattern = parameterPatterns.get(name);
      if (pattern === undefined)
        throw new Error(`Unknown Gateway path parameter ${name}`);
      return `(?<${name}>${pattern})`;
    })
    .join("/");
  return new RegExp(`^${pattern}$`);
}

const gatewayMatchers = gatewayRoutes.flatMap((route) =>
  [route.path, ...(route.aliases ?? [])].map((path) => ({
    route,
    pattern: gatewayPathPattern(path),
    upstreamPath:
      route.upstreamPath ?? route.path.replace(/^\/api/, "/internal"),
  })),
);

export function gatewayRoute(
  pathname: string,
  method: string,
):
  | {
      upstreamPath: string;
      idempotencyRequired: boolean;
      bodyRequired: boolean;
    }
  | "health"
  | "invalid-job"
  | "method-not-allowed"
  | undefined {
  for (const { route, pattern, upstreamPath } of gatewayMatchers) {
    const match = pattern.exec(pathname);
    if (match === null) continue;
    if (!route.methods.includes(method)) return "method-not-allowed";
    if (upstreamPath === "health") return "health";
    return {
      upstreamPath: upstreamPath.replace(
        pathParameter,
        (parameter, name: string) => match.groups?.[name] ?? parameter,
      ),
      idempotencyRequired:
        route.idempotencyRequired === true && method === "POST",
      bodyRequired:
        route.bodyRequired !== false &&
        (method === "POST" || method === "PATCH"),
    };
  }
  if (
    pathname.startsWith("/api/v1/job-tickets/") ||
    (pathname.startsWith("/v1/jobs/") && pathname.endsWith("/ticket"))
  )
    return "invalid-job";
  return undefined;
}

export function errorResponse(
  code: string,
  message: string,
  status: number,
  requestId?: string,
): Response {
  return Response.json(
    { error: { code, message, requestId } },
    { status, headers: GATEWAY_RESPONSE_HEADERS },
  );
}

function mediaType(value: string | null): string {
  return value?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

class IntakeStopped extends Error {}

async function readLimited(
  stream: ReadableStream<Uint8Array> | null,
  maximum: number,
  checkStopped?: () => Promise<boolean | undefined>,
): Promise<Uint8Array<ArrayBuffer>> {
  if (stream === null) return new Uint8Array();
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  // Periodic checks can interrupt slow bodies early. The final check before
  // forwarding is mandatory even if a periodic check was unavailable.
  let pending: Promise<void> | undefined;
  const intake = { stopped: false };
  const check = () => checkStopped?.().catch(() => undefined);
  const tick = () => {
    if (pending) return;
    pending = check()?.then((stopped) => {
      pending = undefined;
      if (!stopped) return;
      intake.stopped = true;
      void reader.cancel().catch(() => {});
    });
  };
  const timer = checkStopped && setInterval(tick, 1500);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximum) {
        await reader.cancel();
        throw new Error("Bounded gateway body exceeded its maximum size");
      }
      chunks.push(value);
    }
  } finally {
    if (timer !== undefined) clearInterval(timer);
  }
  if (timer !== undefined) {
    await pending;
    if (intake.stopped) throw new IntakeStopped();
  }
  const result = new Uint8Array(new ArrayBuffer(length));
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}
