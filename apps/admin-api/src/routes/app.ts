import { publicRenderMessage } from "@latex-renderer/contracts";
import { withBackupSourceProtection } from "../../../../deploy/scripts/backup-source-protection.mjs";
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  displayLocales,
  preferredDisplayLanguages,
  resolveDisplayLocale,
} from "@latex-renderer/shared/locale";
import {
  RendererArtifactReads,
  RendererDrafts,
  RendererEnvironment,
  readRenderJobManifest,
  recordedPinnedFonts,
  compareOwnedJobPdfs,
  RendererSourceStore,
  describeSourceDownload,
  listSourceDownloads,
  downloadProjectSource,
  checkFonts,
  checkFontSelection,
  fontStoreForRequest,
  requireFontId,
  inlineArtifactLimit,
  openSourceDownload,
  jobArchiveResponse,
  sourceDownloadResponse,
  sourceDownloadTarget,
  webArtifactRoute,
} from "@latex-renderer/renderer-core";
import {
  retentionFor,
  maintenanceMode,
  jobHistoryRetention,
  pinnedFontIds,
  revisionFontIds,
  ProjectDraftOperations,
  ProjectDocumentState,
  ProjectOperations,
  ProjectOutputRetention,
  ProjectStorage,
  requestedPreviewResolution,
  type JobRow,
  type OwnedJobListRow,
} from "@latex-renderer/database";
import {
  createLegacyRenderTicketRequestSchema,
  createProjectDraftUpdateRequestSchema,
  projectDraftOpenRequestSchema,
  JobStatusSchema,
  sourceSearchSchema,
  hasNulCharacter,
  projectDisplayNameSchema,
  projectDocumentConditionsSchema,
  projectRetentionQuerySchema,
  projectRetentionUpdateSchema,
  projectFinalVersionUpdateSchema,
  projectIdSchema as projectId,
  projectRevisionChangeSchema,
  projectRevisionIdSchema,
  fontCheckRequestSchema,
  fontDiagnosisSchema,
  fontExportSchema,
  fontIdsSchema,
  renderEngineSchema,
  renderOutputsSchema,
  storageDiagnosticsPreference,
} from "@latex-renderer/contracts";
import {
  rendererApiAuthoringTools,
  sharedSourceBytes,
  legacyProjectStorageUsage,
} from "@latex-renderer/contracts/renderer-mcp-definitions";
import {
  AppError,
  DEFAULT_RESOURCE_LIMITS,
  effectiveResourceLimits,
  pageSize,
} from "@latex-renderer/shared";
import { validateEntrypointPath } from "@latex-renderer/zip-validation";
import { installFontTransfers } from "./font-transfers.js";
import { requireAppActor } from "../auth/actor.js";
import {
  adminArtifactResponse,
  adminArtifactsArchiveResponse,
  auditJobArchive,
  adminPreviewResponse,
  projectBundleResponse,
} from "../services/artifacts.js";
import { AdminJobsService } from "../services/jobs.js";
import { AppProjectsService } from "../services/app-projects.js";
import type { AdminDependencies, AppActor } from "../types.js";
import { parse, readJson } from "./helpers.js";

const definitions = rendererApiAuthoringTools();
export const appProtectionSchema =
  definitions.protect_project_revision.inputSchema.omit({ projectId: true });
export const appCleanupPlanSchema =
  definitions.plan_project_revision_cleanup.inputSchema.omit({
    projectId: true,
  });
export const appCleanupApplySchema =
  definitions.apply_project_revision_cleanup.inputSchema.omit({
    projectId: true,
  });
const jobId = z.string().regex(/^job_[a-f0-9]{32}$/),
  artifactSha256 = z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  sourceId = z.string().regex(/^source_[a-f0-9]{32}$/),
  displayName = projectDisplayNameSchema,
  filename = z
    .string()
    .trim()
    .min(1)
    .max(240)
    .refine(
      (value) =>
        !value.includes("/") &&
        !value.includes("\\") &&
        value !== "." &&
        value !== ".." &&
        !hasNulCharacter(value),
      "Filename is invalid",
    );

const draftVersion = z.number().int().positive();
export const appLocaleRequestSchema = z.strictObject({
  locale: z.enum(displayLocales),
});
export const appProjectNameRequestSchema = z.strictObject({ displayName });
export const appRenderTicketRequestSchema = z.strictObject({
  sourceId,
  entrypoint: z.string().min(1).max(240),
  projectId,
  displayName,
  originalFilename: filename,
  outputs: renderOutputsSchema,
  engine: renderEngineSchema.optional(),
  fontIds: fontIdsSchema.optional(),
});
export const appConditionsRequestSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative(),
  entries: projectDocumentConditionsSchema,
});
export const appDraftVersionRequestSchema = z.strictObject({
  version: draftVersion,
});
export const appDraftReplaceRequestSchema = appDraftVersionRequestSchema.extend(
  {
    revisionId: projectRevisionIdSchema,
  },
);
export const appDraftTextRequestSchema = appDraftVersionRequestSchema.extend({
  path: z.string().min(1).max(2048),
  text: z.string(),
});
export const appRevisionRenderRequestSchema = z.strictObject({
  outputs: renderOutputsSchema.unwrap().optional(),
});
export const appDraftSaveRequestSchema = appDraftVersionRequestSchema.extend({
  displayName,
  ...appRevisionRenderRequestSchema.shape,
  ...projectRevisionChangeSchema.shape,
  fontIds: fontIdsSchema.optional(),
});

export function createAppV1Router(deps: AdminDependencies): Hono {
  const router = new Hono(),
    jobs = new AdminJobsService(deps),
    projects = new AppProjectsService(deps),
    sourceLimits = effectiveResourceLimits(deps),
    sources = new RendererSourceStore(
      deps.database,
      deps.storageRoot,
      sourceLimits,
      deps.maxUserStorageBytes,
    ),
    draftFiles = new RendererDrafts(deps.database, sources),
    environment = new RendererEnvironment(
      deps.environmentRoot ?? "/var/lib/latex-renderer/environment",
      deps.rendererVersion,
      sourceLimits,
      inlineArtifactLimit(deps.maxOutputBytes),
    ),
    drafts = new ProjectDraftOperations(
      deps.database,
      deps.maxFileCount,
      deps.maxZipEntries,
    ),
    draftUpdate = createProjectDraftUpdateRequestSchema(
      (deps.maxFileCount ?? DEFAULT_RESOURCE_LIMITS.maxFileCount) * 2,
    ),
    sourceTicketRequest = createLegacyRenderTicketRequestSchema(
      deps.maxUploadBytes ?? DEFAULT_RESOURCE_LIMITS.maxUploadBytes,
    );

  installFontTransfers(router, deps);
  router.post("/fonts/check", async (c) => {
    const owner = await requireAppActor(deps, c);
    fontStoreForRequest(deps, owner, "read");
    const input = parse(fontCheckRequestSchema, await readJson(c));
    return c.json(await checkFonts(deps, sources, owner, input));
  });
  function fontAuthorization(request: Request, owner: AppActor) {
    if (!deps.fontInspection) return;
    // Revalidate the original session without extending its idle deadline.
    const session = new Request(request.url, {
      headers: {
        Cookie: request.headers.get("Cookie") ?? "",
        "X-Background-Refresh": "1",
      },
    });
    return () => {
      if (
        deps.browserAuth.authenticateSession(session)?.user.id !== owner.userId
      )
        throw new AppError("FORBIDDEN", "Active account required", 403);
    };
  }
  router.post("/fonts/import", async (c) => {
    const owner = await requireAppActor(deps, c);
    const store = fontStoreForRequest(deps, owner, "upload");
    return c.json(
      await store.importPack(
        owner.userId,
        c.req.raw,
        fontAuthorization(c.req.raw, owner),
      ),
      201,
    );
  });
  router.post("/fonts/export", async (c) => {
    const owner = await requireAppActor(deps, c);
    const input = parse(fontExportSchema, await readJson(c));
    return fontStoreForRequest(deps, owner, "write").exportPack(
      owner.userId,
      input.fontIds,
      c.req.raw.signal,
    );
  });
  router.post("/fonts/diagnose", async (c) => {
    const owner = await requireAppActor(deps, c);
    const input = parse(fontDiagnosisSchema, await readJson(c));
    return c.json(
      await fontStoreForRequest(deps, owner, "write").diagnose(
        owner.userId,
        input.repair,
      ),
    );
  });
  router.get("/fonts", async (c) => {
    const owner = await requireAppActor(deps, c);
    return c.json(
      fontStoreForRequest(deps, owner, "read").page(
        owner.userId,
        c.req.query("cursor"),
        pageSize(c.req.query("pageSize"), { defaultSize: 20, maxSize: 50 }),
        c.req.query("includeFaces") === "true",
      ),
    );
  });
  router.get("/fonts/:id", async (c) => {
    const owner = await requireAppActor(deps, c);
    return c.json(
      fontStoreForRequest(deps, owner, "read").inspect(
        owner.userId,
        requireFontId(c.req.param("id")),
      ),
    );
  });
  router.post("/fonts", async (c) => {
    const owner = await requireAppActor(deps, c);
    const store = fontStoreForRequest(deps, owner, "upload");
    return c.json(
      await store.uploadStream(
        owner.userId,
        c.req.raw,
        fontAuthorization(c.req.raw, owner),
      ),
      201,
    );
  });
  for (const action of ["share", "disable", "delete"] as const) {
    const method = action === "delete" ? "DELETE" : "POST";
    router.on(
      method,
      action === "delete" ? "/fonts/:id" : "/fonts/:id/" + action,
      async (c) => {
        const owner = await requireAppActor(deps, c);
        const id = requireFontId(c.req.param("id") ?? "");
        fontStoreForRequest(deps, owner, "write").change(
          owner.userId,
          id,
          action,
        );
        return c.json({ id, action });
      },
    );
  }
  router.get("/me", async (c) => {
    const actor = await requireAppActor(deps, c),
      user = deps.database.users.get(actor.userId),
      displayLocale = deps.database.users.displayLocale(actor.userId);
    return c.json({
      userId: actor.userId,
      displayName: user?.display_name ?? actor.userId,
      displayLocale,
      resolvedDisplayLocale: resolveDisplayLocale({
        selected: c.req.query("locale"),
        saved: displayLocale ?? undefined,
        preferred: preferredDisplayLanguages(c.req.header("Accept-Language")),
      }),
      role: actor.role,
      isAdmin: actor.role === "owner" || actor.role === "admin",
      sourceLimits,
    });
  });

  router.patch("/me/locale", async (c) => {
    const actor = await requireAppActor(deps, c),
      input = parse(appLocaleRequestSchema, await readJson(c));
    deps.database.transaction(() => {
      const maintenance = maintenanceMode(deps.database);
      if (maintenance !== "normal" && maintenance !== "reject-new-jobs")
        throw new AppError(
          "MAINTENANCE",
          "Account settings cannot be changed during maintenance",
          503,
        );
      if (!deps.database.users.setDisplayLocale(actor.userId, input.locale))
        throw new AppError(
          "APP_FORBIDDEN",
          "Application access is not permitted",
          403,
        );
    });
    return c.json({ displayLocale: input.locale });
  });

  const storage = new ProjectStorage(deps.database);
  router.get("/storage-usage", async (c) => {
    const actor = await requireAppActor(deps, c);
    const limit = pageSize(c.req.query("pageSize"), { maxSize: 50 });
    const filters =
      c.req.query("inputs") === "true"
        ? parse(sourceSearchSchema, c.req.query())
        : undefined;
    const account = storage.account(
      actor,
      deps.maxUserStorageBytes,
      deps.maxOutputBytes,
      c.req.query("cursor"),
      limit,
    );
    return c.json(
      filters
        ? {
            ...account,
            inputs: listSourceDownloads(deps.database, actor, {
              cursor: c.req.query("inputCursor"),
              limit,
              ...filters,
              ...(Object.keys(filters).length === 0 && {
                exclude: storage.projectSourceIds(actor),
              }),
            }),
          }
        : account,
    );
  });
  router.get("/jobs", async (c) => {
    const actor = await requireAppActor(deps, c);
    const sort = parse(
      z.enum(["size", "newest", "oldest"]).optional(),
      c.req.query("sort"),
    );
    if (sort !== undefined)
      return c.json(
        storage.results(
          actor,
          c.req.query("cursor"),
          pageSize(c.req.query("pageSize"), { maxSize: 50 }),
          sort,
        ),
      );
    const source = parse(sourceId.optional(), c.req.query("sourceId"));
    const limit = pageSize(c.req.query("pageSize")),
      page = deps.database.jobs.listOwnedPage(actor.userId, {
        status: parse(JobStatusSchema.optional(), c.req.query("status")),
        sourceId: source,
        history: true,
        retentionHours: deps.artifactRetentionHours,
        projectId: parse(projectId.optional(), c.req.query("projectId")),
        cursor: c.req.query("cursor"),
        limit,
      });
    const ids = page.items.map((job) => job.id);
    const stages = deps.database.outputStages.publicStates(ids);
    const outputs =
      source &&
      deps.database.artifacts.availableResults(ids, {
        retentionHours: deps.artifactRetentionHours ?? 24,
      });
    // Jobs on the same page commonly share a Web principal. Never reuse
    // an authorization check across requests.
    const retryIdentities = new Map<string, boolean>();
    return c.json({
      ...page,
      historyRetentionDays: deps.database.jobs.historyDays(),
      items: page.items.map((row) => {
        const summary = jobSummary(deps, jobs, row, stages, retryIdentities);
        if (!outputs) return summary;
        const results =
          summary.status === "expired" ? undefined : outputs.get(row.id);
        return {
          ...summary,
          sourceId: source,
          results: results
            ? {
                pdf: results.pdf,
                svg: results.svg.filter((path) => webArtifactRoute(path)),
                bundleEligible:
                  row.source_ready === 1 && row.bundle_source_matches === 1,
              }
            : null,
        };
      }),
    });
  });
  router.get("/jobs/:id", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(jobId, c.req.param("id"));
    const job = assertOwnedJob(deps, actor, id);
    if (!inHistory(job))
      throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
    const summary = jobSummary(deps, jobs, job);
    const original = job.retry_of_job_id
      ? deps.database.jobs.getVisible(job.retry_of_job_id)
      : undefined;
    const source = job.source_id
      ? deps.database.sources.getOwned(
          job.source_id,
          actor.userId,
          undefined,
          true,
        )
      : undefined;
    const ownerSummary = {
      ...summary,
      observedAt: new Date().toISOString(),
      errorMessage: publicRenderMessage(
        job.error_message,
        job.exit_code,
        job.error_code?.startsWith("SVG_"),
      ),
      fontIds: pinnedFontIds(deps.database, id),
      fontEvidence: ownerFontEvidence(deps, job),
      sourceId: source?.id ?? null,
      retryOfJobId:
        original?.user_id === actor.userId && inHistory(original)
          ? original.id
          : null,
    };
    if (summary.status === "expired")
      return c.json({ ...ownerSummary, hasOutputs: false, pdfPageCount: null });
    const { document, recovery, previewExpired } =
      deps.database.previews.resultMetadata(id, {
        retentionHours: deps.artifactRetentionHours ?? 24,
      });
    const pageSizes =
      document && !previewExpired
        ? deps.database.previews.pageSizes(document)
        : undefined;
    const previewVariants = deps.database.previews.variantDetails(
      id,
      { retentionHours: deps.artifactRetentionHours ?? 24 },
      `/app/api/v1/jobs/${encodeURIComponent(id)}`,
    );
    return c.json({
      ...ownerSummary,
      ...deps.database.jobs.renderProvenance(job),
      previewLimits: deps.database.settings.previewLimits(),
      ...(pageSizes && { previewPageSizes: pageSizes }),
      ...(previewVariants.length > 0 && { previewVariants }),
      hasOutputs:
        previewVariants.length > 0 ||
        deps.database.artifacts.listDownloadable(id, {
          retentionHours: deps.artifactRetentionHours ?? 24,
        }).length > 0,
      pdfPageCount:
        document?.page_count ??
        deps.database.previews.document(id)?.page_count ??
        null,
      ...(recovery && {
        previewRecovery: {
          ...recovery,
          retryUrl: recovery.retryable
            ? `/app/api/v1/jobs/${encodeURIComponent(id)}/previews/page-${recovery.page}.png`
            : null,
        },
      }),
    });
  });
  const artifactReads = new RendererArtifactReads(
    deps.database,
    deps.storageRoot,
    deps.artifactRetentionHours ?? 24,
    inlineArtifactLimit(deps.maxOutputBytes),
    false,
  );
  router.get("/jobs/:id/diagnostics", async (c) => {
    const actor = await requireAppActor(deps, c);
    const job = assertOwnedJob(deps, actor, parse(jobId, c.req.param("id")));
    return c.json({
      diagnostics: await artifactReads.diagnostics(job, undefined, 0, 25),
    });
  });

  router.get("/jobs/:id/manifest", async (c) => {
    const actor = await requireAppActor(deps, c);
    const query: Record<string, unknown> = c.req.query();
    for (const key of ["offset", "limit"])
      if (query[key] !== undefined)
        query[key] = Number(
          parse(z.string().max(16).regex(/^\d+$/), query[key]),
        );
    const { jobId, ...page } = parse(
      definitions.get_render_manifest.inputSchema,
      { ...query, jobId: c.req.param("id") },
    );
    return c.json(
      await readRenderJobManifest(
        deps.database,
        () => assertOwnedJob(deps, actor, jobId),
        deps.artifactRetentionHours ?? 24,
        deps.publicOrigin,
        environment.requirements,
        page,
      ),
    );
  });
  router.post("/pdf-inspections/compare", async (c) => {
    const actor = await requireAppActor(deps, c);
    const { before, after } = parse(
      definitions.compare_render_quality.inputSchema,
      await readJson(c),
    );
    return c.json(
      compareOwnedJobPdfs(deps.database, before, after, {
        readJob: (id) => assertOwnedJob(deps, actor, id),
        sources,
        retentionHours: deps.artifactRetentionHours ?? 24,
      }),
    );
  });
  router.get("/jobs/:id/archive", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(jobId, c.req.param("id")),
      head = c.req.method === "HEAD";
    const readJob = () => assertOwnedJob(deps, actor, id);
    const job = readJob();
    const includeSource = parse(
      z.literal("true").optional(),
      c.req.query("includeSource"),
    );
    const expectedManifestSha256 = parse(
      z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      c.req.query("manifestSha256"),
    );
    if (!includeSource && head && !expectedManifestSha256)
      return adminArtifactsArchiveResponse(deps, actor, id, true);
    if (includeSource) assertSameSiteDownload(c);
    try {
      return await jobArchiveResponse({
        database: deps.database,
        storageRoot: deps.storageRoot,
        retentionHours: deps.artifactRetentionHours ?? 24,
        inventory: environment.requirements,
        publicOrigin: deps.publicOrigin,
        readJob,
        head,
        expectedManifestSha256,
        signal: c.req.raw.signal,
        web: {
          audit: (rows, sha) =>
            auditJobArchive(deps, actor, id, head, rows, sha),
        },
        ...(includeSource && {
          revisionActor: () => authorizeSourceOwner(actor),
          openSource: (sourceId: string, expectedSha256: string) =>
            openSourceDownload({
              ...sourceDownloadInput(c, actor, sourceId),
              target: { kind: "archive" },
              expectedSha256,
            }),
        }),
      });
    } catch (error) {
      if (!includeSource) throw error;
      if (
        job.source_id &&
        !job.project_revision_id &&
        error instanceof AppError &&
        error.code.startsWith("SOURCE_")
      )
        return sourceDownloadFailure(c, job.source_id, error);
      // The outputs failed. The Job page shows whether they have expired.
      if (
        error instanceof AppError &&
        c.req.header("Sec-Fetch-Mode") === "navigate"
      )
        return c.redirect(`/app/jobs/${id}/`, 303);
      throw error;
    }
  });
  router.post("/jobs/:id/access-ticket", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(jobId, c.req.param("id"));
    return c.json(await jobs.issueAccessTicket(actor, id));
  });
  router.get("/jobs/:id/artifacts/*", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(jobId, c.req.param("id"));
    assertOwnedJob(deps, actor, id);
    return adminArtifactResponse(
      deps,
      actor,
      id,
      decodeArtifactPath(c.req.url),
      false,
      c.req.query("disposition") === "inline",
      {
        range: c.req.header("Range"),
        ifRange: c.req.header("If-Range"),
        expectedSha256: parse(artifactSha256, c.req.query("sha256")),
      },
      c.req.method === "HEAD",
    );
  });
  router.get("/jobs/:id/previews/:name", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(jobId, c.req.param("id"));
    assertOwnedJob(deps, actor, id);
    return adminPreviewResponse(
      deps,
      actor,
      id,
      c.req.param("name"),
      c.req.raw.signal,
      parse(artifactSha256, c.req.query("sha256")),
      c.req.method === "HEAD",
      requestedPreviewResolution(new URL(c.req.url).searchParams),
    );
  });
  router.post("/jobs/:id/cancel", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(jobId, c.req.param("id"));
    assertOwnedJob(deps, actor, id);
    return c.json(jobs.cancel(actor, id), 202);
  });
  router.post("/jobs/:id/retry-svg", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(jobId, c.req.param("id")),
      key = idempotencyKey(c.req.header("Idempotency-Key"));
    assertOwnedJob(deps, actor, id);
    const retried = await jobs.retrySvg(actor, id, key, { accessTicket: true });
    return c.json(retried.access, retried.reused ? 200 : 202);
  });
  router.post("/jobs/:id/retry", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(jobId, c.req.param("id")),
      key = idempotencyKey(c.req.header("Idempotency-Key"));
    assertOwnedJob(deps, actor, id);
    const retried = await jobs.retry(actor, id, key, { accessTicket: true });
    return c.json(
      { ...retried.access, retryOfJobId: retried.retryOfJobId },
      retried.reused ? 200 : 202,
    );
  });
  router.delete("/jobs/:id", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(jobId, c.req.param("id"));
    const row = assertOwnedJob(deps, actor, id);
    if (row.history_expired_at) {
      deps.database.transaction(() => {
        if (!deps.database.jobs.hideExpired(id, actor.userId))
          throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
        deps.database.audit({
          actorType: actor.type,
          actorId: actor.id,
          action: "render.deleted",
          targetType: "job",
          targetId: id,
          result: "success",
        });
      });
    } else jobs.delete(actor, id);
    return c.body(null, 204);
  });

  router.get("/sources/:id", async (c) => {
    const actor = await requireAppActor(deps, c);
    const id = parse(sourceId, c.req.param("id"));
    return c.json(
      await describeSourceDownload(
        deps.database,
        deps.storageRoot,
        id,
        actor,
        sourceLimits,
        c.req.raw.signal,
      ),
    );
  });
  function authorizeSourceOwner(actor: AppActor) {
    if (deps.database.users.get(actor.userId)?.status !== "active")
      throw new AppError(
        "APP_FORBIDDEN",
        "Application access is not permitted",
        403,
      );
    return actor;
  }

  function assertSameSiteDownload(c: Context) {
    const fetchSite = c.req.header("Sec-Fetch-Site");
    if (
      fetchSite !== undefined &&
      fetchSite !== "same-origin" &&
      fetchSite !== "none"
    )
      throw new AppError(
        "CROSS_SITE_REJECTED",
        "Cross-site request is not allowed",
        403,
      );
  }
  function sourceDownloadInput(c: Context, actor: AppActor, id: string) {
    return {
      database: deps.database,
      storageRoot: deps.storageRoot,
      limits: sourceLimits,
      authorize: () => authorizeSourceOwner(actor),
      reauthenticate: () => requireAppActor(deps, c),
      sourceId: id,
      signal: c.req.raw.signal,
    };
  }

  async function downloadSource(c: Context, kind: "archive" | "file") {
    assertSameSiteDownload(c);
    const id = parse(sourceId, c.req.param("id"));
    try {
      const actor = await requireAppActor(deps, c);
      return await sourceDownloadResponse(
        {
          ...sourceDownloadInput(c, actor, id),
          target: sourceDownloadTarget(kind, new URL(c.req.url).searchParams),
        },
        c.req.raw.method === "HEAD",
      );
    } catch (error) {
      return sourceDownloadFailure(c, id, error);
    }
  }
  // Keep the native download and let Source detail explain a stale link.
  function sourceDownloadFailure(c: Context, id: string, error: unknown) {
    if (
      error instanceof AppError &&
      c.req.header("Sec-Fetch-Mode") === "navigate"
    ) {
      let reason = "failed";
      switch (error.code) {
        case "SOURCE_EXPIRED":
          reason = "expired";
          break;
        case "SOURCE_DELETED":
          reason = "deleted";
          break;
        case "SOURCE_ARCHIVE_UNAVAILABLE":
        case "SOURCE_ARCHIVE_SIZE":
          reason = "unavailable";
          break;
      }
      return c.redirect(`/app/sources/${id}/?download=${reason}`, 303);
    }
    throw error;
  }
  router.get("/sources/:id/archive", (c) => downloadSource(c, "archive"));
  router.get("/sources/:id/file", (c) => downloadSource(c, "file"));

  router.post("/source-tickets", async (c) => {
    const actor = await requireAppActor(deps, c),
      key = idempotencyKey(c.req.header("Idempotency-Key")),
      input = parse(sourceTicketRequest, await readJson(c)),
      principal = ensureWebPrincipal(deps, actor);
    const result = await jobs.createSource(
      actor,
      { apiKeyId: principal.api_key_id, ...input },
      key,
    );
    return c.json(result.value, result.status);
  });
  router.post("/render-tickets", async (c) => {
    const actor = await requireAppActor(deps, c),
      key = idempotencyKey(c.req.header("Idempotency-Key")),
      input = parse(
        appRenderTicketRequestSchema,
        checkFontSelection(await readJson(c)),
      );
    const principal = ensureWebPrincipal(deps, actor),
      entrypoint = validateEntrypointPath(input.entrypoint),
      result = await jobs.createRender(
        actor,
        {
          apiKeyId: principal.api_key_id,
          sourceId: input.sourceId,
          entrypoint,
          outputs: input.outputs,
          engine: input.engine,
          fontIds: input.fontIds,
          project: {
            projectId: input.projectId,
            displayName: input.displayName,
            originalFilename: input.originalFilename,
            outputs: input.outputs,
          },
        },
        key,
      );
    if (
      !("projectRevisionId" in result.value) ||
      result.value.projectRevisionId === undefined
    )
      throw new AppError(
        "PROJECT_REVISION_MISSING",
        "Project revision was not attached atomically",
        500,
      );
    const revisionId = result.value.projectRevisionId;
    return c.json(
      {
        ...result.value,
        projectId: input.projectId,
        revisionId,
      },
      result.status,
    );
  });

  router.get("/projects", async (c) => {
    const actor = await requireAppActor(deps, c);
    return c.json(
      projects.list(actor, {
        cursor: c.req.query("cursor"),
        limit: pageSize(c.req.query("pageSize")),
      }),
    );
  });
  router.post("/projects", async (c) => {
    const actor = await requireAppActor(deps, c),
      input = parse(appProjectNameRequestSchema, await readJson(c));
    return c.json(
      projects.create(
        actor,
        input.displayName,
        c.req.header("Idempotency-Key"),
      ),
      201,
    );
  });
  router.get("/projects/:id", async (c) => {
    const actor = await requireAppActor(deps, c);
    const id = parse(projectId, c.req.param("id")),
      cleanup = c.req.query("cleanup") === "true";
    const options = {
      cursor: c.req.query("cursor"),
      limit: pageSize(c.req.query("pageSize"), { maxSize: cleanup ? 50 : 100 }),
    };
    if (!cleanup) return c.json(projects.get(actor, id, options));
    return c.json(
      deps.database.readSnapshot(() => {
        const project = projects.get(actor, id, options);
        const ids = project.revisions.map((revision) => revision.id);
        return {
          ...project,
          reservationCount: storage.reservations(actor, id),
          cleanupEntries: ids.length
            ? storage.cleanupPlan(actor, id, ids).entries
            : [],
        };
      }),
    );
  });
  router.get("/projects/:id/document-state", async (c) => {
    const actor = await requireAppActor(deps, c);
    return c.json(
      new ProjectDocumentState(deps.database).get(
        actor,
        parse(projectId, c.req.param("id")),
      ),
    );
  });
  const finalVersions = new ProjectOperations(deps.database);
  const outputRetention = new ProjectOutputRetention(
    deps.database,
    deps.artifactRetentionHours,
  );
  router.get("/projects/:id/output-retention", async (c) =>
    c.json(
      outputRetention.get(
        await requireAppActor(deps, c),
        parse(projectId, c.req.param("id")),
        parse(projectRetentionQuerySchema, c.req.query()).cursor,
      ),
    ),
  );
  router.patch("/projects/:id/output-retention", async (c) =>
    c.json(
      await outputRetention.update(
        await requireAppActor(deps, c),
        parse(projectId, c.req.param("id")),
        parse(projectRetentionUpdateSchema, await readJson(c)),
        deps.storageRoot,
      ),
    ),
  );
  router.get("/projects/:id/final-version", async (c) =>
    c.json(
      finalVersions.finalVersion(
        await requireAppActor(deps, c),
        parse(projectId, c.req.param("id")),
      ),
    ),
  );
  router.patch("/projects/:id/final-version", async (c) =>
    c.json(
      await finalVersions.updateFinalVersion(
        await requireAppActor(deps, c),
        parse(projectId, c.req.param("id")),
        parse(projectFinalVersionUpdateSchema, await readJson(c)),
        deps.storageRoot,
        deps.artifactRetentionHours,
      ),
    ),
  );
  router.get("/projects/:id/storage-usage", async (c) => {
    const actor = await requireAppActor(deps, c);
    const legacy = c.req.header("Prefer") !== storageDiagnosticsPreference;
    const usage = new ProjectStorage(deps.database).usage(
      actor,
      parse(projectId, c.req.param("id")),
      deps.maxUserStorageBytes,
      legacy,
    );
    return c.json(legacy ? legacyProjectStorageUsage(usage) : usage);
  });
  router.post("/projects/:id/revision-protection", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(projectId, c.req.param("id"));
    const input = parse(appProtectionSchema, await readJson(c));
    return c.json(
      storage.protect(actor, id, input.revisionId, input.protected),
    );
  });
  router.post("/projects/:id/revision-cleanup/plan", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(projectId, c.req.param("id"));
    const { revisionIds } = parse(appCleanupPlanSchema, await readJson(c));
    const plan = deps.database.readSnapshot(() =>
      storage.cleanupPlan(actor, id, revisionIds),
    );
    return c.json({
      ...plan,
      sharedSourceBytes: sharedSourceBytes(plan.entries),
    });
  });
  router.post("/projects/:id/revision-cleanup/apply", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(projectId, c.req.param("id"));
    const { revisionIds, planHash } = parse(
      appCleanupApplySchema,
      await readJson(c),
    );
    try {
      return c.json(
        await withBackupSourceProtection(
          process.env.BACKUP_SOURCE_COORDINATION_DIR,
          (sources) =>
            storage.applyCleanup(actor, id, revisionIds, planHash, sources),
        ),
      );
    } catch (error) {
      // A concurrent cleanup may already have removed part of the selection.
      if (
        error instanceof AppError &&
        error.code === "PROJECT_REVISION_NOT_FOUND"
      )
        throw new AppError(
          "REVISION_CLEANUP_CHANGED",
          "Revision selection changed",
          409,
        );
      throw error;
    }
  });
  router.get("/projects/:id/revision-cleanup/status", async (c) => {
    const actor = await requireAppActor(deps, c);
    const input = parse(
      definitions.get_project_revision_cleanup_status.inputSchema,
      { ...c.req.query(), projectId: c.req.param("id") },
    );
    return c.json(
      storage.cleanupStatus(actor, input.projectId, input.planHash),
    );
  });
  router.patch("/projects/:id/document-state/conditions", async (c) => {
    const actor = await requireAppActor(deps, c);
    const input = parse(appConditionsRequestSchema, await readJson(c));
    return c.json(
      new ProjectDocumentState(deps.database).updateConditions(
        actor,
        parse(projectId, c.req.param("id")),
        input.expectedVersion,
        input.entries,
      ),
    );
  });
  router.get("/sources/downloads/:sourceId/:kind", async (c) => {
    const actor = await requireAppActor(deps, c);
    if (c.req.raw.method === "HEAD")
      return new Response(null, { status: 405, headers: { Allow: "GET" } });
    const query = new URL(c.req.url).searchParams;
    return sourceDownloadResponse({
      database: deps.database,
      storageRoot: deps.storageRoot,
      limits: sourceLimits,
      authorize: () => authorizeSourceOwner(actor),
      reauthenticate: () => requireAppActor(deps, c),
      sourceId: parse(sourceId, c.req.param("sourceId")),
      target: sourceDownloadTarget(
        parse(z.enum(["archive", "file"]), c.req.param("kind")),
        query,
      ),
      expectedSha256: parse(
        z.string().regex(/^[a-f0-9]{64}$/),
        query.get("sha256"),
      ),
      signal: c.req.raw.signal,
    });
  });
  router.get("/projects/:id/revisions/:revisionId/source.zip", async (c) => {
    const actor = await requireAppActor(deps, c);
    if (c.req.raw.method === "HEAD")
      return new Response(null, { status: 405, headers: { Allow: "GET" } });
    return downloadProjectSource(
      deps.database,
      deps.storageRoot,
      actor,
      parse(projectId, c.req.param("id")),
      parse(projectRevisionIdSchema, c.req.param("revisionId")),
      c.req.raw.signal,
    );
  });
  router.get(
    "/projects/:id/revisions/:revisionId/jobs/:jobId/bundle.zip",
    async (c) => {
      const actor = await requireAppActor(deps, c);
      if (c.req.raw.method === "HEAD")
        return new Response(null, { status: 405, headers: { Allow: "GET" } });
      const id = parse(jobId, c.req.param("jobId"));
      const digest = z.string().regex(/^[a-f0-9]{64}$/);
      return projectBundleResponse(
        deps,
        actor,
        parse(projectId, c.req.param("id")),
        parse(projectRevisionIdSchema, c.req.param("revisionId")),
        () => assertOwnedJob(deps, actor, id),
        {
          pdf: parse(digest, c.req.query("pdfSha256")),
          manifest: parse(digest.optional(), c.req.query("manifestSha256")),
          report: parse(digest.optional(), c.req.query("reportSha256")),
        },
        c.req.raw.signal,
      );
    },
  );
  router.get("/projects/:id/draft", async (c) => {
    const actor = await requireAppActor(deps, c);
    const draft = drafts.get(actor, parse(projectId, c.req.param("id")));
    if (draft && c.req.query("includeFonts") === "true")
      return c.json({
        ...draft,
        fontIds: draft.baseRevisionId
          ? revisionFontIds(deps.database, draft.baseRevisionId)
          : [],
        fontEngines: draft.baseRevisionId
          ? deps.database.fonts.revisionEngines(draft.baseRevisionId)
          : {},
      });
    return c.json(draft);
  });
  router.post("/projects/:id/draft", async (c) => {
    const actor = await requireAppActor(deps, c),
      input = parse(projectDraftOpenRequestSchema, await readJson(c, true));
    return c.json(
      await draftFiles.openProjectDraft(
        actor,
        parse(projectId, c.req.param("id")),
        input.revisionId,
      ),
    );
  });
  router.post("/projects/:id/draft/replace", async (c) => {
    const actor = await requireAppActor(deps, c);
    const input = parse(appDraftReplaceRequestSchema, await readJson(c));
    return c.json(
      drafts.replaceFromRevision(
        actor,
        parse(projectId, c.req.param("id")),
        input.revisionId,
        input.version,
      ),
    );
  });
  router.patch("/projects/:id/draft", async (c) => {
    const actor = await requireAppActor(deps, c),
      input = parse(draftUpdate, await readJson(c));
    return c.json(
      drafts.update(actor, parse(projectId, c.req.param("id")), input),
    );
  });
  router.get("/projects/:id/draft/file", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(projectId, c.req.param("id")),
      path = parse(z.string().min(1).max(2048), c.req.query("path")),
      version = parse(
        z.coerce.number().int().positive(),
        c.req.query("version"),
      );
    return c.json(await draftFiles.readDraftText(actor, id, version, path));
  });
  router.put("/projects/:id/draft/file", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(projectId, c.req.param("id")),
      input = parse(appDraftTextRequestSchema, await readJson(c));
    return c.json(
      await draftFiles.saveDraftText(
        actor,
        id,
        input.version,
        input.path,
        input.text,
      ),
    );
  });
  router.put("/projects/:id/draft/file/content", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(projectId, c.req.param("id")),
      path = parse(z.string().min(1).max(2048), c.req.query("path")),
      version = parse(
        z.coerce.number().int().positive(),
        c.req.query("version"),
      ),
      size = parse(z.coerce.number().int().nonnegative(), c.req.query("size"));
    const type = c.req.header("Content-Type");
    if (
      type !== "application/octet-stream" &&
      type !== "text/plain; charset=utf-8"
    )
      throw new AppError(
        "INVALID_REQUEST",
        "Unsupported Draft file content type",
        415,
      );
    const length = c.req.header("Content-Length");
    if (
      length !== undefined &&
      (!/^(?:0|[1-9][0-9]{0,9})$/.test(length) || Number(length) !== size)
    )
      throw new AppError(
        "CONTENT_LENGTH_MISMATCH",
        "Content-Length does not match the declared file size",
        400,
      );
    const result = await draftFiles.saveDraftFileContent(
      actor,
      id,
      { version, path, size, utf8: type.startsWith("text/") },
      c.req.raw.body,
      c.req.raw.signal,
    );
    return c.json(result);
  });
  router.get("/projects/:id/draft/preview", async (c) => {
    const actor = await requireAppActor(deps, c);
    return c.json(
      drafts.previewActivity(
        actor,
        parse(projectId, c.req.param("id")),
        process.env.RENDERER_IMAGE ?? null,
        deps.artifactRetentionHours ?? 24,
      ),
    );
  });
  router.post("/projects/:id/draft/preview", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(projectId, c.req.param("id")),
      input = parse(appDraftVersionRequestSchema, await readJson(c)),
      principal = ensureWebPrincipal(deps, actor),
      result = await jobs.createDraftPreview(
        actor,
        id,
        input.version,
        principal,
        c.req.header("Idempotency-Key"),
      );
    return c.json(result, result.reused ? 200 : 202);
  });
  router.post("/projects/:id/draft/revisions", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(projectId, c.req.param("id")),
      input = parse(
        appDraftSaveRequestSchema,
        checkFontSelection(await readJson(c)),
      );
    const revision = await draftFiles.saveDraftRevision(
      actor,
      id,
      input.version,
      input.displayName,
      input.outputs,
      input.description,
      input.conditionsVersion,
      c.req.header("Idempotency-Key"),
      input.fontIds,
    );
    return c.json({ revisionId: revision.id });
  });
  router.get("/projects/:id/revisions/:revisionId/jobs", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(projectId, c.req.param("id")),
      revisionId = parse(
        z.string().regex(/^revision_[a-f0-9]{32}$/),
        c.req.param("revisionId"),
      );
    const options = {
      cursor: c.req.query("cursor"),
      limit: pageSize(c.req.query("pageSize")),
    };
    if (c.req.query("includeFonts") !== "true" || options.cursor)
      return c.json(projects.jobs(actor, id, revisionId, options));
    return c.json(
      deps.database.readSnapshot(() => {
        const page = projects.jobs(actor, id, revisionId, options);
        return {
          ...page,
          projectId: id,
          revisionId,
          fontEvidence: revisionFontEvidence(deps, revisionId, actor.userId),
        };
      }),
    );
  });
  router.patch("/projects/:id", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(projectId, c.req.param("id")),
      input = parse(appProjectNameRequestSchema, await readJson(c));
    projects.rename(actor, id, input.displayName);
    return c.json({ id, displayName: input.displayName });
  });
  router.delete("/projects/:id", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(projectId, c.req.param("id"));
    projects.delete(actor, id);
    return c.body(null, 204);
  });
  router.post("/projects/:id/revisions/:revisionId/render", async (c) => {
    const actor = await requireAppActor(deps, c),
      id = parse(projectId, c.req.param("id")),
      revisionId = parse(
        z.string().regex(/^revision_[a-f0-9]{32}$/),
        c.req.param("revisionId"),
      ),
      key = idempotencyKey(c.req.header("Idempotency-Key")),
      selected = projects.revision(actor, id, revisionId),
      input = parse(appRevisionRenderRequestSchema, await readJson(c, true)),
      principal = ensureWebPrincipal(deps, actor),
      result = await jobs.createRender(
        actor,
        {
          apiKeyId: principal.api_key_id,
          sourceId: selected.revision.source_id,
          entrypoint: selected.revision.entrypoint,
          outputs: input.outputs ?? projects.renderOutputs(selected.revision),
          engine: selected.revision.engine,
          project: { projectId: id, revisionId },
        },
        key,
      );
    if (
      !("projectRevisionId" in result.value) ||
      result.value.projectRevisionId !== revisionId
    )
      throw new AppError(
        "PROJECT_REVISION_CONFLICT",
        "Render Job belongs to another Project revision",
        409,
      );
    return c.json(
      { ...result.value, projectId: id, revisionId },
      result.status,
    );
  });

  router.get("/environment", async (c) => {
    await requireAppActor(deps, c);
    return c.json(await environment.verifiedCapabilities());
  });
  router.post("/environment/packages/check", async (c) => {
    await requireAppActor(deps, c);
    const input = parse(appEnvironmentNamesRequestSchema, await readJson(c));
    return c.json({
      items: await environment.checkPackages(input.names),
    });
  });
  router.get("/environment/packages/search", async (c) => {
    await requireAppActor(deps, c);
    const input = parse(appEnvironmentSearchQuerySchema, {
      query: c.req.query("query"),
      cursor: c.req.query("cursor"),
    });
    const [search, [check]] = await Promise.all([
      environment.searchPackages(input.query, Number(input.cursor ?? "0")),
      environment.checkPackages([input.query]),
    ]);
    return c.json({
      ...search,
      check,
      ...(check?.suggestedName && { suggestedName: check.suggestedName }),
    });
  });
  router.post("/environment/fonts/check", async (c) => {
    await requireAppActor(deps, c);
    const input = parse(appEnvironmentNamesRequestSchema, await readJson(c));
    return c.json({
      items: await environment.checkFonts(input.names),
    });
  });
  router.get("/environment/fonts/search", async (c) => {
    await requireAppActor(deps, c);
    const input = parse(appEnvironmentSearchQuerySchema, {
      query: c.req.query("query"),
      cursor: c.req.query("cursor"),
    });
    return c.json(
      await environment.searchFonts(input.query, Number(input.cursor ?? "0")),
    );
  });
  return router;
}

export const appEnvironmentNamesRequestSchema = z.strictObject({
  names: z.array(z.string().trim().min(1).max(200)).min(1).max(50),
});
export const appEnvironmentSearchQuerySchema = z.strictObject({
  query: z.string().trim().min(1).max(100),
  cursor: z.string().regex(/^\d+$/).optional(),
});

function ensureWebPrincipal(deps: AdminDependencies, actor: AppActor) {
  return deps.database.transaction(() =>
    deps.database.webPrincipals.ensure(actor.userId),
  );
}

function assertOwnedJob(deps: AdminDependencies, actor: AppActor, id: string) {
  const row = deps.database.jobs.getVisible(id);
  if (row === undefined || row.user_id !== actor.userId)
    throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
  return row;
}

// Management access to disabled shared registrations does not grant
// visibility in a rerun readout. Reject the entire selection.
function ownerPins(
  deps: AdminDependencies,
  pinned: ReturnType<typeof recordedPinnedFonts>,
) {
  if (
    pinned.items.length &&
    deps.database.raw
      .prepare(
        `SELECT 1 FROM font_versions WHERE scope='shared' AND state='disabled'
     AND id IN (SELECT value FROM json_each(?)) LIMIT 1`,
      )
      .get(JSON.stringify(pinned.items.map((item) => item.id)))
  )
    return;
  return { pinned };
}

function revisionFontEvidence(
  deps: AdminDependencies,
  revisionId: string,
  userId: string,
) {
  try {
    const items = deps.database.fonts.recordedRevisionSelection(
      revisionId,
      userId,
    );
    if (items) return ownerPins(deps, { status: "recorded", items });
    // Only a consistent empty legacy selection can mean no record.
    if (!revisionFontIds(deps.database, revisionId).length)
      return { pinned: { status: "not_recorded", items: [] } };
  } catch {
    // Optional evidence must not break history or paging.
    return;
  }
}

function ownerFontEvidence(deps: AdminDependencies, job: JobRow) {
  try {
    return ownerPins(deps, recordedPinnedFonts(deps.database, job));
  } catch {
    // An optional readout must not prevent access to a retained result.
    return;
  }
}

function inHistory(row: JobRow) {
  return (
    Boolean(row.history_expired_at) ||
    (row.deleted_at === null &&
      row.deletion_status === "retained" &&
      row.status !== "deleted" &&
      row.status !== "deleting")
  );
}

function jobSummary(
  deps: AdminDependencies,
  jobs: AdminJobsService,
  row: JobRow | OwnedJobListRow,
  states?: ReadonlyMap<string, import("@latex-renderer/contracts").JobStages>,
  retryIdentities?: Map<string, boolean>,
) {
  const stages =
    states === undefined
      ? deps.database.outputStages.publicState(row.id)
      : states.get(row.id);
  const joined = "project_name" in row,
    revision =
      !joined && row.project_revision_id
        ? deps.database.projects.revisionOwned(
            row.project_revision_id,
            row.user_id,
          )
        : undefined,
    project =
      !joined && revision
        ? deps.database.projects.getOwned(revision.project_id, row.user_id)
        : undefined;
  const isFinal = joined
    ? Boolean(row.is_final)
    : deps.database.artifacts.isFinalJob(row.id);
  const keptReason = joined
    ? row.kept_reason
    : deps.database.jobs.keptReason(row.id);
  const { status, expiredAt, deadline } = jobHistoryRetention(
    row,
    stages,
    deps.artifactRetentionHours,
    Boolean(isFinal || keptReason),
  );
  const retention = retentionFor(deps.database, {
    kind: "job",
    row,
    stages,
    hours: deps.artifactRetentionHours,
  });
  const projectId = joined ? row.project_id : (project?.id ?? null);
  const canRetry = jobs.canRetryOwnedJob(row, retryIdentities);
  return {
    id: row.id,
    status,
    expiredAt,
    retentionExpiresAt: retention.deadline,
    retention,
    ...(keptReason && { keptReason }),
    ...((!joined || isFinal) && { isFinal }),
    canRetry,
    historyRetentionDays: row.job_history_retention_days ?? null,
    ...(!joined && {
      previewRetention: retentionFor(deps.database, {
        kind: "job",
        row,
        stages,
        hours: deps.artifactRetentionHours,
        artifact: "preview",
      }),
      logRetention: retentionFor(deps.database, {
        kind: "job",
        row,
        stages,
        hours: deps.artifactRetentionHours,
        artifact: "log",
      }),
      previewExpiresAt: deadline("preview"),
      logExpiresAt: deadline("log"),
    }),
    documentName: joined
      ? (row.revision_display_name ?? row.entrypoint)
      : (revision?.display_name ?? row.entrypoint),
    projectName: joined
      ? (row.project_name ?? null)
      : (project?.display_name ?? null),
    projectId,
    revisionId: joined
      ? (row.project_revision_id ?? null)
      : (revision?.id ?? null),
    entrypoint: row.entrypoint,
    engine: row.engine,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    errorCode: row.error_code,
    ...(stages === undefined ? {} : { stages }),
  };
}

function idempotencyKey(value: string | undefined): string {
  if (value === undefined)
    throw new AppError(
      "IDEMPOTENCY_KEY_REQUIRED",
      "A valid Idempotency-Key is required",
      400,
    );
  return value;
}

function decodeArtifactPath(url: string): string {
  // Use the raw pathname so the number of decodes does not depend on Hono's router.
  const encoded = /^\/app\/api\/v1\/jobs\/[^/]+\/artifacts\/(.*)$/.exec(
    new URL(url).pathname,
  )?.[1];
  let path = "";
  if (encoded) {
    try {
      path = decodeURIComponent(encoded);
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
    }
  }
  if (
    !path ||
    path.includes("..") ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.includes("%")
  )
    throw new AppError("ARTIFACT_NOT_FOUND", "Artifact does not exist", 404);
  return path;
}
