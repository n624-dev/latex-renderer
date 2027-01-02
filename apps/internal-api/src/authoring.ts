import { withBackupSourceProtection } from "../../../deploy/scripts/backup-source-protection.mjs";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  pdfInspectionInputSchema,
  pdfInspectionDetails,
  localMcpCapabilitiesPreference,
  localMcpOperationAvailabilityPreference,
  localMcpPreviewLimitsPreference,
  localMcpRenderManifestPreference,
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
  type RenderApiScope,
} from "@latex-renderer/contracts";
import {
  compactDiagnostics,
  compactDiagnosticsPreference,
  legacyProjectStorageUsage,
  mcpConnectionCapabilities,
  rendererApiAuthoringTools,
  runtimeSearchInput,
  rendererApiAuthoringRoutes,
  rendererAuthoringRequestBytes,
} from "@latex-renderer/contracts/renderer-mcp-definitions";
import {
  canRenderDraftPreview,
  revisionFontIds,
  ProjectDocumentState,
  ProjectStorage,
  requestedPreviewResolution,
  type ProjectActor,
} from "@latex-renderer/database";
import {
  compareOwnedJobPdfs,
  compareRenderedPdfFonts,
  inlineArtifactLimit,
  RendererArtifactReads,
  RendererDocumentEnvironment,
  RendererDrafts,
  checkFontSelection,
  RendererEnvironment,
  RendererSavedSources,
  rendererCapabilities,
  readRenderJobManifest,
  renderJobManifest,
  inspectJobPdf,
  requestRenderPreviewPages,
  type RendererSourceStore,
} from "@latex-renderer/renderer-core";
import {
  AppError,
  parseBearer,
  PLATFORM_VERSION,
  type ResourceLimits,
} from "@latex-renderer/shared";
import type { InternalApiDependencies } from "./types.js";
import type { RenderTicketsService } from "./services/render-tickets.js";
import {
  localOperationAvailability,
  localOperationScopes as scopes,
} from "./local-operation-availability.js";

const definitions = rendererApiAuthoringTools();
const projectDraft = "/projects/:id/draft";
const numericQuery = z.string().max(16).regex(/^\d+$/).transform(Number);
const projectPath = "/projects/:id";

function cleanupReceiptForHttp(
  result: ReturnType<ProjectStorage["applyCleanup"]>,
  prefer: string | undefined,
) {
  if (prefer === localMcpCleanupRetentionPreference) return result;
  const { projectId, removed, estimatedSourceBytes } = result;
  return { projectId, removed, estimatedSourceBytes };
}
const historyQuery = z.string().transform((value, ctx): unknown => {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    ctx.addIssue({ code: "custom", message: "Invalid history query" });
    return z.NEVER;
  }
});

export function mountAuthoringRoutes(
  router: Hono,
  deps: InternalApiDependencies,
  tickets: RenderTicketsService,
  sourceStore: () => RendererSourceStore,
  projectActor: (
    authorization: string | undefined,
    scope: RenderApiScope,
  ) => ProjectActor,
  resourceLimits: Readonly<ResourceLimits>,
): void {
  const drafts = () => new RendererDrafts(deps.database, sourceStore());
  const documentState = new ProjectDocumentState(deps.database);
  const storage = new ProjectStorage(deps.database);
  const routes = rendererApiAuthoringRoutes;
  function actor(context: Context, scope: RenderApiScope) {
    return projectActor(context.req.header("Authorization"), scope);
  }
  router.post(
    `${projectPath}${routes.get_project_revision_diff.suffix}`,
    async (c) => {
      const owner = actor(c, scopes.get_project_revision_diff);
      const input = await projectInput(
        c,
        definitions.get_project_revision_diff.inputSchema,
      );
      const savedSources = new RendererSavedSources(
        deps.database,
        sourceStore(),
      );
      return c.json(await savedSources.getProjectRevisionDiff(owner, input));
    },
  );
  router.get(`${projectPath}/document-state`, (c) => {
    const owner = actor(c, scopes.get_project_document_state);
    const query = parse(
      z.strictObject({
        conditionsVersion: numericQuery.optional(),
        history: historyQuery.optional(),
      }),
      c.req.query(),
    );
    const { projectId, conditionsVersion, history } = parse(
      definitions.get_project_document_state.inputSchema,
      { ...query, projectId: c.req.param("id") },
    );
    return c.json(
      documentState.getWithHistory(
        owner,
        projectId,
        conditionsVersion,
        history,
      ),
    );
  });
  router.patch(`${projectPath}/document-state/conditions`, async (c) => {
    const owner = actor(c, scopes.update_project_document_conditions);
    const { projectId, expectedVersion, entries } = await projectInput(
      c,
      definitions.update_project_document_conditions.inputSchema,
    );
    return c.json(
      documentState.updateConditions(
        owner,
        projectId,
        expectedVersion,
        entries,
      ),
    );
  });
  router.post(`${projectPath}/document-state/adoption`, async (c) => {
    const owner = actor(c, scopes.adopt_project_revision);
    const { projectId, revisionId, expectedRevisionId } = await projectInput(
      c,
      definitions.adopt_project_revision.inputSchema,
    );
    return c.json(
      documentState.adopt(owner, projectId, revisionId, expectedRevisionId),
    );
  });
  router.get(`${projectPath}/pdf-reviews`, (c) => {
    const owner = actor(c, scopes.list_project_pdf_reviews);
    const query = parse(
      z.strictObject({ offset: numericQuery.optional() }),
      c.req.query(),
    );
    const { projectId, offset } = parse(
      definitions.list_project_pdf_reviews.inputSchema,
      { ...query, projectId: c.req.param("id") },
    );
    return c.json(documentState.reviews(owner, projectId, offset));
  });
  router.post(`${projectPath}/pdf-reviews`, async (c) => {
    const owner = actor(c, scopes.record_project_pdf_review);
    const { projectId, ...input } = await projectInput(
      c,
      definitions.record_project_pdf_review.inputSchema,
    );
    return c.json({
      review: documentState.recordReview(
        owner,
        projectId,
        input,
        deps.artifactRetentionHours ?? 24,
      ),
    });
  });
  router.get(`${projectPath}/storage-usage`, (c) => {
    const owner = actor(c, scopes.get_project_storage_usage);
    const { projectId } = parse(
      definitions.get_project_storage_usage.inputSchema.omit({
        storageDiagnostics: true,
      }),
      {
        ...c.req.query(),
        projectId: c.req.param("id"),
      },
    );
    const prefer = c.req.header("Prefer");
    if (prefer === storageLimitsPreference) {
      return c.json(
        deps.database.readSnapshot(() => ({
          ...storage.usage(owner, projectId, deps.maxUserStorageBytes),
          activeJobs: storage.activeJobs(owner.userId),
        })),
      );
    }
    const legacy = prefer !== storageDiagnosticsPreference;
    const usage = storage.usage(
      owner,
      projectId,
      deps.maxUserStorageBytes,
      legacy,
    );
    return c.json(legacy ? legacyProjectStorageUsage(usage) : usage);
  });
  router.post(`${projectPath}/revision-protection`, async (c) => {
    const owner = actor(c, scopes.protect_project_revision);
    const input = await projectInput(
      c,
      definitions.protect_project_revision.inputSchema,
    );
    return c.json(
      storage.protect(
        owner,
        input.projectId,
        input.revisionId,
        input.protected,
      ),
    );
  });
  router.post(`${projectPath}/revision-cleanup/plan`, async (c) => {
    const owner = actor(c, scopes.plan_project_revision_cleanup);
    const { projectId, revisionIds } = await projectInput(
      c,
      definitions.plan_project_revision_cleanup.inputSchema,
    );
    return c.json(storage.cleanupPlan(owner, projectId, revisionIds));
  });
  router.post(`${projectPath}/revision-cleanup/apply`, async (c) => {
    const owner = actor(c, scopes.apply_project_revision_cleanup);
    const { projectId, revisionIds, planHash } = await projectInput(
      c,
      definitions.apply_project_revision_cleanup.inputSchema,
    );
    const receipt = await withBackupSourceProtection(
      process.env.BACKUP_SOURCE_COORDINATION_DIR,
      (backupSources) =>
        storage.applyCleanup(
          owner,
          projectId,
          revisionIds,
          planHash,
          backupSources,
        ),
    );
    return c.json(cleanupReceiptForHttp(receipt, c.req.header("Prefer")));
  });
  router.get(`${projectPath}/revision-cleanup/status`, (c) => {
    const owner = actor(c, "render:project:read");
    const { projectId, planHash } = parse(
      definitions.get_project_revision_cleanup_status.inputSchema,
      { ...c.req.query(), projectId: c.req.param("id") },
    );
    const { cleanup } = storage.cleanupStatus(owner, projectId, planHash);
    return c.json({
      cleanup:
        cleanup === null
          ? null
          : cleanupReceiptForHttp(cleanup, c.req.header("Prefer")),
    });
  });
  router.get(projectDraft, (c) => {
    const owner = actor(c, scopes.get_project_draft);
    const { projectId, ...page } = parse(
      definitions.get_project_draft.inputSchema,
      {
        projectId: c.req.param("id"),
        cursor: c.req.query("cursor"),
        pageSize: parse(numericQuery.optional(), c.req.query("pageSize")),
      },
    );
    return c.json(drafts().getDraftListing(owner, projectId, page));
  });
  router.get(`${projectDraft}/file`, async (c) => {
    const owner = actor(c, scopes.get_project_draft_file);
    const { version, path, offset } = parse(
      z
        .object({
          version: numericQuery.pipe(z.int().nonnegative()),
          path: z.string().min(1).max(2048),
          offset: numericQuery.pipe(z.int().nonnegative()).optional(),
        })
        .strict(),
      c.req.query(),
    );
    const input = parse(definitions.get_project_draft_file.inputSchema, {
      projectId: c.req.param("id"),
      version,
      path,
      offset,
    });
    return c.json(
      await drafts().readDraftPage(
        owner,
        input.projectId,
        input.version,
        input.path,
        input.offset,
      ),
    );
  });
  router.post(`${projectDraft}/open`, async (c) => {
    const owner = actor(c, scopes.open_project_draft);
    const input = await projectInput(
      c,
      definitions.open_project_draft.inputSchema,
    );
    return c.json({
      draft: await drafts().openSharedDraft(
        owner,
        input.projectId,
        input.revisionId,
        input.replaceVersion,
      ),
    });
  });
  router.post(
    `${projectDraft}/changes`,
    bodyLimit({
      maxSize: rendererAuthoringRequestBytes,
      onError: () => {
        throw new AppError(
          "REQUEST_TOO_LARGE",
          "Draft changes exceed the request limit",
          413,
        );
      },
    }),
    async (c) => {
      const owner = actor(c, scopes.apply_project_changes);
      const input = await projectInput(
        c,
        definitions.apply_project_changes.inputSchema.omit({
          storageDiagnostics: true,
        }),
      );
      return c.json(await drafts().applyProjectChanges(owner, input));
    },
  );
  router.post(`${projectDraft}/preview`, async (c) => {
    const identity = deps.apiKeys.authenticate(
      parseBearer(c.req.header("Authorization")),
      "render:draft:write",
    );
    if (!canRenderDraftPreview(identity))
      throw new AppError(
        "INSUFFICIENT_SCOPE",
        "Draft preview requires rendering and draft editing permissions",
        403,
      );
    const { projectId, version, idempotencyKey } = await projectInput(
      c,
      definitions.render_project_draft.inputSchema,
    );
    return c.json(
      await tickets.createDraftPreview(
        identity,
        projectId,
        version,
        idempotencyKey,
      ),
    );
  });
  router.post(`${projectDraft}/save`, async (c) => {
    const owner = actor(c, scopes.save_project_draft);
    const input = await projectInput(
      c,
      definitions.save_project_draft.inputSchema,
    );
    const revision = await drafts().saveDraftRevision(
      owner,
      input.projectId,
      input.version,
      input.displayName,
      undefined,
      input.description,
      input.conditionsVersion,
      input.idempotencyKey,
      input.fontIds,
    );
    return c.json({
      revision: {
        id: revision.id,
        projectId: input.projectId,
        sourceId: revision.source_id,
        revisionNumber: revision.revision_number,
        entrypoint: revision.entrypoint,
        engine: revision.engine,
        fontIds: revisionFontIds(deps.database, revision.id),
        outputs: deps.database.projects.renderOutputs(revision),
      },
    });
  });
  function renderKey(c: Context, scope?: RenderApiScope) {
    const identity = deps.apiKeys.authenticate(
      parseBearer(c.req.header("Authorization")),
      scope,
    );
    if (identity.keyKind !== "render")
      throw new AppError(
        "INSUFFICIENT_SCOPE",
        "A rendering API key is required",
        403,
      );
    return identity;
  }

  const environmentRoot =
    deps.environmentRoot ?? "/var/lib/latex-renderer/environment";
  const inlineLimit = inlineArtifactLimit(deps.maxOutputBytes);
  const environment = new RendererEnvironment(
    environmentRoot,
    deps.rendererVersion,
    resourceLimits,
    inlineLimit,
  );
  const documents = new RendererDocumentEnvironment(
    deps.database,
    environmentRoot,
    deps.rendererVersion,
    environment,
    () => new RendererSavedSources(deps.database, sourceStore()),
  );
  router.get(routes.get_renderer_capabilities.suffix, async (c) => {
    const preference = c.req.header("Prefer");
    const includeReport =
      preference === localMcpOperationAvailabilityPreference ||
      preference === localMcpPreviewLimitsPreference;
    const identity = renderKey(c, includeReport ? undefined : "render:create");
    parse(definitions.get_renderer_capabilities.inputSchema, c.req.query());
    // Older clients validate a strict response without connection details.
    if (!includeReport && preference !== localMcpCapabilitiesPreference)
      return c.json(
        await rendererCapabilities(environment, PLATFORM_VERSION, false),
      );

    const operationAvailability = localOperationAvailability(
      identity.scopes,
      deps.storageRoot !== undefined,
    );
    if (operationAvailability.upload_source?.status !== "available")
      return c.json({ operationAvailability });

    const { capabilities } = await rendererCapabilities(
      environment,
      PLATFORM_VERSION,
      false,
      includeReport ? resourceLimits : undefined,
    );
    const operations = Object.entries(operationAvailability)
      .filter(
        ([name, availability]) =>
          name !== "get_authoring_guide" &&
          Object.hasOwn(scopes, name) &&
          availability.status === "available",
      )
      .map(([name]) => name);
    return c.json({
      capabilities: {
        ...capabilities,
        connection: mcpConnectionCapabilities(
          operations,
          [
            "local_file",
            ...(operations.includes("get_render_preview_crop")
              ? ["inline_image" as const]
              : []),
          ], // Older clients validate a strict set of connection fields.
          preference === localMcpPreviewLimitsPreference
            ? deps.database.settings.previewLimits()
            : undefined,
        ),
      },
      ...(includeReport ? { operationAvailability } : {}),
    });
  });
  router.get(routes.list_authoring_profiles.suffix, async (c) => {
    renderKey(c, scopes.list_authoring_profiles);
    parse(definitions.list_authoring_profiles.inputSchema, c.req.query());
    return c.json(await documents.listAuthoringProfiles());
  });
  router.post(routes.check_packages.suffix, async (c) => {
    renderKey(c, scopes.check_packages);
    const { names } = parse(
      definitions.check_packages.inputSchema,
      await json(c),
    );
    return c.json({ packages: await environment.checkPackages(names) });
  });
  router.get(routes.search_packages.suffix, async (c) => {
    renderKey(c, scopes.search_packages);
    const { query, cursor } = parse(runtimeSearchInput, c.req.query());
    return c.json({
      search: await environment.searchPackages(query, Number(cursor ?? "0")),
    });
  });
  router.post(routes.check_fonts.suffix, async (c) => {
    renderKey(c, scopes.check_fonts);
    const { names } = parse(definitions.check_fonts.inputSchema, await json(c));
    return c.json({ fonts: await environment.checkFonts(names) });
  });
  router.get(routes.search_fonts.suffix, async (c) => {
    renderKey(c, scopes.search_fonts);
    const { query, cursor } = parse(runtimeSearchInput, c.req.query());
    return c.json({
      search: await environment.searchFonts(query, Number(cursor ?? "0")),
    });
  });
  router.post(routes.check_document_requirements.suffix, async (c) => {
    const identity = renderKey(c, scopes.check_document_requirements);
    const { engine, requirements, revision, authoringProfile, renderedPdf } =
      parse(definitions.check_document_requirements.inputSchema, await json(c));
    const renderedPdfFonts =
      renderedPdf &&
      compareRenderedPdfFonts(
        deps.database,
        tickets.requireOwnedJob(
          renderKey(c, scopes.get_render_quality_report),
          renderedPdf.jobId,
        ),
        renderedPdf.pdfSha256,
        retentionHours,
        requirements,
      );
    const { checkerVersion, items, ...result } =
      await documents.documentRequirements(
        {
          userId: identity.userId,
          type: "service_account",
          id: identity.serviceAccountId,
        },
        engine,
        requirements,
        revision,
        authoringProfile,
      );
    const compared = {
      ...result,
      ...(renderedPdfFonts && { renderedPdfFonts }),
    };
    const prefer = c.req.header("Prefer");
    if (prefer === localMcpExternalProcessingPreference)
      return c.json({ ...compared, checkerVersion, items });
    const extended = prefer === localMcpDocumentRequirementsPreference;
    return c.json({
      ...compared,
      ...(extended && { checkerVersion }),
      items: items.map((item) => {
        const legacy: Record<string, unknown> = { ...item };
        delete legacy.externalProcessing;
        if (!extended) delete legacy.uncheckedCodePoints;
        return legacy;
      }),
    });
  });
  router.post(routes.probe_document_requirements.suffix, async (c) => {
    const identity = renderKey(c, scopes.probe_document_requirements);
    const input = parse(
      definitions.probe_document_requirements.inputSchema,
      await json(c),
    );
    const { checkerVersion, ...result } = documents.documentProbe(
      identity.userId,
      input,
    );
    if (c.req.header("Prefer") === localMcpDocumentRequirementsPreference)
      return c.json({ ...result, checkerVersion });
    if (result.state === "not_checked")
      throw new AppError(result.code, "Document probe capacity is in use", 503);

    const { evidence } = result;
    const timedOut = result.code === "DOCUMENT_PROBE_TIMEOUT";
    const loadFailed =
      evidence.outcome === "incompatible_engine" ||
      evidence.outcome === "missing_import";
    return c.json({
      ...result,
      code: loadFailed ? "DOCUMENT_PROBE_DID_NOT_COMPILE" : result.code,
      evidence: {
        version: evidence.version,
        outcome: timedOut
          ? "timeout"
          : loadFailed
            ? "load_failed"
            : evidence.outcome,
        ...(evidence.outcome === "not_checked" &&
          !timedOut && { reason: evidence.reason }),
        ...("fontFaces" in evidence && {
          fontFaces: evidence.fontFaces.map((face) => ({
            ...face,
            load:
              timedOut && input.engine === "lualatex" ? "timeout" : face.load,
            glyphs: face.glyphs.map(({ codePoint, outcome }) => ({
              codePoint,
              outcome,
            })),
          })),
        }),
      },
    });
  });

  const retentionHours = deps.artifactRetentionHours ?? 24;
  const artifactReads =
    deps.storageRoot === undefined
      ? undefined
      : new RendererArtifactReads(
          deps.database,
          deps.storageRoot,
          retentionHours,
          inlineLimit,
          false,
        );
  const jobRoute = "/jobs/:jobId";
  router.post(`${jobRoute}/retry`, async (c) => {
    const identity = renderKey(c, scopes.retry_render);
    const { jobId, idempotencyKey } = parse(
      definitions.retry_render.inputSchema,
      {
        ...(await json(c)),
        jobId: c.req.param("jobId"),
      },
    );
    const result = tickets.retry(identity, jobId, idempotencyKey);
    return c.json({
      ...result,
      ...tickets.fontReceipt(identity, result.job.id, c.req.header("Prefer")),
    });
  });
  router.get(`${jobRoute}/diagnostics`, async (c) => {
    const identity = renderKey(c, scopes.get_render_diagnostics);
    const query = jobQuery(c, ["offset", "limit"]);
    if (query.includeEarlierPasses !== undefined)
      query.includeEarlierPasses = parse(
        z.stringbool({ truthy: ["true"], falsy: ["false"], case: "sensitive" }),
        query.includeEarlierPasses,
      );
    const { jobId, stage, offset, limit, includeEarlierPasses } = parse(
      definitions.get_render_diagnostics.inputSchema.omit({ compact: true }),
      {
        ...query,
        jobId: c.req.param("jobId"),
      },
    );
    const job = tickets.requireOwnedJob(identity, jobId);
    if (!artifactReads)
      throw new AppError(
        "AUTHORING_UNAVAILABLE",
        "Render diagnostics are unavailable",
        503,
      );
    const compact = c.req.header("Prefer") === compactDiagnosticsPreference;
    const report = await artifactReads.diagnostics(
      job,
      stage,
      offset,
      limit,
      compact,
      includeEarlierPasses,
    );
    if (compact) return c.json({ diagnostics: compactDiagnostics(report) });
    if (c.req.header("Prefer") === focusedDiagnosticsPreference)
      return c.json({
        diagnostics: { ...report, missingFonts: report.missingFonts ?? [] },
      });
    // Older Local clients validate this exact set of fields.
    const { logSha256, missingFonts } = report;
    const diagnostics = {
      jobId: report.jobId,
      status: report.status,
      engine: report.engine,
      stage: report.stage,
      diagnostics: report.diagnostics,
      logExcerpt: report.logExcerpt,
      rawLogResourceUri: report.rawLogResourceUri,
      coverage: report.coverage,
      retryable: report.retryable,
    };
    if (c.req.header("Prefer") === fontDiagnosticsPreference)
      return c.json({
        diagnostics: {
          ...diagnostics,
          logSha256,
          missingFonts: missingFonts ?? [],
        },
      });
    if (c.req.header("Prefer") === localMcpDiagnosticsLogDigestPreference)
      return c.json({ diagnostics: { ...diagnostics, logSha256 } });
    return c.json({ diagnostics });
  });
  router.get(`${jobRoute}/log`, async (c) => {
    const identity = renderKey(c, scopes.read_render_log);
    const { jobId, stage, ...range } = parse(
      definitions.read_render_log.inputSchema,
      {
        ...jobQuery(c, ["startByte", "startLine", "endLine"]),
        jobId: c.req.param("jobId"),
      },
    );
    const job = tickets.requireOwnedJob(identity, jobId);
    if (!artifactReads)
      throw new AppError(
        "AUTHORING_UNAVAILABLE",
        "Render logs are unavailable",
        503,
      );
    return c.json({
      log: await artifactReads.readRenderLog(
        job,
        stage,
        range,
        c.req.raw.signal,
      ),
    });
  });
  router.get(`${jobRoute}/manifest`, async (c) => {
    const identity = renderKey(c, scopes.get_render_manifest);
    const { jobId, ...page } = parse(
      definitions.get_render_manifest.inputSchema,
      {
        ...jobQuery(c, ["offset", "limit"]),
        jobId: c.req.param("jobId"),
      },
    );
    const readJob = () => tickets.requireOwnedJob(identity, jobId);
    const publicOrigin = deps.publicOrigin ?? deps.rendererPublicUrl;
    // Older Local MCP clients validate the original response with a strict schema.
    const prefer = c.req.header("Prefer");
    const includePdfDetails =
      prefer === localMcpPdfAvailabilityPreference ||
      prefer === localMcpPdfCheckPreference ||
      prefer === localMcpPdfDetailsPreference;
    const includeFonts =
      includePdfDetails || prefer === localMcpFontEvidencePreference;
    const productionEvidence =
      includeFonts ||
      prefer === localMcpProductionPreference ||
      page.offset !== undefined ||
      page.limit !== undefined;
    if (
      !productionEvidence &&
      prefer !== localMcpRenderManifestPreference &&
      prefer !== localMcpManifestResourcesPreference &&
      prefer !== localMcpManifestStageDatesPreference
    )
      return c.json(
        renderJobManifest(
          deps.database,
          readJob(),
          retentionHours,
          publicOrigin,
          {
            extendedEvidence: false,
          },
        ),
      );
    return c.json(
      await readRenderJobManifest(
        deps.database,
        readJob,
        retentionHours,
        publicOrigin,
        environment.requirements,
        {
          ...page,
          includeFonts,
          includePdfDetails:
            includePdfDetails && identity.scopes.includes("render:pdf:inspect")
              ? prefer === localMcpPdfDetailsPreference
                ? "issues"
                : prefer === localMcpPdfCheckPreference
                  ? "observed"
                  : true
              : false,
          productionEvidence,
          resourceEvidence:
            productionEvidence || prefer !== localMcpRenderManifestPreference,
          stageDateEvidence:
            productionEvidence ||
            prefer === localMcpManifestStageDatesPreference,
        },
      ),
    );
  });

  const pdfTarget =
    definitions.get_render_quality_report.inputSchema.extend(
      pdfInspectionDetails,
    );
  const inspectionRequest =
    definitions.request_render_quality_report.inputSchema.extend({
      ...pdfInspectionDetails,
      params: pdfInspectionInputSchema.optional(),
    });
  const pdfInspectionPath = `${jobRoute}${routes.request_render_quality_report.suffix}`;
  router.on(["GET", "POST"], pdfInspectionPath, async (c) => {
    const identity = renderKey(c, scopes.get_render_quality_report);
    const request = c.req.method === "POST";
    const jobId = c.req.param("jobId");
    const body = request ? await json(c) : undefined;
    if (body !== undefined && "pages" in body) {
      const input = parse(definitions.get_render_preview_pages.inputSchema, {
        ...body,
        jobId,
      });
      return c.json(
        requestRenderPreviewPages(
          deps.database,
          tickets.requireOwnedJob(identity, input.jobId),
          input.pdfSha256,
          input.pages,
          retentionHours,
          undefined,
          requestedPreviewResolution(input),
        ),
      );
    }
    const input = request
      ? {
          ...parse(inspectionRequest, { ...body, jobId }),
          cursor: undefined,
        }
      : { ...parse(pdfTarget, { ...c.req.query(), jobId }), params: undefined };
    return c.json(
      inspectJobPdf(deps.database, input.jobId, input.pdfSha256, {
        readJob: () => tickets.requireOwnedJob(identity, input.jobId),
        sources: sourceStore(),
        retentionHours,
        request,
        params: input.params,
        cursor: input.cursor,
        includePdfDetails:
          input.details === "v2" ||
          (input.params !== undefined && "longEdgePx" in input.params),
        includeAccessibilityReview: identity.scopes.includes(
          "render:project:state:read",
        ),
      }),
    );
  });
  router.post(routes.compare_render_quality.suffix, async (c) => {
    const identity = renderKey(c, scopes.compare_render_quality);
    const { before, after } = parse(
      definitions.compare_render_quality.inputSchema,
      await json(c),
    );
    const result = compareOwnedJobPdfs(deps.database, before, after, {
      readJob: (jobId) => tickets.requireOwnedJob(identity, jobId),
      sources: sourceStore(),
      retentionHours,
    });
    const prefer = c.req.header("Prefer");
    const {
      pdfMetadata,
      pageInfo,
      appliedDateComparison,
      executionComparison,
      fontDiff,
      ...legacy
    } = result;
    const includeFonts = prefer === localMcpFontEvidencePreference;
    const production = includeFonts || prefer === localMcpProductionPreference;
    if (prefer === localMcpPdfComparisonDatesPreference || production)
      return c.json({
        ...legacy,
        pdfMetadata,
        pageInfo,
        appliedDateComparison,
        ...(production && { executionComparison }),
        ...(includeFonts && { fontDiff }),
      });
    if (prefer === localMcpSplitPdfComparisonPreference)
      return c.json({ ...legacy, pdfMetadata, pageInfo });
    return c.json(legacy);
  });
}

function jobQuery(c: Context, numericKeys: readonly string[]) {
  const query: Record<string, unknown> = c.req.query();
  for (const key of numericKeys)
    if (query[key] !== undefined) query[key] = parse(numericQuery, query[key]);
  return query;
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new AppError(
      "INVALID_REQUEST",
      "The authoring request is invalid",
      400,
    );
  return result.data;
}

async function json(context: Context): Promise<Record<string, unknown>> {
  const input: unknown = await context.req.json().catch(() => null);
  return parse(z.record(z.string(), z.unknown()), input);
}

async function projectInput<T>(
  context: Context,
  schema: z.ZodType<T>,
): Promise<T> {
  const input = await json(context);
  if ("fontIds" in input) checkFontSelection(input);
  if (Object.hasOwn(input, "projectId"))
    throw new AppError(
      "INVALID_REQUEST",
      "Provide the Project ID in the URL",
      400,
    );
  return parse(schema, { ...input, projectId: context.req.param("id") });
}
