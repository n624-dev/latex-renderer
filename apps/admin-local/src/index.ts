#!/usr/bin/env node
import { lstatSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { Command } from "commander";
import { ApiKeyService } from "@latex-renderer/auth";
import {
  jobHasKeptOutputsSql,
  legacyArtifactRetentionHours,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  AppError,
  boundedIntegerEnvironment,
  newId,
  nowIso,
} from "@latex-renderer/shared";
import { localDatabase, localRecovery } from "./recovery.js";

const allowedGid =
  process.env.LATEX_RENDERER_ADMIN_GID === undefined
    ? undefined
    : boundedIntegerEnvironment(
        process.env,
        "LATEX_RENDERER_ADMIN_GID",
        0,
        0,
        4_294_967_295,
      );
const processGroups = process.getgroups?.() ?? [];
if (
  process.geteuid?.() !== 0 &&
  (allowedGid === undefined || !processGroups.includes(allowedGid))
)
  throw new Error("Must run as root or a configured recovery group member");
const rendererEnvironmentFile = process.env.RENDERER_ENV_FILE;
if (rendererEnvironmentFile !== undefined) {
  const installed = parseEnv(readFileSync(rendererEnvironmentFile, "utf8"));
  // The release deployer can be the first process to migrate the database.
  process.env.ARTIFACT_RETENTION_HOURS = String(
    legacyArtifactRetentionHours(installed),
  );
}
const access = localDatabase(required("DATABASE_PATH"));
function apiKeys(database: RendererDatabase) {
  const pepperId = process.env.API_KEY_PEPPER_ID ?? "v1";
  return new ApiKeyService(
    database,
    new Map([[pepperId, readFileSync(required("API_KEY_PEPPER_FILE"))]]),
    pepperId,
  );
}

const recovery = localRecovery(access, {
  apiKeys,
  passwordPepper: () => readFileSync(required("AUTH_PASSWORD_PEPPER_FILE")),
  readPasswordFile: readBootstrapPassword,
});
const program = new Command().name("latex-renderer-admin-local");
program
  .command("bootstrap")
  .requiredOption("--auth-mode <mode>")
  .requiredOption("--display-name <name>")
  .option("--email <email>")
  .option("--subject <subject>")
  .option("--issuer <issuer>")
  .option("--login-name <name>")
  .option("--password-file <path>")
  .action(
    async (o: {
      authMode: string;
      email?: string | undefined;
      displayName: string;
      subject?: string | undefined;
      issuer?: string | undefined;
      loginName?: string | undefined;
      passwordFile?: string | undefined;
    }) => {
      const id = await recovery.bootstrap(o);
      process.stdout.write(`${id}\n`);
    },
  );
const localAuth = program.command("auth");
localAuth
  .command("provision-owner")
  .description(
    "Provision a new browser-auth method for an existing active owner before an AUTH_MODE switch",
  )
  .requiredOption("--owner-id <id>")
  .requiredOption("--auth-mode <mode>")
  .option("--subject <subject>")
  .option("--issuer <issuer>")
  .option("--login-name <name>")
  .option("--password-file <path>")
  .requiredOption("--yes")
  .action(
    async (o: {
      ownerId: string;
      authMode: string;
      subject?: string | undefined;
      issuer?: string | undefined;
      loginName?: string | undefined;
      passwordFile?: string | undefined;
    }) => {
      const authMode = await recovery.provisionOwner(o);
      process.stdout.write(
        `${authMode} authentication provisioned for ${o.ownerId}; existing browser sessions were revoked.\n`,
      );
    },
  );
program
  .command("revoke-all")
  .requiredOption("--yes")
  .action(() => {
    const changes = recovery.revokeAll();
    process.stdout.write(`${String(changes)} keys revoked\n`);
  });
program
  .command("enable-user")
  .argument("<id>")
  .requiredOption("--yes")
  .action((id: string) => {
    recovery.enableUser(id);
    process.stdout.write(`${id} enabled\n`);
  });
program
  .command("create-break-glass")
  .requiredOption("--service-account <id>")
  .requiredOption("--yes")
  .action((o: { serviceAccount: string }) => {
    process.stdout.write(`${recovery.issueKey(o.serviceAccount)}\n`);
  });
const localUsers = program.command("users");
localUsers.command("list").action(() => {
  process.stdout.write(
    `${JSON.stringify({ items: recovery.listUsers() }, null, 2)}\n`,
  );
});
localUsers
  .command("enable")
  .requiredOption("--email <email>")
  .requiredOption("--yes")
  .action((o: { email: string }) => {
    const database = access.write();
    const id = database.transaction(() => {
      const now = nowIso();
      const row = database.raw
        .prepare("SELECT id FROM users WHERE email=? COLLATE NOCASE")
        .get(o.email) as { id: string } | undefined;
      if (row === undefined)
        throw new AppError("USER_NOT_FOUND", "User does not exist", 404);
      const result = database.raw
        .prepare(
          "UPDATE users SET status='active',security_version=security_version+1,updated_at=? WHERE id=? AND status!='active'",
        )
        .run(now, row.id);
      if (result.changes !== 1)
        throw new AppError(
          "USER_ALREADY_ACTIVE",
          "User is already active",
          409,
        );
      database.audit({
        actorType: "local",
        actorId: String(process.geteuid?.() ?? -1),
        action: "user.enabled",
        targetType: "user",
        targetId: row.id,
        result: "success",
      });
      return row.id;
    });
    process.stdout.write(`${id} enabled\n`);
  });
const localKeys = program.command("api-keys");
localKeys
  .command("revoke-all")
  .requiredOption("--yes")
  .action(() => {
    const changes = recovery.revokeAll();
    process.stdout.write(`${String(changes)} keys revoked\n`);
  });
localKeys
  .command("create-break-glass")
  .requiredOption("--service-account <id>")
  .requiredOption("--yes")
  .action((o: { serviceAccount: string }) => {
    process.stdout.write(`${recovery.issueKey(o.serviceAccount)}\n`);
  });
const internalPrincipals = program
  .command("internal-principals")
  .description(
    "Recover existing internal Web and Remote MCP rendering identities",
  )
  .addHelpText(
    "after",
    `
Recovery order
  1. Run diagnose and identify the affected internal key and any legacy external keys.
  2. Issue and verify replacements on a separate external account for the same user.
  3. Run retire-legacy-key for each replaced key with --replacement-key <id> --yes.
  4. Run repair <internal-key-id> --yes, then run diagnose again.
`,
  );
internalPrincipals
  .command("diagnose")
  .description(
    "Check internal Web and Remote MCP rendering identities and list legacy external keys",
  )
  .action(() => {
    process.stdout.write(`${JSON.stringify(recovery.diagnose(), null, 2)}\n`);
  });
internalPrincipals
  .command("repair")
  .argument("<key-id>")
  .description(
    "Restore the existing internal rendering identity reported by diagnose",
  )
  .requiredOption("--yes")
  .action((keyId: string) => {
    const repaired = recovery.repair(keyId);
    process.stdout.write(`${JSON.stringify({ keyId, repaired })}\n`);
  });
internalPrincipals
  .command("retire-legacy-key")
  .argument("<key-id>")
  .description(
    "Revoke a legacy external key after verifying that its replacement works",
  )
  .requiredOption("--replacement-key <id>")
  .requiredOption("--yes")
  .action((keyId: string, { replacementKey }: { replacementKey: string }) => {
    const revoked = recovery.retire(keyId, replacementKey);
    process.stdout.write(`${JSON.stringify({ keyId, revoked })}\n`);
  });
const localTickets = program.command("tickets");
localTickets
  .command("revoke-kid")
  .argument("<kid>")
  .requiredOption("--reason <reason>")
  .requiredOption("--expires-at <date>")
  .requiredOption("--yes")
  .action((kid: string, o: { reason: string; expiresAt: string }) => {
    recovery.revokeTicket(kid, o);
    process.stdout.write(`${kid} revoked\n`);
  });
const webPrincipals = program.command("web-principals");
webPrincipals
  .command("ensure")
  .requiredOption("--yes")
  .action(() => {
    const database = access.write(
      rendererEnvironmentFile === undefined ? "recovery" : "deployment",
    );
    const created = database.transaction(() =>
      database.webPrincipals.ensureAll(),
    );
    process.stdout.write(
      `${JSON.stringify({ created, total: database.raw.prepare("SELECT COUNT(*) AS count FROM web_principals").get() })}\n`,
    );
  });
const smokeKey = program.command("smoke-key");
smokeKey
  .command("create")
  .requiredOption("--owner-id <id>")
  .requiredOption("--yes")
  .action((o: { ownerId: string }) => {
    const database = access.write("smoke");
    if (!/^user_[a-f0-9]{32}$/.test(o.ownerId))
      throw new AppError("OWNER_ID_INVALID", "Owner id is invalid", 400);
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
    const serviceAccountId = newId("sa"),
      generated = apiKeys(database).create("render"),
      timestamp = nowIso(),
      expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    database.transaction(() => {
      database.raw
        .prepare(
          `INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at,purpose)
    VALUES (?,?,?,'ci','active',1,?,?,'production-smoke')`,
        )
        .run(
          serviceAccountId,
          owner.id,
          `production-smoke-${serviceAccountId}`,
          timestamp,
          timestamp,
        );
      database.raw
        .prepare(
          `INSERT INTO api_keys(id,service_account_id,name,prefix,kind,secret_hash,pepper_id,scopes_json,expires_at,created_at,created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,'local-smoke-test')`,
        )
        .run(
          generated.id,
          serviceAccountId,
          "production-smoke",
          generated.prefix,
          generated.kind,
          generated.secretHash,
          generated.pepperId,
          JSON.stringify(["render:create", "render:read:own"]),
          expiresAt,
          timestamp,
        );
      database.audit({
        actorType: "local",
        actorId: String(process.geteuid?.() ?? -1),
        action: "api_key.created",
        targetType: "api_key",
        targetId: generated.id,
        result: "success",
        metadata: { smokeTest: true, expiresAt },
      });
    });
    process.stdout.write(
      `${JSON.stringify({ token: generated.token, keyId: generated.id, serviceAccountId, expiresAt })}\n`,
    );
  });
smokeKey
  .command("revoke")
  .requiredOption("--key-id <id>")
  .requiredOption("--service-account <id>")
  .requiredOption("--yes")
  .action((o: { keyId: string; serviceAccount: string }) => {
    const database = access.write("smoke");
    database.transaction(() => {
      const timestamp = nowIso();
      const row = database.raw
        .prepare(
          `SELECT k.id FROM api_keys k JOIN service_accounts s ON s.id=k.service_account_id
      WHERE k.id=? AND s.id=? AND s.purpose='production-smoke'`,
        )
        .get(o.keyId, o.serviceAccount);
      if (row === undefined)
        throw new AppError(
          "SMOKE_KEY_NOT_FOUND",
          "Smoke-test key was not found",
          404,
        );
      database.raw
        .prepare(
          "UPDATE api_keys SET revoked_at=COALESCE(revoked_at,?) WHERE id=?",
        )
        .run(timestamp, o.keyId);
      database.raw
        .prepare(
          "UPDATE service_accounts SET status='disabled',security_version=security_version+1,updated_at=? WHERE id=? AND status='active'",
        )
        .run(timestamp, o.serviceAccount);
      database.audit({
        actorType: "local",
        actorId: String(process.geteuid?.() ?? -1),
        action: "api_key.revoked",
        targetType: "api_key",
        targetId: o.keyId,
        result: "success",
        metadata: { smokeTest: true },
      });
    });
    process.stdout.write("Smoke-test credential revoked.\n");
  });
smokeKey
  .command("cleanup-jobs")
  .requiredOption("--yes")
  .action(() => {
    const database = access.write("smoke");
    const count = database.transaction(() => {
      const timestamp = nowIso();
      const result = database.raw
        .prepare(
          `UPDATE jobs AS j SET render_status=status,status='deleting',deletion_status='pending',
      deletion_attempts=0,deletion_error=NULL,deletion_next_attempt_at=NULL,updated_at=?
      WHERE service_account_id IN (SELECT id FROM service_accounts WHERE purpose='production-smoke')
      AND status IN ('succeeded','failed','timeout','canceled','rejected','expired')
      AND NOT ${jobHasKeptOutputsSql}`,
        )
        .run(timestamp);
      database.audit({
        actorType: "local",
        actorId: String(process.geteuid?.() ?? -1),
        action: "render.bulk_deleted",
        targetType: "system",
        targetId: "production-smoke",
        result: "requested",
        metadata: { count: Number(result.changes) },
      });
      return result.changes;
    });
    process.stdout.write(
      `${String(count)} smoke-test jobs queued for deletion.\n`,
    );
  });
await program.parseAsync().finally(() => access.close());
function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function readBootstrapPassword(path: string): string {
  const stat = lstatSync(path);
  const allowedOwners = new Set([
    process.geteuid?.(),
    process.env.SUDO_UID === undefined
      ? undefined
      : boundedIntegerEnvironment(process.env, "SUDO_UID", 0, 0, 4_294_967_295),
  ]);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.size < 12 ||
    stat.size > 4097 ||
    !allowedOwners.has(stat.uid) ||
    (stat.mode & 0o077) !== 0
  )
    throw new AppError(
      "PASSWORD_FILE_INVALID",
      "Password file must be a private regular file owned by the invoking account",
      400,
    );
  const password = readFileSync(path, "utf8").replace(/\r?\n$/, "");
  if (password.includes("\r") || password.includes("\n"))
    throw new AppError(
      "PASSWORD_FILE_INVALID",
      "Password file must contain exactly one line",
      400,
    );
  return password;
}
