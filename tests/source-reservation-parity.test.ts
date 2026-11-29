import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ApiKeyService } from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import { TicketService } from "@latex-renderer/ticket";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { createInternalApp } from "../apps/internal-api/src/app.js";
import { RemoteRenderService } from "../packages/remote-mcp-core/src/index.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";

const databases: RendererDatabase[] = [];
const temporary: string[] = [];
const input = { size: 12, sha256: "a".repeat(64) };
const idempotencyKey = "source-reservation-parity";
const origin = "https://renderer.example.test";

afterEach(async () => {
  for (const database of databases.splice(0)) database.close();
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

it("reserves matching Sources through HTTP API, Web, and Remote MCP", async () => {
  const { database, tickets, key, send, beginRemote } = await setup();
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
    expectReservation(database, sourceId, {
      status: "reserved",
      actor_type: surface === "http" ? "service_account" : "user",
      actor_id: surface === "http" ? "service" : "user",
    });
    const replay = await send(surface);
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as { uploadTicket: string };
    expect(replayBody).toMatchObject(responseFields);
    await expect(
      tickets.verifySourceUpload(replayBody.uploadTicket, sourceId),
    ).resolves.toMatchObject({ nonce: claims.nonce });
  }
  const { sourceId, ...progress } = await beginRemote();
  expect(progress).toMatchObject({
    uploadId: sourceId,
    expectedBytes: input.size,
    receivedBytes: 0,
    expiresAt: database.sources.get(sourceId)?.expires_at,
  });
  expectReservation(database, sourceId, {
    status: "uploading",
    actor_type: "oauth",
    actor_id: "user",
  });
  expect(database.sources.get(sourceId)).toMatchObject({
    upload_received_bytes: 0,
    upload_lease_owner: null,
    upload_lease_expires_at: null,
  });
  expect(ticketRecords(database)).toEqual({ nonces: 2, requests: 2 });
  expect(database.jobs.storageUsageForUser("user")).toBe(3 * input.size);
  const http = await send("http", "source-quota-parity");
  const web = await send("web", "source-quota-parity");
  expect([http.status, web.status]).toEqual([429, 429]);
  const httpError: unknown = await http.json();
  expect(httpError).toMatchObject({ error: { code: "USER_STORAGE_QUOTA" } });
  await expect(web.json()).resolves.toEqual(httpError);
  await expect(beginRemote()).rejects.toMatchObject({
    code: "USER_STORAGE_QUOTA",
    status: 429,
  });
  expect(database.sources.list()).toHaveLength(3);
});

it("checks disk at reservation time only for Web", async () => {
  const { database, send, beginRemote } = await setup(0);
  const web = await send("web");
  expect(web.status).toBe(503);
  await expect(web.json()).resolves.toMatchObject({
    error: { code: "STORAGE_PRESSURE" },
  });
  expect(database.sources.list()).toHaveLength(0);
  expect((await send("http")).status).toBe(201);
  await expect(beginRemote()).resolves.toMatchObject({ receivedBytes: 0 });
});

it("rejects Source reservations on all three surfaces in read-only maintenance", async () => {
  const { database, send, beginRemote } = await setup();
  database.settings.upsert(
    "maintenance_mode",
    "read-only",
    "test",
    new Date().toISOString(),
  );
  for (const surface of ["http", "web"] as const) {
    const response = await send(surface);
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "MAINTENANCE" },
    });
  }
  await expect(beginRemote()).rejects.toMatchObject({
    code: "MAINTENANCE",
    status: 503,
  });
  expect(database.sources.list()).toHaveLength(0);
});

it.each(["http", "web", "remote"] as const)(
  "rolls back the entire %s reservation on audit failure and permits retry",
  async (surface) => {
    const { database, send, beginRemote } = await setup();
    database.raw
      .exec(`CREATE TRIGGER fail_source_audit BEFORE INSERT ON audit_logs
    WHEN NEW.action='source.reserved' BEGIN SELECT RAISE(ABORT, 'test audit failure'); END`);
    if (surface === "remote")
      await expect(beginRemote()).rejects.toThrow("test audit failure");
    else expect((await send(surface)).status).toBe(500);
    expect(database.sources.list()).toHaveLength(0);
    expect(ticketRecords(database)).toEqual({ nonces: 0, requests: 0 });
    database.raw.exec("DROP TRIGGER fail_source_audit");
    if (surface === "remote")
      await expect(beginRemote()).resolves.toMatchObject({ receivedBytes: 0 });
    else expect((await send(surface)).status).toBe(201);
  },
);

it("cleans up Remote MCP files and reservation when activation fails", async () => {
  const { database, storageRoot, beginRemote } = await setup();
  database.raw.exec(`
    CREATE TRIGGER fail_source_activation BEFORE UPDATE OF status ON sources
    WHEN NEW.status='uploading' BEGIN SELECT RAISE(ABORT, 'test activation failure'); END
  `);
  await expect(beginRemote()).rejects.toThrow("test activation failure");
  expect(database.sources.list()).toHaveLength(0);
  expect(database.jobs.storageUsageForUser("user")).toBe(0);
  await expect(readdir(join(storageRoot, "sources"))).resolves.toEqual([]);

  database.raw.exec("DROP TRIGGER fail_source_activation");
  const { sourceId } = await beginRemote();
  expect(
    (await readdir(join(storageRoot, "sources", sourceId))).sort(),
  ).toEqual([".chunks", "source.zip"]);
});

function expectReservation(
  database: RendererDatabase,
  sourceId: string,
  {
    status,
    ...actor
  }: {
    status: "reserved" | "uploading";
    actor_type: string;
    actor_id: string;
  },
) {
  expect(database.sources.get(sourceId)).toMatchObject({
    ...input,
    status,
    owner_user_id: "user",
    storage_key: `sources/${sourceId}/source.zip`,
    dedupe_eligible: status === "reserved" ? 1 : 0,
    purpose: "user",
  });
  expect(
    database.raw
      .prepare(
        "SELECT actor_type, actor_id, result, metadata_json FROM audit_logs WHERE action='source.reserved' AND target_id=?",
      )
      .get(sourceId),
  ).toEqual({
    ...actor,
    result: "success",
    metadata_json: JSON.stringify(input),
  });
}

function ticketRecords(database: RendererDatabase) {
  return database.raw
    .prepare(
      `SELECT (SELECT COUNT(*) FROM source_upload_nonces) AS nonces,
                     (SELECT COUNT(*) FROM idempotency_records) AS requests`,
    )
    .get();
}

async function setup(freeBytes = 1) {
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
  const storageRoot = await mkdtemp(
    join(tmpdir(), "source-reservation-parity-"),
  );
  temporary.push(storageRoot);
  const deps = {
    database,
    apiKeys,
    tickets,
    rendererPublicUrl: origin,
    rendererVersion: "test",
    maxOutputBytes: 1,
    maxQueueLength: 20,
    maxUserStorageBytes: 3 * input.size,
    storageRoot,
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
  const remote = new RemoteRenderService(
    database,
    storageRoot,
    deps.rendererVersion,
    origin,
    deps.maxQueueLength,
    deps.maxUserStorageBytes,
    undefined,
    undefined,
    undefined,
    undefined,
    deps,
  );
  const beginRemote = () =>
    remote.beginSourceUpload(
      { userId: "user", scopes: ["mcp:render"] },
      input.size,
      input.sha256,
    );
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
  return { database, tickets, key, storageRoot, send, beginRemote };
}
