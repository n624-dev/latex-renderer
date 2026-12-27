import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { afterEach, expect, it, vi } from "vitest";
import { ZipFile } from "yazl";
import { ApiKeyService } from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import { TicketService } from "@latex-renderer/ticket";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import { createInternalApp } from "../apps/internal-api/src/app.js";
import { storageDiagnosticsPreference } from "../packages/contracts/src/index.js";
import { RemoteRenderService } from "../packages/remote-mcp-core/src/index.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";
import { responseContract } from "./helpers/openapi-response.js";
import { withoutRequestId } from "./helpers/request-id.js";

const databases: RendererDatabase[] = [];
const temporary: string[] = [];
const input = { size: 12, sha256: "a".repeat(64) };
const idempotencyKey = "source-reservation-parity";
const origin = "https://renderer.example.test";
const remoteIdentity = { userId: "user", scopes: ["mcp:render"] } as const;

afterEach(async () => {
  for (const database of databases.splice(0)) database.close();
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

it("reserves matching Sources and replays overlapping ticket requests", async () => {
  const { database, tickets, key, send, beginRemote, peer } = await setup();
  database.settings.upsert(
    "maintenance_mode",
    "reject-new-jobs",
    "test",
    new Date().toISOString(),
  );
  for (const surface of ["http", "web"] as const) {
    // Hold the first request after its idempotency lookup and let the other
    // connection commit before the first attempts its reservation.
    const held = holdTicketIssue(tickets);
    const pending = send(surface);
    let response: Response, replay: Response;
    try {
      await held.waitForIssue(pending);
      response = await peer.send(surface);
    } finally {
      held.release();
      replay = await pending;
    }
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
  expect(database.sources.list()).toHaveLength(3);
});

it.each(["http", "web"] as const)(
  "keeps %s replay unavailable but accepts fresh transfers across connections",
  async (surface) => {
    const { archive, request } = await sourceFixture();
    const { send, database, peer, storageRoot, tickets } = await setup({
      maxUserStorageBytes: request.size * 3,
    });
    const reservation = await send(surface, undefined, undefined, request);
    const { sourceId } = (await reservation.json()) as { sourceId: string };
    database.sources.transition(
      sourceId,
      ["reserved"],
      "ready",
      new Date().toISOString(),
      {
        paths_json: JSON.stringify(["main.tex"]),
      },
    );
    const original = database.sources.get(sourceId);
    const expectReplayUnavailable = async () => {
      const result = await peer.send(surface, undefined, undefined, request);
      expect(result.status).toBe(409);
      await expect(result.json()).resolves.toMatchObject({
        error: { code: "SOURCE_NOT_READY" },
      });
    };
    await expectReplayUnavailable();
    const target = surface === "http" ? "web" : "http";
    const fresh = await peer.send(target, undefined, undefined, request);
    expect(fresh.status).toBe(201);
    const body = (await fresh.json()) as {
      sourceId: string;
      uploadTicket: string;
    };
    expect(body).toMatchObject({ uploadRequired: true });
    expect(body.sourceId).not.toBe(sourceId);

    // A pending reservation cannot satisfy a concurrent transfer.
    const upload = await peer.beginRemote(request);
    expect(upload.receivedBytes).toBe(0);
    expect([sourceId, body.sourceId]).not.toContain(upload.sourceId);
    const renderer = createRendererApp({
      database,
      tickets,
      storageRoot,
      maxUploadBytes: 20 * 1024 * 1024,
      minFreeStorageBytes: 1,
      artifactRetentionHours: 24,
    });
    const response = await renderer.request(
      `/api/v1/sources/${body.sourceId}/content`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${body.uploadTicket}`,
          "Content-Type": "application/zip",
          "Content-Length": String(request.size),
        },
        body: Uint8Array.from(archive),
      },
    );
    expect(response.status).toBe(204);
    expect(database.sources.get(body.sourceId)?.status).toBe("ready");
    await peer.remote.uploadSourceChunk(
      remoteIdentity,
      upload.uploadId,
      0,
      archive.toString("base64"),
    );
    await expect(
      peer.remote.finalizeSourceUpload(remoteIdentity, upload.uploadId),
    ).resolves.toMatchObject({ id: upload.sourceId, status: "ready" });
    await expectReplayUnavailable();
    expect(database.sources.get(sourceId)).toEqual({
      ...original,
      dedupe_eligible: 0,
    });
    expect(database.jobs.storageUsageForUser("user")).toBe(request.size * 3);
    expect(ticketRecords(database)).toEqual({ nonces: 2, requests: 2 });
  },
);

it.each(["http", "web"] as const)(
  "returns 410 for expired and 404 for deleted or missing Sources on %s ticket replay",
  async (surface) => {
    const { database, send } = await setup();
    const reservation = await send(surface);
    expect(reservation.status).toBe(201);
    const { sourceId } = (await reservation.json()) as { sourceId: string };
    const setStatus = database.raw.prepare(
      "UPDATE sources SET status=?,expires_at='2000-01-01T00:00:00.000Z' WHERE id=?",
    );

    for (const status of ["ready", "expired"]) {
      expect(setStatus.run(status, sourceId).changes).toBe(1);
      const replay = await send(surface);
      expect(replay.status).toBe(410);
      await expect(replay.json()).resolves.toMatchObject({
        error: { code: "IDEMPOTENT_RESOURCE_GONE" },
      });
    }

    expect(setStatus.run("deleted", sourceId).changes).toBe(1);
    const deleted = await send(surface);
    expect(deleted.status).toBe(404);
    await expect(deleted.json()).resolves.toMatchObject({
      error: { code: "SOURCE_NOT_FOUND" },
    });

    database.raw
      .prepare("DELETE FROM source_upload_nonces WHERE source_id=?")
      .run(sourceId);
    database.raw.prepare("DELETE FROM sources WHERE id=?").run(sourceId);
    const missing = await send(surface);
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toMatchObject({
      error: { code: "SOURCE_NOT_FOUND" },
    });
  },
);

it("rechecks an account quota changed during upload ticket creation on another connection", async () => {
  const maximum = 100 * 1024 ** 2;
  const { database, tickets, send, peer, beginRemote } = await setup({
    maxUserStorageBytes: 2 * maximum,
  });
  const held = holdTicketIssue(tickets);
  const pending = send("http");
  try {
    await held.waitForIssue(pending);
    peer.database.settings.setUserLimit(
      "user",
      "max_user_storage_bytes",
      maximum,
      false,
    );
    peer.database.sources.insertReserved({
      id: "source_existing",
      ownerUserId: "user",
      size: maximum,
      sha256: "e".repeat(64),
      storageKey: "sources/source_existing/source.zip",
      timestamp: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    });
  } finally {
    held.release();
  }
  for (const response of [await pending, await send("web")]) {
    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: "USER_STORAGE_QUOTA",
        details: { storageQuota: { maximum, used: maximum } },
      },
    });
  }
  await expect(beginRemote()).rejects.toMatchObject({
    code: "USER_STORAGE_QUOTA",
  });
  expect(ticketRecords(database)).toEqual({ nonces: 0, requests: 0 });
  expect(database.jobs.storageUsageForUser("user")).toBe(maximum);
  peer.database.settings.setUserLimit(
    "user",
    "max_user_storage_bytes",
    undefined,
    false,
  );
  expect((await send("http")).status).toBe(201);
});

it("shares the last reservation bytes with in-flight HTTP API and Web requests", async () => {
  const { database, tickets, send, beginRemote, peer } = await setup({
    maxUserStorageBytes: input.size,
  });
  const http = holdTicketIssue(tickets);
  const web = holdTicketIssue(peer.tickets);
  const httpRequest = send("http", undefined, storageDiagnosticsPreference);
  const webRequest = peer.send("web", undefined, storageDiagnosticsPreference);
  let responses: Response[];
  try {
    await Promise.all([
      http.waitForIssue(httpRequest),
      web.waitForIssue(webRequest),
    ]);
    const opening = beginRemote();
    const reserved = peer.database.sources.list();
    await expect(opening).resolves.toMatchObject({ receivedBytes: 0 });
    expect(reserved).toMatchObject([{ status: "reserved", size: input.size }]);
  } finally {
    http.release();
    web.release();
    responses = await Promise.all([httpRequest, webRequest]);
  }
  const checkGateway = responseContract("gateway");
  const operation = "POST /api/v1/source-tickets";
  const httpResponse = responses[0];
  if (!httpResponse) throw new Error("Missing HTTP response");
  await checkGateway(operation, httpResponse, 429);
  const legacyResponse = await send("http");
  const legacy = await checkGateway(operation, legacyResponse, 429);
  const legacyWeb = await send("web");
  expect(legacyWeb.status).toBe(429);
  expect(withoutRequestId(await legacyWeb.json())).toEqual(
    withoutRequestId(legacy),
  );
  expect(legacy).toHaveProperty("error.details.storageQuota", {
    requestedBytes: 12,
    used: 12,
    maximum: 12,
    visible: {
      sourceBytes: 12,
      outputBytes: 0,
      legacyJobSourceBytes: 0,
      reservedOutputBytes: 0,
      previewReservationBytes: 0,
      draftCacheBytes: 0,
    },
  });
  for (const response of responses) {
    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: "USER_STORAGE_QUOTA",
        message: "User storage quota is exhausted",
        details: {
          storageQuota: {
            requestedBytes: 12,
            used: 12,
            maximum: 12,
            visible: {
              sourceBytes: 12,
              outputBytes: 0,
              legacyJobSourceBytes: 0,
              jobMetadataBytes: 0,
              reservedOutputBytes: 0,
              previewReservationBytes: 0,
              draftCacheBytes: 0,
            },
          },
          storageUsage: expect.stringContaining(
            "Quota usage is 12 of 12 bytes",
          ) as unknown,
          storageGuidance: expect.stringContaining(
            "Waiting alone will not free Source archives",
          ) as unknown,
        },
      },
    });
  }
  for (const surface of ["http", "web"] as const) {
    const response = await send(surface, "ja");
    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: "USER_STORAGE_QUOTA",
        message: "ユーザーの保存容量を使い切りました。",
        details: {
          storageUsage: expect.stringContaining(
            "ソースアーカイブ 12",
          ) as unknown,
          storageGuidance: expect.stringContaining(
            "不要になった結果だけを削除",
          ) as unknown,
        },
      },
    });
  }
  expect(database.sources.list()).toHaveLength(1);
  expect(database.jobs.storageUsageForUser("user")).toBe(input.size);
  expect(ticketRecords(database)).toEqual({ nonces: 0, requests: 0 });
  await expect(peer.beginRemote()).rejects.toMatchObject({
    code: "USER_STORAGE_QUOTA",
    status: 429,
    message: "User storage quota is exhausted",
    details: {
      requestedBytes: 12,
      used: 12,
      maximum: 12,
      visible: { sourceBytes: 12 },
    },
  });
});

async function sourceFixture() {
  const zip = new ZipFile();
  zip.addBuffer(Buffer.from("% Source reservation fixture\n"), "main.tex");
  zip.end();
  const archive = await buffer(zip.outputStream);
  const request = {
    size: archive.length,
    sha256: createHash("sha256").update(archive).digest("hex"),
  };
  return { archive, request };
}

it("replays Remote MCP chunk and finalize requests by upload ID across connections", async () => {
  const { archive, request } = await sourceFixture();
  const { database, remote, beginRemote, peer, storageRoot } = await setup({
    maxUserStorageBytes: request.size,
  });
  const upload = await beginRemote(request);
  const chunk = [
    remoteIdentity,
    upload.uploadId,
    0,
    archive.toString("base64"),
  ] as const;
  const [written, overlapping] = await Promise.allSettled([
    remote.uploadSourceChunk(...chunk),
    peer.remote.uploadSourceChunk(...chunk),
  ]);
  const progress = { ...upload, receivedBytes: request.size };
  expect(written).toEqual({ status: "fulfilled", value: progress });
  expect(overlapping).toMatchObject({
    status: "rejected",
    reason: { code: "SOURCE_UPLOAD_CONCURRENT", status: 409 },
  });
  await expect(peer.remote.uploadSourceChunk(...chunk)).resolves.toEqual(
    progress,
  );
  const finalize = (service: RemoteRenderService) =>
    service.finalizeSourceUpload(remoteIdentity, upload.uploadId);
  const source = await finalize(peer.remote);
  expect(source).toMatchObject({
    ...request,
    id: upload.sourceId,
    status: "ready",
  });
  await expect(finalize(remote)).resolves.toEqual(source);
  await rm(join(storageRoot, "sources", source.id, "source.zip"));
  const unavailable = { code: "SOURCE_NOT_READY", status: 409 };
  await expect(finalize(peer.remote)).rejects.toMatchObject(unavailable);
  await expect(remote.uploadSourceChunk(...chunk)).rejects.toMatchObject(
    unavailable,
  );
  expect(() =>
    remote.sourceUploadStatus(remoteIdentity, upload.uploadId),
  ).toThrow(expect.objectContaining(unavailable));
  expect(database.sources.list()).toHaveLength(1);
  expect(database.jobs.storageUsageForUser("user")).toBe(request.size);
  expect(ticketRecords(database)).toEqual({ nonces: 0, requests: 0 });
});

it("checks disk at reservation time only for Web", async () => {
  const { database, send, beginRemote } = await setup({ freeBytes: 0 });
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
    const { database, send, beginRemote, peer } = await setup({
      maxUserStorageBytes: input.size,
    });
    database.raw
      .exec(`CREATE TRIGGER fail_source_audit BEFORE INSERT ON audit_logs
    WHEN NEW.action='source.reserved' BEGIN SELECT RAISE(ABORT, 'test audit failure'); END`);
    if (surface === "remote")
      await expect(beginRemote()).rejects.toThrow("test audit failure");
    else expect((await send(surface)).status).toBe(500);
    expect(peer.database.sources.list()).toHaveLength(0);
    expect(peer.database.jobs.storageUsageForUser("user")).toBe(0);
    expect(ticketRecords(peer.database)).toEqual({ nonces: 0, requests: 0 });
    database.raw.exec("DROP TRIGGER fail_source_audit");
    if (surface === "remote")
      await expect(peer.beginRemote()).resolves.toMatchObject({
        receivedBytes: 0,
      });
    else expect((await peer.send(surface)).status).toBe(201);
    expect(database.sources.list()).toHaveLength(1);
    expect(database.jobs.storageUsageForUser("user")).toBe(input.size);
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

function holdTicketIssue(tickets: TicketService) {
  let signalIssue!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => {
    signalIssue = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const issue = tickets.issueSourceUpload.bind(tickets);
  vi.spyOn(tickets, "issueSourceUpload").mockImplementationOnce(
    async (...args) => {
      signalIssue();
      await released;
      return issue(...args);
    },
  );
  return {
    waitForIssue: (response: Response | Promise<Response>) =>
      expect(Promise.race([reached, response])).resolves.toBeUndefined(),
    release,
  };
}

async function setup({
  freeBytes = 1,
  maxUserStorageBytes = 3 * input.size,
} = {}) {
  const storageRoot = await mkdtemp(
    join(tmpdir(), "source-reservation-parity-"),
  );
  temporary.push(storageRoot);
  const path = join(storageRoot, "reservations.sqlite");
  const database = new RendererDatabase(path);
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
  const key = apiKeyService(database).create("render");
  database.apiKeys.insert({
    ...key,
    serviceAccountId: "service",
    name: "Render",
    scopes: ["render:create"],
    createdAt: timestamp,
    createdBy: "test",
  });
  const peerDatabase = new RendererDatabase(path);
  databases.push(peerDatabase);
  return {
    ...connect(database, key, storageRoot, freeBytes, maxUserStorageBytes),
    key,
    storageRoot,
    peer: connect(
      peerDatabase,
      key,
      storageRoot,
      freeBytes,
      maxUserStorageBytes,
    ),
  };
}

function apiKeyService(database: RendererDatabase) {
  return new ApiKeyService(
    database,
    new Map([["v1", Buffer.alloc(32, 1)]]),
    "v1",
  );
}

function connect(
  database: RendererDatabase,
  key: { id: string; token: string },
  storageRoot: string,
  freeBytes: number,
  maxUserStorageBytes: number,
) {
  const tickets = new TicketService(
    database,
    "latex-renderer",
    "latex-render",
    { kid: "v1", secret: Buffer.alloc(32, 2) },
    [],
  );
  const deps = {
    database,
    apiKeys: apiKeyService(database),
    tickets,
    rendererPublicUrl: origin,
    rendererVersion: "test",
    maxOutputBytes: 1,
    maxQueueLength: 20,
    maxUserStorageBytes,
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
  const beginRemote = ({ size, sha256 } = input) =>
    remote.beginSourceUpload(remoteIdentity, size, sha256);
  const send = (
    surface: "http" | "web",
    language?: string,
    prefer?: string,
    source = input,
  ) => {
    const options = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
        ...(language ? { "Accept-Language": language } : {}),
        ...(prefer ? { Prefer: prefer } : {}),
      },
    };
    return surface === "http"
      ? http.request("/internal/v1/source-tickets", {
          ...options,
          headers: { ...options.headers, Authorization: `Bearer ${key.token}` },
          body: JSON.stringify(source),
        })
      : web.request("/admin/api/v1/jobs/source-tickets", {
          ...options,
          headers: {
            ...options.headers,
            "Cf-Access-Jwt-Assertion": "fixture",
            "X-CSRF-Token": "1",
          },
          body: JSON.stringify({ apiKeyId: key.id, ...source }),
        });
  };
  return { database, tickets, send, beginRemote, remote };
}
