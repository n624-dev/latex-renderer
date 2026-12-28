import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { parsePreviewVariantPath } from "@latex-renderer/contracts";
import {
  ARTIFACT_AVAILABLE_SQL,
  ARTIFACT_CURRENT_GENERATION_SQL,
  artifactAvailabilityParameters,
  jobHasKeptOutputsSql,
  type ArtifactAvailability,
} from "../artifact-availability.js";
import { JobsRepository } from "./jobs.js";

const maxPdfSourceMapPathsBytes = 32 * 1024;

export interface ArtifactRow {
  id: string;
  job_id: string;
  type: string;
  relative_path: string;
  size: number;
  sha256: string;
  created_at: string;
  storage_generation?: number | null;
}

/** Resolve the immutable generation selected by the artifact's DB transaction.
 * Null denotes the legacy output tree; never guess a generation from the disk. */
export function artifactStoragePath(
  root: string,
  row: Pick<ArtifactRow, "job_id" | "relative_path" | "storage_generation">,
): string {
  if (
    !/^job_[a-f0-9]{32}$/.test(row.job_id) ||
    row.relative_path.includes("\\") ||
    row.relative_path.includes("\0") ||
    row.relative_path
      .split("/")
      .some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Invalid stored artifact path");
  const generation = row.storage_generation;
  if (generation == null)
    return join(root, "jobs", row.job_id, "output", row.relative_path);
  if (!Number.isSafeInteger(generation) || generation <= 0)
    throw new Error("Invalid artifact generation");
  return join(
    root,
    "jobs",
    row.job_id,
    "outputs",
    String(generation),
    row.relative_path,
  );
}

function isPreviewVariant(row: Pick<ArtifactRow, "type" | "relative_path">) {
  return (
    row.type === "preview" &&
    parsePreviewVariantPath(row.relative_path) !== undefined
  );
}

export class ArtifactsRepository {
  constructor(private readonly db: DatabaseSync) {}

  isFinalJob(jobId: string): boolean {
    return (
      this.db
        .prepare("SELECT 1 FROM project_final_versions WHERE job_id=?")
        .get(jobId) !== undefined
    );
  }

  hasKeptOutputs(jobId: string): boolean {
    return (
      this.db
        .prepare(`SELECT 1 FROM jobs j WHERE id=? AND ${jobHasKeptOutputsSql}`)
        .get(jobId) !== undefined
    );
  }

  finalVersionArtifactPaths(jobId: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT a.relative_path FROM project_final_versions f
       JOIN project_final_version_artifacts a ON a.project_id=f.project_id
       WHERE f.job_id=?`,
      )
      .all(jobId) as { relative_path: string }[];
    return rows.map(({ relative_path }) => relative_path);
  }

  keptArtifactPaths(jobId: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT relative_path FROM project_final_output_matches WHERE job_id=?
       UNION SELECT relative_path FROM project_kept_output_matches WHERE job_id=?`,
      )
      .all(jobId, jobId) as { relative_path: string }[];
    return rows.map(({ relative_path }) => relative_path);
  }

  referencedGenerations(jobId: string): number[] {
    return (
      this.db
        .prepare(
          "SELECT DISTINCT storage_generation FROM artifacts WHERE job_id=? AND storage_generation IS NOT NULL",
        )
        .all(jobId) as { storage_generation: number }[]
    ).map((row) => row.storage_generation);
  }

  hasActiveTransfers(jobId: string, timestamp: string): boolean {
    return (
      this.db
        .prepare(
          "SELECT 1 FROM artifact_download_leases WHERE job_id=? AND expires_at>? LIMIT 1",
        )
        .get(jobId, timestamp) !== undefined
    );
  }

  // Publication holds an immediate transaction and has charged the Job output.
  recordSourceMap(
    artifactId: string,
    sha256: string,
    size: number,
    paths?: readonly string[],
    defaultUserStorageBytes = 1024 ** 3,
  ): void {
    let pathsJson: string | null = null;
    if (paths?.length) {
      const json = JSON.stringify(paths);
      const bytes = Buffer.byteLength(json);
      if (bytes <= maxPdfSourceMapPathsBytes) {
        const owner = this.db
          .prepare(
            "SELECT j.user_id FROM artifacts a JOIN jobs j ON j.id=a.job_id WHERE a.id=?",
          )
          .get(artifactId) as { user_id: string } | undefined;
        if (
          owner !== undefined &&
          bytes <=
            new JobsRepository(this.db).storageHeadroomForUser(
              owner.user_id,
              defaultUserStorageBytes,
            )
        )
          pathsJson = json;
      }
    }
    this.db
      .prepare(
        "INSERT INTO pdf_source_maps(artifact_id,sha256,size,paths_json) VALUES (?,?,?,?)",
      )
      .run(artifactId, sha256, size, pathsJson);
  }

  sourceMap(
    artifact: ArtifactRow,
  ): { sha256: string; size: number; paths?: readonly string[] } | undefined {
    const row = this.db
      .prepare(
        `SELECT sha256,size,
         CASE WHEN octet_length(paths_json)<=? THEN paths_json END AS paths_json
         FROM pdf_source_maps WHERE artifact_id=?`,
      )
      .get(maxPdfSourceMapPathsBytes, artifact.id) as
      { sha256: string; size: number; paths_json: string | null } | undefined;
    if (row !== undefined) {
      const paths: unknown = JSON.parse(row.paths_json ?? "null");
      return {
        sha256: row.sha256,
        size: row.size,
        ...(Array.isArray(paths) &&
        paths.every((path): path is string => typeof path === "string")
          ? { paths }
          : {}),
      };
    }
    return this.db
      .prepare(
        `SELECT synctex_sha256 AS sha256,synctex_bytes AS size FROM job_output_stages
       WHERE job_id=? AND pdf_status='succeeded' AND pdf_generation=? AND pdf_sha256=?`,
      )
      .get(
        artifact.job_id,
        artifact.storage_generation ?? null,
        artifact.sha256,
      ) as { sha256: string; size: number } | undefined;
  }

  clearOversizedSourceMapPaths(batchSize: number): void {
    // SQLite matches the literal predicate from migration 048 to its partial index.
    this.db
      .prepare(
        `UPDATE pdf_source_maps SET paths_json=NULL WHERE artifact_id IN (
           SELECT artifact_id FROM pdf_source_maps
           WHERE length(CAST(paths_json AS BLOB))>${maxPdfSourceMapPathsBytes}
           ORDER BY artifact_id LIMIT ?
         )`,
      )
      .run(batchSize);
  }

  hasPublishedPdf(jobId: string): boolean {
    return (
      this.db
        .prepare(
          "SELECT 1 FROM artifacts WHERE job_id=? AND type='pdf' AND relative_path='result.pdf' LIMIT 1",
        )
        .get(jobId) !== undefined
    );
  }

  hasPublishedLog(jobId: string, relativePath: string): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM artifacts a WHERE a.job_id=? AND a.relative_path=? AND a.type='log' AND ${ARTIFACT_CURRENT_GENERATION_SQL}`,
        )
        .get(jobId, relativePath) !== undefined
    );
  }

  recordedPdf(jobId: string): ArtifactRow | undefined {
    return this.recordedArtifact(jobId, "pdf", "result.pdf");
  }

  recordedSvgManifest(jobId: string): ArtifactRow | undefined {
    return this.recordedArtifact(jobId, "svg_manifest", "svg/manifest.json");
  }

  private recordedArtifact(
    jobId: string,
    type: string,
    relativePath: string,
  ): ArtifactRow | undefined {
    return this.db
      .prepare(
        "SELECT * FROM artifacts WHERE job_id=? AND type=? AND relative_path=?",
      )
      .get(jobId, type, relativePath) as ArtifactRow | undefined;
  }

  listRecorded(jobId: string, includeVariants = false): ArtifactRow[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM artifacts WHERE job_id=? ORDER BY relative_path",
        )
        .all(jobId) as unknown as ArtifactRow[]
    ).filter((row) => includeVariants || !isPreviewVariant(row));
  }

  // A single read per history page. Other outputs (including logs and
  // preview variants) count toward the archive without listing their paths.
  availableResults(jobIds: string[], policy: ArtifactAvailability) {
    type Result = { pdf: boolean; svg: string[] };
    const results = new Map<string, Result>();
    if (!jobIds.length) return results;
    const rows = this.db
      .prepare(
        `SELECT DISTINCT a.job_id, CASE WHEN a.type='svg' OR a.relative_path='result.pdf'
        THEN a.relative_path END AS path FROM artifacts a JOIN jobs j ON j.id=a.job_id
        WHERE a.job_id IN (${jobIds.map(() => "?").join(",")}) AND ${ARTIFACT_AVAILABLE_SQL}
        ORDER BY path`,
      )
      .all(artifactAvailabilityParameters(policy), ...jobIds);
    for (const { job_id, path } of rows as unknown as {
      job_id: string;
      path: string | null;
    }[]) {
      const result: Result = results.get(job_id) ?? { pdf: false, svg: [] };
      if (path === "result.pdf") result.pdf = true;
      else if (path) result.svg.push(path);
      results.set(job_id, result);
    }
    return results;
  }

  /** Pages with another size than 150 DPI are left out: clients read
   * `previews/page-N.png` rows as the pages of the PDF. */
  listDownloadable(
    jobId: string,
    policy: ArtifactAvailability = {},
  ): ArtifactRow[] {
    return this.listAvailable(jobId, policy).filter(
      (row) => !isPreviewVariant(row),
    );
  }

  listPreviewVariants(
    jobId: string,
    policy: ArtifactAvailability = {},
  ): ArtifactRow[] {
    return this.listAvailable(jobId, policy).filter(isPreviewVariant);
  }

  private listAvailable(
    jobId: string,
    policy: ArtifactAvailability,
  ): ArtifactRow[] {
    return this.db
      .prepare(
        `SELECT a.id,a.job_id,a.type,a.relative_path,a.size,a.sha256,a.created_at,a.storage_generation FROM artifacts a
      JOIN jobs j ON j.id=a.job_id WHERE a.job_id=? AND ${ARTIFACT_AVAILABLE_SQL} ORDER BY a.relative_path`,
      )
      .all(
        artifactAvailabilityParameters(policy),
        jobId,
      ) as unknown as ArtifactRow[];
  }

  getDownloadable(
    jobId: string,
    relativePath: string,
    policy: ArtifactAvailability = {},
  ): ArtifactRow | undefined {
    return this.db
      .prepare(
        `SELECT a.id,a.job_id,a.type,a.relative_path,a.size,a.sha256,a.created_at,a.storage_generation FROM artifacts a
      JOIN jobs j ON j.id=a.job_id WHERE a.job_id=? AND a.relative_path=? AND ${ARTIFACT_AVAILABLE_SQL}`,
      )
      .get(
        artifactAvailabilityParameters(policy),
        jobId,
        relativePath,
      ) as unknown as ArtifactRow | undefined;
  }

  createLease(input: {
    id: string;
    jobId: string;
    artifactId: string;
    expiresAt: string;
    createdAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO artifact_download_leases(id,job_id,artifact_id,expires_at,created_at) VALUES (?,?,?,?,?)`,
      )
      .run(
        input.id,
        input.jobId,
        input.artifactId,
        input.expiresAt,
        input.createdAt,
      );
  }

  deleteLease(id: string): void {
    this.db.prepare("DELETE FROM artifact_download_leases WHERE id=?").run(id);
  }

  renewLease(id: string, timestamp: string, expiresAt: string): boolean {
    return (
      this.db
        .prepare(
          "UPDATE artifact_download_leases SET expires_at=? WHERE id=? AND expires_at>?",
        )
        .run(expiresAt, id, timestamp).changes === 1
    );
  }

  insert(input: ArtifactRow): void {
    this.db
      .prepare(
        `INSERT INTO artifacts(id,job_id,type,relative_path,size,sha256,created_at,storage_generation) VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(
        input.id,
        input.job_id,
        input.type,
        input.relative_path,
        input.size,
        input.sha256,
        input.created_at,
        input.storage_generation ?? null,
      );
  }

  /** Replace only the immutable storage pointer. Existing transfer leases keep
   * their artifact ID; old generations are not removed while they may be read. */
  publishStage(input: ArtifactRow): void {
    if (!input.relative_path.startsWith("svg/")) {
      this.insert(input);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO artifacts(id,job_id,type,relative_path,size,sha256,created_at,storage_generation)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(job_id,relative_path) DO UPDATE SET
      type=excluded.type,size=excluded.size,sha256=excluded.sha256,created_at=excluded.created_at,
      storage_generation=excluded.storage_generation,storage_available=1`,
      )
      .run(
        input.id,
        input.job_id,
        input.type,
        input.relative_path,
        input.size,
        input.sha256,
        input.created_at,
        input.storage_generation ?? null,
      );
  }
}
