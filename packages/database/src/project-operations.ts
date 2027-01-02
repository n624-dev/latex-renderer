import { jobHistoryRetention } from "./artifact-availability.js";
import { maintenanceMode } from "./maintenance.js";
import {
  releaseDeletedProjectFonts,
  revisionFontIds,
  validateFontSelection,
} from "./font-selection.js";
import { relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  defaultRenderEngine,
  renderIdempotencyKeyPattern,
  type JobStatus,
  type AuthoringProfile,
  type RenderEngine,
  type RenderOutput,
  type JobStages,
  type ProjectFinalVersion,
  type ProjectFinalVersionUpdate,
} from "@latex-renderer/contracts";
import {
  AppError,
  encodePageCursor,
  newId,
  nowIso,
} from "@latex-renderer/shared";
import type { RendererDatabase } from "./index.js";
import type {
  ProjectRevisionRow,
  ProjectSummaryRow,
} from "./repositories/projects.js";
import type { RevisionJobSummary } from "./repositories/jobs.js";
import {
  draftOperationActor,
  findOperationRequest,
  operationRequest,
  recordOperationRequest,
} from "./operation-requests.js";
import { ProjectDocumentState } from "./project-document-state.js";
import { cleanupTerminalJobStatuses } from "./cleanup-backlog.js";
import {
  artifactStoragePath,
  type ArtifactRow,
} from "./repositories/artifacts.js";
import { verifyStorageFile } from "./storage-file.js";

export interface ProjectActor {
  userId: string;
  type: string;
  id: string;
  jobReader?:
    | { kind: "mcp"; serviceAccountId: string | null }
    | { kind: "api-key"; serviceAccountId: string; credentialOwnerId: string };
}

/** The saved-document policy shared by browser, API-key and OAuth callers. */
export class ProjectOperations {
  constructor(private readonly database: RendererDatabase) {}

  list(
    actor: ProjectActor,
    options: { cursor?: string | undefined; limit?: number | undefined } = {},
  ) {
    const page = this.database.projects.listOwnedPage(actor.userId, options);
    return {
      ...page,
      items: page.items.map((project) => this.listSummary(project)),
    };
  }

  get(
    actor: ProjectActor,
    id: string,
    options: { cursor?: string | undefined; limit?: number | undefined } = {},
  ) {
    const project = this.database.projects.getOwned(id, actor.userId);
    if (project === undefined)
      throw new AppError("PROJECT_NOT_FOUND", "Project does not exist", 404);
    const revisions = this.database.projects.revisionsPage(id, options),
      latestRevision = this.database.projects.latestRevision(id),
      revisionIds = [
        ...new Set([
          ...revisions.items.map((revision) => revision.id),
          ...(latestRevision === undefined ? [] : [latestRevision.id]),
        ]),
      ],
      jobsByRevision =
        this.database.jobs.listSummariesForRevisions(revisionIds),
      jobCounts = this.database.jobs.countForRevisions(revisionIds),
      stages = this.database.outputStages.publicStates(
        [...jobsByRevision.values()].flatMap((jobs) =>
          jobs.map((job) => job.id),
        ),
      );
    return {
      id: project.id,
      displayName: project.display_name,
      createdAt: project.created_at,
      updatedAt: project.updated_at,
      revisionCount: this.database.projects.revisionCount(id),
      latestRevision: latestRevision
        ? this.revisionSummary(
            actor,
            latestRevision,
            jobsByRevision.get(latestRevision.id) ?? [],
            jobCounts.get(latestRevision.id) ?? 0,
            stages,
          )
        : null,
      revisionsNextCursor: revisions.nextCursor,
      revisionsHasMore: revisions.hasMore,
      revisions: revisions.items.map((revision) =>
        this.revisionSummary(
          actor,
          revision,
          jobsByRevision.get(revision.id) ?? [],
          jobCounts.get(revision.id) ?? 0,
          stages,
        ),
      ),
    };
  }

  history(
    actor: ProjectActor,
    options: {
      cursor?: string | undefined;
      limit?: number | undefined;
      status?: JobStatus | undefined;
      retentionHours?: number | undefined;
    },
  ) {
    const page = this.database.jobs.listOwnedPage(actor.userId, {
      ...options,
      history: true,
    });
    const stages = this.database.outputStages.publicStates(
      page.items.filter((job) => !job.history_expired_at).map((job) => job.id),
    );
    return {
      ...page,
      items: page.items.map((job) => ({
        ...this.jobSummary(actor, job, stages),
        status: jobHistoryRetention(
          job,
          stages.get(job.id),
          options.retentionHours,
          Boolean(job.is_final || job.kept_reason),
        ).status,
        // Cleanup keeps the summary but retires details for every connection.
        ...(job.history_expired_at && { detailAccess: "expired" as const }),
        documentName: job.revision_display_name ?? job.entrypoint,
        projectId: job.project_id,
        projectName: job.project_name,
        revisionId: job.project_revision_id,
      })),
    };
  }

  jobs(
    actor: ProjectActor,
    projectId: string,
    revisionId: string,
    options: { cursor?: string | undefined; limit?: number | undefined } = {},
  ) {
    const project = this.database.projects.getOwned(projectId, actor.userId),
      revision = this.database.projects.revisionOwned(revisionId, actor.userId);
    if (project === undefined || revision?.project_id !== project.id)
      throw new AppError(
        "PROJECT_REVISION_NOT_FOUND",
        "Project revision does not exist",
        404,
      );
    const page = this.database.jobs.listForRevisionPage(revisionId, options);
    const stages = this.database.outputStages.publicStates(
      page.items.map((job) => job.id),
    );
    return {
      ...page,
      items: page.items.map((job) => this.jobSummary(actor, job, stages)),
    };
  }

  create(
    actor: ProjectActor,
    displayName: string,
    key?: string,
  ): { id: string } {
    if (key !== undefined && !renderIdempotencyKeyPattern.test(key))
      throw new AppError(
        "INVALID_IDEMPOTENCY_KEY",
        "Invalid Idempotency-Key",
        400,
      );
    const request = operationRequest("project.create", key, { displayName });
    const owner = draftOperationActor(actor);
    return this.database.transaction(() => {
      const timestamp = nowIso();
      const previous = findOperationRequest(
        this.database,
        owner,
        request,
        timestamp,
      );
      if (previous) {
        if (!this.database.projects.getOwned(previous, actor.userId))
          throw new AppError(
            "IDEMPOTENT_RESOURCE_GONE",
            "Project no longer exists",
            410,
          );
        return { id: previous };
      }
      this.assertWritable();
      const id = newId("project");
      this.database.projects.insert({
        id,
        ownerUserId: actor.userId,
        displayName,
        timestamp,
      });
      const mode = this.database.settings.defaultOutputMode(actor.userId);
      if (mode !== "final")
        this.database.settings.setProjectMode(id, mode, false, newId("policy"));
      this.database.audit({
        actorType: actor.type,
        actorId: actor.id,
        action: "project.created",
        targetType: "project",
        targetId: id,
        result: "success",
      });
      recordOperationRequest(this.database, owner, request, id, timestamp);
      return { id };
    });
  }

  rename(actor: ProjectActor, id: string, displayName: string): void {
    this.database.transaction(() => {
      this.assertWritable();
      if (
        this.database.projects.rename(
          id,
          actor.userId,
          displayName,
          nowIso(),
        ) !== 1
      )
        throw new AppError("PROJECT_NOT_FOUND", "Project does not exist", 404);
      this.database.audit({
        actorType: actor.type,
        actorId: actor.id,
        action: "project.renamed",
        targetType: "project",
        targetId: id,
        result: "success",
      });
    });
  }

  delete(actor: ProjectActor, id: string): void {
    this.database.transaction(() => {
      this.assertWritable();
      if (this.database.projects.softDelete(id, actor.userId, nowIso()) !== 1)
        throw new AppError("PROJECT_NOT_FOUND", "Project does not exist", 404);
      if (
        this.database.raw
          .prepare("SELECT 1 FROM project_final_versions WHERE project_id=?")
          .get(id)
      )
        throw new AppError(
          "PROJECT_HAS_FINAL_VERSION",
          "Clear the final version before deleting this Project",
          409,
        );
      if (
        this.database.raw
          .prepare("SELECT 1 FROM project_kept_jobs WHERE project_id=?")
          .get(id)
      )
        throw new AppError(
          "PROJECT_HAS_KEPT_OUTPUTS",
          "Review and apply release-all before deleting this Project",
          409,
        );
      this.database.drafts.delete(id);
      releaseDeletedProjectFonts(this.database.raw);
      new ProjectDocumentState(this.database).clearDeletedProjectContent(id);
      this.database.audit({
        actorType: actor.type,
        actorId: actor.id,
        action: "project.deleted",
        targetType: "project",
        targetId: id,
        result: "success",
        metadata: {
          lifecycle:
            "Project and Draft removed; Sources and Jobs retain their existing retention policy",
        },
      });
    });
  }

  finalVersion(actor: ProjectActor, projectId: string): ProjectFinalVersion {
    const rows = this.database.raw
      .prepare(
        `SELECT p.final_selection_revision,
      f.job_id,f.marked_at,j.project_revision_id,j.source_id,s.relative_path,s.type,s.size,s.sha256,s.storage_generation
      FROM projects p LEFT JOIN project_final_versions f ON f.project_id=p.id
      LEFT JOIN jobs j ON j.id=f.job_id
      LEFT JOIN project_final_version_artifacts s ON s.project_id=f.project_id
      WHERE p.id=? AND p.owner_user_id=? AND p.deleted_at IS NULL ORDER BY s.relative_path`,
      )
      .all(projectId, actor.userId) as unknown as (Pick<
      ArtifactRow,
      "type" | "size" | "sha256" | "storage_generation"
    > & {
      final_selection_revision: string | null;
      job_id: string | null;
      marked_at: string;
      project_revision_id: string;
      source_id: string;
      relative_path: string | null;
    })[];
    const first = rows[0];
    if (!first)
      throw new AppError("PROJECT_NOT_FOUND", "Project does not exist", 404);
    return {
      projectId,
      selectionRevision: first.final_selection_revision,
      finalVersion:
        first.job_id === null
          ? null
          : {
              revisionId: first.project_revision_id,
              jobId: first.job_id,
              sourceId: first.source_id,
              markedAt: first.marked_at,
              artifacts: rows.flatMap((row) =>
                row.relative_path === null
                  ? []
                  : [
                      {
                        relativePath: row.relative_path,
                        type: row.type,
                        size: row.size,
                        sha256: row.sha256,
                        generation: row.storage_generation ?? null,
                      },
                    ],
              ),
            },
    };
  }

  async updateFinalVersion(
    actor: ProjectActor,
    projectId: string,
    { expectedSelectionRevision, target }: ProjectFinalVersionUpdate,
    storageRoot: string | undefined,
    retentionHours = 24,
  ): Promise<ProjectFinalVersion> {
    this.assertWritable();
    const readSelection = () => {
      const current = this.finalVersion(actor, projectId);
      if (current.selectionRevision !== expectedSelectionRevision)
        throw new AppError(
          "FINAL_VERSION_CHANGED",
          "The Project's final version has changed",
          409,
        );
      return current;
    };
    const current = readSelection(),
      previous = current.finalVersion;
    if (
      previous?.jobId === target?.jobId &&
      previous?.revisionId === target?.revisionId
    )
      return current;

    const artifacts =
      target === null
        ? []
        : await this.verifyOutputs(
            actor,
            projectId,
            target,
            storageRoot,
            retentionHours,
          );

    return this.database.transaction(() => {
      this.assertWritable();
      readSelection();
      if (target !== null) {
        const candidates = this.finalVersionCandidates(
          actor,
          projectId,
          target,
          retentionHours,
        );
        if (!isDeepStrictEqual(candidates, artifacts))
          throw new AppError(
            "FINAL_VERSION_UNAVAILABLE",
            "A final output changed during verification",
            409,
          );
      }
      this.database.raw
        .prepare("DELETE FROM project_final_versions WHERE project_id=?")
        .run(projectId);
      if (target !== null) {
        this.database.raw
          .prepare(
            "INSERT INTO project_final_versions(project_id,job_id,marked_at) VALUES (?,?,?)",
          )
          .run(projectId, target.jobId, nowIso());
        const record = this.database.raw
          .prepare(`INSERT INTO project_final_version_artifacts
          (project_id,relative_path,artifact_id,type,size,sha256,storage_generation) VALUES (?,?,?,?,?,?,?)`);
        for (const artifact of artifacts)
          record.run(
            projectId,
            artifact.relative_path,
            artifact.id,
            artifact.type,
            artifact.size,
            artifact.sha256,
            artifact.storage_generation ?? null,
          );
        this.database.raw
          .prepare("UPDATE jobs SET was_project_final=1 WHERE id=?")
          .run(target.jobId);
      }
      this.database.raw
        .prepare("UPDATE projects SET final_selection_revision=? WHERE id=?")
        .run(newId("final"), projectId);
      this.database.audit({
        actorType: actor.type,
        actorId: actor.id,
        action: "project.final_version.updated",
        targetType: "project",
        targetId: projectId,
        result: "success",
        metadata: { previousJobId: previous?.jobId ?? null, target },
      });
      return this.finalVersion(actor, projectId);
    });
  }

  async verifyOutputs(
    actor: ProjectActor,
    projectId: string,
    target: NonNullable<ProjectFinalVersionUpdate["target"]>,
    storageRoot: string | undefined,
    retentionHours: number,
  ): Promise<ArtifactRow[]> {
    const artifacts = this.finalVersionCandidates(
      actor,
      projectId,
      target,
      retentionHours,
    );
    if (storageRoot === undefined)
      throw new AppError(
        "AUTHORING_UNAVAILABLE",
        "Artifact storage is unavailable",
        503,
      );
    const root = resolve(storageRoot);
    try {
      for (const artifact of artifacts) {
        const path = relative(root, artifactStoragePath(root, artifact));
        if (artifact.type === "svg_manifest") {
          const chunks: Buffer[] = [];
          await verifyStorageFile(
            root,
            path,
            artifact,
            "Project final output",
            (chunk) => {
              chunks.push(chunk);
            },
          );
          assertFinalSvgObjects(Buffer.concat(chunks), artifacts);
        } else {
          await verifyStorageFile(root, path, artifact, "Project final output");
        }
      }
    } catch {
      throw new AppError(
        "FINAL_VERSION_UNAVAILABLE",
        "A final output is incomplete, unavailable, or damaged in storage",
        409,
      );
    }
    return artifacts;
  }

  finalVersionCandidates(
    actor: ProjectActor,
    projectId: string,
    target: NonNullable<ProjectFinalVersionUpdate["target"]>,
    retentionHours: number,
  ): ArtifactRow[] {
    if (!this.database.settings.allowsProjectPinning(actor.userId))
      throw new AppError(
        "FORBIDDEN",
        "Long-term output retention is disabled",
        403,
      );
    const { revision, source } = this.revision(
      actor,
      projectId,
      target.revisionId,
    );
    const job = this.database.jobs.getVisible(target.jobId);
    if (!job || job.user_id !== actor.userId)
      throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
    if (
      job.project_revision_id !== revision.id ||
      job.source_id !== source.id ||
      job.source_sha256 !== source.sha256 ||
      job.entrypoint !== revision.entrypoint ||
      job.engine !== revision.engine
    )
      throw new AppError(
        "DELIVERY_TARGET_MISMATCH",
        "The Job does not match the requested saved Source and revision",
        409,
      );
    const artifacts = this.database.raw
      .prepare(
        `SELECT id,job_id,type,relative_path,size,sha256,created_at,storage_generation
      FROM project_final_output_candidates WHERE job_id=? ORDER BY relative_path`,
      )
      .all(job.id) as unknown as ArtifactRow[];
    if (
      !this.database.raw
        .prepare(
          `SELECT 1 FROM jobs WHERE id=? AND status IN (${cleanupTerminalJobStatuses})
      AND status<>'expired' AND lease_owner IS NULL
      AND NOT EXISTS (SELECT 1 FROM job_draft_inputs WHERE job_id=jobs.id)`,
        )
        .get(job.id) ||
      !artifacts.some(({ type }) => type === "pdf") ||
      !this.database.artifacts.getDownloadable(job.id, "result.pdf", {
        retentionHours,
      })
    )
      throw new AppError(
        "FINAL_VERSION_UNAVAILABLE",
        "Final versions require a finished Job with an unexpired published PDF",
        409,
      );
    const stages = this.database.outputStages.checkpoint(job.id);
    const hasPublishedSvg =
      stages?.svg_status === "succeeded" ||
      (stages === undefined &&
        job.status === "succeeded" &&
        this.database.jobs.outputs(job).includes("svg")) ||
      artifacts.some(({ type }) => type === "svg");
    if (
      hasPublishedSvg &&
      !artifacts.some(({ type }) => type === "svg_manifest")
    )
      throw new AppError(
        "FINAL_VERSION_UNAVAILABLE",
        "The published SVG manifest is unavailable",
        409,
      );
    return artifacts;
  }

  revision(actor: ProjectActor, projectId: string, revisionId: string) {
    const project = this.database.projects.getOwned(projectId, actor.userId),
      revision = this.database.projects.revisionOwned(revisionId, actor.userId);
    if (project === undefined || revision?.project_id !== project.id)
      throw new AppError(
        "PROJECT_REVISION_NOT_FOUND",
        "Project revision does not exist",
        404,
      );
    const source = this.database.sources.getOwnedReady(
      revision.source_id,
      actor.userId,
      nowIso(),
    );
    if (source === undefined)
      throw new AppError(
        "SOURCE_EXPIRED",
        "The original source is unavailable",
        410,
      );
    return { project, revision, source };
  }

  /** Caller holds the database write transaction; Job insertion can then be atomic. */
  attachRevisionInTransaction(
    actor: ProjectActor,
    input: {
      projectId: string;
      sourceId: string;
      entrypoint: string;
      displayName: string;
      originalFilename: string;
      outputs: readonly RenderOutput[];
      engine?: RenderEngine | undefined;
      authoringProfile?: AuthoringProfile | undefined;
      fontIds?: readonly string[] | undefined;
      parentRevisionId?: string | null | undefined;
    },
  ): ProjectRevisionRow {
    this.assertWritable();
    if (
      input.outputs.length < 1 ||
      input.outputs.length > 2 ||
      !input.outputs.includes("pdf") ||
      new Set(input.outputs).size !== input.outputs.length
    )
      throw new AppError("INVALID_OUTPUTS", "Render outputs are invalid", 400);
    const project = this.database.projects.getOwned(
      input.projectId,
      actor.userId,
    );
    if (project === undefined)
      throw new AppError("PROJECT_NOT_FOUND", "Project does not exist", 404);
    const source = this.database.sources.getOwnedReady(
      input.sourceId,
      actor.userId,
      nowIso(),
    );
    if (source === undefined)
      throw new AppError(
        "SOURCE_NOT_READY",
        "Source does not exist or is not ready",
        409,
      );
    if (!this.database.sources.paths(source).includes(input.entrypoint))
      throw new AppError(
        "ENTRYPOINT_MISSING",
        "Source does not contain the requested entrypoint",
        422,
      );
    const engine = input.engine ?? defaultRenderEngine;
    const parent = input.parentRevisionId;
    if (
      parent &&
      this.database.projects.revisionOwned(parent, actor.userId)?.project_id !==
        project.id
    )
      throw new AppError(
        "PROJECT_REVISION_NOT_FOUND",
        "Project revision does not exist",
        404,
      );
    const inherit = !!parent && input.fontIds === undefined;
    const fontIds =
      input.fontIds ?? (parent ? revisionFontIds(this.database, parent) : []);
    validateFontSelection(
      this.database,
      actor.userId,
      engine,
      fontIds,
      inherit,
    );
    let revision = this.database.projects.revisionForSource(
      input.projectId,
      input.sourceId,
      input.entrypoint,
      engine,
      input.outputs,
      input.authoringProfile,
      fontIds,
    );
    if (revision === undefined) {
      revision = this.database.projects.insertRevision({
        id: newId("revision"),
        projectId: input.projectId,
        sourceId: input.sourceId,
        displayName: input.displayName,
        originalFilename: input.originalFilename,
        entrypoint: input.entrypoint,
        engine,
        outputs: input.outputs,
        authoringProfile: input.authoringProfile,
        fontIds,
        timestamp: nowIso(),
      });
      for (const id of fontIds)
        this.database.raw
          .prepare(
            "INSERT INTO revision_fonts(revision_id,font_id) VALUES (?,?)",
          )
          .run(revision.id, id);
      this.database.audit({
        actorType: actor.type,
        actorId: actor.id,
        action: "project.revision_created",
        targetType: "project_revision",
        targetId: revision.id,
        result: "success",
        metadata: {
          projectId: input.projectId,
          sourceId: input.sourceId,
          fontIds,
        },
      });
    }
    this.database.projects.touch(project.id, nowIso());
    return revision;
  }

  attachRevision(
    actor: ProjectActor,
    input: {
      projectId: string;
      sourceId: string;
      entrypoint: string;
      displayName: string;
      originalFilename: string;
      outputs: readonly RenderOutput[];
      engine?: RenderEngine | undefined;
      fontIds?: readonly string[] | undefined;
    },
  ) {
    return this.database.transaction(() =>
      this.attachRevisionInTransaction(actor, input),
    );
  }

  renderOutputs(revision: Pick<ProjectRevisionRow, "outputs_json">) {
    return this.database.projects.renderOutputs(revision);
  }

  private assertWritable(): void {
    const mode = maintenanceMode(this.database);
    if (mode !== "normal" && mode !== "reject-new-jobs")
      throw new AppError(
        "MAINTENANCE",
        "Saved Projects cannot be changed during maintenance",
        503,
      );
  }

  private listSummary(project: ProjectSummaryRow) {
    return {
      id: project.id,
      displayName: project.display_name,
      createdAt: project.created_at,
      updatedAt: project.updated_at,
      revisionCount: project.revision_count,
      latestRevision:
        project.latest_revision_id === null
          ? null
          : {
              id: project.latest_revision_id,
              revisionNumber: project.latest_revision_number,
              displayName: project.latest_revision_display_name,
              originalFilename: project.latest_revision_original_filename,
              entrypoint: project.latest_revision_entrypoint,
              engine: project.latest_revision_engine ?? defaultRenderEngine,
              createdAt: project.latest_revision_created_at,
            },
    };
  }

  private revisionSummary(
    actor: ProjectActor,
    revision: ProjectRevisionRow,
    jobs: RevisionJobSummary[],
    jobCount: number,
    stages: ReadonlyMap<string, JobStages>,
  ) {
    const lastJob = jobs.at(-1);
    return {
      id: revision.id,
      revisionNumber: revision.revision_number,
      sourceId: revision.source_id,
      displayName: revision.display_name,
      originalFilename: revision.original_filename,
      entrypoint: revision.entrypoint,
      engine: revision.engine,
      fontIds: revisionFontIds(this.database, revision.id),
      outputs: this.database.projects.renderOutputs(revision),
      ...(revision.authoring_profile && {
        authoringProfile: revision.authoring_profile,
      }),
      createdAt: revision.created_at,
      jobs: jobs.map((job) => this.jobSummary(actor, job, stages)),
      jobCount,
      jobsHasMore: jobCount > jobs.length,
      jobsNextCursor:
        jobCount > jobs.length && lastJob !== undefined
          ? encodePageCursor({ createdAt: lastJob.created_at, id: lastJob.id })
          : null,
    };
  }

  private jobSummary(
    actor: ProjectActor,
    job: RevisionJobSummary,
    stages: ReadonlyMap<string, JobStages>,
  ) {
    const reader = actor.jobReader;
    const canReadDetails =
      actor.userId === job.user_id &&
      (reader === undefined ||
        (reader.serviceAccountId === job.service_account_id &&
          (reader.kind === "mcp" ||
            reader.credentialOwnerId === job.credential_owner_id)));
    return {
      id: job.id,
      status: job.status,
      createdAt: job.created_at,
      updatedAt: job.updated_at,
      retryOfJobId: job.retry_of_job_id,
      errorCode: job.error_code,
      outputs: this.database.jobs.outputs(job),
      engine: job.engine,
      runtimeDigest: job.runtime_digest,
      detailAccess: canReadDetails
        ? ("available" as const)
        : ("different_connection" as const),
      ...(stages.has(job.id) ? { stages: stages.get(job.id) } : {}),
    };
  }
}

function assertFinalSvgObjects(
  contents: Buffer,
  artifacts: readonly ArtifactRow[],
): void {
  const manifest = JSON.parse(contents.toString("utf8")) as {
    objects?: unknown;
  } | null;
  const paths = new Set(
    artifacts
      .filter(({ type }) => type === "svg")
      .map(({ relative_path }) => relative_path),
  );
  if (
    !Array.isArray(manifest?.objects) ||
    !manifest.objects.every(
      (object: unknown) =>
        typeof object === "object" &&
        object !== null &&
        "artifact" in object &&
        typeof object.artifact === "string" &&
        paths.delete(object.artifact),
    ) ||
    paths.size !== 0
  )
    throw new Error(
      "The SVG manifest does not match the published SVG objects",
    );
}
