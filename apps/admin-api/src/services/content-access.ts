import { AppError, newId, nowIso, sha256Hex } from "@latex-renderer/shared";
import type { ApiKeyRow } from "@latex-renderer/database";
import type { AdminActor, AdminDependencies } from "../types.js";

type Subject = Pick<AdminActor, "type" | "id">;
export function forbidden() {
  return new AppError("ADMIN_FORBIDDEN", "Admin access is not permitted", 403);
}

// A user grant applies only to browser sessions. A key needs its own grant,
// even if its owner has one or its normal scopes include a wildcard.
const grantQuery = `FROM admin_content_grants g
     LEFT JOIN users u ON u.id=g.user_id AND u.security_version=g.security_version
       AND u.status='active' AND u.role IN ('admin','owner')
     WHERE g.actor_type=?`;

function grantState(deps: AdminDependencies, subject: Subject) {
  return deps.database.raw
    .prepare(`SELECT g.grant_id,u.id,u.role ${grantQuery} AND g.actor_id=?`)
    .get(subject.type, subject.id);
}

function eligibleUser<T extends { role: string; status: string }>(
  user: T | undefined,
) {
  return user?.status === "active" &&
    (user.role === "admin" || user.role === "owner")
    ? user
    : undefined;
}

// Only pass keys from the visible key repository. Resolve their accounts in
// one batch, independently of the service account picker's current page.
function keyTargets({ database }: AdminDependencies, keys: ApiKeyRow[]) {
  const now = nowIso();
  const active = keys.filter(
    (key) =>
      key.kind === "admin" &&
      key.revoked_at === null &&
      (key.expires_at === null || key.expires_at > now),
  );
  const owners = database.serviceAccounts.ownersOfActiveAccounts([
    ...new Set(active.map((key) => key.service_account_id)),
  ]);
  const targets = new Map<string, { id: string; security_version: number }>();
  for (const key of active) {
    const user = eligibleUser(owners.get(key.service_account_id));
    if (user) targets.set(key.id, user);
  }
  return targets;
}

export function keyMenuItems(
  deps: AdminDependencies,
  actor: AdminActor,
  items: ApiKeyRow[],
) {
  if (actor.type !== "user" || actor.role !== "owner") return items;
  const keys = items.filter((key) => key.kind === "admin");
  if (!keys.length) return items;
  const targets = keyTargets(deps, keys);
  // An existing grant may still be revoked after the key or account is disabled.
  const inactive = keys.filter((key) => !targets.has(key.id));
  const grants = inactive.length
    ? deps.database.raw
        .prepare(
          `SELECT g.actor_id ${grantQuery} AND g.actor_id IN (${inactive.map(() => "?").join(",")}) AND u.id IS NOT NULL`,
        )
        .all("admin_key", ...inactive.map((key) => key.id))
    : [];
  const enabled = new Set(grants.map((row) => row.actor_id));
  return items.map((key) =>
    key.kind === "admin"
      ? {
          ...key,
          canReviewContentAccess: targets.has(key.id) || enabled.has(key.id),
        }
      : key,
  );
}

function grantTarget(deps: AdminDependencies, subject: Subject) {
  if (subject.type === "user")
    return eligibleUser(deps.database.users.get(subject.id));
  const key = deps.database.apiKeys.get(subject.id);
  return key && keyTargets(deps, [key]).get(key.id);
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
    const target = grantTarget(deps, subject);
    const canEnable = target !== undefined;
    if (enabled === undefined) return { ...current, canEnable };
    if (expectedVersion !== current.version)
      throw new AppError(
        "CONTENT_ACCESS_CONFLICT",
        "User authorization changed",
        409,
      );
    if (enabled && !target) throw forbidden();
    const grant = enabled ? target : undefined;
    database.raw
      .prepare(
        `INSERT INTO admin_content_grants(actor_type,actor_id,user_id,security_version,grant_id)
         VALUES(?,?,?,?,?)
         ON CONFLICT(actor_type,actor_id) DO UPDATE SET
           user_id=excluded.user_id, security_version=excluded.security_version, grant_id=excluded.grant_id`,
      )
      .run(
        subject.type,
        subject.id,
        grant?.id ?? null,
        grant?.security_version ?? null,
        newId("grant"),
      );
    const targetType = subject.type === "user" ? "user" : "api_key";
    database.audit({
      actorType: actor.type,
      actorId: actor.id,
      targetType,
      targetId: subject.id,
      action: enabled ? "admin.content.granted" : "admin.content.revoked",
      result: "success",
    });
    return { ...review(deps, subject), canEnable };
  });
}
