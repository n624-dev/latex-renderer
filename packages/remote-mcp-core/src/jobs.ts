import {
  ProjectDraftOperations,
  ProjectOperations,
  SvgRetryOperations,
  assertNewJobsAccepted,
  assertRenderEntrypoint,
  registerReadyRender,
  type JobRow,
  type RenderRegistrationLimits,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  AppError,
  newId,
  nowIso,
  sha256Hex,
  type ResourceLimits,
} from "@latex-renderer/shared";
import { validateEntrypointPath } from "@latex-renderer/zip-validation";
import {
  defaultRenderEngine,
  renderOutputsSchema,
  type RenderEngine,
  type RenderReproducibility,
} from "@latex-renderer/contracts";
import {
  operationRequest,
  retryRenderJob,
  summarizeRenderJob,
  type OperationRequest,
  type RenderJobSummary as RemoteJobSummary,
  type RendererSourceStore,
} from "@latex-renderer/renderer-core";
import { requireScope, type RemoteMcpIdentity } from "./oauth.js";
import {
  assertOwnedJob,
  assertReadableJob,
  ensurePrincipal,
} from "./job-access.js";
import {
  findRemoteOperationRequest,
  projectActor,
  recordRemoteOperationRequest,
} from "./operation-policy.js";
import type { RemoteSourceIngest } from "./source-ingest.js";

export type RenderInput = {
  fontIds?: readonly string[] | undefined;
  entrypoint?: string | undefined;
  outputs?: Array<"pdf" | "svg"> | undefined;
  engine?: RenderEngine | undefined;
  reproducibility?: RenderReproducibility | undefined;
} & (
  | { inlineSource: string }
  | { sourceRef: string }
  | { sourceId: string; project?: { projectId: string; revisionId: string } }
);

export class RemoteJobs {
  constructor(
    private readonly database: RendererDatabase,
    private readonly sourceStore: RendererSourceStore,
    private readonly sources: RemoteSourceIngest,
    private readonly registrationLimits: RenderRegistrationLimits,
    private readonly resourceLimits: Readonly<ResourceLimits>,
    private readonly artifactRetentionHours: number,
    private readonly publicOrigin: string,
  ) {}

  async renderProjectRevision(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string,
    outputs?: Array<"pdf" | "svg">,
    idempotencyKey?: string,
    reproducibility?: RenderReproducibility,
  ) {
    requireScope(identity.scopes, "mcp:render");
    const request = operationRequest(
      "remote_mcp.render_project_revision",
      idempotencyKey,
      {
        projectId,
        revisionId,
        outputs,
        reproducibility,
      },
    );
    const replay = this.findRenderRequest(identity.userId, request, nowIso());
    if (replay) return this.summarize(replay);
    const projects = new ProjectOperations(this.database),
      selected = projects.revision(
        projectActor(identity),
        projectId,
        revisionId,
      );
    return this.queueRender(
      identity,
      {
        sourceId: selected.revision.source_id,
        entrypoint: selected.revision.entrypoint,
        outputs: outputs ?? projects.renderOutputs(selected.revision),
        engine: selected.revision.engine,
        reproducibility,
        project: { projectId, revisionId },
      },
      request,
    );
  }

  async createRender(
    identity: RemoteMcpIdentity,
    input: RenderInput,
    idempotencyKey?: string,
  ): Promise<RemoteJobSummary> {
    requireScope(identity.scopes, "mcp:render");
    const request = operationRequest(
      "remote_mcp.create_render",
      idempotencyKey,
      {
        ...("inlineSource" in input
          ? { inlineSourceHash: sha256Hex(input.inlineSource) }
          : "sourceRef" in input
            ? { sourceRef: input.sourceRef }
            : { sourceId: input.sourceId, project: input.project }),
        entrypoint: input.entrypoint,
        outputs: input.outputs,
        engine: input.engine,
        fontIds: input.fontIds?.length ? [...input.fontIds].sort() : undefined,
        reproducibility: input.reproducibility,
      },
    );
    return this.queueRender(identity, input, request);
  }

  private async queueRender(
    identity: RemoteMcpIdentity,
    input: RenderInput,
    request: OperationRequest | undefined,
  ): Promise<RemoteJobSummary> {
    const replay = this.findRenderRequest(identity.userId, request, nowIso());
    if (replay) return this.summarize(replay);
    assertNewJobsAccepted(this.database);
    const entrypoint = validateEntrypointPath(input.entrypoint ?? "main.tex"),
      outputs = normalizeRenderOutputs(input.outputs),
      engine = input.engine ?? defaultRenderEngine,
      dateProfile = input.reproducibility,
      fixedEpoch =
        dateProfile?.mode === "fixed"
          ? Math.floor(Date.parse(dateProfile.date) / 1000)
          : null;
    if (dateProfile && engine !== "lualatex")
      throw new AppError(
        "DATE_PROFILE_UNSUPPORTED",
        "The date profile requires LuaLaTeX",
        422,
      );
    if (
      fixedEpoch !== null &&
      (!Number.isSafeInteger(fixedEpoch) || fixedEpoch < 0)
    )
      throw new AppError(
        "DATE_PROFILE_INVALID",
        "Use a valid UTC date on or after the Unix epoch",
        422,
      );
    const principal = ensurePrincipal(this.database, identity.userId),
      source =
        "sourceRef" in input
          ? this.sources.resolveSourceRef(identity.userId, input.sourceRef)
          : "sourceId" in input
            ? this.sourceStore.resolveOwnedSource(
                identity.userId,
                input.sourceId,
              )
            : await this.sources.createInlineSource(
                identity.userId,
                input.inlineSource,
                entrypoint,
                this.registrationLimits.maxOutputBytes,
              );
    assertRenderEntrypoint(this.database, source, entrypoint);
    const acceptedId = this.database.transaction(() => {
      const timestamp = nowIso();
      const replay = this.findRenderRequest(
        identity.userId,
        request,
        timestamp,
      );
      if (replay) return replay.id;
      const jobId = newId("job");
      registerReadyRender(this.database, this.registrationLimits, {
        id: jobId,
        userId: identity.userId,
        serviceAccountId: principal.service_account_id,
        apiKeyId: principal.api_key_id,
        actor: projectActor(identity),
        action: "remote_mcp.render.queued",
        sourceId: source.id,
        entrypoint,
        outputs,
        engine,
        fontIds: input.fontIds,
        project: "project" in input ? input.project : undefined,
        timestamp,
      });
      if (dateProfile)
        this.database.jobs.setReproducibility(
          jobId,
          dateProfile.mode,
          fixedEpoch ?? Math.floor(Date.parse(timestamp) / 1000),
        );
      recordRemoteOperationRequest(
        this.database,
        identity.userId,
        request,
        jobId,
        timestamp,
      );
      return jobId;
    });
    const created = this.database.jobs.get(acceptedId);
    if (created === undefined)
      throw new AppError("JOB_CREATE_FAILED", "Render job was not created");
    return this.summarize(created);
  }

  retryRender(
    identity: RemoteMcpIdentity,
    jobId: string,
    idempotencyKey?: string,
  ): RemoteJobSummary {
    requireScope(identity.scopes, "mcp:render");
    return this.summarize(
      retryRenderJob(
        this.database,
        projectActor(identity),
        jobId,
        idempotencyKey,
        {
          readJob: (id) =>
            assertOwnedJob(this.database, identity.userId, id, {
              provisionPrincipal: false,
              forWholeRetry: id === jobId,
            }),
          limits: this.registrationLimits,
        },
      ),
    );
  }

  private findRenderRequest(
    userId: string,
    request: OperationRequest | undefined,
    timestamp: string,
  ): JobRow | undefined {
    const jobId = findRemoteOperationRequest(
      this.database,
      userId,
      request,
      timestamp,
    );
    return jobId === undefined
      ? undefined
      : assertOwnedJob(this.database, userId, jobId, {
          provisionPrincipal: false,
        });
  }

  retrySvgRender(
    identity: RemoteMcpIdentity,
    jobId: string,
    idempotencyKey: string,
  ): RemoteJobSummary {
    requireScope(identity.scopes, "mcp:render");
    const previous = assertOwnedJob(this.database, identity.userId, jobId);
    new SvgRetryOperations(this.database, {
      ...this.registrationLimits,
      artifactRetentionHours: this.artifactRetentionHours,
      runtimeImage: process.env.RENDERER_IMAGE,
    }).retry(
      {
        userId: identity.userId,
        type: "oauth",
        id: identity.userId,
        serviceAccountId: previous.service_account_id,
      },
      jobId,
      idempotencyKey,
    );
    const row = this.database.jobs.get(jobId);
    if (!row) throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
    return this.summarize(row);
  }

  queueSharedDraftPreview(
    identity: RemoteMcpIdentity,
    projectId: string,
    version: number,
    idempotencyKey?: string,
  ) {
    requireScope(identity.scopes, "mcp:render");
    const actor = projectActor(identity);
    const principal = ensurePrincipal(this.database, actor.userId);
    return this.draftOperations().queuePreview(actor, projectId, version, {
      ...this.registrationLimits,
      apiKeyId: principal.api_key_id,
      serviceAccountId: principal.service_account_id,
      runtime: process.env.RENDERER_IMAGE ?? null,
      retentionHours: this.artifactRetentionHours,
      idempotencyKey,
    });
  }

  private draftOperations() {
    return new ProjectDraftOperations(
      this.database,
      this.resourceLimits.maxFileCount,
      this.resourceLimits.maxZipEntries,
    );
  }

  job(identity: RemoteMcpIdentity, jobId: string): RemoteJobSummary {
    requireScope(identity.scopes, "mcp:read");
    const row = assertReadableJob(this.database, identity.userId, jobId);
    const observedAt = nowIso();
    return { ...this.summarize(row), observedAt };
  }

  cancel(identity: RemoteMcpIdentity, jobId: string): RemoteJobSummary {
    requireScope(identity.scopes, "mcp:cancel");
    assertOwnedJob(this.database, identity.userId, jobId);
    this.database.transaction(() => {
      if (this.database.jobs.cancel(jobId, nowIso()) !== 1)
        throw new AppError("JOB_NOT_CANCELABLE", "Job is not cancelable", 409);
      this.database.audit({
        actorType: "oauth",
        actorId: identity.userId,
        action: "render.canceled",
        targetType: "job",
        targetId: jobId,
        result:
          this.database.jobs.get(jobId)?.status === "canceled"
            ? "success"
            : "requested",
      });
    });
    return this.job({ ...identity, scopes: ["mcp"] }, jobId);
  }

  delete(
    identity: RemoteMcpIdentity,
    jobId: string,
  ): { jobId: string; accepted: true } {
    requireScope(identity.scopes, "mcp:delete");
    assertOwnedJob(this.database, identity.userId, jobId);
    this.database.transaction(() => {
      const protection = this.database.jobs.deletionProtection(jobId);
      if (protection)
        throw new AppError(protection.code, protection.message, 409);
      if (this.database.jobs.markDeleting(jobId, nowIso()) !== 1)
        throw new AppError("JOB_NOT_DELETABLE", "Job is not deletable", 409);
      this.database.audit({
        actorType: "oauth",
        actorId: identity.userId,
        action: "render.deleted",
        targetType: "job",
        targetId: jobId,
        result: "requested",
      });
    });
    return { jobId, accepted: true };
  }

  private summarize(row: JobRow): RemoteJobSummary {
    return summarizeRenderJob(
      this.database,
      row,
      this.artifactRetentionHours,
      this.publicOrigin,
    );
  }
}

function normalizeRenderOutputs(
  value: Array<"pdf" | "svg"> | undefined,
): Array<"pdf" | "svg"> {
  const result = renderOutputsSchema.safeParse(value);
  if (!result.success)
    throw new AppError("INVALID_OUTPUTS", "Render outputs are invalid", 400);
  return result.data;
}
