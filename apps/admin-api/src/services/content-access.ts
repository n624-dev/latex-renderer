import { AppError, newId, nowIso } from "@latex-renderer/shared";
import type { AdminActor, AdminDependencies } from "../types.js";

type Subject = Pick<AdminActor, "type" | "id">;
export function forbidden() {
  return new AppError("ADMIN_FORBIDDEN", "Admin access is not permitted", 403);
}

// A user grant applies only to browser sessions. A key needs its own grant,
// even if its owner has one or its normal scopes include a wildcard.
function grant(deps: AdminDependencies, subject: Subject) {
  return deps.database.raw
    .prepare(
      `SELECT g.grant_id,u.id,u.role FROM admin_content_grants g
     JOIN users u ON u.id=g.user_id AND u.security_version=g.security_version
     WHERE g.actor_type=? AND g.actor_id=? AND u.status='active' AND u.role IN ('admin','owner')`,
    )
    .get(subject.type, subject.id);
}

export function contentAccess(
  deps: AdminDependencies,
  actor: AdminActor,
  ownerId: string,
) {
  const row = grant(deps, actor);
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
  subject: Subject,
  enabled?: boolean,
) {
  if (actor.role !== "owner" || actor.type !== "user") throw forbidden();
  const { database } = deps;
  return database.transaction(() => {
    const owner = database.users.get(actor.userId);
    if (owner?.role !== "owner" || owner.status !== "active") throw forbidden();
    if (enabled === undefined) return { enabled: !!grant(deps, subject) };
    database.raw
      .prepare(
        "DELETE FROM admin_content_grants WHERE actor_type=? AND actor_id=?",
      )
      .run(subject.type, subject.id);
    if (enabled) {
      let userId = subject.id;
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
      database.raw
        .prepare(
          `INSERT INTO admin_content_grants(actor_type,actor_id,user_id,security_version,grant_id) VALUES(?,?,?,?,?)`,
        )
        .run(
          subject.type,
          subject.id,
          userId,
          user.security_version,
          newId("grant"),
        );
    }
    const targetType = subject.type === "user" ? "user" : "api_key";
    database.audit({
      actorType: actor.type,
      actorId: actor.id,
      targetType,
      targetId: subject.id,
      action: enabled ? "admin.content.granted" : "admin.content.revoked",
      result: "success",
    });
    return { enabled };
  });
}
