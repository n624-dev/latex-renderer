import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  ProjectOperations,
  assertSourceWritable,
  type RendererDatabase,
} from "@latex-renderer/database";
import { AppError, type ResourceLimits } from "@latex-renderer/shared";
import {
  validateAndExtract,
  validateSourceFilePath,
} from "@latex-renderer/zip-validation";
import {
  decodeSourceBase64,
  type RendererSourceStore,
  readDirectoryFiles,
  writeZipFiles,
} from "@latex-renderer/renderer-core";
import { requireScope, type RemoteMcpIdentity } from "./oauth.js";
import {
  assertTexSource,
  summarizeSource,
  type RemoteSourceFileInput,
  type RemoteSourceSummary,
} from "./source-ingest.js";
import { projectActor } from "./operation-policy.js";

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
    return this.reviseSource(identity.userId, sourceId, async (root) => {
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
    return this.reviseSource(identity.userId, sourceId, async (root) => {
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
    input: {
      projectId: string;
      revisionId: string;
      file: RemoteSourceFileInput;
    },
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
      input.projectId,
      input.revisionId,
      async (root) => {
        const target = join(root, ...path.split("/"));
        await mkdir(dirname(target), { recursive: true, mode: 0o770 });
        await writeFile(target, bytes, { mode: 0o660 });
      },
    );
  }

  async deleteProjectFile(
    identity: RemoteMcpIdentity,
    input: {
      projectId: string;
      revisionId: string;
      path: string;
    },
  ) {
    requireScope(identity.scopes, "mcp:render");
    const path = validateSourceFilePath(input.path);
    return this.reviseProjectFile(
      identity,
      input.projectId,
      input.revisionId,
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
    projectId: string,
    revisionId: string,
    mutation: (root: string) => Promise<void>,
  ) {
    const projects = new ProjectOperations(this.database),
      selected = projects.revision(
        projectActor(identity),
        projectId,
        revisionId,
      );
    let projectRevision:
      ReturnType<ProjectOperations["attachRevisionInTransaction"]> | undefined;
    const source = await this.reviseSource(
      identity.userId,
      selected.revision.source_id,
      mutation,
      (sourceId) => {
        projectRevision = projects.attachRevisionInTransaction(
          projectActor(identity),
          {
            projectId,
            sourceId,
            entrypoint: selected.revision.entrypoint,
            displayName: selected.revision.display_name,
            originalFilename: selected.revision.original_filename,
            outputs: this.database.projects.renderOutputs(selected.revision),
            engine: selected.revision.engine,
          },
        );
      },
    );
    if (projectRevision === undefined)
      throw new AppError(
        "PROJECT_REVISION_MISSING",
        "Project revision was not attached",
        500,
      );
    return {
      source,
      revision: {
        id: projectRevision.id,
        projectId,
        sourceId: projectRevision.source_id,
        revisionNumber: projectRevision.revision_number,
        entrypoint: projectRevision.entrypoint,
        outputs: this.database.projects.renderOutputs(projectRevision),
        engine: projectRevision.engine,
      },
    };
  }

  private async reviseSource(
    userId: string,
    sourceId: string,
    mutation: (root: string) => Promise<void>,
    onReady?: (sourceId: string) => void,
  ): Promise<RemoteSourceSummary> {
    assertSourceWritable(this.database);
    const source = this.sources.resolveOwnedSource(userId, sourceId),
      root = await mkdtemp(
        join(this.storageRoot, `.remote-revision-${source.id}-`),
      );
    try {
      await validateAndExtract(
        this.sources.sourcePath(source),
        root,
        this.sources.zipLimits(),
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
        archiveRoot = await mkdtemp(join(this.storageRoot, ".remote-archive-")),
        archive = join(archiveRoot, "source.zip");
      try {
        assertTexSource(paths);
        await writeZipFiles(files, archive, this.sources.zipLimits());
        // A mutation can introduce case- or Unicode-colliding paths even
        // though each path passed validation on its own. Validate the exact
        // archive the worker will consume before making the Source ready.
        const verified = await validateAndExtract(
          archive,
          join(archiveRoot, "inspection"),
          this.sources.zipLimits(),
          "",
        );
        const revision = await this.sources.storeReadySourceArchive(
          userId,
          archive,
          verified.paths,
          onReady,
        );
        return summarizeSource(this.database, revision, source.id);
      } finally {
        await rm(archiveRoot, { recursive: true, force: true });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
}
