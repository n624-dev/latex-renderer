import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { URL } from "node:url";
import { isMainModule } from "./is-main-module.mjs";
import {
  DEFAULT_SCRYPT_LOG_N,
  derivePassword,
  encodePasswordHash,
  passwordMeetsPolicy,
  validPasswordPepper,
} from "../../packages/auth/src/password-kdf.mjs";

export const ownerPasswordPepperPath =
  "/etc/latex-renderer/secrets/auth-password-pepper";
export const ownerProvisionDatabasePath =
  "/var/lib/latex-renderer/renderer.sqlite3";

const id = (prefix) => `${prefix}_${randomUUID().replaceAll("-", "")}`;

// This child runs as the application user on an already initialized DB. Its
// entire dependency chain comes from release source and Node built-ins.
export async function writeSetupOwnerCredential(
  request,
  databasePath = ownerProvisionDatabasePath,
  pepperPath = ownerPasswordPepperPath,
) {
  const { ownerId, method, issuer, subject, password } = request;
  if (!/^user_[a-f0-9]{32}$/.test(ownerId))
    throw new Error("Invalid Owner identity");

  const loginName = request.loginName?.toLowerCase();
  let hash;
  if (method === "password") {
    if (
      !/^[a-z0-9][a-z0-9._-]{2,63}$/.test(loginName ?? "") ||
      typeof password !== "string" ||
      !passwordMeetsPolicy(password, loginName)
    )
      throw new Error("Invalid Owner password credential");
    const pepper = await readFile(pepperPath);
    try {
      if (!validPasswordPepper(pepper))
        throw new Error("Invalid password pepper");
      const salt = randomBytes(16);
      const derived = await derivePassword(
        password,
        salt,
        DEFAULT_SCRYPT_LOG_N,
        pepper,
      );
      hash = encodePasswordHash(DEFAULT_SCRYPT_LOG_N, salt, derived);
      derived.fill(0);
    } finally {
      pepper.fill(0);
    }
  } else if (
    !["oidc", "cloudflare-access"].includes(method) ||
    typeof issuer !== "string" ||
    new URL(issuer).protocol !== "https:" ||
    typeof subject !== "string" ||
    subject.length === 0 ||
    subject.length > 500 ||
    subject.trim() !== subject
  ) {
    throw new Error("Invalid Owner external identity");
  }

  const database = new DatabaseSync(databasePath, { timeout: 5000 });
  try {
    database.exec("PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE");
    const now = new Date().toISOString();
    const changed = database
      .prepare(
        "UPDATE users SET security_version=security_version+1,updated_at=? WHERE id=? AND role='owner' AND status='active'",
      )
      .run(now, ownerId);
    if (changed.changes !== 1) throw new Error("Active Owner is missing");
    // The unique constraints reject a concurrent provision or a credential
    // that belongs to another user.
    if (method === "password")
      database
        .prepare(
          "INSERT INTO local_credentials(user_id,login_name,password_hash,password_updated_at) VALUES (?,?,?,?)",
        )
        .run(ownerId, loginName, hash, now);
    else
      database
        .prepare(
          "INSERT INTO user_identities(id,user_id,provider,issuer,subject,linked_at,last_seen_at) VALUES (?,?,?,?,?,?,?)",
        )
        .run(id("identity"), ownerId, method, issuer, subject, now, now);
    database
      .prepare(
        "UPDATE web_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL",
      )
      .run(now, ownerId);
    database
      .prepare(
        `INSERT INTO audit_logs(id,actor_type,actor_id,action,target_type,target_id,result,metadata_json,created_at)
         VALUES (?,'local',?,'user.auth_provisioned','user',?,'success',?,?)`,
      )
      .run(
        id("audit"),
        String(process.geteuid()),
        ownerId,
        JSON.stringify({ authMode: method }),
        now,
      );
    database.exec("COMMIT");
  } catch (error) {
    if (database.isTransaction) database.exec("ROLLBACK");
    throw error;
  } finally {
    database.close();
  }
}

async function main() {
  if (!process.geteuid?.())
    throw new Error("Owner provisioning requires a non-root identity");
  process.umask(0o007);
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 32 * 1024) throw new Error("Owner request too large");
    chunks.push(chunk);
  }
  const input = Buffer.concat(chunks);
  try {
    await writeSetupOwnerCredential(JSON.parse(input.toString("utf8")));
  } finally {
    input.fill(0);
    for (const chunk of chunks) chunk.fill(0);
  }
}

if (isMainModule(import.meta.url))
  main().catch(() => {
    process.stderr.write("Owner provisioning failed.\n");
    process.exitCode = 1;
  });
