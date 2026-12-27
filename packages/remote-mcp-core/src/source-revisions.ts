import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ProjectRevisionChangeInput } from "@latex-renderer/contracts";
import {
  revisionFontIds,
  ProjectDocumentState,
  ProjectOperations,
  assertSourceWritable,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  AppError,
  nowIso,
  sha256Hex,
  type ResourceLimits,
} from "@latex-renderer/shared";
import {
  validateAndExtract,
  validateSourceFilePath,
  withZipIntake,
} from "@latex-renderer/zip-validation";
import {
  decodeSourceBase64,
  findOperationRequest,
  operationRequest,
  recordOperationRequest,
  type RendererSourceStore,
  readDirectoryFiles,
  writeZipFiles,
} from "@latex-renderer/renderer-core";
import { requireScope, type RemoteMcpIdentity } from "./oauth.js";
import {
  assertTexSource,
  summarizeSourceWithRetention,
  type RemoteSourceFileInput,
  type RemoteSourceSummary,
} from "./source-ingest.js";
import { projectActor } from "./operation-policy.js";

export type ProjectFileEditInput = ProjectRevisionChangeInput & {
  projectId: string;
  revisionId: string;
  idempotencyKey?: string | undefined;
};

class ProjectFileEditReplay extends Error {
  constructor(readonly revisionId: string) {
    super("Project file edit was already saved");
  }
}

export class RemoteSourceRevisions {
  constructor(
    private readonly database: RendererDatabase,
    private readonly storageRoot: string,
    private readonly sources: RendererSourceStore,
    private readonly resourceLimits: Readonly<ResourceLimits>,
  ) {}

  async updateSourceFile(
    identity: RemoteMcpIdentity,
    sourceId: string,
    file: RemoteSourceFileInput,
  ): Promise<RemoteSourceSummary> {
    requireScope(identity.scopes, "mcp:render");
    assertSourceWritable(this.database);
    const path = validateSourceFilePath(file.path);
    if ((file.text === undefined) === (file.base64 === undefined))
      throw new AppError(
        "SOURCE_FILE_CONTENT",
        "Source file must contain exactly one of text or base64",
        400,
      );
    const bytes =
      file.text === undefined
        ? decodeSourceBase64(file.base64 as string)
        : Buffer.from(file.text, "utf8");
    this.assertRevisionFileSize(bytes.byteLength);
    const edit = ["update", path, sha256Hex(bytes)];
    return this.reviseSource(identity.userId, sourceId, edit, async (root) => {
      const target = join(root, ...path.split("/"));
      await mkdir(dirname(target), { recursive: true, mode: 0o770 });
      await writeFile(target, bytes, { mode: 0o660 });
    });
  }

  async deleteSourceFile(
    identity: RemoteMcpIdentity,
    sourceId: string,
    filePath: string,
  ): Promise<RemoteSourceSummary> {
    requireScope(identity.scopes, "mcp:render");
    assertSourceWritable(this.database);
    const path = validateSourceFilePath(filePath);
    const edit = ["delete", path];
    return this.reviseSource(identity.userId, sourceId, edit, async (root) => {
      const target = join(root, ...path.split("/"));
      try {
        const current = await stat(target);
        if (!current.isFile()) throw new Error("not a file");
      } catch {
        throw new AppError(
          "SOURCE_FILE_NOT_FOUND",
          "Source file does not exist",
          404,
        );
      }
      await rm(target, { force: true });
    });
  }

  async updateProjectFile(
    identity: RemoteMcpIdentity,
    input: ProjectFileEditInput & { file: RemoteSourceFileInput },
  ) {
    requireScope(identity.scopes, "mcp:render");
    const path = validateSourceFilePath(input.file.path);
    if ((input.file.text === undefined) === (input.file.base64 === undefined))
      throw new AppError(
        "SOURCE_FILE_CONTENT",
        "Source file must contain exactly one of text or base64",
        400,
      );
    const bytes =
      input.file.text === undefined
        ? decodeSourceBase64(input.file.base64 as string)
        : Buffer.from(input.file.text, "utf8");
    this.assertRevisionFileSize(bytes.byteLength);
    return this.reviseProjectFile(
      identity,
      input,
      "update_project_file",
      path,
      sha256Hex(bytes),
      async (root) => {
        const target = join(root, ...path.split("/"));
        await mkdir(dirname(target), { recursive: true, mode: 0o770 });
        await writeFile(target, bytes, { mode: 0o660 });
      },
    );
  }

  async deleteProjectFile(
    identity: RemoteMcpIdentity,
    input: ProjectFileEditInput & { path: string },
  ) {
    requireScope(identity.scopes, "mcp:render");
    const path = validateSourceFilePath(input.path);
    return this.reviseProjectFile(
      identity,
      input,
      "delete_project_file",
      path,
      undefined,
      async (root) => {
        const target = join(root, ...path.split("/"));
        const current = await stat(target).catch(() => undefined);
        if (current === undefined || !current.isFile())
          throw new AppError(
            "SOURCE_FILE_NOT_FOUND",
            "Source file does not exist",
            404,
          );
        await rm(target);
      },
    );
  }

  private assertRevisionFileSize(bytes: number): void {
    const limit = Math.min(
      20 * 1024 * 1024,
      this.resourceLimits.maxUploadBytes,
    );
    if (bytes > limit)
      throw new AppError(
        "SOURCE_FILE_SIZE",
        `Source file exceeds the ${limit}-byte revision file limit; use chunked upload with begin_source_upload for a ZIP within the upload limits`,
        400,
      );
  }

  private async reviseProjectFile(
    identity: RemoteMcpIdentity,
    input: ProjectFileEditInput,
    operation: "update_project_file" | "delete_project_file",
    path: string,
    contentHash: string | undefined,
    mutation: (root: string) => Promise<void>,
  ) {
    const { projectId, revisionId, conditionsVersion, idempotencyKey } = input;
    const action = operation === "update_project_file" ? "Update" : "Delete";
    const description = input.description?.trim() || `${action} ${path}`;
    const actor = projectActor(identity),
      projects = new ProjectOperations(this.database),
      selected = projects.revision(actor, projectId, revisionId),
      request = operationRequest(`remote_mcp.${operation}`, idempotencyKey, {
        projectId,
        revisionId,
        path,
        contentHash,
        description,
        conditionsVersion,
      });
    const result = (
      revision: typeof selected.revision,
      source: RemoteSourceSummary,
    ) => ({
      source,
      revision: {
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
      },
    });
    const replayResult = (savedRevisionId: string) => {
      const saved = projects.revision(actor, projectId, savedRevisionId);
      return result(
        saved.revision,
        summarizeSourceWithRetention(
          this.database,
          saved.source,
          selected.revision.source_id,
        ),
      );
    };
    const replay = findOperationRequest(
      this.database,
      actor,
      request,
      nowIso(),
    );
    if (replay !== undefined) return replayResult(replay);

    const documentState = new ProjectDocumentState(this.database);
    const revisionConditions = documentState.resolveRevisionConditions(
      actor,
      projectId,
      conditionsVersion,
    );
    let projectRevision: typeof selected.revision | undefined;
    try {
      const source = await this.reviseSource(
        identity.userId,
        selected.revision.source_id,
        [operation, path, contentHash ?? ""],
        mutation,
        (sourceId) => {
          const timestamp = nowIso();
          const concurrentReplay = findOperationRequest(
            this.database,
            actor,
            request,
            timestamp,
          );
          // Roll back the archive publication if another request already saved this edit.
          if (concurrentReplay !== undefined)
            throw new ProjectFileEditReplay(concurrentReplay);
          projectRevision = projects.attachRevisionInTransaction(actor, {
            projectId,
            sourceId,
            entrypoint: selected.revision.entrypoint,
            displayName: selected.revision.display_name,
            originalFilename: selected.revision.original_filename,
            outputs: this.database.projects.renderOutputs(selected.revision),
            engine: selected.revision.engine,
            parentRevisionId: revisionId,
            authoringProfile: revisionConditions.authoringProfile,
          });
          documentState.recordRevisionChange(actor, {
            projectId,
            revisionId: projectRevision.id,
            parentRevisionId: revisionId,
            draftVersion: null,
            conditionsVersion: revisionConditions.conditionsVersion,
            description,
          });
          recordOperationRequest(
            this.database,
            actor,
            request,
            projectRevision.id,
            timestamp,
            { conditionsVersion: revisionConditions.conditionsVersion },
          );
        },
      );
      if (projectRevision === undefined)
        throw new AppError(
          "PROJECT_REVISION_MISSING",
          "Project revision was not attached",
          500,
        );
      return result(projectRevision, source);
    } catch (error) {
      if (error instanceof ProjectFileEditReplay)
        return replayResult(error.revisionId);
      throw error;
    }
  }

  private async reviseSource(
    userId: string,
    sourceId: string,
    edit: readonly string[],
    mutation: (root: string) => Promise<void>,
    saveProjectRevision?: (sourceId: string) => void,
  ): Promise<RemoteSourceSummary> {
    assertSourceWritable(this.database);
    const source = this.sources.resolveOwnedSource(userId, sourceId),
      limits = this.sources.zipLimits(),
      footprint = this.sources.archivePublicationFootprint(limits);
    // The edit can briefly add a file and its parents before the size and
    // count checks run. The old tree is removed before the second extraction.
    footprint.inodes += limits.maxDepth;
    return withZipIntake(
      this.storageRoot,
      userId,
      {
        ...footprint,
        requestKey: `revision:${sha256Hex(JSON.stringify([sourceId, ...edit]))}`,
      },
      async (workspace) => {
        const root = join(workspace, "original");
        await validateAndExtract(
          this.sources.sourcePath(source),
          root,
          limits,
          "",
        );
        await mutation(root);
        const files = (
            await readDirectoryFiles(root, "", {
              files: 0,
              bytes: 0,
              maxFiles: this.resourceLimits.maxFileCount,
              maxBytes: this.resourceLimits.maxExtractedBytes,
              maxFileBytes: this.resourceLimits.maxUploadBytes,
            })
          ).sort((left, right) => left.path.localeCompare(right.path)),
          paths = files.map((file) => file.path),
          archive = join(workspace, "source.zip");
        assertTexSource(paths);
        await writeZipFiles(files, archive, limits);
        await rm(root, { recursive: true, force: true });
        // A mutation can introduce case- or Unicode-colliding paths even
        // though each path passed validation on its own. Validate the exact
        // archive the worker will consume before making the Source ready.
        const verified = await validateAndExtract(
          archive,
          join(workspace, "inspection"),
          limits,
          "",
        );
        const revision = await this.sources.storeReadySourceArchive(
          userId,
          archive,
          verified.paths,
          {
            oneOffDownload:
              saveProjectRevision === undefined &&
              source.one_off_download === 1,
            ...(saveProjectRevision && { onReady: saveProjectRevision }),
          },
        );
        return summarizeSourceWithRetention(this.database, revision, source.id);
      },
    );
  }
}
