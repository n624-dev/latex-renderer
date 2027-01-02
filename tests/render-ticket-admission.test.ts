import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import yazl from "yazl";
import { SignJWT } from "jose";
import type { AuthenticatedServiceAccount } from "@latex-renderer/auth";
import { ApiKeyService } from "@latex-renderer/auth";
import {
  artifactStoragePath,
  RendererDatabase,
} from "@latex-renderer/database";
import { RendererClient } from "../packages/api-client/src/index.js";
import { rendererApiAuthoringTools } from "../packages/contracts/src/renderer-mcp-definitions.js";
import {
  downloadJobArtifacts,
  getJob,
} from "../packages/client-core/src/index.js";
import { createMcpOperations } from "../packages/mcp-core/src/index.js";
import { RemoteRenderService } from "../packages/remote-mcp-core/src/index.js";
import { probeTicket } from "../deploy/scripts/ticket-key-change.mjs";
import { TicketService } from "@latex-renderer/ticket";
import { sha256Hex } from "@latex-renderer/shared";
import {
  gatewayRoute,
  proxyGatewayJson,
} from "../packages/gateway-core/src/index.js";
import { localOperationAvailability } from "../apps/internal-api/src/local-operation-availability.js";
import { AdminApiKeysService } from "../apps/admin-api/src/services/api-keys.js";
import { createInternalApp } from "../apps/internal-api/src/app.js";
import { RenderTicketsService } from "../apps/internal-api/src/services/render-tickets.js";
import { createRendererApp } from "../apps/renderer-api/src/app.js";

const databases: RendererDatabase[] = [];
const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const database of databases.splice(0)) database.close();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

it("reads saved revision files only with the explicit scope and matching owner", async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), "saved-revision-files-"));
  roots.push(storageRoot);
  const f = fixture({ maxStorage: 10000, maxQueue: 20, storageRoot });
  const sourceId = readySource(f.database);
  const projectId = `project_${"1".repeat(32)}`;
  const revisionId = `revision_${"2".repeat(32)}`;
  const timestamp = new Date().toISOString();
  f.database.projects.insert({
    id: projectId,
    ownerUserId: "user",
    displayName: "Shared",
    timestamp,
  });
  f.database.projects.insertRevision({
    id: revisionId,
    projectId,
    sourceId,
    displayName: "Revision",
    originalFilename: "main.tex",
    entrypoint: "main.tex",
    timestamp,
  });
  const sourceDirectory = join(storageRoot, "sources", sourceId);
  await mkdir(sourceDirectory, { recursive: true });
  const zip = new yazl.ZipFile();
  const contents = "日本語𝑥";
  zip.addBuffer(Buffer.from(contents), "main.tex");
  const write = pipeline(
    zip.outputStream,
    createWriteStream(join(sourceDirectory, "source.zip")),
  );
  zip.end();
  await write;
  const archive = await readFile(join(sourceDirectory, "source.zip"));
  const sha256 = sha256Hex(archive);
  f.database.raw
    .prepare("UPDATE sources SET size=?, sha256=? WHERE id=?")
    .run(archive.length, sha256, sourceId);

  f.database.raw
    .prepare(
      `INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at)
     VALUES ('other','other-subject','other@example.test','Other','user','active',1,'test',?,?)`,
    )
    .run(timestamp, timestamp);
  f.database.serviceAccounts.insert({
    id: "other-account",
    ownerUserId: "other",
    name: "Other",
    clientType: "generic",
    timestamp,
  });
  const endpoint = `/internal/v1/projects/${projectId}/revisions/${revisionId}/files`;
  const request = (token: string, query = "", method = "GET") =>
    f.app.request(endpoint + query, {
      method,
      headers: { Authorization: `Bearer ${token}` },
    });
  const base = insertKey(f, "service");
  const own = insertKey(f, "service", ["render:project:read"]);
  const other = insertKey(f, "other-account", ["render:project:read"]);
  expect((await request(base.token)).status).toBe(403);
  expect((await request(other.token)).status).toBe(404);
  expect((await request(own.token, "", "POST")).status).toBe(404);
  const listed = await request(own.token, "?limit=1");
  expect(listed.status).toBe(200);
  expect(listed.headers.get("Cache-Control")).toContain("no-store");
  await expect(listed.json()).resolves.toMatchObject({
    projectId,
    revisionId,
    sourceId,
    items: [
      { path: "main.tex", kind: "text", size: Buffer.byteLength(contents) },
    ],
    totalFiles: 1,
    nextOffset: null,
  });
  const read = await request(own.token, "?path=main.tex&offset=3");
  expect(read.status).toBe(200);
  await expect(read.json()).resolves.toMatchObject({
    projectId,
    revisionId,
    sourceId,
    path: "main.tex",
    text: "𝑥",
    offset: 3,
    unit: "utf16",
    totalUnits: 5,
    nextOffset: null,
  });
  const zipPath = endpoint.replace(/files$/, "source.zip");
  const requestZip = (token: string) =>
    f.app.request(zipPath, { headers: { Authorization: `Bearer ${token}` } });
  expect((await requestZip(base.token)).status).toBe(403);
  expect((await requestZip(other.token)).status).toBe(404);
  const downloaded = await requestZip(own.token);
  expect(downloaded.status).toBe(200);
  expect(downloaded.headers.get("Content-Type")).toBe("application/zip");
  expect(downloaded.headers.get("Content-Length")).toBe(String(archive.length));
  expect(downloaded.headers.get("X-Source-Zip-Size")).toBe(
    String(archive.length),
  );
  expect(downloaded.headers.get("ETag")).toBe(`"${sha256}"`);
  expect(downloaded.headers.get("Content-Disposition")).toContain(
    `${revisionId}.zip`,
  );
  expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(archive);
  await rm(join(sourceDirectory, "source.zip"));
  expect((await requestZip(own.token)).status).toBe(410);
});

it("compares the same saved revision file through the Local Gateway and Remote service", async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), "saved-revision-diff-"));
  roots.push(storageRoot);
  const f = fixture({ maxStorage: 2 * 1024 * 1024, maxQueue: 20, storageRoot });
  const origin = "https://latex.example.com";
  const remote = new RemoteRenderService(
    f.database,
    storageRoot,
    "test",
    origin,
  );
  const owner = { userId: "user", scopes: ["mcp:read", "mcp:render"] } as const;
  const projectId = remote.createProject(owner, "Diff Project").id;
  const path = "章 1.tex";
  async function saveRevision(project: string, text: string) {
    const source = await remote.createSource(owner, [
      { path, text },
      { path: "figure.png", text: "binary fixture" },
    ]);
    return remote.attachProjectRevision(owner, {
      projectId: project,
      sourceId: source.id,
      entrypoint: path,
      displayName: "Revision",
      originalFilename: "source.zip",
      outputs: ["pdf"],
    }).id;
  }
  const before = await saveRevision(projectId, "old\n");
  const after = await saveRevision(projectId, `${"𠮷".repeat(2100)}\n`);
  const otherProject = remote.createProject(owner, "Other Project").id;
  const unrelated = await saveRevision(otherProject, "unrelated\n");
  const input = {
    projectId,
    before: { revisionId: before },
    after: { revisionId: after },
    path,
  };
  const timestamp = new Date().toISOString();
  f.database.users.insertInvitation({
    id: "other",
    displayName: "Other",
    role: "user",
    createdBy: "test",
    timestamp,
  });
  f.database.serviceAccounts.insert({
    id: "other-account",
    ownerUserId: "other",
    name: "Other",
    clientType: "generic",
    timestamp,
  });
  const readKey = insertKey(f, "service", ["render:project:read"]);
  const defaultKey = insertKey(f, "service");
  const otherKey = insertKey(f, "other-account", ["render:project:read"]);
  vi.stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    if (typeof init?.body === "string")
      headers.set("Content-Length", String(Buffer.byteLength(init.body)));
    const request = new Request(url, { ...init, headers });
    const route = gatewayRoute(url.pathname, request.method);
    if (typeof route !== "object") throw new Error("Missing Gateway route");
    const response = await proxyGatewayJson({
      ...route,
      request,
      requestId: "revision-diff-fixture",
      fetchUpstream: (target, options) =>
        Promise.resolve(f.app.request(target, options)),
    });
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    return response;
  });
  const compare = (token: string, args: Record<string, unknown> = input) =>
    new RendererClient(origin, token).runAuthoringOperation(
      "get_project_revision_diff",
      args,
    );
  const first = await remote.getProjectRevisionDiff(owner, input);
  expect(first.unit).toBe("utf16");
  if (first.nextOffset === null) throw new Error("Expected a second diff page");
  await expect(compare(readKey.token)).resolves.toEqual(first);
  const next = { ...input, offset: first.nextOffset };
  await expect(compare(readKey.token, next)).resolves.toEqual(
    await remote.getProjectRevisionDiff(owner, next),
  );
  await expect(
    compare(readKey.token, { ...input, path: "figure.png" }),
  ).resolves.toMatchObject({ kind: "binary", text: "", nextOffset: null });
  await expect(compare(defaultKey.token)).rejects.toMatchObject({
    status: 403,
    code: "INSUFFICIENT_SCOPE",
  });
  const unavailableRevision = {
    status: 404,
    code: "PROJECT_REVISION_NOT_FOUND",
  };
  await expect(compare(otherKey.token)).rejects.toMatchObject(
    unavailableRevision,
  );
  await expect(
    compare(readKey.token, { ...input, after: { revisionId: unrelated } }),
  ).rejects.toMatchObject(unavailableRevision);
  await expect(
    compare(readKey.token, { ...input, path: "missing.tex" }),
  ).rejects.toMatchObject({
    status: 404,
    code: "SOURCE_FILE_NOT_FOUND",
  });
  await expect(
    compare(readKey.token, { ...input, offset: -1 }),
  ).rejects.toMatchObject({
    status: 400,
    code: "INVALID_REQUEST",
  });
});

it("enforces the state and cleanup scope split and reuses Project state and retention rules", async () => {
  const f = fixture({ maxStorage: 10000, maxQueue: 20 });
  const timestamp = new Date().toISOString();
  const projectId = `project_${"1".repeat(32)}`;
  const oldRevision = `revision_${"2".repeat(32)}`;
  const latest = `revision_${"3".repeat(32)}`;
  const sourceId = readySource(f.database);
  f.database.projects.insert({
    id: projectId,
    ownerUserId: "user",
    displayName: "Project",
    timestamp,
  });
  for (const id of [oldRevision, latest]) {
    f.database.projects.insertRevision({
      id,
      projectId,
      sourceId,
      displayName: "Revision",
      originalFilename: "main.tex",
      entrypoint: id === latest ? "main.tex" : "old.tex",
      timestamp,
    });
  }
  f.database.raw
    .prepare(
      `INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at)
     VALUES ('other','other-subject','other@example.test','Other','user','active',1,'test',?,?)`,
    )
    .run(timestamp, timestamp);
  f.database.serviceAccounts.insert({
    id: "other-account",
    ownerUserId: "other",
    name: "Other",
    clientType: "generic",
    timestamp,
  });
  const render = insertKey(f, "service", ["render:create"]);
  const stateRead = insertKey(f, "service", ["render:project:state:read"]);
  const stateWrite = insertKey(f, "service", ["render:project:state:write"]);
  const projectRead = insertKey(f, "service", ["render:project:read"]);
  const cleanup = insertKey(f, "service", ["render:project:delete"]);
  const outsider = insertKey(f, "other-account", [
    "render:create",
    "render:project:state:read",
    "render:project:state:write",
    "render:project:read",
    "render:project:delete",
  ]);
  const { jobId } = (
    await f.service.create(
      f.apiKeys.authenticate(render.token),
      { sourceId, project: { projectId, revisionId: latest } },
      "saved-revision-pdf-review-2026",
    )
  ).value;
  f.database.raw
    .prepare("UPDATE jobs SET status='succeeded',completed_at=? WHERE id=?")
    .run(timestamp, jobId);
  const pdfSha256 = "a".repeat(64);
  f.database.artifacts.insert({
    id: "review-pdf",
    job_id: jobId,
    type: "pdf",
    relative_path: "result.pdf",
    storage_generation: null,
    size: 1,
    sha256: pdfSha256,
    created_at: timestamp,
  });
  const request = (
    token: string,
    method: string,
    suffix: string,
    body?: object,
  ) =>
    f.app.request(`/internal/v1/projects/${projectId}${suffix}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const conflictReply = await f.app.request(
    "/internal/v1/projects/" + projectId + "/output-retention",
    {
      method: "PATCH",
      headers: {
        Authorization: "Bearer " + stateWrite.token,
        "Content-Type": "application/json",
        "Accept-Language": "ja",
      },
      body: JSON.stringify({ change: "all", planHash: "0".repeat(64) }),
    },
  );
  expect(conflictReply.status).toBe(409);
  expect(await conflictReply.json()).toMatchObject({
    error: {
      code: "RETENTION_CHANGED",
      message: "最新の保存計画を再確認してください。",
    },
  });
  const condition = {
    kind: "preserve",
    basis: "user_specified",
    text: "Keep the layout",
  };
  const conditions = { expectedVersion: 0, entries: [condition] };
  const adoption = { revisionId: latest, expectedRevisionId: null };
  const review = {
    jobId,
    revisionId: latest,
    pdfSha256,
    conditionsVersion: 1,
    guideVersion: null,
    checks: [{ type: "visual", status: "passed", pages: [1] }],
  };
  const selection = { revisionIds: [oldRevision] };
  const protection = { revisionId: oldRevision, protected: true };
  const denied: [string, string, string, object?][] = [
    [stateWrite.token, "GET", "/output-retention"],
    [stateRead.token, "PATCH", "/output-retention", { change: "release-all" }],
    [stateWrite.token, "GET", "/document-state"],
    [stateRead.token, "PATCH", "/document-state/conditions", conditions],
    [render.token, "POST", "/document-state/adoption", adoption],
    [stateWrite.token, "GET", "/pdf-reviews"],
    [stateRead.token, "POST", "/pdf-reviews", review],
    [stateRead.token, "GET", "/storage-usage"],
    [projectRead.token, "POST", "/revision-protection", protection],
    [cleanup.token, "POST", "/revision-cleanup/plan", selection],
    [
      render.token,
      "POST",
      "/revision-cleanup/apply",
      { ...selection, planHash: "0".repeat(64) },
    ],
  ];
  for (const [token, method, path, body] of denied) {
    expect((await request(token, method, path, body)).status, path).toBe(403);
    expect(
      (await request(outsider.token, method, path, body)).status,
      path,
    ).toBe(404);
  }
  const call = async (
    token: string,
    method: string,
    path: string,
    body?: object,
  ) => {
    const result = await request(token, method, path, body);
    expect(result.status, path).toBe(200);
    return (await result.json()) as unknown;
  };
  await expect(
    call(stateWrite.token, "PATCH", "/document-state/conditions", conditions),
  ).resolves.toEqual({
    projectId,
    version: 1,
    entries: [condition],
    changed: true,
  });
  const conflict = await request(
    stateWrite.token,
    "PATCH",
    "/document-state/conditions",
    conditions,
  );
  expect(conflict.status).toBe(409);
  await expect(conflict.json()).resolves.toMatchObject({
    error: { code: "DOCUMENT_CONDITIONS_CONFLICT", currentVersion: 1 },
  });
  await expect(
    call(stateWrite.token, "POST", "/document-state/adoption", adoption),
  ).resolves.toEqual({ projectId, adoptedRevisionId: latest });
  const history = encodeURIComponent(
    JSON.stringify({ revisionId: latest, offset: 0 }),
  );
  await expect(
    call(
      stateRead.token,
      "GET",
      `/document-state?conditionsVersion=1&history=${history}`,
    ),
  ).resolves.toMatchObject({
    projectId,
    adoptedRevisionId: latest,
    conditions: { version: 1, entries: [condition] },
    revisionChanges: { revisionId: latest, items: [], nextOffset: null },
  });
  const insertChange = f.database.raw.prepare(`
    INSERT INTO project_revision_changes
      (id,project_id,revision_id,parent_revision_id,draft_version,conditions_version,description,created_at)
    VALUES (?,?,?,?,?,1,'Edit',?)
  `);
  for (let draftVersion = 1; draftVersion <= 21; draftVersion++) {
    const createdAt = new Date(
      Date.parse(timestamp) + draftVersion,
    ).toISOString();
    insertChange.run(
      `draft-${draftVersion}`,
      projectId,
      latest,
      oldRevision,
      draftVersion,
      createdAt,
    );
  }
  insertChange.run(
    "direct",
    projectId,
    latest,
    oldRevision,
    null,
    new Date(Date.parse(timestamp) + 22).toISOString(),
  );
  const readHistory = (options: {
    offset?: number;
    includeDirectEdits?: boolean;
  }) => {
    const query = new URLSearchParams({
      history: JSON.stringify({ revisionId: latest, ...options }),
    });
    return call(stateRead.token, "GET", `/document-state?${query.toString()}`);
  };
  const draftItems = Array.from({ length: 21 }, (_, index) => ({
    draftVersion: 21 - index,
  }));
  await expect(readHistory({})).resolves.toMatchObject({
    revisionChanges: { items: draftItems.slice(0, 20), nextOffset: 20 },
  });
  await expect(readHistory({ offset: 20 })).resolves.toMatchObject({
    revisionChanges: { items: draftItems.slice(20), nextOffset: null },
  });
  await expect(
    readHistory({ includeDirectEdits: true }),
  ).resolves.toMatchObject({
    revisionChanges: {
      items: [{ draftVersion: null }, ...draftItems.slice(0, 19)],
      nextOffset: 20,
    },
  });
  expect(
    (await request(stateRead.token, "GET", "/document-state?history=%7B"))
      .status,
  ).toBe(400);
  const wrongPdf = await request(stateWrite.token, "POST", "/pdf-reviews", {
    ...review,
    pdfSha256: "b".repeat(64),
  });
  expect(wrongPdf.status).toBe(409);
  await expect(
    call(stateWrite.token, "POST", "/pdf-reviews", review),
  ).resolves.toMatchObject({ review: { projectId, ...review } });
  await expect(
    call(stateRead.token, "GET", "/pdf-reviews?offset=0"),
  ).resolves.toMatchObject({ projectId, items: [review], nextOffset: null });
  await expect(
    call(projectRead.token, "GET", "/storage-usage"),
  ).resolves.toMatchObject({
    projectId,
    project: { sourceCount: 1, sourceBytes: 1 },
    user: { quotaBytes: 10000 },
  });

  const plan = async () =>
    (await call(
      projectRead.token,
      "POST",
      "/revision-cleanup/plan",
      selection,
    )) as {
      planHash: string;
      entries: { reasons: string[] }[];
    };
  const original = await plan();
  expect(original.entries[0]?.reasons).toEqual([]);
  await expect(
    call(render.token, "POST", "/revision-protection", protection),
  ).resolves.toEqual({ projectId, ...protection });
  expect((await plan()).entries[0]?.reasons).toEqual(["protected"]);
  const stale = await request(
    cleanup.token,
    "POST",
    "/revision-cleanup/apply",
    { ...selection, planHash: original.planHash },
  );
  expect(stale.status).toBe(409);
  await expect(stale.json()).resolves.toMatchObject({
    error: {
      code: "REVISION_CLEANUP_CHANGED",
      cleanupRetention: {
        retainedRevisions: [
          { revisionId: oldRevision, reasons: ["protected"] },
        ],
      },
    },
  });
  await call(render.token, "POST", "/revision-protection", {
    ...protection,
    protected: false,
  });
  const confirmation = { ...selection, planHash: (await plan()).planHash };
  const apply = () =>
    request(cleanup.token, "POST", "/revision-cleanup/apply", confirmation);
  const status = `/revision-cleanup/status?planHash=${confirmation.planHash}`;
  const readStatus = () => call(projectRead.token, "GET", status);
  await expect(readStatus()).resolves.toEqual({ cleanup: null });
  f.database.raw
    .exec(`CREATE TRIGGER reject_cleanup_receipt BEFORE INSERT ON idempotency_records
    BEGIN SELECT RAISE(ABORT, 'simulated receipt failure'); END`);
  expect((await apply()).status).toBe(500);
  expect(f.database.projects.revisionOwned(oldRevision, "user")).toBeDefined();
  await expect(readStatus()).resolves.toEqual({ cleanup: null });
  f.database.raw.exec("DROP TRIGGER reject_cleanup_receipt");

  const tools = rendererApiAuthoringTools();
  const previousReceipt =
    tools.apply_project_revision_cleanup.outputSchema.shape.result
      .unwrap()
      .omit({ retainedSources: true })
      .strict();
  const previousStatus =
    tools.get_project_revision_cleanup_status.outputSchema.shape.result
      .unwrap()
      .extend({ cleanup: previousReceipt.nullable() });
  const legacyResult = {
    projectId,
    removed: [oldRevision],
    estimatedSourceBytes: 0,
  };
  const firstApply = await apply();
  expect(firstApply.status).toBe(200);
  expect(previousReceipt.parse(await firstApply.json())).toEqual(legacyResult);
  expect(previousStatus.parse(await readStatus())).toEqual({
    cleanup: legacyResult,
  });

  const result = {
    ...legacyResult,
    retainedSources: [
      {
        sourceId,
        reasons: ["revision_reference", "job_reference", "source_expiry"],
      },
    ],
  };
  expect(previousReceipt.safeParse(result).success).toBe(false);
  expect(previousStatus.safeParse({ cleanup: result }).success).toBe(false);
  vi.stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    if (typeof init?.body === "string")
      headers.set("Content-Length", String(Buffer.byteLength(init.body)));
    const request = new Request(url, { ...init, headers });
    const route = gatewayRoute(url.pathname, request.method);
    if (typeof route !== "object") throw new Error("Missing Gateway route");
    return proxyGatewayJson({
      ...route,
      request,
      requestId: "revision-cleanup-fixture",
      fetchUpstream: (target, options) =>
        Promise.resolve(f.app.request(target, options)),
    });
  });
  const writeClient = new RendererClient("https://example.com", cleanup.token);
  const readClient = new RendererClient(
    "https://example.com",
    projectRead.token,
  );
  await expect(
    writeClient.runAuthoringOperation("apply_project_revision_cleanup", {
      projectId,
      ...confirmation,
    }),
  ).resolves.toEqual(result);
  await expect(
    readClient.runAuthoringOperation("get_project_revision_cleanup_status", {
      projectId,
      planHash: confirmation.planHash,
    }),
  ).resolves.toEqual({ cleanup: result });

  expect((await request(cleanup.token, "GET", status)).status).toBe(403);
  expect((await request(outsider.token, "GET", status)).status).toBe(404);
  expect(previousReceipt.parse(await (await apply()).json())).toEqual(
    legacyResult,
  );
  expect(previousStatus.parse(await readStatus())).toEqual({
    cleanup: legacyResult,
  });
  const audit = f.database.raw.prepare(
    "SELECT id FROM audit_logs WHERE action='project.revisions_removed' AND target_id=?",
  );
  expect(audit.all(projectId)).toHaveLength(1);
  expect(
    f.database.projects.revisionOwned(oldRevision, "user"),
  ).toBeUndefined();
  f.database.raw
    .prepare("UPDATE idempotency_records SET expires_at=? WHERE resource_id=?")
    .run("2000-01-01T00:00:00.000Z", projectId);
  await expect(readStatus()).resolves.toEqual({ cleanup: null });
  expect((await apply()).status).toBe(404);
});

it("requires an authorized rendering key to disclose the effective ZIP limits", async () => {
  const f = fixture({ maxStorage: 100, maxQueue: 20 });
  const key = insertKey(f, "service");
  const anonymous = await f.app.request("/internal/v1/source-tickets");
  expect(anonymous.status).toBe(401);
  const response = await f.app.request("/internal/v1/source-tickets", {
    headers: { Authorization: `Bearer ${key.token}` },
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  await expect(response.json()).resolves.toEqual({
    maxUploadBytes: 20 * 1024 ** 2,
    maxExtractedBytes: 100 * 1024 ** 2,
    maxFileCount: 500,
    maxZipEntries: 1000,
  });
});

it("opens, edits, previews and saves a draft across the Gateway with explicit scopes", async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), "render-authoring-"));
  roots.push(storageRoot);
  const f = fixture({ maxStorage: 2 * 1024 * 1024, maxQueue: 20, storageRoot });
  const projectId = `project_${"3".repeat(32)}`;
  f.database.projects.insert({
    id: projectId,
    ownerUserId: "user",
    displayName: "Draft",
    timestamp: new Date().toISOString(),
  });
  const base = insertKey(f, "service");
  const reader = insertKey(f, "service", ["render:draft:read"]);
  const writer = insertKey(f, "service", ["render:draft:write"]);
  const previewKey = insertKey(f, "service", [
    "render:create",
    "render:draft:write",
  ]);
  const timestamp = new Date().toISOString();
  f.database.serviceAccounts.insert({
    id: "web",
    ownerUserId: "user",
    name: "Web",
    clientType: "generic",
    timestamp,
  });
  const web = insertKey(f, "web", ["render:create", "render:draft:write"]);
  f.database.raw
    .prepare(
      `INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at)
     VALUES ('other','other-subject','other@example.test','Other','user','active',1,'test',?,?)`,
    )
    .run(timestamp, timestamp);
  f.database.serviceAccounts.insert({
    id: "other-account",
    ownerUserId: "other",
    name: "Other",
    clientType: "generic",
    timestamp,
  });
  const other = insertKey(f, "other-account", [
    "render:create",
    "render:read:own",
    "render:draft:write",
  ]);
  const text = "% " + "shared draft ".repeat(350);
  async function call(token: string, suffix = "", data?: object) {
    const url = new URL(
      `https://renderer.example.test/api/v1/projects/${projectId}/draft${suffix}`,
    );
    const body = data === undefined ? undefined : JSON.stringify(data);
    const method = body === undefined ? "GET" : "POST";
    const route = gatewayRoute(url.pathname, method);
    if (typeof route !== "object") throw new Error("Missing Gateway route");
    const response = await proxyGatewayJson({
      ...route,
      requestId: "authoring-test",
      request: new Request(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined
            ? {}
            : {
                "Content-Type": "application/json",
                "Content-Length": String(Buffer.byteLength(body)),
              }),
        },
        ...(body === undefined ? {} : { body }),
      }),
      fetchUpstream: async (target, init) => await f.app.request(target, init),
    });
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    return {
      status: response.status,
      value: (await response.json()) as unknown,
    };
  }
  await expect(call(base.token)).resolves.toMatchObject({ status: 403 });
  await expect(call(writer.token)).resolves.toMatchObject({ status: 403 });
  await expect(call(reader.token)).resolves.toEqual({
    status: 200,
    value: { draft: null },
  });
  await expect(call(reader.token, "/open", {})).resolves.toMatchObject({
    status: 403,
  });
  const opened = await call(writer.token, "/open", {});
  expect(opened).toMatchObject({
    status: 200,
    value: { draft: { version: 1 } },
  });
  const changes = {
    version: 1,
    idempotencyKey: "draft-authoring-key-2026",
    files: [{ path: "main.tex", text }],
  };
  const applied = await call(writer.token, "/changes", changes);
  expect(applied).toMatchObject({
    status: 200,
    value: { version: 2, changedPaths: ["main.tex"] },
  });
  await expect(call(writer.token, "/changes", changes)).resolves.toEqual(
    applied,
  );
  await expect(
    call(writer.token, "/changes", {
      ...changes,
      idempotencyKey: "another-authoring-key-2026",
    }),
  ).resolves.toMatchObject({
    status: 409,
    value: { error: { code: "DRAFT_VERSION_CONFLICT", currentVersion: 2 } },
  });
  await expect(
    call(reader.token, "/file?version=2&path=main.tex"),
  ).resolves.toMatchObject({
    status: 200,
    value: { text: text.slice(0, 4000), nextOffset: 4000 },
  });
  const preview = { version: 2 };
  await expect(call(writer.token, "/preview", preview)).resolves.toMatchObject({
    status: 403,
  });
  await expect(call(base.token, "/preview", preview)).resolves.toMatchObject({
    status: 403,
  });
  await expect(call(other.token, "/preview", preview)).resolves.toMatchObject({
    status: 404,
  });
  await expect(
    call(previewKey.token, "/preview", { version: 1 }),
  ).resolves.toMatchObject({ status: 409 });
  const { jobId } = await f.service.createDraftPreview(
    f.apiKeys.authenticate(web.token),
    projectId,
    preview.version,
  );
  await expect(call(previewKey.token, "/preview", preview)).resolves.toEqual({
    status: 200,
    value: { jobId, version: 2, reused: true },
  });
  expect(f.database.jobs.countActive()).toBe(1);
  const ticket = (token: string, id = jobId) =>
    f.app.request(`/internal/v1/jobs/${id}/ticket`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
  expect((await ticket(base.token)).status).toBe(404);
  expect((await ticket(writer.token)).status).toBe(403);
  expect((await ticket(other.token)).status).toBe(404);
  const access = await ticket(previewKey.token);
  expect(access.status).toBe(200);
  const grant = (await access.json()) as { jobTicket: string };
  for (const scope of ["status", "download"] as const)
    await expect(
      f.tickets.verify(grant.jobTicket, scope, jobId),
    ).resolves.toMatchObject({
      api_key_id: previewKey.id,
      draft_preview: true,
    });
  for (const scope of ["cancel", "delete", "upload"] as const)
    await expect(
      f.tickets.verify(grant.jobTicket, scope, jobId),
    ).rejects.toMatchObject({
      code: "TICKET_SCOPE_MISSING",
    });
  f.database.raw
    .prepare("UPDATE api_keys SET scopes_json=? WHERE id=?")
    .run(JSON.stringify(["render:create", "render:read:own"]), previewKey.id);
  await expect(
    f.tickets.verify(grant.jobTicket, "download", jobId),
  ).rejects.toMatchObject({ code: "JOB_NOT_FOUND" });
  expect((await ticket(previewKey.token)).status).toBe(404);
  await expect(
    call(writer.token, "/save", { version: 2, displayName: "Reviewed" }),
  ).resolves.toMatchObject({
    status: 200,
    value: { revision: { projectId, revisionNumber: 1 } },
  });
});

it("inspects only the exact PDF of a job owned by an explicitly authorized key", async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), "render-pdf-quality-"));
  roots.push(storageRoot);
  const f = fixture({ maxStorage: 100, maxQueue: 20, storageRoot });
  const owner = insertKey(f, "service", [
    "render:create",
    "render:pdf:inspect",
  ]);
  const unrelated = insertKey(f, "service", ["render:pdf:inspect"]);
  const old = insertKey(f, "service");
  const { jobId } = (
    await f.service.create(
      f.apiKeys.authenticate(owner.token),
      { sourceId: readySource(f.database) },
      "inspect-job-key-2026",
    )
  ).value;
  const timestamp = new Date().toISOString();
  f.database.raw
    .prepare("UPDATE jobs SET status='succeeded',completed_at=? WHERE id=?")
    .run(timestamp, jobId);
  const sha256 = "a".repeat(64);
  f.database.artifacts.insert({
    id: "pdf-fixture",
    job_id: jobId,
    type: "pdf",
    relative_path: "result.pdf",
    storage_generation: null,
    size: 1,
    sha256,
    created_at: timestamp,
  });
  const path = `/internal/v1/jobs/${jobId}/pdf-inspection`;
  const request = (token: string, requestInspection = false, digest = sha256) =>
    f.app.request(requestInspection ? path : `${path}?pdfSha256=${digest}`, {
      method: requestInspection ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(requestInspection
        ? { body: JSON.stringify({ pdfSha256: digest }) }
        : {}),
    });
  expect((await request(old.token, true)).status).toBe(403);
  expect((await request(unrelated.token, true)).status).toBe(404);
  expect((await request(owner.token, true, "b".repeat(64))).status).toBe(409);
  const result = await request(owner.token, true);
  expect(result.status).toBe(200);
  await expect(result.json()).resolves.toMatchObject({
    jobId,
    pdfSha256: sha256,
    state: "queued",
  });
  await expect((await request(owner.token)).json()).resolves.toMatchObject({
    state: "queued",
  });
  expect(f.database.jobs.countActive()).toBe(0);
  expect(
    f.database.raw.prepare("SELECT COUNT(*) count FROM pdf_inspections").get(),
  ).toEqual({ count: 1 });
});

describe("render ticket admission", () => {
  it("accepts both signatures after a switch until the old ID is revoked", async () => {
    const f = fixture({ maxStorage: 100, maxQueue: 20 });
    const {
      value: { jobId, jobTicket },
    } = await f.service.create(
      f.actor,
      { sourceId: readySource(f.database) },
      "rotation-ticket-fixture",
    );
    const next = new TicketService(
      f.database,
      "latex-renderer",
      "latex-render",
      { kid: "next", secret: Buffer.alloc(32, 9) },
      [{ kid: "v1", secret: Buffer.alloc(32, 8) }],
    );
    const renderer = createRendererApp({
      database: f.database,
      tickets: next,
      storageRoot: process.cwd(),
      maxUploadBytes: 1024,
      minFreeStorageBytes: 0,
      artifactRetentionHours: 24,
    });
    vi.stubGlobal("fetch", (input: string, init: RequestInit) =>
      renderer.request(input, init),
    );
    const probe = (kid: string, value: number) =>
      probeTicket(
        { read: () => Promise.resolve(Buffer.alloc(32, value)) },
        kid,
        TicketService,
      );
    await probe("v1", 8);
    await probe("next", 9);
    await expect(probe("next", 8)).rejects.toThrow("hostFailure");
    const fresh = await next.issueJob({ ...f.actor, jobId }, "render:create");
    for (const token of [jobTicket, fresh])
      await expect(next.verify(token, "status", jobId)).resolves.toMatchObject({
        job_id: jobId,
      });
    f.database.security.revokeTicketKey(
      "v1",
      "leak",
      new Date(Date.now() + 3600000).toISOString(),
      new Date().toISOString(),
    );
    await expect(probe("v1", 8)).rejects.toThrow("hostFailure");
    await expect(next.verify(jobTicket, "status", jobId)).rejects.toMatchObject(
      { code: "TICKET_REVOKED" },
    );
    await expect(next.verify(fresh, "status", jobId)).resolves.toMatchObject({
      job_id: jobId,
    });
    // Earlier releases saved the offset as entered.
    const saveExpiry = (minutes: number, offsetHours: number) => {
      const local = Date.now() + minutes * 60_000 + offsetHours * 3_600_000;
      const offset =
        (offsetHours < 0 ? "-" : "+") +
        String(Math.abs(offsetHours)).padStart(2, "0") +
        ":00";
      f.database.raw
        .prepare("UPDATE revoked_tickets SET expires_at=?")
        .run(new Date(local).toISOString().replace("Z", offset));
    };
    saveExpiry(60, -8);
    await expect(next.verify(jobTicket, "status", jobId)).rejects.toMatchObject(
      { code: "TICKET_REVOKED" },
    );
    saveExpiry(-60, 9);
    await expect(
      next.verify(jobTicket, "status", jobId),
    ).resolves.toMatchObject({ job_id: jobId });
  });
  it.each(["legacy", "source"] as const)(
    "binds the %s creation ticket to render:create for a create-only key",
    async (mode) => {
      const f = fixture({ maxStorage: 100, maxQueue: 20 });
      const key = insertKey(f, "service", ["render:create"]);
      const input =
        mode === "legacy"
          ? { size: 1, sha256: "b".repeat(64) }
          : { sourceId: readySource(f.database) };
      const {
        value: { jobId, jobTicket },
      } = await f.service.create(
        f.apiKeys.authenticate(key.token),
        input,
        "create-only-job-ticket-fixture",
      );
      for (const scope of ["status", "download"] as const) {
        await expect(
          f.tickets.verify(jobTicket, scope, jobId),
        ).resolves.toMatchObject({
          api_key_id: key.id,
          auth_scope: "render:create",
        });
      }
      f.database.raw
        .prepare("UPDATE api_keys SET scopes_json=? WHERE id=?")
        .run('["render:read:own"]', key.id);
      for (const scope of ["status", "download"] as const) {
        await expect(
          f.tickets.verify(jobTicket, scope, jobId),
        ).rejects.toMatchObject({
          code: "JOB_NOT_FOUND",
          status: 404,
        });
      }
    },
  );

  it("accepts legacy Job tickets within 30 minutes and rejects unknown authorization claims", async () => {
    const f = fixture({ maxStorage: 100, maxQueue: 20 });
    const {
      value: { jobId },
    } = await f.service.create(
      f.actor,
      { sourceId: readySource(f.database) },
      "legacy-job-ticket-fixture",
    );
    f.database.raw
      .prepare("UPDATE api_keys SET scopes_json='[]' WHERE id=?")
      .run(f.actor.apiKeyId);
    const now = Math.floor(Date.now() / 1000);
    const sign = (issuedAt: number, claims: { auth_scope?: unknown } = {}) =>
      new SignJWT({
        job_id: jobId,
        user_id: f.actor.userId,
        service_account_id: f.actor.serviceAccountId,
        api_key_id: f.actor.apiKeyId,
        user_security_version: f.actor.userSecurityVersion,
        service_account_security_version: f.actor.serviceAccountSecurityVersion,
        scopes: ["status", "download"],
        ...claims,
      })
        .setProtectedHeader({ alg: "HS256", typ: "JWT", kid: "v1" })
        .setIssuer("latex-renderer")
        .setAudience("latex-render")
        .setIssuedAt(issuedAt)
        .setExpirationTime(now + 60)
        .setJti("legacy-job-ticket-fixture")
        .sign(Buffer.alloc(32, 8));
    const legacy = await sign(now - 60);
    await expect(
      f.tickets.verify(legacy, "status", jobId),
    ).resolves.toMatchObject({
      job_id: jobId,
    });
    await expect(
      f.tickets.verify(await sign(now - 1801), "status", jobId),
    ).rejects.toMatchObject({ code: "INVALID_TICKET", status: 401 });
    for (const auth_scope of ["render:project:read", null]) {
      await expect(
        f.tickets.verify(await sign(now, { auth_scope }), "status", jobId),
      ).rejects.toMatchObject({ code: "INVALID_TICKET_CLAIMS", status: 401 });
    }
  });

  it.each(["legacy", "source"] as const)(
    "keeps %s Job renewal and replay bound to its original API key over HTTP",
    async (mode) => {
      const f = fixture({ maxStorage: 100, maxQueue: 20 }),
        { database, tickets, apiKeys, app } = f,
        keyA = insertKey(f, "service"),
        keyB = insertKey(f, "service"),
        timestamp = new Date().toISOString();
      database.serviceAccounts.insert({
        id: "other_service",
        ownerUserId: "user",
        name: "Other service",
        clientType: "generic",
        timestamp,
      });
      const otherKey = insertKey(f, "other_service"),
        body =
          mode === "legacy"
            ? { size: 1, sha256: "b".repeat(64) }
            : { sourceId: readySource(database) },
        request = (token: string, path: string, replayKey?: string) =>
          app.request(`/internal/v1/${path}`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              ...(replayKey === undefined
                ? {}
                : {
                    "Content-Type": "application/json",
                    "Idempotency-Key": replayKey,
                  }),
            },
            ...(replayKey === undefined ? {} : { body: JSON.stringify(body) }),
          }),
        key = `original-${mode}-123456789`,
        created = await request(keyA.token, "render-tickets", key);
      expect(created.status).toBe(201);
      const original = (await created.json()) as {
        jobId: string;
        jobTicket: string;
      };
      await expect(
        tickets.verify(original.jobTicket, "status", original.jobId),
      ).resolves.toMatchObject({ api_key_id: keyA.id });

      for (const denied of [keyB, otherKey]) {
        for (const response of [
          await request(denied.token, `jobs/${original.jobId}/ticket`),
          // Same-Service-Account idempotency replay must not mint an unusable ticket.
          ...(denied === keyB
            ? [await request(denied.token, "render-tickets", key)]
            : []),
        ]) {
          expect(response.status).toBe(404);
          expect(await response.json()).toEqual({
            error: {
              code: "JOB_NOT_FOUND",
              message: "Job does not exist",
              requestId: expect.any(String) as unknown,
            },
          });
        }
      }
      const mismatched = await tickets.issueJob(
        {
          jobId: original.jobId,
          userId: "user",
          serviceAccountId: "service",
          apiKeyId: keyB.id,
          userSecurityVersion: 1,
          serviceAccountSecurityVersion: 1,
        },
        "render:create",
      );
      await expect(
        tickets.verify(mismatched, "status", original.jobId),
      ).rejects.toMatchObject({ code: "JOB_NOT_FOUND", status: 404 });

      for (const response of [
        await request(keyA.token, `jobs/${original.jobId}/ticket`),
        await request(keyA.token, "render-tickets", key),
      ]) {
        expect(response.status).toBe(200);
        const renewed = (await response.json()) as { jobTicket: string };
        await expect(
          tickets.verify(renewed.jobTicket, "status", original.jobId),
        ).resolves.toMatchObject({ api_key_id: keyA.id });
      }
      // Source sharing is unchanged: B can create its own Job with a new key.
      const own = await request(keyB.token, "render-tickets", `new-${key}`);
      expect(own.status).toBe(201);
      const owned = (await own.json()) as { jobId: string; jobTicket: string };
      expect(owned.jobId).not.toBe(original.jobId);
      await expect(
        tickets.verify(owned.jobTicket, "status", owned.jobId),
      ).resolves.toMatchObject({ api_key_id: keyB.id });
      expect(
        (await request(keyB.token, `jobs/${owned.jobId}/ticket`)).status,
      ).toBe(200);

      database.raw
        .prepare("UPDATE api_keys SET revoked_at=? WHERE id=?")
        .run(timestamp, keyA.id);
      expect(() => apiKeys.authenticate(keyA.token)).toThrow(/revoked/);
      expect(
        (await request(keyA.token, `jobs/${original.jobId}/ticket`)).status,
      ).toBe(401);
      expect((await request(keyA.token, "render-tickets", key)).status).toBe(
        401,
      );
      await expect(
        tickets.verify(original.jobTicket, "status", original.jobId),
      ).rejects.toMatchObject({ code: "TICKET_SUBJECT_INACTIVE", status: 401 });
      expect(
        (await request(keyB.token, `jobs/${original.jobId}/ticket`)).status,
      ).toBe(404);
      expect(database.jobs.countActive()).toBe(2);
    },
  );

  it("keeps administrative wildcard keys out of ordinary history, creation and ticket renewal", async () => {
    const f = fixture({ maxStorage: 100, maxQueue: 20 });
    const key = insertKey(f, "service", ["admin:*"], "admin");
    for (const [method, path] of [
      ["GET", "jobs"],
      ["GET", "projects"],
      ["POST", "render-tickets"],
      ["POST", "jobs/example/ticket"],
    ] as const) {
      const response = await f.app.request("/internal/v1/" + path, {
        method,
        headers: { Authorization: "Bearer " + key.token },
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: { code: "INSUFFICIENT_SCOPE" },
      });
    }
  });

  it("keeps a queued Job and its replay accessible only to the active successor of its original key", async () => {
    const f = fixture({ maxStorage: 100, maxQueue: 20 });
    const { database, service, tickets, apiKeys } = f;
    const original = insertKey(f, "service");
    const independent = insertKey(f, "service");
    const sourceId = readySource(database);
    const projectId = `project_${"1".repeat(32)}`;
    const revisionId = `revision_${"2".repeat(32)}`;
    const timestamp = new Date().toISOString();
    database.serviceAccounts.insert({
      id: "other-service",
      ownerUserId: "user",
      name: "Other Service",
      clientType: "generic",
      timestamp,
    });
    const sameOwner = insertKey(f, "other-service");
    database.projects.insert({
      id: projectId,
      ownerUserId: "user",
      displayName: "Shared",
      timestamp,
    });
    database.projects.insertRevision({
      id: revisionId,
      projectId,
      sourceId,
      displayName: "Revision",
      originalFilename: "main.tex",
      entrypoint: "main.tex",
      timestamp,
    });
    const input = { sourceId, project: { projectId, revisionId } };
    const idempotencyKey = "rotation-in-progress-123456789";
    const created = await service.create(
      apiKeys.authenticate(original.token),
      input,
      idempotencyKey,
    );
    const { jobId, jobTicket } = created.value;
    expect(database.jobs.getVisible(jobId)?.status).toBe("queued");
    const actions = new AdminApiKeysService({ database, apiKeys });
    const owner = {
      type: "user",
      id: "user",
      userId: "user",
      role: "owner",
    } as const;
    const rotated = actions.rotate(owner, original.id);
    for (const [token, detailAccess] of [
      [independent.token, "different_connection"],
      [sameOwner.token, "different_connection"],
      [rotated.apiKey, "available"],
    ] as const) {
      const account = await f.app.request("/internal/v1/jobs?status=queued", {
        headers: { Authorization: "Bearer " + token },
      });
      expect(await account.json()).toMatchObject({
        items: [{ id: jobId, detailAccess }],
      });
    }
    const history = async (token: string) => {
      const response = await f.app.request(
        `/internal/v1/projects/${projectId}/revisions/${revisionId}/jobs`,
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      expect(response.status).toBe(200);
      return (await response.json()) as unknown;
    };

    expect(database.jobs.getVisible(jobId)?.api_key_id).toBe(original.id);
    await expect(history(independent.token)).resolves.toMatchObject({
      items: [{ id: jobId, detailAccess: "different_connection" }],
    });
    await expect(history(sameOwner.token)).resolves.toMatchObject({
      items: [{ id: jobId, detailAccess: "different_connection" }],
    });
    await expect(history(rotated.apiKey)).resolves.toMatchObject({
      items: [{ id: jobId, detailAccess: "available" }],
    });
    expect(database.worker.subjectState(jobId)).toMatchObject({
      user_status: "active",
      sa_status: "active",
      revoked_at: null,
    });
    expect(() => actions.rotate(owner, original.id)).toThrow();
    expect(() => apiKeys.authenticate(original.token)).toThrow(/revoked/);
    await expect(
      tickets.verify(jobTicket, "status", jobId),
    ).rejects.toMatchObject({ code: "TICKET_SUBJECT_INACTIVE" });
    await expect(
      service.renewForApiKey(apiKeys.authenticate(independent.token), jobId),
    ).rejects.toMatchObject({ code: "JOB_NOT_FOUND" });
    const sharedSourceJob = await service.create(
      apiKeys.authenticate(sameOwner.token),
      input,
      "rotation-shared-source-fixture",
    );
    expect(sharedSourceJob.value.jobId).not.toBe(jobId);
    expect(database.jobs.getVisible(sharedSourceJob.value.jobId)).toMatchObject(
      {
        source_id: sourceId,
        project_revision_id: revisionId,
        api_key_id: sameOwner.id,
      },
    );
    const successor = apiKeys.authenticate(rotated.apiKey);
    const replayed = await service.create(successor, input, idempotencyKey);
    expect(replayed).toMatchObject({ status: 200, value: { jobId } });
    await expect(
      tickets.verify(replayed.value.jobTicket, "status", jobId),
    ).resolves.toMatchObject({ api_key_id: rotated.id });

    const latest = actions.rotate(owner, rotated.id);
    const access = await service.renewForApiKey(
      apiKeys.authenticate(latest.apiKey),
      jobId,
    );
    await expect(
      tickets.verify(access.jobTicket, "download", jobId),
    ).resolves.toMatchObject({ api_key_id: latest.id });
    await expect(
      tickets.verify(replayed.value.jobTicket, "status", jobId),
    ).rejects.toMatchObject({ code: "TICKET_SUBJECT_INACTIVE" });
    actions.revoke(owner, latest.id);
    await expect(
      tickets.verify(access.jobTicket, "status", jobId),
    ).rejects.toMatchObject({ code: "TICKET_SUBJECT_INACTIVE" });
    expect(database.worker.subjectState(jobId)).toBeUndefined();
    expect(
      database.apiKeys.activeJobIdentity(original.id, new Date().toISOString()),
    ).toBeUndefined();
  });

  it("lets the successor manage existing Jobs through the CLI and Local MCP client paths", async () => {
    const storageRoot = await mkdtemp(join(tmpdir(), "rotated-job-"));
    roots.push(storageRoot);
    const f = fixture({ maxStorage: 100, maxQueue: 20, storageRoot });
    const { database, service, apiKeys, tickets } = f;
    const original = insertKey(f, "service");
    const independent = insertKey(f, "service");
    const timestamp = new Date().toISOString();
    database.users.insertInvitation({
      id: "other-user",
      email: "other-rotation@example.test",
      role: "user",
      displayName: "Other",
      createdBy: "fixture",
      timestamp,
    });
    for (const [id, ownerUserId] of [
      ["same-user-account", "user"],
      ["other-account", "other-user"],
    ] as const) {
      database.serviceAccounts.insert({
        id,
        ownerUserId,
        name: id,
        clientType: "generic",
        timestamp,
      });
    }
    const sameUser = insertKey(f, "same-user-account");
    const otherUser = insertKey(f, "other-account");
    const sourceId = readySource(database);
    const actor = apiKeys.authenticate(original.token);
    const completed = (
      await service.create(actor, { sourceId }, "rotation-completed-fixture")
    ).value;
    const queued = (
      await service.create(actor, { sourceId }, "rotation-queued-fixture")
    ).value;
    database.raw
      .prepare("UPDATE jobs SET status='succeeded',completed_at=? WHERE id=?")
      .run(timestamp, completed.jobId);
    const pdf = Buffer.from("%PDF-1.7\nfixture\n");
    const artifact = {
      id: "rotation-artifact",
      job_id: completed.jobId,
      type: "pdf",
      relative_path: "result.pdf",
      size: pdf.length,
      sha256: createHash("sha256").update(pdf).digest("hex"),
      created_at: timestamp,
    };
    database.artifacts.insert(artifact);
    const path = artifactStoragePath(storageRoot, artifact);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, pdf);
    const admissionAudit = () =>
      database.raw
        .prepare(
          "SELECT * FROM audit_logs WHERE target_id=? AND action='render.queued'",
        )
        .get(completed.jobId);
    const beforeRotation = admissionAudit();
    expect(beforeRotation).toMatchObject({
      actor_id: "service",
      actor_type: "service_account",
    });
    const admin = {
      type: "user",
      id: "user",
      userId: "user",
      role: "owner",
    } as const;
    const keys = new AdminApiKeysService({ database, apiKeys });
    const successor = keys.rotate(admin, original.id);

    const origin = "https://latex.example.com";
    const renderer = createRendererApp({
      database,
      tickets,
      storageRoot,
      maxUploadBytes: 1024,
      minFreeStorageBytes: 0,
      artifactRetentionHours: 24,
    });
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        expect(url.origin).toBe(origin);
        const route = gatewayRoute(url.pathname, request.method);
        return typeof route === "object"
          ? await proxyGatewayJson({
              ...route,
              requestId: "rotation-fixture",
              request,
              fetchUpstream: async (target, options) =>
                await f.app.request(target, options),
            })
          : await renderer.request(request);
      },
    );
    const oldClient = new RendererClient(origin, original.token);
    await expect(getJob(oldClient, completed.jobId)).rejects.toMatchObject({
      status: 401,
    });
    await expect(
      oldClient.job(completed.jobId, completed.jobTicket),
    ).rejects.toMatchObject({ code: "TICKET_SUBJECT_INACTIVE" });
    await expect(
      oldClient.action(queued.jobId, queued.jobTicket, "cancel"),
    ).rejects.toMatchObject({ code: "TICKET_SUBJECT_INACTIVE" });
    for (const key of [independent, sameUser, otherUser]) {
      const unrelated = new RendererClient(origin, key.token);
      await expect(getJob(unrelated, completed.jobId)).rejects.toMatchObject({
        code: "JOB_NOT_FOUND",
      });
    }
    const client = new RendererClient(origin, successor.apiKey);
    const operations = createMcpOperations({
      clientFactory: () => Promise.resolve(client),
    });
    await expect(
      operations.getRenderStatus(queued.jobId),
    ).resolves.toMatchObject({
      success: true,
      result: { job: { id: queued.jobId, status: "queued" } },
    });
    await expect(getJob(client, completed.jobId)).resolves.toMatchObject({
      id: completed.jobId,
      status: "succeeded",
    });
    const output = join(storageRoot, "download");
    const downloaded = await downloadJobArtifacts(
      client,
      completed.jobId,
      output,
    );
    expect(downloaded.job.id).toBe(completed.jobId);
    expect(await readFile(join(output, "result.pdf"))).toEqual(pdf);
    const remote = new RemoteRenderService(
      database,
      storageRoot,
      "test",
      origin,
    );
    const oauthOwner = { userId: actor.userId, scopes: ["mcp"] } as const;
    expect(() => remote.job(oauthOwner, completed.jobId)).toThrow(
      expect.objectContaining({ code: "JOB_NOT_FOUND" }),
    );
    await expect(
      remote.artifact(oauthOwner, completed.jobId, "result.pdf"),
    ).rejects.toMatchObject({ code: "JOB_NOT_FOUND" });
    expect(() => remote.cancel(oauthOwner, queued.jobId)).toThrow(
      expect.objectContaining({ code: "JOB_NOT_FOUND" }),
    );
    expect(() => remote.delete(oauthOwner, completed.jobId)).toThrow(
      expect.objectContaining({ code: "JOB_NOT_FOUND" }),
    );
    expect(database.jobs.getVisible(completed.jobId)).toMatchObject({
      user_id: "user",
      service_account_id: "service",
      api_key_id: original.id,
    });
    expect(admissionAudit()).toEqual(beforeRotation);
    await expect(operations.cancelRender(queued.jobId)).resolves.toMatchObject({
      success: true,
      result: { requested: true },
    });
    await expect(
      operations.deleteRender(completed.jobId),
    ).resolves.toMatchObject({
      success: true,
      result: { requested: true },
    });
    expect(database.jobs.get(queued.jobId)?.cancel_requested_at).toEqual(
      expect.any(String),
    );
    expect(database.jobs.get(completed.jobId)?.status).toBe("deleting");
  });

  it("lets the hidden key of the update check delete its own job", async () => {
    const f = fixture({ maxStorage: 100, maxQueue: 20 });
    const { database, service, apiKeys, tickets } = f;
    const key = insertKey(f, "service");
    const {
      value: { jobId },
    } = await service.create(
      apiKeys.authenticate(key.token),
      { sourceId: readySource(database) },
      "production-smoke-fixture",
    );
    database.raw
      .prepare(
        "UPDATE service_accounts SET purpose='production-smoke' WHERE id='service'",
      )
      .run();
    expect(database.apiKeys.get(key.id)).toBeUndefined();
    const { jobTicket } = await service.renewForApiKey(
      apiKeys.authenticate(key.token),
      jobId,
    );
    for (const scope of ["cancel", "delete"] as const)
      await expect(
        tickets.verify(jobTicket, scope, jobId),
      ).resolves.toMatchObject({ api_key_id: key.id });
  });

  it("denies renewal without the read scope and denies queued work and tickets after account disable", async () => {
    const f = fixture({ maxStorage: 100, maxQueue: 20 });
    const { database, service, apiKeys, tickets } = f;
    const original = insertKey(f, "service");
    const {
      value: { jobId },
    } = await service.create(
      apiKeys.authenticate(original.token),
      { sourceId: readySource(database) },
      "rotation-scope-fixture",
    );
    const keys = new AdminApiKeysService({ database, apiKeys });
    const admin = {
      type: "user",
      id: "user",
      userId: "user",
      role: "owner",
    } as const;
    const successor = keys.rotate(admin, original.id);
    const { jobTicket } = await service.renewForApiKey(
      apiKeys.authenticate(successor.apiKey),
      jobId,
    );
    const updateScopes = database.raw.prepare(
      "UPDATE api_keys SET scopes_json=? WHERE id=?",
    );
    const renew = () =>
      f.app.request(`/internal/v1/jobs/${jobId}/ticket`, {
        method: "POST",
        headers: { Authorization: `Bearer ${successor.apiKey}` },
      });
    for (const scope of ["status", "download"] as const) {
      await expect(
        tickets.verify(jobTicket, scope, jobId),
      ).resolves.toMatchObject({
        api_key_id: successor.id,
        auth_scope: "render:read:own",
      });
    }
    updateScopes.run('["render:create"]', successor.id);
    expect((await renew()).status).toBe(403);
    for (const scope of ["status", "download"] as const) {
      await expect(
        tickets.verify(jobTicket, scope, jobId),
      ).rejects.toMatchObject({ code: "JOB_NOT_FOUND", status: 404 });
    }
    updateScopes.run('["render:read:own"]', successor.id);
    expect(database.worker.subjectState(jobId)).toBeUndefined();
    const renewed = await renew();
    expect(renewed.status).toBe(200);
    const readOnly = ((await renewed.json()) as { jobTicket: string })
      .jobTicket;
    const tools = localOperationAvailability(["render:read:own"], true);
    for (const operation of ["cancel", "delete"] as const) {
      expect(tools[operation + "_render"]).toMatchObject({
        status: "missing_scope",
        missingScopes: ["render:create"],
      });
      for (const token of [jobTicket, readOnly])
        await expect(
          tickets.verify(token, operation, jobId),
        ).rejects.toMatchObject({ code: "TICKET_SCOPE_MISSING", status: 403 });
    }
    await expect(
      tickets.verify(readOnly, "download", jobId),
    ).resolves.toMatchObject({ scopes: ["status", "download"] });
    updateScopes.run('["render:create","render:read:own"]', successor.id);
    expect(
      database.serviceAccounts.setStatus(
        "service",
        "disabled",
        new Date().toISOString(),
      ),
    ).toBe(1);
    const disabled = await renew();
    expect(disabled.status).toBe(403);
    await expect(disabled.json()).resolves.toMatchObject({
      error: { code: "ACCOUNT_DISABLED" },
    });
    await expect(
      tickets.verify(jobTicket, "status", jobId),
    ).rejects.toMatchObject({ code: "TICKET_SUBJECT_INACTIVE" });
    expect(database.worker.subjectState(jobId)?.sa_status).toBe("disabled");
  });

  it("allows the successor's SVG retry while rejecting an unrelated key without side effects", async () => {
    const f = fixture({ maxStorage: 100, maxQueue: 20 }),
      { database, service, tickets, apiKeys } = f,
      original = insertKey(f, "service"),
      actor = apiKeys.authenticate(original.token),
      keyB = insertKey(f, actor.serviceAccountId),
      actorB = f.apiKeys.authenticate(keyB.token),
      created = await service.create(
        actor,
        { sourceId: readySource(database), outputs: ["pdf", "svg"] },
        "svg-original-123456789",
      ),
      jobId = created.value.jobId,
      timestamp = new Date().toISOString();
    database.worker.claimNext("worker", timestamp, "2099-01-01T00:00:00.000Z");
    expect(
      database.outputStages.initialize(jobId, "worker", 1, "fixture"),
    ).toBe(true);
    database.worker.transitionOwned(
      jobId,
      "worker",
      1,
      ["validating"],
      "running",
      timestamp,
    );
    expect(database.outputStages.start(jobId, "pdf", "worker", 1)).toBe(true);
    expect(
      database.outputStages.completePdf(jobId, "worker", 1, {
        storageGeneration: 1,
        sha256: "a".repeat(64),
        synctexSha256: "c".repeat(64),
        synctexBytes: 1,
        completedAt: timestamp,
      }),
    ).toBe(true);
    database.artifacts.insert({
      id: "artifact_pdf",
      job_id: jobId,
      type: "pdf",
      relative_path: "result.pdf",
      storage_generation: 1,
      size: 1,
      sha256: "a".repeat(64),
      created_at: timestamp,
    });
    database.worker.transitionOwned(
      jobId,
      "worker",
      1,
      ["running"],
      "failed",
      timestamp,
      {
        completed_at: timestamp,
        lease_owner: null,
        lease_expires_at: null,
        output_size: 1,
      },
    );
    const admin = {
      type: "user",
      id: "user",
      userId: "user",
      role: "owner",
    } as const;
    const rotated = new AdminApiKeysService({ database, apiKeys }).rotate(
      admin,
      original.id,
    );
    const successor = apiKeys.authenticate(rotated.apiKey);
    const snapshot = () => ({
        job: database.jobs.getOwned(
          jobId,
          actor.userId,
          actor.serviceAccountId,
        ),
        stages: database.outputStages.checkpoint(jobId),
        audit: database.raw
          .prepare("SELECT * FROM audit_logs ORDER BY id")
          .all(),
        idempotency: database.raw
          .prepare("SELECT * FROM idempotency_records ORDER BY key_hash")
          .all(),
      }),
      before = snapshot(),
      retryKey = "svg-retry-123456789";
    await expect(
      service.create(actorB, { retrySvgJobId: jobId }, retryKey),
    ).rejects.toMatchObject({ code: "JOB_NOT_FOUND", status: 404 });
    expect(snapshot()).toEqual(before);
    const first = await service.create(
      successor,
      { retrySvgJobId: jobId },
      retryKey,
    );
    expect(first.status).toBe(202);
    expect(first.value).toMatchObject({
      job: { id: jobId, stages: { svg: { status: "queued", attempt: 2 } } },
    });
    await expect(
      tickets.verify(first.value.jobTicket, "status", jobId),
    ).resolves.toMatchObject({
      api_key_id: successor.apiKeyId,
      auth_scope: "render:create",
    });
    const queued = snapshot();
    await expect(
      service.create(actorB, { retrySvgJobId: jobId }, retryKey),
    ).rejects.toMatchObject({ code: "JOB_NOT_FOUND", status: 404 });
    expect(snapshot()).toEqual(queued);
    expect(
      (await service.create(successor, { retrySvgJobId: jobId }, retryKey))
        .status,
    ).toBe(200);
    expect(database.outputStages.publicState(jobId)?.svg).toMatchObject({
      status: "queued",
      attempt: 2,
    });
  });

  it("rejects a request that would cross the user storage boundary", async () => {
    const { database, service, actor } = fixture({
      maxStorage: 10,
      maxQueue: 10,
    });
    database.jobs.insertReserved({
      id: "job_00000000000000000000000000000000",
      userId: actor.userId,
      serviceAccountId: actor.serviceAccountId,
      apiKeyId: actor.apiKeyId,
      rendererVersion: "test",
      sourceSize: 8,
      sourceSha256: "0".repeat(64),
      timestamp: new Date().toISOString(),
      reservedOutputBytes: 0,
    });
    await expect(
      service.create(
        actor,
        { size: 3, sha256: "a".repeat(64) },
        "quota-boundary-123456",
      ),
    ).rejects.toMatchObject({ code: "USER_STORAGE_QUOTA", status: 429 });
  });

  it("replays only a still-usable upload reservation and never mints a replacement nonce", async () => {
    const { database, service, actor, tickets } = fixture({
      maxStorage: 100,
      maxQueue: 1,
    });
    const first = await service.create(
      actor,
      { size: 1, sha256: "b".repeat(64) },
      "idempotent-render-123456",
    );
    const repeated = await service.create(
      actor,
      { size: 1, sha256: "b".repeat(64), outputs: ["pdf"] },
      "idempotent-render-123456",
    );
    expect(repeated.status).toBe(200);
    expect(repeated.value.jobId).toBe(first.value.jobId);
    if (
      !("uploadTicket" in repeated.value) ||
      typeof repeated.value.uploadTicket !== "string"
    )
      throw new Error("Legacy upload ticket is missing");
    await expect(
      tickets.verify(repeated.value.uploadTicket, "upload", first.value.jobId),
    ).resolves.toMatchObject({
      nonce: database.security.latestUsableNonce(
        first.value.jobId,
        new Date().toISOString(),
      ),
    });

    database.raw
      .prepare(
        "UPDATE used_nonces SET state='consumed',expires_at=? WHERE job_id=?",
      )
      .run(new Date(Date.now() - 1_000).toISOString(), first.value.jobId);
    await expect(
      service.create(
        actor,
        { size: 1, sha256: "b".repeat(64) },
        "idempotent-render-123456",
      ),
    ).rejects.toMatchObject({
      code: "IDEMPOTENT_RESOURCE_GONE",
      status: 410,
    });
    expect(
      (
        database.raw
          .prepare("SELECT COUNT(*) AS count FROM used_nonces WHERE job_id=?")
          .get(first.value.jobId) as { count: number }
      ).count,
    ).toBe(1);
  });

  it("atomically enforces the global queue limit across database connections", async () => {
    const {
      services,
      actor,
      databases: connections,
    } = await concurrentFixture({
      maxStorage: 100,
      maxQueue: 1,
    });
    const results = await Promise.allSettled(
      services.map((service, index) =>
        service.create(
          actor,
          { size: 1, sha256: String(index + 1).repeat(64) },
          `concurrent-global-${index}-123456`,
        ),
      ),
    );
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(rejectionCodes(results)).toEqual(["QUEUE_FULL"]);
    expect(connections[0].jobs.countActive()).toBe(1);
  });

  it("atomically enforces five active jobs per service account", async () => {
    const {
      services,
      actor,
      databases: connections,
    } = await concurrentFixture({
      maxStorage: 100,
      maxQueue: 20,
    });
    const timestamp = new Date().toISOString();
    for (let index = 0; index < 4; index += 1)
      connections[0].jobs.insertReserved({
        id: `job_${String(index).padStart(32, "0")}`,
        userId: actor.userId,
        serviceAccountId: actor.serviceAccountId,
        apiKeyId: actor.apiKeyId,
        rendererVersion: "test",
        sourceSize: 1,
        sourceSha256: "f".repeat(64),
        timestamp,
        reservedOutputBytes: 0,
      });
    const results = await Promise.allSettled(
      services.map((service, index) =>
        service.create(
          actor,
          { size: 1, sha256: String(index + 2).repeat(64) },
          `concurrent-account-${index}-123456`,
        ),
      ),
    );
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(rejectionCodes(results)).toEqual(["ACCOUNT_QUEUE_LIMIT"]);
    expect(
      connections[0].jobs.countActiveForServiceAccount(actor.serviceAccountId),
    ).toBe(5);
  });

  it.each([
    [undefined, 5],
    [2, 2],
    [7, 7],
  ] as const)(
    "applies the configured service account pending job limit (%s)",
    async (configured, limit) => {
      const { database, service, actor } = fixture({
        maxStorage: 100,
        maxQueue: 20,
      });
      const timestamp = new Date().toISOString();
      if (configured !== undefined)
        database.settings.upsert(
          "max_service_account_active_jobs",
          configured,
          "test",
          timestamp,
        );
      for (let index = 0; index < limit; index += 1)
        await service.create(
          actor,
          { size: 1, sha256: String(index + 1).repeat(64) },
          `account-limit-${index}-123456`,
        );
      const rejected = service.create(
        actor,
        { size: 1, sha256: "e".repeat(64) },
        "account-limit-over-123456",
      );
      await expect(rejected).rejects.toMatchObject({
        code: "ACCOUNT_QUEUE_LIMIT",
        status: 429,
      });
      await expect(rejected).rejects.toThrow("max_service_account_active_jobs");
      expect(
        database.jobs.countActiveForServiceAccount(actor.serviceAccountId),
      ).toBe(limit);
    },
  );

  it.each(["max_user_active_jobs", "max_user_storage_bytes"] as const)(
    "serializes the last reservation under the account override for %s",
    async (key) => {
      const mib = 1024 ** 2;
      const {
        services,
        actor,
        databases: [database],
      } = await concurrentFixture({
        maxStorage: 512 * mib,
        maxQueue: 20,
        maxOutput: 60 * mib,
      });
      database.settings.setUserLimit(
        actor.userId,
        key,
        key === "max_user_active_jobs" ? 1 : 100 * mib,
        false,
      );
      const results = await Promise.allSettled(
        services.map((service, index) =>
          service.create(
            actor,
            { size: 1, sha256: String(index + 3).repeat(64) },
            `override-concurrency-${index}`,
          ),
        ),
      );
      expect(rejectionCodes(results)).toEqual([
        key === "max_user_active_jobs"
          ? "USER_QUEUE_LIMIT"
          : "USER_STORAGE_QUOTA",
      ]);
      expect(database.jobs.countActiveForUser(actor.userId)).toBe(1);
      expect(database.jobs.storageUsageForUser(actor.userId)).toBe(
        60 * mib + 1,
      );
    },
  );

  it("preserves reservations and replays after an account goes over quota", async () => {
    const mib = 1024 ** 2;
    const { database, service, actor } = fixture({
      maxStorage: 100 * mib,
      maxQueue: 20,
      maxOutput: 60 * mib,
    });
    database.settings.upsert(
      "max_user_active_jobs",
      1,
      "test",
      new Date().toISOString(),
    );
    database.settings.setUserLimit(
      actor.userId,
      "max_user_active_jobs",
      3,
      true,
    );
    database.settings.setUserLimit(
      actor.userId,
      "max_user_storage_bytes",
      200 * mib,
      true,
    );
    const create = (n: number) =>
      service.create(
        actor,
        { size: 1, sha256: String(n).repeat(64) },
        `override-replay-request-${n}`,
      );
    await create(1);
    await create(2);
    database.settings.setUserLimit(
      actor.userId,
      "max_user_storage_bytes",
      100 * mib,
      false,
    );
    database.settings.setUserLimit(
      actor.userId,
      "max_user_active_jobs",
      1,
      false,
    );
    await expect(create(1)).resolves.toBeDefined();
    await expect(create(3)).rejects.toMatchObject({
      code: "USER_QUEUE_LIMIT",
      status: 429,
    });
    database.settings.setUserLimit(
      actor.userId,
      "max_user_active_jobs",
      3,
      true,
    );
    await expect(create(3)).rejects.toMatchObject({
      code: "USER_STORAGE_QUOTA",
      status: 429,
      details: { used: 120 * mib + 2, maximum: 100 * mib },
    });
    expect(database.jobs.countActiveForUser(actor.userId)).toBe(2);
    expect(database.jobs.storageUsageForUser(actor.userId)).toBe(120 * mib + 2);
  });

  it("atomically reserves per-user storage across database connections", async () => {
    const {
      services,
      actor,
      databases: connections,
    } = await concurrentFixture({
      maxStorage: 10,
      maxQueue: 20,
    });
    const results = await Promise.allSettled(
      services.map((service, index) =>
        service.create(
          actor,
          { size: 6, sha256: String(index + 3).repeat(64) },
          `concurrent-storage-${index}-123456`,
        ),
      ),
    );
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(rejectionCodes(results)).toEqual(["USER_STORAGE_QUOTA"]);
    expect(connections[0].jobs.storageUsageForUser(actor.userId)).toBe(7);
  });

  it("enforces the active Job limit across a user's service accounts", async () => {
    const { database, service, actor } = fixture({
      maxStorage: 100,
      maxQueue: 20,
    });
    const timestamp = new Date().toISOString();
    database.settings.upsert("max_user_active_jobs", 1, "test", timestamp);
    database.jobs.insertReserved({
      id: `job_${"c".repeat(32)}`,
      userId: actor.userId,
      serviceAccountId: actor.serviceAccountId,
      apiKeyId: actor.apiKeyId,
      rendererVersion: "test",
      sourceSize: 1,
      sourceSha256: "c".repeat(64),
      timestamp,
      reservedOutputBytes: 1,
    });
    database.raw
      .prepare(
        "INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at) VALUES ('service_two','user','Service two','generic','active',1,?,?)",
      )
      .run(timestamp, timestamp);
    database.raw
      .prepare(
        "INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by) VALUES ('key_two','service_two','Key two','prefix-two','hash','v1','[\"render:create\"]',?,'test')",
      )
      .run(timestamp);

    await expect(
      service.create(
        {
          ...actor,
          serviceAccountId: "service_two",
          apiKeyId: "key_two",
        },
        { size: 1, sha256: "d".repeat(64) },
        "user-queue-limit-123456",
      ),
    ).rejects.toMatchObject({ code: "USER_QUEUE_LIMIT", status: 429 });
  });

  it("atomically reserves maximum future output bytes for Source-based Jobs", async () => {
    const {
      services,
      actor,
      databases: connections,
    } = await concurrentFixture({
      maxStorage: 10,
      maxQueue: 20,
      maxOutput: 6,
    });
    const timestamp = new Date().toISOString(),
      sourceId = `source_${"e".repeat(32)}`;
    connections[0].sources.insertReserved({
      id: sourceId,
      ownerUserId: actor.userId,
      size: 1,
      sha256: "e".repeat(64),
      storageKey: `sources/${sourceId}/source.zip`,
      timestamp,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    connections[0].raw
      .prepare(
        "UPDATE sources SET status='ready',uploaded_at=?,paths_json='[\"main.tex\"]' WHERE id=?",
      )
      .run(timestamp, sourceId);
    const results = await Promise.allSettled(
      services.map((service, index) =>
        service.create(
          actor,
          { sourceId },
          `concurrent-output-${index}-123456`,
        ),
      ),
    );
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(rejectionCodes(results)).toEqual(["USER_STORAGE_QUOTA"]);
    expect(connections[0].jobs.storageUsageForUser(actor.userId)).toBe(7);
  });
});

function fixture(options: {
  maxStorage: number;
  maxQueue: number;
  maxOutput?: number;
  storageRoot?: string;
}) {
  const database = new RendererDatabase(":memory:");
  databases.push(database);
  database.migrate();
  const timestamp = new Date().toISOString();
  database.raw
    .prepare(
      `INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at) VALUES ('user','subject','user@example.test','User','user','active',1,'test',?,?)`,
    )
    .run(timestamp, timestamp);
  database.raw
    .prepare(
      `INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at) VALUES ('service','user','Service','generic','active',1,?,?)`,
    )
    .run(timestamp, timestamp);
  database.raw
    .prepare(
      `INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by) VALUES ('key','service','Key','prefix','hash','v1','["render:create"]',?,'test')`,
    )
    .run(timestamp);
  const actor: AuthenticatedServiceAccount = {
    apiKeyId: "key",
    serviceAccountId: "service",
    userId: "user",
    userSecurityVersion: 1,
    serviceAccountSecurityVersion: 1,
    scopes: ["render:create"],
    keyKind: "render",
  };
  const tickets = new TicketService(
    database,
    "latex-renderer",
    "latex-render",
    { kid: "v1", secret: Buffer.alloc(32, 8) },
    [],
  );
  const apiKeys = new ApiKeyService(
    database,
    new Map([["v1", Buffer.alloc(32, 7)]]),
    "v1",
  );
  const deps = {
    database,
    apiKeys,
    tickets,
    rendererPublicUrl: "https://latex.example.com",
    rendererVersion: "test",
    ...(options.storageRoot === undefined
      ? {}
      : { storageRoot: options.storageRoot }),
    maxUploadBytes: 20 * 1024 * 1024,
    maxOutputBytes: options.maxOutput ?? 1,
    maxQueueLength: options.maxQueue,
    maxUserStorageBytes: options.maxStorage,
  };
  const service = new RenderTicketsService(deps),
    app = createInternalApp(deps);
  return { database, service, actor, tickets, apiKeys, app };
}

function insertKey(
  f: ReturnType<typeof fixture>,
  serviceAccountId: string,
  scopes = ["render:create", "render:read:own"],
  kind: "render" | "admin" = "render",
) {
  const key = f.apiKeys.create(kind);
  f.database.apiKeys.insert({
    id: key.id,
    serviceAccountId,
    name: key.id,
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

function readySource(database: RendererDatabase) {
  const id = `source_${"e".repeat(32)}`,
    timestamp = new Date().toISOString();
  database.sources.insertReserved({
    id,
    ownerUserId: "user",
    size: 1,
    sha256: "e".repeat(64),
    storageKey: `sources/${id}/source.zip`,
    timestamp,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  database.raw
    .prepare(
      "UPDATE sources SET status='ready',uploaded_at=?,paths_json='[\"main.tex\"]' WHERE id=?",
    )
    .run(timestamp, id);
  return id;
}

async function concurrentFixture(options: {
  maxStorage: number;
  maxQueue: number;
  maxOutput?: number;
}) {
  const root = await mkdtemp(join(tmpdir(), "render-admission-"));
  roots.push(root);
  const path = join(root, "renderer.sqlite3"),
    first = new RendererDatabase(path);
  databases.push(first);
  first.migrate();
  const timestamp = new Date().toISOString();
  first.raw
    .prepare(
      `INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at) VALUES ('user','subject','user@example.test','User','user','active',1,'test',?,?)`,
    )
    .run(timestamp, timestamp);
  first.raw
    .prepare(
      `INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at) VALUES ('service','user','Service','generic','active',1,?,?)`,
    )
    .run(timestamp, timestamp);
  first.raw
    .prepare(
      `INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by) VALUES ('key','service','Key','prefix','hash','v1','["render:create"]',?,'test')`,
    )
    .run(timestamp);
  const second = new RendererDatabase(path);
  databases.push(second);
  const actor: AuthenticatedServiceAccount = {
    apiKeyId: "key",
    serviceAccountId: "service",
    userId: "user",
    userSecurityVersion: 1,
    serviceAccountSecurityVersion: 1,
    scopes: ["render:create"],
    keyKind: "render",
  };
  const services = [first, second].map(
    (database) =>
      new RenderTicketsService({
        database,
        apiKeys: {} as never,
        tickets: new TicketService(
          database,
          "latex-renderer",
          "latex-render",
          { kid: "v1", secret: Buffer.alloc(32, 8) },
          [],
        ),
        rendererPublicUrl: "https://latex.example.com",
        rendererVersion: "test",
        maxUploadBytes: 20 * 1024 * 1024,
        maxOutputBytes: options.maxOutput ?? 1,
        maxQueueLength: options.maxQueue,
        maxUserStorageBytes: options.maxStorage,
      }),
  );
  return { services, actor, databases: [first, second] as const };
}

function rejectionCodes(
  results: readonly PromiseSettledResult<unknown>[],
): string[] {
  return results
    .filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    )
    .map((result) => (result.reason as { code?: string }).code ?? "UNKNOWN");
}
