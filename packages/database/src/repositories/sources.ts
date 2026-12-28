import type { DatabaseSync } from "node:sqlite";
import { userJobSql } from "../user-visible.js";
import {
  readySourceSql,
  sourceArchivePresent,
  sourceProjectMatchSql,
  sourceRetentionEvidenceSql,
  type SourceRetentionEvidence,
  noSourceDownloadLeaseSql,
  sourceReferenceCountSql,
  projectSourceReferenceCountSql,
} from "../source-lifecycle.js";
import {
  AppError,
  decodePageCursor,
  encodePageCursor,
  type Page,
} from "@latex-renderer/shared";

const MAX_SOURCE_DOWNLOADS_PER_OWNER = 2;
const MAX_SOURCE_DOWNLOADS = 8;

export type SourceStatus =
  "reserved" | "uploading" | "ready" | "deleting" | "deleted" | "expired";

export interface SourceRow {
  id: string;
  owner_user_id: string;
  size: number;
  sha256: string;
  storage_key: string;
  status: SourceStatus;
  created_at: string;
  updated_at: string;
  expires_at: string;
  render_retained_until?: string | null;
  uploaded_at: string | null;
  paths_json: string | null;
  dedupe_eligible: number;
  native_attachment: 0 | 1;
  one_off_download: 0 | 1;
  legacy_origin_unknown: 0 | 1;
  deleted_at: string | null;
  upload_received_bytes: number;
  upload_lease_owner: string | null;
  upload_lease_expires_at: string | null;
  deletion_status:
    "retained" | "pending" | "deleting" | "retry" | "failed" | "deleted";
  deletion_origin: "automatic" | "explicit" | "unknown" | null;
  deletion_attempts: number;
  deletion_error: string | null;
  deletion_next_attempt_at: string | null;
}

export interface SourceListRow extends SourceRow, SourceRetentionEvidence {
  job_count: number;
  blocking_reference_count: number;
  latest_job_id: string | null;
  latest_job_status: string | null;
  latest_job_created_at: string | null;
}

export interface SourceRefRow {
  id: string;
  source_id: string;
  owner_user_id: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
}

export class SourcesRepository {
  constructor(private readonly db: DatabaseSync) {}

  sourceRef(
    id: string,
    ownerUserId: string,
    now: string,
  ): SourceRefRow | undefined {
    return this.db
      .prepare(
        `SELECT * FROM source_refs WHERE id=? AND owner_user_id=?
         AND revoked_at IS NULL AND expires_at>?`,
      )
      .get(id, ownerUserId, now) as unknown as SourceRefRow | undefined;
  }

  insertSourceRef(input: SourceRefRow): void {
    this.db
      .prepare(
        `INSERT INTO source_refs(id,source_id,owner_user_id,created_at,expires_at,revoked_at)
         VALUES (?,?,?,?,?,?)`,
      )
      .run(
        input.id,
        input.source_id,
        input.owner_user_id,
        input.created_at,
        input.expires_at,
        input.revoked_at,
      );
  }

  get(id: string): SourceRow | undefined {
    return this.db
      .prepare("SELECT * FROM sources WHERE id=?")
      .get(id) as unknown as SourceRow | undefined;
  }

  getVisible(id: string): SourceRow | undefined {
    return this.db
      .prepare("SELECT * FROM sources WHERE id=? AND purpose='user'")
      .get(id) as unknown as SourceRow | undefined;
  }

  getOwned(
    id: string,
    ownerUserId: string,
    serviceAccountId = "",
    includeUnavailable = false,
  ): SourceRow | undefined {
    return this.db
      .prepare(
        `SELECT * FROM sources WHERE id=? AND owner_user_id=?
         AND purpose=COALESCE((SELECT purpose FROM service_accounts WHERE id=?),'user')
         ${includeUnavailable ? "" : "AND status NOT IN ('deleted','expired')"}`,
      )
      .get(id, ownerUserId, serviceAccountId) as unknown as
      SourceRow | undefined;
  }

  getOwnedReady(
    id: string,
    ownerUserId: string,
    timestamp: string,
    serviceAccountId = "",
  ): SourceRow | undefined {
    // expires_at is only the orphan deadline, not the lifetime of retained input.
    return this.db
      .prepare(
        `SELECT * FROM sources WHERE id=? AND owner_user_id=? AND purpose=COALESCE((SELECT purpose FROM service_accounts WHERE id=?),'user') AND ${readySourceSql("sources")}`,
      )
      .get(id, ownerUserId, serviceAccountId, timestamp) as unknown as
      SourceRow | undefined;
  }

  getReady(id: string, timestamp: string): SourceRow | undefined {
    return this.db
      .prepare(
        `SELECT * FROM sources WHERE id=? AND purpose='user' AND ${readySourceSql("sources")}`,
      )
      .get(id, timestamp) as unknown as SourceRow | undefined;
  }

  getReadyForRender(id: string, timestamp: string): SourceRow | undefined {
    return this.db
      .prepare(
        `SELECT * FROM sources WHERE id=? AND purpose='user' AND ${readySourceSql("sources", true)}`,
      )
      .get(id, timestamp) as unknown as SourceRow | undefined;
  }

  isProjectRetained(id: string): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM sources s WHERE s.id=? AND ${projectSourceReferenceCountSql("s", true)}>0`,
        )
        .get(id) !== undefined
    );
  }

  isRetained(id: string): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM sources s WHERE s.id=? AND ${sourceReferenceCountSql("s", true, false)}>0`,
        )
        .get(id) !== undefined
    );
  }

  list(limit = 500): SourceRow[] {
    return this.db
      .prepare(
        `SELECT * FROM sources WHERE status!='deleted'
      ORDER BY created_at DESC LIMIT ?`,
      )
      .all(limit) as unknown as SourceRow[];
  }

  /** Admin Source page; filters and related-job counts are evaluated in SQL. */
  listPage(
    options: {
      cursor?: string | undefined;
      limit?: number | undefined;
      query?: string | undefined;
      status?: string | undefined;
    } = {},
  ): Page<SourceListRow> {
    const limit = options.limit ?? 50,
      cursor = decodePageCursor(
        options.cursor,
        ["createdAt", "id"],
        "admin-sources",
      ),
      query = options.query?.trim().toLowerCase(),
      conditions = ["s.status!='deleted'", "s.purpose='user'"],
      params: Array<string | number> = [];
    if (options.status !== undefined && options.status !== "") {
      conditions.push("s.status=?");
      params.push(options.status);
    }
    if (query !== undefined && query !== "") {
      conditions.push(
        "(instr(lower(s.id),?)>0 OR instr(lower(s.owner_user_id),?)>0 OR instr(lower(s.sha256),?)>0)",
      );
      params.push(query, query, query);
    }
    if (cursor !== undefined) {
      conditions.push("(s.created_at < ? OR (s.created_at = ? AND s.id < ?))");
      const { createdAt, id } = cursor;
      params.push(createdAt, createdAt, id);
    }
    params.push(limit + 1);
    const rows = this.db
      .prepare(
        `SELECT s.id,s.owner_user_id,s.size,s.sha256,s.storage_key,s.status,s.created_at,s.updated_at,
           s.expires_at,s.render_retained_until,s.uploaded_at,s.paths_json,s.dedupe_eligible,
           s.native_attachment,s.one_off_download,s.legacy_origin_unknown,s.deleted_at,
           s.upload_received_bytes,s.upload_lease_owner,s.upload_lease_expires_at,
           s.deletion_status,s.deletion_origin,s.deletion_attempts,s.deletion_error,s.deletion_next_attempt_at,
           COUNT(j.id) AS job_count,s.render_origin,${sourceRetentionEvidenceSql("s")},
           ${sourceReferenceCountSql("s")} AS blocking_reference_count,
           (SELECT j2.id FROM jobs j2 WHERE j2.source_id=s.id AND ${userJobSql("j2")} AND j2.deleted_at IS NULL
             ORDER BY j2.created_at DESC,j2.id DESC LIMIT 1) AS latest_job_id,
           (SELECT j2.status FROM jobs j2 WHERE j2.source_id=s.id AND ${userJobSql("j2")} AND j2.deleted_at IS NULL
             ORDER BY j2.created_at DESC,j2.id DESC LIMIT 1) AS latest_job_status,
           (SELECT j2.created_at FROM jobs j2 WHERE j2.source_id=s.id AND ${userJobSql("j2")} AND j2.deleted_at IS NULL
             ORDER BY j2.created_at DESC,j2.id DESC LIMIT 1) AS latest_job_created_at
         FROM sources s
         LEFT JOIN jobs j ON j.source_id=s.id AND ${userJobSql("j")} AND j.deleted_at IS NULL
         WHERE ${conditions.join(" AND ")}
         GROUP BY s.id
         ORDER BY s.created_at DESC,s.id DESC LIMIT ?`,
      )
      .all(new Date().toISOString(), ...params) as unknown as SourceListRow[];
    const filterConditions = conditions.filter(
        (condition) => !condition.startsWith("(s.created_at <"),
      ),
      filterParams = params.slice(
        0,
        params.length - 1 - (cursor === undefined ? 0 : 3),
      ),
      total = (
        this.db
          .prepare(
            `SELECT COUNT(*) AS count FROM sources s${filterConditions.length ? ` WHERE ${filterConditions.join(" AND ")}` : ""}`,
          )
          .get(...filterParams) as { count: number }
      ).count;
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const last = rows.at(-1);
    return {
      items: rows,
      hasMore,
      nextCursor:
        hasMore && last !== undefined
          ? encodePageCursor(
              { createdAt: last.created_at, id: last.id },
              "admin-sources",
            )
          : null,
      total,
    };
  }

  /** One owner's Sources that qualify for one-off downloads, newest first. */
  listOneOffDownloads(
    ownerUserId: string,
    timestamp: string,
    options: {
      serviceAccountId?: string | undefined;
      cursor?: string | undefined;
      limit: number;
      fileName?: string | undefined;
      project?: string | undefined;
      date?: string | undefined;
      createdFrom?: string | undefined;
      createdBefore?: string | undefined;
      /** Leave out these IDs, for example inputs of live projects. */
      exclude?: readonly string[] | undefined;
    },
  ) {
    const { limit } = options;
    const cursor = decodePageCursor(
      options.cursor,
      ["createdAt", "id"],
      "source-downloads",
    );
    const { fileName, project, date, createdFrom, createdBefore } = options;
    // Match the canonical millisecond UTC timestamps stored in created_at.
    const bounds =
      date !== undefined
        ? [date, date + "T24:00:00"]
        : createdFrom && createdBefore
          ? [
              new Date(createdFrom).toISOString(),
              new Date(createdBefore).toISOString(),
            ]
          : [];
    const pathMatch =
      fileName === undefined
        ? "NULL"
        : `(SELECT path.value FROM json_each(s.paths_json) path
        WHERE path.type='text' AND instr(lower(path.value),lower(?))>0 LIMIT 1)`;
    // Bound path and reference searches even when nothing matches. The extra
    // key indicates whether to continue past a sparse (possibly empty) page.
    const windowSize = fileName || project ? 200 : limit;
    const rows = this.db
      .prepare(
        `WITH candidates AS MATERIALIZED (
         SELECT id,created_at FROM sources
         WHERE owner_user_id=? AND one_off_download=1 AND status!='deleted'
           AND purpose=COALESCE((SELECT purpose FROM service_accounts WHERE id=?),'user')
           AND id NOT IN (SELECT value FROM json_each(?))
           ${bounds.length ? "AND created_at>=? AND created_at<?" : ""}
           ${cursor === undefined ? "" : "AND (created_at,id)<(?,?)"}
         ORDER BY created_at DESC,id DESC LIMIT ?
       )
       SELECT s.id,s.created_at,
         ${readySourceSql("s")} AS available,
         ${project === undefined ? "1" : sourceProjectMatchSql("s")} AS matched,
         ${fileName === undefined ? "0" : "(s.paths_json IS NULL OR s.paths_json='[]')"} AS missing_paths,
         ${pathMatch} AS matched_path
       FROM candidates c JOIN sources s ON s.id=c.id
       ORDER BY c.created_at DESC,c.id DESC`,
      )
      .all(
        project === undefined ? {} : { ":project": project },
        ownerUserId,
        options.serviceAccountId ?? "",
        JSON.stringify(options.exclude ?? []),
        ...bounds,
        ...(cursor === undefined ? [] : [cursor.createdAt, cursor.id]),
        windowSize + 1,
        timestamp,
        ...(fileName === undefined ? [] : [fileName]),
      ) as {
      id: string;
      created_at: string;
      available: 0 | 1;
      matched: number;
      missing_paths: number;
      matched_path: string | null;
    }[];
    const matches = rows
      .slice(0, windowSize)
      .filter(
        (row) =>
          row.matched &&
          (fileName === undefined ||
            (row.available && row.matched_path !== null)),
      );
    const selected = matches.slice(0, limit);
    // Only load retention evidence for the returned page, in the same snapshot.
    const items =
      selected.length === 0
        ? []
        : (this.db
            .prepare(
              `SELECT s.id,s.size,s.sha256,s.created_at,s.status,s.one_off_download,
        s.expires_at,s.render_retained_until,s.render_origin,
        json_extract(item.value,'$.available') available,
        json_extract(item.value,'$.matched_path') matched_path,
        ${sourceRetentionEvidenceSql("s")}
       FROM json_each(?) item JOIN sources s ON s.id=json_extract(item.value,'$.id')
       ORDER BY item.key`,
            )
            .all(timestamp, JSON.stringify(selected)) as unknown as (Pick<
            SourceRow,
            "id" | "size" | "sha256" | "created_at" | "one_off_download"
          > &
            SourceRetentionEvidence & {
              available: 0 | 1;
              matched_path: string | null;
            })[]);
    const hasMore = matches.length > limit || rows.length > windowSize;
    const last =
      matches.length > limit ? selected.at(-1) : rows[windowSize - 1];
    // Count only the range consumed by this cursor, never the lookahead
    // or the tail that will be scanned again after a full page.
    const skippedFileNameCount =
      fileName === undefined
        ? undefined
        : rows
            .slice(0, last ? rows.indexOf(last) + 1 : windowSize)
            .filter((row) => row.matched && row.available && row.missing_paths)
            .length;
    return {
      items,
      ...(skippedFileNameCount !== undefined && { skippedFileNameCount }),
      hasMore,
      nextCursor:
        hasMore && last !== undefined
          ? encodePageCursor(
              { createdAt: last.created_at, id: last.id },
              "source-downloads",
            )
          : null,
    };
  }

  markDeleting(id: string, timestamp: string): number {
    return Number(
      this.db
        .prepare(
          `UPDATE sources SET status='deleting',deletion_status='pending',deletion_origin='explicit',deletion_attempts=0,
           deletion_error=NULL,deletion_next_attempt_at=NULL,updated_at=?
           WHERE id=? AND status IN ('ready','expired')
        AND ${sourceReferenceCountSql("sources")}=0
        AND ${noSourceDownloadLeaseSql("sources", "?")}`,
        )
        .run(timestamp, id, timestamp).changes,
    );
  }

  createLease(
    id: string,
    source: SourceRow,
    timestamp: string,
    expiresAt: string,
  ): void {
    if (!this.db.isTransaction)
      throw new Error("Source download lease requires a write transaction");
    const active = this.db
      .prepare(
        `SELECT COUNT(*) AS total, COUNT(CASE WHEN s.owner_user_id=? THEN 1 END) AS owner
         FROM source_download_leases l JOIN sources s ON s.id=l.source_id
         WHERE l.expires_at>?`,
      )
      .get(source.owner_user_id, timestamp) as { total: number; owner: number };
    if (
      active.owner >= MAX_SOURCE_DOWNLOADS_PER_OWNER ||
      active.total >= MAX_SOURCE_DOWNLOADS
    )
      throw new AppError(
        "SOURCE_DOWNLOAD_LIMIT",
        "Too many active Source downloads. Retry when a transfer finishes",
        429,
      );
    this.db
      .prepare(
        "INSERT INTO source_download_leases(id,source_id,expires_at) VALUES (?,?,?)",
      )
      .run(id, source.id, expiresAt);
  }

  deleteLease(id: string): void {
    this.db.prepare("DELETE FROM source_download_leases WHERE id=?").run(id);
  }

  renewLease(id: string, timestamp: string, expiresAt: string): boolean {
    return (
      this.db
        .prepare(
          "UPDATE source_download_leases SET expires_at=? WHERE id=? AND expires_at>?",
        )
        .run(expiresAt, id, timestamp).changes === 1
    );
  }

  findReady(
    ownerUserId: string,
    sha256: string,
    size: number,
    now: string,
    options: {
      serviceAccountId?: string;
      oneOffDownload?: boolean;
      allowUnknownLegacyOrigin?: boolean;
    } = {},
  ): SourceRow | undefined {
    const eligible =
      options.oneOffDownload === undefined
        ? null
        : Number(options.oneOffDownload);
    const allowUnknownLegacyOrigin =
      options.oneOffDownload === true &&
      options.allowUnknownLegacyOrigin === true;
    return this.db
      .prepare(
        `SELECT * FROM sources WHERE owner_user_id=? AND sha256=? AND size=? AND dedupe_eligible=1
      AND purpose=COALESCE((SELECT purpose FROM service_accounts WHERE id=?),'user')
      AND (? IS NULL OR one_off_download=? OR (? AND legacy_origin_unknown=1))
      AND ${readySourceSql("sources")}
      ORDER BY ${allowUnknownLegacyOrigin ? "one_off_download DESC, " : ""}created_at DESC LIMIT 1`,
      )
      .get(
        ownerUserId,
        sha256,
        size,
        options.serviceAccountId ?? "",
        eligible,
        eligible,
        Number(allowUnknownLegacyOrigin),
        now,
      ) as unknown as SourceRow | undefined;
  }

  /** Only fresh uploads may skip a broken match. Existing IDs keep their history. */
  findReusable(
    storageRoot: string | undefined,
    ...lookup: Parameters<SourcesRepository["findReady"]>
  ): SourceRow | undefined {
    for (;;) {
      const match = this.findReady(...lookup);
      if (
        match === undefined ||
        storageRoot === undefined ||
        sourceArchivePresent(storageRoot, match)
      )
        return match;

      const result = this.db
        .prepare(
          "UPDATE sources SET dedupe_eligible=0 WHERE id=? AND status='ready' AND dedupe_eligible=1",
        )
        .run(match.id);
      // Another upload may have excluded it first. Never revive a deleting Source.
      if (result.changes === 0 && this.get(match.id)?.status !== "ready")
        throw new AppError(
          "SOURCE_NOT_READY",
          "Source is no longer available",
          409,
        );
    }
  }

  insertReserved(input: {
    id: string;
    ownerUserId: string;
    size: number;
    sha256: string;
    storageKey: string;
    timestamp: string;
    expiresAt: string;
    dedupeEligible?: boolean;
    nativeAttachment?: boolean;
    oneOffDownload?: boolean;
    serviceAccountId?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at,dedupe_eligible,native_attachment,one_off_download,purpose)
      VALUES (?,?,?,?,?,'reserved',?,?,?,?,?,?,COALESCE((SELECT purpose FROM service_accounts WHERE id=?),'user'))`,
      )
      .run(
        input.id,
        input.ownerUserId,
        input.size,
        input.sha256,
        input.storageKey,
        input.timestamp,
        input.timestamp,
        input.expiresAt,
        input.dedupeEligible === false ? 0 : 1,
        input.nativeAttachment === true ? 1 : 0,
        input.oneOffDownload === true ? 1 : 0,
        input.serviceAccountId ?? "",
      );
  }

  transition(
    id: string,
    from: readonly SourceStatus[],
    to: SourceStatus,
    timestamp: string,
    updates: Readonly<Record<string, string | null>> = {},
  ): void {
    const fields = [
      "status=?",
      "updated_at=?",
      ...Object.keys(updates).map((key) => `${key}=?`),
    ];
    const values = [to, timestamp, ...Object.values(updates), id, ...from];
    const result = this.db
      .prepare(
        `UPDATE sources SET ${fields.join(",")} WHERE id=? AND status IN (${from.map(() => "?").join(",")})`,
      )
      .run(...values);
    if (result.changes !== 1)
      throw new Error("Source state changed concurrently");
  }

  transitionBeforeExpiry(
    id: string,
    from: readonly SourceStatus[],
    to: SourceStatus,
    timestamp: string,
    updates: Readonly<Record<string, string | null>> = {},
  ): void {
    const fields = [
      "status=?",
      "updated_at=?",
      ...Object.keys(updates).map((key) => `${key}=?`),
    ];
    const values = [
      to,
      timestamp,
      ...Object.values(updates),
      id,
      ...from,
      timestamp,
    ];
    const result = this.db
      .prepare(
        `UPDATE sources SET ${fields.join(",")} WHERE id=?
         AND status IN (${from.map(() => "?").join(",")}) AND expires_at>?`,
      )
      .run(...values);
    if (result.changes !== 1)
      throw new AppError(
        "SOURCE_EXPIRED",
        "Source expired or changed state concurrently",
        409,
      );
  }

  discardReservation(id: string): number {
    return Number(
      this.db
        .prepare(
          `DELETE FROM sources WHERE id=? AND status IN ('reserved','uploading')
           AND NOT EXISTS (SELECT 1 FROM jobs WHERE source_id=?)`,
        )
        .run(id, id).changes,
    );
  }

  /**
   * Claim the single-writer lease for a chunk upload.  The conditional UPDATE
   * is the inter-process lock: only one instance can own an unexpired lease,
   * while a crashed instance is replaceable after its short lease expires.
   */
  claimUploadLease(
    id: string,
    ownerUserId: string,
    leaseOwner: string,
    timestamp: string,
    leaseExpiresAt: string,
  ): SourceRow | undefined {
    const result = this.db
      .prepare(
        `UPDATE sources
         SET upload_lease_owner=?,upload_lease_expires_at=?
         WHERE id=? AND owner_user_id=? AND status='uploading'
           AND expires_at>?
           AND NOT EXISTS (SELECT 1 FROM source_upload_nonces n
                           WHERE n.source_id=sources.id AND n.state='claimed')
           AND NOT EXISTS (SELECT 1 FROM jobs j JOIN used_nonces n ON n.job_id=j.id
                           WHERE j.source_id=sources.id AND n.state='claimed')
           AND (upload_lease_owner IS NULL OR upload_lease_expires_at IS NULL
                OR upload_lease_expires_at<=? OR upload_lease_owner=?)`,
      )
      .run(
        leaseOwner,
        leaseExpiresAt,
        id,
        ownerUserId,
        timestamp,
        timestamp,
        leaseOwner,
      );
    if (Number(result.changes) !== 1) return undefined;
    // The UPDATE and SELECT cannot be one SQLite statement on every supported
    // deployment. Do not hand a caller a row reclaimed between them.
    const claimed = this.get(id);
    return claimed?.upload_lease_owner === leaseOwner &&
      claimed.upload_lease_expires_at === leaseExpiresAt
      ? claimed
      : undefined;
  }

  releaseUploadLease(id: string, leaseOwner: string): number {
    return Number(
      this.db
        .prepare(
          `UPDATE sources SET upload_lease_owner=NULL,upload_lease_expires_at=NULL
           WHERE id=? AND upload_lease_owner=?`,
        )
        .run(id, leaseOwner).changes,
    );
  }

  extendUploadLease(
    id: string,
    leaseOwner: string,
    timestamp: string,
    leaseExpiresAt: string,
  ): number {
    return Number(
      this.db
        .prepare(
          `UPDATE sources SET upload_lease_expires_at=?
           WHERE id=? AND status='uploading' AND upload_lease_owner=?
             AND upload_lease_expires_at>? AND expires_at>?`,
        )
        .run(leaseExpiresAt, id, leaseOwner, timestamp, timestamp).changes,
    );
  }

  /**
   * Commit a filesystem append only if the lease and expected offset still
   * match.  This CAS is the durable ordering point for the next chunk.
   */
  commitUploadOffset(
    id: string,
    leaseOwner: string,
    expectedOffset: number,
    nextOffset: number,
    timestamp: string,
  ): number {
    return Number(
      this.db
        .prepare(
          `UPDATE sources SET upload_received_bytes=?,updated_at=?
           WHERE id=? AND status='uploading' AND upload_lease_owner=?
             AND upload_lease_expires_at>? AND expires_at>?
             AND upload_received_bytes=? AND ?<=size`,
        )
        .run(
          nextOffset,
          timestamp,
          id,
          leaseOwner,
          timestamp,
          timestamp,
          expectedOffset,
          nextOffset,
        ).changes,
    );
  }

  /** Complete an upload only when the durable byte count is exact and lease is held. */
  completeUpload(
    id: string,
    leaseOwner: string,
    timestamp: string,
    expiresAt: string,
    pathsJson: string,
  ): number {
    return Number(
      this.db
        .prepare(
          `UPDATE sources SET status='ready',updated_at=?,uploaded_at=?,expires_at=?,
             paths_json=?,upload_received_bytes=size,
             upload_lease_owner=NULL,upload_lease_expires_at=NULL
           WHERE id=? AND status='uploading' AND upload_lease_owner=?
             AND upload_lease_expires_at>? AND upload_received_bytes=size
             AND expires_at>?`,
        )
        .run(
          timestamp,
          timestamp,
          expiresAt,
          pathsJson,
          id,
          leaseOwner,
          timestamp,
          timestamp,
        ).changes,
    );
  }

  referenceCount(id: string): number {
    return (
      (
        this.db
          .prepare(
            `SELECT (SELECT COUNT(*) FROM jobs WHERE source_id=s.id AND status!='deleted') +
            ${projectSourceReferenceCountSql("s")} AS count
          FROM sources s WHERE s.id=?`,
          )
          .get(id) as { count: number } | undefined
      )?.count ?? 0
    );
  }

  /** References that prevent a ready/expired Source from being deleted. */
  blockingReferenceCount(id: string): number {
    return (
      (
        this.db
          .prepare(
            `SELECT ${sourceReferenceCountSql("s")} AS count FROM sources s WHERE s.id=?`,
          )
          .get(id) as { count: number } | undefined
      )?.count ?? 0
    );
  }

  storageUsageForUser(ownerUserId: string): number {
    return (
      this.db
        .prepare(
          `SELECT COALESCE(SUM(size),0) AS bytes FROM sources
      WHERE owner_user_id=? AND status!='deleted'`,
        )
        .get(ownerUserId) as { bytes: number }
    ).bytes;
  }

  paths(row: SourceRow): readonly string[] {
    if (row.paths_json === null) return [];
    const value = JSON.parse(row.paths_json) as unknown;
    return Array.isArray(value) &&
      value.every((item) => typeof item === "string")
      ? value
      : [];
  }
}
