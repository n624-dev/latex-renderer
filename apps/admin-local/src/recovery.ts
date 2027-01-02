import { lstatSync } from "node:fs";
import {
  ApiKeyService,
  BrowserAuthenticationService,
  bootstrapInitialOwner,
  normalizeLoginName,
  parseAuthMode,
} from "@latex-renderer/auth";
import { utcTimestampSchema } from "@latex-renderer/contracts";
import {
  latestDatabaseMigration,
  RendererDatabase,
} from "@latex-renderer/database";
import { AppError, newId, nowIso } from "@latex-renderer/shared";
import { readSetupDatabase } from "../../../deploy/scripts/server-setup-state.mjs";
import {
  diagnoseInternalPrincipals,
  repairInternalPrincipal,
  retireLegacyInternalAccountKey,
} from "./internal-principals.js";

type Inspection = Pick<RendererDatabase, "raw">;

function schemaMismatch() {
  return new AppError(
    "LOCAL_SCHEMA_MISMATCH",
    "Database version mismatch. Run sudo n624-latex server recovery status and finish the update or use the matching release.",
    409,
  );
}

function requireCurrentSchema({ raw }: Inspection) {
  const table = raw
    .prepare(
      "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schema_migrations'",
    )
    .get();
  if (
    !table ||
    !raw
      .prepare("PRAGMA table_info(schema_migrations)")
      .all()
      .some((column) => column.name === "version")
  )
    throw schemaMismatch();
  const applied = raw
    .prepare("SELECT version FROM schema_migrations ORDER BY version LIMIT ?")
    .all(latestDatabaseMigration + 1);
  if (
    applied.length !== latestDatabaseMigration ||
    applied.some((row, i) => row.version !== i + 1)
  )
    throw schemaMismatch();
}

function emptyDatabase({ raw }: Inspection) {
  return !raw.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get();
}

function requireUpdateIdle() {
  // Even a journal without a recovery point means the update is in progress.
  try {
    if (
      !lstatSync("/var/lib/latex-renderer-update-recovery/operation.json", {
        throwIfNoEntry: false,
      })
    )
      return;
  } catch {
    // An unreadable journal cannot establish that the host is idle.
  }
  throw new AppError(
    "LOCAL_UPDATE_PENDING",
    "Run sudo n624-latex server recovery status as root and complete update recovery before changing the database.",
    409,
  );
}

export function localDatabase(source: string | RendererDatabase) {
  const path = typeof source === "string" ? source : undefined;
  let database = typeof source === "string" ? undefined : source;
  function inspectCurrent<T>(db: Inspection, inspect: (db: Inspection) => T) {
    requireCurrentSchema(db);
    return inspect(db);
  }
  return {
    read<T>(inspect: (db: Inspection) => T): T {
      if (path === undefined || path === ":memory:") {
        if (!database) throw schemaMismatch();
        return inspectCurrent(database, inspect);
      }
      return readSetupDatabase(path, (raw) => inspectCurrent({ raw }, inspect));
    },
    write(
      mode: "bootstrap" | "recovery" | "deployment" | "smoke" = "recovery",
    ) {
      // Deployment and its smoke checks run inside the update itself.
      if (mode === "recovery" || mode === "bootstrap") requireUpdateIdle();
      if (database) {
        requireCurrentSchema(database);
        return database;
      }
      if (path === undefined) throw schemaMismatch();
      if (mode !== "deployment" && path !== ":memory:") {
        const file = lstatSync(path, { throwIfNoEntry: false });
        if (!file && mode !== "bootstrap") throw schemaMismatch();
        // Reject an incompatible file before SQLite can open it for writing.
        if (file && file.size > 0)
          readSetupDatabase(path, (raw) => {
            if (mode !== "bootstrap" || !emptyDatabase({ raw }))
              requireCurrentSchema({ raw });
          });
      }
      const opened = new RendererDatabase(path);
      try {
        if (
          mode === "deployment" ||
          (mode === "bootstrap" && emptyDatabase(opened))
        )
          opened.migrate();
        else requireCurrentSchema(opened);
        database = opened;
        return opened;
      } catch (error) {
        opened.close();
        throw error;
      }
    },
    close() {
      if (path !== undefined) database?.close();
    },
  };
}

interface OwnerInput {
  authMode: string;
  loginName?: string | undefined;
  passwordFile?: string | undefined;
  subject?: string | undefined;
  issuer?: string | undefined;
}
export function localRecovery(
  source: RendererDatabase | ReturnType<typeof localDatabase>,
  {
    readPasswordFile,
    inputPassword,
    passwordPepper,
    apiKeys,
  }: {
    readPasswordFile?: (path: string) => string;
    inputPassword?: string | undefined;
    passwordPepper: () => Buffer;
    apiKeys: (database: RendererDatabase) => ApiKeyService;
  },
) {
  const access = "raw" in source ? localDatabase(source) : source;
  function ownerPassword(o: OwnerInput) {
    if (o.passwordFile !== undefined && readPasswordFile)
      return readPasswordFile(o.passwordFile);
    if (
      !inputPassword ||
      Buffer.byteLength(inputPassword) < 12 ||
      Buffer.byteLength(inputPassword) > 4097 ||
      /[\r\n]/.test(inputPassword)
    )
      throw new Error("Invalid password");
    return inputPassword;
  }
  return {
    async bootstrap(
      o: OwnerInput & { displayName: string; email?: string | undefined },
    ) {
      const authMode = parseAuthMode(o.authMode);
      const metadata = { displayName: o.displayName, email: o.email };
      let id: string;
      if (authMode === "password") {
        if (
          o.loginName === undefined ||
          (o.passwordFile === undefined && inputPassword === undefined)
        )
          throw new AppError(
            "BOOTSTRAP_OPTIONS_INVALID",
            "Password bootstrap requires --login-name and --password-file",
            400,
          );
        id = await bootstrapInitialOwner(
          access.write("bootstrap"),
          {
            ...metadata,
            method: "password",
            loginName: o.loginName,
            password: ownerPassword(o),
            passwordPepper: passwordPepper(),
          },
          String(process.geteuid?.() ?? -1),
        );
      } else if (o.subject === undefined || o.issuer === undefined) {
        throw new AppError(
          "BOOTSTRAP_OPTIONS_INVALID",
          "External bootstrap requires --subject and --issuer",
          400,
        );
      } else {
        id = await bootstrapInitialOwner(
          access.write("bootstrap"),
          {
            ...metadata,
            method: authMode,
            issuer: o.issuer,
            subject: o.subject,
          },
          String(process.geteuid?.() ?? -1),
        );
      }

      return id;
    },
    async provisionOwner(o: OwnerInput & { ownerId: string }) {
      if (!/^user_[a-f0-9]{32}$/.test(o.ownerId))
        throw new AppError("OWNER_ID_INVALID", "Owner id is invalid", 400);
      const authMode = parseAuthMode(o.authMode);
      const database = access.write();
      let loginName: string | undefined;
      let passwordHash: string | undefined;
      let issuer: string | undefined;
      let subject: string | undefined;
      if (authMode === "password") {
        if (
          o.loginName === undefined ||
          (o.passwordFile === undefined && inputPassword === undefined)
        )
          throw new AppError(
            "PROVISION_OPTIONS_INVALID",
            "Password provisioning requires --login-name and --password-file",
            400,
          );
        loginName = normalizeLoginName(o.loginName);
        const passwordAuth = new BrowserAuthenticationService({
          database,
          mode: "password",
          publicOrigin: "https://provision.invalid",
          passwordPepper: passwordPepper(),
        });
        passwordHash = await passwordAuth.hashPassword(
          ownerPassword(o),
          loginName,
        );
      } else {
        if (o.subject === undefined || o.issuer === undefined)
          throw new AppError(
            "PROVISION_OPTIONS_INVALID",
            "External provisioning requires --subject and --issuer",
            400,
          );
        issuer = strictIssuer(o.issuer, authMode);
        subject = boundedText(o.subject, "external identity subject", 500);
      }

      database.transaction(() => {
        const owner = database.raw
          .prepare(
            "SELECT id FROM users WHERE id=? AND role='owner' AND status='active'",
          )
          .get(o.ownerId) as { id: string } | undefined;
        if (owner === undefined)
          throw new AppError(
            "ACTIVE_OWNER_NOT_FOUND",
            "An active owner with that id was not found",
            404,
          );
        const timestamp = nowIso();
        if (authMode === "password") {
          if (
            database.browserAuth.getCredentialForUser(owner.id) !== undefined ||
            database.browserAuth.getCredentialByLogin(loginName ?? "") !==
              undefined
          )
            throw new AppError(
              "CREDENTIAL_ALREADY_EXISTS",
              "The owner or login name already has a password credential",
              409,
            );
          database.raw
            .prepare(
              `INSERT INTO local_credentials(user_id,login_name,password_hash,password_updated_at)
               VALUES (?,?,?,?)`,
            )
            .run(owner.id, loginName ?? "", passwordHash ?? "", timestamp);
        } else {
          if (
            database.browserAuth.findIdentity(
              authMode,
              issuer ?? "",
              subject ?? "",
            ) !== undefined ||
            database.browserAuth
              .identitiesForUser(owner.id)
              .some(
                (identity) =>
                  identity.provider === authMode && identity.issuer === issuer,
              )
          )
            throw new AppError(
              "IDENTITY_ALREADY_EXISTS",
              "The external identity or provider/issuer link already exists",
              409,
            );
          database.browserAuth.insertIdentity({
            id: newId("identity"),
            user_id: owner.id,
            provider: authMode,
            issuer: issuer ?? "",
            subject: subject ?? "",
            preferred_username: null,
            email_at_provider: null,
            linked_at: timestamp,
            last_seen_at: timestamp,
          });
        }
        database.raw
          .prepare(
            "UPDATE users SET security_version=security_version+1,updated_at=? WHERE id=?",
          )
          .run(timestamp, owner.id);
        database.browserAuth.revokeUserSessions(owner.id, timestamp);
        database.audit({
          actorType: "local",
          actorId: String(process.geteuid?.() ?? -1),
          action: "user.auth_provisioned",
          targetType: "user",
          targetId: owner.id,
          result: "success",
          metadata: { authMode },
        });
      });

      return authMode;
    },
    listUsers() {
      return access.read((database) =>
        database.raw
          .prepare(
            "SELECT id,email,display_name,role,status,security_version FROM users ORDER BY created_at",
          )
          .all(),
      );
    },
    enableUser(id: string) {
      const database = access.write();
      database.transaction(() => {
        const now = nowIso();
        const result = database.raw
          .prepare(
            "UPDATE users SET status='active', security_version=security_version+1, updated_at=? WHERE id=? AND status!='active'",
          )
          .run(now, id);
        if (result.changes !== 1)
          throw new AppError(
            "USER_NOT_FOUND_OR_ACTIVE",
            "User was not found or is already active",
            404,
          );
        database.audit({
          actorType: "local",
          actorId: String(process.geteuid?.() ?? -1),
          action: "user.enabled",
          targetType: "user",
          targetId: id,
          result: "success",
        });
      });
    },
    revokeAll() {
      const database = access.write();
      const changes = database.transaction(() => {
        const timestamp = nowIso();
        const result = database.apiKeys.revokeAll(timestamp);
        database.audit({
          actorType: "local",
          actorId: String(process.geteuid?.() ?? -1),
          action: "api_key.revoked_all",
          targetType: "system",
          targetId: "all",
          result: "success",
          metadata: { count: result },
        });
        return result;
      });

      return changes;
    },
    issueKey(serviceAccount: string) {
      const database = access.write();
      const generated = apiKeys(database).create("admin");
      database.transaction(() => {
        if (!database.serviceAccounts.activeExists(serviceAccount))
          throw new AppError(
            "SERVICE_ACCOUNT_NOT_FOUND",
            "Active service account does not exist",
            404,
          );

        database.raw
          .prepare(
            `INSERT INTO api_keys(id,service_account_id,name,prefix,kind,secret_hash,pepper_id,scopes_json,created_at,created_by) VALUES (?,?,?,?,?,?,?,?,?,'local-recovery')`,
          )
          .run(
            generated.id,
            serviceAccount,
            "break-glass",
            generated.prefix,
            generated.kind,
            generated.secretHash,
            generated.pepperId,
            JSON.stringify(["admin:*"]),
            nowIso(),
          );
        database.audit({
          actorType: "local",
          actorId: String(process.geteuid?.() ?? -1),
          action: "api_key.created",
          targetType: "api_key",
          targetId: generated.id,
          result: "success",
          metadata: { breakGlass: true },
        });
      });

      return generated.token;
    },
    diagnose(): ReturnType<typeof diagnoseInternalPrincipals> {
      return access.read(diagnoseInternalPrincipals);
    },
    repair(keyId: string) {
      return repairInternalPrincipal(
        access.write(),
        keyId,
        String(process.geteuid?.() ?? -1),
      );
    },
    retire(keyId: string, replacementKey: string) {
      return retireLegacyInternalAccountKey(
        access.write(),
        keyId,
        replacementKey,
        String(process.geteuid?.() ?? -1),
      );
    },
    revokeTicket(kid: string, o: { reason: string; expiresAt: string }) {
      if (!/^[A-Za-z0-9._-]{1,100}$/.test(kid))
        throw new AppError("INVALID_KEY_ID", "Ticket key id is invalid", 400);
      const expiry = utcTimestampSchema.safeParse(o.expiresAt);
      if (!expiry.success)
        throw new AppError(
          "INVALID_EXPIRY",
          "Expiry must be a valid date and time with Z or a UTC offset, such as 2030-01-01T09:00:00Z or 2030-01-01T18:00:00+09:00",
          400,
        );
      const expiresAt = expiry.data;
      if (Date.parse(expiresAt) <= Date.now())
        throw new AppError(
          "INVALID_EXPIRY",
          "Expiry must be in the future",
          400,
        );
      const database = access.write();
      database.transaction(() => {
        database.raw
          .prepare(
            `INSERT INTO revoked_tickets(selector_type,selector_value,reason,expires_at,created_at) VALUES ('kid',?,?,?,?) ON CONFLICT(selector_type,selector_value) DO UPDATE SET reason=excluded.reason,expires_at=excluded.expires_at,created_at=excluded.created_at`,
          )
          .run(kid, o.reason, expiresAt, nowIso());
        database.audit({
          actorType: "local",
          actorId: String(process.geteuid?.() ?? -1),
          action: "ticket_key.revoked",
          targetType: "ticket_key",
          targetId: kid,
          result: "success",
          metadata: { expiresAt },
        });
      });
    },
  };
}

export async function withLocalRecovery<T>(
  path: string,
  secrets: { apiKey?: Buffer; password?: Buffer; pepperId: string },
  inputPassword: string | undefined,
  run: (operations: ReturnType<typeof localRecovery>) => Promise<T> | T,
) {
  if (process.geteuid?.() !== 0) throw new Error("Root required");
  const database = localDatabase(path);
  try {
    const operations = localRecovery(database, {
      inputPassword,
      passwordPepper: () => {
        if (!secrets.password) throw new Error("Missing password pepper");
        return secrets.password;
      },
      apiKeys: (opened) => {
        if (!secrets.apiKey) throw new Error("Missing API key pepper");
        return new ApiKeyService(
          opened,
          new Map([[secrets.pepperId, secrets.apiKey]]),
          secrets.pepperId,
        );
      },
    });
    return await run(operations);
  } finally {
    database.close();
  }
}
function boundedText(value: string, label: string, maximum: number): string {
  if (
    value.trim() !== value ||
    value.length < 1 ||
    value.length > maximum ||
    hasControlCharacters(value)
  )
    throw new AppError("BOOTSTRAP_VALUE_INVALID", `${label} is invalid`, 400);
  return value;
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function strictIssuer(
  value: string,
  mode: "cloudflare-access" | "oidc",
): string {
  // Validate the raw identifier before parsing: URL would silently remove
  // whitespace/control characters that must not enter an exact OIDC identity.
  const url = new URL(boundedText(value, "external identity issuer", 2048));
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  )
    throw new AppError("ISSUER_INVALID", "Issuer must be an HTTPS URL", 400);
  if (mode === "cloudflare-access" && url.pathname !== "/")
    throw new AppError(
      "ISSUER_INVALID",
      "Cloudflare Access issuer must be an HTTPS origin",
      400,
    );
  return mode === "cloudflare-access" ? url.origin : value;
}
