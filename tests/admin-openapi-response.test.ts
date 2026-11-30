import { ApiKeyService } from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import { expect, it, onTestFinished } from "vitest";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { responseContract } from "./helpers/openapi-response.js";

const conform = responseContract("admin");

it("validates authenticated Admin response schemas and enforces scopes and ownership", async () => {
  const database = new RendererDatabase(":memory:");
  onTestFinished(() => database.close());
  database.migrate();
  const now = new Date().toISOString();
  const apiKeys = new ApiKeyService(
    database,
    new Map([["test", Buffer.alloc(32, 1)]]),
    "test",
  );
  function key(role: "owner" | "admin", scopes: string[]) {
    const userId = `user_${role}`,
      account = `sa_${role}`;
    database.users.insertInvitation({
      id: userId,
      displayName: role,
      role,
      createdBy: "fixture",
      timestamp: now,
    });
    database.serviceAccounts.insert({
      id: account,
      ownerUserId: userId,
      name: role,
      clientType: "generic",
      timestamp: now,
    });
    const credential = apiKeys.create("admin");
    database.apiKeys.insert({
      ...credential,
      serviceAccountId: account,
      name: role,
      scopes,
      createdAt: now,
      createdBy: "fixture",
    });
    return credential.token;
  }
  const owner = key("owner", ["admin:*"]);
  const admin = key("admin", ["admin:api-keys:write"]);
  const app = createAdminApp({
    database,
    apiKeys,
    browserAuth: {} as never,
    deploymentMode: "standalone",
    publicOrigin: "https://example.test",
    allowedOrigins: new Set(),
    writeEnabled: true,
    storageRoot: process.cwd(),
    rendererVersion: "fixture",
    maxOutputBytes: 1024,
    maxQueueLength: 20,
    maxUserStorageBytes: 1024,
    minFreeStorageBytes: 1,
    activeTicketKid: "test",
    verificationTicketKids: [],
  });
  function call(method: string, path: string, token: string, body?: object) {
    return app.request(`/admin/api/v1${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body && { "Content-Type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  }
  for (const path of ["/users", "/service-accounts", "/jobs", "/sources"]) {
    await conform(`GET ${path}`, await call("GET", path, owner), 200);
    await expect(
      conform(`GET ${path}`, await call("GET", path, admin), 403),
    ).resolves.toMatchObject({ error: { code: "INSUFFICIENT_SCOPE" } });
  }
  await conform("GET /me", await call("GET", "/me", owner), 200);
  await conform("GET /me", await call("GET", "/me", "bad-key"), 401);

  const issue = "POST /service-accounts/{id}/api-keys";
  const issuePath = "/service-accounts/sa_owner/api-keys";
  const issueInput = { name: "operation fixture", scopes: ["admin:jobs:read"] };
  await expect(
    conform(issue, await call("POST", issuePath, admin, issueInput), 403),
  ).resolves.toMatchObject({ error: { code: "OWNER_REQUIRED" } });
  const issued = (await conform(
    issue,
    await call("POST", issuePath, owner, issueInput),
    201,
  )) as { id: string; apiKey: string };
  await conform(
    "POST /api-keys/{id}/rotate",
    await call("POST", `/api-keys/${issued.id}/rotate`, owner),
    201,
  );

  const reset = "POST /system/config/reset";
  await conform(
    reset,
    await call("POST", "/system/config/reset", owner, {
      key: "max_queue_length",
      reason: "Restore default",
    }),
    200,
  );
  await conform(
    reset,
    await call("POST", "/system/config/reset", owner, {
      key: "max_queue_length",
    }),
    400,
  );
  await conform(
    "POST /worker/{action}",
    await call("POST", "/worker/pause", owner),
    200,
  );
  await conform(
    "POST /worker/{action}",
    await call("POST", "/worker/pause", admin),
    403,
  );
  await conform(
    "GET /audit-logs",
    await call("GET", "/audit-logs", owner),
    200,
  );
  await conform(
    "GET /audit-logs",
    await call("GET", "/audit-logs", admin),
    403,
  );
});
