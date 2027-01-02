import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  createRenderTicketRequestSchema,
  createSourceTicketRequestSchema,
  JobStatusSchema,
  sourceSearchSchema,
  hasNulCharacter,
  projectDisplayNameSchema,
  projectRetentionQuerySchema,
  projectRetentionUpdateSchema,
  projectFinalVersionUpdateSchema,
  projectIdSchema,
  projectRevisionIdSchema,
  fontCheckRequestSchema,
  fontDiagnosisSchema,
  fontExportSchema,
  fontIdsSchema,
  renderEngineSchema,
  renderOutputsSchema,
  type RenderApiScope,
} from "@latex-renderer/contracts";
import {
  ProjectOperations,
  ProjectOutputRetention,
  revisionFontIds,
} from "@latex-renderer/database";
import {
  DocumentRequirementInventory,
  downloadProjectSource,
  checkFonts,
  checkFontSelection,
  fontStoreForRequest,
  requireFontId,
  listSourceDownloads,
  readSourceDownload,
  jobArchiveResponse,
  openSourceDownload,
  sourceDownloadResponse,
  sourceDownloadTarget,
  RendererSavedSources,
  RendererSourceStore,
} from "@latex-renderer/renderer-core";
import {
  AppError,
  DEFAULT_RESOURCE_LIMITS,
  pageSize,
  parseBearer,
} from "@latex-renderer/shared";
import { validateEntrypointPath } from "@latex-renderer/zip-validation";
import { RenderTicketsService } from "./services/render-tickets.js";
import { SourceTicketsService } from "./services/source-tickets.js";
import type { InternalApiDependencies } from "./types.js";
import { mountAuthoringRoutes } from "./authoring.js";
import { mountLocalFontTool } from "./local-font-transport.js";

const displayName = projectDisplayNameSchema;
const originalFilename = z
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
  );
export const projectNameRequestSchema = z.strictObject({ displayName });
export const attachProjectRevisionRequestSchema = z.strictObject({
  sourceId: z.string().regex(/^source_[a-f0-9]{32}$/),
  entrypoint: z.string().min(1).max(240),
  displayName,
  originalFilename,
  outputs: renderOutputsSchema,
  engine: renderEngineSchema.optional(),
  fontIds: fontIdsSchema.optional(),
});
export const renderProjectRevisionRequestSchema = z.strictObject({
  outputs: renderOutputsSchema.unwrap().optional(),
});

export function createInternalV1Router(deps: InternalApiDependencies): Hono {
  const inventory = new DocumentRequirementInventory(
    deps.environmentRoot ?? "/var/lib/latex-renderer/environment",
    deps.rendererVersion,
  );
  const r = new Hono(),
    maxUploadBytes =
      deps.maxUploadBytes ??
      deps.sourceLimits?.maxUploadBytes ??
      DEFAULT_RESOURCE_LIMITS.maxUploadBytes,
    service = new RenderTicketsService(deps),
    sources = new SourceTicketsService(deps),
    projects = new ProjectOperations(deps.database);
  const projectId = projectIdSchema,
    revisionId = projectRevisionIdSchema;
  function actor(c: string | undefined, scope: RenderApiScope) {
    const identity = deps.apiKeys.authenticate(parseBearer(c), scope);
    if (
      scope !== "render:create" &&
      scope !== "render:read:own" &&
      identity.keyKind !== "render"
    )
      throw new AppError(
        "INSUFFICIENT_SCOPE",
        "A rendering API key is required",
        403,
      );
    return {
      userId: identity.userId,
      type: "service_account",
      id: identity.serviceAccountId,
      jobReader: {
        kind: "api-key" as const,
        serviceAccountId: identity.serviceAccountId,
        credentialOwnerId:
          deps.database.apiKeys.jobOwnerId(identity.apiKeyId) ??
          identity.apiKeyId,
      },
    };
  }
  function parse<T>(schema: z.ZodType<T>, value: unknown): T {
    const result = schema.safeParse(value);
    if (!result.success)
      throw new AppError("INVALID_REQUEST", "Project request is invalid", 400);
    return result.data;
  }
  const resourceLimits = {
    ...DEFAULT_RESOURCE_LIMITS,
    ...deps.sourceLimits,
    maxUploadBytes,
  };
  function sourceStore() {
    if (deps.storageRoot === undefined)
      throw new AppError(
        "AUTHORING_UNAVAILABLE",
        "Authoring operations are unavailable",
        503,
      );
    return new RendererSourceStore(
      deps.database,
      deps.storageRoot,
      resourceLimits,
      deps.maxUserStorageBytes,
    );
  }
  mountLocalFontTool(r, deps);
  r.post("/fonts/check", async (c) => {
    const owner = actor(c.req.header("Authorization"), "render:fonts:read");
    actor(c.req.header("Authorization"), "render:project:read");
    fontStoreForRequest(deps, owner, "read");
    const input = parse(
      fontCheckRequestSchema,
      await c.req.json().catch(() => undefined),
    );
    return c.json(await checkFonts(deps, sourceStore(), owner, input));
  });
  function fontAuthorization(
    header: string | undefined,
    owner: ReturnType<typeof actor>,
    pack: boolean,
  ) {
    const token = parseBearer(header);
    return () => {
      const current = deps.apiKeys.authenticate(token, "render:fonts:write", {
        recordUsage: false,
      });
      if (pack)
        deps.apiKeys.authenticate(token, "render:fonts:share", {
          recordUsage: false,
        });
      if (
        current.userId !== owner.userId ||
        current.serviceAccountId !== owner.id
      )
        throw new AppError("FORBIDDEN", "Font is missing or unavailable", 403);
    };
  }
  r.post("/fonts/import", async (c) => {
    const header = c.req.header("Authorization");
    const owner = actor(header, "render:fonts:share");
    actor(header, "render:fonts:write");
    const store = fontStoreForRequest(deps, owner, "upload");
    return c.json(
      await store.importPack(
        owner.userId,
        c.req.raw,
        fontAuthorization(header, owner, true),
      ),
      201,
    );
  });
  r.post("/fonts/export", async (c) => {
    const owner = actor(c.req.header("Authorization"), "render:fonts:share");
    actor(c.req.header("Authorization"), "render:fonts:write");
    const input = parse(
      fontExportSchema,
      await c.req.json().catch(() => undefined),
    );
    return fontStoreForRequest(deps, owner, "write").exportPack(
      owner.userId,
      input.fontIds,
      c.req.raw.signal,
    );
  });
  r.post("/fonts/diagnose", async (c) => {
    const owner = actor(c.req.header("Authorization"), "render:fonts:share");
    actor(c.req.header("Authorization"), "render:fonts:write");
    const input = parse(
      fontDiagnosisSchema,
      await c.req.json().catch(() => undefined),
    );
    return c.json(
      await fontStoreForRequest(deps, owner, "write").diagnose(
        owner.userId,
        input.repair,
      ),
    );
  });
  r.get("/fonts", (c) => {
    const owner = actor(c.req.header("Authorization"), "render:fonts:read");
    return c.json(
      fontStoreForRequest(deps, owner, "read").page(
        owner.userId,
        c.req.query("cursor"),
        pageSize(c.req.query("pageSize"), { defaultSize: 20, maxSize: 50 }),
      ),
    );
  });
  r.get("/fonts/:id", (c) => {
    const owner = actor(c.req.header("Authorization"), "render:fonts:read");
    return c.json(
      fontStoreForRequest(deps, owner, "read").inspect(
        owner.userId,
        requireFontId(c.req.param("id")),
      ),
    );
  });
  r.post("/fonts", async (c) => {
    const header = c.req.header("Authorization");
    const owner = actor(header, "render:fonts:write");
    const store = fontStoreForRequest(deps, owner, "upload");
    return c.json(
      await store.uploadStream(
        owner.userId,
        c.req.raw,
        fontAuthorization(header, owner, false),
      ),
      201,
    );
  });
  for (const action of ["share", "disable", "delete"] as const) {
    const method = action === "delete" ? "DELETE" : "POST";
    r.on(
      method,
      action === "delete" ? "/fonts/:id" : "/fonts/:id/" + action,
      (c) => {
        const owner = actor(
          c.req.header("Authorization"),
          action === "share" ? "render:fonts:share" : "render:fonts:write",
        );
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
  mountAuthoringRoutes(r, deps, service, sourceStore, actor, resourceLimits);
  function sourceDownloadOwner(c: Context) {
    const token = parseBearer(c.req.header("Authorization"));
    return (options: { recordUsage: boolean }) => {
      const identity = deps.apiKeys.authenticate(
        token,
        "render:read:own",
        options,
      );
      if (identity.keyKind !== "render")
        throw new AppError(
          "INSUFFICIENT_SCOPE",
          "A rendering API key is required",
          403,
        );
      return identity;
    };
  }
  function sourceDownloadInput(c: Context) {
    const sourceId = c.req.param("sourceId") ?? "";
    if (!/^source_[a-f0-9]{32}$/.test(sourceId))
      throw new AppError("INVALID_SOURCE_ID", "Source id is invalid", 400);
    if (deps.storageRoot === undefined)
      throw new AppError(
        "SOURCE_DOWNLOAD_UNAVAILABLE",
        "Source downloads are unavailable",
        503,
      );
    return { sourceId, storageRoot: deps.storageRoot };
  }
  function sourceDownload(c: Context, kind: "archive" | "file") {
    const authorize = sourceDownloadOwner(c);
    return sourceDownloadResponse(
      {
        database: deps.database,
        limits: resourceLimits,
        authorize,
        ...sourceDownloadInput(c),
        target: sourceDownloadTarget(kind, new URL(c.req.url).searchParams),
        signal: c.req.raw.signal,
      },
      c.req.raw.method === "HEAD",
    );
  }
  // The outputs of a finished Job, with its original Source on request. The key
  // needs Job ticket access and, for a saved Source, revision read access.
  r.get("/jobs/:jobId/archive", async (c) => {
    const authorize = sourceDownloadOwner(c);
    const readJob = () =>
      service.requireOwnedJob(
        authorize({ recordUsage: true }),
        c.req.param("jobId"),
      );
    authorize({ recordUsage: false });
    const includeSource = parse(
      z.strictObject({ includeSource: z.literal("true").optional() }),
      c.req.query(),
    ).includeSource;
    const { database, storageRoot, artifactRetentionHours } = deps;
    if (storageRoot === undefined)
      throw new AppError(
        "ARTIFACT_DOWNLOAD_UNAVAILABLE",
        "Output downloads are unavailable",
        503,
      );
    const { signal } = c.req.raw;
    return jobArchiveResponse({
      database,
      storageRoot,
      inventory,
      publicOrigin: deps.publicOrigin ?? deps.rendererPublicUrl,
      retentionHours: artifactRetentionHours ?? 24,
      readJob,
      ...(includeSource && {
        revisionActor: () =>
          actor(c.req.header("Authorization"), "render:project:read"),
        openSource: (sourceId: string, expectedSha256: string) =>
          openSourceDownload({
            database,
            storageRoot,
            limits: resourceLimits,
            authorize,
            sourceId,
            target: { kind: "archive" },
            expectedSha256,
            signal,
          }),
      }),
      signal,
      head: c.req.raw.method === "HEAD",
    });
  });
  // The list stays below downloads/ so that existing proxy rules cover it.
  r.get("/sources/downloads/list", (c) =>
    c.json(
      listSourceDownloads(
        deps.database,
        sourceDownloadOwner(c)({ recordUsage: true }),
        {
          ...parse(sourceSearchSchema, c.req.query()),
          cursor: c.req.query("cursor"),
          limit: pageSize(c.req.query("pageSize")),
        },
      ),
    ),
  );
  r.get("/sources/downloads/:sourceId", async (c) => {
    const owner = sourceDownloadOwner(c)({ recordUsage: true });
    const { sourceId, storageRoot } = sourceDownloadInput(c);
    const offset = c.req.query("offset") ?? "0";
    if (!/^\d{1,9}$/.test(offset))
      throw new AppError(
        "INVALID_REQUEST",
        "Source file offset is invalid",
        400,
      );
    return c.json(
      await readSourceDownload(
        deps.database,
        storageRoot,
        sourceId,
        owner,
        resourceLimits,
        c.req.raw.signal,
        Number(offset),
      ),
    );
  });
  r.get("/sources/downloads/:sourceId/archive", (c) =>
    sourceDownload(c, "archive"),
  );
  r.get("/sources/downloads/:sourceId/file", (c) => sourceDownload(c, "file"));
  function resultPage<
    T extends { items: { id: string; detailAccess?: string }[] },
  >(include: string | undefined, page: T) {
    if (include !== "true") return page;
    const ids = page.items
      .filter((item) => item.detailAccess === "available")
      .map((item) => item.id);
    const results = deps.database.artifacts.availableResults(ids, {
      retentionHours: deps.artifactRetentionHours ?? 24,
    });
    return {
      ...page,
      items: page.items.map((item) =>
        item.detailAccess === "available"
          ? {
              ...item,
              artifactsAvailable: results.has(item.id),
              pdfAvailable: results.get(item.id)?.pdf ?? false,
            }
          : item,
      ),
    };
  }
  r.get("/jobs", (c) =>
    c.json(
      resultPage(
        c.req.query("includeAvailability"),
        projects.history(
          actor(c.req.header("Authorization"), "render:read:own"),
          {
            cursor: c.req.query("cursor"),
            limit: pageSize(c.req.query("pageSize")),
            status: parse(JobStatusSchema.optional(), c.req.query("status")),
            retentionHours: deps.artifactRetentionHours,
          },
        ),
      ),
    ),
  );
  r.get("/projects", (c) =>
    c.json(
      projects.list(actor(c.req.header("Authorization"), "render:read:own"), {
        cursor: c.req.query("cursor"),
        limit: pageSize(c.req.query("pageSize")),
      }),
    ),
  );
  r.post("/projects", async (c) => {
    const owner = actor(c.req.header("Authorization"), "render:create"),
      input = parse(projectNameRequestSchema, await c.req.json());
    return c.json(
      projects.create(
        owner,
        input.displayName,
        c.req.header("Idempotency-Key"),
      ),
      201,
    );
  });
  r.get("/projects/:id", (c) =>
    c.json(
      projects.get(
        actor(c.req.header("Authorization"), "render:read:own"),
        parse(projectId, c.req.param("id")),
        {
          cursor: c.req.query("cursor"),
          limit: pageSize(c.req.query("pageSize")),
        },
      ),
    ),
  );
  r.patch("/projects/:id", async (c) => {
    const owner = actor(c.req.header("Authorization"), "render:create"),
      id = parse(projectId, c.req.param("id")),
      input = parse(projectNameRequestSchema, await c.req.json());
    projects.rename(owner, id, input.displayName);
    return c.json({ id, displayName: input.displayName });
  });
  r.delete("/projects/:id", (c) => {
    const owner = actor(c.req.header("Authorization"), "render:create"),
      id = parse(projectId, c.req.param("id"));
    projects.delete(owner, id);
    return c.json({ id, deleted: true });
  });
  const outputRetention = new ProjectOutputRetention(
    deps.database,
    deps.artifactRetentionHours,
  );
  r.get("/projects/:id/output-retention", (c) =>
    c.json(
      outputRetention.get(
        actor(c.req.header("Authorization"), "render:project:state:read"),
        parse(projectId, c.req.param("id")),
        parse(projectRetentionQuerySchema, c.req.query()).cursor,
      ),
    ),
  );
  r.patch("/projects/:id/output-retention", async (c) =>
    c.json(
      await outputRetention.update(
        actor(c.req.header("Authorization"), "render:project:state:write"),
        parse(projectId, c.req.param("id")),
        parse(
          projectRetentionUpdateSchema,
          await c.req.json().catch(() => undefined),
        ),
        deps.storageRoot,
      ),
    ),
  );
  r.get("/projects/:id/final-version", (c) =>
    c.json(
      projects.finalVersion(
        actor(c.req.header("Authorization"), "render:project:state:read"),
        parse(projectId, c.req.param("id")),
      ),
    ),
  );
  r.patch("/projects/:id/final-version", async (c) =>
    c.json(
      await projects.updateFinalVersion(
        actor(c.req.header("Authorization"), "render:project:state:write"),
        parse(projectId, c.req.param("id")),
        parse(
          projectFinalVersionUpdateSchema,
          await c.req.json().catch(() => undefined),
        ),
        deps.storageRoot,
        deps.artifactRetentionHours,
      ),
    ),
  );
  r.get("/projects/:id/revisions/:revisionId/jobs", (c) =>
    c.json(
      resultPage(
        c.req.query("includeAvailability"),
        projects.jobs(
          actor(c.req.header("Authorization"), "render:read:own"),
          parse(projectId, c.req.param("id")),
          parse(revisionId, c.req.param("revisionId")),
          {
            cursor: c.req.query("cursor"),
            limit: pageSize(c.req.query("pageSize")),
          },
        ),
      ),
    ),
  );
  r.get("/projects/:id/revisions/:revisionId/files", async (c) => {
    const owner = actor(c.req.header("Authorization"), "render:project:read");
    const project = parse(projectId, c.req.param("id"));
    const revision = parse(revisionId, c.req.param("revisionId"));
    const query = parse(
      z
        .object({
          path: z.string().min(1).max(2048).optional(),
          offset: z
            .string()
            .regex(/^[0-9]+$/)
            .transform(Number)
            .pipe(z.int().nonnegative())
            .optional(),
          limit: z
            .string()
            .regex(/^[0-9]+$/)
            .transform(Number)
            .pipe(z.int().min(1).max(25))
            .optional(),
        })
        .strict(),
      c.req.query(),
    );
    const files = new RendererSavedSources(deps.database, sourceStore());
    if (query.path === undefined) {
      return c.json(
        await files.listProjectRevisionFiles(
          owner,
          project,
          revision,
          query.offset,
          query.limit,
        ),
      );
    }
    return c.json(
      await files.getProjectRevisionFile(
        owner,
        project,
        revision,
        query.path,
        query.offset,
      ),
    );
  });
  r.get("/projects/:id/revisions/:revisionId/source.zip", (c) => {
    const owner = actor(c.req.header("Authorization"), "render:project:read");
    if (c.req.raw.method === "HEAD")
      return new Response(null, { status: 405, headers: { Allow: "GET" } });
    if (deps.storageRoot === undefined)
      throw new AppError(
        "AUTHORING_UNAVAILABLE",
        "Authoring operations are unavailable",
        503,
      );
    return downloadProjectSource(
      deps.database,
      deps.storageRoot,
      owner,
      parse(projectId, c.req.param("id")),
      parse(revisionId, c.req.param("revisionId")),
      c.req.raw.signal,
    );
  });
  r.post("/projects/:id/revisions", async (c) => {
    const owner = actor(c.req.header("Authorization"), "render:create"),
      id = parse(projectId, c.req.param("id")),
      input = parse(
        attachProjectRevisionRequestSchema,
        checkFontSelection(await c.req.json()),
      ),
      revision = projects.attachRevision(owner, {
        projectId: id,
        sourceId: input.sourceId,
        entrypoint: validateEntrypointPath(input.entrypoint),
        displayName: input.displayName,
        originalFilename: input.originalFilename,
        outputs: input.outputs,
        engine: input.engine,
        fontIds: input.fontIds,
      });
    return c.json(
      {
        id: revision.id,
        projectId: id,
        sourceId: revision.source_id,
        revisionNumber: revision.revision_number,
        entrypoint: revision.entrypoint,
        outputs: projects.renderOutputs(revision),
        engine: revision.engine,
        fontIds: revisionFontIds(deps.database, revision.id),
      },
      201,
    );
  });
  r.post("/projects/:id/revisions/:revisionId/render", async (c) => {
    const identity = deps.apiKeys.authenticate(
        parseBearer(c.req.header("Authorization")),
        "render:create",
      ),
      id = parse(projectId, c.req.param("id")),
      revision = parse(revisionId, c.req.param("revisionId")),
      selected = projects.revision(
        {
          userId: identity.userId,
          type: "service_account",
          id: identity.serviceAccountId,
        },
        id,
        revision,
      ),
      raw = await c.req.text(),
      input = parse(
        renderProjectRevisionRequestSchema,
        raw === "" ? {} : (JSON.parse(raw) as unknown),
      ),
      key = c.req.header("Idempotency-Key");
    if (key === undefined || key.length < 16 || key.length > 200)
      throw new AppError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "A valid Idempotency-Key is required",
        400,
      );
    const result = await service.create(
      identity,
      {
        sourceId: selected.revision.source_id,
        entrypoint: selected.revision.entrypoint,
        outputs: input.outputs ?? projects.renderOutputs(selected.revision),
        engine: selected.revision.engine,
        project: { projectId: id, revisionId: revision },
      },
      key,
    );
    return c.json(
      {
        ...result.value,
        projectId: id,
        revisionId: revision,
        ...service.fontReceipt(
          identity,
          result.value.jobId,
          c.req.header("Prefer"),
        ),
      },
      result.status,
    );
  });
  r.get("/source-tickets", (c) => {
    deps.apiKeys.authenticate(
      parseBearer(c.req.header("Authorization")),
      "render:create",
    );
    return c.json(resourceLimits);
  });
  r.post("/source-tickets", async (c) => {
    const actor = deps.apiKeys.authenticate(
        parseBearer(c.req.header("Authorization")),
        "render:create",
      ),
      key = c.req.header("Idempotency-Key");
    if (key === undefined || key.length < 16 || key.length > 200)
      throw new AppError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "A valid Idempotency-Key is required",
        400,
      );
    const parsed = createSourceTicketRequestSchema(maxUploadBytes).safeParse(
      await c.req.json(),
    );
    if (!parsed.success)
      throw new AppError(
        "INVALID_REQUEST",
        "Source ticket request is invalid",
        400,
      );
    if (parsed.data.forRender) {
      const replay = service.replaySource(actor, parsed.data, key);
      if (replay !== undefined) return c.json(replay, 200);
    }
    const result = await sources.create(actor, parsed.data, key);
    return c.json(result.value, result.status);
  });
  r.post("/render-tickets", async (c) => {
    const actor = deps.apiKeys.authenticate(
        parseBearer(c.req.header("Authorization")),
        "render:create",
      ),
      key = c.req.header("Idempotency-Key");
    if (key === undefined || key.length < 16 || key.length > 200)
      throw new AppError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "A valid Idempotency-Key is required",
        400,
      );
    const parsed = createRenderTicketRequestSchema(maxUploadBytes).safeParse(
      checkFontSelection(await c.req.json()),
    );
    if (!parsed.success)
      throw new AppError("INVALID_REQUEST", "Ticket request is invalid", 400);
    const result = await service.create(actor, parsed.data, key);
    return c.json(result.value, result.status);
  });
  r.post("/jobs/:jobId/ticket", async (c) => {
    const actor = deps.apiKeys.authenticate(
      parseBearer(c.req.header("Authorization")),
    );
    return c.json(await service.renewForApiKey(actor, c.req.param("jobId")));
  });
  return r;
}
