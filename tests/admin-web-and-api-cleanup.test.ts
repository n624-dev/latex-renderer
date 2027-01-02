import { keyPermissions } from "../apps/admin-web/src/key-permissions.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ApiKeyService, type AccessJwtVerifier } from "@latex-renderer/auth";
import {
  RendererDatabase,
  type WorkerQueueStatus,
} from "@latex-renderer/database";
import { TicketService } from "@latex-renderer/ticket";
import {
  apiKeyScopeSchema,
  createApiKeySchema,
  renderApiScopes,
} from "../packages/contracts/src/index.js";
import { AppProjectsService } from "../apps/admin-api/src/services/app-projects.js";
import { ServiceAccountsService } from "../apps/admin-api/src/services/service-accounts.js";
import { AdminApiKeysService } from "../apps/admin-api/src/services/api-keys.js";
import {
  authorizeLocalFontPreparation,
  missingLocalFontPreparationScopes,
} from "../apps/internal-api/src/local-font-preparation.js";
import { localOperationAvailability } from "../apps/internal-api/src/local-operation-availability.js";
import {
  createAdminApp,
  type AdminDependencies,
} from "../apps/admin-api/src/app.js";
import { createWebApp } from "../apps/admin-web/src/app.js";
import { localizedAdminScript } from "../apps/admin-web/src/assets/admin-script.js";
import { adminSource as adminScript } from "./helpers/admin-ui-source.js";
import { styles } from "../apps/admin-web/src/assets/styles.js";
import { readBrowserAsset } from "../apps/admin-web/src/browser-assets.js";
import { createStatusProbe } from "../apps/admin-web/src/status-probe.js";
import { startWorkerHeartbeat } from "../apps/renderer-worker/src/heartbeat.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";

const databases: RendererDatabase[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  vi.unstubAllGlobals();
});

describe("Local MCP private font preparation", () => {
  const prepare = "render:fonts:prepare";
  const required = [
    prepare,
    "render:create",
    "render:project:read",
    "render:fonts:read",
    "render:fonts:write",
  ];
  const owner = {
    type: "user",
    id: "user_owner",
    userId: "user_owner",
    role: "owner",
  } as const;
  const target = {
    ownerUserId: owner.userId,
    scope: "private",
    thirdParty: false,
  } as const;
  function fixture() {
    const { database, apiKeys, dependencies } = adminApp();
    const keys = new AdminApiKeysService({ database, apiKeys });
    const issue = (scopes: string[]) =>
      keys.create(
        owner,
        "sa_seed",
        createApiKeySchema.parse({ name: "Local", scopes }),
      );
    const authorize = (
      key: string,
      font: Parameters<typeof authorizeLocalFontPreparation>[2] = target,
    ) => authorizeLocalFontPreparation(apiKeys, `Bearer ${key}`, font);
    return { database, dependencies, keys, apiKeys, issue, authorize };
  }

  it("keeps the two defaults and never expands existing keys on reconnect or rotation", () => {
    const { keys, apiKeys, authorize, issue } = fixture();
    const { renderScopes } = keyPermissions((key) => key);
    const defaults = renderScopes
      .filter(([, , selected]) => selected)
      .map(([value]) => value);
    expect(defaults).toEqual(["render:create", "render:read:own"]);
    expect(renderScopes).toContainEqual([
      prepare,
      "preparePrivateFonts",
      false,
    ]);
    expect(keys.get("key_seed").scopes_json).toBe(JSON.stringify(defaults));
    const rotated = keys.rotate(owner, "key_seed");
    expect(apiKeys.authenticate(rotated.apiKey).scopes).toEqual(defaults);
    expect(() => authorize(rotated.apiKey)).toThrow(
      expect.objectContaining({
        code: "INSUFFICIENT_SCOPE",
        status: 403,
        details: {
          purpose: "local_font_preparation",
          missingScopes: [
            prepare,
            "render:project:read",
            "render:fonts:read",
            "render:fonts:write",
          ],
          alternative: { surface: "api_key" },
        },
      }),
    );
    const oldScopes = renderApiScopes.filter((scope) => scope !== prepare);
    const legacy = issue(oldScopes);
    for (const scope of oldScopes)
      expect(apiKeys.authenticate(legacy.apiKey, scope).scopes).toEqual(
        oldScopes,
      );
    const replacement = keys.rotate(owner, legacy.id);
    expect(apiKeys.authenticate(replacement.apiKey).scopes).toEqual(oldScopes);
    expect(() => authorize(replacement.apiKey)).toThrow(
      "Missing permissions (render:fonts:prepare)",
    );
    expect(() =>
      authorizeLocalFontPreparation(
        apiKeys,
        `Bearer ${replacement.apiKey}`,
        target,
        "ja",
      ),
    ).toThrow(
      /権限が不足しています（render:fonts:prepare）。管理者に .*render:fonts:write.*Local MCP/,
    );
    for (const storage of [false, true]) {
      expect(localOperationAvailability(renderApiScopes, storage)).toEqual(
        localOperationAvailability(oldScopes, storage),
      );
      expect(localOperationAvailability([prepare], storage)).toEqual(
        localOperationAvailability([], storage),
      );
    }
  });

  it.each(required)(
    "requires %s by name and explains how to obtain a replacement",
    (missing) => {
      const { issue, authorize, apiKeys } = fixture();
      const { apiKey } = issue(required.filter((scope) => scope !== missing));
      expect(
        missingLocalFontPreparationScopes(apiKeys.authenticate(apiKey)),
      ).toEqual([missing]);
      expect(() => authorize(apiKey)).toThrow(
        expect.objectContaining({
          code: "INSUFFICIENT_SCOPE",
          status: 403,
          details: {
            purpose: "local_font_preparation",
            missingScopes: [missing],
            alternative: { surface: "api_key" },
          },
          message: expect.stringContaining(
            `Missing permissions (${missing}). Ask an administrator to issue a new render API key`,
          ) as unknown,
        }),
      );
    },
  );

  it("restores only valid API keys after enabling a service account", () => {
    const { database, dependencies, apiKeys, keys, issue } = fixture();
    const accounts = new ServiceAccountsService(dependencies);
    const active = issue(required),
      expired = issue(required),
      revoked = issue(required);
    keys.revoke(owner, revoked.id);
    accounts.changeStatus(owner, "sa_seed", "disable");
    expect(() => apiKeys.authenticate(active.apiKey)).toThrow(
      expect.objectContaining({ code: "ACCOUNT_DISABLED" }),
    );
    database.raw
      .prepare("UPDATE api_keys SET expires_at=? WHERE id=?")
      .run("2000-01-01T00:00:00Z", expired.id);
    accounts.changeStatus(owner, "sa_seed", "enable");
    expect(apiKeys.authenticate(active.apiKey).scopes).toEqual(required);
    for (const key of [expired, revoked])
      expect(() => apiKeys.authenticate(key.apiKey)).toThrow(
        expect.objectContaining({ code: "API_KEY_INACTIVE" }),
      );
  });

  it("honors only the explicit grant for its owner and rechecks the live key", () => {
    const { keys, issue, authorize, apiKeys } = fixture();
    const only = issue([prepare]);
    expect(apiKeys.authenticate(only.apiKey, prepare).scopes).toEqual([
      prepare,
    ]);
    expect(() =>
      apiKeys.authenticate(only.apiKey, "render:fonts:write"),
    ).toThrow();
    expect(() => authorize(issue(["admin:*"]).apiKey)).toThrow(
      expect.objectContaining({ code: "INSUFFICIENT_SCOPE" }),
    );
    const key = issue(required);
    expect(authorize(key.apiKey)).toMatchObject({
      userId: owner.userId,
      keyKind: "render",
      scopes: required,
    });
    const rotated = keys.rotate(owner, key.id);
    expect(() => authorize(key.apiKey)).toThrow(
      expect.objectContaining({ code: "API_KEY_INACTIVE" }),
    );
    expect(authorize(rotated.apiKey).scopes).toEqual(required);
    const privileged = issue([...required, "render:fonts:share"]);
    for (const denied of [
      { ...target, ownerUserId: "user_disabled" },
      { ...target, scope: "shared" },
      { ...target, thirdParty: true },
      { ...target, thirdParty: undefined },
    ] as const)
      expect(() => authorize(privileged.apiKey, denied)).toThrow(
        expect.objectContaining({ code: "FORBIDDEN", status: 403 }),
      );
    keys.revoke(owner, rotated.id);
    expect(() => authorize(rotated.apiKey)).toThrow(
      expect.objectContaining({ code: "API_KEY_INACTIVE" }),
    );
  });
});

describe("admin API cleanup", () => {
  it.each([
    "/app/api/v1/projects",
    "/app/api/v1/environment/packages/check",
    "/admin/api/v1/service-accounts",
  ])(
    "returns input errors for malformed and empty JSON at %s after authorization",
    async (path) => {
      const { app } = adminApp();
      const headers = {
        "Cf-Access-Jwt-Assertion": "test",
        "X-CSRF-Token": "1",
        "Content-Type": "application/json",
      };
      for (const body of ['{"private-body-sentinel":', "", "{}"]) {
        const response = await app.request(path, {
          method: "POST",
          headers,
          body,
        });
        expect(response.status).toBe(400);
        expect(await response.text()).not.toContain("private-body-sentinel");
      }
      const unauthenticated = await app.request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{",
      });
      expect(unauthenticated.status).toBe(401);
      const csrf = await app.request(path, {
        method: "POST",
        headers: { ...headers, "X-CSRF-Token": "wrong" },
        body: "{",
      });
      expect(csrf.status).toBe(403);
    },
  );

  it("preserves an internal SyntaxError as 500 after valid request parsing", async () => {
    const { app } = adminApp();
    const spy = vi
      .spyOn(AppProjectsService.prototype, "create")
      .mockImplementation(() => {
        throw new SyntaxError("private-internal-sentinel");
      });
    try {
      const response = await app.request("/app/api/v1/projects", {
        method: "POST",
        headers: {
          "Cf-Access-Jwt-Assertion": "test",
          "X-CSRF-Token": "1",
          "Content-Type": "application/json",
        },
        body: '{"displayName":"Valid"}',
      });
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain("private-internal-sentinel");
    } finally {
      spy.mockRestore();
    }
  });
  it("accepts only known, non-mixed API key scopes", () => {
    const optionalScopes = {
      "render:fonts:prepare": "preparePrivateFonts",
      "render:fonts:share": "shareFonts",
      "render:project:state:read": "readProjectDocumentState",
      "render:project:state:write": "writeProjectDocumentState",
      "render:project:delete": "applyProjectRevisionCleanup",
    };
    expect(renderApiScopes).toEqual(
      expect.arrayContaining(Object.keys(optionalScopes)),
    );
    for (const [scope, label] of Object.entries(optionalScopes)) {
      expect(apiKeyScopeSchema.parse(scope)).toBe(scope);
      expect(keyPermissions((key) => key).renderScopes).toContainEqual([
        scope,
        label,
        false,
      ]);
      expect(
        createApiKeySchema.parse({ name: "project", scopes: [scope] }).scopes,
      ).toEqual([scope]);
      expect(
        createApiKeySchema.safeParse({
          name: "mixed",
          scopes: [scope, "admin:jobs:read"],
        }).success,
      ).toBe(false);
    }
    expect(
      createApiKeySchema.safeParse({
        name: "render",
        scopes: ["render:create", "render:read:own"],
      }).success,
    ).toBe(true);
    const expiry = createApiKeySchema.shape.expiresAt;
    expect(expiry.parse("2030-01-01T18:00:00+09:00")).toBe(
      "2030-01-01T09:00:00.000Z",
    );
    expect(expiry.parse("2030-01-01T09:00:00Z")).toBe(
      "2030-01-01T09:00:00.000Z",
    );
    expect(expiry.parse(null)).toBeNull();
    expect(expiry.safeParse("2030-01-01T09:00:00").success).toBe(false);
    expect(
      createApiKeySchema.safeParse({
        name: "unknown",
        scopes: ["render:unknown"],
      }).success,
    ).toBe(false);
    expect(
      createApiKeySchema.safeParse({
        name: "mixed",
        scopes: ["render:create", "admin:users:read"],
      }).success,
    ).toBe(false);
    expect(
      createApiKeySchema.safeParse({
        name: "duplicate",
        scopes: ["render:create", "render:create"],
      }).success,
    ).toBe(false);
  });

  it("supports explicit enable/disable routes and removes unlock", async () => {
    const { app, database } = adminApp();
    const headers = {
      "Cf-Access-Jwt-Assertion": "test",
      "X-CSRF-Token": "1",
      "Content-Type": "application/json",
    };

    const enable = await app.request(
      "/admin/api/v1/users/user_disabled/enable",
      {
        method: "POST",
        headers,
        body: "{}",
      },
    );
    expect(enable.status).toBe(200);
    expect(database.users.get("user_disabled")?.status).toBe("active");

    const unlock = await app.request(
      "/admin/api/v1/users/user_disabled/unlock",
      {
        method: "POST",
        headers,
        body: "{}",
      },
    );
    expect(unlock.status).toBe(404);
    expect(
      database.raw
        .prepare(
          "SELECT COUNT(*) AS count FROM audit_logs WHERE action='user.unlocked'",
        )
        .get(),
    ).toMatchObject({ count: 0 });
  });

  it("uses revoke as the only API-key removal operation", async () => {
    const { app, database } = adminApp();
    const headers = {
      "Cf-Access-Jwt-Assertion": "test",
      "X-CSRF-Token": "1",
      "Content-Type": "application/json",
    };

    const deletion = await app.request("/admin/api/v1/api-keys/key_seed", {
      method: "DELETE",
      headers,
    });
    expect(deletion.status).toBe(404);

    const revoke = await app.request("/admin/api/v1/api-keys/key_seed/revoke", {
      method: "POST",
      headers,
      body: "{}",
    });
    expect(revoke.status).toBe(200);
    expect(database.apiKeys.get("key_seed")?.revoked_at).not.toBeNull();
    expect(
      database.raw
        .prepare(
          "SELECT action FROM audit_logs WHERE target_id='key_seed' ORDER BY created_at DESC LIMIT 1",
        )
        .get(),
    ).toMatchObject({ action: "api_key.revoked" });
  });

  it("commits one successor and one audit entry when two rotations overlap", () => {
    const { database, apiKeys } = adminApp();
    const keys = new AdminApiKeysService({ database, apiKeys });
    const owner = {
      type: "user",
      id: "user_owner",
      userId: "user_owner",
      role: "owner",
    } as const;
    const generate = apiKeys.create.bind(apiKeys);
    let winner: ReturnType<typeof keys.rotate> | undefined;
    const spy = vi.spyOn(apiKeys, "create").mockImplementationOnce((kind) => {
      // The second caller commits after the first read but before its transaction.
      winner = keys.rotate(owner, "key_seed");
      return generate(kind);
    });
    try {
      expect(() => keys.rotate(owner, "key_seed")).toThrow(
        expect.objectContaining({ code: "API_KEY_STATE_CONFLICT" }),
      );
      expect(winner).toBeDefined();
      const active = database.apiKeys.activeJobIdentity(
        "key_seed",
        new Date().toISOString(),
      );
      expect(active).toMatchObject({ api_key_id: winner?.id });
      expect(
        database.apiKeys
          .listPage()
          .items.map(({ id }) => id)
          .sort(),
      ).toEqual(["key_seed", winner?.id].sort());
      expect(
        database.raw
          .prepare(
            "SELECT actor_id, target_id FROM audit_logs WHERE action='api_key.rotated'",
          )
          .all(),
      ).toEqual([{ actor_id: owner.id, target_id: winner?.id }]);
    } finally {
      spy.mockRestore();
    }
  });

  it("returns secrets only on successful authorized issuance or rotation and keeps audit metadata safe", async () => {
    const { app, database } = adminApp();
    const headers = {
      "Cf-Access-Jwt-Assertion": "test",
      "X-CSRF-Token": "1",
      "Content-Type": "application/json",
    };
    const creation = "/admin/api/v1/service-accounts/sa_seed/api-keys";
    const body = JSON.stringify({ name: "fixture", scopes: ["render:create"] });
    expect((await app.request(creation, { method: "POST", body })).status).toBe(
      401,
    );
    expect(
      (
        await app.request(creation, {
          method: "POST",
          headers: { ...headers, "X-CSRF-Token": "bad" },
          body,
        })
      ).status,
    ).toBe(403);
    const issued = await app.request(creation, {
      method: "POST",
      headers,
      body,
    });
    expect(issued.status).toBe(201);
    expect(issued.headers.get("Cache-Control")).toContain("no-store");
    const { id, apiKey } = (await issued.json()) as {
      id: string;
      apiKey: string;
    };
    expect(apiKey).toMatch(/^lrk_/);
    const path = `/admin/api/v1/api-keys/${id}`;
    const rotate = () =>
      app.request(`${path}/rotate`, { method: "POST", headers, body: "{}" });
    const rotated = await rotate();
    expect(rotated.status).toBe(201);
    expect(rotated.headers.get("Cache-Control")).toContain("no-store");
    const replacement = (await rotated.json()) as {
      id: string;
      apiKey: string;
      replaces: string;
    };
    expect(replacement.replaces).toBe(id);
    expect(replacement.apiKey).toMatch(/^lrk_/);
    expect(replacement.apiKey).not.toBe(apiKey);
    const responses = await Promise.all([
      app.request(path, { headers }),
      app.request(`/admin/api/v1/api-keys/${replacement.id}`, { headers }),
      app.request("/admin/api/v1/api-keys", { headers }),
      app.request("/admin/api/v1/audit-logs", { headers }),
      rotate(),
    ]);
    expect(responses.map((response) => response.status)).toEqual([
      200, 200, 200, 200, 404,
    ]);
    const audit = database.raw
      .prepare(
        "SELECT action, actor_id, target_id, metadata_json FROM audit_logs WHERE action IN ('api_key.created','api_key.rotated') ORDER BY action",
      )
      .all();
    expect(audit).toEqual([
      expect.objectContaining({
        action: "api_key.created",
        actor_id: "user_owner",
        target_id: id,
      }),
      expect.objectContaining({
        action: "api_key.rotated",
        actor_id: "user_owner",
        target_id: replacement.id,
      }),
    ]);
    for (const value of [
      ...(await Promise.all(responses.map((response) => response.text()))),
      JSON.stringify(audit),
    ]) {
      expect(value).not.toContain(apiKey);
      expect(value).not.toContain(replacement.apiKey);
    }
  });

  it("keeps owner Web and Admin access to a rotated Job bound to the successor", async () => {
    const { app, database, tickets } = adminApp(process.cwd());
    const jobId = `job_${"2".repeat(32)}`;
    const sourceId = `source_${"3".repeat(32)}`;
    const timestamp = new Date().toISOString();
    database.sources.insertReserved({
      id: sourceId,
      ownerUserId: "user_owner",
      size: 1,
      sha256: "a".repeat(64),
      storageKey: `sources/${sourceId}/source.zip`,
      timestamp,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    database.raw
      .prepare("UPDATE sources SET status='ready',uploaded_at=? WHERE id=?")
      .run(timestamp, sourceId);
    database.jobs.insertReserved({
      id: jobId,
      userId: "user_owner",
      serviceAccountId: "sa_seed",
      apiKeyId: "key_seed",
      rendererVersion: "fixture",
      sourceSize: 1,
      sourceSha256: "a".repeat(64),
      timestamp,
      sourceId,
      reservedOutputBytes: 1,
    });
    database.raw
      .prepare("UPDATE jobs SET status='failed',completed_at=? WHERE id=?")
      .run(timestamp, jobId);
    const headers = {
      "Cf-Access-Jwt-Assertion": "test",
      "X-CSRF-Token": "1",
      "Content-Type": "application/json",
    };
    const call = (path: string, method = "GET", extraHeaders = {}) =>
      app.request(path, {
        method,
        headers: { ...headers, ...extraHeaders },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
    const rotated = await call(
      "/admin/api/v1/api-keys/key_seed/rotate",
      "POST",
    );
    expect(rotated.status).toBe(201);
    const { id } = (await rotated.json()) as { id: string };
    for (const prefix of ["/app/api/v1", "/admin/api/v1"]) {
      const path = `${prefix}/jobs/${jobId}`;
      expect((await call(path)).status).toBe(200);
      const access = await call(`${path}/access-ticket`, "POST");
      expect(access.status).toBe(200);
      const { jobTicket } = (await access.json()) as { jobTicket: string };
      await expect(
        tickets.verify(jobTicket, "status", jobId),
      ).resolves.toMatchObject({
        api_key_id: id,
        auth_scope: "render:read:own",
      });
      const retried = await call(`${path}/retry`, "POST", {
        "Idempotency-Key": `fixture-retry-${prefix}`,
      });
      expect(retried.status).toBe(202);
      const retry = (await retried.json()) as {
        id?: string;
        jobId?: string;
        jobTicket?: string;
        retryOfJobId: string;
      };
      expect(retry.retryOfJobId).toBe(jobId);
      const retryId = retry.id ?? retry.jobId;
      if (retryId === undefined) throw new Error("Missing retry Job ID");
      if (prefix === "/app/api/v1") {
        if (retry.jobTicket === undefined)
          throw new Error("Missing Job ticket");
        await expect(
          tickets.verify(retry.jobTicket, "status", retryId),
        ).resolves.toMatchObject({
          api_key_id: id,
          auth_scope: "render:create",
        });
      }
      expect(database.jobs.getVisible(retryId)).toMatchObject({
        user_id: "user_owner",
        service_account_id: "sa_seed",
        api_key_id: "key_seed",
        retry_of_job_id: jobId,
        status: "queued",
      });
      expect(database.worker.subjectState(retryId)).toMatchObject({
        sa_status: "active",
        revoked_at: null,
      });
      expect(
        (await call(`${prefix}/jobs/${retryId}/cancel`, "POST")).status,
      ).toBe(202);
    }
    expect(
      (await call(`/admin/api/v1/api-keys/${id}/revoke`, "POST")).status,
    ).toBe(200);
    for (const prefix of ["/app/api/v1", "/admin/api/v1"]) {
      const path = `${prefix}/jobs/${jobId}`;
      expect((await call(path)).status).toBe(200);
      const access = await call(`${path}/access-ticket`, "POST");
      expect(access.status).toBe(403);
      await expect(access.json()).resolves.toMatchObject({
        error: { code: "JOB_IDENTITY_REVOKED" },
      });
    }
    const retryState = () => ({
      jobs: database.raw.prepare("SELECT * FROM jobs ORDER BY id").all(),
      audit: database.raw.prepare("SELECT * FROM audit_logs ORDER BY id").all(),
      idempotency: database.raw
        .prepare("SELECT * FROM idempotency_records ORDER BY key_hash")
        .all(),
    });
    const beforeDeniedRetry = retryState();
    const denied = await call(`/app/api/v1/jobs/${jobId}/retry`, "POST", {
      "Idempotency-Key": "fixture-retry-after-revocation",
    });
    expect(denied.status).toBe(403);
    await expect(denied.json()).resolves.toMatchObject({
      error: { code: "JOB_IDENTITY_REVOKED" },
    });
    expect(retryState()).toEqual(beforeDeniedRetry);
    expect((await call(`/app/api/v1/jobs/${jobId}`, "DELETE")).status).toBe(
      204,
    );
    expect(database.jobs.get(jobId)?.status).toBe("deleting");
  });

  it("binds Web and Admin access tickets for Remote MCP Jobs to oauth:mcp", async () => {
    const { app, database, tickets } = adminApp();
    const timestamp = new Date().toISOString();
    database.raw
      .prepare("UPDATE api_keys SET scopes_json=? WHERE id='key_seed'")
      .run('["oauth:mcp"]');
    database.remoteMcp.insertPrincipal({
      user_id: "user_owner",
      service_account_id: "sa_seed",
      api_key_id: "key_seed",
      created_at: timestamp,
    });
    const jobId = `job_${"4".repeat(32)}`;
    database.jobs.insertReserved({
      id: jobId,
      userId: "user_owner",
      serviceAccountId: "sa_seed",
      apiKeyId: "key_seed",
      rendererVersion: "fixture",
      sourceSize: 1,
      sourceSha256: "a".repeat(64),
      timestamp,
      reservedOutputBytes: 1,
    });
    for (const prefix of ["/app/api/v1", "/admin/api/v1"]) {
      const response = await app.request(
        `${prefix}/jobs/${jobId}/access-ticket`,
        {
          method: "POST",
          headers: { "Cf-Access-Jwt-Assertion": "test", "X-CSRF-Token": "1" },
        },
      );
      expect(response.status).toBe(200);
      const { jobTicket } = (await response.json()) as { jobTicket: string };
      await expect(
        tickets.verify(jobTicket, "status", jobId),
      ).resolves.toMatchObject({
        api_key_id: "key_seed",
        auth_scope: "oauth:mcp",
      });
    }
  });

  it.each(["activation_wait", "service_failed", undefined] as const)(
    "reports Worker reason %s in admin status and keeps rendering health at 503",
    async (reason) => {
      const { app } = adminApp(undefined, () => ({
        operational: false,
        state: "unavailable",
        ...(reason && { reason }),
      }));
      const status = await app.request("/admin/api/v1/system/status", {
        headers: { "Cf-Access-Jwt-Assertion": "test" },
      });
      expect(status.status).toBe(200);
      const { rendering } = (await status.json()) as {
        rendering: { operational: boolean; state: string; reason?: string };
      };
      expect(rendering).toMatchObject({
        operational: false,
        state: "unavailable",
      });
      if (reason === undefined) expect(rendering).not.toHaveProperty("reason");
      else expect(rendering.reason).toBe(reason);

      const health = await app.request("/health/rendering");
      expect(health.status).toBe(503);
      await expect(health.json()).resolves.toEqual({ operational: false });
    },
  );

  it("awaits asynchronous Worker and HTTP service readers in admin status and rendering health", async () => {
    const generation = vi.fn(() => Promise.resolve("f".repeat(64)));
    const services = {
      managed: true,
      services: [
        {
          service: "latex-renderer-api.service",
          state: "idle",
          operational: true,
        },
      ],
    };
    const { app } = adminApp(
      undefined,
      () => Promise.resolve({ operational: true, state: "idle" }),
      () => Promise.resolve(services),
      { generation, read: vi.fn(() => Promise.resolve(null)) },
    );
    const status = await app.request("/admin/api/v1/system/status", {
      headers: { "Cf-Access-Jwt-Assertion": "test" },
    });
    expect(status.status).toBe(200);
    const body: unknown = await status.json();
    expect(body).not.toHaveProperty("httpsManagement");
    expect(generation).not.toHaveBeenCalled();
    expect(body).toMatchObject({
      reverseProxyWarning: null,
      rendering: { operational: true, state: "idle" },
      httpServices: services,
    });
    const health = await app.request("/health/rendering");
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toEqual({ operational: true });
  });

  it("reports live per-kind queue depth and wait in Worker and Admin status", async () => {
    const directory = mkdtempSync(join(tmpdir(), "worker-queues-"));
    const healthFile = join(directory, "state.json");
    const { app, database } = adminApp();
    const now = Date.parse("2026-11-27T00:00:00.000Z");
    const at = (offsetMs: number) => new Date(now + offsetMs).toISOString();
    const health = () =>
      JSON.parse(readFileSync(healthFile, "utf8")) as {
        queues: WorkerQueueStatus;
      };
    const status = async () => {
      const response = await app.request("/admin/api/v1/system/status", {
        headers: { "Cf-Access-Jwt-Assertion": "test" },
      });
      expect(response.status).toBe(200);
      return (await response.json()) as unknown;
    };
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(now);
    let stop: (() => void) | undefined;
    try {
      stop = startWorkerHeartbeat(database, "worker_test", healthFile);
      const empty = { depth: 0, oldestWaitMs: null };
      expect(health().queues).toEqual({
        render: empty,
        pdfInspection: empty,
        preview: empty,
        documentProbe: empty,
      });
      await expect(status()).resolves.toMatchObject({
        rendering: { operational: true, queues: health().queues },
      });

      const insertJob = database.raw.prepare(`INSERT INTO jobs
        (id,user_id,service_account_id,api_key_id,status,renderer_version,
         source_size,source_sha256,created_at,updated_at,queued_at)
        VALUES (?,'user_owner','sa_seed','key_seed',?,'test',1,?,?,?,?)`);
      const hash = "a".repeat(64);
      for (const [id, state, queuedAt] of [
        ["queued_old", "queued", -5_000],
        ["queued_new", "queued", 1_000],
        ["working", "running", -90_000],
        ["published", "succeeded", -90_000],
      ] as const) {
        insertJob.run(id, state, hash, at(-90_000), at(0), at(queuedAt));
      }
      database.artifacts.insert({
        id: "pdf",
        job_id: "published",
        type: "pdf",
        relative_path: "result.pdf",
        size: 1,
        sha256: hash,
        storage_generation: 1,
        created_at: at(-80_000),
      });
      database.previews.register({
        job_id: "published",
        pdf_artifact_id: "pdf",
        pdf_sha256: hash,
        page_count: 3,
        runtime_image: "test",
        created_at: at(-80_000),
      });
      const insertPreview = database.raw
        .prepare(`INSERT INTO job_preview_requests
        (job_id,page,status,attempt,created_at,updated_at)
        VALUES ('published',?,?,?,?,?)`);
      insertPreview.run(1, "queued", 1, at(-6_000), at(-1_000));
      insertPreview.run(2, "queued", 3, at(-60_000), at(0));
      insertPreview.run(3, "succeeded", 1, at(-60_000), at(0));

      const insertInspection = database.raw.prepare(`INSERT INTO pdf_inspections
        (id,job_id,artifact_id,pdf_sha256,inspector_version,request_key,
         status,requested_at,expires_at,retry_at)
        VALUES (?,'published','pdf',?,1,?,?,?,?,?)`);
      for (const [id, state, requestedAt, expiresAt, retryAt] of [
        ["first", "queued", -3_000, 60_000, null],
        ["retry", "queued", -80_000, 60_000, -4_000],
        ["backoff", "queued", -80_000, 60_000, 10_000],
        ["expired", "queued", -80_000, 0, null],
        ["running", "running", -80_000, 60_000, null],
      ] as const) {
        insertInspection.run(
          id,
          hash,
          id,
          state,
          at(requestedAt),
          at(expiresAt),
          retryAt === null ? null : at(retryAt),
        );
      }

      const insertProbe = database.raw.prepare(`INSERT INTO document_probes
        (id,user_id,runtime_image,fingerprint,input_json,status,requested_at,expires_at)
        VALUES (?,'user_owner',?,?,'{}',?,?,?)`);
      for (const [id, state, requestedAt, expiresAt] of [
        ["live", "queued", -7_000, 60_000],
        ["expired", "queued", -70_000, 0],
        ["ready", "ready", -70_000, 60_000],
      ] as const) {
        insertProbe.run(id, id, hash, state, at(requestedAt), at(expiresAt));
      }

      await expect(status()).resolves.toMatchObject({
        rendering: {
          queues: {
            render: { depth: 2, oldestWaitMs: 5_000 },
            pdfInspection: { depth: 2, oldestWaitMs: 4_000 },
            preview: { depth: 1, oldestWaitMs: 6_000 },
            documentProbe: { depth: 1, oldestWaitMs: 7_000 },
          },
        },
      });
      vi.advanceTimersByTime(10_000);
      const queues = {
        render: { depth: 2, oldestWaitMs: 15_000 },
        pdfInspection: { depth: 3, oldestWaitMs: 14_000 },
        preview: { depth: 1, oldestWaitMs: 16_000 },
        documentProbe: { depth: 1, oldestWaitMs: 17_000 },
      };
      expect(health()).toMatchObject({ at: at(10_000), queues });
      stop();
      stop = undefined;
      vi.advanceTimersByTime(1_000);
      await expect(status()).resolves.toMatchObject({
        rendering: {
          operational: false,
          queues: { render: { depth: 2, oldestWaitMs: 16_000 } },
        },
      });
      await expect(
        (await app.request("/health/rendering")).json(),
      ).resolves.toEqual({
        operational: false,
      });
    } finally {
      stop?.();
      vi.useRealTimers();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("pages audit logs and enforces ticket-key rotation safety", async () => {
    const { app, database } = adminApp(),
      headers = {
        "Cf-Access-Jwt-Assertion": "test",
        "X-CSRF-Token": "1",
        "Content-Type": "application/json",
      };
    database.settings.upsert(
      "worker_heartbeat",
      { workerId: "worker_test", at: new Date().toISOString() },
      "test",
      new Date().toISOString(),
    );
    expect((await app.request("/health/rendering")).status).toBe(200);
    await expect(
      (await app.request("/health/rendering")).json(),
    ).resolves.toEqual({ operational: true });
    database.settings.upsert(
      "worker_heartbeat",
      {
        workerId: "worker_test",
        at: new Date(Date.now() - 31_000).toISOString(),
      },
      "test",
      new Date().toISOString(),
    );
    expect((await app.request("/health/rendering")).status).toBe(503);
    const audit = await app.request(
      "/admin/api/v1/audit-logs?page=1&pageSize=1&action=api_key",
      { headers },
    );
    expect(audit.status).toBe(200);
    await expect(audit.json()).resolves.toMatchObject({
      page: 1,
      pageSize: 1,
      total: 0,
      totalPages: 0,
      items: [],
    });
    database.raw
      .prepare(
        `INSERT INTO audit_logs(id,actor_type,actor_id,action,target_type,target_id,result,metadata_json,created_at)
         VALUES ('audit_boundary','system','test','test.boundary','test','test','success','{}','2026-01-01T00:00:00.000Z')`,
      )
      .run();
    for (const [from, to, total] of [
      ["2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z", 1],
      ["2026-01-01T09:00:00+09:00", "2025-12-31T16:00:00-08:00", 1],
      ["2026-01-01T00:00:01Z", "2026-01-01T00:00:02Z", 0],
    ] as const) {
      const found = await app.request(
        "/admin/api/v1/audit-logs?" +
          new URLSearchParams({ action: "test.boundary", from, to }).toString(),
        { headers },
      );
      await expect(found.json()).resolves.toMatchObject({ total });
    }
    const keys = await app.request("/admin/api/v1/system/ticket-keys", {
      headers,
    });
    await expect(keys.json()).resolves.toEqual({
      activeKid: "v2",
      verificationKids: ["v1"],
      minRevocationSeconds: 2100,
    });
    const active = await app.request(
      "/admin/api/v1/system/ticket-keys/v2/revoke",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          reason: "rotation",
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        }),
      },
    );
    expect(active.status).toBe(409);
    const short = await app.request(
      "/admin/api/v1/system/ticket-keys/v1/revoke",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          reason: "rotation",
          expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
        }),
      },
    );
    expect(short.status).toBe(400);
    const old = await app.request(
      "/admin/api/v1/system/ticket-keys/v1/revoke",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          reason: "rotation",
          expiresAt: "2099-01-01T20:00:00-08:00",
        }),
      },
    );
    expect(old.status).toBe(200);
    expect(
      database.raw.prepare("SELECT expires_at FROM revoked_tickets").all(),
    ).toEqual([{ expires_at: "2099-01-02T04:00:00.000Z" }]);
    await expect(
      (await app.request("/admin/api/v1/system/status", { headers })).json(),
    ).resolves.toMatchObject({ revokedTicketKids: ["v1"] });
    await expect(
      (
        await app.request("/admin/api/v1/system/ticket-keys", { headers })
      ).json(),
    ).resolves.toEqual({
      activeKid: "v2",
      verificationKids: ["v1"],
      minRevocationSeconds: 2100,
    });
  });
});

describe("public and administrative Web", () => {
  const distribution = {
    version: "0.3.0",
    archiveName: "latex-renderer-client-test.zip",
    manifest: Buffer.from('{"version":"test"}\n'),
    installer: Buffer.from("Write-Output ok\n"),
    uninstaller: Buffer.from("Write-Output removed\n"),
    commonInstaller: Buffer.from("process.stdout.write('ok')\n"),
    commonUninstaller: Buffer.from("process.stdout.write('removed')\n"),
    archive: Buffer.from("PK\u0003\u0004test"),
    gatewayOpenApi: Buffer.from("openapi: 3.1.0\n"),
    rendererOpenApi: Buffer.from("openapi: 3.1.0\n"),
    adminOpenApi: Buffer.from("openapi: 3.1.0\n"),
  };

  it("probes the public Gateway and local rendering heartbeat", async () => {
    const urlOf = (input: string | URL | Request) =>
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const fetchMock = vi.fn((input: string | URL | Request) =>
      Promise.resolve(
        new Response(null, {
          status: urlOf(input).includes("rendering") ? 503 : 200,
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const snapshot = await createStatusProbe(
      {
        clientDistRoot: "/tmp",
        publicOrigin: "https://latex.example.com",
        port: 3101,
        renderingHealthUrl: "http://127.0.0.1:3102/health/rendering",
        statusProbeTimeoutMs: 100,
      },
      distribution,
      { services: () => ({ managed: false, services: [] }) },
    )();
    expect(snapshot).toMatchObject({
      api: true,
      rendering: false,
      downloads: true,
    });
    expect(fetchMock.mock.calls.map(([input]) => urlOf(input))).toEqual([
      "https://latex.example.com/api/v1/health",
      "http://127.0.0.1:3102/health/rendering",
    ]);
  });

  it("serves concurrent and repeated status requests from one shared probe", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(null))),
    );
    const unmanaged = { managed: false, services: [] };
    let finish = () => {};
    const services = vi.fn(
      () =>
        new Promise<typeof unmanaged>((resolve) => {
          finish = () => resolve(unmanaged);
        }),
    );
    const app = createWebApp(
      distribution,
      createStatusProbe(
        {
          clientDistRoot: "/unused",
          publicOrigin: "https://latex.example.com",
          port: 3101,
          renderingHealthUrl: "http://127.0.0.1:3102/health/rendering",
          statusProbeTimeoutMs: 100,
        },
        distribution,
        { services },
      ),
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const concurrent = ["/status/", "/status/"].map(async (path) =>
        app.request(path),
      );
      await Promise.resolve();
      finish();
      for (const response of await Promise.all(concurrent))
        expect(response.status).toBe(200);
      expect((await app.request("/status/")).status).toBe(200);
      expect(services).toHaveBeenCalledTimes(1);

      vi.setSystemTime(Date.now() + 4_999);
      await app.request("/status/");
      expect(services).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + 1);
      const refreshed = app.request("/status/");
      await Promise.resolve();
      finish();
      expect((await refreshed).status).toBe(200);
      expect(services).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a status probe that does not settle as unavailable and probes again later", async () => {
    const services = vi.fn(() => new Promise<never>(() => {}));
    const app = createWebApp(
      distribution,
      createStatusProbe(
        {
          clientDistRoot: "/unused",
          publicOrigin: "https://latex.example.com",
          port: 3101,
          renderingHealthUrl: "http://127.0.0.1:3102/health/rendering",
          statusProbeTimeoutMs: 100,
        },
        distribution,
        { services },
      ),
    );
    const deadlineMs = 12_100;
    const unavailable = async () =>
      (
        await createWebApp(distribution, () =>
          Promise.resolve({
            api: false,
            rendering: false,
            downloads: false,
            checkedAt: new Date().toISOString(),
          }),
        ).request("/status/")
      ).text();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const first = ["/status/", "/status/"].map(async (path) =>
        app.request(path),
      );
      await vi.advanceTimersByTimeAsync(deadlineMs);
      const expected = await unavailable();
      for (const response of await Promise.all(first)) {
        expect(response.status).toBe(200);
        expect(await response.text()).toBe(expected);
      }
      expect(await (await app.request("/status/")).text()).toBe(expected);
      expect(services).toHaveBeenCalledTimes(1);

      // After the reuse period a new probe starts.
      vi.setSystemTime(Date.now() + 5_000);
      const second = Promise.resolve(app.request("/status/"));
      expect(services).toHaveBeenCalledTimes(2);
      // An entry still in flight past the deadline no longer holds later
      // requests, even before its own deadline timer has run.
      vi.setSystemTime(Date.now() + deadlineMs);
      const third = Promise.resolve(app.request("/status/"));
      expect(services).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(deadlineMs);
      expect((await second).status).toBe(200);
      expect(await (await third).text()).toBe(await unavailable());
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows user-focused public content and expanded API documentation", async () => {
    const app = createWebApp(distribution);
    const headers = { "Accept-Language": "ja" };
    const home = await (await app.request("/", { headers })).text();
    expect(home).toContain("LaTeXをPDFに変換");
    expect(home).not.toContain("Secure Japanese / English");
    expect(home).not.toContain("単一ドメイン");
    expect(home).not.toContain("分離された実行");
    expect(home).not.toContain('href="/admin/"');

    const docs = await (await app.request("/docs/")).text();
    expect(docs).toContain("最短でPDFを作る");
    expect(docs).toContain('href="/docs/integrations/"');
    expect(docs).toContain('href="/docs/mcp/"');

    const troubleshooting = await (
      await app.request("/docs/troubleshooting/")
    ).text();
    expect(troubleshooting).toContain("保存容量が上限");
    expect(troubleshooting).toContain('href="/docs/outputs/#');

    const api = await (await app.request("/docs/api/")).text();
    expect(api).toContain("POST /api/v1/render-tickets");
    expect(api).toContain("PUT /api/v1/jobs/{jobId}/source");
    expect(api).toContain("共通エラー");
    for (const environment of [
      "curl",
      "PowerShell",
      "JavaScript / TypeScript",
      "Python",
    ])
      expect(api).toContain(environment);

    const windows = await (await app.request("/docs/windows/")).text();
    expect(windows).toContain("n624-latex auth logout");
    expect(windows).toContain("uninstall-latex-renderer.ps1");

    const status = await (
      await createWebApp(distribution, () =>
        Promise.resolve({
          api: true,
          rendering: true,
          downloads: true,
          checkedAt: "2026-08-09T00:00:00.000Z",
        }),
      ).request("/status/", { headers })
    ).text();
    expect(status).toContain("すべて正常に稼働中");
    for (const name of ["API", "レンダリング処理", "ダウンロード"])
      expect(status).toContain(
        `${name}</td><td role="cell" class="st"><span class="state" data-icon="success"><span>稼働中</span>`,
      );
    expect(status).toContain("最終更新");
  });

  it("provides explicit light, dark and system themes", async () => {
    expect(styles).toContain(':root[data-theme="dark"]');
    expect(styles).toContain("prefers-color-scheme: dark");
    expect(readBrowserAsset("site")).toContain("latex-renderer-theme");
    expect(styles).toContain("--action: #056dff");
    expect(styles).toContain("--action: #045ede");
    const app = createWebApp(distribution);
    const admin = await (await app.request("/admin/users/")).text();
    expect(admin).toContain("data-theme-set");
    expect(admin).toContain('id="logout"');
    expect(admin).not.toContain("/cdn-cgi/access/logout");
    expect(admin).not.toContain("owner / admin 専用");

    const adminDocs = await (
      await app.request("/admin/docs/", {
        headers: { "Accept-Language": "ja" },
      })
    ).text();
    expect(adminDocs).toContain("管理API資料");
    expect(adminDocs).toContain("n624-latex admin system status");
    expect(adminDocs).toContain('href="/ja/docs/security/"');
    expect(adminDocs).not.toMatch(
      /issuer|subject|CSRF|スコープ|ブラウザー認証/,
    );
  });

  it("keeps the administrative module valid and exposes guarded operations", async () => {
    const check = promisify(execFile)(
      process.execPath,
      ["--input-type=module", "--check"],
      { timeout: 5000 },
    );
    check.child.stdin?.end(localizedAdminScript("ja"));
    await check;
    expect(adminScript).not.toMatch(/\b(?:prompt|confirm|alert)\s*\(/);
    expect(adminScript).toContain("openAdminDialog");
    expect(adminScript).toContain("formDialog");
    expect(adminScript).toContain("confirmDialog");
    expect(adminScript).toContain("credentialDialog");
    expect(adminScript).toContain("openDialog(");
    expect(adminScript).toContain("renderScopes");
    expect(adminScript).toContain("adminScopes");
    expect(adminScript).toMatch(
      /new URLSearchParams\(\{\s*pageSize:\s*["']50["']\s*\}\)/,
    );
    expect(adminScript).toMatch(
      /jobTerminal\.has\(job\.status\)\s*&&\s*job\.source_id/,
    );
    expect(adminScript).toMatch(
      /jobTerminal\s*=\s*new Set\(\[\s*["']succeeded["'],\s*["']failed["'],\s*["']timeout["'],\s*["']canceled["'],\s*["']rejected["'],\s*["']expired["'],?\s*\]\)/,
    );
    expect(adminScript).toMatch(/params\.get\(["']job["']\)/);
    expect(adminScript).toContain("await jobDetail(requested)");
    const markup = adminScript.replaceAll(String.raw`\"`, '"');
    expect(markup).toContain('name="actor"');
    expect(markup).toContain('name="target"');
    expect(markup).toContain('name="from"');
    expect(markup).toContain('name="to"');
    expect(adminScript).toContain("watchDaily");
    expect(adminScript).toContain('esc(adminMessage("previousPage"))');
    expect(adminScript).toContain('esc(adminMessage("nextPage"))');
    expect(adminScript).toMatch(
      /img\.alt\s*=\s*adminMessage\("previewPageNumber",\s*\{\s*page\s*\}\)/,
    );
    expect(adminScript).toContain("数十分〜数時間");
    expect(adminScript).toContain("CPUとディスク容量");
    expect(adminScript).toContain("responsive-table");
    expect(adminScript).toContain("システム状態");
  });
});

function adminApp(
  storageRoot = "/nonexistent",
  workerStatus?: AdminDependencies["workerStatus"],
  httpServices?: AdminDependencies["httpServices"],
  httpsStatusSource?: AdminDependencies["httpsStatusSource"],
) {
  const database = new RendererDatabase(":memory:");
  databases.push(database);
  database.migrate();
  const now = new Date().toISOString();
  database.raw
    .prepare(
      `INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at)
    VALUES ('user_owner','subject','owner@example.test','Owner','owner','active',1,'test',?,?)`,
    )
    .run(now, now);
  database.raw
    .prepare(
      `INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at)
    VALUES ('user_disabled','disabled-subject','user@example.test','Disabled user','user','disabled',1,'test',?,?)`,
    )
    .run(now, now);
  database.raw
    .prepare(
      `INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at)
    VALUES ('sa_seed','user_owner','test','ci','active',1,?,?)`,
    )
    .run(now, now);
  database.raw
    .prepare(
      `INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
    VALUES ('key_seed','sa_seed','test','lrk_seed','00','v1','["render:create","render:read:own"]',?,'test')`,
    )
    .run(now);

  const access = {
    verify: () =>
      Promise.resolve({ subject: "subject", payload: { sub: "subject" } }),
  } as unknown as AccessJwtVerifier;
  const apiKeys = new ApiKeyService(
    database,
    new Map([["v1", Buffer.alloc(32, 1)]]),
    "v1",
  );
  const tickets = new TicketService(
    database,
    "latex-renderer",
    "latex-render",
    {
      kid: "v1",
      secret: Buffer.alloc(32, 8),
    },
    [],
  );
  const dependencies: AdminDependencies = {
    database,
    ...(workerStatus && { workerStatus }),
    ...(httpServices && { httpServices }),
    ...(httpsStatusSource && { httpsStatusSource }),
    apiKeys,
    renderTickets: { tickets, rendererPublicUrl: "https://latex.example.com" },
    browserAuth: legacyTestBrowserAuth(database, access),
    deploymentMode: "cloudflare",
    publicOrigin: "https://latex.example.com",
    allowedOrigins: new Set(),
    writeEnabled: true,
    storageRoot,
    rendererVersion: "sha256:" + "0".repeat(64),
    maxOutputBytes: 1,
    maxQueueLength: 100,
    maxUserStorageBytes: 1024 * 1024 * 1024,
    minFreeStorageBytes: 1,
    activeTicketKid: "v2",
    verificationTicketKids: ["v1"],
  };
  const app = createAdminApp(dependencies);
  return { app, database, apiKeys, tickets, dependencies };
}
