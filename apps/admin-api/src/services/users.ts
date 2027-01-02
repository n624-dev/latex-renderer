import { AppError, newId, nowIso } from "@latex-renderer/shared";
import type { AdminActor, AdminDependencies } from "../types.js";

const AUDIT_SECRET_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [
    /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
    "[REDACTED_JWT]",
  ],
  [/\b(?:lra|lrk)_[A-Za-z0-9_-]{4,}\b/gi, "[REDACTED_API_TOKEN]"],
  [/\bBearer\s+\S+/gi, "Bearer [REDACTED_TOKEN]"],
];

// A standalone 6-8 digit run has the shape of a one-time code, including when
// it follows non-Latin text such as a Japanese label. It is kept only when the
// text immediately before it names a non-secret reference, such as a ticket
// number, an extension or a date. A number after any other label (for example
// "code" or "OTP") or with no label is still redacted, because an unlabelled
// number cannot be told apart from a one-time code.
const ONE_TIME_CODE_SHAPE =
  /(?<![A-Za-z0-9_\p{Nd}])\p{Nd}{6,8}(?![A-Za-z0-9_\p{Nd}])/gu;
const NON_SECRET_REFERENCE_LABEL = new RegExp(
  "(?:(?<![\\p{L}\\p{N}_])(?:" +
    // Words that also appear in ordinary sentences ("reset request") count
    // only with an explicit number marker.
    "(?:request|order|case)\\.?\\s*(?:no\\.?|number|id|#|＃|番号)|" +
    "(?:tickets?|issues?|incidents?|inc|invoices?|ref|reference|ext|extension|date)\\.?" +
    "(?:\\s*(?:no\\.?|number|id|番号))?)|" +
    "(?:チケット|問い合わせ|問合せ|案件|内線|日付|受付)(?:\\s*番号)?)" +
    "\\s*[:：#＃]?\\s*$",
  "iu",
);

function redactAuditReason(reason: string): {
  reason: string;
  redacted: boolean;
} {
  const labelled = AUDIT_SECRET_PATTERNS.reduce(
    (redacted, [pattern, replacement]) =>
      redacted.replace(pattern, replacement),
    reason,
  );
  const redacted = labelled.replace(
    ONE_TIME_CODE_SHAPE,
    (digits, offset: number, text: string) =>
      NON_SECRET_REFERENCE_LABEL.test(
        text.slice(Math.max(0, offset - 32), offset),
      )
        ? digits
        : "[REDACTED_OTP]",
  );
  return { reason: redacted, redacted: redacted !== reason };
}

export function auditReasonMetadata(reason: string) {
  const result = redactAuditReason(reason);
  return result.redacted
    ? { reason: result.reason, reasonRedacted: true }
    : { reason: result.reason };
}

export class UsersService {
  constructor(private readonly deps: AdminDependencies) {}

  list(
    options: {
      cursor?: string | undefined;
      limit?: number | undefined;
      query?: string | undefined;
    } = {},
  ) {
    const page = this.deps.database.users.listPage(options);
    return {
      ...page,
      // Credential/identity lookups are performed only for this page.
      items: page.items.map((row) => this.snapshot(row)),
    };
  }

  get(id: string) {
    const row = this.deps.database.users.get(id);
    if (row === undefined)
      throw new AppError("USER_NOT_FOUND", "User does not exist", 404);
    return this.snapshot(row);
  }

  async create(
    actor: AdminActor,
    input: {
      email?: string | null | undefined;
      displayName: string;
      role: "owner" | "admin" | "user";
      authentication:
        | {
            type: "external";
            subject: string;
            preferredUsername?: string | undefined;
            emailAtProvider?: string | undefined;
          }
        | { type: "password"; loginName: string; password: string };
    },
  ): Promise<string> {
    if (input.role === "owner" && actor.role !== "owner") {
      throw new AppError(
        "OWNER_REQUIRED",
        "Only an owner can create another owner",
        403,
      );
    }
    if (
      input.authentication.type === "password"
        ? !this.deps.browserAuth.isMethodEnabled("password")
        : this.deps.browserAuth.externalProvider === undefined
    )
      throw new AppError(
        "AUTH_MODE_MISMATCH",
        "User authentication must use an enabled authentication method",
        409,
      );
    if (input.authentication.type === "password") {
      const existing = this.deps.database.browserAuth.getCredentialByLogin(
        input.authentication.loginName,
      );
      if (existing !== undefined)
        throw new AppError(
          "LOGIN_NAME_CONFLICT",
          "Login name is already assigned",
          409,
        );
    } else if (
      this.deps.browserAuth.externalProvider !== undefined &&
      this.deps.browserAuth.externalIssuer !== undefined &&
      this.deps.database.browserAuth.findIdentity(
        this.deps.browserAuth.externalProvider,
        this.deps.browserAuth.externalIssuer,
        input.authentication.subject,
      ) !== undefined
    ) {
      throw new AppError(
        "IDENTITY_CONFLICT",
        "External identity is already assigned",
        409,
      );
    }
    const auth = input.authentication;
    const authentication =
      auth.type === "password"
        ? {
            type: "password" as const,
            loginName: auth.loginName,
            passwordHash: await this.deps.browserAuth.hashPassword(
              auth.password,
              auth.loginName,
            ),
          }
        : auth;
    try {
      return this.deps.database.transaction(() =>
        this.insertWithCredential(actor, {
          ...input,
          authentication,
        }),
      );
    } catch (error) {
      throw mapLoginNameConflict(error);
    }
  }

  /** Caller holds the write lock and has validated the credential and role. */
  insertWithCredential(
    actor: AdminActor,
    input: {
      displayName: string;
      email?: string | null | undefined;
      role: "owner" | "admin" | "user";
      authentication:
        | { type: "password"; loginName: string; passwordHash: string }
        | {
            type: "external";
            subject: string;
            preferredUsername?: string | undefined;
            emailAtProvider?: string | undefined;
          };
    },
  ) {
    const id = newId("user");
    const timestamp = nowIso();
    this.deps.database.users.insertInvitation({
      id,
      email: input.email ?? null,
      displayName: input.displayName,
      role: input.role,
      createdBy: actor.id,
      timestamp,
    });
    if (input.authentication.type === "password") {
      this.deps.database.browserAuth.upsertCredential({
        user_id: id,
        login_name: input.authentication.loginName,
        password_hash: input.authentication.passwordHash,
        password_updated_at: timestamp,
      });
    } else {
      this.deps.browserAuth.createExternalIdentity({
        userId: id,
        subject: input.authentication.subject,
        preferredUsername: input.authentication.preferredUsername,
        email: input.authentication.emailAtProvider,
        createdAt: timestamp,
      });
    }
    this.deps.database.webPrincipals.ensure(id);
    this.deps.database.audit({
      actorType: actor.type,
      actorId: actor.id,
      action: "user.created",
      targetType: "user",
      targetId: id,
      result: "success",
      metadata: {
        role: input.role,
        authenticationType: input.authentication.type,
      },
    });
    return id;
  }

  unlinkIdentity(
    actor: AdminActor,
    id: string,
    identityId: string,
    reason: string,
  ): { id: string; identityId: string } {
    if (actor.role !== "owner") {
      throw new AppError(
        "OWNER_REQUIRED",
        "Only an owner can unlink an external identity",
        403,
      );
    }
    if (actor.userId === id)
      throw new AppError(
        "SELF_IDENTITY_UNLINK_REJECTED",
        "Use another owner account to unlink this identity",
        409,
      );
    return this.deps.database.transaction(() => {
      this.get(id);
      const identity = this.deps.database.browserAuth
        .identitiesForUser(id)
        .find((candidate) => candidate.id === identityId);
      if (identity === undefined)
        throw new AppError(
          "IDENTITY_NOT_FOUND",
          "Identity does not exist",
          404,
        );
      const timestamp = nowIso();
      this.deps.database.browserAuth.revokeUserSessions(id, timestamp);
      if (this.deps.database.browserAuth.deleteIdentity(id, identityId) !== 1)
        throw new AppError(
          "IDENTITY_CONFLICT",
          "Identity changed while unlinking",
          409,
        );
      this.deps.database.users.incrementSecurityVersion(id, timestamp);
      this.deps.database.audit({
        actorType: actor.type,
        actorId: actor.id,
        action: "user.identity_unlinked",
        targetType: "user",
        targetId: id,
        result: "success",
        metadata: {
          ...auditReasonMetadata(reason),
          identityId,
          provider: identity.provider,
          issuer: identity.issuer,
        },
      });
      return { id, identityId };
    });
  }

  async resetPassword(
    actor: AdminActor,
    id: string,
    input: { loginName: string; password: string; reason: string },
  ): Promise<{ id: string; loginName: string }> {
    if (actor.role !== "owner")
      throw new AppError(
        "OWNER_REQUIRED",
        "Only an owner can reset passwords",
        403,
      );
    if (!this.deps.browserAuth.isMethodEnabled("password"))
      throw new AppError(
        "AUTH_MODE_MISMATCH",
        "Password authentication is not enabled",
        409,
      );
    this.get(id);
    const existing = this.deps.database.browserAuth.getCredentialByLogin(
      input.loginName,
    );
    if (existing !== undefined && existing.user_id !== id)
      throw new AppError(
        "LOGIN_NAME_CONFLICT",
        "Login name is already assigned",
        409,
      );
    const passwordHash = await this.deps.browserAuth.hashPassword(
      input.password,
      input.loginName,
    );
    const timestamp = nowIso();
    try {
      this.deps.database.transaction(() => {
        this.deps.database.browserAuth.upsertCredential({
          user_id: id,
          login_name: input.loginName,
          password_hash: passwordHash,
          password_updated_at: timestamp,
        });
        this.deps.database.users.incrementSecurityVersion(id, timestamp);
        this.deps.database.browserAuth.revokeUserSessions(id, timestamp);
        this.deps.database.audit({
          actorType: actor.type,
          actorId: actor.id,
          action: "user.password_reset",
          targetType: "user",
          targetId: id,
          result: "success",
          metadata: auditReasonMetadata(input.reason),
        });
      });
    } catch (error) {
      throw mapLoginNameConflict(error);
    }
    return { id, loginName: input.loginName };
  }

  changeStatus(
    actor: AdminActor,
    id: string,
    action: "enable" | "disable",
  ): { id: string; status: string } {
    const status = action === "disable" ? "disabled" : "active";
    return this.deps.database.transaction(() => {
      const target = this.get(id);
      if (target.role === "owner") {
        // Either status transition of an owner account requires an owner.
        if (actor.role !== "owner") {
          throw new AppError(
            "OWNER_REQUIRED",
            action === "disable"
              ? "Only an owner can disable an owner"
              : "Only an owner can enable an owner",
            403,
          );
        }
        if (
          action === "disable" &&
          this.deps.database.users.countActiveOwners() <= 1
        ) {
          throw new AppError(
            "LAST_OWNER",
            "The final active owner cannot be disabled",
            409,
          );
        }
      }
      if (this.deps.database.users.setStatus(id, status, nowIso()) !== 1) {
        throw new AppError("USER_NOT_FOUND", "User does not exist", 404);
      }
      this.deps.database.audit({
        actorType: actor.type,
        actorId: actor.id,
        action: action === "disable" ? "user.disabled" : "user.enabled",
        targetType: "user",
        targetId: id,
        result: "success",
      });
      return { id, status };
    });
  }

  update(
    actor: AdminActor,
    id: string,
    input: {
      email?: string | null | undefined;
      displayName?: string | undefined;
      role?: "owner" | "admin" | "user" | undefined;
    },
  ): void {
    this.deps.database.transaction(() => {
      const target = this.get(id);
      if (input.role !== undefined && input.role !== target.role) {
        if (actor.role !== "owner") {
          throw new AppError(
            "OWNER_REQUIRED",
            "Only an owner can change roles",
            403,
          );
        }
        if (
          target.role === "owner" &&
          target.status === "active" &&
          input.role !== "owner" &&
          this.deps.database.users.countActiveOwners() <= 1
        ) {
          throw new AppError(
            "LAST_OWNER",
            "The final active owner cannot be demoted",
            409,
          );
        }
      }
      if (this.deps.database.users.update(id, input, nowIso()) !== 1) {
        throw new AppError("USER_NOT_FOUND", "User does not exist", 404);
      }
      const entry = {
        actorType: actor.type,
        actorId: actor.id,
        targetType: "user",
        targetId: id,
        result: "success",
      };
      // Edit forms also send unchanged values. Record only actual changes.
      const roleChanged =
        input.role !== undefined && input.role !== target.role;
      const profile = {
        ...(input.email !== undefined &&
          input.email !== target.email && { email: input.email }),
        ...(input.displayName !== undefined &&
          input.displayName !== target.display_name && {
            displayName: input.displayName,
          }),
      };
      if (roleChanged)
        this.deps.database.audit({
          ...entry,
          action: "user.role_changed",
          metadata: { role: input.role },
        });
      if (!roleChanged || Object.keys(profile).length)
        this.deps.database.audit({
          ...entry,
          action: "user.updated",
          metadata: profile,
        });
    });
  }

  private snapshot(
    row: ReturnType<
      AdminDependencies["database"]["users"]["get"]
    > extends infer T
      ? Exclude<T, undefined>
      : never,
  ) {
    const credential = this.deps.database.browserAuth.getCredentialForUser(
      row.id,
    );
    return {
      id: row.id,
      email: row.email,
      display_name: row.display_name,
      role: row.role,
      status: row.status,
      security_version: row.security_version,
      created_at: row.created_at,
      updated_at: row.updated_at,
      last_login_at: row.last_login_at,
      identities: this.deps.database.browserAuth
        .identitiesForUser(row.id)
        .map((identity) => ({
          id: identity.id,
          provider: identity.provider,
          issuer: identity.issuer,
          subject: identity.subject,
          preferred_username: identity.preferred_username,
          email_at_provider: identity.email_at_provider,
          linked_at: identity.linked_at,
          last_seen_at: identity.last_seen_at,
        })),
      credential:
        credential === undefined
          ? null
          : {
              login_name: credential.login_name,
              password_updated_at: credential.password_updated_at,
            },
    };
  }
}

function mapLoginNameConflict(error: unknown): unknown {
  const candidate = error as { message?: unknown };
  const message =
    typeof candidate.message === "string" ? candidate.message : "";
  if (
    message.includes("UNIQUE constraint failed: local_credentials.login_name")
  )
    return new AppError(
      "LOGIN_NAME_CONFLICT",
      "Login name is already assigned",
      409,
    );
  return error;
}
