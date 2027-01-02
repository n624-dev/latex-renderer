import { publicRenderMessage } from "@latex-renderer/contracts";
import { createHash, randomBytes } from "node:crypto";
import {
  AppError,
  effectiveResourceLimits,
  newId,
  nowIso,
} from "@latex-renderer/shared";
import {
  retentionFor,
  pinnedFontIds,
  ProjectDraftOperations,
  SvgRetryOperations,
  sourceRequestExpiresAt,
  sourceRetentionDeadline,
  registerReadyRender,
  registerReservedRender,
  registerWholeRenderRetry,
  hasReadyRetrySource,
  requireReadyRenderSource,
  assertSourceWritable,
  assertSourceArchivePresent,
  sourceArchivePresent,
  createSourceReference,
  registerReservedSource,
  type JobRow,
  type OwnedJobListRow,
  type RenderIdentityRow,
} from "@latex-renderer/database";
import {
  defaultRenderEngine,
  type RenderEngine,
  type RenderOutput,
} from "@latex-renderer/contracts";
import { validateEntrypointPath } from "@latex-renderer/zip-validation";
import type { JobTicketAuthScope } from "@latex-renderer/ticket";
import {
  RendererEnvironment,
  inlineArtifactLimit,
} from "@latex-renderer/renderer-core";
import type { AdminDependencies, AppActor } from "../types.js";
import { artifactContentType, retentionExpiresAt } from "./artifacts.js";

const RETAINED = new Set([
  "succeeded",
  "failed",
  "timeout",
  "canceled",
  "rejected",
  "expired",
]);

export class AdminJobsService {
  constructor(private readonly deps: AdminDependencies) {}

  async renderCapabilities() {
    const environment = new RendererEnvironment(
      this.deps.environmentRoot ?? "/var/lib/latex-renderer/environment",
      this.deps.rendererVersion,
      effectiveResourceLimits(this.deps),
      inlineArtifactLimit(this.deps.maxOutputBytes),
    );
    const { engines, engineVerification, engineOutputs } =
      await environment.verifiedCapabilities();
    return { engines, engineVerification, engineOutputs };
  }

  private async requireAvailableEngine(engine: RenderEngine | undefined) {
    if (engine === undefined || engine === defaultRenderEngine) return;
    const capabilities = await this.renderCapabilities();
    if (
      capabilities.engineVerification === "verified" &&
      !capabilities.engines.includes(engine)
    )
      throw new AppError(
        "RENDER_ENGINE_UNAVAILABLE",
        "The selected TeX engine is unavailable in the current Runtime",
        409,
      );
  }

  private async requireAvailableSourceEngine(
    actor: AppActor,
    keyHash: string,
    input: { apiKeyId: string; engine?: RenderEngine | undefined },
    sourceId?: string,
  ) {
    const { engine, apiKeyId } = input;
    if (engine === undefined || engine === defaultRenderEngine) return;
    if (sourceId !== undefined) {
      const render = this.deps.database.security.idempotency(
        actor.type,
        actor.id,
        "admin.render.create",
        keyHash,
        nowIso(),
      );
      const job = render?.resource_id
        ? this.deps.database.jobs.get(render.resource_id)
        : undefined;
      // The Job endpoint still checks the complete render request hash.
      if (
        job?.source_id === sourceId &&
        job.api_key_id === apiKeyId &&
        job.engine === engine
      )
        return;
    }
    await this.requireAvailableEngine(engine);
  }
  async createDraftPreview(
    actor: AppActor,
    projectId: string,
    version: number,
    principal: { api_key_id: string; service_account_id: string },
    idempotencyKey?: string,
  ) {
    const drafts = new ProjectDraftOperations(
      this.deps.database,
      this.deps.maxFileCount,
      this.deps.maxZipEntries,
    );
    return Promise.resolve(
      drafts.queuePreview(actor, projectId, version, {
        ...this.deps,
        apiKeyId: principal.api_key_id,
        serviceAccountId: principal.service_account_id,
        runtime: process.env.RENDERER_IMAGE ?? null,
        retentionHours: this.deps.artifactRetentionHours,
        idempotencyKey,
      }),
    );
  }
  list(
    filters: {
      status?: string;
      query?: string;
      sourceId?: string;
      cursor?: string | undefined;
      limit?: number | undefined;
    } = {},
    includeAvailability = false,
    includeJobUsers = false,
  ) {
    const page = this.deps.database.jobs.listAdminPage(filters);
    const ids = page.items.map((job) => job.id);
    const users = includeJobUsers
      ? this.deps.database.jobs.adminJobUsers(ids)
      : undefined;
    const stages = this.deps.database.outputStages.publicStates(ids);
    const results = includeAvailability
      ? this.deps.database.artifacts.availableResults(ids, {
          retentionHours: this.deps.artifactRetentionHours ?? 24,
        })
      : undefined;
    return {
      ...page,
      items: page.items.map((job) => ({
        ...job,
        ...users?.get(job.id),
        ...(results && {
          artifacts_available: results.has(job.id),
          pdf_available: results.get(job.id)?.pdf ?? false,
        }),
        ...(stages.has(job.id) ? { stages: stages.get(job.id) } : {}),
      })),
      total: this.deps.database.jobs.countAdmin(filters),
    };
  }
  get(id: string) {
    const row = this.deps.database.jobs.getVisible(id);
    if (row === undefined)
      throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
    const stages = this.deps.database.outputStages.publicState(id);
    const retention = retentionFor(this.deps.database, {
        kind: "job",
        row,
        stages,
        hours: this.deps.artifactRetentionHours,
      }),
      available =
        (retention.state === "none" ||
          (retention.deadline !== null &&
            Date.parse(retention.deadline) > Date.now())) &&
        row.deletion_status === "retained" &&
        !["expired", "deleting", "deleted"].includes(row.status),
      artifacts = available
        ? this.deps.database.artifacts.listDownloadable(id, {
            retentionHours: this.deps.artifactRetentionHours ?? 24,
          })
        : [];
    const item = (artifact: (typeof artifacts)[number]) => {
      const leaf =
        artifact.type === "preview"
          ? artifact.relative_path.replace(/^previews\//, "")
          : artifact.relative_path;
      const prefix = artifact.type === "preview" ? "previews" : "artifacts";
      const downloadUrl = `/admin/api/v1/jobs/${encodeURIComponent(id)}/${prefix}/${leaf.split("/").map(encodeURIComponent).join("/")}`;
      return {
        type: artifact.type,
        relative_path: artifact.relative_path,
        size: artifact.size,
        sha256: artifact.sha256,
        created_at: artifact.created_at,
        content_type: artifactContentType(artifact.type),
        download_url: downloadUrl,
        open_url:
          artifact.type === "pdf" || artifact.type === "preview"
            ? `${downloadUrl}?disposition=inline`
            : null,
      };
    };
    const {
      document: previewDocument,
      recovery,
      previewExpired,
    } = this.deps.database.previews.resultMetadata(id, {
      retentionHours: this.deps.artifactRetentionHours ?? 24,
    });
    const pageSizes =
      previewDocument && !previewExpired
        ? this.deps.database.previews.pageSizes(previewDocument)
        : undefined;
    const previewVariants = available
      ? this.deps.database.previews.variantDetails(
          id,
          { retentionHours: this.deps.artifactRetentionHours ?? 24 },
          `/admin/api/v1/jobs/${encodeURIComponent(id)}`,
        )
      : [];
    return {
      id: row.id,
      observedAt: nowIso(),
      user_id: row.user_id,
      service_account_id: row.service_account_id,
      status: row.status,
      renderer_version: row.renderer_version,
      source_size: row.source_size,
      source_sha256: row.source_sha256,
      source_id: row.source_id,
      entrypoint: row.entrypoint,
      outputs: this.deps.database.jobs.outputs(row),
      ...this.deps.database.jobs.renderProvenance(row),
      fontIds: pinnedFontIds(this.deps.database, row.id),
      created_at: row.created_at,
      updated_at: row.updated_at,
      queued_at: row.queued_at,
      started_at: row.started_at,
      completed_at: row.completed_at,
      duration_ms:
        row.started_at && row.completed_at
          ? Math.max(
              0,
              Date.parse(row.completed_at) - Date.parse(row.started_at),
            )
          : null,
      retention,
      retention_expires_at: retention.deadline,
      artifacts_available: available,
      exit_code: row.exit_code,
      error_code: row.error_code,
      error_message: publicRenderMessage(
        row.error_message,
        row.exit_code,
        row.error_code?.startsWith("SVG_"),
      ),
      output_size: row.output_size,
      retry_of_job_id: row.retry_of_job_id,
      retries: this.deps.database.jobs.retries(id),
      ...(stages === undefined ? {} : { stages }),
      artifacts: artifacts
        .filter((artifact) => artifact.type !== "preview")
        .map(item),
      previews: artifacts
        .filter((artifact) => artifact.type === "preview")
        .map(item),
      preview_limits: this.deps.database.settings.previewLimits(),
      ...(pageSizes && { preview_page_sizes: pageSizes }),
      ...(previewVariants.length > 0 && { preview_variants: previewVariants }),
      ...(previewDocument && !previewExpired
        ? { preview_page_count: previewDocument.page_count }
        : {}),
      ...(recovery && {
        preview_recovery: {
          ...recovery,
          retryUrl: recovery.retryable
            ? `/admin/api/v1/jobs/${encodeURIComponent(id)}/previews/page-${recovery.page}.png`
            : null,
        },
      }),
    };
  }

  renderTargets() {
    return this.deps.database.apiKeys
      .listRenderIdentities(nowIso())
      .map((row) => ({
        apiKeyId: row.api_key_id,
        apiKeyName: row.api_key_name,
        serviceAccountId: row.service_account_id,
        serviceAccountName: row.service_account_name,
        userId: row.user_id,
        userLabel: row.user_email ?? row.user_display_name,
      }));
  }

  createSourceRef(
    actor: AppActor,
    input: { apiKeyId: string; sourceId: string },
  ) {
    const identity = this.deps.database.apiKeys.renderIdentity(
      input.apiKeyId,
      nowIso(),
    );
    if (identity === undefined)
      throw new AppError(
        "RENDER_TARGET_UNAVAILABLE",
        "Selected render target is unavailable",
        409,
      );
    const result = createSourceReference(
      this.deps.database,
      identity.user_id,
      input.sourceId,
    );
    this.deps.database.audit({
      actorType: actor.type,
      actorId: actor.id,
      action: "admin.source_ref.created",
      targetType: "source",
      targetId: input.sourceId,
      result: "success",
      metadata: { ownerUserId: identity.user_id, expiresAt: result.expiresAt },
    });
    return result;
  }

  async createRender(
    actor: AppActor,
    input:
      | {
          apiKeyId: string;
          size: number;
          sha256: string;
          engine?: RenderEngine | undefined;
          outputs: RenderOutput[];
        }
      | {
          apiKeyId: string;
          sourceId: string;
          entrypoint?: string | undefined;
          fontIds?: readonly string[] | undefined;
          engine?: RenderEngine | undefined;
          outputs: RenderOutput[];
          project?:
            | {
                projectId: string;
                displayName: string;
                originalFilename: string;
                outputs: RenderOutput[];
              }
            | {
                projectId: string;
                revisionId: string;
              }
            | undefined;
        },
    idempotencyKey: string,
  ) {
    if ("sourceId" in input)
      return this.createRenderFromSource(actor, input, idempotencyKey);
    if (idempotencyKey.length < 16 || idempotencyKey.length > 200)
      throw new AppError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "A valid Idempotency-Key is required",
        400,
      );
    const { engine: selectedEngine, ...legacy } = input;
    const engine = selectedEngine ?? defaultRenderEngine,
      normalized = input.outputs.includes("svg")
        ? legacy
        : {
            apiKeyId: input.apiKeyId,
            size: input.size,
            sha256: input.sha256,
          },
      keyHash = createHash("sha256").update(idempotencyKey).digest("hex"),
      requestHash = createHash("sha256")
        .update(
          JSON.stringify({
            ...normalized,
            ...(engine === defaultRenderEngine ? {} : { engine }),
          }),
        )
        .digest("hex"),
      timestamp = nowIso();
    const existing = this.deps.database.security.idempotency(
      actor.type,
      actor.id,
      "admin.render.create",
      keyHash,
      timestamp,
    );
    if (existing !== undefined) {
      if (existing.request_hash !== requestHash)
        throw new AppError(
          "IDEMPOTENCY_CONFLICT",
          "Idempotency-Key was reused with a different request",
          409,
        );
      if (existing.resource_id === null)
        throw new AppError(
          "IDEMPOTENCY_INCOMPLETE",
          "Original request is still incomplete",
          409,
        );
      return {
        status: 200 as const,
        value: await this.issueExisting(existing.resource_id),
      };
    }
    await this.requireAvailableEngine(selectedEngine);
    const identity = this.deps.database.apiKeys.renderIdentity(
      input.apiKeyId,
      timestamp,
    );
    if (identity === undefined)
      throw new AppError(
        "RENDER_TARGET_UNAVAILABLE",
        "Selected render target is unavailable",
        409,
      );
    const config = this.renderTicketConfig(),
      jobId = newId("job"),
      sourceId = newId("source"),
      nonce = randomBytes(24).toString("base64url"),
      subject = {
        jobId,
        userId: identity.user_id,
        serviceAccountId: identity.service_account_id,
        apiKeyId: identity.api_key_id,
        userSecurityVersion: identity.user_security_version,
        serviceAccountSecurityVersion:
          identity.service_account_security_version,
      },
      expiresAt = new Date(Date.now() + 600_000).toISOString();
    const [uploadTicket, jobTicket] = await Promise.all([
      config.tickets.issueUpload({
        ...subject,
        size: input.size,
        sha256: input.sha256,
        nonce,
      }),
      config.tickets.issueJob(subject, "render:create"),
    ]);
    try {
      this.deps.database.transaction(() => {
        registerReservedRender(this.deps.database, this.deps, {
          ...subject,
          id: jobId,
          actor,
          operation: "admin.render.create",
          sourceId,
          sourceSize: input.size,
          sourceSha256: input.sha256,
          outputs: input.outputs,
          engine,
          nonce,
          keyHash,
          requestHash,
          timestamp,
          expiresAt,
          auditMetadata: {
            apiKeyId: identity.api_key_id,
            serviceAccountId: identity.service_account_id,
          },
        });
      });
    } catch (error) {
      const raced = this.deps.database.security.idempotency(
        actor.type,
        actor.id,
        "admin.render.create",
        keyHash,
        nowIso(),
      );
      if (raced?.resource_id && raced.request_hash === requestHash)
        return {
          status: 200 as const,
          value: await this.issueExisting(raced.resource_id),
        };
      throw error;
    }
    return {
      status: 201 as const,
      value: {
        jobId,
        uploadTicket,
        jobTicket,
        uploadUrl: this.uploadUrl(jobId),
        expiresAt,
      },
    };
  }

  async createSource(
    actor: AppActor,
    input: {
      apiKeyId: string;
      size: number;
      sha256: string;
      engine?: RenderEngine | undefined;
    },
    idempotencyKey: string,
  ) {
    assertSourceWritable(this.deps.database);
    if (idempotencyKey.length < 16 || idempotencyKey.length > 200)
      throw new AppError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "A valid Idempotency-Key is required",
        400,
      );
    const identity = this.deps.database.apiKeys.renderIdentity(
      input.apiKeyId,
      nowIso(),
    );
    if (identity === undefined)
      throw new AppError(
        "RENDER_TARGET_UNAVAILABLE",
        "Selected render target is unavailable",
        409,
      );
    // The engine is a render precondition. The Source reservation keeps its
    // original content identity so requests accepted by older releases replay.
    const { engine, ...sourceInput } = input;
    const renderPrecondition = { apiKeyId: sourceInput.apiKeyId, engine };
    const keyHash = createHash("sha256").update(idempotencyKey).digest("hex"),
      requestHash = createHash("sha256")
        .update(JSON.stringify(sourceInput))
        .digest("hex"),
      existing = this.deps.database.security.idempotency(
        actor.type,
        actor.id,
        "admin.source.create",
        keyHash,
        nowIso(),
      );
    if (existing !== undefined) {
      if (existing.request_hash !== requestHash)
        throw new AppError(
          "IDEMPOTENCY_CONFLICT",
          "Idempotency-Key was reused with a different request",
          409,
        );
      if (existing.resource_id === null)
        throw new AppError(
          "IDEMPOTENCY_INCOMPLETE",
          "Original request is incomplete",
          409,
        );
      await this.requireAvailableSourceEngine(
        actor,
        keyHash,
        renderPrecondition,
        existing.resource_id,
      );
      return {
        status: 200 as const,
        value: await this.issueExistingSource(identity, existing.resource_id),
      };
    }
    const findMatch = () =>
      this.deps.database.sources.findReusable(
        this.deps.storageRoot,
        identity.user_id,
        input.sha256,
        input.size,
        nowIso(),
        { oneOffDownload: true },
      );
    for (;;) {
      const ready = findMatch();
      await this.requireAvailableSourceEngine(
        actor,
        keyHash,
        renderPrecondition,
        ready?.id,
      );
      if (ready === undefined) break;
      try {
        const reused = this.deps.database.transaction(() => {
          const timestamp = nowIso();
          assertSourceWritable(this.deps.database);
          if (
            this.deps.database.sources.getOwnedReady(
              ready.id,
              identity.user_id,
              timestamp,
            ) === undefined
          )
            throw new AppError(
              "SOURCE_NOT_READY",
              "Source is no longer available",
              409,
            );
          // The archive may have disappeared during the engine check.
          if (!sourceArchivePresent(this.deps.storageRoot, ready)) return false;
          this.deps.database.security.insertIdempotency({
            actorType: actor.type,
            actorId: actor.id,
            operation: "admin.source.create",
            keyHash,
            requestHash,
            resourceId: ready.id,
            responseCode: 200,
            expiresAt: sourceRequestExpiresAt(timestamp),
            createdAt: timestamp,
          });
          return true;
        });
        if (!reused) continue;
      } catch (caught) {
        const raced = this.deps.database.security.idempotency(
          actor.type,
          actor.id,
          "admin.source.create",
          keyHash,
          nowIso(),
        );
        if (raced?.resource_id && raced.request_hash === requestHash)
          return {
            status: 200 as const,
            value: await this.issueExistingSource(identity, raced.resource_id),
          };
        throw caught;
      }
      return {
        status: 200 as const,
        value: {
          sourceId: ready.id,
          uploadRequired: false,
          retention: retentionFor(this.deps.database, {
            kind: "source",
            id: ready.id,
          }),
          expiresAt: sourceRetentionDeadline(ready),
        },
      };
    }
    const sourceId = newId("source"),
      nonce = randomBytes(24).toString("base64url"),
      expiresAt = new Date(Date.now() + 600_000).toISOString(),
      timestamp = nowIso(),
      config = this.renderTicketConfig();
    const uploadTicket = await config.tickets.issueSourceUpload({
      sourceId,
      userId: identity.user_id,
      serviceAccountId: identity.service_account_id,
      apiKeyId: identity.api_key_id,
      userSecurityVersion: identity.user_security_version,
      serviceAccountSecurityVersion: identity.service_account_security_version,
      size: input.size,
      sha256: input.sha256,
      nonce,
    });
    try {
      registerReservedSource(
        this.deps.database,
        {
          maxUserStorageBytes: this.deps.maxUserStorageBytes,
          freeStorage: this.deps,
        },
        {
          sourceId,
          ownerUserId: identity.user_id,
          size: input.size,
          sha256: input.sha256,
          nonce,
          timestamp,
          expiresAt,
          idempotency: {
            actorType: actor.type,
            actorId: actor.id,
            operation: "admin.source.create",
            keyHash,
            requestHash,
          },
        },
      );
    } catch (caught) {
      const raced = this.deps.database.security.idempotency(
        actor.type,
        actor.id,
        "admin.source.create",
        keyHash,
        nowIso(),
      );
      if (raced?.resource_id && raced.request_hash === requestHash)
        return {
          status: 200 as const,
          value: await this.issueExistingSource(identity, raced.resource_id),
        };
      throw caught;
    }
    return {
      status: 201 as const,
      value: {
        sourceId,
        uploadRequired: true,
        uploadTicket,
        uploadUrl: this.sourceUploadUrl(sourceId),
        expiresAt,
      },
    };
  }

  private async createRenderFromSource(
    actor: AppActor,
    input: {
      apiKeyId: string;
      sourceId: string;
      entrypoint?: string | undefined;
      fontIds?: readonly string[] | undefined;
      engine?: RenderEngine | undefined;
      outputs: RenderOutput[];
      project?:
        | {
            projectId: string;
            displayName: string;
            originalFilename: string;
            outputs: RenderOutput[];
          }
        | {
            projectId: string;
            revisionId: string;
          }
        | undefined;
    },
    idempotencyKey: string,
  ) {
    if (idempotencyKey.length < 16 || idempotencyKey.length > 200)
      throw new AppError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "A valid Idempotency-Key is required",
        400,
      );
    const entrypoint = validateEntrypointPath(input.entrypoint ?? "main.tex"),
      identity = this.deps.database.apiKeys.renderIdentity(
        input.apiKeyId,
        nowIso(),
      );
    if (identity === undefined)
      throw new AppError(
        "RENDER_TARGET_UNAVAILABLE",
        "Selected render target is unavailable",
        409,
      );
    const engine = input.engine ?? defaultRenderEngine,
      normalized = input.outputs.includes("svg")
        ? {
            apiKeyId: input.apiKeyId,
            sourceId: input.sourceId,
            entrypoint,
            outputs: input.outputs,
            ...(input.project === undefined ? {} : { project: input.project }),
          }
        : {
            apiKeyId: input.apiKeyId,
            sourceId: input.sourceId,
            entrypoint,
            ...(input.project === undefined ? {} : { project: input.project }),
          },
      keyHash = createHash("sha256").update(idempotencyKey).digest("hex"),
      requestHash = createHash("sha256")
        .update(
          JSON.stringify({
            ...normalized,
            fontIds: input.fontIds?.length
              ? [...input.fontIds].sort()
              : undefined,
            ...(engine === defaultRenderEngine ? {} : { engine }),
          }),
        )
        .digest("hex"),
      existing = this.deps.database.security.idempotency(
        actor.type,
        actor.id,
        "admin.render.create",
        keyHash,
        nowIso(),
      );
    if (existing !== undefined) {
      if (existing.request_hash !== requestHash)
        throw new AppError(
          "IDEMPOTENCY_CONFLICT",
          "Idempotency-Key was reused with a different request",
          409,
        );
      if (existing.resource_id === null)
        throw new AppError(
          "IDEMPOTENCY_INCOMPLETE",
          "Original request is incomplete",
          409,
        );
      return {
        status: 200 as const,
        value: await this.issueExistingSourceJob(existing.resource_id),
      };
    }
    await this.requireAvailableEngine(input.engine);
    requireReadyRenderSource(this.deps.database, {
      sourceId: input.sourceId,
      userId: identity.user_id,
      serviceAccountId: identity.service_account_id,
      entrypoint,
      timestamp: nowIso(),
    });
    const jobId = newId("job"),
      timestamp = nowIso(),
      jobTicket = await this.renderTicketConfig().tickets.issueJob(
        {
          jobId,
          userId: identity.user_id,
          serviceAccountId: identity.service_account_id,
          apiKeyId: identity.api_key_id,
          userSecurityVersion: identity.user_security_version,
          serviceAccountSecurityVersion:
            identity.service_account_security_version,
        },
        "render:create",
      );
    let createdProjectRevisionId: string | undefined;
    try {
      this.deps.database.transaction(() => {
        createdProjectRevisionId = registerReadyRender(
          this.deps.database,
          this.deps,
          {
            id: jobId,
            userId: identity.user_id,
            serviceAccountId: identity.service_account_id,
            apiKeyId: identity.api_key_id,
            actor,
            action: "render.queued",
            fontIds: input.fontIds,
            sourceId: input.sourceId,
            entrypoint,
            outputs: input.outputs,
            engine,
            project:
              input.project && "revisionId" in input.project
                ? { ...input.project, touch: true }
                : input.project,
            timestamp,
          },
        );
        this.deps.database.security.insertIdempotency({
          actorType: actor.type,
          actorId: actor.id,
          operation: "admin.render.create",
          keyHash,
          requestHash,
          resourceId: jobId,
          responseCode: 201,
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          createdAt: timestamp,
        });
        if (input.project !== undefined && "revisionId" in input.project)
          this.deps.database.audit({
            actorType: actor.type,
            actorId: actor.id,
            action: "project.revision_rendered",
            targetType: "job",
            targetId: jobId,
            result: "success",
            metadata: {
              projectId: input.project.projectId,
              revisionId: input.project.revisionId,
            },
          });
      });
    } catch (caught) {
      const raced = this.deps.database.security.idempotency(
        actor.type,
        actor.id,
        "admin.render.create",
        keyHash,
        nowIso(),
      );
      if (raced?.resource_id && raced.request_hash === requestHash)
        return {
          status: 200 as const,
          value: await this.issueExistingSourceJob(raced.resource_id),
        };
      throw caught;
    }
    return {
      status: 201 as const,
      value: {
        jobId,
        jobTicket,
        ...(input.project === undefined
          ? {}
          : { projectRevisionId: createdProjectRevisionId }),
        expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
      },
    };
  }

  cancel(
    actor: AppActor,
    id: string,
  ): { id: string; cancelRequestedAt: string } {
    const timestamp = nowIso();
    this.deps.database.transaction(() => {
      this.get(id);
      if (this.deps.database.jobs.cancel(id, timestamp) !== 1)
        throw new AppError("JOB_NOT_CANCELABLE", "Job cannot be canceled", 409);
      this.deps.database.audit({
        actorType: actor.type,
        actorId: actor.id,
        action: "render.canceled",
        targetType: "job",
        targetId: id,
        result:
          this.deps.database.jobs.get(id)?.status === "canceled"
            ? "success"
            : "requested",
      });
    });
    return { id, cancelRequestedAt: timestamp };
  }

  delete(actor: AppActor, id: string): void {
    this.deps.database.transaction(() => {
      this.get(id);
      const protection = this.deps.database.jobs.deletionProtection(id);
      if (protection)
        throw new AppError(protection.code, protection.message, 409);
      if (this.deps.database.jobs.markDeleting(id, nowIso()) !== 1)
        throw new AppError(
          "JOB_STATE_CONFLICT",
          "Job state changed concurrently",
          409,
        );
      this.deps.database.audit({
        actorType: actor.type,
        actorId: actor.id,
        action: "render.deleted",
        targetType: "job",
        targetId: id,
        result: "requested",
      });
    });
  }

  bulkDelete(actor: AppActor, ids: string[]) {
    const accepted: string[] = [];
    const rejected: { id: string; code: string; message: string }[] = [];
    this.deps.database.transaction(() => {
      for (const id of new Set(ids)) {
        if (this.deps.database.jobs.getVisible(id) === undefined) continue;
        const protection = this.deps.database.jobs.deletionProtection(id);
        if (protection) {
          rejected.push({ id, ...protection });
          continue;
        }
        if (this.deps.database.jobs.markDeleting(id, nowIso()) === 1) {
          accepted.push(id);
          this.deps.database.audit({
            actorType: actor.type,
            actorId: actor.id,
            action: "render.deleted",
            targetType: "job",
            targetId: id,
            result: "requested",
          });
        }
      }
    });
    return { accepted, rejected };
  }

  async retrySvg(
    actor: AppActor,
    id: string,
    key: string,
    options?: { accessTicket: true },
  ) {
    const row = this.deps.database.jobs.getVisible(id);
    if (!row || (options?.accessTicket && row.user_id !== actor.userId))
      throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
    const config = options?.accessTicket
      ? this.renderTicketConfig()
      : undefined;
    if (config) this.assertJobAccessAvailable(row);
    const identity =
      config && this.requireActiveJobIdentity(row, "render:create");
    const retried = new SvgRetryOperations(this.deps.database, {
      ...this.deps,
      runtimeImage: process.env.RENDERER_IMAGE,
    }).retry({ userId: row.user_id, type: actor.type, id: actor.id }, id, key);
    const access =
      config && identity
        ? await this.issueAccessTicketForIdentity(
            actor,
            retried.id,
            identity,
            config,
          )
        : undefined;
    return { ...retried, access };
  }

  canRetryOwnedJob(
    row: JobRow | OwnedJobListRow,
    identities?: Map<string, boolean>,
  ): boolean {
    if (!this.deps.writeEnabled || !this.deps.renderTickets || !row.source_id)
      return false;
    const { database } = this.deps;
    const timestamp = nowIso();
    if ("source_ready" in row) {
      if (!row.retryable || !row.source_ready) return false;
    } else {
      const job = database.jobs.findRetrySource(row.id);
      if (!job || !hasReadyRetrySource(database, job, timestamp)) return false;
    }
    const key = JSON.stringify([
      row.user_id,
      row.service_account_id,
      row.api_key_id,
    ]);
    const cached = identities?.get(key);
    if (cached !== undefined) return cached;
    const allowed =
      this.activeJobIdentity(row, "render:create", timestamp) !== undefined;
    identities?.set(key, allowed);
    return allowed;
  }

  async retry(
    actor: AppActor,
    sourceJobId: string,
    idempotencyKey: string,
    options?: { accessTicket: true },
  ) {
    const config = options?.accessTicket
      ? this.renderTicketConfig()
      : undefined;
    const { id, reused, identity } = this.queueRetry(
      actor,
      sourceJobId,
      idempotencyKey,
      config !== undefined,
    );
    const access =
      config && identity
        ? await this.issueAccessTicketForIdentity(actor, id, identity, config)
        : undefined;
    return { id, retryOfJobId: sourceJobId, reused, access };
  }

  private queueRetry(
    actor: AppActor,
    sourceJobId: string,
    idempotencyKey: string,
    accessTicket: boolean,
  ) {
    if (idempotencyKey.length < 16 || idempotencyKey.length > 200)
      throw new AppError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "A valid Idempotency-Key is required",
        400,
      );
    const keyHash = createHash("sha256").update(idempotencyKey).digest("hex"),
      requestHash = createHash("sha256").update(sourceJobId).digest("hex");
    const replay = (id: string) => {
      const row = this.deps.database.jobs.getVisible(id);
      if (row === undefined)
        throw new AppError(
          "IDEMPOTENT_RESOURCE_GONE",
          "The idempotent Retry Job no longer exists",
          410,
        );
      if (accessTicket) {
        if (row.user_id !== actor.userId)
          throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
        this.assertJobAccessAvailable(row);
      }
      return {
        id,
        reused: true,
        identity: this.requireActiveJobIdentity(row, "render:create"),
      };
    };
    const existing = this.deps.database.security.idempotency(
      actor.type,
      actor.id,
      "render.retry",
      keyHash,
      nowIso(),
    );
    if (existing?.resource_id) {
      if (existing.request_hash !== requestHash)
        throw new AppError(
          "IDEMPOTENCY_CONFLICT",
          "Idempotency-Key was reused with another job",
          409,
        );
      return replay(existing.resource_id);
    }
    try {
      return this.deps.database.transaction(() => {
        const timestamp = nowIso();
        const row = this.deps.database.jobs.getVisible(sourceJobId);
        if (row === undefined || (accessTicket && row.user_id !== actor.userId))
          throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
        const { id, authorization: identity } = registerWholeRenderRetry(
          this.deps.database,
          this.deps,
          {
            originalId: sourceJobId,
            timestamp,
            notRetryable: "Job does not exist or is not retryable",
            checkSourceBeforeAdmission: true,
            authorize: (source) =>
              this.requireActiveJobIdentity(source, "render:create", timestamp),
            sourceUnavailable: () =>
              new AppError(
                "SOURCE_EXPIRED",
                "The original source is unavailable",
                410,
              ),
          },
        );
        this.deps.database.security.insertIdempotency({
          actorType: actor.type,
          actorId: actor.id,
          operation: "render.retry",
          keyHash,
          requestHash,
          resourceId: id,
          responseCode: 202,
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          createdAt: timestamp,
        });
        this.deps.database.audit({
          actorType: actor.type,
          actorId: actor.id,
          action: "render.retried",
          targetType: "job",
          targetId: id,
          result: "requested",
          metadata: { retryOfJobId: sourceJobId },
        });
        return { id, reused: false, identity };
      });
    } catch (error) {
      const raced = this.deps.database.security.idempotency(
        actor.type,
        actor.id,
        "render.retry",
        keyHash,
        nowIso(),
      );
      if (raced?.resource_id && raced.request_hash === requestHash)
        return replay(raced.resource_id);
      throw error;
    }
  }

  private renderTicketConfig() {
    const config = this.deps.renderTickets;
    if (config === undefined)
      throw new AppError(
        "RENDER_TICKETS_UNAVAILABLE",
        "Web render ticket service is unavailable",
        503,
      );
    return config;
  }
  private uploadUrl(jobId: string): string {
    return new URL(
      `/api/v1/jobs/${jobId}/source`,
      this.renderTicketConfig().rendererPublicUrl,
    ).toString();
  }
  private sourceUploadUrl(sourceId: string): string {
    return new URL(
      `/api/v1/sources/${sourceId}/content`,
      this.renderTicketConfig().rendererPublicUrl,
    ).toString();
  }
  private async issueExistingSource(
    identity: {
      user_id: string;
      service_account_id: string;
      api_key_id: string;
      user_security_version: number;
      service_account_security_version: number;
    },
    sourceId: string,
  ) {
    const source = this.deps.database.sources.getOwned(
      sourceId,
      identity.user_id,
      undefined,
      true,
    );
    if (source === undefined || source.status === "deleted")
      throw new AppError("SOURCE_NOT_FOUND", "Source does not exist", 404);
    const deadline = sourceRetentionDeadline(source);
    if (
      source.status === "expired" ||
      (deadline <= nowIso() &&
        this.deps.database.sources.getOwnedReady(
          sourceId,
          identity.user_id,
          nowIso(),
        ) === undefined)
    )
      throw new AppError(
        "IDEMPOTENT_RESOURCE_GONE",
        "Idempotent Source reservation has expired",
        410,
      );
    if (source.status === "ready") {
      assertSourceArchivePresent(this.deps.storageRoot, source);
      return {
        sourceId,
        retention: retentionFor(this.deps.database, {
          kind: "source",
          id: sourceId,
        }),
        uploadRequired: false,
        expiresAt: deadline,
      };
    }
    if (source.status !== "reserved")
      throw new AppError(
        "IDEMPOTENCY_IN_PROGRESS",
        "Original Source upload is already in progress",
        409,
      );
    const expiresAt = source.expires_at;
    const nonce = this.deps.database.security.latestUsableSourceNonce(
      sourceId,
      nowIso(),
    );
    if (nonce === undefined)
      throw new AppError(
        "IDEMPOTENT_RESOURCE_GONE",
        "Original Source upload reservation is no longer usable",
        410,
      );
    const uploadTicket =
      await this.renderTicketConfig().tickets.issueSourceUpload({
        sourceId,
        userId: identity.user_id,
        serviceAccountId: identity.service_account_id,
        apiKeyId: identity.api_key_id,
        userSecurityVersion: identity.user_security_version,
        serviceAccountSecurityVersion:
          identity.service_account_security_version,
        size: source.size,
        sha256: source.sha256,
        nonce,
      });
    return {
      sourceId,
      uploadRequired: true,
      uploadTicket,
      uploadUrl: this.sourceUploadUrl(sourceId),
      expiresAt,
    };
  }
  private async issueExisting(jobId: string) {
    const row = this.deps.database.jobs.getVisible(jobId);
    if (row === undefined)
      throw new AppError(
        "JOB_NOT_FOUND",
        "Idempotent job no longer exists",
        404,
      );
    if (row.status !== "reserved")
      throw new AppError(
        "IDEMPOTENT_RESOURCE_STATE",
        "Original Render upload is no longer pending",
        409,
      );
    const identity = this.deps.database.apiKeys.renderJobIdentity(
      row.api_key_id,
      nowIso(),
    );
    if (
      identity === undefined ||
      identity.service_account_id !== row.service_account_id ||
      identity.user_id !== row.user_id
    )
      throw new AppError(
        "RENDER_TARGET_UNAVAILABLE",
        "The render target is no longer available",
        409,
      );
    const nonceRecord = this.deps.database.security.latestUsableNonceRecord(
      jobId,
      nowIso(),
    );
    if (nonceRecord === undefined)
      throw new AppError(
        "IDEMPOTENT_RESOURCE_GONE",
        "Original Render upload reservation has expired",
        410,
      );
    const { nonce, expires_at: expiresAt } = nonceRecord;
    const subject = {
        jobId,
        userId: identity.user_id,
        serviceAccountId: identity.service_account_id,
        apiKeyId: identity.api_key_id,
        userSecurityVersion: identity.user_security_version,
        serviceAccountSecurityVersion:
          identity.service_account_security_version,
      },
      config = this.renderTicketConfig(),
      [uploadTicket, jobTicket] = await Promise.all([
        config.tickets.issueUpload({
          ...subject,
          size: row.source_size,
          sha256: row.source_sha256,
          nonce,
        }),
        config.tickets.issueJob(subject, "render:create"),
      ]);
    return {
      jobId,
      uploadTicket,
      jobTicket,
      uploadUrl: this.uploadUrl(jobId),
      expiresAt,
    };
  }
  private async issueExistingSourceJob(jobId: string) {
    const row = this.deps.database.jobs.getVisible(jobId);
    if (row === undefined)
      throw new AppError(
        "JOB_NOT_FOUND",
        "Idempotent job no longer exists",
        404,
      );
    const identity = this.deps.database.apiKeys.renderJobIdentity(
      row.api_key_id,
      nowIso(),
    );
    if (
      identity === undefined ||
      identity.user_id !== row.user_id ||
      identity.service_account_id !== row.service_account_id
    )
      throw new AppError(
        "RENDER_TARGET_UNAVAILABLE",
        "The render target is no longer available",
        409,
      );
    return {
      jobId,
      jobTicket: await this.renderTicketConfig().tickets.issueJob(
        {
          jobId,
          userId: identity.user_id,
          serviceAccountId: identity.service_account_id,
          apiKeyId: identity.api_key_id,
          userSecurityVersion: identity.user_security_version,
          serviceAccountSecurityVersion:
            identity.service_account_security_version,
        },
        "render:create",
      ),
      ...(row.project_revision_id === null
        ? {}
        : { projectRevisionId: row.project_revision_id }),
      expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
    };
  }

  async issueAccessTicket(
    actor: AppActor,
    jobId: string,
  ): Promise<{ jobId: string; jobTicket: string; expiresAt: string }> {
    const row = this.deps.database.jobs.getVisible(jobId);
    if (row === undefined || row.user_id !== actor.userId)
      throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
    return this.issueAccessTicketForRow(actor, row);
  }

  async issueAdminAccessTicket(actor: AppActor, jobId: string) {
    const row = this.deps.database.jobs.getVisible(jobId);
    if (row === undefined)
      throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
    return this.issueAccessTicketForRow(actor, row);
  }

  private issueAccessTicketForRow(actor: AppActor, row: JobRow) {
    this.assertJobAccessAvailable(row);
    return this.issueAccessTicketForIdentity(
      actor,
      row.id,
      this.requireActiveJobIdentity(row, "render:read:own"),
    );
  }

  private assertJobAccessAvailable(row: JobRow): void {
    if (
      row.deletion_status !== "retained" ||
      ["deleted", "deleting", "expired"].includes(row.status)
    )
      throw new AppError("JOB_UNAVAILABLE", "Job is no longer available", 410);
    if (
      RETAINED.has(row.status) &&
      !this.deps.database.artifacts.hasKeptOutputs(row.id) &&
      Date.parse(
        retentionExpiresAt(
          this.deps,
          row,
          this.deps.database.outputStages.retentionStart(
            row.id,
            row.completed_at ?? row.updated_at,
          ),
        ),
      ) <= Date.now()
    )
      throw new AppError(
        "JOB_UNAVAILABLE",
        "Job artifact retention has expired",
        410,
      );
  }

  private requireActiveJobIdentity(
    row: JobRow,
    scope: "render:create" | "render:read:own",
    timestamp = nowIso(),
  ): RenderIdentityRow & { authScope: JobTicketAuthScope } {
    const identity = this.activeJobIdentity(row, scope, timestamp);
    if (identity) return identity;
    throw new AppError(
      "JOB_IDENTITY_REVOKED",
      "Job access is no longer authorized",
      403,
    );
  }

  private activeJobIdentity(
    row: JobRow | OwnedJobListRow,
    scope: "render:create" | "render:read:own",
    timestamp: string,
  ): (RenderIdentityRow & { authScope: JobTicketAuthScope }) | undefined {
    const identity = this.deps.database.apiKeys.activeJobIdentity(
      row.api_key_id,
      timestamp,
    );
    if (
      identity !== undefined &&
      identity.user_id === row.user_id &&
      identity.service_account_id === row.service_account_id
    ) {
      let scopes: unknown;
      try {
        scopes = JSON.parse(identity.scopes_json);
      } catch {
        return undefined;
      }
      if (Array.isArray(scopes)) {
        if (scopes.includes(scope) || scopes.includes("admin:*"))
          return { ...identity, authScope: scope };
        // Browser and Admin access to Jobs created for a create-only target.
        if (scope === "render:read:own" && scopes.includes("render:create"))
          return { ...identity, authScope: "render:create" };
        if (
          scopes.includes("oauth:mcp") &&
          this.deps.database.remoteMcp.principal(row.user_id)?.api_key_id ===
            identity.api_key_id
        )
          return { ...identity, authScope: "oauth:mcp" };
      }
    }
    return undefined;
  }

  private async issueAccessTicketForIdentity(
    actor: AppActor,
    jobId: string,
    identity: RenderIdentityRow & { authScope: JobTicketAuthScope },
    config = this.renderTicketConfig(),
  ) {
    const expiresAt = new Date(Date.now() + 1_800_000).toISOString();
    const jobTicket = await config.tickets.issueJob(
      {
        jobId,
        userId: identity.user_id,
        serviceAccountId: identity.service_account_id,
        apiKeyId: identity.api_key_id,
        userSecurityVersion: identity.user_security_version,
        serviceAccountSecurityVersion:
          identity.service_account_security_version,
      },
      identity.authScope,
    );
    this.deps.database.audit({
      actorType: actor.type,
      actorId: actor.id,
      action: "web.job_ticket.issued",
      targetType: "job",
      targetId: jobId,
      result: "success",
      metadata: { expiresAt },
    });
    return { jobId, jobTicket, expiresAt };
  }
}
