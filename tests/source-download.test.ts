import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import {
  BrowserAuthenticationService,
  SESSION_COOKIE,
} from "@latex-renderer/auth";
import { sha256Hex } from "@latex-renderer/shared";
import { expect, it, onTestFinished, vi } from "vitest";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import gateway from "../apps/gateway-worker/src/index.js";
import { parseMcpEventStream } from "../apps/public-mcp-gateway/src/https-json.js";
import { createRemoteMcpHandler } from "../apps/remote-mcp/src/mcp.js";
import type { RemoteSourceSummary } from "../packages/remote-mcp-core/src/index.js";
import { createMcpOperations } from "../packages/mcp-core/src/index.js";
import { zipFiles } from "../packages/renderer-core/src/source-archive.js";
import { readZipBytes } from "./fixtures/zip-text-files.mjs";
import { responseContract } from "./helpers/openapi-response.js";
import {
  pipelineDocument,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

type Fixture = Awaited<ReturnType<typeof sourcePipelineFixture>>;
const downloadBase = "/api/v1/sources/downloads";
const contractBase = `${downloadBase}/{sourceId}`;
const tex = Buffer.from(pipelineDocument());
const expired = "2000-01-01T00:00:00.000Z";
const contract = responseContract("gateway");

async function upload(
  f: Fixture,
  files = [{ path: "main.tex", bytes: tex }],
  client = f.client,
) {
  const zip = await sourceZip(f, files);
  const zipPath = join(f.root, "source.zip");
  await writeFile(zipPath, zip);
  const info = await client.createSource(
    zip.length,
    sha256Hex(zip),
    "source-download-fixture",
  );
  await client.uploadSource(info, zipPath, zip.length);
  return { zip, id: info.sourceId, ticket: info.uploadTicket };
}

function sourceZip(f: Fixture, files: { path: string; bytes: Buffer }[]) {
  return zipFiles(files, {
    ...f.config,
    maxArchiveBytes: f.config.maxUploadBytes,
    maxFileBytes: f.config.maxUploadBytes,
    maxEntries: f.config.maxZipEntries,
    maxFiles: f.config.maxFileCount,
    maxDepth: 10,
    maxNameLength: 200,
  });
}

function request(
  f: Fixture,
  path: string,
  token = f.token,
  signal?: AbortSignal,
) {
  return fetch(f.origin + path, {
    headers: { Authorization: `Bearer ${token}` },
    ...(signal ? { signal } : {}),
  });
}

function leaseCount(f: Fixture) {
  return f.database.raw
    .prepare("SELECT COUNT(*) AS count FROM source_download_leases")
    .get();
}

function orphan(f: Fixture, id: string) {
  f.database.raw
    .prepare("UPDATE sources SET expires_at=? WHERE id=?")
    .run(expired, id);
}

function createKey(
  f: Fixture,
  scopes: string[],
  serviceAccountId = "pipeline_account_0",
  kind: "render" | "admin" = "render",
) {
  const key = f.apiKeys.create(kind);
  f.database.apiKeys.insert({
    id: key.id,
    serviceAccountId,
    name: "download",
    prefix: key.prefix,
    kind: key.kind,
    secretHash: key.secretHash,
    pepperId: key.pepperId,
    scopes,
    createdAt: new Date().toISOString(),
    createdBy: "fixture",
  });
  return key;
}

async function expectBytes(response: Response, bytes: Buffer) {
  expect(response.status).toBe(200);
  expect(response.headers.get("X-Source-Download-Size")).toBe(
    String(bytes.length),
  );
  expect(response.headers.get("Content-Digest")).toBe(
    `sha-256=:${Buffer.from(sha256Hex(bytes), "hex").toString("base64")}:`,
  );
  expect(response.headers.get("ETag")).toBe(`"${sha256Hex(bytes)}"`);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
}

async function browserSourceRequests(f: Fixture) {
  const origin = "https://latex.example.test";
  const browserAuth = new BrowserAuthenticationService({
    database: f.database,
    mode: "password",
    publicOrigin: origin,
    passwordPepper: Buffer.alloc(32, 4),
    scryptLogN: 12,
  });
  const loginName = "pipeline_user";
  const password = "source download test password";
  await browserAuth.createPasswordCredential({
    userId: loginName,
    loginName,
    password,
  });
  const session = await browserAuth.loginPassword({
    loginName,
    password,
    ipAddress: "127.0.0.1",
    request: new Request(origin, {
      method: "POST",
      headers: { Origin: origin },
    }),
  });
  const app = createAdminApp({
    database: f.database,
    apiKeys: f.apiKeys,
    browserAuth,
    deploymentMode: "standalone",
    publicOrigin: origin,
    allowedOrigins: new Set([origin]),
    writeEnabled: true,
    storageRoot: f.storage,
    rendererVersion: "test",
    maxOutputBytes: 1024 * 1024,
    maxQueueLength: 20,
    maxUserStorageBytes: 1024 * 1024,
    minFreeStorageBytes: 0,
    activeTicketKid: "v1",
    verificationTicketKids: [],
  });
  return {
    get: (path: string) =>
      app.request(origin + "/app/api/v1/sources" + path, {
        headers: { Cookie: `${SESSION_COOKIE}=${session.token}` },
      }),
    job: (path: string, headers: Record<string, string> = {}, method = "GET") =>
      app.request(origin + "/app/api/v1/jobs/" + path, {
        method,
        headers: { Cookie: `${SESSION_COOKIE}=${session.token}`, ...headers },
      }),
    revoke: () =>
      f.database.browserAuth.revokeSession(
        sha256Hex(session.token),
        new Date().toISOString(),
      ),
  };
}

it("puts a Job's outputs and its original Source in one ZIP, or fails as a whole", async () => {
  const f = await sourcePipelineFixture({}, { inProcess: true });
  onTestFinished(f.close);
  const { id, zip } = await upload(f);
  const render = async (
    client: Fixture["client"],
    source: string,
    key: string,
  ) => {
    const { jobId } = await client.createSourceJob(
      source,
      "main.tex",
      key,
      ["pdf"],
      "xelatex",
    );
    await f.runNext();
    return jobId;
  };
  const jobId = await render(f.client, id, "source-and-results-job");
  const { job } = await browserSourceRequests(f);
  const set = `${jobId}/archive?includeSource=true`;
  const idle = async () => {
    await vi.waitFor(() => {
      expect(leaseCount(f)).toEqual({ count: 0 });
      expect(
        f.database.raw
          .prepare("SELECT COUNT(*) AS count FROM artifact_download_leases")
          .get(),
      ).toEqual({ count: 0 });
    });
  };
  const files = async (path: string) => {
    const reply = await job(path);
    expect(reply.status).toBe(200);
    return readZipBytes(Buffer.from(await reply.arrayBuffer()));
  };
  const outputs = await files(`${jobId}/archive`);
  expect(outputs.has("source.zip")).toBe(false);
  expect(outputs.has("result.pdf")).toBe(true);
  const bundle = await files(set);
  const manifest = bundle.get("manifest.json");
  assert.ok(manifest);
  expect(JSON.parse(manifest.toString())).toMatchObject({
    jobId,
    sourceId: id,
    inputSha256: sha256Hex(zip),
  });
  bundle.delete("manifest.json");
  outputs.delete("manifest.json");
  expect(bundle).toEqual(new Map([["source.zip", zip], ...outputs]));
  expect(
    (await files(set + "&manifestSha256=" + sha256Hex(manifest))).get(
      "manifest.json",
    ),
  ).toEqual(manifest);
  expect((await job(set + "&manifestSha256=" + "0".repeat(64))).status).toBe(
    409,
  );
  await idle();

  const head = await job(set, {}, "HEAD");
  expect(head.status).toBe(200);
  expect(await head.text()).toBe("");
  await idle();
  const canceled = await job(set);
  expect(leaseCount(f)).toEqual({ count: 1 });
  await canceled.body?.cancel();
  await idle();

  async function expectFailure(
    status: number,
    code: string,
    path = set,
    headers = {},
  ) {
    const reply = await job(path, headers);
    expect(reply.status).toBe(status);
    expect(await reply.json()).toMatchObject({ error: { code } });
    await idle();
  }
  await expectFailure(
    400,
    "INVALID_REQUEST",
    `${jobId}/archive?includeSource=1`,
  );
  await expectFailure(403, "CROSS_SITE_REJECTED", set, {
    "Sec-Fetch-Site": "cross-site",
  });
  const foreign = await upload(f, undefined, f.outsider);
  const foreignJob = await render(
    f.outsider,
    foreign.id,
    "foreign-source-results-job",
  );
  await expectFailure(
    404,
    "JOB_NOT_FOUND",
    `${foreignJob}/archive?includeSource=true`,
  );

  const stored = join(f.storage, "sources", id, "source.zip");
  await rename(stored, stored + ".held");
  await expectFailure(410, "SOURCE_ARCHIVE_UNAVAILABLE");
  await rename(stored + ".held", stored);
  f.database.raw
    .prepare("UPDATE sources SET one_off_download=0 WHERE id=?")
    .run(id);
  await expectFailure(404, "SOURCE_NOT_FOUND");
  const page = await job(set, { "Sec-Fetch-Mode": "navigate" });
  expect(page.status).toBe(303);
  expect(page.headers.get("Location")).toBe(
    `/app/sources/${id}/?download=failed`,
  );
  f.database.raw
    .prepare("UPDATE sources SET one_off_download=1 WHERE id=?")
    .run(id);
  f.database.raw.prepare("DELETE FROM artifacts WHERE job_id=?").run(jobId);
  await expectFailure(404, "ARTIFACT_NOT_FOUND");
  // The Source is fine here, so the Job page explains the missing outputs.
  const outputPage = await job(set, { "Sec-Fetch-Mode": "navigate" });
  expect(outputPage.status).toBe(303);
  expect(outputPage.headers.get("Location")).toBe(`/app/jobs/${jobId}/`);
  await idle();
});

it("reports an indexed Source unavailable when its archive changes without changing size", async () => {
  const f = await sourcePipelineFixture({}, { inProcess: true });
  onTestFinished(f.close);
  const { id, zip } = await upload(f);
  const { get } = await browserSourceRequests(f);
  const ready = await get(`/${id}`);
  expect(ready.status).toBe(200);
  expect(await ready.json()).toMatchObject({
    availability: "ready",
    paths: ["main.tex"],
  });
  expect(f.database.sources.get(id)?.paths_json).not.toBeNull();
  const changed = Buffer.from(zip);
  changed[0] = changed.readUInt8(0) ^ 1;
  await writeFile(join(f.storage, "sources", id, "source.zip"), changed);
  const detail = await get(`/${id}`);
  expect(detail.status).toBe(200);
  expect(await detail.json()).toEqual({
    availability: "unavailable",
    retention: expect.objectContaining({
      state: "timed",
      reasons: ["host"],
    }) as unknown,
    paths: [],
    expiresAt: null,
  });
});

it("rejects the protected fallback when its browser session is revoked during download setup", async () => {
  const f = await sourcePipelineFixture({}, { inProcess: true });
  onTestFinished(f.close);
  const { id, zip } = await upload(f);
  const { get, revoke } = await browserSourceRequests(f);
  const path = `/downloads/${id}/archive?sha256=${sha256Hex(zip)}`;
  await expectBytes(await get(path), zip);
  await vi.waitFor(() => expect(leaseCount(f)).toEqual({ count: 0 }));

  const createLease = f.database.sources.createLease.bind(f.database.sources);
  const spy = vi
    .spyOn(f.database.sources, "createLease")
    .mockImplementationOnce((...args) => {
      createLease(...args);
      queueMicrotask(revoke);
    });
  onTestFinished(() => {
    spy.mockRestore();
  });
  const denied = await get(path);
  expect(spy).toHaveBeenCalledOnce();
  expect(denied.status).toBe(401);
  expect(denied.headers.get("Content-Disposition")).toBeNull();
  expect(await denied.json()).toMatchObject({
    error: { code: "LOGIN_REQUIRED" },
  });
  expect(leaseCount(f)).toEqual({ count: 0 });
});

it("delivers the identical ZIP and original Unicode, text and binary files through the public API", async () => {
  const f = await sourcePipelineFixture(
    {},
    { authoringScopes: [], sameOriginUploads: true },
  );
  onTestFinished(f.close);
  const entries = [
    { path: "main.tex", bytes: tex },
    {
      path: "章/日本語 e\u0301+#%.tex",
      bytes: Buffer.from([0x82, 0xa0, 0x0d, 0x0a]),
    },
    { path: "章/図.png", bytes: randomBytes(1024 * 1024 + 1) },
    { path: "表/data.csv", bytes: Buffer.from("first,second\r\n1,2\r\n") },
    { path: "empty.bib", bytes: Buffer.alloc(0) },
  ];
  const { id, zip } = await upload(f, entries);
  const base = `${downloadBase}/${id}`;
  const original = f.database.sources.get(id);
  const response = await request(f, `${base}/archive`);
  expect(response.headers.get("Content-Type")).toBe("application/zip");
  await expect(
    contract(`GET ${contractBase}/archive`, response, 200),
  ).resolves.toEqual(zip);
  // Sibling render keys share Sources belonging to the same user.
  const key = createKey(f, ["render:read:own"], "pipeline_account_1");
  await expectBytes(await request(f, `${base}/archive`, key.token), zip);
  for (const file of entries) {
    const path = `${base}/file?path=${encodeURIComponent(file.path)}`;
    const reply = await request(f, path);
    expect(reply.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(reply.headers.get("Content-Disposition")).toContain(
      `filename*=UTF-8''${encodeURIComponent(file.path.split("/").at(-1) ?? "")}`,
    );
    await expectBytes(reply, file.bytes);
  }
  assert.ok(original);
  const local = createMcpOperations({
    allowedRoots: [f.root],
    clientFactory: () => Promise.resolve(f.client),
  });
  expect((await local.listProjects({ sources: true })).result).toMatchObject({
    sources: { items: [{ id, availability: "ready" }], nextCursor: null },
  });
  const instant = Date.parse(original.created_at);
  const bounds = (begin: number, end: number) => ({
    sources: true as const,
    createdFrom: new Date(begin).toISOString(),
    createdBefore: new Date(end).toISOString(),
  });
  expect(
    (await local.listProjects(bounds(instant, instant + 1))).result,
  ).toMatchObject({
    sources: { items: [{ id }] },
  });
  expect(
    (await local.listProjects(bounds(instant - 1, instant))).result,
  ).toMatchObject({
    sources: { items: [] },
  });
  expect(
    (await local.listProjects({ sources: true, date: "2001-01-01" })).result,
  ).toMatchObject({ sources: { items: [] } });
  expect(
    (await local.listProjects({ sourceId: id, offset: 1 })).result,
  ).toMatchObject({
    source: {
      id,
      paths: f.database.sources.paths(original).slice(1),
      nextOffset: null,
    },
  });
  const outputDirectory = join(f.root, "local-source");
  const savedZip = await local.downloadSource({
    sourceId: id,
    outputDirectory,
  });
  expect(savedZip.result?.file.sha256).toBe(sha256Hex(zip));
  await expect(readFile(join(outputDirectory, `${id}.zip`))).resolves.toEqual(
    zip,
  );
  for (const { path, bytes } of entries) {
    const saved = await local.downloadSource({
      sourceId: id,
      path,
      outputDirectory,
    });
    expect(saved.result?.file.sha256).toBe(sha256Hex(bytes));
    await expect(readFile(join(outputDirectory, path))).resolves.toEqual(bytes);
  }
  expect(f.database.sources.get(id)).toEqual(original);
  expect(
    f.database.raw.prepare("SELECT COUNT(*) AS count FROM jobs").get(),
  ).toEqual({ count: 0 });
  expect(
    f.database.raw.prepare("SELECT COUNT(*) AS count FROM projects").get(),
  ).toEqual({ count: 0 });
  await vi.waitFor(() => expect(leaseCount(f)).toEqual({ count: 0 }));

  // Cross the Cloudflare Worker adapter too, with a body above the JSON cap.
  const file = entries[2];
  assert.ok(file);
  const edge = await gateway.request(
    `${base}/file?path=${encodeURIComponent(file.path)}`,
    { headers: { Authorization: `Bearer ${f.token}` } },
    {
      INTERNAL_API: {
        fetch: (input: RequestInfo | URL, init?: RequestInit) =>
          Promise.resolve(f.internalFetch(new Request(input, init))),
      },
    },
  );
  await contract(`GET ${contractBase}/file`, edge, 200);
  await expectBytes(edge, file.bytes);
  await vi.waitFor(() => expect(leaseCount(f)).toEqual({ count: 0 }));

  const downloadedZip = Buffer.from(await response.arrayBuffer());
  const reimportPath = join(f.root, "reimport.zip");
  await writeFile(reimportPath, downloadedZip);
  const reimported = await f.outsider.createSource(
    downloadedZip.length,
    sha256Hex(downloadedZip),
    "source-download-reimport",
  );
  await f.outsider.uploadSource(reimported, reimportPath, downloadedZip.length);
  expect(f.database.sources.get(reimported.sourceId)?.status).toBe("ready");

  const job = await f.client.createSourceJob(
    id,
    "main.tex",
    "source-download-job",
  );
  f.failNextPdf(1);
  await f.runNext();
  expect(f.database.jobs.get(job.jobId)?.status).toBe("failed");
  expect((await local.listProjects({ jobId: job.jobId })).result).toMatchObject(
    {
      source: {
        id,
        sha256: sha256Hex(zip),
        availability: "ready",
        expiresAt: f.database.sources.get(id)?.render_retained_until,
      },
    },
  );
  orphan(f, id);
  await expectBytes(await request(f, `${base}/archive`), zip);
  await expectBytes(await request(f, `${base}/file?path=main.tex`), tex);
  await vi.waitFor(() => expect(leaseCount(f)).toEqual({ count: 0 }));
});

it("lists only the owner's one-off Sources and reads their state without changing them", async () => {
  const f = await sourcePipelineFixture(
    {},
    { authoringScopes: [], sameOriginUploads: true },
  );
  onTestFinished(f.close);
  const files = [
    { path: "main.tex", bytes: tex },
    { path: "章/図.csv", bytes: Buffer.from("1,2") },
  ];
  const { id, zip } = await upload(f, files);
  const second = await f.client.createSource(
    10,
    "b".repeat(64),
    "source-list-reserved",
  );
  // A Source created by a Project edit stays out of every one-off route.
  const project = `source_${"c".repeat(32)}`;
  f.database.sources.insertReserved({
    id: project,
    ownerUserId: "pipeline_user",
    size: 1,
    sha256: "c".repeat(64),
    storageKey: `sources/${project}/source.zip`,
    timestamp: new Date().toISOString(),
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  const original = f.database.sources.get(id);

  const listPath = `${downloadBase}/list`;
  const longPath = "章/".repeat(200) + "main.tex";
  const search = await gateway.request(
    listPath + "?fileName=" + encodeURIComponent(longPath),
    { headers: { Authorization: `Bearer ${f.token}` } },
    {
      INTERNAL_API: {
        fetch: (input: RequestInfo | URL, init?: RequestInit) =>
          Promise.resolve(f.internalFetch(new Request(input, init))),
      },
    },
  );
  expect(search.status).toBe(200);
  expect(await search.json()).toMatchObject({ items: [] });
  await contract(`GET ${listPath}`, await request(f, listPath), 200);
  const first = await f.client.listSources({ pageSize: 1 });
  expect(first).toMatchObject({ hasMore: true });
  const rest = await f.client.listSources({ cursor: first.nextCursor ?? "" });
  expect(rest).toMatchObject({ hasMore: false, nextCursor: null });
  const listed = [...first.items, ...rest.items];
  expect(new Set(listed.map((item) => item.id))).toEqual(
    new Set([id, second.sourceId]),
  );
  const summary = {
    id,
    availability: "ready",
    size: zip.length,
    sha256: sha256Hex(zip),
    createdAt: original?.created_at,
    expiresAt: original?.expires_at,
    retention: {
      deadline: original?.expires_at,
      state: "timed",
      origin: "host",
      reasons: ["host"],
    },
  };
  expect(listed.find((item) => item.id === id)).toEqual(summary);
  const date = original?.created_at.slice(0, 10);
  const filters = { date, fileName: "図.CSV" };
  expect((await f.client.listSources(filters)).items).toEqual([
    { ...summary, matchedPath: "章/図.csv" },
  ]);
  expect(
    (await f.client.listSources({ ...filters, date: "2001-01-01" })).items,
  ).toEqual([]);
  expect((await f.client.listSources({ fileName: "%" })).items).toEqual([]);
  expect((await f.outsider.listSources(filters)).items).toEqual([]);
  for (const query of [
    "date=2026-02-29",
    "date=tomorrow",
    "createdFrom=2026-01-01T00:00:00Z",
    "createdBefore=2026-01-01T00:00:00Z",
    "createdFrom=2026-01-02T00:00:00Z&createdBefore=2026-01-01T00:00:00Z",
    "createdFrom=2026-01-01T00:00:00Z&createdBefore=2026-01-01T00:00:00Z",
    "date=2026-01-01&createdFrom=2026-01-01T00:00:00Z&createdBefore=2026-01-02T00:00:00Z",
    "fileName=%00",
    "project=",
  ])
    expect((await request(f, listPath + "?" + query)).status).toBe(400);
  expect(listed.find((item) => item.id === second.sourceId)).toMatchObject({
    availability: "not_ready",
    retention: { state: "unknown", deadline: null, reasons: ["unknown"] },
    expiresAt: null,
  });

  const detailPath = `${downloadBase}/${id}`;
  await contract(`GET ${contractBase}`, await request(f, detailPath), 200);
  const detail = await f.client.getSource(id);
  expect(detail).toEqual({ ...summary, paths: files.map(({ path }) => path) });
  const page = await request(f, `${detailPath}?offset=1`);
  expect(await page.json()).toMatchObject({
    paths: ["章/図.csv"],
    nextOffset: null,
  });
  expect((await request(f, `${detailPath}?offset=-1`)).status).toBe(400);
  expect(f.database.sources.get(id)).toEqual(original);

  // Another user sees neither the entry nor the reason why it is unavailable.
  expect((await f.outsider.listSources()).items).toEqual([]);
  await expect(f.outsider.getSource(id)).rejects.toMatchObject({
    code: "SOURCE_NOT_FOUND",
  });
  await expect(f.client.getSource(project)).rejects.toMatchObject({
    code: "SOURCE_NOT_FOUND",
  });
  const writeOnly = createKey(f, ["render:create"]);
  for (const path of [listPath, detailPath])
    expect((await request(f, path, writeOnly.token)).status).toBe(403);

  orphan(f, id);
  const expiredState = { availability: "expired", expiresAt: null };
  expect((await f.client.listSources(filters)).items).toEqual([]);
  expect(
    (await f.client.listSources()).items.find((item) => item.id === id),
  ).toMatchObject(expiredState);
  expect(await f.client.getSource(id)).toMatchObject({
    ...expiredState,
    paths: [],
  });
});

it("advances a bounded file search past an empty page and tied creation dates", async () => {
  const f = await sourcePipelineFixture(
    {},
    { authoringScopes: [], sameOriginUploads: true },
  );
  onTestFinished(f.close);
  const { id } = await upload(f);
  const db = f.database.raw;
  db.prepare("UPDATE sources SET created_at=? WHERE id=?").run(expired, id);
  db.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<200)
    INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at,one_off_download)
    SELECT printf('source_%032x',n),'pipeline_user',1,printf('%064x',n),'test/'||n,'reserved','2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z','2099-01-01T00:00:00.000Z',1 FROM seq`);
  const first = await f.client.listSources({ fileName: "main" });
  expect(first).toMatchObject({
    items: [],
    hasMore: true,
    skippedFileNameCount: 0,
  });
  db.exec("UPDATE sources SET status='ready' WHERE status='reserved'");
  const legacy = await f.client.listSources({ fileName: "main" });
  expect(legacy).toMatchObject({
    items: [],
    skippedFileNameCount: 200,
    hasMore: true,
  });
  expect(await f.outsider.listSources({ fileName: "main" })).toMatchObject({
    skippedFileNameCount: 0,
  });
  expect(
    await f.client.listSources({ fileName: "main", date: "2000-01-01" }),
  ).toMatchObject({ skippedFileNameCount: 0 });
  assert.ok(first.nextCursor);
  expect(
    await f.client.listSources({ fileName: "main", cursor: first.nextCursor }),
  ).toMatchObject({
    items: [
      {
        id,
        matchedPath: "main.tex",
        retention: { state: "timed", reasons: ["host"] },
      },
    ],
    skippedFileNameCount: 0,
    nextCursor: null,
  });
});

it("splits a long Source file list into bounded replies", async () => {
  const f = await sourcePipelineFixture(
    {},
    { authoringScopes: [], sameOriginUploads: true },
  );
  onTestFinished(f.close);
  const { id } = await upload(f);
  const paths = Array.from(
    { length: 400 },
    (_, index) => `${"名".repeat(600)}/${index}.tex`,
  );
  f.database.raw
    .prepare("UPDATE sources SET paths_json=? WHERE id=?")
    .run(JSON.stringify(paths), id);
  const reply = await request(f, `${downloadBase}/${id}`);
  expect(reply.status).toBe(200);
  expect(await reply.json()).toMatchObject({
    nextOffset: expect.any(Number) as number,
  });
  expect((await f.client.getSource(id)).paths).toEqual(paths);

  // The Source expires after the first page.
  const send = globalThis.fetch;
  const spy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementationOnce(async (...input) => {
      const first = await send(...input);
      const body = await first.arrayBuffer();
      orphan(f, id);
      return new Response(body, first);
    });
  onTestFinished(() => spy.mockRestore());
  expect(await f.client.getSource(id)).toMatchObject({
    availability: "expired",
    paths: [],
  });
});

it("applies owner and scope checks before exposing Source state or contents", async () => {
  const f = await sourcePipelineFixture(
    {},
    {
      inProcess: true,
      authoringScopes: ["render:project:read"],
    },
  );
  onTestFinished(f.close);
  const { id, zip, ticket } = await upload(f);
  const base = `${downloadBase}/${id}`;
  const { token: other } = createKey(
    f,
    ["render:read:own"],
    "pipeline_account_2",
  );
  const { token: writeOnly } = createKey(f, ["render:create"]);
  const revoked = createKey(f, ["render:read:own"]);
  f.database.apiKeys.revoke(revoked.id, new Date().toISOString());
  async function fails(
    suffix: string,
    status: number,
    code: string,
    token?: string,
  ) {
    const reply = await request(f, base + suffix, token);
    expect(reply.status).toBe(status);
    expect(await reply.json()).toMatchObject({ error: { code } });
  }
  await fails("/archive", 401, "UNAUTHORIZED", ticket);
  await fails("/file?path=main.tex", 401, "API_KEY_INACTIVE", revoked.token);
  await fails("/archive", 403, "INSUFFICIENT_SCOPE", writeOnly);
  await fails("/file?path=../main.tex", 404, "SOURCE_NOT_FOUND", other);
  await fails("/archive", 404, "SOURCE_NOT_FOUND", other);
  await fails("/file?path=missing.tex", 404, "SOURCE_FILE_NOT_FOUND");
  await fails("/file?path=..%2Fmain.tex", 422, "ZIP_DOT_PATH");
  await fails("/file?path=foo%5Cmain.tex", 422, "INVALID_SOURCE_PATH");
  await fails("/file?path=main.tex&path=main.tex", 400, "INVALID_SOURCE_PATH");
  expect(leaseCount(f)).toEqual({ count: 0 });

  const project = await f.client.createProject("Saved Source");
  const revision = await f.client.attachProjectRevision({
    projectId: project.id,
    sourceId: id,
    entrypoint: "main.tex",
    displayName: "Saved",
    originalFilename: "source.zip",
  });
  const readOnly = createKey(f, ["render:read:own"]);
  for (const query of [project.id, "saved"]) {
    const search = { project: query, fileName: "main" };
    expect((await f.client.listSources(search)).items).toMatchObject([
      {
        id,
        retentionReason: "project",
        retention: { state: "none", deadline: null, reasons: ["revision"] },
        expiresAt: null,
      },
    ]);
    expect((await f.outsider.listSources(search)).items).toEqual([]);
  }
  expect((await f.client.listSources({ project: "missing" })).items).toEqual(
    [],
  );
  expect(await f.client.getSource(id)).toMatchObject({
    retentionReason: "project",
    retention: { state: "none", deadline: null, reasons: ["revision"] },
    expiresAt: null,
  });
  await expectBytes(await request(f, `${base}/archive`, readOnly.token), zip);
  const saved = await request(
    f,
    `/api/v1/projects/${project.id}/revisions/${revision.id}/source.zip`,
  );
  expect(saved.status).toBe(200);
  expect(Buffer.from(await saved.arrayBuffer())).toEqual(zip);
  await vi.waitFor(() => expect(leaseCount(f)).toEqual({ count: 0 }));
});

it("rejects invalid download credentials and scopes while another connection holds the writer lock", async () => {
  const f = await sourcePipelineFixture(
    {},
    { inProcess: true, authoringScopes: [] },
  );
  onTestFinished(f.close);
  const { id } = await upload(f);
  const base = `http://internal.invalid/internal/v1/sources/downloads/${id}`;
  assert.ok(f.token);
  const invalid = f.token.slice(0, -1) + (f.token.endsWith("A") ? "B" : "A");
  const writeOnly = createKey(f, ["render:create"]);
  const admin = createKey(f, ["admin:*"], "pipeline_account_0", "admin");

  // Fail an attempted write immediately so the test does not depend on timing.
  f.database.raw.exec("PRAGMA busy_timeout=0");
  using writer = new DatabaseSync(f.config.databasePath);
  writer.exec("BEGIN IMMEDIATE");
  expect(() => f.database.raw.exec("BEGIN IMMEDIATE")).toThrow(
    "database is locked",
  );
  for (const target of ["archive", "file?path=main.tex"]) {
    for (const [token, status, code] of [
      [invalid, 401, "INVALID_API_KEY"],
      [writeOnly.token, 403, "INSUFFICIENT_SCOPE"],
      [admin.token, 403, "INSUFFICIENT_SCOPE"],
    ] as const) {
      const reply = await f.internalFetch(
        new Request(`${base}/${target}`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      expect(reply.status).toBe(status);
      expect(await reply.json()).toMatchObject({ error: { code } });
    }
  }
  expect(leaseCount(f)).toEqual({ count: 0 });
});

it.each(["archive", "file?path=main.tex"])(
  "rejects a key revoked after prevalidation for %s",
  async (target) => {
    const f = await sourcePipelineFixture(
      {},
      { inProcess: true, authoringScopes: [] },
    );
    onTestFinished(f.close);
    const { id } = await upload(f);
    const key = createKey(f, ["render:read:own"]);
    f.database.raw
      .prepare("UPDATE api_keys SET last_used_at=? WHERE id=?")
      .run(expired, key.id);

    using writer = new DatabaseSync(f.config.databasePath);
    const authenticate = f.apiKeys.authenticate.bind(f.apiKeys);
    const authentication = vi
      .spyOn(f.apiKeys, "authenticate")
      .mockImplementationOnce((token, scope, options) => {
        expect(options).toEqual({ recordUsage: false });
        expect(f.database.raw.isTransaction).toBe(false);
        const identity = authenticate(token, scope, options);
        expect(identity.apiKeyId).toBe(key.id);
        expect(
          writer
            .prepare("UPDATE api_keys SET revoked_at=? WHERE id=?")
            .run(new Date().toISOString(), key.id).changes,
        ).toBe(1);
        return identity;
      })
      .mockImplementationOnce((...args) => {
        expect(f.database.raw.isTransaction).toBe(true);
        return authenticate(...args);
      });
    onTestFinished(() => authentication.mockRestore());

    const reply = await f.internalFetch(
      new Request(
        `http://internal.invalid/internal/v1/sources/downloads/${id}/${target}`,
        { headers: { Authorization: `Bearer ${key.token}` } },
      ),
    );
    expect(reply.status).toBe(401);
    expect(await reply.json()).toMatchObject({
      error: { code: "API_KEY_INACTIVE" },
    });
    expect(leaseCount(f)).toEqual({ count: 0 });
    expect(f.database.apiKeys.get(key.id)?.last_used_at).toBe(expired);
  },
);

const mcpIdentity = {
  userId: "pipeline_user",
  scopes: ["mcp:render"] as const,
};

async function migrateUnknownLegacySource(f: Fixture) {
  const id = `source_${"a".repeat(32)}`;
  const storageKey = `sources/${id}/source.zip`;
  const archive = await sourceZip(f, [{ path: "main.tex", bytes: tex }]);
  const path = join(f.storage, storageKey);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, archive);
  const created = "2026-01-01T00:00:00.000Z";
  f.database.raw
    .prepare(
      `INSERT INTO sources (id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,uploaded_at,expires_at,paths_json)
       VALUES (?,?,?,?,?,'ready',?,?,?,?,?)`,
    )
    .run(
      id,
      mcpIdentity.userId,
      archive.length,
      sha256Hex(archive),
      storageKey,
      created,
      created,
      created,
      "2099-01-01T00:00:00.000Z",
      '["main.tex"]',
    );
  f.database.migrate();
  return { id, archive };
}

function setStorageQuota(f: Fixture, bytes: number) {
  f.database.settings.upsert(
    "max_user_storage_bytes",
    bytes,
    "fixture",
    new Date().toISOString(),
  );
}

async function createDirectSource(f: Fixture) {
  const remote = createRemoteMcpHandler(f.renders, "test");
  const response = await remote.fetch(
    new Request(`${f.origin}/mcp`, {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "create_source",
          arguments: {
            files: [{ path: "main.tex", text: tex.toString("utf8") }],
          },
        },
      }),
    }),
    {
      authInfo: {
        token: "fixture",
        clientId: "fixture",
        scopes: [...mcpIdentity.scopes],
        extra: { userId: mcpIdentity.userId },
      },
    },
  );
  expect(response.status).toBe(200);
  const reply: unknown = response.headers
    .get("Content-Type")
    ?.includes("text/event-stream")
    ? parseMcpEventStream(await response.text())
    : await response.json();
  expect(reply).toMatchObject({
    result: {
      structuredContent: { success: true, operation: "create_source" },
    },
  });
  return (
    reply as {
      result: {
        structuredContent: { result: { source: RemoteSourceSummary } };
      };
    }
  ).result.structuredContent.result.source;
}

async function expectLegacyDownloadDenied(f: Fixture, id: string) {
  expect(f.database.sources.get(id)).toMatchObject({
    one_off_download: 0,
    legacy_origin_unknown: 1,
  });
  for (const target of ["archive", "file?path=main.tex"]) {
    const reply = await request(f, `${downloadBase}/${id}/${target}`);
    expect(reply.status).toBe(404);
    expect(await reply.json()).toMatchObject({
      error: { code: "SOURCE_NOT_FOUND" },
    });
  }
}

it("creates a downloadable copy of a matching pre-upgrade Source when it fits quota", async () => {
  const f = await sourcePipelineFixture(
    {},
    { inProcess: true, authoringScopes: [], schemaVersion: 39 },
  );
  onTestFinished(f.close);
  const { id, archive } = await migrateUnknownLegacySource(f);
  setStorageQuota(f, archive.length * 2);

  const direct = await createDirectSource(f);
  expect(direct.id).not.toBe(id);
  expect(direct).not.toHaveProperty("downloadUnavailableReason");
  expect(f.database.sources.get(direct.id)).toMatchObject({
    one_off_download: 1,
    legacy_origin_unknown: 0,
  });
  expect(f.database.jobs.storageUsageForUser(mcpIdentity.userId)).toBe(
    archive.length * 2,
  );
  const base = `${downloadBase}/${direct.id}`;
  await expectBytes(await request(f, `${base}/archive`), archive);
  await expectBytes(await request(f, `${base}/file?path=main.tex`), tex);
  await expectLegacyDownloadDenied(f, id);
});

it("explains legacy reuse when a downloadable copy would exceed quota and leaves the Source usable for rendering", async () => {
  const f = await sourcePipelineFixture(
    {},
    { inProcess: true, authoringScopes: [], schemaVersion: 39 },
  );
  onTestFinished(f.close);
  const { id, archive } = await migrateUnknownLegacySource(f);
  setStorageQuota(f, archive.length * 2 - 1);

  const direct = await createDirectSource(f);
  expect(direct).toMatchObject({
    id,
    size: archive.length,
    downloadUnavailableReason: "legacy_origin",
  });
  await expectLegacyDownloadDenied(f, id);

  // Leave exactly enough space for the Job's output reservation.
  setStorageQuota(f, archive.length + f.config.maxOutputBytes);
  const job = await f.renders.createRender(mcpIdentity, {
    inlineSource: tex.toString("utf8"),
  });
  expect(job.status).toBe("queued");
  expect(f.database.jobs.get(job.id)?.source_id).toBe(id);
  expect(f.database.sources.list().map((source) => source.id)).toEqual([id]);
});

it("prefers the downloadable Source for direct and inline reuse when a newer legacy match exists", async () => {
  const f = await sourcePipelineFixture(
    {},
    { inProcess: true, authoringScopes: [] },
  );
  onTestFinished(f.close);
  const { id, zip } = await upload(f);
  const legacyId = `source_${"a".repeat(32)}`;
  const storageKey = `sources/${legacyId}/source.zip`;
  const path = join(f.storage, storageKey);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, zip);
  const newer = "2098-01-01T00:00:00.000Z";
  f.database.raw
    .prepare(
      `INSERT INTO sources (id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,uploaded_at,expires_at,paths_json,legacy_origin_unknown)
     SELECT ?,owner_user_id,size,sha256,?,status,?,?,?,expires_at,paths_json,1 FROM sources WHERE id=?`,
    )
    .run(legacyId, storageKey, newer, newer, newer, id);

  setStorageQuota(f, zip.length * 2);
  const text = tex.toString("utf8");
  const direct = await createDirectSource(f);
  expect(direct.id).toBe(id);
  expect(direct).not.toHaveProperty("downloadUnavailableReason");
  setStorageQuota(f, zip.length * 2 + f.config.maxOutputBytes);
  const job = await f.renders.createRender(mcpIdentity, { inlineSource: text });
  expect(f.database.jobs.get(job.id)?.source_id).toBe(id);
  expect(f.database.sources.list().map((source) => source.id)).toEqual([
    legacyId,
    id,
  ]);
  await expectBytes(
    await request(f, `${downloadBase}/${direct.id}/archive`),
    zip,
  );
});

it("keeps a Project-created Source ineligible after Project deletion while a Job retains it", async () => {
  const f = await sourcePipelineFixture(
    {},
    {
      inProcess: true,
      authoringScopes: ["render:draft:write", "render:project:read"],
    },
  );
  onTestFinished(f.close);
  const project = await f.client.createProject("Project-created Source");
  const projectPath = `/api/v1/projects/${project.id}`;
  async function draftCommand(action: string, body: object) {
    const reply = await fetch(f.origin + projectPath + "/draft/" + action, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${f.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const data: unknown = await reply.json();
    expect(reply.status, JSON.stringify(data)).toBe(200);
    return data;
  }
  await draftCommand("open", {});
  await draftCommand("changes", {
    version: 1,
    idempotencyKey: "project-download-draft-main",
    files: [{ path: "main.tex", text: tex.toString("utf8") }],
  });
  await draftCommand("changes", {
    version: 2,
    idempotencyKey: "project-download-draft-part",
    files: [{ path: "part.tex", text: "An additional file." }],
  });
  const { revision } = (await draftCommand("save", {
    version: 3,
    displayName: "Revision",
    idempotencyKey: "project-download-draft-save",
  })) as { revision: { id: string; sourceId: string } };
  const job = await f.client.renderProjectRevision(
    project.id,
    revision.id,
    "project-download-retaining-job",
  );
  expect(f.database.jobs.get(job.jobId)?.source_id).toBe(revision.sourceId);
  const readOnly = createKey(f, ["render:read:own"]);
  const metadata = await request(f, projectPath, readOnly.token);
  expect(metadata.status).toBe(200);
  expect(await metadata.json()).toMatchObject({
    latestRevision: { sourceId: revision.sourceId },
  });

  const source = f.database.sources.get(revision.sourceId);
  assert.ok(source);
  expect(source.one_off_download).toBe(0);
  const reservation = await f.client.createSource(
    source.size,
    source.sha256,
    "project-download-dedupe",
  );
  expect(reservation.uploadRequired).toBe(true);
  expect(reservation.sourceId).not.toBe(source.id);

  async function assertDenied() {
    for (const target of ["archive", "file?path=main.tex"]) {
      const reply = await request(
        f,
        `${downloadBase}/${revision.sourceId}/${target}`,
        readOnly.token,
      );
      expect(reply.status).toBe(404);
      expect(await reply.json()).toMatchObject({
        error: { code: "SOURCE_NOT_FOUND" },
      });
    }
  }
  await assertDenied();
  await f.client.deleteProject(project.id);
  orphan(f, source.id);
  expect(
    f.database.sources.getOwnedReady(
      source.id,
      source.owner_user_id,
      new Date().toISOString(),
    )?.id,
  ).toBe(source.id);
  await assertDenied();
  expect(leaseCount(f)).toEqual({ count: 0 });
});

it("bounds owner and service capacity before opening archives and releases capacity on cancellation", async () => {
  const f = await sourcePipelineFixture(
    {},
    { inProcess: true, authoringScopes: [] },
  );
  onTestFinished(f.close);
  const owner = await upload(f, [
    { path: "main.tex", bytes: tex },
    { path: "big.dat", bytes: randomBytes(2 * 1024 * 1024) },
  ]);
  const other = await upload(f, undefined, f.outsider);
  const sibling = createKey(f, ["render:read:own"], "pipeline_account_1");
  const outsider = createKey(f, ["render:read:own"], "pipeline_account_2");
  const base = `${downloadBase}/${owner.id}`;
  const active = await Promise.all([
    request(f, base + "/archive"),
    request(f, base + "/file?path=big.dat", sibling.token),
  ]);
  expect(active.map(({ status }) => status)).toEqual([200, 200]);
  expect(leaseCount(f)).toEqual({ count: 2 });

  async function expectLimited(id: string, target: string, token: string) {
    const archive = join(f.storage, "sources", id, "source.zip");
    await rename(archive, archive + ".held");
    try {
      const reply = await request(f, `${downloadBase}/${id}/${target}`, token);
      // An attempt to open or hash the missing archive would return 410.
      const operation = target.startsWith("file?") ? "file" : "archive";
      await expect(
        contract(`GET ${contractBase}/${operation}`, reply, 429),
      ).resolves.toMatchObject({
        error: { code: "SOURCE_DOWNLOAD_LIMIT" },
      });
    } finally {
      await rename(archive + ".held", archive);
    }
  }
  await expectLimited(owner.id, "file?path=missing.tex", sibling.token);
  await expectBytes(
    await request(f, `${downloadBase}/${other.id}/archive`, outsider.token),
    other.zip,
  );
  await vi.waitFor(() => expect(leaseCount(f)).toEqual({ count: 2 }));

  // Fill service-wide capacity across three more owners. Their leases model
  // concurrent readers in other internal API processes sharing this database.
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  f.database.transaction(() => {
    for (let index = 0; index < 3; index++) {
      const id = `capacity-source-${index}`;
      const user = `capacity-owner-${index}`;
      f.database.users.insertInvitation({
        id: user,
        displayName: user,
        role: "user",
        createdBy: "fixture",
        timestamp: now,
      });
      f.database.sources.insertReserved({
        id,
        ownerUserId: user,
        storageKey: id,
        size: 1,
        sha256: "0".repeat(64),
        timestamp: now,
        expiresAt,
      });
      const source = f.database.sources.get(id);
      assert.ok(source);
      f.database.sources.createLease(
        `capacity-${index}-1`,
        source,
        now,
        expiresAt,
      );
      f.database.sources.createLease(
        `capacity-${index}-2`,
        source,
        now,
        expiresAt,
      );
    }
  });
  expect(leaseCount(f)).toEqual({ count: 8 });
  await expectLimited(other.id, "archive", outsider.token);
  await active[0].body?.cancel();
  await vi.waitFor(() => expect(leaseCount(f)).toEqual({ count: 7 }));
  await expectBytes(
    await request(f, `${downloadBase}/${other.id}/archive`, outsider.token),
    other.zip,
  );
  await active[1].body?.cancel();
  await vi.waitFor(() => expect(leaseCount(f)).toEqual({ count: 6 }));
  await expectBytes(
    await request(f, base + "/archive", sibling.token),
    owner.zip,
  );
  await vi.waitFor(() => expect(leaseCount(f)).toEqual({ count: 6 }));
});

it("blocks cleanup while a response is open, rejects expired starts and releases on cancellation or lease loss", async () => {
  const f = await sourcePipelineFixture(
    {},
    { inProcess: true, authoringScopes: [] },
  );
  onTestFinished(f.close);
  const { id } = await upload(f, [
    { path: "main.tex", bytes: tex },
    { path: "big.dat", bytes: randomBytes(2 * 1024 * 1024) },
  ]);
  const url = `${downloadBase}/${id}/archive`;
  const cleanup = () =>
    promisify(execFile)(process.execPath, ["deploy/scripts/cleanup.mjs"], {
      env: {
        ...process.env,
        DATABASE_PATH: f.config.databasePath,
        STORAGE_ROOT: f.storage,
      },
    });
  const active = await request(f, url);
  expect(active.status).toBe(200);
  expect(leaseCount(f)).toEqual({ count: 1 });
  expect(
    (await f.client.listSources({ fileName: "big.dat" })).items,
  ).toMatchObject([
    {
      id,
      matchedPath: "big.dat",
      retention: {
        deadline: f.database.sources.get(id)?.expires_at,
        state: "timed",
        reasons: ["host", "download"],
      },
    },
  ]);
  expect(f.database.sources.markDeleting(id, new Date().toISOString())).toBe(0);
  orphan(f, id);
  const denied = await request(f, url);
  expect(denied.status).toBe(410);
  expect(await denied.json()).toMatchObject({
    error: { code: "SOURCE_EXPIRED" },
  });
  await cleanup();
  expect(f.database.sources.get(id)?.status).toBe("ready");
  await active.body?.cancel();
  await vi.waitFor(() => expect(leaseCount(f)).toEqual({ count: 0 }));

  f.database.raw
    .prepare("UPDATE sources SET expires_at=? WHERE id=?")
    .run("2099-01-01T00:00:00.000Z", id);
  const controller = new AbortController();
  const file = await request(
    f,
    `${downloadBase}/${id}/file?path=big.dat`,
    f.token,
    controller.signal,
  );
  expect(file.status).toBe(200);
  assert.ok(file.body);
  const fileReader = file.body.getReader();
  const aborted = expect(fileReader.closed).rejects.toThrow();
  controller.abort();
  await aborted;
  await vi.waitFor(() => expect(leaseCount(f)).toEqual({ count: 0 }));

  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const losing = await request(f, url);
  expect(losing.status).toBe(200);
  expect(leaseCount(f)).toEqual({ count: 1 });
  assert.ok(losing.body);
  const reader = losing.body.getReader();
  // A paused reader must see lease loss without requesting another chunk.
  const interrupted = expect(reader.closed).rejects.toThrow();
  f.database.raw
    .prepare("UPDATE source_download_leases SET expires_at=?")
    .run(expired);
  await vi.advanceTimersByTimeAsync(30_000);
  await interrupted;
  await expect(reader.read()).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(leaseCount(f)).toEqual({ count: 0 }));
  vi.useRealTimers();
  orphan(f, id);
  await cleanup();
  const deleted = await request(f, url);
  expect(deleted.status).toBe(410);
  expect(await deleted.json()).toMatchObject({
    error: { code: "SOURCE_DELETED" },
  });
});

it("checks old Job input storage and rejects missing, changed, oversized and unfinished Sources", async () => {
  const f = await sourcePipelineFixture(
    { maxUploadBytes: 4096 },
    {
      inProcess: true,
      authoringScopes: [],
    },
  );
  onTestFinished(f.close);
  const { id, zip } = await upload(f);
  const base = `${downloadBase}/${id}`;
  const key = `jobs/job_${id.slice("source_".length)}/input/source.zip`;
  const diskPath = join(f.storage, key);
  await mkdir(dirname(diskPath), { recursive: true });
  f.database.raw
    .prepare("UPDATE sources SET storage_key=? WHERE id=?")
    .run(key, id);

  async function fails(status: number, code: string, route = "archive") {
    const reply = await request(f, `${base}/${route}`);
    expect(reply.status).toBe(status);
    expect(await reply.json()).toMatchObject({ error: { code } });
    await vi.waitFor(() => expect(leaseCount(f)).toEqual({ count: 0 }));
  }
  await fails(410, "SOURCE_ARCHIVE_UNAVAILABLE");
  await rename(join(f.storage, "sources", id, "source.zip"), diskPath);
  await expectBytes(await request(f, `${base}/archive`), zip);
  await expectBytes(await request(f, `${base}/file?path=main.tex`), tex);
  const changed = Buffer.from(zip);
  changed[0] = changed.readUInt8(0) ^ 1;
  await writeFile(diskPath, changed);
  await fails(410, "SOURCE_ARCHIVE_UNAVAILABLE");
  await fails(410, "SOURCE_ARCHIVE_UNAVAILABLE", "file?path=main.tex");
  f.database.raw.prepare("UPDATE sources SET size=4097 WHERE id=?").run(id);
  await fails(422, "SOURCE_ARCHIVE_SIZE");
  f.database.raw
    .prepare("UPDATE sources SET status='reserved' WHERE id=?")
    .run(id);
  await fails(409, "SOURCE_NOT_READY");
});
