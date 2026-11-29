import { afterEach, expect, it } from "vitest";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { createInternalApp } from "../apps/internal-api/src/app.js";
import { ApiKeyService } from "../packages/auth/src/index.js";
import { RendererDatabase } from "../packages/database/src/index.js";
import { TicketService } from "../packages/ticket/src/index.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";

const databases: RendererDatabase[] = [];
const input = { size: 12, sha256: "a".repeat(64) };
const idempotencyKey = "source-reservation-parity";
const origin = "https://renderer.example.test";

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

it("reserves and replays matching Source uploads through HTTP API and Web", async () => {
  const { database, tickets, key, send } = setup();
  database.settings.upsert(
    "maintenance_mode",
    "reject-new-jobs",
    "test",
    new Date().toISOString(),
  );
  for (const surface of ["http", "web"] as const) {
    const response = await send(surface);
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      sourceId: string;
      uploadTicket: string;
    };
    const { sourceId, uploadTicket } = body;
    const source = database.sources.get(sourceId);
    const responseFields = {
      sourceId,
      uploadRequired: true,
      uploadUrl: `${origin}/api/v1/sources/${sourceId}/content`,
      expiresAt: source?.expires_at,
    };
    expect(body).toMatchObject(responseFields);
    const claims = await tickets.verifySourceUpload(uploadTicket, sourceId);
    expect(claims).toMatchObject({
      ...input,
      user_id: "user",
      service_account_id: "service",
      api_key_id: key.id,
      nonce: database.security.latestUsableSourceNonce(
        sourceId,
        new Date().toISOString(),
      ),
    });
    expect(source).toMatchObject({
      ...input,
      status: "reserved",
      owner_user_id: "user",
      storage_key: `sources/${sourceId}/source.zip`,
      dedupe_eligible: 1,
      purpose: "user",
    });
    expect(
      database.raw
        .prepare(
          "SELECT actor_type, actor_id, result, metadata_json FROM audit_logs WHERE action='source.reserved' AND target_id=?",
        )
        .get(sourceId),
    ).toEqual({
      actor_type: surface === "http" ? "service_account" : "user",
      actor_id: surface === "http" ? "service" : "user",
      result: "success",
      metadata_json: JSON.stringify(input),
    });
    const replay = await send(surface);
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as { uploadTicket: string };
    expect(replayBody).toMatchObject(responseFields);
    await expect(
      tickets.verifySourceUpload(replayBody.uploadTicket, sourceId),
    ).resolves.toMatchObject({ nonce: claims.nonce });
  }
  expect(database.jobs.storageUsageForUser("user")).toBe(2 * input.size);
  const http = await send("http", "source-quota-parity");
  const web = await send("web", "source-quota-parity");
  expect([http.status, web.status]).toEqual([429, 429]);
  const httpError: unknown = await http.json();
  expect(httpError).toMatchObject({ error: { code: "USER_STORAGE_QUOTA" } });
  await expect(web.json()).resolves.toEqual(httpError);
  expect(database.sources.list()).toHaveLength(2);
});

it("checks disk at reservation time only for Web", async () => {
  const { database, send } = setup(0);
  const web = await send("web");
  expect(web.status).toBe(503);
  await expect(web.json()).resolves.toMatchObject({
    error: { code: "STORAGE_PRESSURE" },
  });
  expect(database.sources.list()).toHaveLength(0);
  expect((await send("http")).status).toBe(201);
});

it.each(["http", "web"] as const)(
  "rolls back the entire %s reservation on audit failure and permits retry",
  async (surface) => {
    const { database, send } = setup();
    database.raw
      .exec(`CREATE TRIGGER fail_source_audit BEFORE INSERT ON audit_logs
    WHEN NEW.action='source.reserved' BEGIN SELECT RAISE(ABORT, 'test audit failure'); END`);
    expect((await send(surface)).status).toBe(500);
    expect(database.sources.list()).toHaveLength(0);
    expect(
      database.raw
        .prepare(
          `SELECT (SELECT COUNT(*) FROM source_upload_nonces) AS nonces,
                         (SELECT COUNT(*) FROM idempotency_records) AS requests`,
        )
        .get(),
    ).toEqual({ nonces: 0, requests: 0 });
    database.raw.exec("DROP TRIGGER fail_source_audit");
    expect((await send(surface)).status).toBe(201);
  },
);

function setup(freeBytes = 1) {
  const database = new RendererDatabase(":memory:");
  databases.push(database);
  database.migrate();
  const timestamp = new Date().toISOString();
  database.raw
    .prepare(
      `INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at)
      VALUES ('user','subject','user@example.test','User','owner','active',1,'test',?,?)`,
    )
    .run(timestamp, timestamp);
  database.serviceAccounts.insert({
    id: "service",
    ownerUserId: "user",
    name: "Service",
    clientType: "generic",
    timestamp,
  });
  const apiKeys = new ApiKeyService(
    database,
    new Map([["v1", Buffer.alloc(32, 1)]]),
    "v1",
  );
  const key = apiKeys.create("render");
  database.apiKeys.insert({
    ...key,
    serviceAccountId: "service",
    name: "Render",
    scopes: ["render:create"],
    createdAt: timestamp,
    createdBy: "test",
  });
  const tickets = new TicketService(
    database,
    "latex-renderer",
    "latex-render",
    { kid: "v1", secret: Buffer.alloc(32, 2) },
    [],
  );
  const deps = {
    database,
    apiKeys,
    tickets,
    rendererPublicUrl: origin,
    rendererVersion: "test",
    maxOutputBytes: 1,
    maxQueueLength: 20,
    maxUserStorageBytes: 2 * input.size,
    storageRoot: process.cwd(),
    minFreeStorageBytes: 1,
    readFreeStorageBytes: () => freeBytes,
  };
  const http = createInternalApp(deps);
  const web = createAdminApp({
    ...deps,
    browserAuth: legacyTestBrowserAuth(database, {
      verify: () =>
        Promise.resolve({
          provider: "cloudflare-access",
          issuer: origin,
          subject: "subject",
          payload: { sub: "subject" },
        }),
    }),
    deploymentMode: "cloudflare",
    publicOrigin: origin,
    allowedOrigins: new Set(),
    writeEnabled: true,
    activeTicketKid: "v1",
    verificationTicketKids: [],
    renderTickets: { tickets, rendererPublicUrl: origin },
  });
  const send = (surface: "http" | "web", requestKey = idempotencyKey) => {
    const options = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": requestKey,
      },
    };
    return surface === "http"
      ? http.request("/internal/v1/source-tickets", {
          ...options,
          headers: { ...options.headers, Authorization: `Bearer ${key.token}` },
          body: JSON.stringify(input),
        })
      : web.request("/admin/api/v1/jobs/source-tickets", {
          ...options,
          headers: {
            ...options.headers,
            "Cf-Access-Jwt-Assertion": "fixture",
            "X-CSRF-Token": "1",
          },
          body: JSON.stringify({ apiKeyId: key.id, ...input }),
        });
  };
  return { database, tickets, key, send };
}
