import { createHash } from "node:crypto";
import { mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  DraftReplyQuotaError,
  ProjectDocumentState,
  ProjectDraftOperations,
  ProjectOperations,
  assertSourceWritable,
  assertSourceArchivePresent,
  draftOperationActor,
  draftRequestOperation,
  findOperationRequestRecord,
  operationRequest,
  recordOperationRequest,
  type OperationRequest,
  type ProjectActor,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  AppError,
  decodePageCursor,
  encodePageCursor,
  newId,
  nowIso,
  pageSize,
  sha256Hex,
} from "@latex-renderer/shared";
import type { RenderEngine, RenderOutput } from "@latex-renderer/contracts";
import { draftFilePageConflict } from "@latex-renderer/contracts/renderer-mcp-messages";
import {
  draftChangeResultSchema,
  type DraftChangeResult,
} from "@latex-renderer/contracts/renderer-mcp-definitions";
import {
  extractValidatedSourceFiles,
  readValidatedSourceFile,
  validateSourceFilePath,
  withValidatedSourceFile,
  withZipIntake,
} from "@latex-renderer/zip-validation";
import {
  syncFile,
  syncPublishedAncestors,
} from "../../../deploy/scripts/durable-storage.mjs";
import {
  readDirectoryFiles,
  sha256File,
  writeZipFiles,
  zipFiles,
} from "./source-archive.js";
import { RendererSourceStore, SOURCE_UPLOAD_MS } from "./source-store.js";
import { directSourceLimits } from "./environment.js";
import { sourceFileKind, sourceTextPage } from "./saved-sources.js";
import { decodeSourceBase64 } from "./source-content.js";

type ProjectRevisionRow = ReturnType<
  ProjectOperations["attachRevisionInTransaction"]
>;
type DraftSaveInput = {
  fontIds?: readonly string[] | undefined;
  projectId: string;
  version: number;
  displayName: string;
  outputs?: readonly RenderOutput[] | undefined;
  changeDescription?: string | undefined;
  conditionsVersion?: number | null | undefined;
};

type DraftSaveInFlight = {
  requestHash: string;
  result: Promise<ProjectRevisionRow>;
};

// Authoring routes can construct a new RendererDrafts for each request.
// Share the admission guard across instances and connections to the same DB.
const draftSavesInFlight = new Map<
  string | RendererDatabase,
  Map<string, DraftSaveInFlight>
>();

type DraftSnapshot = NonNullable<ReturnType<ProjectDraftOperations["get"]>>;
type DraftFile = DraftSnapshot["files"][number];
type DraftChangeSummary = NonNullable<DraftChangeResult["summary"]>;
type DraftFileSummary = DraftChangeSummary["files"][number];

function invalidDraftCursor() {
  return new AppError("INVALID_CURSOR", "Cursor is invalid", 400);
}

function draftCursorPosition(cursor: string) {
  const position = decodePageCursor(
    cursor,
    ["projectId", "version", "baseRevisionId", "offset", "size"],
    "draft-files",
  );
  if (!position) throw invalidDraftCursor();
  const positive = (value: string) => {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 1 || String(number) !== value)
      throw invalidDraftCursor();
    return number;
  };
  const size = positive(position.size);
  if (size > 50) throw invalidDraftCursor();
  return {
    ...position,
    size,
    version: positive(position.version),
    offset: positive(position.offset),
  };
}

type DraftFileChange =
  | { path: string; remove: true }
  | { path: string; text?: string | undefined; base64?: string | undefined }
  | {
      path: string;
      patch: {
        expectedSha256: string;
        original: string;
        replacement: string;
        expectedMatches: number;
      };
    };
export type DraftChangeBatch = {
  projectId: string;
  version: number;
  idempotencyKey: string;
  files: readonly DraftFileChange[];
  entrypoint?: string | undefined;
  outputs?: readonly RenderOutput[] | undefined;
  engine?: RenderEngine | undefined;
};

export class RendererDrafts {
  constructor(
    private readonly database: RendererDatabase,
    private readonly sources: RendererSourceStore,
  ) {}

  getDraft(actor: ProjectActor, projectId: string) {
    return this.operations().get(actor, projectId);
  }

  getDraftListing(
    actor: ProjectActor,
    projectId: string,
    options: { cursor?: string | undefined; pageSize?: number | undefined },
  ) {
    if (options.pageSize === undefined && options.cursor === undefined)
      return { draft: this.getDraft(actor, projectId) };

    const position =
      options.cursor === undefined
        ? undefined
        : draftCursorPosition(options.cursor);
    if (position && position.projectId !== projectId)
      throw invalidDraftCursor();
    const offset = position?.offset ?? 0;
    const size = pageSize(options.pageSize ?? position?.size, { maxSize: 50 });
    // The ordered rows and their version come from one SQLite snapshot. An
    // offset stays stable within that version, even for paths too long for a cursor.
    const draft = this.operations().get(actor, projectId, {
      limit: size + 1,
      offset,
    });
    // Saving a revision can change the base without advancing the edit version.
    if (
      position &&
      (!draft ||
        position.version !== draft.version ||
        position.baseRevisionId !== (draft.baseRevisionId ?? ""))
    )
      throw draftVersionConflict(draft?.version, draftFilePageConflict);
    if (!draft) return { draft: null, nextCursor: null };
    if (position && !draft.files.length) throw invalidDraftCursor();

    // Leave room for the version and cursor in direct MCP's 12,000 character text.
    let remaining = 11_000;
    let count = 0;
    for (const { path } of draft.files) {
      remaining -= JSON.stringify({ path }).length + 1;
      if (remaining < 0 || count === size) break;
      count++;
    }
    const nextCursor =
      count < draft.files.length
        ? encodePageCursor(
            {
              projectId,
              version: String(draft.version),
              baseRevisionId: draft.baseRevisionId ?? "",
              offset: String(offset + count),
              size: String(size),
            },
            "draft-files",
          )
        : null;
    return {
      draft: { ...draft, files: draft.files.slice(0, count) },
      nextCursor,
    };
  }

  async openSharedDraft(
    actor: ProjectActor,
    projectId: string,
    revisionId?: string,
    replaceVersion?: number,
  ) {
    if (replaceVersion !== undefined) {
      if (revisionId === undefined)
        throw new AppError(
          "DRAFT_SOURCE_REQUIRED",
          "Choose a saved revision to replace the draft",
          400,
        );
      return this.operations().replaceFromRevision(
        actor,
        projectId,
        revisionId,
        replaceVersion,
      );
    }
    return revisionId === undefined
      ? this.openProjectDraft(actor, projectId)
      : this.operations().open(actor, projectId, revisionId, true);
  }

  async readDraftPage(
    actor: ProjectActor,
    projectId: string,
    version: number,
    path: string,
    offset = 0,
  ) {
    if (sourceFileKind(path) === "binary")
      throw new AppError("SOURCE_FILE_BINARY", "Source file is binary", 422);
    const file = await this.readDraftText(actor, projectId, version, path);
    return {
      projectId,
      path: file.path,
      version,
      sha256: sha256Hex(file.text),
      ...sourceTextPage(file.text, offset),
    };
  }

  async applyProjectChanges(actor: ProjectActor, input: DraftChangeBatch) {
    const drafts = this.operations();
    const draft = drafts.get(actor, input.projectId);
    if (draft === null)
      throw new AppError("DRAFT_NOT_FOUND", "Draft does not exist", 404);
    const request = operationRequest(
      "remote_mcp.apply_project_changes",
      input.idempotencyKey,
      {
        projectId: input.projectId,
        version: input.version,
        entrypoint: input.entrypoint,
        outputs: input.outputs,
        engine: input.engine,
        files: input.files.map((change) =>
          "remove" in change
            ? { path: change.path, remove: true }
            : "patch" in change
              ? { path: change.path, patch: change.patch }
              : { path: change.path, text: change.text, base64: change.base64 },
        ),
      },
    );
    const requestActor = draftOperationActor(actor);
    const result = (version: number) => ({
      projectId: input.projectId,
      baseVersion: input.version,
      version,
      changedPaths: input.files.map(({ path }) => path),
    });
    const replayResult = (timestamp: string): DraftChangeResult | undefined => {
      const accepted = findOperationRequestRecord(
        this.database,
        requestActor,
        request,
        timestamp,
      );
      if (accepted === undefined) return undefined;
      return accepted.responseJson === null
        ? result(Number(accepted.resourceId))
        : draftChangeResultSchema.parse(JSON.parse(accepted.responseJson));
    };
    const timestamp = nowIso();
    const replay = replayResult(timestamp);
    if (replay !== undefined) return replay;
    if (draft.version !== input.version)
      throw draftVersionConflict(draft.version);
    const replyKey = {
      ownerUserId: actor.userId,
      actorType: requestActor.type,
      actorId: requestActor.id,
      keyHash: request.keyHash,
    };
    if (!this.database.security.hasDraftReplyCapacity(replyKey, timestamp)) {
      const quotaError = this.database.transaction(() =>
        this.database.security.makeDraftReplyRoom(replyKey, nowIso()),
      );
      if (quotaError) throw quotaError;
    }
    const limits = directSourceLimits(this.sources.resourceLimits);
    const names = new Set<string>(),
      files: { path: string; bytes: Buffer }[] = [];
    const baseFiles = new Map(draft.files.map((file) => [file.path, file]));
    const fileChanges = new Map<string, DraftFileSummary>();
    const deleted: DraftFile[] = [];
    const addedSizes = new Set<number>();
    let totalBytes = 0;
    for (const change of input.files) {
      const path = validateSourceFilePath(
        change.path,
        this.sources.zipLimits(),
      );
      if (names.has(path))
        throw new AppError(
          "DRAFT_DUPLICATE_CHANGE",
          "A path was changed more than once",
          422,
        );
      names.add(path);
      const original = baseFiles.get(path);
      if ("remove" in change) {
        if (original !== undefined) {
          fileChanges.set(path, { kind: "deleted", path });
          deleted.push(original);
        }
        continue;
      }
      let bytes: Buffer;
      let originalSha256: string | undefined;
      if ("patch" in change) {
        if (sourceFileKind(path) === "binary")
          throw new AppError(
            "SOURCE_FILE_BINARY",
            "Source file is binary",
            422,
          );
        const text = await this.readDraftFileText(actor.userId, original);
        bytes = replaceExactDraftText(text, change.patch, limits.fileBytes);
        originalSha256 = change.patch.expectedSha256;
      } else {
        if ((change.text === undefined) === (change.base64 === undefined))
          throw new AppError(
            "SOURCE_FILE_CONTENT",
            "Specify exactly one of text or base64",
            400,
          );
        bytes =
          change.text === undefined
            ? decodeSourceBase64(change.base64 as string)
            : Buffer.from(change.text, "utf8");
      }
      if (bytes.length > limits.fileBytes)
        throw new AppError(
          "SOURCE_FILE_SIZE",
          "Draft file exceeds the direct file limit",
          422,
        );
      totalBytes += bytes.length;
      if (totalBytes > limits.contentBytes || files.length >= limits.files)
        throw new AppError(
          "SOURCE_TOTAL_SIZE",
          "Draft changes exceed the direct upload limits",
          422,
        );
      files.push({ path, bytes });
      const sha256 = sha256Hex(bytes);
      if (original === undefined) {
        fileChanges.set(path, { kind: "added", path, sha256 });
        addedSizes.add(bytes.length);
      } else {
        const previous =
          originalSha256 ??
          (await this.draftFileSha256(
            actor.userId,
            original,
            (size) => size === bytes.length,
          ));
        if (sha256 !== previous)
          fileChanges.set(path, { kind: "modified", path, sha256 });
      }
    }
    await this.summarizeRenames(actor.userId, fileChanges, deleted, addedSizes);
    const apply = (
      sourceId: string,
      rollbackIfReplayed = false,
    ): DraftChangeResult => {
      const timestamp = nowIso();
      const accepted = replayResult(timestamp);
      if (accepted !== undefined) {
        if (rollbackIfReplayed) throw new DraftEditReplayed(accepted);
        return accepted;
      }
      const current = this.database.drafts.getOwned(
        input.projectId,
        actor.userId,
      );
      if (current?.version !== input.version)
        throw draftVersionConflict(current?.version);
      const updated = drafts.updateInTransaction(actor, input.projectId, {
        version: input.version,
        entrypoint: input.entrypoint,
        engine: input.engine,
        outputs: input.outputs,
        files: input.files.map((change) =>
          "remove" in change
            ? { path: change.path, remove: true }
            : { path: change.path, sourceId, sourcePath: change.path },
        ),
      });
      const buildSettings = summarizeBuildSettings(draft, updated);
      const response = draftChangeResultSchema.parse({
        ...result(updated.version),
        summary: {
          files: [...fileChanges.values()],
          buildSettings,
          noOp:
            fileChanges.size === 0 && Object.keys(buildSettings).length === 0,
        },
      });
      recordOperationRequest(
        this.database,
        requestActor,
        request,
        String(updated.version),
        timestamp,
        response,
      );
      return response;
    };
    let accepted: ReturnType<typeof apply> | undefined;
    try {
      if (files.length === 0) return this.database.transaction(() => apply(""));
      const archive = await zipFiles(files, this.sources.zipLimits());
      await this.sources.storeReadySource(
        actor.userId,
        archive,
        files.map(({ path }) => path),
        {
          oneOffDownload: false,
          onReady: (sourceId) => {
            accepted = apply(sourceId, true);
          },
        },
      );
    } catch (error) {
      if (error instanceof DraftEditReplayed) return error.result;
      // Keep reclamation progress when the edit transaction had to roll back.
      if (error instanceof DraftReplyQuotaError) {
        const quotaError = this.database.transaction(() => {
          const blocked = this.database.security.makeDraftReplyRoom(
            replyKey,
            nowIso(),
            error.replyBytes,
          );
          if (blocked) return blocked;
          // Cleanup made room after the edit rolled back. Preserve the reason
          // that interrupted this edit and report the updated account usage.
          return new DraftReplyQuotaError(error.replyBytes, true, {
            ...this.database.security.draftReplyStorageUsage(actor.userId),
            reason: error.draftReplyQuota.reason,
          });
        });
        throw quotaError;
      }
      throw error;
    }
    if (accepted === undefined) throw new Error("Draft changes did not commit");
    return accepted;
  }

  private async summarizeRenames(
    userId: string,
    changes: Map<string, DraftFileSummary>,
    deleted: readonly DraftFile[],
    addedSizes: ReadonlySet<number>,
  ) {
    if (deleted.length === 0 || addedSizes.size === 0) return;
    // A null path marks a digest shared by multiple additions or deletions.
    const destinations = new Map<string, string | null>();
    for (const file of changes.values())
      if (file.kind === "added")
        destinations.set(
          file.sha256,
          destinations.has(file.sha256) ? null : file.path,
        );
    const origins = new Map<string, string | null>();
    for (const file of deleted) {
      const sha256 = await this.draftFileSha256(userId, file, (size) =>
        addedSizes.has(size),
      );
      if (sha256 !== undefined)
        origins.set(sha256, origins.has(sha256) ? null : file.path);
    }
    for (const [sha256, path] of destinations) {
      const fromPath = origins.get(sha256);
      if (path === null || fromPath == null) continue;
      changes.delete(fromPath);
      changes.set(path, { kind: "renamed", path, fromPath, sha256 });
    }
  }

  private draftFileSha256(
    userId: string,
    file: DraftFile,
    matchesSize: (size: number) => boolean,
  ) {
    const source = this.sources.resolveOwnedSource(userId, file.sourceId);
    return withValidatedSourceFile(
      this.sources.sourcePath(source),
      file.sourcePath,
      this.sources.zipLimits(),
      async (stream, size) => {
        if (!matchesSize(size)) return undefined;
        const hash = createHash("sha256");
        for await (const bytes of stream as AsyncIterable<Buffer>)
          hash.update(bytes);
        return hash.digest("hex");
      },
    );
  }

  private operations() {
    return new ProjectDraftOperations(
      this.database,
      this.sources.resourceLimits.maxFileCount,
      this.sources.resourceLimits.maxZipEntries,
    );
  }

  async openProjectDraft(
    actor: ProjectActor,
    projectId: string,
    revisionId?: string,
  ) {
    const drafts = this.operations();
    try {
      return drafts.open(actor, projectId, revisionId);
    } catch (error) {
      if (
        !(error instanceof AppError) ||
        error.code !== "DRAFT_SOURCE_REQUIRED" ||
        revisionId !== undefined
      )
        throw error;
    }
    const path = "main.tex";
    const archive = await zipFiles(
      [{ path, bytes: Buffer.alloc(0) }],
      this.sources.zipLimits(),
    );
    let draft:
      ReturnType<ProjectDraftOperations["startEmptyInTransaction"]> | undefined;
    await this.sources.storeReadySource(actor.userId, archive, [path], {
      oneOffDownload: false,
      onReady: (sourceId) => {
        draft = drafts.startEmptyInTransaction(actor, projectId, sourceId);
      },
    });
    if (!draft) throw new Error("Draft initialization did not commit");
    return draft;
  }

  async readDraftText(
    actor: ProjectActor,
    projectId: string,
    version: number,
    path: string,
  ) {
    const { draft, path: target } = this.requireDraftVersion(
      actor,
      projectId,
      version,
      path,
    );
    return {
      path: target,
      version,
      text: await this.readDraftFileText(
        actor.userId,
        draft.files.find((entry) => entry.path === target),
      ),
    };
  }

  private async readDraftFileText(userId: string, file: DraftFile | undefined) {
    if (file === undefined)
      throw new AppError(
        "SOURCE_FILE_NOT_FOUND",
        "Draft file does not exist",
        404,
      );
    const source = this.sources.resolveOwnedSource(userId, file.sourceId);
    const bytes = await readValidatedSourceFile(
      this.sources.sourcePath(source),
      file.sourcePath,
      this.sources.zipLimits(),
    );
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes,
      );
    } catch {
      throw new AppError(
        "DRAFT_TEXT_ENCODING",
        "Draft file is not UTF-8. Convert it explicitly before editing.",
        422,
      );
    }
  }

  async saveDraftText(
    actor: ProjectActor,
    projectId: string,
    version: number,
    path: string,
    text: string,
  ) {
    assertSourceWritable(this.database);
    const { drafts, path: target } = this.requireDraftVersion(
      actor,
      projectId,
      version,
      path,
    );
    if (
      Buffer.byteLength(text) >
      directSourceLimits(this.sources.resourceLimits).fileBytes
    )
      throw new AppError(
        "SOURCE_FILE_SIZE",
        "Draft text exceeds the direct file limit",
        422,
      );
    const archive = await zipFiles(
      [{ path: target, bytes: Buffer.from(text, "utf8") }],
      this.sources.zipLimits(),
    );
    let updated: ReturnType<ProjectDraftOperations["update"]> | undefined;
    await this.sources.storeReadySource(actor.userId, archive, [target], {
      oneOffDownload: false,
      onReady: (sourceId) => {
        updated = drafts.updateInTransaction(actor, projectId, {
          version,
          files: [{ path: target, sourceId, sourcePath: target }],
        });
      },
    });
    if (updated === undefined) throw new Error("Draft update did not commit");
    return updated;
  }

  async saveDraftFileContent(
    actor: ProjectActor,
    projectId: string,
    file: { version: number; path: string; size: number; utf8: boolean },
    body: ReadableStream<Uint8Array> | null,
    signal: AbortSignal,
  ) {
    assertSourceWritable(this.database);
    const { drafts, path: target } = this.requireDraftVersion(
      actor,
      projectId,
      file.version,
      file.path,
    );
    const maximum = this.sources.resourceLimits.maxUploadBytes;
    if (
      !Number.isSafeInteger(file.size) ||
      file.size < 0 ||
      file.size > maximum
    )
      throw new AppError(
        "SOURCE_FILE_SIZE",
        "Draft file exceeds the upload limit",
        413,
      );
    const id = newId("source");
    const storageKey = `sources/${id}/source.zip`;
    const archive = join(this.sources.storageRoot, storageKey);
    const timestamp = nowIso();
    const reservedBytes = Math.min(
      maximum,
      file.size +
        Math.ceil(file.size / 100) +
        Buffer.byteLength(target) * 2 +
        1024,
    );
    this.database.transaction(() => {
      assertSourceWritable(this.database);
      this.sources.assertStorageQuota(actor.userId, reservedBytes);
      this.database.sources.insertReserved({
        id,
        ownerUserId: actor.userId,
        storageKey,
        timestamp,
        size: reservedBytes,
        sha256: "0".repeat(64),
        expiresAt: new Date(Date.now() + SOURCE_UPLOAD_MS).toISOString(),
        dedupeEligible: false,
      });
    });
    let retained = false;
    try {
      await mkdir(dirname(archive), { recursive: true, mode: 0o770 });
      // The DOM and Node declarations use different BYOB reader signatures.
      const input =
        body === null
          ? Readable.from([])
          : Readable.fromWeb(
              body as unknown as Parameters<typeof Readable.fromWeb>[0],
            );
      const decoder = file.utf8
        ? new TextDecoder("utf-8", { fatal: true })
        : undefined;
      let received = 0;
      const checked = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          received += chunk.byteLength;
          if (received > file.size) {
            callback(
              new AppError(
                "SOURCE_FILE_SIZE",
                "Draft file is longer than declared",
                413,
              ),
            );
            return;
          }
          try {
            decoder?.decode(chunk, { stream: true });
            callback(null, chunk);
          } catch {
            callback(
              new AppError(
                "DRAFT_TEXT_ENCODING",
                "Draft text must be UTF-8",
                422,
              ),
            );
          }
        },
        flush(callback) {
          if (received !== file.size) {
            callback(
              new AppError(
                "SOURCE_FILE_SIZE",
                "Draft file is shorter than declared",
                422,
              ),
            );
            return;
          }
          try {
            decoder?.decode();
            callback();
          } catch {
            callback(
              new AppError(
                "DRAFT_TEXT_ENCODING",
                "Draft text must be UTF-8",
                422,
              ),
            );
          }
        },
      });
      const abort = AbortSignal.any([
        signal,
        AbortSignal.timeout(SOURCE_UPLOAD_MS),
      ]);
      const inputResult = pipeline(input, checked, { signal: abort });
      const outputResult = writeZipFiles(
        [
          {
            path: target,
            size: file.size,
            stream: checked as AsyncIterable<Buffer>,
          },
        ],
        archive,
        { ...this.sources.zipLimits(), maxArchiveBytes: reservedBytes },
        abort,
      );
      try {
        await Promise.all([inputResult, outputResult]);
      } catch (error) {
        checked.destroy();
        await Promise.allSettled([inputResult, outputResult]);
        throw error;
      }
      const metadata = await stat(archive);
      const sha256 = await sha256File(archive);
      await syncFile(archive);
      await syncPublishedAncestors(archive, this.sources.storageRoot);
      const saved = this.database.transaction(() => {
        assertSourceWritable(this.database);
        const now = nowIso();
        const existing = this.database.sources.findReady(
          actor.userId,
          sha256,
          metadata.size,
          now,
          { oneOffDownload: false },
        );
        if (existing !== undefined)
          assertSourceArchivePresent(this.sources.storageRoot, existing);
        else
          this.database.sources.transitionBeforeExpiry(
            id,
            ["reserved"],
            "ready",
            now,
            {
              sha256,
              size: String(metadata.size),
              dedupe_eligible: "1",
              expires_at: this.sources.sourceRetentionExpiresAt(),
              uploaded_at: now,
              paths_json: JSON.stringify([target]),
            },
          );
        const next = drafts.updateInTransaction(actor, projectId, {
          version: file.version,
          files: [
            { path: target, sourceId: existing?.id ?? id, sourcePath: target },
          ],
        });
        return { next, keep: existing === undefined };
      });
      retained = saved.keep;
      return saved.next;
    } finally {
      if (!retained) await this.sources.discardUnpublished(id, archive);
    }
  }

  async saveDraftRevision(
    actor: ProjectActor,
    projectId: string,
    version: number,
    displayName: string,
    outputs?: readonly RenderOutput[],
    changeDescription?: string,
    conditionsVersion?: number | null,
    idempotencyKey?: string,
    fontIds?: readonly string[],
  ) {
    const input = {
      projectId,
      version,
      displayName,
      // Omission inherits the base revision. An explicit empty set clears it.
      fontIds: fontIds?.toSorted(),
      outputs,
      changeDescription,
      conditionsVersion,
    };
    const request = operationRequest(
      draftRequestOperation.save,
      idempotencyKey,
      input,
    );
    const requestActor = draftOperationActor(actor);
    const replay = (timestamp: string): ProjectRevisionRow | undefined => {
      const receipt = findOperationRequestRecord(
        this.database,
        requestActor,
        request,
        timestamp,
        // Older receipts hashed the exact caller order.
        (_id, _response, hash) =>
          hash === sha256Hex(JSON.stringify({ ...input, fontIds })),
      );
      if (receipt?.responseJson == null) return undefined;
      if (!this.database.projects.getOwned(projectId, actor.userId))
        throw new AppError("PROJECT_NOT_FOUND", "Project does not exist", 404);
      return JSON.parse(receipt.responseJson) as ProjectRevisionRow;
    };
    const persist = () =>
      this.persistDraftRevision(actor, input, request, replay);
    if (request === undefined) return persist();

    if (!this.database.projects.getOwned(projectId, actor.userId))
      throw new AppError("PROJECT_NOT_FOUND", "Project does not exist", 404);
    const accepted = replay(nowIso());
    if (accepted !== undefined) return accepted;

    const database = this.database.raw.location() ?? this.database;
    const key = JSON.stringify([
      requestActor.type,
      requestActor.id,
      request.operation,
      request.keyHash,
    ]);
    const saves =
      draftSavesInFlight.get(database) ?? new Map<string, DraftSaveInFlight>();
    const inFlight = saves.get(key);
    if (inFlight !== undefined) {
      if (inFlight.requestHash !== request.requestHash)
        throw new AppError(
          "IDEMPOTENCY_CONFLICT",
          "Idempotency key was reused with different inputs",
          409,
        );
      return inFlight.result;
    }
    const result = persist();
    saves.set(key, { requestHash: request.requestHash, result });
    draftSavesInFlight.set(database, saves);
    try {
      return await result;
    } finally {
      saves.delete(key);
      if (saves.size === 0) draftSavesInFlight.delete(database);
    }
  }

  private async persistDraftRevision(
    actor: ProjectActor,
    input: DraftSaveInput,
    request: OperationRequest | undefined,
    replay: (timestamp: string) => ProjectRevisionRow | undefined,
  ): Promise<ProjectRevisionRow> {
    const {
      projectId,
      version,
      displayName,
      outputs,
      changeDescription,
      conditionsVersion,
    } = input;
    assertSourceWritable(this.database);
    const drafts = new ProjectDraftOperations(
      this.database,
      this.sources.resourceLimits.maxFileCount,
      this.sources.resourceLimits.maxZipEntries,
    );
    const draft = drafts.get(actor, projectId);
    if (draft === null)
      throw new AppError("DRAFT_NOT_FOUND", "Draft does not exist", 404);
    if (draft.version !== version)
      throw new AppError(
        "DRAFT_VERSION_CONFLICT",
        "The draft has changed since it was loaded",
        409,
      );
    const documentState = new ProjectDocumentState(this.database);
    const revisionConditions = documentState.resolveRevisionConditions(
      actor,
      projectId,
      conditionsVersion,
    );
    const groups = new Map<string, typeof draft.files>();
    for (const file of draft.files) {
      const files = groups.get(file.sourceId) ?? [];
      files.push(file);
      groups.set(file.sourceId, files);
    }
    const save = (sourceId: string, timestamp: string) => {
      const current = this.database.drafts.getOwned(projectId, actor.userId);
      if (current?.version !== version)
        throw new AppError(
          "DRAFT_VERSION_CONFLICT",
          "The draft has changed since it was loaded",
          409,
        );
      const revision = new ProjectOperations(
        this.database,
      ).attachRevisionInTransaction(actor, {
        projectId,
        sourceId,
        displayName,
        entrypoint: draft.entrypoint,
        engine: draft.engine,
        parentRevisionId: current.base_revision_id,
        fontIds: input.fontIds,
        originalFilename: draft.entrypoint.split("/").at(-1) ?? "source.zip",
        outputs: outputs ?? draft.outputs,
        authoringProfile: revisionConditions.authoringProfile,
      });
      documentState.recordRevisionChange(actor, {
        projectId,
        revisionId: revision.id,
        parentRevisionId: current.base_revision_id ?? null,
        draftVersion: version,
        conditionsVersion: revisionConditions.conditionsVersion,
        description: changeDescription ?? "",
      });
      this.database.drafts.setBaseRevision(projectId, version, revision.id);
      recordOperationRequest(
        this.database,
        draftOperationActor(actor),
        request,
        revision.id,
        timestamp,
        revision,
      );
      return revision;
    };
    const [group] = groups;
    if (groups.size === 1 && group !== undefined) {
      const [sourceId, files] = group;
      const source = this.sources.resolveOwnedSource(actor.userId, sourceId);
      if (
        files.length === this.database.sources.paths(source).length &&
        files.every(({ path, sourcePath }) => path === sourcePath)
      )
        return this.database.transaction(() => {
          const timestamp = nowIso();
          return replay(timestamp) ?? save(source.id, timestamp);
        });
    }
    const limits = this.sources.zipLimits();
    // A draft can predate a lower configured file limit. Reserve for the
    // selected paths until the rebuilt tree has passed the current limits.
    const footprint = this.sources.archivePublicationFootprint({
      ...limits,
      maxFiles: draft.files.length,
      maxEntries: draft.files.length,
    });
    return withZipIntake(
      this.sources.storageRoot,
      actor.userId,
      {
        ...footprint,
        requestKey: `draft:${projectId}:${version}`,
      },
      async (directory) => {
        const input = join(directory, "input");
        await mkdir(input, { mode: 0o700 });
        let remaining = limits.maxExtractedBytes;
        for (const [sourceId, files] of groups) {
          const source = this.sources.resolveOwnedSource(
            actor.userId,
            sourceId,
          );
          const archive = this.sources.sourcePath(source);
          const info = await stat(archive);
          if (
            !info.isFile() ||
            info.size !== source.size ||
            (await sha256File(archive)) !== source.sha256
          )
            throw new AppError(
              "SOURCE_CHECKSUM_INVALID",
              "Source changed after validation",
              409,
            );
          remaining -= await extractValidatedSourceFiles(
            archive,
            input,
            files,
            {
              ...limits,
              maxExtractedBytes: remaining,
            },
          );
        }
        const files = await readDirectoryFiles(input, "", {
          files: 0,
          bytes: 0,
          maxFiles: limits.maxFiles,
          maxBytes: limits.maxExtractedBytes,
          maxFileBytes: limits.maxFileBytes,
        });
        // If another save won during preparation, return the committed
        // revision and roll back publication of this archive.
        const alreadySaved = new Error("Draft save already committed");
        let revision: ProjectRevisionRow | undefined;
        try {
          const archive = join(directory, "source.zip");
          await writeZipFiles(files, archive, limits);
          await this.sources.storeReadySourceArchive(
            actor.userId,
            archive,
            draft.files.map(({ path }) => path),
            {
              oneOffDownload: false,
              onReady: (sourceId) => {
                const timestamp = nowIso();
                revision = replay(timestamp);
                if (revision !== undefined) throw alreadySaved;
                revision = save(sourceId, timestamp);
              },
            },
          );
          if (revision === undefined)
            throw new Error("Draft revision did not commit");
          return revision;
        } catch (error) {
          if (error === alreadySaved && revision !== undefined) return revision;
          throw error;
        }
      },
    );
  }

  private requireDraftVersion(
    actor: ProjectActor,
    projectId: string,
    version: number,
    candidate: string,
  ) {
    const drafts = new ProjectDraftOperations(
      this.database,
      this.sources.resourceLimits.maxFileCount,
      this.sources.resourceLimits.maxZipEntries,
    );
    const draft = drafts.get(actor, projectId);
    if (draft === null)
      throw new AppError("DRAFT_NOT_FOUND", "Draft does not exist", 404);
    if (draft.version !== version)
      throw new AppError(
        "DRAFT_VERSION_CONFLICT",
        "The draft has changed since it was loaded",
        409,
      );
    return { drafts, draft, path: validateSourceFilePath(candidate) };
  }
}

function summarizeBuildSettings(before: DraftSnapshot, after: DraftSnapshot) {
  const changes: DraftChangeSummary["buildSettings"] = {};
  if (before.entrypoint !== after.entrypoint)
    changes.entrypoint = { before: before.entrypoint, after: after.entrypoint };
  if (before.engine !== after.engine)
    changes.engine = { before: before.engine, after: after.engine };
  if (before.outputs.includes("svg") !== after.outputs.includes("svg"))
    changes.outputs = { before: before.outputs, after: after.outputs };
  return changes;
}

function replaceExactDraftText(
  text: string,
  patch: Extract<DraftFileChange, { patch: unknown }>["patch"],
  maxBytes: number,
): Buffer {
  if (sha256Hex(text) !== patch.expectedSha256)
    throw new AppError(
      "DRAFT_PATCH_MISMATCH",
      "The draft file does not match the expected digest",
      409,
    );
  if (
    !Number.isSafeInteger(patch.expectedMatches) ||
    patch.expectedMatches < 1 ||
    patch.expectedMatches > 100 ||
    patch.original.length === 0
  )
    throw new AppError(
      "DRAFT_PATCH_INVALID",
      "Invalid patch match requirement",
      422,
    );
  let matches = 0;
  for (
    let offset = text.indexOf(patch.original);
    offset !== -1;
    offset = text.indexOf(patch.original, offset + patch.original.length)
  ) {
    if (++matches > patch.expectedMatches) break;
  }
  if (
    matches !== patch.expectedMatches ||
    countOverlappingMatches(text, patch.original, matches) !== matches
  )
    throw new AppError(
      "DRAFT_PATCH_MISMATCH",
      "The patch does not match the expected number of non-overlapping locations",
      409,
    );
  const resultBytes =
    Buffer.byteLength(text) +
    matches *
      (Buffer.byteLength(patch.replacement) -
        Buffer.byteLength(patch.original));
  if (resultBytes > maxBytes)
    throw new AppError(
      "SOURCE_FILE_SIZE",
      "Patched file exceeds the direct file limit",
      422,
    );
  return Buffer.from(
    text.replaceAll(patch.original, () => patch.replacement),
    "utf8",
  );
}

function countOverlappingMatches(
  text: string,
  value: string,
  limit: number,
): number {
  let matches = 0;
  for (
    let offset = text.indexOf(value);
    offset !== -1;
    offset = text.indexOf(value, offset + 1)
  ) {
    if (++matches > limit) break;
  }
  return matches;
}

class DraftEditReplayed extends Error {
  constructor(readonly result: DraftChangeResult) {
    super("The edit was accepted by another request");
  }
}

function draftVersionConflict(
  currentVersion: number | undefined,
  message = "The draft has changed since it was loaded",
) {
  return new AppError("DRAFT_VERSION_CONFLICT", message, 409, {
    currentVersion: currentVersion ?? null,
  });
}
