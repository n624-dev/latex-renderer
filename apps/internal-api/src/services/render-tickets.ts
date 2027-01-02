import { createHash, randomBytes } from "node:crypto";
import type { AuthenticatedServiceAccount } from "@latex-renderer/auth";
import {
  defaultRenderEngine,
  renderFontReceiptPreference,
  type RenderFontReceipt,
  type RenderEngine,
  type RenderOutput,
} from "@latex-renderer/contracts";
import { AppError, nowIso } from "@latex-renderer/shared";
import {
  registerReadyRender,
  pinnedFontIds,
  revisionFontIds,
  registerReservedRender,
  requireReadyRenderSource,
  canRenderDraftPreview,
  ProjectDraftOperations,
  SvgRetryOperations,
  type JobRow,
} from "@latex-renderer/database";
import {
  retryRenderJob,
  renderJobManifest,
  summarizeRenderJob,
} from "@latex-renderer/renderer-core";
import { validateEntrypointPath } from "@latex-renderer/zip-validation";
import type { InternalApiDependencies } from "../types.js";

export class RenderTicketsService {
  constructor(private readonly deps: InternalApiDependencies) {}
  async createDraftPreview(
    actor: AuthenticatedServiceAccount,
    projectId: string,
    version: number,
    idempotencyKey?: string,
  ) {
    const { database, sourceLimits, storageRoot } = this.deps;
    if (storageRoot === undefined)
      throw new AppError(
        "AUTHORING_UNAVAILABLE",
        "Authoring operations are unavailable",
        503,
      );
    const drafts = new ProjectDraftOperations(
      database,
      sourceLimits?.maxFileCount,
      sourceLimits?.maxZipEntries,
    );
    return Promise.resolve(
      drafts.queuePreview(
        {
          userId: actor.userId,
          type: "service_account",
          id: actor.serviceAccountId,
          jobReader: {
            kind: "api-key",
            serviceAccountId: actor.serviceAccountId,
            credentialOwnerId:
              database.apiKeys.jobOwnerId(actor.apiKeyId) ?? actor.apiKeyId,
          },
        },
        projectId,
        version,
        {
          apiKeyId: actor.apiKeyId,
          serviceAccountId: actor.serviceAccountId,
          runtime: process.env.RENDERER_IMAGE ?? null,
          retentionHours: this.deps.artifactRetentionHours,
          ...this.deps,
          idempotencyKey,
        },
      ),
    );
  }
  async create(
    actor: AuthenticatedServiceAccount,
    input:
      | { retrySvgJobId: string }
      | {
          size: number;
          sha256: string;
          outputs?: RenderOutput[];
          engine?: RenderEngine | undefined;
        }
      | {
          sourceId: string;
          entrypoint?: string | undefined;
          fontIds?: readonly string[] | undefined;
          outputs?: RenderOutput[];
          engine?: RenderEngine | undefined;
          project?: { projectId: string; revisionId: string };
        },
    idempotencyKey: string,
  ) {
    if ("retrySvgJobId" in input) {
      // Reject before retry() can requeue stages or record idempotency.
      this.requireOwnedJob(actor, input.retrySvgJobId);
      const result = new SvgRetryOperations(this.deps.database, {
        ...this.deps,
        runtimeImage: process.env.RENDERER_IMAGE,
      }).retry(
        {
          userId: actor.userId,
          type: "service_account",
          id: actor.serviceAccountId,
          serviceAccountId: actor.serviceAccountId,
        },
        input.retrySvgJobId,
        idempotencyKey,
      );
      return {
        status: result.reused ? (200 as const) : (202 as const),
        value: {
          ...(await this.issueAccess(actor, result.id, "render:create")),
          job: this.summarize(this.requireOwnedJob(actor, result.id)),
        },
      };
    }
    if ("sourceId" in input)
      return this.createFromSource(actor, input, idempotencyKey);
    return this.createLegacy(actor, input, idempotencyKey);
  }
  retry(
    actor: AuthenticatedServiceAccount,
    jobId: string,
    idempotencyKey?: string,
  ) {
    this.requireOwnedJob(actor, jobId, true);
    const row = retryRenderJob(
      this.deps.database,
      {
        type: "service_account",
        id: actor.serviceAccountId,
        userId: actor.userId,
      },
      jobId,
      idempotencyKey,
      {
        readJob: (id) => this.requireOwnedJob(actor, id, id === jobId),
        limits: this.deps,
      },
    );
    return { job: this.summarize(row) };
  }

  fontReceipt(
    actor: AuthenticatedServiceAccount,
    jobId: string,
    prefer: string | undefined,
  ): { fontReceipt?: RenderFontReceipt } {
    if (
      prefer !== renderFontReceiptPreference ||
      !actor.scopes.includes("render:read:own")
    )
      return {};
    let job: JobRow;
    try {
      job = this.requireOwnedJob(actor, jobId);
    } catch {
      // Admission has committed. Never disclose evidence without confirmed ownership.
      return {};
    }
    const {
      database,
      artifactRetentionHours,
      publicOrigin,
      rendererPublicUrl,
    } = this.deps;
    try {
      const pinned = renderJobManifest(
        database,
        job,
        artifactRetentionHours ?? 24,
        publicOrigin ?? rendererPublicUrl,
        { extendedEvidence: false, includeFonts: true },
      ).fontEvidence?.pinned;
      if (pinned?.status === "recorded")
        return {
          fontReceipt: {
            status: "recorded",
            items: pinned.items.map(({ id, version }) => ({ id, version })),
          },
        };
      // The manifest also suppresses hidden or inconsistent pins. Only check
      // for their presence, never return IDs from the unfiltered selection.
      if (
        pinned?.status === "not_recorded" &&
        !pinnedFontIds(database, job.id).length &&
        (!job.project_revision_id ||
          !revisionFontIds(database, job.project_revision_id).length)
      )
        return { fontReceipt: { status: "not_recorded", items: [] } };
    } catch {
      // A failed evidence read must not turn a successful admission into an error.
    }
    return { fontReceipt: { status: "unavailable", items: [] } };
  }

  private summarize(row: JobRow) {
    return summarizeRenderJob(
      this.deps.database,
      row,
      this.deps.artifactRetentionHours ?? 24,
      this.deps.publicOrigin ?? this.deps.rendererPublicUrl,
    );
  }

  private async createLegacy(
    actor: AuthenticatedServiceAccount,
    input: {
      size: number;
      sha256: string;
      outputs?: RenderOutput[];
      engine?: RenderEngine | undefined;
    },
    idempotencyKey: string,
  ) {
    const engine = input.engine ?? defaultRenderEngine,
      outputs: RenderOutput[] = input.outputs ?? ["pdf"],
      normalized = outputs.includes("svg")
        ? { size: input.size, sha256: input.sha256, outputs }
        : { size: input.size, sha256: input.sha256 },
      requestHash = createHash("sha256")
        .update(
          JSON.stringify({
            ...normalized,
            ...(engine === defaultRenderEngine ? {} : { engine }),
          }),
        )
        .digest("hex"),
      keyHash = createHash("sha256").update(idempotencyKey).digest("hex"),
      existing = this.deps.database.security.idempotency(
        "service_account",
        actor.serviceAccountId,
        "render.create",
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
          "Original request is still incomplete",
          409,
        );
      return {
        status: 200 as const,
        value: await this.issueExisting(actor, existing.resource_id),
      };
    }
    const jobId = `job_${randomBytes(16).toString("hex")}`,
      sourceId = `source_${randomBytes(16).toString("hex")}`,
      nonce = randomBytes(24).toString("base64url"),
      subject = toSubject(actor, jobId),
      [uploadTicket, jobTicket] = await Promise.all([
        this.deps.tickets.issueUpload({
          ...subject,
          size: input.size,
          sha256: input.sha256,
          nonce,
        }),
        this.deps.tickets.issueJob(subject, "render:create"),
      ]),
      timestamp = nowIso(),
      expiresAt = new Date(Date.now() + 600_000).toISOString();
    try {
      this.deps.database.transaction(() => {
        registerReservedRender(this.deps.database, this.deps, {
          ...subject,
          id: jobId,
          actor: { type: "service_account", id: actor.serviceAccountId },
          operation: "render.create",
          sourceId,
          sourceSize: input.size,
          sourceSha256: input.sha256,
          outputs,
          engine,
          nonce,
          keyHash,
          requestHash,
          timestamp,
          expiresAt,
        });
      });
    } catch (error) {
      const raced = this.deps.database.security.idempotency(
        "service_account",
        actor.serviceAccountId,
        "render.create",
        keyHash,
        nowIso(),
      );
      if (raced?.resource_id && raced.request_hash === requestHash)
        return {
          status: 200 as const,
          value: await this.issueExisting(actor, raced.resource_id),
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
  replaySource(
    actor: AuthenticatedServiceAccount,
    input: { size: number; sha256: string },
    idempotencyKey: string,
  ) {
    const existing = this.deps.database.security.idempotency(
      "service_account",
      actor.serviceAccountId,
      "render.create",
      createHash("sha256").update(idempotencyKey).digest("hex"),
      nowIso(),
    );
    if (existing === undefined) return undefined;
    if (existing.resource_id === null)
      throw new AppError(
        "IDEMPOTENCY_INCOMPLETE",
        "Original request is still incomplete",
        409,
      );
    const job = this.requireOwnedJob(actor, existing.resource_id);
    if (
      job.source_id === null ||
      job.source_size !== input.size ||
      job.source_sha256 !== input.sha256
    )
      throw new AppError(
        "IDEMPOTENCY_CONFLICT",
        "Idempotency-Key was reused with a different request",
        409,
      );
    // The job pins the source ID for its full replay window, even after the
    // source reservation key expires or the source is no longer reusable.
    return {
      sourceId: job.source_id,
      uploadRequired: false,
      expiresAt: existing.expires_at,
    };
  }

  private async createFromSource(
    actor: AuthenticatedServiceAccount,
    input: {
      sourceId: string;
      entrypoint?: string | undefined;
      fontIds?: readonly string[] | undefined;
      outputs?: RenderOutput[];
      engine?: RenderEngine | undefined;
      project?: { projectId: string; revisionId: string };
    },
    idempotencyKey: string,
  ) {
    const entrypoint = validateEntrypointPath(input.entrypoint ?? "main.tex"),
      engine = input.engine ?? defaultRenderEngine,
      outputs: RenderOutput[] = input.outputs ?? ["pdf"],
      normalized = outputs.includes("svg")
        ? {
            sourceId: input.sourceId,
            entrypoint,
            outputs,
            project: input.project,
          }
        : { sourceId: input.sourceId, entrypoint, project: input.project };
    const requestHash = createHash("sha256")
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
      keyHash = createHash("sha256").update(idempotencyKey).digest("hex"),
      existing = this.deps.database.security.idempotency(
        "service_account",
        actor.serviceAccountId,
        "render.create",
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
          "Original request is still incomplete",
          409,
        );
      return {
        status: 200 as const,
        value: await this.issueAccess(
          actor,
          existing.resource_id,
          "render:create",
        ),
      };
    }
    requireReadyRenderSource(this.deps.database, {
      ...actor,
      sourceId: input.sourceId,
      entrypoint,
      timestamp: nowIso(),
    });
    const jobId = `job_${randomBytes(16).toString("hex")}`,
      timestamp = nowIso(),
      jobTicket = await this.deps.tickets.issueJob(
        toSubject(actor, jobId),
        "render:create",
      );
    try {
      this.deps.database.transaction(() => {
        registerReadyRender(this.deps.database, this.deps, {
          ...toSubject(actor, jobId),
          id: jobId,
          actor: {
            type: "service_account",
            id: actor.serviceAccountId,
            userId: actor.userId,
          },
          action: "render.queued",
          fontIds: input.fontIds,
          sourceId: input.sourceId,
          entrypoint,
          outputs,
          engine,
          project: input.project,
          timestamp,
        });
        this.deps.database.security.insertIdempotency({
          actorType: "service_account",
          actorId: actor.serviceAccountId,
          operation: "render.create",
          keyHash,
          requestHash,
          resourceId: jobId,
          responseCode: 201,
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          createdAt: timestamp,
        });
      });
    } catch (caught) {
      const raced = this.deps.database.security.idempotency(
        "service_account",
        actor.serviceAccountId,
        "render.create",
        keyHash,
        nowIso(),
      );
      if (raced?.resource_id && raced.request_hash === requestHash)
        return {
          status: 200 as const,
          value: await this.issueAccess(
            actor,
            raced.resource_id,
            "render:create",
          ),
        };
      throw caught;
    }
    return {
      status: 201 as const,
      value: {
        jobId,
        jobTicket,
        expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
      },
    };
  }
  private async issueAccess(
    actor: AuthenticatedServiceAccount,
    jobId: string,
    authScope: "render:create" | "render:read:own",
  ) {
    this.requireOwnedJob(actor, jobId);
    return {
      jobId,
      jobTicket: await this.deps.tickets.issueJob(
        toSubject(actor, jobId),
        authScope,
      ),
      expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
    };
  }
  async renewForApiKey(actor: AuthenticatedServiceAccount, jobId: string) {
    if (actor.keyKind !== "render")
      throw new AppError(
        "INSUFFICIENT_SCOPE",
        "A rendering API key is required",
        403,
      );
    if (
      canRenderDraftPreview(actor) &&
      this.deps.database.drafts.isOwnedProjectPreview(jobId, actor.userId)
    ) {
      return {
        jobId,
        jobTicket: await this.deps.tickets.issueDraftPreview(
          toSubject(actor, jobId),
        ),
        expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
      };
    }
    if (
      !actor.scopes.includes("render:read:own") &&
      !actor.scopes.includes("admin:*")
    )
      throw new AppError(
        "INSUFFICIENT_SCOPE",
        "API key lacks the required scope",
        403,
      );
    return this.issueAccess(actor, jobId, "render:read:own");
  }
  requireOwnedJob(
    actor: AuthenticatedServiceAccount,
    jobId: string,
    forWholeRetry = false,
  ) {
    const row = this.deps.database.jobs.getOwned(
      jobId,
      actor.userId,
      actor.serviceAccountId,
      forWholeRetry,
    );
    if (
      row === undefined ||
      !this.deps.database.apiKeys.matchesJobOwner(
        row.api_key_id,
        actor.apiKeyId,
      )
    )
      throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
    return row;
  }
  private async issueExisting(
    actor: AuthenticatedServiceAccount,
    jobId: string,
  ) {
    const row = this.requireOwnedJob(actor, jobId);
    if (row.status !== "reserved")
      throw new AppError(
        "IDEMPOTENT_RESOURCE_STATE",
        "Original Render upload is no longer pending",
        409,
      );
    const timestamp = nowIso(),
      nonceRecord = this.deps.database.security.latestUsableNonceRecord(
        jobId,
        timestamp,
      );
    if (nonceRecord === undefined)
      throw new AppError(
        "IDEMPOTENT_RESOURCE_GONE",
        "Original Render upload reservation has expired",
        410,
      );
    const { nonce, expires_at: expiresAt } = nonceRecord;
    const subject = toSubject(actor, jobId);
    return {
      jobId,
      uploadTicket: await this.deps.tickets.issueUpload({
        ...subject,
        size: row.source_size,
        sha256: row.source_sha256,
        nonce,
      }),
      jobTicket: await this.deps.tickets.issueJob(subject, "render:create"),
      uploadUrl: this.uploadUrl(jobId),
      expiresAt,
    };
  }
  private uploadUrl(jobId: string): string {
    return new URL(
      `/api/v1/jobs/${jobId}/source`,
      this.deps.rendererPublicUrl,
    ).toString();
  }
}
function toSubject(actor: AuthenticatedServiceAccount, jobId: string) {
  return {
    jobId,
    userId: actor.userId,
    serviceAccountId: actor.serviceAccountId,
    apiKeyId: actor.apiKeyId,
    userSecurityVersion: actor.userSecurityVersion,
    serviceAccountSecurityVersion: actor.serviceAccountSecurityVersion,
  };
}
