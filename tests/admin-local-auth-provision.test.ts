import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RendererDatabase } from "../packages/database/src/index.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

describe("local authentication-mode recovery", () => {
  it("refuses inspection and recovery on an older database without migrating it", () => {
    const root = mkdtempSync(join(tmpdir(), "admin-local-schema-"));
    roots.push(root);
    const path = join(root, "renderer.sqlite3");
    const db = new RendererDatabase(path);
    try {
      db.migrate();
      db.raw.exec(
        "DELETE FROM schema_migrations WHERE version=(SELECT MAX(version) FROM schema_migrations)",
      );
    } finally {
      db.close();
    }
    const before = readFileSync(path);
    for (const args of [
      ["users", "list"],
      ["internal-principals", "diagnose"],
      ["users", "enable", "--email", "owner@example.org", "--yes"],
      ["revoke-all", "--yes"],
    ]) {
      const result = runAdminLocal(args, {
        ...process.env,
        DATABASE_PATH: path,
        LATEX_RENDERER_ADMIN_GID: String(process.getgid?.() ?? 0),
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("server recovery status");
      expect(result.stdout).toBe("");
      expect(readFileSync(path).equals(before)).toBe(true);
    }
  });
  it("provisions the exact OIDC issuer for an existing password owner", () => {
    const root = mkdtempSync(join(tmpdir(), "latex-renderer-oidc-provision-"));
    roots.push(root);
    const databasePath = join(root, "renderer.sqlite3");
    const environment = {
      ...process.env,
      DATABASE_PATH: databasePath,
      API_KEY_PEPPER_ID: "v1",
      API_KEY_PEPPER_FILE: privateFile(root, "api-pepper", "a".repeat(32)),
      AUTH_PASSWORD_PEPPER_FILE: privateFile(
        root,
        "password-pepper",
        "b".repeat(32),
      ),
      LATEX_RENDERER_ADMIN_GID: String(process.getgid?.() ?? 0),
    };
    const bootstrap = runAdminLocal(
      [
        "bootstrap",
        "--auth-mode",
        "password",
        "--display-name",
        "Owner",
        "--login-name",
        "owner",
        "--password-file",
        privateFile(root, "password", "correct horse battery staple"),
      ],
      environment,
    );
    expect(bootstrap.status, bootstrap.stderr).toBe(0);
    const ownerId = bootstrap.stdout.trim();
    const issuer = "https://identity.example";
    const provision = runAdminLocal(
      [
        "auth",
        "provision-owner",
        "--owner-id",
        ownerId,
        "--auth-mode",
        "oidc",
        "--issuer",
        issuer,
        "--subject",
        "exact-subject",
        "--yes",
      ],
      environment,
    );
    expect(provision.status, provision.stderr).toBe(0);
    for (const invalid of [
      ` ${issuer}`,
      `${issuer} `,
      "https://identity.\nexample",
      `${issuer}/?query=forbidden`,
      `${issuer}/#fragment`,
      "https://user:password@identity.example",
      "http://identity.example",
      `${issuer}/${"a".repeat(2048)}`,
    ]) {
      const rejected = runAdminLocal(
        [
          "auth",
          "provision-owner",
          "--owner-id",
          ownerId,
          "--auth-mode",
          "oidc",
          "--issuer",
          invalid,
          "--subject",
          "invalid-subject",
          "--yes",
        ],
        environment,
      );
      expect(rejected.status).not.toBe(0);
    }
    const database = new RendererDatabase(databasePath);
    try {
      expect(
        database.browserAuth.findIdentity("oidc", issuer, "exact-subject"),
      ).toMatchObject({ user_id: ownerId });
      expect(
        database.browserAuth.findIdentity(
          "oidc",
          `${issuer}/`,
          "exact-subject",
        ),
      ).toBeUndefined();
      expect(database.browserAuth.getCredentialForUser(ownerId)).toBeDefined();
      expect(database.browserAuth.identitiesForUser(ownerId)).toHaveLength(1);
    } finally {
      database.close();
    }
  });
  it("creates and revokes an expiring smoke key and cleans up unprotected smoke Jobs", () => {
    const root = mkdtempSync(join(tmpdir(), "latex-renderer-smoke-key-"));
    roots.push(root);
    const databasePath = join(root, "renderer.sqlite3");
    const environment = {
      ...process.env,
      DATABASE_PATH: databasePath,
      API_KEY_PEPPER_ID: "v1",
      API_KEY_PEPPER_FILE: privateFile(root, "api-pepper", "a".repeat(32)),
      LATEX_RENDERER_ADMIN_GID: String(process.getgid?.() ?? 0),
    };
    const bootstrap = runAdminLocal(
      [
        "bootstrap",
        "--auth-mode",
        "oidc",
        "--display-name",
        "Smoke owner",
        "--issuer",
        "https://identity.example/",
        "--subject",
        "smoke-owner",
      ],
      environment,
    );
    expect(bootstrap.status, bootstrap.stderr).toBe(0);
    const created = runAdminLocal(
      ["smoke-key", "create", "--owner-id", bootstrap.stdout.trim(), "--yes"],
      environment,
    );
    expect(created.status, created.stderr).toBe(0);
    const key = JSON.parse(created.stdout) as {
      keyId: string;
      serviceAccountId: string;
      token: string;
      expiresAt: string;
    };
    expect(Date.parse(key.expiresAt)).toBeGreaterThan(Date.now());
    expect(Date.parse(key.expiresAt)).toBeLessThanOrEqual(
      Date.now() + 3_600_000,
    );
    const database = new RendererDatabase(databasePath);
    try {
      const row = database.raw
        .prepare("SELECT * FROM api_keys WHERE id=?")
        .get(key.keyId);
      expect(row).toMatchObject({
        service_account_id: key.serviceAccountId,
        kind: "render",
        created_by: "local-smoke-test",
        expires_at: key.expiresAt,
        scopes_json: JSON.stringify(["render:create", "render:read:own"]),
        revoked_at: null,
      });
      expect(JSON.stringify(row)).not.toContain(key.token);
      expect(
        database.raw
          .prepare("SELECT purpose FROM service_accounts WHERE id=?")
          .get(key.serviceAccountId),
      ).toEqual({ purpose: "production-smoke" });
      expect(
        database.serviceAccounts.get(key.serviceAccountId),
      ).toBeUndefined();
      expect(database.apiKeys.get(key.keyId)).toBeUndefined();
      expect(
        database.auditLogs
          .list()
          .some((entry) => entry.target_id === key.keyId),
      ).toBe(false);
      // Keep the original connection open across the CLI's schema inspection
      // and commit. Its WAL must not be unlinked and recreated under it.
      const wal = databasePath + "-wal";
      const inode = statSync(wal).ino;
      expect(statSync(wal).size).toBe(0);
      const revoked = runAdminLocal(
        [
          "smoke-key",
          "revoke",
          "--key-id",
          key.keyId,
          "--service-account",
          key.serviceAccountId,
          "--yes",
        ],
        environment,
      );
      expect(revoked.status, revoked.stderr).toBe(0);
      expect(statSync(wal).ino).toBe(inode);
      expect(
        database.raw
          .prepare("SELECT revoked_at FROM api_keys WHERE id=?")
          .get(key.keyId)?.revoked_at,
      ).toEqual(expect.any(String));
      expect(
        database.raw
          .prepare("SELECT status FROM service_accounts WHERE id=?")
          .get(key.serviceAccountId)?.status,
      ).toBe("disabled");
      const ownerUserId = bootstrap.stdout.trim();
      const timestamp = new Date().toISOString();
      const projectId = `project_${"a".repeat(32)}`;
      const finalId = `job_${"a".repeat(32)}`;
      const eligibleId = `job_${"b".repeat(32)}`;
      database.projects.insert({
        id: projectId,
        ownerUserId,
        displayName: "Final version",
        timestamp,
      });
      for (const id of [finalId, eligibleId]) {
        database.jobs.insertReserved({
          id,
          userId: ownerUserId,
          serviceAccountId: key.serviceAccountId,
          apiKeyId: key.keyId,
          rendererVersion: "test",
          sourceSize: 1,
          sourceSha256: "a".repeat(64),
          reservedOutputBytes: 1,
          timestamp,
        });
        database.raw
          .prepare("UPDATE jobs SET status='succeeded' WHERE id=?")
          .run(id);
      }
      database.raw
        .prepare("INSERT INTO project_final_versions VALUES (?,?,?)")
        .run(projectId, finalId, timestamp);
      const cleanup = runAdminLocal(
        ["smoke-key", "cleanup-jobs", "--yes"],
        environment,
      );
      expect(cleanup.status, cleanup.stderr).toBe(0);
      expect(cleanup.stdout).toBe("1 smoke-test jobs queued for deletion.\n");
      expect(database.jobs.get(finalId)).toMatchObject({
        status: "succeeded",
        deletion_status: "retained",
      });
      expect(database.jobs.get(eligibleId)).toMatchObject({
        status: "deleting",
        deletion_status: "pending",
      });
    } finally {
      database.close();
    }
  });
  it("provisions a new owner method once and revokes existing sessions", () => {
    const root = mkdtempSync(join(tmpdir(), "latex-renderer-auth-provision-"));
    roots.push(root);
    const databasePath = join(root, "renderer.sqlite3");
    const apiPepperPath = privateFile(root, "api-pepper", "a".repeat(32));
    const passwordPepperPath = privateFile(
      root,
      "password-pepper",
      "b".repeat(32),
    );
    const passwordPath = privateFile(
      root,
      "owner-password",
      "correct horse battery staple",
    );
    const environment = {
      ...process.env,
      DATABASE_PATH: databasePath,
      API_KEY_PEPPER_ID: "v1",
      API_KEY_PEPPER_FILE: apiPepperPath,
      AUTH_PASSWORD_PEPPER_FILE: passwordPepperPath,
      LATEX_RENDERER_ADMIN_GID: String(process.getgid?.() ?? 0),
    };

    const bootstrap = runAdminLocal(
      [
        "bootstrap",
        "--auth-mode",
        "oidc",
        "--display-name",
        "Owner",
        "--issuer",
        "https://identity.example/",
        "--subject",
        "stable-owner-subject",
      ],
      environment,
    );
    expect(bootstrap.status, bootstrap.stderr).toBe(0);
    const ownerId = bootstrap.stdout.trim();
    expect(ownerId).toMatch(/^user_[a-f0-9]{32}$/);

    const database = new RendererDatabase(databasePath);
    database.browserAuth.insertSession({
      token_hash: "a".repeat(64),
      user_id: ownerId,
      auth_mode: "oidc",
      identity_id: null,
      user_security_version: 1,
      csrf_hash: "b".repeat(64),
      created_at: "2026-08-30T00:00:00.000Z",
      last_seen_at: "2026-08-30T00:00:00.000Z",
      idle_expires_at: "2026-08-30T01:00:00.000Z",
      absolute_expires_at: "2026-08-31T00:00:00.000Z",
      revoked_at: null,
    });
    database.close();

    const provision = runAdminLocal(
      [
        "auth",
        "provision-owner",
        "--owner-id",
        ownerId,
        "--auth-mode",
        "password",
        "--login-name",
        "owner",
        "--password-file",
        passwordPath,
        "--yes",
      ],
      environment,
    );
    expect(provision.status, provision.stderr).toBe(0);
    expect(provision.stdout).toContain("password authentication provisioned");

    const inspected = new RendererDatabase(databasePath);
    expect(inspected.browserAuth.getCredentialForUser(ownerId)).toMatchObject({
      login_name: "owner",
    });
    expect(
      inspected.browserAuth.getSession("a".repeat(64))?.revoked_at,
    ).not.toBe(null);
    expect(inspected.users.get(ownerId)?.security_version).toBe(2);
    const audit = inspected.raw
      .prepare(
        "SELECT action,target_id,result,metadata_json FROM audit_logs WHERE action='user.auth_provisioned'",
      )
      .get() as
      | {
          action: string;
          target_id: string;
          result: string;
          metadata_json: string;
        }
      | undefined;
    expect(audit).toMatchObject({
      action: "user.auth_provisioned",
      target_id: ownerId,
      result: "success",
    });
    expect(JSON.parse(audit?.metadata_json ?? "{}")).toEqual({
      authMode: "password",
    });
    inspected.close();

    const duplicate = runAdminLocal(
      [
        "auth",
        "provision-owner",
        "--owner-id",
        ownerId,
        "--auth-mode",
        "password",
        "--login-name",
        "another-owner",
        "--password-file",
        passwordPath,
        "--yes",
      ],
      environment,
    );
    expect(duplicate.status).not.toBe(0);
    expect(duplicate.stderr).toContain("CREDENTIAL_ALREADY_EXISTS");
  });
});

function privateFile(root: string, name: string, value: string): string {
  const path = join(root, name);
  writeFileSync(path, value, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}

function runAdminLocal(
  arguments_: string[],
  environment: NodeJS.ProcessEnv,
): ReturnType<typeof spawnSync> & { stdout: string; stderr: string } {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "apps/admin-local/src/index.ts", ...arguments_],
    {
      cwd: process.cwd(),
      env: environment,
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  return result;
}
