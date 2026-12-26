import type { DatabaseSync } from "node:sqlite";
import { newId, AppError, sha256Hex } from "@latex-renderer/shared";
import type { ExternalIdentityProvider, RendererDatabase } from "./index.js";
import { maintenanceMode } from "./maintenance.js";

type Key = {
  provider: ExternalIdentityProvider;
  issuer: string;
  subject: string;
};
type RequestRow = Key & {
  id: string;
  displayName: string;
  email: string | null;
  requestedAt: string;
  emailConflict: number;
};
const maxPending = 500;
const perHour = 60;
const hour = 3600000;
const day = 24 * hour;
const digest = (key: Key) =>
  sha256Hex(JSON.stringify([key.provider, key.issuer, key.subject]));

export function requireSignInWrites(
  database: RendererDatabase,
  enabled: boolean,
) {
  const mode = maintenanceMode(database);
  if (!enabled || mode === "lockdown" || mode === "read-only")
    throw new AppError("ADMIN_READ_ONLY", "Admin API writes are disabled", 503);
}

// The caller holds the write lock for deletion and the audit trail.
export function expireSignInRequests(db: DatabaseSync, now: string) {
  db.prepare("DELETE FROM sign_in_limits WHERE retry_at<=?").run(now);
  const expired = db
    .prepare("DELETE FROM sign_in_requests WHERE expires_at<=? RETURNING id")
    .all(now);
  const audit =
    db.prepare(`INSERT INTO audit_logs(id,actor_type,actor_id,action,target_type,target_id,result,metadata_json,created_at)
 VALUES (?,'system','cleanup','sign-in.expired','sign-in-request',?,'success','{}',?)`);
  for (const row of expired) audit.run(newId("audit"), String(row.id), now);
}

const summary = `SELECT r.id,r.provider,r.display_name AS displayName,r.email,r.requested_at AS requestedAt,
 EXISTS(SELECT 1 FROM users u WHERE u.email=r.email COLLATE NOCASE) AS emailConflict`;
export class SignInRequests {
  constructor(private readonly database: RendererDatabase) {}
  count(now: string) {
    return Number(
      this.database.raw
        .prepare(
          "SELECT count(*) AS n FROM sign_in_requests WHERE expires_at>?",
        )
        .get(now)?.n,
    );
  }
  list(now: string) {
    const rows = this.database.raw
      .prepare(
        summary +
          " FROM sign_in_requests r WHERE expires_at>? ORDER BY requested_at,id",
      )
      .all(now) as unknown as Omit<RequestRow, "issuer" | "subject">[];
    return {
      count: rows.length,
      items: rows.map((row) => ({
        ...row,
        emailConflict: Boolean(row.emailConflict),
      })),
    };
  }
  get(id: string, now: string) {
    const row = this.database.raw
      .prepare(
        summary +
          ",r.issuer,r.subject FROM sign_in_requests r WHERE r.id=? AND expires_at>?",
      )
      .get(id, now) as unknown as RequestRow | undefined;
    if (!row)
      throw new AppError(
        "REQUEST_NOT_FOUND",
        "Access request is no longer pending",
        404,
      );
    return { ...row, emailConflict: Boolean(row.emailConflict) };
  }
  decline(row: Key & { id: string; requestedAt: string }, now: Date) {
    const db = this.database.raw;
    db.prepare("DELETE FROM sign_in_requests WHERE id=?").run(row.id);
    db.prepare(
      `INSERT INTO sign_in_limits VALUES (?,?,?) ON CONFLICT(identity_hash) DO UPDATE SET retry_at=excluded.retry_at`,
    ).run(
      digest(row),
      row.requestedAt,
      new Date(now.getTime() + 7 * day).toISOString(),
    );
  }
  status(key: Key, now: Date) {
    return this.requestStatus(key, now).state;
  }
  requestStatus(
    key: Key,
    now: Date,
  ):
    | { state: "waiting" | "busy" | "available" }
    | { state: "cooldown"; retryAt: string } {
    const db = this.database.raw,
      at = now.toISOString();
    if (
      db
        .prepare(
          "SELECT 1 FROM sign_in_requests WHERE provider=? AND issuer=? AND subject=? AND expires_at>?",
        )
        .get(key.provider, key.issuer, key.subject, at)
    )
      return { state: "waiting" };
    const limit = db
      .prepare(
        "SELECT requested_at,retry_at FROM sign_in_limits WHERE identity_hash=? AND retry_at>?",
      )
      .get(digest(key), at);
    if (limit)
      return Date.parse(String(limit.retry_at)) -
        Date.parse(String(limit.requested_at)) >
        hour
        ? { state: "cooldown", retryAt: String(limit.retry_at) }
        : { state: "busy" };
    return { state: "available" };
  }
  submit(
    input: Key & { displayName: string; email: string | null },
    now: Date,
  ): "waiting" | "busy" | "full" | "cooldown" {
    const db = this.database.raw,
      at = now.toISOString();
    const state = this.status(input, now);
    if (state !== "available") return state;
    expireSignInRequests(db, at);
    if (this.count(at) >= maxPending) return "full";
    if (
      db
        .prepare(
          "SELECT 1 FROM sign_in_limits WHERE requested_at>? LIMIT 1 OFFSET ?",
        )
        .get(new Date(now.getTime() - hour).toISOString(), perHour - 1)
    )
      return "busy";
    const id = newId("request");
    db.prepare(
      "INSERT INTO sign_in_requests(id,provider,issuer,subject,display_name,email,requested_at,expires_at) VALUES(?,?,?,?,?,?,?,?)",
    ).run(
      id,
      input.provider,
      input.issuer,
      input.subject,
      input.displayName,
      input.email,
      at,
      new Date(now.getTime() + 14 * day).toISOString(),
    );
    db.prepare("INSERT INTO sign_in_limits VALUES(?,?,?)").run(
      digest(input),
      at,
      new Date(now.getTime() + hour).toISOString(),
    );
    this.database.audit({
      actorType: "external",
      actorId: input.provider,
      action: "sign-in.requested",
      targetType: "sign-in-request",
      targetId: id,
      result: "success",
    });
    return "waiting";
  }
}
