import { createReadStream } from "node:fs";
import { normalize, sep } from "node:path";
import {
  artifactStoragePath,
  bindArtifactDownloadLeases,
  ARTIFACT_DOWNLOAD_LEASE_MS,
} from "@latex-renderer/database";
import { Readable } from "node:stream";
import { AppError, newId, nowIso } from "@latex-renderer/shared";
import type { RendererApiDependencies } from "../types.js";

/**
 * A metadata-only (HEAD) request receives the GET status and headers with an
 * empty body. It holds no download lease and opens no file.
 */
export function artifactResponse(
  deps: RendererApiDependencies,
  jobId: string,
  name: string,
  metadataOnly = false,
): Response {
  const leased = deps.database.transaction(() => {
    const row = deps.database.artifacts.getDownloadable(jobId, name, {
      retentionHours: deps.artifactRetentionHours,
    });
    if (row === undefined)
      throw new AppError("ARTIFACT_NOT_FOUND", "Artifact does not exist", 404);
    if (metadataOnly) return { row, leaseId: undefined };
    const leaseId = newId("download");
    deps.database.artifacts.createLease({
      id: leaseId,
      jobId,
      artifactId: row.id,
      expiresAt: new Date(
        Date.now() + ARTIFACT_DOWNLOAD_LEASE_MS,
      ).toISOString(),
      createdAt: nowIso(),
    });
    return { row, leaseId };
  });
  const { row, leaseId } = leased,
    normalized = normalize(row.relative_path);
  if (
    normalized.startsWith("..") ||
    normalized.includes(`${sep}..${sep}`) ||
    normalized !== name
  ) {
    if (leaseId !== undefined) deps.database.artifacts.deleteLease(leaseId);
    throw new AppError(
      "ARTIFACT_PATH_INVALID",
      "Stored artifact path is invalid",
    );
  }
  let storagePath: string;
  try {
    storagePath = artifactStoragePath(deps.storageRoot, row);
  } catch (error) {
    if (leaseId !== undefined) deps.database.artifacts.deleteLease(leaseId);
    throw error;
  }
  const digestBase64 = Buffer.from(row.sha256, "hex").toString("base64");
  let body: ReadableStream | null = null;
  if (leaseId !== undefined) {
    const input = createReadStream(storagePath);
    bindArtifactDownloadLeases(deps.database.artifacts, [leaseId], input);
    body = Readable.toWeb(input) as ReadableStream;
  }
  return new Response(body, {
    headers: {
      "Content-Type": contentType(row.type),
      "Content-Length": String(row.size),
      "Content-Digest": `sha-256=:${digestBase64}:`,
      "X-Artifact-SHA256": row.sha256,
      "Content-Disposition":
        row.type === "preview"
          ? "inline"
          : `attachment; filename="${name.split("/").at(-1)?.replaceAll('"', "") ?? "artifact"}"`,
      "Cache-Control":
        "private, no-store, no-cache, max-age=0, must-revalidate",
      "Cloudflare-CDN-Cache-Control": "no-store",
      "CDN-Cache-Control": "no-store",
      Pragma: "no-cache",
      Expires: "0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
function contentType(type: string): string {
  if (type === "pdf") return "application/pdf";
  if (type === "preview") return "image/png";
  if (type === "svg") return "image/svg+xml";
  if (type === "errors" || type === "dependencies" || type === "svg_manifest")
    return "application/json; charset=utf-8";
  return "text/plain; charset=utf-8";
}
