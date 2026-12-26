import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiKeyService, type AccessJwtVerifier } from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import { TicketService } from "@latex-renderer/ticket";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import { createRendererHttpServer } from "../apps/renderer-api/src/http-server.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";
import { expectNoOpenFiles } from "./helpers/open-files.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const jobId = `job_${"a".repeat(32)}`;
// Larger than one file read, so delivery takes more than a single chunk.
const pdf = Buffer.concat([
  Buffer.from("%PDF-1.7\n"),
  Buffer.alloc(256 * 1024, 7),
]);
const log = Buffer.alloc(96 * 1024, "l");
const preview = Buffer.alloc(80 * 1024, 3);
const comparedHeaders = [
  "content-type",
  "content-length",
  "content-digest",
  "repr-digest",
  "content-range",
  "content-disposition",
  "x-artifact-sha256",
  "etag",
  "accept-ranges",
  "cache-control",
  "x-content-type-options",
];

describe("metadata-only artifact requests", () => {
  it.each([
    ["artifact", `/api/v1/jobs/${jobId}/artifacts/result.pdf`, pdf],
    ["log", `/api/v1/jobs/${jobId}/artifacts/compile.log`, log],
    ["preview", `/api/v1/jobs/${jobId}/previews/page-1.png`, preview],
  ])(
    "answers a Renderer %s HEAD with the GET headers, no lease and no open file",
    async (_kind, path, bytes) => {
      const f = await fixture();
      const headers = { Authorization: `Bearer ${await f.ticket()}` };
      const head = await f.renderer.request(path, { method: "HEAD", headers });
      expect(head.status).toBe(200);
      expect(head.body).toBeNull();
      expect(leases(f)).toBe(0);
      await expectNoOpenFiles(f.root);
      const get = await f.renderer.request(path, { headers });
      expect(get.status).toBe(200);
      expect(leases(f)).toBe(1);
      expect(metadata(head)).toEqual(metadata(get));
      expect(head.headers.get("content-length")).toBe(String(bytes.length));
      expect(head.headers.get("x-artifact-sha256")).toBe(sha256(bytes));
      expect(Buffer.from(await get.arrayBuffer())).toEqual(bytes);
      await vi.waitFor(() => expect(leases(f)).toBe(0));
    },
  );

  it("keeps Renderer authorization and availability checks for HEAD", async () => {
    const f = await fixture();
    const path = `/api/v1/jobs/${jobId}/artifacts/result.pdf`;
    const headers = { Authorization: `Bearer ${await f.ticket()}` };
    for (const method of ["GET", "HEAD"]) {
      expect((await f.renderer.request(path, { method })).status).toBe(401);
      expect(
        (
          await f.renderer.request(
            `/api/v1/jobs/${jobId}/artifacts/missing.pdf`,
            { method, headers },
          )
        ).status,
      ).toBe(404);
    }
    expire(f);
    for (const method of ["GET", "HEAD"])
      expect((await f.renderer.request(path, { method, headers })).status).toBe(
        404,
      );
    expect(leases(f)).toBe(0);
    await expectNoOpenFiles(f.root);
  });

  it("serves a Renderer HEAD over HTTP without delaying Job cleanup", async () => {
    const f = await fixture();
    const server = createRendererHttpServer(f.renderer.fetch);
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address !== "string");
    const client = request(
      `http://127.0.0.1:${address.port}/api/v1/jobs/${jobId}/artifacts/result.pdf`,
      {
        method: "HEAD",
        headers: { Authorization: `Bearer ${await f.ticket()}` },
        signal: AbortSignal.timeout(10_000),
      },
    );
    client.end();
    const [response] = (await once(client, "response")) as [
      import("node:http").IncomingMessage,
    ];
    let received = 0;
    response.on("data", (chunk: Buffer) => (received += chunk.length));
    await once(response, "end");
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-length"]).toBe(String(pdf.length));
    expect(response.headers["content-type"]).toBe("application/pdf");
    expect(response.headers["x-artifact-sha256"]).toBe(sha256(pdf));
    expect(received).toBe(0);
    expect(leases(f)).toBe(0);
    expect(
      f.database.artifacts.hasActiveTransfers(jobId, new Date().toISOString()),
    ).toBe(false);
    await expectNoOpenFiles(f.root);
  });

  it.each([
    ["Admin artifact", `/admin/api/v1/jobs/${jobId}/artifacts/result.pdf`, {}],
    [
      "Admin inline artifact",
      `/admin/api/v1/jobs/${jobId}/artifacts/result.pdf?disposition=inline`,
      {},
    ],
    ["Admin preview", `/admin/api/v1/jobs/${jobId}/previews/page-1.png`, {}],
    ["App artifact", `/app/api/v1/jobs/${jobId}/artifacts/result.pdf`, {}],
    ["App log", `/app/api/v1/jobs/${jobId}/artifacts/compile.log`, {}],
    [
      "App artifact range",
      `/app/api/v1/jobs/${jobId}/artifacts/result.pdf`,
      { Range: "bytes=0-70000" },
    ],
    [
      "App pinned artifact",
      `/app/api/v1/jobs/${jobId}/artifacts/result.pdf?sha256=${sha256(pdf)}`,
      {},
    ],
    ["App preview", `/app/api/v1/jobs/${jobId}/previews/page-1.png`, {}],
    [
      "App pinned preview",
      `/app/api/v1/jobs/${jobId}/previews/page-1.png?sha256=${sha256(preview)}`,
      {},
    ],
  ])(
    "answers an %s HEAD with the GET headers, no lease and no open file",
    async (_kind, path, extra) => {
      const f = await fixture();
      const headers = { ...f.headers, ...extra };
      const head = await f.admin.request(path, { method: "HEAD", headers });
      expect([200, 206]).toContain(head.status);
      expect(head.body).toBeNull();
      expect(leases(f)).toBe(0);
      await expectNoOpenFiles(f.root);
      const get = await f.admin.request(path, { headers });
      expect(leases(f)).toBe(1);
      expect(head.status).toBe(get.status);
      expect(metadata(head)).toEqual(metadata(get));
      const body = Buffer.from(await get.arrayBuffer());
      expect(head.headers.get("content-length")).toBe(String(body.length));
      await vi.waitFor(() => expect(leases(f)).toBe(0));
    },
  );

  it.each([
    ["Admin", `/admin/api/v1/jobs/${jobId}/archive`],
    ["App", `/app/api/v1/jobs/${jobId}/archive`],
  ])(
    "answers an %s archive HEAD with the GET headers, no lease and no open file",
    async (_kind, path) => {
      const f = await fixture();
      const head = await f.admin.request(path, {
        method: "HEAD",
        headers: f.headers,
      });
      expect(head.status).toBe(200);
      expect(head.body).toBeNull();
      expect(leases(f)).toBe(0);
      await expectNoOpenFiles(f.root);
      const get = await f.admin.request(path, { headers: f.headers });
      expect(get.status).toBe(200);
      expect(leases(f)).toBe(3);
      expect(metadata(head)).toEqual(metadata(get));
      expect(head.headers.get("content-type")).toBe("application/zip");
      expect(head.headers.get("content-disposition")).toBe(
        `attachment; filename="${jobId}-artifacts.zip"`,
      );
      const archive = Buffer.from(await get.arrayBuffer());
      expect(archive.subarray(0, 4).toString("hex")).toBe("504b0304");
      await vi.waitFor(() => expect(leases(f)).toBe(0));
      await expectNoOpenFiles(f.root);
    },
  );

  it.each([
    [
      "Admin artifact",
      `/admin/api/v1/jobs/${jobId}/artifacts/result.pdf`,
      "admin.artifact.downloaded",
      { relativePath: "result.pdf", size: pdf.length, sha256: sha256(pdf) },
    ],
    [
      "Admin inline artifact",
      `/admin/api/v1/jobs/${jobId}/artifacts/result.pdf?disposition=inline`,
      "admin.artifact.viewed",
      { relativePath: "result.pdf", size: pdf.length, sha256: sha256(pdf) },
    ],
    [
      "App log",
      `/app/api/v1/jobs/${jobId}/artifacts/compile.log`,
      "admin.artifact.downloaded",
      { relativePath: "compile.log", size: log.length, sha256: sha256(log) },
    ],
    [
      "Admin archive",
      `/admin/api/v1/jobs/${jobId}/archive`,
      "admin.artifacts.archive_downloaded",
      { count: 3, size: pdf.length + log.length + preview.length },
    ],
    [
      "App archive",
      `/app/api/v1/jobs/${jobId}/archive`,
      "admin.artifacts.archive_downloaded",
      { count: 3, size: pdf.length + log.length + preview.length },
    ],
  ])(
    "records the method on the audit entry of an %s HEAD and keeps the GET entry as is",
    async (_kind, path, action, expected) => {
      const f = await fixture();
      const get = await f.admin.request(path, { headers: f.headers });
      expect(get.status).toBe(200);
      await get.arrayBuffer();
      expect(auditMetadata(f, action)).toEqual([expected]);
      const head = await f.admin.request(path, {
        method: "HEAD",
        headers: f.headers,
      });
      expect(head.status).toBe(200);
      expect(auditMetadata(f, action)).toEqual([
        expected,
        { ...expected, method: "HEAD" },
      ]);
      await vi.waitFor(() => expect(leases(f)).toBe(0));
    },
  );

  it("keeps Admin and App authorization and retention checks for HEAD", async () => {
    const f = await fixture();
    const paths = [
      `/admin/api/v1/jobs/${jobId}/artifacts/result.pdf`,
      `/admin/api/v1/jobs/${jobId}/archive`,
      `/app/api/v1/jobs/${jobId}/artifacts/result.pdf`,
      `/app/api/v1/jobs/${jobId}/archive`,
    ];
    for (const method of ["GET", "HEAD"]) {
      for (const path of paths)
        expect((await f.admin.request(path, { method })).status).toBe(401);
      expect(
        (
          await f.admin.request(
            `/app/api/v1/jobs/${jobId}/artifacts/result.pdf?sha256=${"0".repeat(64)}`,
            { method, headers: f.headers },
          )
        ).status,
      ).toBe(409);
      expect(
        (
          await f.admin.request(
            `/app/api/v1/jobs/${jobId}/artifacts/result.pdf`,
            { method, headers: { ...f.headers, Range: "bytes=999999999-" } },
          )
        ).status,
      ).toBe(416);
      expect(
        (
          await f.admin.request(
            `/admin/api/v1/jobs/${jobId}/artifacts/missing.pdf`,
            { method, headers: f.headers },
          )
        ).status,
      ).toBe(404);
    }
    expire(f);
    for (const path of paths) {
      const get = await f.admin.request(path, { headers: f.headers });
      const head = await f.admin.request(path, {
        method: "HEAD",
        headers: f.headers,
      });
      expect(get.status).toBe(410);
      expect(head.status).toBe(410);
    }
    expect(leases(f)).toBe(0);
    await expectNoOpenFiles(f.root);
  });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "artifact-head-"));
  const database = new RendererDatabase(":memory:");
  cleanups.push(async () => {
    database.close();
    await rm(root, { recursive: true, force: true });
  });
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
      `INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at)
       VALUES ('sa_web','user_owner','Web','generic','active',1,?,?)`,
    )
    .run(now, now);
  database.raw
    .prepare(
      `INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
       VALUES ('key_web','sa_web','Browser','lrk_public','hash','v1','["render:create"]',?,'test')`,
    )
    .run(now);
  database.raw
    .prepare(
      `INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,completed_at)
       VALUES (?,'user_owner','sa_web','key_web','succeeded','test',1,?,?,?,?)`,
    )
    .run(jobId, "0".repeat(64), now, now, now);
  for (const [id, type, relativePath, bytes] of [
    ["artifact_pdf", "pdf", "result.pdf", pdf],
    ["artifact_log", "log", "compile.log", log],
    ["artifact_preview", "preview", "previews/page-1.png", preview],
  ] as const) {
    const path = join(root, "jobs", jobId, "output", relativePath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
    database.artifacts.insert({
      id,
      job_id: jobId,
      type,
      relative_path: relativePath,
      size: bytes.length,
      sha256: sha256(bytes),
      created_at: now,
    });
  }
  const tickets = new TicketService(
    database,
    "latex-renderer",
    "latex-render",
    { kid: "v1", secret: Buffer.alloc(32, 9) },
    [],
  );
  const access = {
    verify: () =>
      Promise.resolve({ subject: "subject", payload: { sub: "subject" } }),
  } as unknown as AccessJwtVerifier;
  const admin = createAdminApp({
    database,
    apiKeys: new ApiKeyService(
      database,
      new Map([["v1", Buffer.alloc(32, 1)]]),
      "v1",
    ),
    browserAuth: legacyTestBrowserAuth(database, access),
    deploymentMode: "cloudflare",
    publicOrigin: "https://latex.example.com",
    allowedOrigins: new Set(),
    writeEnabled: true,
    storageRoot: root,
    environmentRoot: join(root, "environment"),
    rendererVersion: "test",
    maxOutputBytes: 1,
    maxQueueLength: 20,
    maxUserStorageBytes: 1_000_000,
    minFreeStorageBytes: 1,
    activeTicketKid: "v1",
    verificationTicketKids: [],
    artifactRetentionHours: 24,
    renderTickets: { tickets, rendererPublicUrl: "https://latex.example.com" },
  });
  const renderer = createRendererApp({
    database,
    tickets,
    storageRoot: root,
    minFreeStorageBytes: 1,
    maxUploadBytes: 1_000_000,
    artifactRetentionHours: 24,
  });
  return {
    root,
    database,
    admin,
    renderer,
    headers: { "Cf-Access-Jwt-Assertion": "test" },
    ticket: () =>
      tickets.issueJob(
        {
          jobId,
          userId: "user_owner",
          serviceAccountId: "sa_web",
          apiKeyId: "key_web",
          userSecurityVersion: 1,
          serviceAccountSecurityVersion: 1,
        },
        "render:create",
      ),
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

function leases(f: Fixture): number {
  return (
    f.database.raw
      .prepare("SELECT COUNT(*) AS n FROM artifact_download_leases")
      .get() as { n: number }
  ).n;
}

/** Metadata of the audit entries recorded for an action, oldest first. */
function auditMetadata(f: Fixture, action: string): unknown[] {
  return (
    f.database.raw
      .prepare(
        "SELECT metadata_json FROM audit_logs WHERE action=? ORDER BY rowid",
      )
      .all(action) as Array<{ metadata_json: string }>
  ).map((row) => JSON.parse(row.metadata_json) as unknown);
}

/** Move the Job and its artifacts past the retention period. */
function expire(f: Fixture): void {
  const past = new Date(Date.now() - 48 * 3_600_000).toISOString();
  f.database.raw
    .prepare("UPDATE jobs SET created_at=?,updated_at=?,completed_at=?")
    .run(past, past, past);
  f.database.raw.prepare("UPDATE artifacts SET created_at=?").run(past);
}

function metadata(response: Response): Record<string, string | null> {
  return Object.fromEntries(
    comparedHeaders.map((name) => [name, response.headers.get(name)]),
  );
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
