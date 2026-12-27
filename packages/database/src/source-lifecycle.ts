import { lstatSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { maintenanceMode } from "./maintenance.js";
import { AppError, newId } from "@latex-renderer/shared";
import type { RendererDatabase, SourceRow } from "./index.js";
import {
  assertMinimumFreeStorage,
  assertUserStorageQuota,
  type RenderStorageLimits,
} from "./render-admission.js";

/** Source preparation remains available in reject-new-jobs, but not in
 * read-only/lockdown or unknown modes. Recheck before durable publication. */
export function assertSourceWritable(
  database: Pick<RendererDatabase, "settings">,
): void {
  const mode = maintenanceMode(database);
  if (mode !== "normal" && mode !== "reject-new-jobs")
    throw new AppError(
      "MAINTENANCE",
      "Source writes are temporarily unavailable",
      503,
    );
}

export function sourceStoragePath(root: string, key: string): string {
  if (isAbsolute(key) || key.split("/").includes(".."))
    throw new AppError(
      "SOURCE_STORAGE_INVALID",
      "Source storage path is invalid",
      500,
    );
  return join(root, key);
}

/** Check the immutable file before promising that no transfer is needed.
 * Keep this metadata probe synchronous with the reuse decision. Extraction
 * and download still verify the archive hash. */
export function sourceArchivePresent(
  root: string,
  source: Pick<SourceRow, "storage_key" | "size">,
): boolean {
  const path = sourceStoragePath(root, source.storage_key);
  try {
    const info = lstatSync(path, { throwIfNoEntry: false });
    return info?.isFile() === true && info.size === source.size;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOTDIR" || code === "ELOOP") return false;
    throw error;
  }
}

export function assertSourceArchivePresent(
  root: string,
  source: Pick<SourceRow, "storage_key" | "size">,
): void {
  if (!sourceArchivePresent(root, source))
    throw new AppError("SOURCE_NOT_READY", "Source is not ready", 409);
}

type SourceReservation = {
  sourceId: string;
  ownerUserId: string;
  size: number;
  sha256: string;
  timestamp: string;
  expiresAt: string;
} & (
  | {
      chunkUpload?: never;
      nativeAttachment?: never;
      serviceAccountId?: string;
      nonce: string;
      idempotency: {
        actorType: string;
        actorId: string;
        operation:
          "source.create" | "source.create_for_render" | "admin.source.create";
        keyHash: string;
        requestHash: string;
      };
    }
  | {
      chunkUpload: true;
      nativeAttachment: boolean;
      serviceAccountId?: never;
      nonce?: never;
      idempotency?: never;
    }
);

type SourceReservationLimits = {
  maxUserStorageBytes: number;
  freeStorage?: RenderStorageLimits;
};

export function registerReservedSource(
  db: RendererDatabase,
  limits: SourceReservationLimits,
  input: SourceReservation,
): string {
  return db.transaction(() => reserveSource(db, limits, input));
}

export function registerReservedSourceBatch(
  db: RendererDatabase,
  limits: SourceReservationLimits,
  inputs: readonly Extract<SourceReservation, { chunkUpload: true }>[],
): string[] {
  return db.transaction(() =>
    inputs.map((input) => reserveSource(db, limits, input)),
  );
}

function reserveSource(
  db: RendererDatabase,
  limits: SourceReservationLimits,
  input: SourceReservation,
): string {
  const { freeStorage, maxUserStorageBytes } = limits;
  const { sourceId, chunkUpload, nonce, idempotency, ...source } = input;
  const { ownerUserId, size, sha256, timestamp, expiresAt } = source;
  const storageKey = `sources/${sourceId}/source.zip`;
  // Web checks disk and quota before maintenance. Remote MCP checks
  // maintenance before ready-Source lookup and rechecks here after quota.
  const checkMaintenanceFirst = !chunkUpload && freeStorage === undefined;
  if (checkMaintenanceFirst) assertSourceWritable(db);
  if (freeStorage !== undefined)
    assertMinimumFreeStorage(
      freeStorage.storageRoot,
      freeStorage.minFreeStorageBytes,
      freeStorage.readFreeStorageBytes,
    );
  assertUserStorageQuota(db, ownerUserId, maxUserStorageBytes, size);
  if (!checkMaintenanceFirst) assertSourceWritable(db);
  db.sources.insertReserved({
    ...source,
    id: sourceId,
    storageKey,
    dedupeEligible: !chunkUpload,
    oneOffDownload: true,
  });
  if (idempotency !== undefined) {
    db.security.insertSourceNonce(nonce, sourceId, expiresAt);
    db.security.insertIdempotency({
      ...idempotency,
      resourceId: sourceId,
      responseCode: 201,
      expiresAt,
      createdAt: timestamp,
    });
  }
  db.audit({
    actorType: idempotency?.actorType ?? "oauth",
    actorId: idempotency?.actorId ?? ownerUserId,
    action: "source.reserved",
    targetType: "source",
    targetId: sourceId,
    result: "success",
    metadata: { size, sha256 },
  });
  return storageKey;
}

export function createSourceReference(
  db: RendererDatabase,
  userId: string,
  sourceId: string,
) {
  return db.transaction(() => {
    assertSourceWritable(db);
    const now = Date.now();
    const timestamp = new Date(now).toISOString();
    const source = db.sources.getOwnedReady(sourceId, userId, timestamp);
    if (source === undefined)
      throw new AppError("SOURCE_NOT_READY", "Source is not ready", 409);
    const deadline = now + 15 * 60_000;
    const expiresAt = new Date(
      db.sources.isRetained(source.id)
        ? deadline
        : Math.min(deadline, Date.parse(sourceRetentionDeadline(source))),
    ).toISOString();
    const sourceRef = newId("source_ref");
    db.sources.insertSourceRef({
      id: sourceRef,
      source_id: sourceId,
      owner_user_id: userId,
      created_at: timestamp,
      expires_at: expiresAt,
      revoked_at: null,
    });
    db.audit({
      actorType: "user",
      actorId: userId,
      action: "source_ref.created",
      targetType: "source",
      targetId: sourceId,
      result: "success",
      metadata: { expiresAt },
    });
    return { sourceRef, expiresAt };
  });
}

type SourceAlias = "s" | "sources";
type ReferenceQuery = { id: string; from: string; distinct?: true };

function projectReferences(
  alias: SourceAlias,
  ownerScoped: boolean,
  search = false,
): ReferenceQuery[] {
  if (!["s", "sources"].includes(alias))
    throw new Error("Invalid Source SQL alias");
  return [
    {
      id: "retained_revision.id",
      from: `FROM project_revisions retained_revision
     JOIN projects retained_project ON retained_project.id=retained_revision.project_id
     WHERE retained_revision.source_id=${alias}.id AND retained_project.deleted_at IS NULL
      ${ownerScoped ? `AND retained_project.owner_user_id=${alias}.owner_user_id` : ""}
      ${search ? `AND (retained_project.id=:project OR instr(lower(retained_project.display_name),lower(:project))>0)` : ""}`,
    },
    {
      id: "draft_file.project_id",
      distinct: true,
      from: `FROM project_draft_files draft_file
     JOIN projects draft_project ON draft_project.id=draft_file.project_id
     WHERE draft_file.source_id=${alias}.id AND draft_project.deleted_at IS NULL
      ${ownerScoped ? `AND draft_project.owner_user_id=${alias}.owner_user_id` : ""}
      ${search ? `AND (draft_project.id=:project OR instr(lower(draft_project.display_name),lower(:project))>0)` : ""}`,
    },
  ];
}

function anyReference(queries: ReferenceQuery[]) {
  return (
    "(" +
    queries.map(({ from }) => `EXISTS(SELECT 1 ${from})`).join(" OR ") +
    ")"
  );
}

export function sourceProjectMatchSql(alias: SourceAlias): string {
  return anyReference(projectReferences(alias, true, true));
}

export interface SourceRetentionEvidence {
  status: SourceRow["status"];
  expires_at: string;
  render_retained_until?: string | null;
  render_origin: string | null;
  revision: number;
  retained_job_reference: number;
  active: number;
  shared: number;
  downloading: number;
}

/** Like isRetained, only legacy Jobs and saved inputs remove the time limit.
 * Active Jobs also block physical cleanup until work finishes. */
export function sourceRetentionEvidenceSql(alias: SourceAlias) {
  const projects = projectReferences(alias, true);
  const jobs = (active: boolean) => jobReferences(alias, true, active);
  return `${anyReference(projects)} revision,
         ${anyReference(jobs(false))} retained_job_reference,
         ${anyReference(jobs(true))} active,
         EXISTS(SELECT 1 FROM jobs j WHERE j.source_id=${alias}.id AND j.user_id=${alias}.owner_user_id AND j.queued_at IS NOT NULL LIMIT 1 OFFSET 1) shared,
         NOT ${noSourceDownloadLeaseSql(alias, "?")} downloading`;
}

function sourceReferences(
  alias: SourceAlias,
  ownerScoped: boolean,
  includeActiveJobs = true,
): ReferenceQuery[] {
  return [
    ...projectReferences(alias, ownerScoped),
    ...jobReferences(alias, ownerScoped, includeActiveJobs),
  ];
}

function jobReferences(
  alias: SourceAlias,
  ownerScoped: boolean,
  includeActiveJobs: boolean,
): ReferenceQuery[] {
  return [
    {
      id: "retained_job.id",
      from: `FROM jobs retained_job
     WHERE retained_job.source_id=${alias}.id
       AND ${jobRetainsSourceSql("retained_job", includeActiveJobs)}
      ${ownerScoped ? `AND retained_job.user_id=${alias}.owner_user_id` : ""}`,
    },
    {
      id: "df.job_id",
      distinct: true,
      from: `FROM job_draft_input_files df
     JOIN jobs pinned_job ON pinned_job.id=df.job_id
     WHERE df.source_id=${alias}.id
       AND ${jobRetainsDraftInputSql("pinned_job")}
      ${ownerScoped ? `AND pinned_job.user_id=${alias}.owner_user_id` : ""}`,
    },
  ];
}

// Aliases here and in the callers are fixed SQL identifiers.
export function jobRetainsSourceSql(
  alias: string,
  includeActive = true,
): string {
  const legacy = `(${alias}.source_retention_hours IS NULL AND ${alias}.status NOT IN ('deleted','expired'))`;
  return includeActive
    ? `(${legacy} OR ${alias}.status IN ('reserved','uploading','queued','validating','running') OR ${alias}.lease_owner IS NOT NULL)`
    : legacy;
}

export function jobRetainsDraftInputSql(alias: string): string {
  return `(${alias}.status IN ('queued','validating','running') OR ${alias}.lease_owner IS NOT NULL)`;
}

function countReferences(queries: ReferenceQuery[]): string {
  const counts = queries.map(
    ({ id, from, distinct }) =>
      `(SELECT COUNT(${distinct ? `DISTINCT ${id}` : "*"}) ${from})`,
  );
  return `(${counts.join(" + ")})`;
}

/** Cleanup protects even malformed cross-owner references. Only references
 * belonging to the Source owner can extend reuse beyond the orphan deadline. */
export function sourceReferenceCountSql(
  alias: SourceAlias,
  ownerScoped = false,
  includeActiveJobs = true,
): string {
  return countReferences(
    sourceReferences(alias, ownerScoped, includeActiveJobs),
  );
}

export function projectSourceReferenceCountSql(
  alias: SourceAlias,
  ownerScoped = false,
): string {
  return countReferences(projectReferences(alias, ownerScoped));
}

/** Stable reference identities for the cleanup hash. Never return these IDs
 * to the caller: even a malformed cross-owner reference can block collection. */
export function sourceReferenceSetsSql(alias: SourceAlias): string {
  const sets = sourceReferences(alias, false).map(
    ({ id, from, distinct }) =>
      `(SELECT json_group_array(${distinct ? "DISTINCT " : ""}${id} ORDER BY ${id}) ${from})`,
  );
  return `json_array(${sets.join(",")})`;
}

export function sourceReferenceKindsSql(alias: SourceAlias): string {
  const kinds = sourceReferences(alias, false).map(
    ({ from }) => `EXISTS(SELECT 1 ${from})`,
  );
  return `json_array(${kinds.join(",")})`;
}

export function sourceExpirySql(alias: SourceAlias): string {
  return `MAX(${alias}.expires_at,COALESCE(${alias}.render_retained_until,${alias}.expires_at))`;
}

export function sourceRetentionDeadline(
  source: Pick<SourceRow, "expires_at" | "render_retained_until">,
): string {
  const retainedUntil = source.render_retained_until ?? source.expires_at;
  return retainedUntil > source.expires_at ? retainedUntil : source.expires_at;
}

/** One timestamp parameter; neither references nor expiry revive a non-ready row. */
export function readySourceSql(
  alias: SourceAlias,
  includeActiveJobs = false,
): string {
  return `${alias}.status='ready' AND
    (${sourceExpirySql(alias)}>? OR ${sourceReferenceCountSql(alias, true, includeActiveJobs)}>0)`;
}

export function noSourceDownloadLeaseSql(
  alias: SourceAlias,
  timestamp: "?" | ":now",
): string {
  return `NOT EXISTS (SELECT 1 FROM source_download_leases l
    WHERE l.source_id=${alias}.id AND l.expires_at>${timestamp})`;
}

/** A completed Source request is remembered for 24h, not its orphan deadline. */
export function sourceRequestExpiresAt(timestamp: string): string {
  return new Date(Date.parse(timestamp) + 86_400_000).toISOString();
}
