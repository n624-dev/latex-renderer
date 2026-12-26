import { createReadStream } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { basename, normalize, sep } from "node:path";
import { staleExportDescriptor } from "@latex-renderer/contracts";
import {
  artifactStoragePath,
  artifactHoursForJob,
  artifactRetentionExpiresAt,
  bindArtifactDownloadLeases,
  ARTIFACT_DOWNLOAD_LEASE_MS,
  ProjectOperations,
  waitForPreview,
  type ArtifactRow,
  type JobRow,
} from "@latex-renderer/database";
import {
  assertRevisionJobMatch,
  DocumentRequirementInventory,
  jobQualityReport,
  openVerifiedDownload,
  openVerifiedProjectSource,
  renderJobManifest,
  requireMatchingJobPdf,
  webArtifactRoute,
} from "@latex-renderer/renderer-core";
import { addAbortSignal, Readable } from "node:stream";
import { AppError, newId, nowIso, sha256Hex } from "@latex-renderer/shared";
import yazl from "yazl";
import type { AdminDependencies, AppActor } from "../types.js";

const PREVIEW_NAME = /^page-[0-9]{1,3}\.png$/;

/**
 * Caller must first apply admin scope or same-user Job authorization.
 *
 * In every response below, a metadata-only (HEAD) request receives the GET
 * status and headers with an empty body. It holds no download lease and opens
 * no file.
 */
export async function adminPreviewResponse(
  deps: AdminDependencies,
  actor: AppActor,
  jobId: string,
  name: string,
  signal: AbortSignal,
  expectedSha256?: string,
  metadataOnly = false,
): Promise<Response> {
  if (
    !/^job_[a-f0-9]{32}$/.test(jobId) ||
    !deps.database.jobs.getVisible(jobId) ||
    !PREVIEW_NAME.test(name)
  )
    throw new AppError("ARTIFACT_NOT_FOUND", "Artifact does not exist", 404);
  if (expectedSha256 !== undefined)
    return adminArtifactResponse(
      deps,
      actor,
      jobId,
      name,
      true,
      false,
      { expectedSha256 },
      metadataOnly,
    );
  const row = await waitForPreview(
    deps.database,
    jobId,
    Number(name.slice(5, -4)),
    { retentionHours: deps.artifactRetentionHours ?? 24 },
    { signal },
  );
  return adminArtifactResponse(
    deps,
    actor,
    jobId,
    row.relative_path.slice("previews/".length),
    true,
    true,
    undefined,
    metadataOnly,
  );
}

export function adminArtifactsArchiveResponse(
  deps: AdminDependencies,
  actor: AppActor,
  jobId: string,
  metadataOnly = false,
): Response {
  if (!/^job_[a-f0-9]{32}$/.test(jobId))
    throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
  const leased = deps.database.transaction(() => {
    const job = deps.database.jobs.getVisible(jobId);
    if (
      job === undefined ||
      job.deletion_status !== "retained" ||
      ["deleting", "deleted", "expired"].includes(job.status) ||
      (!deps.database.artifacts.isFinalJob(jobId) &&
        isPastRetention(
          deps,
          job,
          deps.database.outputStages.retentionStart(
            jobId,
            job.completed_at ?? job.updated_at,
          ),
        ))
    )
      throw new AppError(
        "ARTIFACT_NOT_AVAILABLE",
        "Artifacts are no longer available",
        410,
      );
    const rows = deps.database.artifacts.listDownloadable(jobId, {
      retentionHours: deps.artifactRetentionHours ?? 24,
    });
    if (rows.length === 0)
      throw new AppError(
        "ARTIFACT_NOT_FOUND",
        "No downloadable artifacts exist",
        404,
      );
    for (const row of rows) {
      assertStoredArtifactPath(row.relative_path);
      artifactStoragePath(deps.storageRoot, row);
    }
    const leases = metadataOnly
      ? []
      : rows.map((row) => leaseArtifact(deps, row));
    deps.database.audit({
      actorType: actor.type,
      actorId: actor.id,
      action: "admin.artifacts.archive_downloaded",
      targetType: "job",
      targetId: jobId,
      result: "success",
      metadata: {
        count: rows.length,
        size: rows.reduce((total, row) => total + row.size, 0),
        ...(metadataOnly ? { method: "HEAD" } : {}),
      },
    });
    return { rows, leases };
  });
  const filename = `${jobId}-artifacts.zip`;
  if (metadataOnly)
    return new Response(null, { headers: archiveHeaders(filename) });
  return artifactArchiveResponse(deps, filename, leased.leases, (archive) => {
    for (const row of leased.rows) {
      archive.addFile(
        artifactStoragePath(deps.storageRoot, row),
        row.relative_path,
        { compress: false },
      );
    }
  });
}

export async function projectBundleResponse(
  deps: AdminDependencies,
  actor: AppActor,
  projectId: string,
  revisionId: string,
  readJob: () => JobRow,
  digests: {
    pdf: string;
    manifest: string | undefined;
    report: string | undefined;
  },
  signal: AbortSignal,
): Promise<Response> {
  const { database, storageRoot } = deps;
  const retentionHours = deps.artifactRetentionHours ?? 24;
  const projects = new ProjectOperations(database);
  const readTarget = () => {
    const { revision, source } = projects.revision(
      actor,
      projectId,
      revisionId,
    );
    const job = readJob();
    assertRevisionJobMatch(job, revision, source);
    const pdf = requireMatchingJobPdf(
      database,
      job.id,
      digests.pdf,
      retentionHours,
    );
    return { source, job, pdf };
  };
  const { source, job, pdf } = readTarget();
  const manifestInventory = await new DocumentRequirementInventory(
    deps.environmentRoot ?? "/var/lib/latex-renderer/environment",
    deps.rendererVersion,
  ).reference(job.runtime_digest);
  const pdfUnavailable = () =>
    new AppError("PDF_UNAVAILABLE", "The canonical PDF is not available", 410);
  const sourceFile = await openVerifiedProjectSource(
    storageRoot,
    source,
    signal,
  );
  let pdfFile: FileHandle | undefined;
  try {
    const file = await openVerifiedDownload(
      artifactStoragePath(storageRoot, pdf),
      pdf,
      signal,
      pdfUnavailable,
    );
    pdfFile = file;
    // Recheck authorization and retention after the asynchronous file reads.
    const { lease, manifest, report } = database.transaction(() => {
      const current = readTarget();
      if (current.pdf.id !== pdf.id) throw pdfUnavailable();
      const evidence = renderJobManifest(
        database,
        current.job,
        retentionHours,
        deps.publicOrigin,
        // The export bundle is for reproduction, so it carries full evidence.
        { inventory: manifestInventory, extendedEvidence: true },
      );
      const manifest = Buffer.from(JSON.stringify(evidence));
      const inspection = jobQualityReport(database, pdf);
      const report = inspection === null ? null : Buffer.from(inspection.json);
      if (
        (digests.manifest !== undefined &&
          (sha256Hex(manifest) !== digests.manifest ||
            (digests.report === undefined && report !== null))) ||
        (digests.report !== undefined &&
          (report === null || sha256Hex(report) !== digests.report))
      )
        throw new AppError(
          staleExportDescriptor.code,
          staleExportDescriptor.message,
          409,
        );
      const lease = leaseArtifact(deps, pdf);
      return { lease, manifest, report };
    });
    return artifactArchiveResponse(
      deps,
      `${revisionId}-${pdf.job_id}.zip`,
      [lease],
      (archive, output) => {
        for (const [handle, name, size] of [
          [file, "result.pdf", pdf.size],
          [sourceFile, "source.zip", source.size],
        ] as const) {
          const input = handle.createReadStream({ start: 0 });
          input.once("error", (error) => output.destroy(error));
          output.once("close", () => input.destroy());
          archive.addReadStream(input, name, { compress: false, size });
        }
        archive.addBuffer(manifest, "production-manifest.json");
        if (report !== null) archive.addBuffer(report, "quality-report.json");
      },
      signal,
    );
  } catch (error) {
    await Promise.allSettled([sourceFile.close(), pdfFile?.close()]);
    throw error;
  }
}

function leaseArtifact(deps: AdminDependencies, row: ArtifactRow): string {
  const id = newId("download");
  deps.database.artifacts.createLease({
    id,
    jobId: row.job_id,
    artifactId: row.id,
    expiresAt: new Date(Date.now() + ARTIFACT_DOWNLOAD_LEASE_MS).toISOString(),
    createdAt: nowIso(),
  });
  return id;
}

function artifactArchiveResponse(
  deps: AdminDependencies,
  filename: string,
  leases: readonly string[],
  fill: (archive: yazl.ZipFile, output: Readable) => void,
  signal?: AbortSignal,
): Response {
  const archive = new yazl.ZipFile();
  const output = archive.outputStream as unknown as Readable;
  const cleanup = bindArtifactDownloadLeases(
    deps.database.artifacts,
    leases,
    output,
  );
  // yazl emits file stat/read failures on ZipFile, not just outputStream.
  // Install handlers before addFile/end and propagate failure to the response.
  archive.on("error", (error: Error) => {
    output.destroy(error);
    cleanup();
  });
  try {
    signal?.throwIfAborted();
    if (signal) addAbortSignal(signal, output);
    fill(archive, output);
    archive.end();
  } catch (error) {
    output.destroy();
    cleanup();
    throw error;
  }
  // Pull chunks so canceling cannot race a pending Node 'data' event.
  const chunks = output[
    Symbol.asyncIterator
  ]() as AsyncIterableIterator<Uint8Array>;
  let canceled = false;
  const responseBody = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const chunk = await chunks.next();
        if (canceled) return;
        if (chunk.done) controller.close();
        else controller.enqueue(chunk.value);
      },
      async cancel() {
        canceled = true;
        output.destroy();
        cleanup();
        await chunks.return?.();
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(responseBody, { headers: archiveHeaders(filename) });
}

function archiveHeaders(filename: string): Record<string, string> {
  return {
    "Content-Type": "application/zip",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "private, no-store, no-cache, max-age=0, must-revalidate",
    "Cloudflare-CDN-Cache-Control": "no-store",
    "CDN-Cache-Control": "no-store",
    Pragma: "no-cache",
    Expires: "0",
    "X-Content-Type-Options": "nosniff",
  };
}

export function adminArtifactResponse(
  deps: AdminDependencies,
  actor: AppActor,
  jobId: string,
  name: string,
  preview: boolean,
  inline: boolean,
  request?: {
    range?: string | undefined;
    ifRange?: string | undefined;
    expectedSha256?: string | undefined;
  },
  metadataOnly = false,
): Response {
  if (!/^job_[a-f0-9]{32}$/.test(jobId))
    throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
  const relativePath = preview ? `previews/${name}` : name;
  if (
    webArtifactRoute(relativePath) !==
    (preview ? relativePath : `artifacts/${name}`)
  )
    throw new AppError("ARTIFACT_NOT_FOUND", "Artifact does not exist", 404);
  const leased = deps.database.transaction(() => {
    const job = deps.database.jobs.getVisible(jobId);
    if (
      job === undefined ||
      job.deletion_status !== "retained" ||
      ["deleting", "deleted", "expired"].includes(job.status) ||
      (isPastRetention(
        deps,
        job,
        deps.database.outputStages.retentionStart(
          jobId,
          job.completed_at ?? job.updated_at,
        ),
        preview ? "preview" : name.endsWith("compile.log") ? "log" : undefined,
      ) &&
        !deps.database.artifacts
          .finalVersionArtifactPaths(jobId)
          .includes(relativePath))
    )
      throw new AppError(
        "ARTIFACT_NOT_AVAILABLE",
        "Artifact is no longer available",
        410,
      );
    const row = deps.database.artifacts.getDownloadable(jobId, relativePath, {
      retentionHours: deps.artifactRetentionHours ?? 24,
    });
    if (row === undefined)
      throw new AppError("ARTIFACT_NOT_FOUND", "Artifact does not exist", 404);
    if (
      request?.expectedSha256 !== undefined &&
      request.expectedSha256 !== row.sha256
    )
      throw new AppError(
        staleExportDescriptor.code,
        "Artifact changed. Call get_render_artifacts again.",
        409,
      );
    assertStoredArtifactPath(row.relative_path, relativePath);
    const path = artifactStoragePath(deps.storageRoot, row);
    const etag =
      request && row.type === "pdf" ? `"sha256:${row.sha256}"` : undefined;
    const range =
      etag && (request?.ifRange === undefined || request.ifRange === etag)
        ? pdfByteRange(request?.range, row.size)
        : undefined;
    if (range === "unsatisfied") return { row, etag, range } as const;
    const leaseId = metadataOnly ? undefined : leaseArtifact(deps, row);
    deps.database.audit({
      actorType: actor.type,
      actorId: actor.id,
      action: inline ? "admin.artifact.viewed" : "admin.artifact.downloaded",
      targetType: "job",
      targetId: jobId,
      result: "success",
      metadata: {
        relativePath,
        size: row.size,
        sha256: row.sha256,
        ...(metadataOnly ? { method: "HEAD" } : {}),
      },
    });
    return { row, path, leaseId, etag, range } as const;
  });
  const cache = {
    "Cache-Control":
      "private, no-store, no-cache, max-age=0, must-revalidate, no-transform",
    "Cloudflare-CDN-Cache-Control": "no-store",
    "CDN-Cache-Control": "no-store",
    Pragma: "no-cache",
    Expires: "0",
    "X-Content-Type-Options": "nosniff",
    ...(leased.etag ? { ETag: leased.etag, "Accept-Ranges": "bytes" } : {}),
  };
  if (leased.range === "unsatisfied")
    return new Response(null, {
      status: 416,
      headers: {
        ...cache,
        "Content-Range": `bytes */${leased.row.size}`,
        "Content-Length": "0",
      },
    });
  const { range } = leased;
  let body: ReadableStream | null = null;
  if (leased.leaseId !== undefined) {
    const input = createReadStream(leased.path, range);
    bindArtifactDownloadLeases(
      deps.database.artifacts,
      [leased.leaseId],
      input,
    );
    body = Readable.toWeb(input) as ReadableStream;
  }
  const digest = Buffer.from(leased.row.sha256, "hex").toString("base64"),
    disposition =
      inline && ["pdf", "preview"].includes(leased.row.type)
        ? "inline"
        : "attachment";
  return new Response(body, {
    status: range ? 206 : 200,
    headers: {
      ...cache,
      "Content-Type": artifactContentType(leased.row.type),
      "Content-Length": String(
        range ? range.end - range.start + 1 : leased.row.size,
      ),
      ...(range
        ? {
            "Content-Range": `bytes ${range.start}-${range.end}/${leased.row.size}`,
            "Repr-Digest": `sha-256=:${digest}:`,
          }
        : { "Content-Digest": `sha-256=:${digest}:` }),
      "X-Artifact-SHA256": leased.row.sha256,
      "Content-Disposition": `${disposition}; filename="${basename(name).replaceAll('"', "")}"`,
    },
  });
}

function pdfByteRange(header: string | undefined, size: number) {
  // Ignore unsupported units, malformed fields and multiple ranges. The
  // browser viewer uses one contiguous range in each request.
  if (!header || header.length > 1024) return;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (size === 0 || suffix === 0) return "unsatisfied" as const;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]),
    end = match[2] ? Number(match[2]) : size - 1;
  if (match[2] && end < start) return;
  if (start >= size) return "unsatisfied" as const;
  return { start, end: Math.min(end, size - 1) };
}

function assertStoredArtifactPath(path: string, expected = path): void {
  const normalized = normalize(path);
  if (
    normalized.startsWith("..") ||
    normalized.includes(`${sep}..${sep}`) ||
    normalized.startsWith(sep) ||
    normalized !== path ||
    normalized !== expected
  )
    throw new AppError(
      "ARTIFACT_PATH_INVALID",
      "Stored artifact path is invalid",
    );
}

export function artifactContentType(type: string): string {
  if (type === "pdf") return "application/pdf";
  if (type === "preview") return "image/png";
  if (type === "svg") return "image/svg+xml";
  if (type === "errors" || type === "dependencies" || type === "svg_manifest")
    return "application/json; charset=utf-8";
  return "text/plain; charset=utf-8";
}

export function retentionExpiresAt(
  deps: AdminDependencies,
  job: JobRow,
  terminalAt: string,
  auxiliary?: "preview" | "log",
): string {
  return artifactRetentionExpiresAt(
    terminalAt,
    artifactHoursForJob(job, deps.artifactRetentionHours, auxiliary),
  );
}

function isPastRetention(
  deps: AdminDependencies,
  job: JobRow,
  terminalAt: string,
  auxiliary?: "preview" | "log",
): boolean {
  return (
    Date.parse(retentionExpiresAt(deps, job, terminalAt, auxiliary)) <=
    Date.now()
  );
}
