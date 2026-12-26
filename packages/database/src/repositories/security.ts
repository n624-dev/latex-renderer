import type { DatabaseSync } from "node:sqlite";
import { maxDraftReplyBytes } from "@latex-renderer/contracts/draft-replies";
import { AppError } from "@latex-renderer/shared";

const draftEditOperation = "remote_mcp.apply_project_changes";
const draftReplyCleanupBatch = 32;
const draftReplyCleanupMaxBatches = 4;
const draftReplyLimits = {
  replyBytes: maxDraftReplyBytes,
  userBytes: 32 * 1024 ** 2,
  totalBytes: 128 * 1024 ** 2,
};

// Expired replies continue to occupy space until cleanup removes them.
const ownerDraftReplyBytesSql = `SELECT COALESCE(SUM(draft_retained_bytes),0)
  FROM idempotency_records
  WHERE draft_retained_bytes IS NOT NULL AND draft_owner_user_id=?`;

type DraftReplyStorageUsage = { usedBytes: number; quotaBytes: number };
type DraftReplyPressureReason = "account" | "server";
type DraftReplyQuotaDiagnostic = DraftReplyStorageUsage & {
  reason: DraftReplyPressureReason;
};

type DraftReplyKey = {
  ownerUserId: string;
  actorType: string;
  actorId: string;
  keyHash: string;
};

export class DraftReplyQuotaError extends AppError {
  constructor(
    readonly replyBytes: number,
    retryable: boolean,
    readonly draftReplyQuota: DraftReplyQuotaDiagnostic,
  ) {
    super(
      retryable ? "DRAFT_REPLY_STORAGE_RETRY" : "DRAFT_REPLY_STORAGE_QUOTA",
      retryable
        ? "Draft reply storage is temporarily unavailable. Retry the request."
        : "Draft reply storage is full",
      retryable ? 503 : 429,
      { draftReplyQuota },
    );
  }
}

const remoteRenderOperations = [
  "remote_mcp.create_render",
  "remote_mcp.render_project_revision",
  "remote_mcp.retry_render",
];
const remoteRenderPredicate = `actor_type='oauth' AND operation IN (${remoteRenderOperations.map((operation) => `'${operation}'`).join(", ")})`;
const replayMs = 24 * 60 * 60 * 1_000;
const remoteRenderRetentionMs = 7 * replayMs;

export const draftRequestOperation = {
  preview: "project.draft.preview",
  save: "project.draft.save",
} as const;

function isDraftRequest(operation: string): boolean {
  return (
    operation === draftRequestOperation.preview ||
    operation === draftRequestOperation.save
  );
}

export function idempotencyStorageDeadline(operation: string, now: string) {
  // Draft receipts store the key's retention deadline in expires_at so they
  // can use the existing expiry index and atomic replacement rule.
  return new Date(
    Date.parse(now) +
      (isDraftRequest(operation) ? remoteRenderRetentionMs : replayMs),
  ).toISOString();
}

function isRemoteRenderRequest(actorType: string, operation: string): boolean {
  return actorType === "oauth" && remoteRenderOperations.includes(operation);
}

function remoteRenderCutoff(now: string): string {
  return new Date(Date.parse(now) - remoteRenderRetentionMs).toISOString();
}

export class SecurityRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly replyLimits: Readonly<
      typeof draftReplyLimits
    > = draftReplyLimits,
  ) {}
  idempotency(
    actorType: string,
    actorId: string,
    operation: string,
    keyHash: string,
    now: string,
  ):
    | {
        resource_id: string | null;
        request_hash: string;
        response_code: number | null;
        response_json: string | null;
        expires_at: string;
      }
    | undefined {
    const record = this.db
      .prepare(
        `SELECT resource_id,request_hash,response_code,response_json,expires_at,created_at FROM idempotency_records WHERE actor_type=? AND actor_id=? AND operation=? AND key_hash=?`,
      )
      .get(actorType, actorId, operation, keyHash) as
      | {
          resource_id: string | null;
          request_hash: string;
          response_code: number | null;
          response_json: string | null;
          expires_at: string;
          created_at: string;
        }
      | undefined;
    if (!record) return undefined;
    const remoteRender = isRemoteRenderRequest(actorType, operation);
    const { created_at: createdAt, ...receipt } = record;
    if (remoteRender && createdAt <= remoteRenderCutoff(now)) return undefined;
    if (receipt.expires_at > now) {
      if (
        isDraftRequest(operation) &&
        Date.parse(createdAt) + replayMs <= Date.parse(now)
      )
        throw new AppError(
          "IDEMPOTENCY_EXPIRED",
          "The Draft request replay window has expired. Use a new key for an intentional new request.",
          410,
        );
      return receipt;
    }
    if (remoteRender)
      throw new AppError(
        "IDEMPOTENCY_EXPIRED",
        "The render request replay window has expired. Use a new key to start a new Job.",
        410,
      );
    return undefined;
  }
  deleteExpiredIdempotency(now: string, batchSize: number): number {
    // Keep cleanup on the expiry indexes even when SQLite prefers the actor key.
    const remote = this.db
      .prepare(
        `DELETE FROM idempotency_records WHERE rowid IN (
           SELECT rowid FROM idempotency_records INDEXED BY idx_idempotency_remote_render_created_at
           WHERE ${remoteRenderPredicate} AND created_at<=?
           ORDER BY created_at LIMIT ?
         )`,
      )
      .run(remoteRenderCutoff(now), batchSize);
    const other = this.db
      .prepare(
        `DELETE FROM idempotency_records WHERE rowid IN (
           SELECT rowid FROM idempotency_records INDEXED BY idx_idempotency_other_expires_at
           WHERE NOT (${remoteRenderPredicate}) AND expires_at<=?
           ORDER BY expires_at LIMIT ?
         )`,
      )
      .run(now, batchSize);
    return Number(remote.changes) + Number(other.changes);
  }
  insertIdempotency(input: {
    actorType: string;
    actorId: string;
    operation: string;
    keyHash: string;
    requestHash: string;
    resourceId: string;
    responseCode: number;
    responseJson?: string | null;
    draftOwnerUserId?: string | undefined;
    expiresAt: string;
    createdAt: string;
  }): void {
    if (!(input.expiresAt > input.createdAt))
      throw new Error("Idempotency lifetime must be positive");
    let draftOwnerUserId: string | null = null;
    if (input.operation === draftEditOperation) {
      if (!this.db.isTransaction || input.draftOwnerUserId === undefined)
        throw new Error(
          "Writing a Draft reply requires an owner and a write transaction",
        );
      draftOwnerUserId = input.draftOwnerUserId;
      const replyBytes = Buffer.byteLength(input.responseJson ?? "");
      if (replyBytes > this.replyLimits.replyBytes)
        throw new AppError(
          "DRAFT_REPLY_TOO_LARGE",
          "Draft reply exceeds the storage limit",
          422,
        );
      const quotaError = this.makeDraftReplyRoom(
        {
          ownerUserId: draftOwnerUserId,
          actorType: input.actorType,
          actorId: input.actorId,
          keyHash: input.keyHash,
        },
        input.createdAt,
        replyBytes,
      );
      if (quotaError) throw quotaError;
    }
    const remoteRender = isRemoteRenderRequest(
      input.actorType,
      input.operation,
    );
    const cutoff = remoteRender
      ? remoteRenderCutoff(input.createdAt)
      : input.createdAt;
    const result = this.db
      .prepare(
        `INSERT INTO idempotency_records(actor_type,actor_id,operation,key_hash,request_hash,resource_id,response_code,response_json,expires_at,created_at,draft_owner_user_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(actor_type,actor_id,operation,key_hash) DO UPDATE SET
           request_hash=excluded.request_hash,resource_id=excluded.resource_id,
           response_code=excluded.response_code,response_json=excluded.response_json,expires_at=excluded.expires_at,
           created_at=excluded.created_at,draft_owner_user_id=excluded.draft_owner_user_id
         WHERE idempotency_records.${remoteRender ? "created_at" : "expires_at"}<=?`,
      )
      .run(
        input.actorType,
        input.actorId,
        input.operation,
        input.keyHash,
        input.requestHash,
        input.resourceId,
        input.responseCode,
        input.responseJson ?? null,
        input.expiresAt,
        input.createdAt,
        draftOwnerUserId,
        cutoff,
      );
    if (result.changes !== 1)
      throw new AppError(
        "IDEMPOTENCY_CONFLICT",
        "Idempotency-Key is already active",
        409,
      );
  }

  hasDraftReplyCapacity(key: DraftReplyKey, timestamp: string): boolean {
    const pressure = this.draftReplyPressure(key, timestamp, 0);
    return !pressure.user && !pressure.total;
  }

  draftReplyStorageUsage(userId: string): DraftReplyStorageUsage {
    const { usedBytes } = this.db
      .prepare(`SELECT (${ownerDraftReplyBytesSql}) AS usedBytes`)
      .get(userId) as { usedBytes: number };
    return { usedBytes, quotaBytes: this.replyLimits.userBytes };
  }

  // Return quota errors so a cleanup-only transaction can commit its progress.
  makeDraftReplyRoom(
    key: DraftReplyKey,
    timestamp: string,
    replyBytes = 0,
  ): DraftReplyQuotaError | undefined {
    if (!this.db.isTransaction)
      throw new Error(
        "Reclaiming Draft reply storage requires a write transaction",
      );
    let pressure = this.draftReplyPressure(key, timestamp, replyBytes);
    let batches = 0;
    while (pressure.user || pressure.total) {
      // Global cleanup cannot relieve the owner's quota unless it removes their replies.
      const ownerFilter = pressure.user ? "AND draft_owner_user_id=?" : "";
      const params = pressure.user ? [timestamp, key.ownerUserId] : [timestamp];
      const expiredReplies = `SELECT rowid FROM idempotency_records
        WHERE draft_retained_bytes IS NOT NULL AND expires_at<=? ${ownerFilter}`;
      const reason = pressure.user ? "account" : "server";
      const quotaError = (retryable: boolean) =>
        new DraftReplyQuotaError(replyBytes, retryable, {
          ...this.draftReplyStorageUsage(key.ownerUserId),
          reason,
        });
      if (batches === draftReplyCleanupMaxBatches) {
        const remaining = this.db
          .prepare(`${expiredReplies} LIMIT 1`)
          .get(...params);
        return quotaError(remaining !== undefined);
      }
      const deleted = this.db
        .prepare(
          `DELETE FROM idempotency_records WHERE rowid IN (
            ${expiredReplies} ORDER BY expires_at LIMIT ?
          )`,
        )
        .run(...params, draftReplyCleanupBatch);
      if (deleted.changes === 0) return quotaError(false);
      batches += 1;
      pressure = this.draftReplyPressure(key, timestamp, replyBytes);
    }
    return undefined;
  }

  private draftReplyPressure(
    { ownerUserId, actorType, actorId, keyHash }: DraftReplyKey,
    timestamp: string,
    replyBytes: number,
  ): { user: boolean; total: boolean } {
    const previous = this.db
      .prepare(
        `SELECT draft_owner_user_id AS owner, draft_retained_bytes AS bytes, expires_at AS expiresAt
         FROM idempotency_records WHERE actor_type=? AND actor_id=? AND operation=? AND key_hash=?`,
      )
      .get(actorType, actorId, draftEditOperation, keyHash) as
      { owner: string | null; bytes: number; expiresAt: string } | undefined;
    // Existing active keys are handled by replay or by the upsert conflict check.
    if (previous && previous.expiresAt > timestamp)
      return { user: false, total: false };
    // The same charge is indexed by the generated column in migration 047.
    const charge = Math.max(4096, 512 + replyBytes);
    const ownerDelta =
      charge - (previous?.owner === ownerUserId ? previous.bytes : 0);
    const totalDelta = charge - (previous?.bytes ?? 0);
    // Include expired rows until cleanup removes them and releases their space.
    const usage = this.db
      .prepare(
        `SELECT
           (${ownerDraftReplyBytesSql}) AS ownerBytes,
           (SELECT COALESCE(SUM(draft_retained_bytes),0) FROM idempotency_records
            WHERE draft_retained_bytes IS NOT NULL) AS totalBytes`,
      )
      .get(ownerUserId) as { ownerBytes: number; totalBytes: number };
    return {
      user: ownerDelta > this.replyLimits.userBytes - usage.ownerBytes,
      total: totalDelta > this.replyLimits.totalBytes - usage.totalBytes,
    };
  }

  insertNonce(nonce: string, jobId: string, expiresAt: string): void {
    this.db
      .prepare(
        "INSERT INTO used_nonces(nonce,job_id,state,expires_at) VALUES (?,?,'unused',?)",
      )
      .run(nonce, jobId, expiresAt);
  }
  latestUsableNonce(jobId: string, now: string): string | undefined {
    return this.latestUsableNonceRecord(jobId, now)?.nonce;
  }
  latestUsableNonceRecord(
    jobId: string,
    now: string,
  ): { nonce: string; expires_at: string } | undefined {
    return this.db
      .prepare(
        `SELECT nonce,expires_at FROM used_nonces
    WHERE job_id=? AND state IN ('unused','released') AND expires_at>? ORDER BY expires_at DESC LIMIT 1`,
      )
      .get(jobId, now) as { nonce: string; expires_at: string } | undefined;
  }
  insertSourceNonce(nonce: string, sourceId: string, expiresAt: string): void {
    this.db
      .prepare(
        "INSERT INTO source_upload_nonces(nonce,source_id,state,expires_at) VALUES (?,?,'unused',?)",
      )
      .run(nonce, sourceId, expiresAt);
  }
  latestUsableSourceNonce(sourceId: string, now: string): string | undefined {
    return (
      this.db
        .prepare(
          `SELECT nonce FROM source_upload_nonces WHERE source_id=? AND state IN ('unused','released') AND expires_at>? ORDER BY expires_at DESC LIMIT 1`,
        )
        .get(sourceId, now) as { nonce: string } | undefined
    )?.nonce;
  }
  revokeTicketKey(
    kid: string,
    reason: string,
    expiresAt: string,
    timestamp: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO revoked_tickets(selector_type,selector_value,reason,expires_at,created_at) VALUES ('kid',?,?,?,?) ON CONFLICT(selector_type,selector_value) DO UPDATE SET reason=excluded.reason,expires_at=excluded.expires_at,created_at=excluded.created_at`,
      )
      .run(kid, reason, expiresAt, timestamp);
  }
}
