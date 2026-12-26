import { SignInRequests, requireSignInWrites } from "@latex-renderer/database";
import { UsersService } from "./users.js";
import { AppError } from "@latex-renderer/shared";
import type { AdminActor, AdminDependencies } from "../types.js";

type Decision =
  { role: "user" | "admin" | "owner" } | { userId: string } | { decline: true };

export function decideRequest(
  deps: AdminDependencies,
  actor: AdminActor,
  id: string,
  decision: Decision,
) {
  const { database: db, browserAuth: auth } = deps;
  return db.transaction(() => {
    requireSignInWrites(db, deps.writeEnabled);
    const current = db.users.get(actor.userId);
    if (current?.status !== "active" || current.role !== actor.role)
      throw new AppError("ADMIN_FORBIDDEN", "Administrator required", 403);
    const now = new Date(),
      timestamp = now.toISOString();
    const queue = new SignInRequests(db);
    const row = queue.get(id, timestamp);
    const audit = {
      actorType: actor.type,
      actorId: actor.id,
      targetType: "sign-in-request",
      targetId: id,
      result: "success",
    };
    if ("decline" in decision) {
      queue.decline(row, now);
      db.audit({ ...audit, action: "sign-in.declined" });
      return { id };
    }
    // Adding a login to an existing account grants all of its privileges.
    if (
      ("userId" in decision || decision.role === "owner") &&
      current.role !== "owner"
    )
      throw new AppError(
        "OWNER_REQUIRED",
        "Only an owner can grant this access",
        403,
      );
    if (!auth.requestsEnabled)
      throw new AppError(
        "AUTH_MODE_MISMATCH",
        "Access requests are disabled",
        409,
      );
    if (
      auth.externalProvider !== row.provider ||
      auth.externalIssuer !== row.issuer
    )
      throw new AppError(
        "AUTH_MODE_MISMATCH",
        "The identity provider has changed",
        409,
      );
    if (db.browserAuth.findIdentity(row.provider, row.issuer, row.subject))
      throw new AppError(
        "IDENTITY_CONFLICT",
        "External identity is already assigned",
        409,
      );
    const authentication = {
      type: "external" as const,
      subject: row.subject,
      emailAtProvider: row.email ?? undefined,
    };
    let userId: string;
    if ("userId" in decision) {
      userId = decision.userId;
      const user = db.users.get(userId);
      if (user?.status !== "active")
        throw new AppError("ACCOUNT_DISABLED", "Active account required", 409);
      if (
        db.browserAuth
          .identitiesForUser(userId)
          .some(
            (item) =>
              item.provider === row.provider && item.issuer === row.issuer,
          )
      )
        throw new AppError(
          "IDENTITY_CONFLICT",
          "External identity is already assigned",
          409,
        );
      db.users.incrementSecurityVersion(userId, timestamp);
      auth.createExternalIdentity({
        userId,
        subject: authentication.subject,
        email: authentication.emailAtProvider,
        createdAt: timestamp,
      });
    } else {
      userId = new UsersService(deps).insertWithCredential(actor, {
        displayName: row.displayName,
        email: row.email,
        role: decision.role,
        authentication,
      });
    }
    // The identity insert trigger consumes the request under this same lock.
    db.audit({
      ...audit,
      action: "sign-in.approved",
      metadata: {
        userId,
        provider: row.provider,
        existing: "userId" in decision,
      },
    });
    return { id: userId };
  });
}
