import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type {
  PdfInspectionInput,
  RendererRelayDownloadTarget,
} from "@latex-renderer/contracts";
import {
  waitForPreview,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  RendererArtifactReads,
  artifactMimeType,
  compareJobPdfInspections,
  inspectJobPdf,
  previewPage,
  renderArtifactExpiry,
  renderJobManifest,
  requireMatchingJobPdf,
  resourceUri,
  type RendererSavedSources,
  type RendererSourceStore,
} from "@latex-renderer/renderer-core";
import { AppError, nowIso } from "@latex-renderer/shared";
import { assertReadableJob } from "./job-access.js";
import { requireScope, type RemoteMcpIdentity } from "./oauth.js";
import { enforceRateLimit, projectActor } from "./operation-policy.js";

export interface RemoteArtifactContent {
  jobId: string;
  relativePath: string;
  mimeType: string;
  size: number;
  sha256: string;
  bytes: Buffer;
}

export class RemoteArtifacts {
  private readonly artifactReads: RendererArtifactReads;

  constructor(
    private readonly database: RendererDatabase,
    storageRoot: string,
    private readonly sources: RendererSourceStore,
    private readonly savedSources: RendererSavedSources,
    private readonly publicOrigin: string,
    private readonly artifactRetentionHours: number,
    private readonly maxInlineArtifactBytes: number,
  ) {
    this.artifactReads = new RendererArtifactReads(
      database,
      storageRoot,
      artifactRetentionHours,
      maxInlineArtifactBytes,
      true,
    );
  }

  renderManifest(identity: RemoteMcpIdentity, jobId: string) {
    requireScope(identity.scopes, "mcp:read");
    return renderJobManifest(
      this.database,
      assertReadableJob(this.database, identity.userId, jobId),
      this.artifactRetentionHours,
      this.publicOrigin,
    );
  }

  async diagnostics(
    identity: RemoteMcpIdentity,
    jobId: string,
    stage?: "pdf" | "svg",
    offset?: number,
    limit?: number,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return this.artifactReads.diagnostics(
      assertReadableJob(this.database, identity.userId, jobId),
      stage,
      offset,
      limit,
    );
  }

  async readRenderLog(
    identity: RemoteMcpIdentity,
    jobId: string,
    stage: "pdf" | "svg",
    startByte?: number,
    startLine?: number,
    sha256?: string,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return this.artifactReads.readRenderLog(
      assertReadableJob(this.database, identity.userId, jobId),
      stage,
      startByte,
      startLine,
      sha256,
    );
  }

  pdfInspection(
    identity: RemoteMcpIdentity,
    jobId: string,
    sha256: string,
    request = false,
    params?: PdfInspectionInput,
    cursor?: string,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return inspectJobPdf(this.database, jobId, sha256, {
      readJob: () =>
        assertReadableJob(this.database, identity.userId, jobId, {
          provisionPrincipal: false,
        }),
      sources: this.sources,
      retentionHours: this.artifactRetentionHours,
      request,
      params,
      cursor,
    });
  }

  comparePdfInspections(
    identity: RemoteMcpIdentity,
    before: { jobId: string; pdfSha256: string },
    after: { jobId: string; pdfSha256: string },
  ) {
    return compareJobPdfInspections(
      before,
      after,
      ({ jobId, pdfSha256 }) => this.pdfInspection(identity, jobId, pdfSha256),
      (jobId) => assertReadableJob(this.database, identity.userId, jobId),
    );
  }

  previewPages(
    identity: RemoteMcpIdentity,
    jobId: string,
    pdfSha256: string,
    requested: number[],
  ) {
    requireScope(identity.scopes, "mcp:read");
    const job = assertReadableJob(this.database, identity.userId, jobId);
    if (
      requested.length < 1 ||
      requested.length > 8 ||
      new Set(requested).size !== requested.length ||
      requested.some(
        (page) => !Number.isSafeInteger(page) || page < 1 || page > 100,
      )
    )
      throw new AppError(
        "PREVIEW_PAGE_INVALID",
        "Select 1 to 8 distinct PDF pages",
        400,
      );
    const policy = { retentionHours: this.artifactRetentionHours };
    return this.database.transaction(() => {
      const target = {
        jobId,
        projectRevisionId: job.project_revision_id,
        pdfSha256,
      };
      const expired = this.database.previews.expiration(jobId, policy);
      if (expired)
        return {
          ...target,
          pageCount: null,
          pages: requested.map((page) => ({
            page,
            state: "expired" as const,
            sha256: null,
            resourceUri: null,
            errorCode: expired.code,
            retryable: false,
          })),
        };
      const pdf = requireMatchingJobPdf(
        this.database,
        jobId,
        pdfSha256,
        this.artifactRetentionHours,
      );
      const document = this.database.previews.document(jobId);
      const available = this.database.artifacts.listDownloadable(jobId, policy);
      const pages = requested.map((page) => {
        const ready = available.find(
          (artifact) => artifact.relative_path === `previews/page-${page}.png`,
        );
        if (ready)
          return {
            page,
            state: "ready" as const,
            sha256: ready.sha256,
            resourceUri:
              ready.size <= this.maxInlineArtifactBytes
                ? resourceUri(jobId, ready.relative_path)
                : null,
            errorCode: null,
            retryable: false,
          };
        try {
          this.database.previews.request(jobId, page, nowIso(), policy);
          return {
            page,
            state: "pending" as const,
            sha256: null,
            resourceUri: null,
            errorCode: null,
            retryable: true,
          };
        } catch (error) {
          if (!(error instanceof AppError)) throw error;
          const busy = error.code === "PREVIEW_QUEUE_FULL";
          return {
            page,
            state: busy
              ? ("busy" as const)
              : error.code === "PREVIEW_FAILED"
                ? ("failed" as const)
                : error.code === "PREVIEW_EXPIRED"
                  ? ("expired" as const)
                  : ("unavailable" as const),
            sha256: null,
            resourceUri: null,
            errorCode:
              typeof error.details?.previewErrorCode === "string"
                ? error.details.previewErrorCode
                : error.code,
            retryable: busy || error.details?.retryable === true,
          };
        }
      });
      return {
        ...target,
        pageCount:
          document?.pdf_sha256 === pdf.sha256 ? document.page_count : null,
        pages,
      };
    });
  }

  async artifact(
    identity: RemoteMcpIdentity,
    jobId: string,
    relativePath: string,
  ): Promise<RemoteArtifactContent> {
    requireScope(identity.scopes, "mcp:read");
    assertReadableJob(this.database, identity.userId, jobId);
    let artifact = this.database.artifacts.getDownloadable(
      jobId,
      relativePath,
      { retentionHours: this.artifactRetentionHours },
    );
    const page = /^previews\/page-[1-9][0-9]*\.png$/.test(relativePath)
      ? previewPage(relativePath)
      : null;
    if (page !== null) {
      const candidates = this.database.artifacts
        .listDownloadable(jobId, {
          retentionHours: this.artifactRetentionHours,
        })
        .filter(
          (item) =>
            item.type === "preview" && previewPage(item.relative_path) === page,
        );
      if (candidates.length > 1)
        throw new AppError("INVALID_PREVIEW", "Preview page is ambiguous", 409);
      artifact =
        candidates[0] ??
        (await waitForPreview(this.database, jobId, page, {
          retentionHours: this.artifactRetentionHours,
        }));
    }
    if (artifact === undefined)
      throw new AppError("ARTIFACT_NOT_FOUND", "Artifact does not exist", 404);
    return this.artifactReads.content(artifact);
  }

  async relayDownload(
    identity: RemoteMcpIdentity,
    target: RendererRelayDownloadTarget,
    offset: number,
    limit: number,
  ) {
    requireScope(identity.scopes, "mcp:read");
    enforceRateLimit(this.database, identity.userId, "relay_download", 500);
    const mime =
      target.kind === "source"
        ? "application/zip"
        : artifactMimeType(target.path === "result.pdf" ? "pdf" : "preview");
    const readSegment = async (path: string, size: number) => {
      if (
        !Number.isSafeInteger(size) ||
        size < 0 ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset > size ||
        !Number.isSafeInteger(limit) ||
        limit < 0 ||
        limit > 512 * 1024
      )
        throw new AppError(
          "INVALID_ARTIFACT_RANGE",
          "Artifact range is invalid",
          416,
        );
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const metadata = await file.stat();
        if (!metadata.isFile() || metadata.size !== size)
          throw new AppError(
            "ARTIFACT_UNAVAILABLE",
            "Artifact does not match its stored metadata",
            409,
          );
        const length = Math.min(limit, size - offset),
          bytes = Buffer.alloc(length);
        let received = 0;
        while (received < length) {
          const { bytesRead } = await file.read(
            bytes,
            received,
            length - received,
            offset + received,
          );
          if (bytesRead === 0)
            throw new AppError(
              "ARTIFACT_UNAVAILABLE",
              "Artifact ended before the requested range",
              409,
            );
          received += bytesRead;
        }
        return {
          sha256: target.sha256,
          size,
          offset,
          mimeType: mime,
          data: bytes.toString("base64"),
        };
      } finally {
        await file.close();
      }
    };
    if (target.kind === "source") {
      const { source, path } = this.savedRevisionSource(
        identity,
        target.projectId,
        target.revisionId,
      );
      if (source.sha256 !== target.sha256)
        throw new AppError(
          "ARTIFACT_NOT_FOUND",
          "Artifact does not exist",
          404,
        );
      return readSegment(path, source.size);
    }
    assertReadableJob(this.database, identity.userId, target.jobId);
    const artifact = this.database.artifacts.getDownloadable(
      target.jobId,
      target.path,
      { retentionHours: this.artifactRetentionHours },
    );
    if (!artifact || artifact.sha256 !== target.sha256)
      throw new AppError("ARTIFACT_NOT_FOUND", "Artifact does not exist", 404);
    return this.artifactReads.withArtifactLease(artifact, (path) =>
      readSegment(path, artifact.size),
    );
  }

  projectDelivery(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string,
    jobId?: string,
  ) {
    const { source, revision, entrypoint, engine } = this.savedRevisionSource(
      identity,
      projectId,
      revisionId,
    );
    const url = (path: string) =>
      new URL(`/app/api/v1/${path}`, this.publicOrigin).href;
    const sourceZip = {
      size: source.size,
      sha256: source.sha256,
      filename: `${revisionId}.zip`,
      availability: "available" as const,
      mimeType: "application/zip",
      downloadUrl: url(
        `projects/${projectId}/revisions/${revisionId}/source.zip`,
      ),
    };
    if (jobId === undefined) return { ...revision, sourceZip, pdf: null };
    const job = assertReadableJob(this.database, identity.userId, jobId);
    if (
      job.project_revision_id !== revisionId ||
      job.source_id !== source.id ||
      job.source_sha256 !== source.sha256 ||
      job.entrypoint !== entrypoint ||
      job.engine !== engine
    )
      throw new AppError(
        "DELIVERY_TARGET_MISMATCH",
        "The Job does not match the requested saved Source and revision",
        409,
      );
    const pdf = this.database.artifacts.getDownloadable(jobId, "result.pdf", {
      retentionHours: this.artifactRetentionHours,
    });
    const expiresAt =
      pdf !== undefined || job.completed_at !== null
        ? renderArtifactExpiry(this.database, job, this.artifactRetentionHours)
        : null;
    return {
      ...revision,
      sourceZip,
      pdf:
        pdf === undefined
          ? {
              jobId,
              availability:
                job.status === "expired" ||
                (expiresAt !== null && expiresAt <= nowIso())
                  ? ("expired" as const)
                  : ["queued", "validating", "running"].includes(job.status)
                    ? ("pending" as const)
                    : ("unavailable" as const),
              status: job.status,
            }
          : {
              jobId,
              availability: "available" as const,
              status: job.status,
              size: pdf.size,
              sha256: pdf.sha256,
              filename: "result.pdf",
              mimeType: "application/pdf",
              expiresAt: renderArtifactExpiry(
                this.database,
                job,
                this.artifactRetentionHours,
              ),
              inlineMaxBytes: this.maxInlineArtifactBytes,
              manifestResourceUri: `latex-renderer://jobs/${jobId}/manifest/${pdf.sha256}`,
              downloadUrl: url(`jobs/${jobId}/artifacts/result.pdf`),
              resourceUri:
                pdf.size <= this.maxInlineArtifactBytes
                  ? resourceUri(jobId, "result.pdf")
                  : null,
            },
    };
  }

  private savedRevisionSource(
    identity: RemoteMcpIdentity,
    projectId: string,
    revisionId: string,
  ) {
    requireScope(identity.scopes, "mcp:read");
    return this.savedSources.revisionSource(
      projectActor(identity),
      projectId,
      revisionId,
    );
  }
}
