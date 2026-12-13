import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ApiKeyService, type AccessJwtVerifier } from "@latex-renderer/auth";
import { ProjectOperations, RendererDatabase } from "@latex-renderer/database";
import { TicketService } from "@latex-renderer/ticket";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { createInternalApp } from "../apps/internal-api/src/app.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";
import { expectNoOpenFiles } from "./helpers/open-files.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const sourceId = `source_${"b".repeat(32)}`;
// Larger than one file read, so delivery takes more than a single chunk.
const archive = Buffer.concat([
  Buffer.from("PK\u0003\u0004"),
  Buffer.alloc(300 * 1024, 5),
]);
const archiveSha256 = createHash("sha256").update(archive).digest("hex");

describe("saved Source ZIP requests", () => {
  it.each([
    ["App", "app"],
    ["internal", "internal"],
  ] as const)(
    "answers an %s HEAD with 405 and Allow: GET without opening the archive",
    async (_kind, surface) => {
      const f = await fixture();
      const { request, path } = f[surface];
      const head = await request(path, { method: "HEAD" });
      expect(head.body).toBeNull();
      await expectNoOpenFiles(f.root);
      expect(head.status).toBe(405);
      expect(head.headers.get("allow")).toBe("GET");
      expect(head.headers.get("content-length")).toBeNull();
      expect(head.headers.get("etag")).toBeNull();
    },
  );

  it.each([
    ["App", "app"],
    ["internal", "internal"],
  ] as const)(
    "answers an %s HEAD the same way when the archive is not on disk",
    async (_kind, surface) => {
      const f = await fixture();
      const { request, path } = f[surface];
      await rm(f.archivePath);
      expect((await request(path)).status).toBe(410);
      const head = await request(path, { method: "HEAD" });
      expect(head.status).toBe(405);
      expect(head.headers.get("allow")).toBe("GET");
    },
  );

  it.each([
    ["App", "app"],
    ["internal", "internal"],
  ] as const)(
    "keeps the %s GET response and closes the archive after delivery",
    async (_kind, surface) => {
      const f = await fixture();
      const { request, path } = f[surface];
      const get = await request(path);
      expect(get.status).toBe(200);
      expect(get.headers.get("allow")).toBeNull();
      expect(get.headers.get("content-type")).toBe("application/zip");
      expect(get.headers.get("content-length")).toBe(String(archive.length));
      expect(get.headers.get("x-source-zip-size")).toBe(String(archive.length));
      expect(get.headers.get("content-disposition")).toBe(
        `attachment; filename="${f.revisionId}.zip"`,
      );
      expect(get.headers.get("etag")).toBe(`"${archiveSha256}"`);
      expect(Buffer.from(await get.arrayBuffer())).toEqual(archive);
      await expectNoOpenFiles(f.root);
    },
  );

  it.each([
    ["App", "app"],
    ["internal", "internal"],
  ] as const)(
    "requires %s credentials for GET and HEAD alike",
    async (_kind, surface) => {
      const f = await fixture();
      const { app, path } = f[surface];
      for (const method of ["GET", "HEAD"])
        expect((await app.request(path, { method })).status).toBe(401);
      await expectNoOpenFiles(f.root);
    },
  );
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "source-zip-head-"));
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
  const apiKeys = new ApiKeyService(
    database,
    new Map([["v1", Buffer.alloc(32, 1)]]),
    "v1",
  );
  const key = apiKeys.create("render");
  database.serviceAccounts.insert({
    id: "sa_reader",
    ownerUserId: "user_owner",
    name: "Reader",
    clientType: "generic",
    timestamp: now,
  });
  database.apiKeys.insert({
    id: key.id,
    serviceAccountId: "sa_reader",
    name: "Reader",
    prefix: key.prefix,
    kind: key.kind,
    secretHash: key.secretHash,
    pepperId: key.pepperId,
    scopes: ["render:project:read"],
    createdAt: now,
    createdBy: "test",
  });
  const storageKey = `sources/${sourceId}/source.zip`;
  const archivePath = join(root, storageKey);
  await mkdir(dirname(archivePath), { recursive: true });
  await writeFile(archivePath, archive);
  database.sources.insertReserved({
    id: sourceId,
    ownerUserId: "user_owner",
    size: archive.length,
    sha256: archiveSha256,
    storageKey,
    timestamp: now,
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  database.raw
    .prepare(
      "UPDATE sources SET status='ready',paths_json='[\"main.tex\"]' WHERE id=?",
    )
    .run(sourceId);
  const projects = new ProjectOperations(database);
  const owner = { type: "user", id: "user_owner", userId: "user_owner" };
  const project = projects.create(owner, "Saved Source");
  const revision = projects.attachRevision(owner, {
    projectId: project.id,
    sourceId,
    entrypoint: "main.tex",
    displayName: "Saved",
    originalFilename: "source.zip",
    outputs: ["pdf"],
  });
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
    apiKeys,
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
  const internal = createInternalApp({
    database,
    apiKeys,
    tickets,
    rendererPublicUrl: "https://latex.example.com",
    rendererVersion: "test",
    storageRoot: root,
    maxOutputBytes: 1,
    maxQueueLength: 20,
    maxUserStorageBytes: 1_000_000,
    minFreeStorageBytes: 1,
  });
  const suffix = `/projects/${project.id}/revisions/${revision.id}/source.zip`;
  const surface = (
    app: { request: (typeof admin)["request"] },
    path: string,
    headers: Record<string, string>,
  ) => ({
    app,
    path,
    request: (target: string, init: { method?: string } = {}) =>
      app.request(target, { ...init, headers }),
  });
  return {
    root,
    archivePath,
    revisionId: revision.id,
    app: surface(admin, `/app/api/v1${suffix}`, {
      "Cf-Access-Jwt-Assertion": "test",
    }),
    internal: surface(internal, `/internal/v1${suffix}`, {
      Authorization: `Bearer ${key.token}`,
    }),
  };
}
