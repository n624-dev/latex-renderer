import type { DatabaseSync } from "node:sqlite";
import { AppError } from "@latex-renderer/shared";

const remoteRenderOperations = [
  "remote_mcp.create_render",
  "remote_mcp.render_project_revision",
  "remote_mcp.retry_render",
];

export class SecurityRepository {
  constructor(private readonly db: DatabaseSync) {}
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
        `SELECT resource_id,request_hash,response_code,response_json,expires_at FROM idempotency_records WHERE actor_type=? AND actor_id=? AND operation=? AND key_hash=?`,
      )
      .get(actorType, actorId, operation, keyHash) as
      | {
          resource_id: string | null;
          request_hash: string;
          response_code: number | null;
          response_json: string | null;
          expires_at: string;
        }
      | undefined;
    if (!record || record.expires_at > now) return record;
    if (actorType === "oauth" && remoteRenderOperations.includes(operation))
      throw new AppError(
        "IDEMPOTENCY_EXPIRED",
        "The render request replay window has expired. Use a new key to start a new Job.",
        410,
      );
    return undefined;
  }
  deleteExpiredIdempotency(now: string): void {
    // Remote renders must still recognize used keys after their replay window.
    this.db
      .prepare(
        `DELETE FROM idempotency_records WHERE expires_at<?
         AND NOT (actor_type='oauth' AND operation IN (${remoteRenderOperations.map(() => "?").join(",")}))`,
      )
      .run(now, ...remoteRenderOperations);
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
    expiresAt: string;
    createdAt: string;
  }): void {
    if (!(input.expiresAt > input.createdAt))
      throw new Error("Idempotency lifetime must be positive");
    const result = this.db
      .prepare(
        `INSERT INTO idempotency_records(actor_type,actor_id,operation,key_hash,request_hash,resource_id,response_code,response_json,expires_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(actor_type,actor_id,operation,key_hash) DO UPDATE SET
           request_hash=excluded.request_hash,resource_id=excluded.resource_id,
           response_code=excluded.response_code,response_json=excluded.response_json,expires_at=excluded.expires_at,
           created_at=excluded.created_at
         WHERE idempotency_records.expires_at<=excluded.created_at`,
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
      );
    if (result.changes !== 1)
      throw new AppError(
        "IDEMPOTENCY_CONFLICT",
        "Idempotency-Key is already active",
        409,
      );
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
