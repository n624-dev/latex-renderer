import { withBackupSourceProtection } from "../../../deploy/scripts/backup-source-protection.mjs";
import {
  revisionFontIds,
  ProjectDocumentState,
  ProjectOperations,
  ProjectOutputRetention,
  ProjectStorage,
  type RendererDatabase,
  type RevisionHistoryRequest,
} from "@latex-renderer/database";
import { validateEntrypointPath } from "@latex-renderer/zip-validation";
import type {
  JobStatus,
  ProjectDocumentCondition,
  ProjectFinalVersionUpdate,
  ProjectRetentionUpdate,
  RenderEngine,
} from "@latex-renderer/contracts";
import type { SavedRevisionDiffInput } from "@latex-renderer/contracts/renderer-mcp-definitions";
import type {
  DraftChangeBatch,
  RendererDrafts,
  RendererSavedSources,
} from "@latex-renderer/renderer-core";
import { requireScope, type RemoteMcpIdentity } from "./oauth.js";
import { projectActor } from "./operation-policy.js";

export class RemoteProjects {
  constructor(
    private readonly database: RendererDatabase,
    private readonly draftFiles: RendererDrafts,
    private readonly savedSources: RendererSavedSources,
    private readonly maxUserStorageBytes: number,
    private readonly artifactRetentionHours: number,
    private readonly storageRoot: string,
  ) {}

  projectStorageUsage(
    identity: RemoteMcpIdentity,
    projectId: string,
    includeRetainedJobMetadataInTotals = false,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return new ProjectStorage(this.database).usage(
      projectActor(identity),
      projectId,
      this.maxUserStorageBytes,
      includeRetainedJobMetadataInTotals,
    );
  }

  protectSavedRevision(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string,
    value: boolean,
  ) {
    requireScope(identity.scopes, "mcp:render");
    return new ProjectStorage(this.database).protect(
      projectActor(identity),
      projectId,
      revisionId,
      value,
    );
  }

  projectOutputRetention(
    identity: RemoteMcpIdentity,
    projectId: string,
    cursor?: string,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return new ProjectOutputRetention(
      this.database,
      this.artifactRetentionHours,
    ).get(projectActor(identity), projectId, cursor);
  }

  updateProjectOutputRetention(
    identity: RemoteMcpIdentity,
    projectId: string,
    input: ProjectRetentionUpdate,
  ) {
    requireScope(identity.scopes, "mcp:delete");
    return new ProjectOutputRetention(
      this.database,
      this.artifactRetentionHours,
    ).update(projectActor(identity), projectId, input, this.storageRoot);
  }

  projectFinalVersion(identity: RemoteMcpIdentity, projectId: string) {
    requireScope(identity.scopes, "mcp:read");
    return new ProjectOperations(this.database).finalVersion(
      projectActor(identity),
      projectId,
    );
  }

  updateProjectFinalVersion(
    identity: RemoteMcpIdentity,
    projectId: string,
    update: ProjectFinalVersionUpdate,
  ) {
    requireScope(identity.scopes, "mcp:delete");
    return new ProjectOperations(this.database).updateFinalVersion(
      projectActor(identity),
      projectId,
      update,
      this.storageRoot,
      this.artifactRetentionHours,
    );
  }

  planRevisionCleanup(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionIds: string[],
  ) {
    requireScope(identity.scopes, "mcp:read");
    return new ProjectStorage(this.database).cleanupPlan(
      projectActor(identity),
      projectId,
      revisionIds,
    );
  }

  applyRevisionCleanup(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionIds: string[],
    planHash: string,
  ) {
    requireScope(identity.scopes, "mcp:delete");
    const storage = new ProjectStorage(this.database);
    const actor = projectActor(identity);
    return withBackupSourceProtection(
      process.env.BACKUP_SOURCE_COORDINATION_DIR,
      (backupSources) =>
        storage.applyCleanup(
          actor,
          projectId,
          revisionIds,
          planHash,
          backupSources,
        ),
    );
  }

  revisionCleanupStatus(
    identity: RemoteMcpIdentity,
    projectId: string,
    planHash: string,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return new ProjectStorage(this.database).cleanupStatus(
      projectActor(identity),
      projectId,
      planHash,
    );
  }

  projectDocumentState(
    identity: RemoteMcpIdentity,
    projectId: string,
    conditionsVersion?: number,
    history?: RevisionHistoryRequest,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return new ProjectDocumentState(this.database).getWithHistory(
      projectActor(identity),
      projectId,
      conditionsVersion,
      history,
    );
  }

  updateProjectDocumentConditions(
    identity: RemoteMcpIdentity,
    projectId: string,
    expectedVersion: number,
    entries: ProjectDocumentCondition[],
  ) {
    requireScope(identity.scopes, "mcp:render");
    return new ProjectDocumentState(this.database).updateConditions(
      projectActor(identity),
      projectId,
      expectedVersion,
      entries,
    );
  }

  adoptProjectRevision(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string | null,
    expectedRevisionId: string | null,
  ) {
    requireScope(identity.scopes, "mcp:render");
    return new ProjectDocumentState(this.database).adopt(
      projectActor(identity),
      projectId,
      revisionId,
      expectedRevisionId,
    );
  }

  recordProjectPdfReview(
    identity: RemoteMcpIdentity,
    projectId: string,
    input: Parameters<ProjectDocumentState["recordReview"]>[2],
  ) {
    requireScope(identity.scopes, "mcp:render");
    return new ProjectDocumentState(this.database).recordReview(
      projectActor(identity),
      projectId,
      input,
      this.artifactRetentionHours,
    );
  }

  projectPdfReviews(
    identity: RemoteMcpIdentity,
    projectId: string,
    offset?: number,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return new ProjectDocumentState(this.database).reviews(
      projectActor(identity),
      projectId,
      offset,
    );
  }

  getSharedDraftListing(
    identity: RemoteMcpIdentity,
    projectId: string,
    options: Parameters<RendererDrafts["getDraftListing"]>[2],
  ) {
    requireScope(identity.scopes, "mcp:read");
    return this.draftFiles.getDraftListing(
      projectActor(identity),
      projectId,
      options,
    );
  }

  async startSharedDraft(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId?: string,
    replaceVersion?: number,
  ) {
    requireScope(identity.scopes, "mcp:render");
    return this.draftFiles.openSharedDraft(
      projectActor(identity),
      projectId,
      revisionId,
      replaceVersion,
    );
  }

  async getSharedDraftText(
    identity: RemoteMcpIdentity,
    projectId: string,
    version: number,
    path: string,
    offset = 0,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return this.draftFiles.readDraftPage(
      projectActor(identity),
      projectId,
      version,
      path,
      offset,
    );
  }

  async applyProjectChanges(
    identity: RemoteMcpIdentity,
    input: DraftChangeBatch,
  ) {
    requireScope(identity.scopes, "mcp:render");
    return this.draftFiles.applyProjectChanges(projectActor(identity), input);
  }

  async persistSharedDraft(
    identity: RemoteMcpIdentity,
    projectId: string,
    version: number,
    displayName: string,
    description?: string,
    conditionsVersion?: number | null,
    idempotencyKey?: string,
    fontIds?: readonly string[],
  ) {
    requireScope(identity.scopes, "mcp:render");
    const revision = await this.draftFiles.saveDraftRevision(
      projectActor(identity),
      projectId,
      version,
      displayName,
      undefined,
      description,
      conditionsVersion,
      idempotencyKey,
      fontIds,
    );
    return {
      id: revision.id,
      projectId,
      sourceId: revision.source_id,
      revisionNumber: revision.revision_number,
      entrypoint: revision.entrypoint,
      outputs: this.database.projects.renderOutputs(revision),
      engine: revision.engine,
      fontIds: revisionFontIds(this.database, revision.id),
      ...(revision.authoring_profile && {
        authoringProfile: revision.authoring_profile,
      }),
    };
  }

  private projectReader(identity: RemoteMcpIdentity) {
    return {
      ...projectActor(identity),
      jobReader: {
        kind: "mcp" as const,
        serviceAccountId:
          this.database.remoteMcp.principal(identity.userId)
            ?.service_account_id ?? null,
      },
    };
  }

  listProjects(
    identity: RemoteMcpIdentity,
    options: { cursor?: string | undefined; limit?: number | undefined } = {},
  ) {
    requireScope(identity.scopes, "mcp:read");
    return new ProjectOperations(this.database).list(
      projectActor(identity),
      options,
    );
  }

  getProject(
    identity: RemoteMcpIdentity,
    projectId: string,
    options: { cursor?: string | undefined; limit?: number | undefined } = {},
  ) {
    requireScope(identity.scopes, "mcp:read");
    return new ProjectOperations(this.database).get(
      this.projectReader(identity),
      projectId,
      options,
    );
  }

  listProjectRevisionFiles(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string,
    offset = 0,
    limit = 25,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return this.savedSources.listProjectRevisionFiles(
      projectActor(identity),
      projectId,
      revisionId,
      offset,
      limit,
    );
  }

  getProjectRevisionFile(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string,
    path: string,
    offset = 0,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return this.savedSources.getProjectRevisionFile(
      projectActor(identity),
      projectId,
      revisionId,
      path,
      offset,
    );
  }

  getProjectRevisionDiff(
    identity: RemoteMcpIdentity,
    input: SavedRevisionDiffInput,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return this.savedSources.getProjectRevisionDiff(
      projectActor(identity),
      input,
    );
  }

  listJobs(
    identity: RemoteMcpIdentity,
    options: {
      cursor?: string | undefined;
      limit?: number | undefined;
      status?: JobStatus | undefined;
    },
  ) {
    requireScope(identity.scopes, "mcp:read");
    return new ProjectOperations(this.database).history(
      this.projectReader(identity),
      { ...options, retentionHours: this.artifactRetentionHours },
    );
  }

  projectRevisionJobs(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string,
    options: { cursor?: string | undefined; limit?: number | undefined } = {},
  ) {
    requireScope(identity.scopes, "mcp:read");
    return new ProjectOperations(this.database).jobs(
      this.projectReader(identity),
      projectId,
      revisionId,
      options,
    );
  }

  createProject(
    identity: RemoteMcpIdentity,
    displayName: string,
    idempotencyKey?: string,
  ) {
    requireScope(identity.scopes, "mcp:render");
    return new ProjectOperations(this.database).create(
      projectActor(identity),
      displayName,
      idempotencyKey,
    );
  }

  renameProject(
    identity: RemoteMcpIdentity,
    projectId: string,
    displayName: string,
  ) {
    requireScope(identity.scopes, "mcp:render");
    new ProjectOperations(this.database).rename(
      projectActor(identity),
      projectId,
      displayName,
    );
    return { id: projectId, displayName };
  }

  deleteProject(identity: RemoteMcpIdentity, projectId: string) {
    requireScope(identity.scopes, "mcp:delete");
    new ProjectOperations(this.database).delete(
      projectActor(identity),
      projectId,
    );
    return { id: projectId, deleted: true as const };
  }

  attachProjectRevision(
    identity: RemoteMcpIdentity,
    input: {
      projectId: string;
      sourceId: string;
      entrypoint: string;
      displayName: string;
      originalFilename: string;
      outputs: Array<"pdf" | "svg">;
      engine?: RenderEngine | undefined;
      fontIds?: readonly string[] | undefined;
    },
  ) {
    requireScope(identity.scopes, "mcp:render");
    const revision = new ProjectOperations(this.database).attachRevision(
      projectActor(identity),
      { ...input, entrypoint: validateEntrypointPath(input.entrypoint) },
    );
    return {
      id: revision.id,
      projectId: input.projectId,
      sourceId: revision.source_id,
      revisionNumber: revision.revision_number,
      entrypoint: revision.entrypoint,
      outputs: this.database.projects.renderOutputs(revision),
      engine: revision.engine,
      fontIds: revisionFontIds(this.database, revision.id),
    };
  }
}
