export {
  type RenderFontReceipt,
  fontEvidenceSchema,
  projectRetentionSchema,
  projectRetentionUpdateSchema,
  manifestPageSchema,
  type FontEvidence,
  type FontDiff,
} from "@latex-renderer/contracts";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, rename, rm } from "node:fs/promises";
import { Readable, Transform, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isDraftReplyQuotaErrorCode } from "@latex-renderer/shared/draft-reply-quota";
import {
  fontSearchResult,
  fontCheckRequestSchema,
  fontCheckResponseSchema,
  fontExportSchema,
  fontDiagnosisSchema,
  fontIdSchema,
  fontDeclarationSchema,
  renderFontReceiptPreference,
  renderFontReceiptSchema,
  type RenderFontReceipt,
  fontDetailSchema,
  fontPageSchema,
  registeredFontDetail,
  registeredFontSearch,
  JobStatusSchema,
  renderIdempotencyKeyPattern,
  type JobStatus,
  jobResponseSchema,
  publicRenderMessage,
  localMcpOperationAvailabilityPreference,
  localMcpPreviewLimitsPreference,
  localMcpManifestResourcesPreference,
  localMcpManifestStageDatesPreference,
  fontDiagnosticsPreference,
  focusedDiagnosticsPreference,
  localMcpProductionPreference,
  localMcpFontEvidencePreference,
  localMcpPdfDetailsPreference,
  localMcpPdfAvailabilityPreference,
  localMcpPdfCheckPreference,
  localMcpDiagnosticsLogDigestPreference,
  localMcpSplitPdfComparisonPreference,
  localMcpPdfComparisonDatesPreference,
  localMcpDocumentRequirementsPreference,
  localMcpExternalProcessingPreference,
  localMcpCleanupRetentionPreference,
  storageDiagnosticsPreference,
  storageLimitsPreference,
  projectPageSchema,
  projectDetailSchema,
  projectFinalVersionSchema,
  projectRevisionJobsPageSchema,
  projectIdSchema,
  projectRevisionIdSchema,
  attachProjectRevisionResponseSchema,
  sourceRenderResponseSchema,
  sourceLimitsSchema,
  sourceDownloadDetailSchema,
  type SourceSearch,
  sourceDownloadPageSchema,
  sourceDownloadTargetSchema,
  previewResolutionQuery,
  sourceTicketResponseSchema,
  ticketResponseSchema,
  localFontPreparationDiagnostic,
  storageQuotaDiagnosticSchema,
  type JobResponse,
  type PreviewResolution,
  type ProjectPage,
  type ProjectDetail,
  type ProjectFinalVersionUpdate,
  type AttachProjectRevisionResponse,
  type RenderOutput,
  type RenderEngine,
  type SourceRenderResponse,
  type SourceTicketResponse,
  type TicketResponse,
} from "@latex-renderer/contracts";
import {
  compactDiagnosticsPreference,
  cleanupRecovery,
  rendererApiAuthoringRoutes,
  savedRevisionFilesPageSchema,
  savedRevisionFileTextSchema,
  type RendererApiAuthoringTool,
} from "@latex-renderer/contracts/renderer-mcp-definitions";
import {
  abortable,
  AppError,
  isRetryableConnectionFailure,
  chosenPreviewWaitMs,
  PUBLIC_API_PREFIX,
  credentialUrl,
  normalizeConnectionFailure,
  previewRetryDelay,
  sleep,
  trustedCredentialUrl,
  withRetryAfter,
  type ResourceLimits,
} from "@latex-renderer/shared";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { z } from "zod";

import { personalFontClient } from "./personal-fonts.js";
export type {
  FontPreparationView,
  FontPreparationResult,
} from "@latex-renderer/contracts/font-preparation";

export class RendererClient {
  readonly #baseUrl: URL;
  readonly #trustedOrigins: readonly string[];
  readonly #displayLocale: DisplayLocale | undefined;
  readonly #storageDiagnostics: "v2" | undefined;
  constructor(
    baseUrl: string,
    private readonly apiKey: string,
    options: RendererClientOptions = {},
  ) {
    this.#baseUrl = credentialUrl(baseUrl);
    this.#displayLocale = options.displayLocale;
    this.#storageDiagnostics = options.storageDiagnostics;
    this.#trustedOrigins = [
      this.#baseUrl.origin,
      ...(options.trustedRendererOrigins ?? []),
    ];
    for (const origin of this.#trustedOrigins) credentialUrl(origin);
  }
  async createTicket(
    size: number,
    sha256: string,
    idempotencyKey: string,
    engine?: RenderEngine,
  ): Promise<TicketResponse> {
    const response = await transportFetch(
      new URL(`${PUBLIC_API_PREFIX}/render-tickets`, this.#baseUrl),
      {
        method: "POST",
        headers: this.headers({
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        }),
        body: JSON.stringify({ size, sha256, engine }),
        redirect: "error",
      },
    );
    return ticketResponseSchema.parse(await responseJson(response));
  }
  async retrySvgJob(
    jobId: string,
    idempotencyKey: string,
    options?: RendererRequestOptions,
  ): Promise<SourceRenderResponse & { job?: unknown }> {
    const response = await transportFetch(
      new URL(`${PUBLIC_API_PREFIX}/render-tickets`, this.#baseUrl),
      {
        method: "POST",
        headers: this.headers({
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        }),
        body: JSON.stringify({ retrySvgJobId: jobId }),
        redirect: "error",
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      },
    );
    return sourceRenderResponseSchema
      .extend({ job: z.unknown().optional() })
      .parse(await responseJson(response));
  }
  async retryJob(
    jobId: string,
    idempotencyKey: string,
    options?: RerenderOptions,
  ) {
    const value = await this.#authoringOperation(
      "retry_render",
      { jobId, idempotencyKey },
      options ?? {},
      options?.requestFontReceipt,
    );
    const parsed = renderRetryResponseSchema.safeParse(value);
    if (
      !parsed.success ||
      parsed.data.job.id === jobId ||
      parsed.data.job.retryOf !== jobId
    )
      throw new AppError(
        "INVALID_RESPONSE",
        "Server returned an invalid Job retry response",
        502,
      );
    const { id, status, retryOf } = parsed.data.job;
    return {
      jobId: id,
      retryOfJobId: retryOf,
      status,
      ...receiptFields(value, options),
    };
  }
  async upload(
    ticket: TicketResponse,
    zipPath: string,
    size: number,
  ): Promise<void> {
    const response = await transportFetch(
      this.credentialTarget(ticket.uploadUrl),
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${ticket.uploadTicket}`,
          "Content-Type": "application/zip",
          "Content-Length": String(size),
        },
        body: Readable.toWeb(createReadStream(zipPath)) as ReadableStream,
        duplex: "half",
        redirect: "error",
      } as RequestInit & { duplex: "half" },
    );
    if (!response.ok) await throwResponse(response);
  }
  async sourceLimits(
    options?: RendererRequestOptions,
  ): Promise<ResourceLimits | undefined> {
    const response = await transportFetch(
      new URL(`${PUBLIC_API_PREFIX}/source-tickets`, this.#baseUrl),
      {
        headers: noStoreRequestHeaders(this.headers()),
        redirect: "error",
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
    if (response.status === 404 || response.status === 405) {
      await response.body?.cancel();
      return undefined;
    }
    const limits = sourceLimitsSchema.safeParse(await responseJson(response));
    if (!limits.success)
      throw new AppError(
        "INVALID_RESPONSE",
        "Server returned invalid Source limits",
        502,
      );
    return limits.data;
  }

  async createSource(
    size: number,
    sha256: string,
    idempotencyKey: string,
    options?: RendererRequestOptions & { forRender?: boolean },
  ): Promise<SourceTicketResponse> {
    const signal = options?.signal;
    return abortable(signal, async () => {
      const response = await transportFetch(
        new URL(`${PUBLIC_API_PREFIX}/source-tickets`, this.#baseUrl),
        {
          method: "POST",
          headers: this.headers({
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
          }),
          body: JSON.stringify({ size, sha256, forRender: options?.forRender }),
          redirect: "error",
          ...(signal === undefined ? {} : { signal }),
        },
      );
      signal?.throwIfAborted();
      return sourceTicketResponseSchema.parse(await responseJson(response));
    });
  }
  async uploadSource(
    ticket: SourceTicketResponse,
    zipPath: string,
    size: number,
    options?: RendererRequestOptions,
  ): Promise<void> {
    if (!ticket.uploadRequired) return;
    if (ticket.uploadTicket === undefined || ticket.uploadUrl === undefined)
      throw new AppError(
        "INVALID_SOURCE_TICKET",
        "Source upload response is incomplete",
        502,
      );
    const url = this.credentialTarget(ticket.uploadUrl);
    const signal = options?.signal;
    signal?.throwIfAborted();
    const source = createReadStream(zipPath, signal ? { signal } : undefined);
    try {
      await abortable(signal, async () => {
        const response = await transportFetch(url, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${ticket.uploadTicket}`,
            "Content-Type": "application/zip",
            "Content-Length": String(size),
          },
          body: Readable.toWeb(source) as ReadableStream,
          duplex: "half",
          redirect: "error",
          ...(signal === undefined ? {} : { signal }),
        } as RequestInit & { duplex: "half" });
        signal?.throwIfAborted();
        if (!response.ok) await throwResponse(response);
      });
    } finally {
      if (!source.closed) {
        await new Promise<void>((resolve) => {
          source.once("close", resolve);
          source.destroy();
        });
      }
    }
  }
  async createSourceJob(
    sourceId: string,
    entrypoint: string | undefined,
    idempotencyKey: string,
    outputs: readonly RenderOutput[] = ["pdf"],
    engine?: RenderEngine,
    options?: RendererRequestOptions & {
      fontIds?: readonly string[] | undefined;
    },
  ): Promise<SourceRenderResponse> {
    const response = await transportFetch(
      new URL(`${PUBLIC_API_PREFIX}/render-tickets`, this.#baseUrl),
      {
        method: "POST",
        headers: this.headers({
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        }),
        body: JSON.stringify({
          sourceId,
          entrypoint: entrypoint ?? "main.tex",
          outputs,
          engine,
          fontIds: options?.fontIds,
        }),
        redirect: "error",
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      },
    );
    return parseJobAdmission(
      await responseJson(response),
      sourceRenderResponseSchema,
    );
  }
  private async fontRequest(
    path: string,
    method = "GET",
    body?: Blob,
    signal?: AbortSignal,
  ) {
    return responseJson(
      await transportFetch(
        new URL(`${PUBLIC_API_PREFIX}/fonts${path}`, this.#baseUrl),
        {
          method,
          headers: this.headers(
            body ? { "Content-Type": "application/octet-stream" } : {},
          ),
          redirect: "error",
          ...(body && { body }),
          ...(signal && { signal }),
        },
      ),
    );
  }

  // Test harness only. There is no network fallback for this operation.
  static offlineFontPreparation(
    apiKey: string,
    dispatch: (url: URL, init: RequestInit) => Promise<Response>,
  ) {
    if (typeof dispatch !== "function") throw new TypeError();
    const client = new RendererClient("https://renderer.invalid", apiKey);
    return async (body: unknown, signal?: AbortSignal) =>
      responseJson(
        await client.fontPost("preparation", body, signal, dispatch),
      );
  }

  static offlinePersonalFonts(
    auth: { apiKey: string } | { csrfToken: string },
    dispatch: (url: URL, init: RequestInit) => Promise<Response>,
  ) {
    if (typeof dispatch !== "function") throw new TypeError();
    const origin = "https://renderer.invalid";
    const path = "personal-preparation";
    if ("apiKey" in auth) {
      const client = new RendererClient(origin, auth.apiKey);
      return personalFontClient(async (body, signal) =>
        responseJson(await client.fontPost(path, body, signal, dispatch)),
      );
    }
    return personalFontClient(async (body, signal) =>
      responseJson(
        await dispatch(new URL("/app/api/v1/fonts/" + path, origin), {
          method: "POST",
          credentials: "same-origin",
          redirect: "error",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": auth.csrfToken,
          },
          body: JSON.stringify(body),
          ...(signal && { signal }),
        }),
      ),
    );
  }

  private fontPost(
    action: string,
    body: unknown,
    signal?: AbortSignal,
    dispatch: (
      url: URL,
      init: RequestInit,
    ) => Promise<Response> = transportFetch,
  ) {
    return dispatch(
      new URL(`${PUBLIC_API_PREFIX}/fonts/${action}`, this.#baseUrl),
      {
        method: "POST",
        headers: this.headers({ "Content-Type": "application/json" }),
        redirect: "error",
        body: JSON.stringify(body),
        ...(signal && { signal }),
      },
    );
  }

  async checkFonts(
    input: z.infer<typeof fontCheckRequestSchema>,
    signal?: AbortSignal,
  ) {
    return fontCheckResponseSchema.parse(
      await responseJson(
        await this.fontPost(
          "check",
          fontCheckRequestSchema.parse(input),
          signal,
        ),
      ),
    );
  }

  async diagnoseFonts(repair?: string) {
    return responseJson(
      await this.fontPost("diagnose", fontDiagnosisSchema.parse({ repair })),
    );
  }

  async importFonts(file: Blob, signal?: AbortSignal) {
    if (file.size > 32 * 1024 ** 2 + 400 * 1024 + 1)
      throw new AppError("FONT_TOO_LARGE", "Font exceeds 32 MiB", 413);
    return fontExportSchema.parse(
      await this.fontRequest("/import", "POST", file, signal),
    );
  }

  async exportFonts(fontIds: string[], signal?: AbortSignal) {
    const response = await this.fontPost(
      "export",
      fontExportSchema.parse({ fontIds }),
      signal,
    );
    if (!response.ok) await responseJson(response);
    const limit = 32 * 1024 ** 2 + 400 * 1024 + 1;
    if (
      !response.body ||
      response.headers.get("content-type") !== "application/octet-stream"
    )
      throw new AppError("INVALID_RESPONSE", "Invalid font declaration", 502);
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of Readable.fromWeb(
      response.body as Parameters<typeof Readable.fromWeb>[0],
    ) as AsyncIterable<Buffer>) {
      total += chunk.length;
      if (total > limit)
        throw new AppError("FONT_TOO_LARGE", "Font exceeds 32 MiB", 413);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async uploadFont(
    declaration: z.infer<typeof fontDeclarationSchema>,
    file: Blob,
    signal?: AbortSignal,
  ) {
    if (file.size > 32 * 1024 ** 2)
      throw new AppError("FONT_TOO_LARGE", "Font exceeds 32 MiB", 413);
    const body = new Blob([JSON.stringify(declaration), "\n", file]);
    return fontDetailSchema.parse(
      await this.fontRequest("", "POST", body, signal),
    );
  }

  async listFonts(cursor?: string, signal?: AbortSignal, pageSize?: number) {
    const query = new URLSearchParams();
    if (cursor) query.set("cursor", cursor);
    if (pageSize !== undefined) query.set("pageSize", String(pageSize));
    return fontPageSchema.parse(
      await this.fontRequest(
        query.size ? "?" + query.toString() : "",
        "GET",
        undefined,
        signal,
      ),
    );
  }

  private fontPath(id: string) {
    if (!fontIdSchema.safeParse(id).success)
      throw new AppError(
        "FONT_NOT_FOUND",
        "Font is missing or unavailable",
        400,
      );
    return "/" + id;
  }

  async showFont(id: string, signal?: AbortSignal) {
    return fontDetailSchema.parse(
      await this.fontRequest(this.fontPath(id), "GET", undefined, signal),
    );
  }

  async changeFont(id: string, action: "share" | "disable" | "delete") {
    const path = this.fontPath(id);
    const result =
      action === "delete"
        ? await this.fontRequest(path, "DELETE")
        : await this.fontRequest(path + "/" + action, "POST");
    return z
      .object({ id: z.literal(id), action: z.literal(action) })
      .parse(result);
  }

  async listProjects(
    options: RendererRequestOptions & {
      cursor?: string | undefined;
      pageSize?: number | undefined;
    } = {},
  ): Promise<ProjectPage> {
    const url = new URL(`${PUBLIC_API_PREFIX}/projects`, this.#baseUrl);
    if (options.cursor !== undefined)
      url.searchParams.set("cursor", options.cursor);
    if (options.pageSize !== undefined)
      url.searchParams.set("pageSize", String(options.pageSize));
    const response = await transportFetch(url, {
      headers: noStoreRequestHeaders(this.headers()),
      cache: "no-store",
      redirect: "error",
      signal: options.signal ?? null,
    });
    return projectPageSchema.parse(await responseJson(response));
  }
  async getProject(
    id: string,
    options: {
      cursor?: string | undefined;
      pageSize?: number | undefined;
    } = {},
  ): Promise<ProjectDetail> {
    const url = new URL(
      `${PUBLIC_API_PREFIX}/projects/${encodeURIComponent(id)}`,
      this.#baseUrl,
    );
    if (options.cursor !== undefined)
      url.searchParams.set("cursor", options.cursor);
    if (options.pageSize !== undefined)
      url.searchParams.set("pageSize", String(options.pageSize));
    const response = await transportFetch(url, {
      headers: noStoreRequestHeaders(this.headers()),
      cache: "no-store",
      redirect: "error",
    });
    return projectDetailSchema.parse(await responseJson(response));
  }
  async projectFinalVersion(
    projectId: string,
    update?: ProjectFinalVersionUpdate,
  ) {
    const url = new URL(
      `${PUBLIC_API_PREFIX}/projects/${encodeURIComponent(projectId)}/final-version`,
      this.#baseUrl,
    );
    const response = await transportFetch(url, {
      ...(update === undefined
        ? { headers: noStoreRequestHeaders(this.headers()) }
        : {
            method: "PATCH",
            headers: this.headers({ "Content-Type": "application/json" }),
            body: JSON.stringify(update),
          }),
      cache: "no-store",
      redirect: "error",
    });
    return projectFinalVersionSchema.parse(await responseJson(response));
  }
  async listJobs(
    options: {
      cursor?: string | undefined;
      includeAvailability?: boolean;
      pageSize?: number | undefined;
      status?: JobStatus | undefined;
    } = {},
  ) {
    const url = new URL(`${PUBLIC_API_PREFIX}/job-tickets/list`, this.#baseUrl);
    if (options.status !== undefined)
      url.searchParams.set("status", options.status);
    return this.readJobsPage(url, options);
  }
  async listProjectRevisionJobs(
    projectId: string,
    revisionId: string,
    options: {
      cursor?: string | undefined;
      includeAvailability?: boolean;
      pageSize?: number | undefined;
    } = {},
  ) {
    const url = new URL(
      `${PUBLIC_API_PREFIX}/projects/${encodeURIComponent(projectId)}/revisions/${encodeURIComponent(revisionId)}/jobs`,
      this.#baseUrl,
    );
    return this.readJobsPage(url, options);
  }
  private async readJobsPage(
    url: URL,
    options: {
      cursor?: string | undefined;
      includeAvailability?: boolean;
      pageSize?: number | undefined;
    },
  ) {
    if (options.includeAvailability)
      url.searchParams.set("includeAvailability", "true");
    if (options.cursor !== undefined)
      url.searchParams.set("cursor", options.cursor);
    if (options.pageSize !== undefined)
      url.searchParams.set("pageSize", String(options.pageSize));
    const response = await transportFetch(url, {
      headers: noStoreRequestHeaders(this.headers()),
      cache: "no-store",
      redirect: "error",
    });
    return projectRevisionJobsPageSchema.parse(await responseJson(response));
  }
  async listProjectRevisionFiles(
    projectId: string,
    revisionId: string,
    options: RendererRequestOptions & {
      offset?: number | undefined;
      limit?: number | undefined;
    } = {},
  ) {
    const query = new URLSearchParams();
    if (options.offset !== undefined)
      query.set("offset", String(options.offset));
    if (options.limit !== undefined) query.set("limit", String(options.limit));
    return savedRevisionFilesPageSchema.parse(
      await this.#readProjectRevisionFiles(
        projectId,
        revisionId,
        query,
        options.signal,
      ),
    );
  }
  async runAuthoringOperation(
    operation: RendererApiAuthoringTool,
    input: Readonly<Record<string, unknown>>,
    options: RendererRequestOptions & { includeUserLimits?: boolean } = {},
  ): Promise<unknown> {
    return this.#authoringOperation(operation, input, options);
  }
  async #authoringOperation(
    operation: RendererApiAuthoringTool,
    input: Readonly<Record<string, unknown>>,
    options: RendererRequestOptions & { includeUserLimits?: boolean },
    requestFontReceipt = false,
  ): Promise<unknown> {
    if (operation === "search_fonts" && input.check) {
      const report = await this.checkFonts(
        fontCheckRequestSchema.parse(input.check),
        options.signal,
      );
      return fontSearchResult(report);
    }
    if (operation === "search_fonts" && input.collection === "registered") {
      if (typeof input.fontId === "string")
        return {
          search: registeredFontDetail(
            await this.showFont(input.fontId, options.signal),
          ),
        };
      const page = await this.listFonts(
        typeof input.cursor === "string" ? input.cursor : undefined,
        options.signal,
        typeof input.pageSize === "number" ? input.pageSize : undefined,
      );
      return { search: registeredFontSearch(page) };
    }
    const route = rendererApiAuthoringRoutes[operation];
    let path: string = route.suffix;
    const { storageDiagnostics, ...operationInput } = input;
    let parameters = operationInput;
    if (route.resource !== "collection") {
      const idKey = route.resource === "project" ? "projectId" : "jobId";
      const { [idKey]: id, ...resourceParameters } = operationInput;
      const pattern =
        route.resource === "project"
          ? /^project_[a-f0-9]{32}$/
          : /^job_[a-f0-9]{32}$/;
      if (typeof id !== "string" || !pattern.test(id))
        throw new AppError(
          "INVALID_REQUEST",
          "A valid Project or Job ID is required",
          400,
        );
      if (route.resource === "render-ticket") {
        const { idempotencyKey } = resourceParameters;
        if (typeof idempotencyKey !== "string")
          throw new AppError(
            "INVALID_REQUEST",
            "An Idempotency-Key is required",
            400,
          );
        const { job } = await this.retrySvgJob(id, idempotencyKey, options);
        if (job === undefined)
          throw new AppError(
            "AUTHORING_UNAVAILABLE",
            `SVG retry was accepted for ${id}. Read its state with get_render_status.`,
            501,
          );
        return { job };
      }
      const collection =
        route.resource === "project" ? "projects" : "job-tickets";
      path = `/${collection}/${encodeURIComponent(id)}${route.suffix}`;
      parameters = resourceParameters;
    }
    const url = new URL(`${PUBLIC_API_PREFIX}${path}`, this.#baseUrl);
    const body =
      "inspectionParam" in route
        ? {
            pdfSha256: parameters.pdfSha256,
            params: parameters[route.inspectionParam],
          }
        : parameters;
    if (route.method === "GET")
      for (const [key, value] of Object.entries(parameters)) {
        if (
          typeof value === "number" ||
          typeof value === "string" ||
          (operation === "get_render_diagnostics" &&
            key === "includeEarlierPasses" &&
            value === true)
        )
          url.searchParams.set(key, String(value));
        else if (
          operation === "get_project_document_state" &&
          key === "history" &&
          value !== undefined
        )
          url.searchParams.set(key, JSON.stringify(value));
      }
    const hasBody = route.method !== "GET";
    const evidence =
      operation === "get_project_storage_usage" && options.includeUserLimits
        ? {
            prefer: storageLimitsPreference,
            fallback: storageDiagnosticsPreference,
            field: "activeJobs",
          }
        : operation === "get_render_manifest"
          ? {
              prefer: localMcpManifestStageDatesPreference,
              fallback: localMcpManifestResourcesPreference,
              field: "pdfFontResources",
            }
          : operation === "compare_render_quality"
            ? {
                prefer: localMcpPdfComparisonDatesPreference,
                fallback: localMcpSplitPdfComparisonPreference,
                field: "pageInfo",
              }
            : operation === "check_document_requirements"
              ? {
                  prefer: localMcpExternalProcessingPreference,
                  fallback: localMcpDocumentRequirementsPreference,
                  field: "checkerVersion",
                }
              : undefined;
    const request = (prefer?: string, details = false) => {
      const target = new URL(url);
      if (!hasBody && details) target.searchParams.set("details", "v2");
      return transportFetch(target, {
        method: route.method,
        headers: noStoreRequestHeaders(
          this.headers({
            ...(hasBody ? { "Content-Type": "application/json" } : {}),
            ...(prefer ? { Prefer: prefer } : {}),
            ...(operation === "get_renderer_capabilities"
              ? { Prefer: prefer ?? localMcpOperationAvailabilityPreference }
              : {}),
            ...(operation === "get_render_diagnostics"
              ? {
                  Prefer:
                    input.compact === true
                      ? compactDiagnosticsPreference
                      : (prefer ?? focusedDiagnosticsPreference),
                }
              : {}),
            ...(operation === "probe_document_requirements"
              ? { Prefer: localMcpDocumentRequirementsPreference }
              : {}),
            ...(operation === "apply_project_revision_cleanup" ||
            operation === "get_project_revision_cleanup_status"
              ? { Prefer: localMcpCleanupRetentionPreference }
              : {}),
          }),
        ),
        cache: "no-store",
        redirect: "error",
        ...(hasBody
          ? {
              body: JSON.stringify(details ? { ...body, details: "v2" } : body),
            }
          : {}),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
    };
    // Inspection endpoints negotiate in the query or JSON body. The
    // previous strict schema rejects the extra field before queueing work.
    if (
      operation === "get_render_quality_report" ||
      operation === "request_render_quality_report" ||
      operation === "get_render_preview_sheet"
    ) {
      try {
        return await authoringResponse(await request(undefined, true), true);
      } catch (error) {
        if (!(
          error instanceof AppError &&
          error.status === 400 &&
          error.code === "INVALID_REQUEST"
        ))
          throw error;
      }
    }
    // An older server ignores unknown preferences and returns its legacy shape.
    // Negotiate the older strict shapes only when the new fields are absent.
    if (operation === "get_renderer_capabilities") {
      const modern = await request(localMcpPreviewLimitsPreference);
      // An older server may require render:create for an unknown preference.
      if (modern.status === 403) await modern.body?.cancel();
      else {
        const result = await authoringResponse(modern);
        if (
          typeof result === "object" &&
          result &&
          "operationAvailability" in result
        )
          return result;
      }
    }
    const productionField =
      operation === "get_render_manifest"
        ? "production"
        : operation === "compare_render_quality"
          ? "executionComparison"
          : undefined;
    if (productionField)
      for (const preference of [
        ...(operation === "get_render_manifest"
          ? [
              localMcpPdfAvailabilityPreference,
              localMcpPdfCheckPreference,
              localMcpPdfDetailsPreference,
            ]
          : []),
        localMcpFontEvidencePreference,
        localMcpProductionPreference,
      ]) {
        const modern = await request(preference);
        const result = await authoringResponse(
          modern,
          route.resource === "job",
        );
        if (
          modern.status !== 200 ||
          typeof result !== "object" ||
          result === null ||
          (Object.hasOwn(result, productionField) &&
            ((preference !== localMcpPdfAvailabilityPreference &&
              preference !== localMcpPdfDetailsPreference &&
              preference !== localMcpPdfCheckPreference) ||
              Object.hasOwn(result, "fontEvidence")))
        )
          return result;
      }
    const response = await request(
      operation === "retry_render" && requestFontReceipt
        ? renderFontReceiptPreference
        : (evidence?.prefer ??
            (storageDiagnostics === "v2"
              ? storageDiagnosticsPreference
              : undefined)),
    );
    const value = await authoringResponse(response, route.resource === "job");
    if (
      operation === "get_render_diagnostics" &&
      input.compact !== true &&
      typeof value === "object" &&
      value &&
      "diagnostics" in value &&
      typeof value.diagnostics === "object" &&
      value.diagnostics &&
      !Object.hasOwn(value.diagnostics, "missingFonts")
    ) {
      const fonts = await authoringResponse(
        await request(fontDiagnosticsPreference),
        true,
      );
      if (
        typeof fonts === "object" &&
        fonts &&
        "diagnostics" in fonts &&
        typeof fonts.diagnostics === "object" &&
        fonts.diagnostics &&
        Object.hasOwn(fonts.diagnostics, "missingFonts")
      )
        return fonts;
      return authoringResponse(
        await request(localMcpDiagnosticsLogDigestPreference),
        true,
      );
    }
    if (
      evidence &&
      response.status === 200 &&
      typeof value === "object" &&
      value !== null &&
      !Object.hasOwn(value, evidence.field)
    )
      return authoringResponse(
        await request(evidence.fallback),
        route.resource === "job",
      );
    return value;
  }
  async downloadProjectRevisionSource(
    projectId: string,
    revisionId: string,
    destination: string,
    options: RendererRequestOptions = {},
  ): Promise<{ size: number; sha256: string }> {
    const path = `${PUBLIC_API_PREFIX}/projects/${projectIdSchema.parse(projectId)}/revisions/${projectRevisionIdSchema.parse(revisionId)}/source.zip`;
    const response = await transportFetch(new URL(path, this.#baseUrl), {
      headers: noStoreRequestHeaders(this.headers()),
      cache: "no-store",
      redirect: "error",
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (!response.ok) await authoringResponse(response);
    const length = response.headers.get("X-Source-Zip-Size") ?? "";
    const size = Number(length);
    const sha256 = /^"([a-f0-9]{64})"$/.exec(
      response.headers.get("ETag") ?? "",
    )?.[1];
    if (
      response.status !== 200 ||
      response.headers.get("Content-Type") !== "application/zip" ||
      !/^\d+$/.test(length) ||
      !Number.isSafeInteger(size) ||
      sha256 === undefined
    ) {
      await response.body?.cancel();
      throw new AppError(
        "INVALID_ARTIFACT_METADATA",
        "Saved Source ZIP size and SHA-256 are required",
        502,
      );
    }
    await this.#saveDownload(
      response,
      destination,
      { size, sha256 },
      options.signal,
    );
    return { size, sha256 };
  }
  async listSources(
    options: RendererRequestOptions &
      SourceSearch & {
        cursor?: string | undefined;
        pageSize?: number | undefined;
      } = {},
  ) {
    const query = new URLSearchParams();
    if (options.cursor !== undefined) query.set("cursor", options.cursor);
    if (options.pageSize !== undefined)
      query.set("pageSize", String(options.pageSize));
    for (const key of [
      "fileName",
      "project",
      "date",
      "createdFrom",
      "createdBefore",
    ] as const) {
      const value = options[key];
      if (value !== undefined) query.set(key, value);
    }
    return sourceDownloadPageSchema.parse(
      await this.#readSources("list", query, options.signal),
    );
  }
  async getSourcePage(
    sourceId: string,
    offset = 0,
    options: RendererRequestOptions = {},
  ) {
    const id = sourceDownloadTargetSchema.shape.sourceId.parse(sourceId);
    return sourceDownloadDetailSchema.parse(
      await this.#readSources(
        id,
        new URLSearchParams({ offset: String(offset) }),
        options.signal,
      ),
    );
  }
  /** Source state with every file path. */
  async getSource(sourceId: string, options: RendererRequestOptions = {}) {
    const paths: string[] = [];
    for (let offset = 0; ;) {
      const { nextOffset, ...source } = await this.getSourcePage(
        sourceId,
        offset,
        options,
      );
      // The Source can expire between pages. A partial list is not returned.
      if (source.availability !== "ready") return { ...source, paths: [] };
      paths.push(...source.paths);
      if (nextOffset === null) return { ...source, paths };
      if (nextOffset <= offset)
        throw new AppError(
          "INVALID_RESPONSE",
          "Source file list did not advance",
          502,
        );
      offset = nextOffset;
    }
  }
  async #readSources(
    path: string,
    query: URLSearchParams,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const url = new URL(
      `${PUBLIC_API_PREFIX}/sources/downloads/${path}`,
      this.#baseUrl,
    );
    url.search = query.toString();
    const response = await transportFetch(url, {
      headers: noStoreRequestHeaders(this.headers()),
      cache: "no-store",
      redirect: "error",
      signal: signal ?? null,
    });
    return responseJson(response);
  }
  async downloadSource(
    target: z.input<typeof sourceDownloadTargetSchema>,
    save: (write: (output: Writable) => Promise<void>) => Promise<void>,
    options: RendererRequestOptions & { expectedSha256?: string } = {},
  ) {
    const { sourceId, path } = sourceDownloadTargetSchema.parse(target);
    const url = new URL(
      `${PUBLIC_API_PREFIX}/sources/downloads/${sourceId}/${path === undefined ? "archive" : "file"}`,
      this.#baseUrl,
    );
    if (path !== undefined) url.searchParams.set("path", path);
    const mimeType: "application/zip" | "application/octet-stream" =
      path === undefined ? "application/zip" : "application/octet-stream";
    const response = await transportFetch(url, {
      headers: noStoreRequestHeaders(this.headers()),
      cache: "no-store",
      redirect: "error",
      signal: options.signal ?? null,
    });
    if (!response.ok) await throwResponse(response);
    const length = response.headers.get("X-Source-Download-Size") ?? "";
    const size = Number(length);
    const digest = /^sha-256=:([A-Za-z0-9+/]{43}=):$/.exec(
      response.headers.get("Content-Digest") ?? "",
    )?.[1];
    if (
      response.status !== 200 ||
      response.headers.get("Content-Type") !== mimeType ||
      !/^\d+$/.test(length) ||
      !Number.isSafeInteger(size) ||
      digest === undefined
    ) {
      await response.body?.cancel();
      throw new AppError(
        "INVALID_ARTIFACT_METADATA",
        "Source size and SHA-256 are required",
        502,
      );
    }
    const sha256 = Buffer.from(digest, "base64").toString("hex");
    if (
      options.expectedSha256 !== undefined &&
      options.expectedSha256 !== sha256
    ) {
      await response.body?.cancel();
      throw new AppError(
        "SOURCE_DOWNLOAD_STALE",
        "Source does not match the expected SHA-256",
        409,
      );
    }
    const body = response.body;
    if (body === null)
      throw new AppError("EMPTY_DOWNLOAD", "Source response body is empty");
    try {
      await save(async (output) => {
        await writeVerifiedDownload(
          body,
          output,
          { size, sha256 },
          options.signal,
        );
      });
    } catch (error) {
      await body.cancel().catch(() => undefined);
      throw error;
    }
    return { size, sha256, mimeType };
  }
  async getProjectRevisionFile(
    projectId: string,
    revisionId: string,
    path: string,
    options: RendererRequestOptions & { offset?: number | undefined } = {},
  ) {
    const query = new URLSearchParams({ path });
    if (options.offset !== undefined)
      query.set("offset", String(options.offset));
    return savedRevisionFileTextSchema.parse(
      await this.#readProjectRevisionFiles(
        projectId,
        revisionId,
        query,
        options.signal,
      ),
    );
  }
  async #readProjectRevisionFiles(
    projectId: string,
    revisionId: string,
    query: URLSearchParams,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const url = new URL(
      `${PUBLIC_API_PREFIX}/projects/${encodeURIComponent(projectId)}/revisions/${encodeURIComponent(revisionId)}/files`,
      this.#baseUrl,
    );
    url.search = query.toString();
    const response = await transportFetch(url, {
      headers: noStoreRequestHeaders(this.headers()),
      cache: "no-store",
      redirect: "error",
      ...(signal === undefined ? {} : { signal }),
    });
    return await authoringResponse(response);
  }
  async createProject(
    displayName: string,
    idempotencyKey: string = randomUUID(),
  ): Promise<{ id: string }> {
    if (!renderIdempotencyKeyPattern.test(idempotencyKey))
      throw new AppError(
        "INVALID_IDEMPOTENCY_KEY",
        "A valid Idempotency-Key is required",
        400,
      );
    const submit = async () => {
      const response = await transportFetch(
        new URL(`${PUBLIC_API_PREFIX}/projects`, this.#baseUrl),
        {
          method: "POST",
          headers: this.headers({
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
          }),
          body: JSON.stringify({ displayName }),
          redirect: "error",
        },
      );
      return z
        .object({ id: projectIdSchema })
        .parse(await responseJson(response));
    };
    try {
      return await submit();
    } catch (error) {
      if (
        error instanceof AppError &&
        error.status < 500 &&
        error.status !== 408
      )
        throw error;
      let cause = error;
      if (isRetryableConnectionFailure(error)) {
        try {
          return await submit();
        } catch (retryError) {
          // A rejected retry cannot rule out creation by the first request.
          cause = retryError;
        }
      }
      const failure =
        cause instanceof AppError
          ? cause
          : new AppError("INVALID_RESPONSE", "Invalid server response", 502);
      throw new AppError(failure.code, failure.message, failure.status, {
        ...failure.details,
        admissionUncertain: true,
        idempotencyKey,
        projectCreation: true,
      });
    }
  }
  async renameProject(
    id: string,
    displayName: string,
  ): Promise<{ id: string; displayName: string }> {
    const response = await transportFetch(
      new URL(
        `${PUBLIC_API_PREFIX}/projects/${encodeURIComponent(id)}`,
        this.#baseUrl,
      ),
      {
        method: "PATCH",
        headers: this.headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({ displayName }),
        redirect: "error",
      },
    );
    return z
      .object({ id: projectIdSchema, displayName: z.string() })
      .parse(await responseJson(response));
  }
  async deleteProject(id: string): Promise<void> {
    const response = await transportFetch(
      new URL(
        `${PUBLIC_API_PREFIX}/projects/${encodeURIComponent(id)}`,
        this.#baseUrl,
      ),
      {
        method: "DELETE",
        headers: this.headers(),
        redirect: "error",
      },
    );
    await responseJson(response);
  }
  async attachProjectRevision(
    input: {
      projectId: string;
      sourceId: string;
      entrypoint: string;
      displayName: string;
      originalFilename: string;
      outputs?: readonly RenderOutput[];
      engine?: RenderEngine | undefined;
      fontIds?: readonly string[] | undefined;
    },
    options?: RendererRequestOptions,
  ): Promise<AttachProjectRevisionResponse> {
    const response = await transportFetch(
      new URL(
        `${PUBLIC_API_PREFIX}/projects/${encodeURIComponent(input.projectId)}/revisions`,
        this.#baseUrl,
      ),
      {
        method: "POST",
        headers: this.headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          sourceId: input.sourceId,
          entrypoint: input.entrypoint,
          displayName: input.displayName,
          originalFilename: input.originalFilename,
          outputs: input.outputs ?? ["pdf"],
          engine: input.engine,
          fontIds: input.fontIds,
        }),
        redirect: "error",
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
    return attachProjectRevisionResponseSchema.parse(
      await responseJson(response),
    );
  }
  async renderProjectRevision(
    projectId: string,
    revisionId: string,
    idempotencyKey: string,
    outputs?: readonly RenderOutput[],
    options?: RerenderOptions,
  ) {
    const response = await transportFetch(
      new URL(
        `${PUBLIC_API_PREFIX}/projects/${encodeURIComponent(projectId)}/revisions/${encodeURIComponent(revisionId)}/render`,
        this.#baseUrl,
      ),
      {
        method: "POST",
        headers: this.headers({
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
          ...(options?.requestFontReceipt
            ? { Prefer: renderFontReceiptPreference }
            : {}),
        }),
        body: JSON.stringify(outputs === undefined ? {} : { outputs }),
        redirect: "error",
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      },
    );
    const value = await responseJson(response);
    const admission = parseJobAdmission(
      value,
      sourceRenderResponseSchema.extend({
        projectId: projectIdSchema,
        revisionId: projectRevisionIdSchema,
      }),
    );
    return { ...admission, ...receiptFields(value, options) };
  }
  async job(
    ...args:
      | [
          jobId: string,
          jobTicket: string,
          options?: RendererRequestOptions | undefined,
        ]
      | [
          rendererUrl: string,
          jobId: string,
          jobTicket: string,
          options?: RendererRequestOptions | undefined,
        ]
  ): Promise<JobResponse> {
    let base: string, jobId: string, ticket: string, path: string;
    let options: RendererRequestOptions | undefined;
    // A third options object is not the legacy three-string overload.
    if (typeof args[2] === "string") {
      base = args[0];
      jobId = args[1];
      ticket = args[2];
      options = args[3];
      path = `/v1/jobs/${jobId}`;
    } else {
      [jobId, ticket] = args;
      options = args[2];
      base = this.#baseUrl.toString();
      path = `${PUBLIC_API_PREFIX}/jobs/${jobId}`;
    }
    const response = await transportFetch(
      freshUrl(this.credentialTarget(new URL(path, base))),
      {
        headers: noStoreRequestHeaders(
          this.headers({ Authorization: `Bearer ${ticket}` }),
        ),
        cache: "no-store",
        redirect: "error",
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      },
    );
    const job = jobResponseSchema.parse(await responseJson(response));
    // A pre-upgrade server may still send stderr in a saved failure.
    job.errorMessage = publicRenderMessage(
      job.errorMessage,
      null,
      job.errorCode?.startsWith("SVG_"),
    );
    if (job.stages) {
      for (const key of ["pdf", "svg"] as const) {
        const stage = job.stages[key];
        stage.errorMessage = publicRenderMessage(
          stage.errorMessage,
          null,
          key === "svg",
        );
      }
    }
    return job;
  }
  async renewJobTicket(
    jobId: string,
    options?: RendererRequestOptions,
  ): Promise<{ jobTicket: string; expiresAt: string }> {
    const response = await transportFetch(
      new URL(`${PUBLIC_API_PREFIX}/job-tickets/${jobId}`, this.#baseUrl),
      {
        method: "POST",
        headers: this.headers(),
        redirect: "error",
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      },
    );
    return ticketRenewalSchema.parse(await responseJson(response));
  }
  async action(
    ...args:
      | [jobId: string, jobTicket: string, action: "cancel" | "delete"]
      | [
          rendererUrl: string,
          jobId: string,
          jobTicket: string,
          action: "cancel" | "delete",
        ]
  ): Promise<void> {
    let base: string,
      jobId: string,
      ticket: string,
      action: "cancel" | "delete",
      prefix: string;
    if (args.length === 4) {
      [base, jobId, ticket, action] = args;
      prefix = "/v1";
    } else {
      [jobId, ticket, action] = args;
      base = this.#baseUrl.toString();
      prefix = PUBLIC_API_PREFIX;
    }
    const url = this.credentialTarget(
        new URL(
          `${prefix}/jobs/${jobId}${action === "cancel" ? "/cancel" : ""}`,
          base,
        ),
      ),
      response = await transportFetch(url, {
        method: action === "cancel" ? "POST" : "DELETE",
        headers: this.headers({ Authorization: `Bearer ${ticket}` }),
        redirect: "error",
      });
    if (!response.ok) await throwResponse(response);
  }
  jobUrl(jobId: string): string {
    return new URL(
      `${PUBLIC_API_PREFIX}/jobs/${jobId}`,
      this.#baseUrl,
    ).toString();
  }
  artifactUrl(jobId: string, name: string): string {
    return new URL(
      `${PUBLIC_API_PREFIX}/jobs/${jobId}/artifacts/${name.split("/").map(encodeURIComponent).join("/")}`,
      this.#baseUrl,
    ).toString();
  }
  previewUrl(
    jobId: string,
    page: string,
    resolution?: PreviewResolution,
  ): string {
    return new URL(
      `${PUBLIC_API_PREFIX}/jobs/${jobId}/previews/${encodeURIComponent(page)}${previewResolutionQuery(resolution)}`,
      this.#baseUrl,
    ).toString();
  }
  /** Request one page, then let the caller fetch real Job metadata before a
   * verified download. No invented checksum and no whole-PNG buffer. */
  async preparePreview(
    jobId: string,
    page: number,
    ticket: string,
    options: RendererRequestOptions & {
      resolution?: PreviewResolution | undefined;
    } = {},
  ): Promise<void> {
    if (!Number.isSafeInteger(page) || page < 1 || page > 100)
      throw new AppError(
        "PREVIEW_PAGE_INVALID",
        "Preview page must be 1..100",
        400,
      );
    const target = this.credentialTarget(
        this.previewUrl(jobId, `page-${page}.png`, options.resolution),
      ),
      deadline =
        Date.now() + (options.resolution ? chosenPreviewWaitMs : 60_000);
    let waiting = new AppError(
      "PREVIEW_PENDING",
      "Preview is not ready; retry shortly",
      503,
    );
    for (let attempt = 0; Date.now() < deadline; attempt++) {
      options.signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(Math.max(1, deadline - Date.now())),
        signal = options.signal
          ? AbortSignal.any([options.signal, timeout])
          : timeout;
      const response = await transportFetch(freshUrl(target), {
        headers: noStoreRequestHeaders(
          this.headers({ Authorization: `Bearer ${ticket}` }),
        ),
        cache: "no-store",
        redirect: "error",
        signal,
      });
      if (response.ok) {
        await response.body?.cancel();
        return;
      }
      const retryAfter = response.headers.get("Retry-After");
      if (response.status !== 503)
        await throwResponse(response).catch((error: unknown) => {
          throw withRetryAfter(error, retryAfter);
        });
      const body = await readJsonBody(response);
      const error =
        typeof body === "object" && body !== null && "error" in body
          ? body.error
          : undefined;
      if (
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        typeof error.code !== "string" ||
        !["PREVIEW_PENDING", "PREVIEW_BUSY", "PREVIEW_QUEUE_FULL"].includes(
          error.code,
        )
      )
        throwFromValue(response.status, body);
      // Report whether the page is still pending or the queue stayed busy.
      waiting = withRetryAfter(
        new AppError(
          error.code,
          "message" in error && typeof error.message === "string"
            ? error.message
            : "Preview is not ready; retry shortly",
          503,
        ),
        retryAfter,
      );
      const delay = previewRetryDelay(attempt, retryAfter, deadline);
      if (delay === 0) break;
      await sleep(delay, options.signal);
    }
    throw waiting;
  }
  async download(
    url: string,
    ticket: string,
    destination: string,
    expected: { size: number; sha256: string },
    options?: RendererRequestOptions,
  ): Promise<void> {
    const target = this.credentialTarget(url);
    if (
      !Number.isSafeInteger(expected.size) ||
      expected.size < 0 ||
      !/^[a-f0-9]{64}$/.test(expected.sha256)
    )
      throw new AppError(
        "INVALID_ARTIFACT_METADATA",
        "Artifact size and SHA-256 are required",
        502,
      );
    const response = await transportFetch(freshUrl(target), {
      headers: noStoreRequestHeaders(
        this.headers({ Authorization: `Bearer ${ticket}` }),
      ),
      cache: "no-store",
      redirect: "error",
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
    });
    if (!response.ok) await throwResponse(response);
    await this.#saveDownload(response, destination, expected, options?.signal);
  }
  /** Save the outputs of a finished Job, and its one-off Source on request, as one ZIP. */
  async downloadJobArchive(
    jobId: string,
    destination: string,
    options?: RendererRequestOptions & { includeSource?: boolean },
  ): Promise<void>;
  async downloadJobArchive(
    jobId: string,
    destination: Writable,
    options?: RendererRequestOptions & { includeSource?: boolean },
  ): Promise<{ size: number; sha256: string }>;
  async downloadJobArchive(
    jobId: string,
    destination: string | Writable,
    options: RendererRequestOptions & { includeSource?: boolean } = {},
  ): Promise<void | { size: number; sha256: string }> {
    const url = new URL(
      `${PUBLIC_API_PREFIX}/job-tickets/${encodeURIComponent(jobId)}/archive`,
      this.#baseUrl,
    );
    if (options.includeSource) url.searchParams.set("includeSource", "true");
    const response = await transportFetch(url, {
      headers: noStoreRequestHeaders(this.headers()),
      cache: "no-store",
      redirect: "error",
      signal: options.signal ?? null,
    });
    if (!response.ok) await responseJson(response);
    if (response.headers.get("Content-Type") !== "application/zip") {
      await response.body?.cancel();
      throw new AppError(
        "INVALID_ARTIFACT_METADATA",
        "A ZIP response is required",
        502,
      );
    }
    // The server verifies each file. An interrupted transfer fails here.
    if (typeof destination !== "string") {
      if (!response.body)
        throw new AppError("EMPTY_DOWNLOAD", "Artifact response body is empty");
      return writeVerifiedDownload(
        response.body,
        destination,
        undefined,
        options.signal,
      );
    }
    await this.#saveDownload(response, destination, undefined, options.signal);
  }
  async #saveDownload(
    response: Response,
    destination: string,
    expected: { size: number; sha256: string } | undefined,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    if (response.body === null)
      throw new AppError("EMPTY_DOWNLOAD", "Artifact response body is empty");
    const temporary = `${destination}.part-${randomUUID()}`;
    try {
      const existing = await lstat(destination).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          return undefined;
        throw error;
      });
      if (
        existing !== undefined &&
        (existing.isSymbolicLink() ||
          !existing.isFile() ||
          existing.nlink !== 1)
      )
        throw new AppError(
          "UNSAFE_OUTPUT_PATH",
          "Artifact destination must not be a symbolic link",
          400,
        );
      await writeVerifiedDownload(
        response.body,
        createWriteStream(temporary, { flags: "wx", mode: 0o600 }),
        expected,
        signal,
      );
      const current = await lstat(destination).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          return undefined;
        throw error;
      });
      if (
        current !== undefined &&
        (current.isSymbolicLink() || !current.isFile() || current.nlink !== 1)
      )
        throw new AppError(
          "UNSAFE_OUTPUT_PATH",
          "Artifact destination changed while downloading",
          400,
        );
      signal?.throwIfAborted();
      await rename(temporary, destination);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      await response.body.cancel().catch(() => undefined);
      throw error;
    }
  }
  private credentialTarget(value: string | URL): URL {
    return trustedCredentialUrl(value, this.#trustedOrigins);
  }
  private headers(
    extra: Readonly<Record<string, string>> = {},
  ): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      ...(this.#displayLocale
        ? { "Accept-Language": this.#displayLocale }
        : {}),
      ...(this.#storageDiagnostics === "v2"
        ? { Prefer: storageDiagnosticsPreference }
        : {}),
      ...extra,
    };
  }
}
async function writeVerifiedDownload(
  body: ReadableStream<Uint8Array>,
  output: Writable,
  expected: { size: number; sha256: string } | undefined,
  signal: AbortSignal | undefined,
) {
  const hash = createHash("sha256");
  let size = 0;
  const verifier = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (expected && size > expected.size)
        return callback(
          new AppError(
            "ARTIFACT_INTEGRITY_MISMATCH",
            "Artifact exceeds its advertised size",
            502,
          ),
        );
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  try {
    await pipeline(
      Readable.fromWeb(
        body as import("node:stream/web").ReadableStream<Uint8Array>,
      ),
      verifier,
      output,
      signal === undefined ? {} : { signal },
    );
  } catch (error) {
    // A connection lost mid-download gets the stable code. Aborts, timeouts
    // and local write failures propagate unchanged.
    throw normalizeConnectionFailure(error);
  }
  const sha256 = hash.digest("hex");
  if (expected && (size !== expected.size || sha256 !== expected.sha256))
    throw new AppError(
      "ARTIFACT_INTEGRITY_MISMATCH",
      "Download size or SHA-256 does not match its metadata",
      502,
    );
  return { size, sha256 };
}
export interface RendererRequestOptions {
  readonly signal?: AbortSignal | undefined;
}
interface RerenderOptions extends RendererRequestOptions {
  requestFontReceipt?: boolean;
}

// A missing or malformed extension cannot invalidate an accepted Job.
function receiptFields(
  value: unknown,
  options?: RerenderOptions,
): { fontReceipt?: RenderFontReceipt } {
  if (
    !options?.requestFontReceipt ||
    !value ||
    typeof value !== "object" ||
    !("fontReceipt" in value)
  )
    return {};
  const parsed = renderFontReceiptSchema.safeParse(value.fontReceipt);
  if (!parsed.success) return {};
  const { items } = parsed.data;
  if (
    items.some(
      ({ id, version }) =>
        !fontIdSchema.safeParse(id).success ||
        !fontDeclarationSchema.shape.version.safeParse(version).success ||
        !version.trim() ||
        /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(version),
    ) ||
    new Set(items.map(({ id }) => id)).size !== items.length
  )
    return {};
  return { fontReceipt: parsed.data };
}
export interface RendererClientOptions {
  readonly trustedRendererOrigins?: readonly string[];
  readonly displayLocale?: DisplayLocale;
  readonly storageDiagnostics?: "v2";
}
function freshUrl(url: URL): URL {
  url.searchParams.set("fresh", `${Date.now()}-${randomUUID()}`);
  return url;
}
function noStoreRequestHeaders(
  headers: Readonly<Record<string, string>>,
): Record<string, string> {
  return { ...headers, "Cache-Control": "no-store", Pragma: "no-cache" };
}
const ticketRenewalSchema = z.object({
  jobTicket: z.string().min(1),
  expiresAt: z.iso.datetime(),
});
const renderRetryResponseSchema = z.object({
  job: z.object({
    id: z.string().regex(/^job_[a-f0-9]{32}$/),
    status: JobStatusSchema,
    retryOf: z.string(),
  }),
});
function parseJobAdmission<T>(value: unknown, schema: z.ZodType<T>): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const identity = sourceRenderResponseSchema
    .pick({ jobId: true })
    .safeParse(value);
  throw new AppError(
    "INVALID_RESPONSE",
    "Server returned an incomplete Job admission response",
    502,
    identity.success ? { jobId: identity.data.jobId } : undefined,
  );
}

/**
 * Call the global fetch at request time. A connection-level failure becomes a
 * stable RENDERER_CONNECTION_FAILED error that keeps the original as its
 * cause. Aborts, timeouts and unexpected exceptions propagate unchanged.
 */
async function transportFetch(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (error) {
    throw normalizeConnectionFailure(error);
  }
}

/** Read a JSON body; a body that is not JSON becomes an INVALID_RESPONSE error value. */
function readJsonBody(response: Response): Promise<unknown> {
  return (response.json() as Promise<unknown>).catch((error: unknown) => {
    // Only a body that is not JSON is an invalid response. A connection
    // that fails while the body is read stays a transport failure.
    if (!(error instanceof SyntaxError))
      throw normalizeConnectionFailure(error);
    return {
      error: {
        code: "INVALID_RESPONSE",
        message: "Server returned invalid JSON",
      },
    };
  });
}

async function responseJson(response: Response): Promise<unknown> {
  const value = await readJsonBody(response);
  if (!response.ok) {
    try {
      throwFromValue(response.status, value);
    } catch (error) {
      // Status readers may honour the server's requested delay.
      throw withRetryAfter(error, response.headers.get("Retry-After"));
    }
  }
  return value;
}
async function authoringResponse(
  response: Response,
  legacyJobRoute = false,
): Promise<unknown> {
  try {
    return await responseJson(response);
  } catch (error) {
    if (
      error instanceof AppError &&
      (error.status === 405 ||
        (error.status === 404 &&
          ["NOT_FOUND", "INVALID_RESPONSE", "HTTP_ERROR"].includes(
            error.code,
          )) ||
        (legacyJobRoute &&
          error.status === 400 &&
          error.code === "INVALID_JOB_ID"))
    )
      throw new AppError(
        "AUTHORING_UNAVAILABLE",
        "This server does not support the requested Local MCP authoring operation. Update the server or use its Web editor or Remote MCP.",
        501,
      );
    throw error;
  }
}
async function throwResponse(response: Response): Promise<never> {
  const value: unknown = await (response.json() as Promise<unknown>).catch(
    (error: unknown) => {
      // A body that is not JSON keeps the status-based error. A connection
      // lost while reading the body gets the stable connection code.
      const normalized = normalizeConnectionFailure(error);
      if (normalized !== error) throw normalized;
      return null;
    },
  );
  throwFromValue(response.status, value);
}
function throwFromValue(status: number, value: unknown): never {
  if (typeof value === "object" && value !== null && "error" in value) {
    const error = (
      value as {
        error?: {
          code?: unknown;
          message?: unknown;
          previewErrorCode?: unknown;
          retryable?: unknown;
          currentVersion?: unknown;
          cleanupRetention?: unknown;
          details?: unknown;
        };
      }
    ).error;
    if (typeof error?.code === "string" && typeof error.message === "string") {
      const font = localFontPreparationDiagnostic(
        error.code,
        status,
        error.details,
      );
      if (font?.details)
        throw new AppError(error.code, font.message, status, font.details);
      const quota =
        error.code === "USER_STORAGE_QUOTA" ||
        isDraftReplyQuotaErrorCode(error.code) ||
        (error.code === "PREVIEW_FAILED" &&
          error.previewErrorCode === "USER_STORAGE_QUOTA_EXCEEDED")
          ? storageQuotaDiagnosticSchema.safeParse(error.details).data
          : undefined;
      throw new AppError(
        error.code,
        font?.message ?? error.message,
        status,
        error.code === "PREVIEW_FAILED" &&
          typeof error.previewErrorCode === "string" &&
          typeof error.retryable === "boolean"
          ? {
              previewErrorCode: error.previewErrorCode,
              retryable: error.retryable,
              ...quota,
            }
          : (error.code === "DRAFT_VERSION_CONFLICT" ||
                error.code === "DOCUMENT_CONDITIONS_CONFLICT") &&
              (error.currentVersion === null ||
                (typeof error.currentVersion === "number" &&
                  Number.isSafeInteger(error.currentVersion) &&
                  error.currentVersion >= 0))
            ? { currentVersion: error.currentVersion }
            : (cleanupRecovery(error.code, error.cleanupRetention) ?? quota),
      );
    }
  }
  throw new AppError(
    "HTTP_ERROR",
    `HTTP request failed with status ${status}`,
    status,
  );
}
