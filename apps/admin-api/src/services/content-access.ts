import { AppError, newId, nowIso, sha256Hex } from "@latex-renderer/shared";
import type { AdminActor, AdminDependencies } from "../types.js";

type Subject = Pick<AdminActor, "type" | "id">;
export function forbidden() {
  return new AppError("ADMIN_FORBIDDEN", "Admin access is not permitted", 403);
}

// A user grant applies only to browser sessions. A key needs its own grant,
// even if its owner has one or its normal scopes include a wildcard.
function grantState(deps: AdminDependencies, subject: Subject) {
  return deps.database.raw
    .prepare(
      `SELECT g.grant_id,u.id,u.role FROM admin_content_grants g
     LEFT JOIN users u ON u.id=g.user_id AND u.security_version=g.security_version
       AND u.status='active' AND u.role IN ('admin','owner')
     WHERE g.actor_type=? AND g.actor_id=?`,
    )
    .get(subject.type, subject.id);
}

function review(deps: AdminDependencies, subject: Subject) {
  const row = grantState(deps, subject);
  const enabled = row?.id != null;
  // Bind even the initial empty state to this subject. Revocation replaces
  // the grant ID so no later disabled state can reuse an earlier review.
  const version = sha256Hex(
    JSON.stringify([subject.type, subject.id, row?.grant_id, enabled]),
  );
  return { enabled, version };
}

export function contentAccess(
  deps: AdminDependencies,
  actor: AdminActor,
  ownerId: string,
) {
  const row = grantState(deps, actor);
  if (!row || row.id !== actor.userId || row.role !== actor.role) return;
  const owner = deps.database.users.get(ownerId);
  if (
    owner?.status !== "active" ||
    (owner.role === "owner" && actor.role !== "owner")
  )
    return;
  return String(row.grant_id) + "/" + String(owner.security_version);
}

export function changeContentAccess(
  deps: AdminDependencies,
  actor: AdminActor,
  subject: Subject & {
    enabled?: boolean | undefined;
    expectedVersion?: string | undefined;
  },
) {
  if (actor.role !== "owner" || actor.type !== "user") throw forbidden();
  const { database } = deps;
  return database.transaction(() => {
    const owner = database.users.get(actor.userId);
    if (owner?.role !== "owner" || owner.status !== "active") throw forbidden();
    const current = review(deps, subject);
    const { enabled, expectedVersion } = subject;
    if (enabled === undefined) return current;
    if (expectedVersion !== current.version)
      throw new AppError(
        "CONTENT_ACCESS_CONFLICT",
        "User authorization changed",
        409,
      );
    let userId: string | null = null;
    let securityVersion: number | null = null;
    if (enabled) {
      userId = subject.id;
      if (subject.type === "admin_key") {
        const key = database.apiKeys.get(subject.id);
        if (
          !key ||
          key.kind !== "admin" ||
          key.revoked_at ||
          (key.expires_at && key.expires_at <= nowIso())
        )
          throw forbidden();
        const account = database.serviceAccounts.get(key.service_account_id);
        if (account?.status !== "active") throw forbidden();
        userId = account.owner_user_id;
      }
      const user = database.users.get(userId);
      if (user?.status !== "active" || user.role === "user") throw forbidden();
      securityVersion = user.security_version;
    }
    database.raw
      .prepare(
        `INSERT INTO admin_content_grants(actor_type,actor_id,user_id,security_version,grant_id)
         VALUES(?,?,?,?,?)
         ON CONFLICT(actor_type,actor_id) DO UPDATE SET
           user_id=excluded.user_id, security_version=excluded.security_version, grant_id=excluded.grant_id`,
      )
      .run(subject.type, subject.id, userId, securityVersion, newId("grant"));
    const targetType = subject.type === "user" ? "user" : "api_key";
    database.audit({
      actorType: actor.type,
      actorId: actor.id,
      targetType,
      targetId: subject.id,
      action: enabled ? "admin.content.granted" : "admin.content.revoked",
      result: "success",
    });
    return review(deps, subject);
  });
}
