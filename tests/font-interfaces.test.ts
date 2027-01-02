import { zipSingleTex } from "@latex-renderer/shared/source-preflight";
import { sha256Hex } from "@latex-renderer/shared";
import { join } from "node:path";
import {
  mkdirSync,
  openAsBlob,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  pinnedFontIds,
  revisionFontIds,
  type RendererDatabase,
} from "@latex-renderer/database";
import { withZipIntake } from "@latex-renderer/zip-validation";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import { createMcpOperations } from "../packages/mcp-core/src/index.js";
import {
  rendererApiAuthoringTools,
  rendererMcpToolDefinitions,
} from "../packages/contracts/src/renderer-mcp-definitions.js";
import { assertion, createAppApiFixture, mutation } from "./helpers/app-api.js";
import { responseContract } from "./helpers/openapi-response.js";
import { sourcePipelineFixture } from "./helpers/source-pipeline.js";
import { sourceLimitZip } from "./helpers/source-limit-files.js";
import { defined } from "./helpers/assert-defined.js";
import { cli } from "./helpers/cli.js";
import {
  fontRoot as root,
  fontFile as file,
  fontDeclaration as declaration,
  fontUpload,
  metadataFont,
  requiredNames,
} from "./helpers/fonts.js";
import { localOperationAvailability } from "../apps/internal-api/src/local-operation-availability.js";

function sourceFixture(db: RendererDatabase, ownerUserId: string) {
  const id = "source_" + "1".repeat(32);
  const timestamp = new Date().toISOString();
  db.sources.insertReserved({
    id,
    ownerUserId,
    size: 1,
    sha256: "1".repeat(64),
    storageKey: `sources/${id}/source.zip`,
    timestamp,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  db.raw
    .prepare(
      "UPDATE sources SET status='ready',uploaded_at=?,paths_json=? WHERE id=?",
    )
    .run(timestamp, JSON.stringify(["main.tex"]), id);
  return id;
}

const identity = {
  userId: "pipeline_user",
  scopes: ["mcp:read", "mcp:render"],
} as const;
const scopes = [
  "render:fonts:read",
  "render:fonts:write",
  "render:fonts:share",
] as const;

it("checks the session and CSRF before upload, limits streams and hides private originals", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { app, database, root } = createAppApiFixture();
  onTestFinished(() => {
    database.close();
    rmSync(root, { recursive: true, force: true });
  });
  const path = "/app/api/v1/fonts";
  const body = await fontUpload();
  const post = (headers: Record<string, string>, content = body) =>
    new Request("http://localhost" + path, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/octet-stream" },
      body: content,
    });
  for (const [headers, status] of [
    [{}, 401],
    [assertion("user"), 403],
  ] as const) {
    const request = post(headers);
    expect((await app.fetch(request)).status).toBe(status);
    expect(request.bodyUsed).toBe(false);
  }
  const uploaded = await app.fetch(post(mutation("user")));
  expect(uploaded.status).toBe(201);
  const { id, faces } = (await uploaded.json()) as {
    id: string;
    faces: { family: string; style: string }[];
  };
  const headers = assertion("user");
  const list = await app.request(path + "?includeFaces=true", { headers });
  const page = (await list.json()) as { items: unknown[] };
  expect(page.items).toMatchObject([
    {
      id,
      source: "manual",
      faces: faces.map(({ family, style }) => ({ family, style })),
      engines: ["lualatex", "xelatex"],
    },
  ]);
  expect(page.items[0]).not.toHaveProperty("licenseText");
  expect(page.items[0]).not.toHaveProperty("ownerUserId");
  const basic = (await (await app.request(path, { headers })).json()) as {
    items: unknown[];
  };
  expect(basic.items[0]).not.toHaveProperty("source");
  expect(basic.items[0]).not.toHaveProperty("faces");
  const url = path + "/" + id;
  expect((await app.request(url, { headers: assertion("other") })).status).toBe(
    404,
  );
  expect(
    (await app.request(url + "/download", { headers: assertion("user") }))
      .status,
  ).toBe(404);
  const sourceId = sourceFixture(database, "user_one");
  const project = await app.request("/app/api/v1/projects", {
    method: "POST",
    headers: mutation("user"),
    body: JSON.stringify({ displayName: "Example" }),
  });
  const projectId = ((await project.json()) as { id: string }).id;
  const admission = await app.request("/app/api/v1/render-tickets", {
    method: "POST",
    headers: { ...mutation("user"), "Idempotency-Key": "app-font-admission" },
    body: JSON.stringify({
      sourceId,
      projectId,
      entrypoint: "main.tex",
      displayName: "Test",
      originalFilename: "test.zip",
      fontIds: [id],
    }),
  });
  const created = (await admission.json()) as {
    jobId: string;
    revisionId: string;
  };
  expect(admission.status, JSON.stringify(created)).toBe(201);
  expect(revisionFontIds(database, created.revisionId)).toEqual([id]);
  const savedPath =
    "/app/api/v1/projects/" +
    projectId +
    "/revisions/" +
    created.revisionId +
    "/jobs";
  const saved = (token = "user", path = savedPath) =>
    app.request(path + "?pageSize=1&includeFonts=true", {
      headers: assertion(token),
    });
  const recorded = vi.spyOn(database.fonts, "recordedRevisionSelection");
  expect((await saved("other")).status).toBe(404);
  expect(
    (
      await saved(
        "user",
        savedPath.replace(projectId, "project_" + "f".repeat(32)),
      )
    ).status,
  ).toBe(404);
  expect(
    await (await app.request(savedPath, { headers })).json(),
  ).not.toHaveProperty("fontEvidence");
  expect(recorded).not.toHaveBeenCalled();
  const savedResponse = await saved();
  const savedTag = savedResponse.headers.get("ETag");
  expect(
    await responseContract("app")(
      "GET /projects/{id}/revisions/{revisionId}/jobs",
      savedResponse,
      200,
    ),
  ).toMatchObject({
    projectId,
    revisionId: created.revisionId,
    fontEvidence: {
      pinned: {
        status: "recorded",
        items: [
          { id, name: declaration.filename, version: declaration.version },
        ],
      },
    },
  });
  expect(recorded).toHaveBeenCalledWith(created.revisionId, "user_one");
  recorded.mockImplementationOnce(() => {
    throw new Error("read failed");
  });
  const failedRead: unknown = await (await saved()).json();
  expect(failedRead).toMatchObject({ items: [{ id: created.jobId }] });
  expect(failedRead).not.toHaveProperty("fontEvidence");
  recorded.mockRestore();
  const draftPath = "/app/api/v1/projects/" + projectId + "/draft";
  const opened = await app.request(draftPath, {
    method: "POST",
    headers: mutation("user"),
    body: JSON.stringify({ revisionId: created.revisionId }),
  });
  expect(opened.status).toBe(200);
  expect(
    await (
      await app.request(draftPath + "?includeFonts=true", { headers })
    ).json(),
  ).toMatchObject({
    fontIds: [id],
    fontEngines: { [id]: ["lualatex", "xelatex"] },
  });
  expect(
    await (await app.request(draftPath, { headers })).json(),
  ).not.toHaveProperty("fontIds");
  const detail = (token = "user") =>
    app.request("/app/api/v1/jobs/" + created.jobId, {
      headers: assertion(token),
    });
  const pins = vi.spyOn(database.fonts, "recordedSelection");
  const foreign = await detail("other");
  expect(foreign.status).toBe(404);
  expect(await foreign.text()).not.toContain(id);
  expect(pins).not.toHaveBeenCalled();
  const original = await detail();
  const tag = original.headers.get("ETag");
  const result = await responseContract("app")("GET /jobs/{id}", original, 200);
  expect(result).toMatchObject({
    fontIds: [id],
    fontEvidence: {
      pinned: {
        status: "recorded",
        items: [
          { id, name: declaration.filename, version: declaration.version },
        ],
      },
    },
  });
  expect(pins).toHaveBeenCalledWith(created.jobId, "user_one");
  pins.mockImplementationOnce(() => {
    throw new Error("read failed");
  });
  const unavailable: unknown = await (await detail()).json();
  expect(unavailable).toMatchObject({ fontIds: [id] });
  expect(unavailable).not.toHaveProperty("fontEvidence");
  pins.mockRestore();
  const check = await app.request(path + "/check", {
    method: "POST",
    headers: mutation("user"),
    body: JSON.stringify({ projectId, revisionId: created.revisionId }),
  });
  const legacy = (await check.json()) as Record<string, unknown>;
  expect(legacy).toMatchObject({ unavailable: [], truncated: true });
  expect(legacy).not.toHaveProperty("diagnosis");
  const diagnose = (headers: Record<string, string>, extra = {}) =>
    app.request(path + "/check", {
      method: "POST",
      headers,
      body: JSON.stringify({
        projectId,
        revisionId: created.revisionId,
        diagnosis: { characters: "字" },
        ...extra,
      }),
    });
  expect((await diagnose(headers)).status).toBe(403);
  const hidden = await diagnose(mutation("other"));
  expect(hidden.status).toBe(404);
  expect(await hidden.text()).not.toContain(id);
  expect((await diagnose(mutation("user"), { fontIds: [] })).status).toBe(400);
  const extended = await responseContract("app")(
    "POST /fonts/check",
    await diagnose(mutation("user")),
    200,
  );
  expect(extended).toEqual({
    ...legacy,
    diagnosis: { truncated: true, items: [] },
  });
  expect(revisionFontIds(database, created.revisionId)).toEqual([id]);
  const denied = await app.request(path + "/diagnose", {
    method: "POST",
    headers: mutation("user"),
    body: "{}",
  });
  expect(denied.status).toBe(403);
  const tooBig = post(mutation("user"));
  tooBig.headers.set("Content-Length", "40000000");
  const conform = responseContract("app");
  await conform("POST /fonts", await app.fetch(tooBig), 413);
  expect(tooBig.bodyUsed).toBe(false);
  for (let n = 0; n < 8; n++)
    expect(
      (await app.fetch(post(mutation("user"), new Blob(["{}\n"])))).status,
    ).toBe(400);
  const limited = await app.fetch(post(mutation("user")));
  await conform("POST /fonts", limited, 429);
  expect(limited.headers.get("Retry-After")).toBe("60");

  // Management visibility of disabled shared registrations must not carry
  // over to the owner result. The legacy IDs remain unchanged.
  database.raw
    .prepare(
      "UPDATE font_versions SET scope='shared',state='disabled' WHERE id=?",
    )
    .run(id);
  const hiddenRevision = await app.request(
    savedPath + "?pageSize=1&includeFonts=true",
    {
      headers: { ...headers, "If-None-Match": defined(savedTag) },
    },
  );
  expect(hiddenRevision.status).toBe(200);
  expect(await hiddenRevision.json()).not.toHaveProperty("fontEvidence");
  const changed = await app.request("/app/api/v1/jobs/" + created.jobId, {
    headers: { ...headers, "If-None-Match": defined(tag) },
  });
  expect(changed.status).toBe(200);
  const disabled: unknown = await changed.json();
  expect(disabled).toMatchObject({ fontIds: [id] });
  expect(disabled).not.toHaveProperty("fontEvidence");
  // If even one reference becomes inaccessible, return no partial names.
  const other = await app.fetch(post(mutation("other")));
  expect(other.status).toBe(201);
  const privateFont = (await other.json()) as { id: string };
  database.raw
    .prepare("INSERT INTO job_fonts(job_id,font_id) VALUES (?,?)")
    .run(created.jobId, privateFont.id);
  expect(await (await detail()).json()).toMatchObject({
    fontIds: [id, privateFont.id].sort(),
    fontEvidence: { pinned: { status: "not_recorded", items: [] } },
  });
});

it("returns embedded metadata in registered details without changing the declaration or exposing private fonts", async () => {
  const f = await sourcePipelineFixture({}, { authoringScopes: scopes });
  onTestFinished(f.close);
  const licenseText = "Example License\nTerms for <Example>.";
  const data = metadataFont([...requiredNames, [13, licenseText]], 2);
  const font = await f.client.uploadFont(
    declaration,
    new Blob([Uint8Array.from(data)]),
  );
  const expected = {
    ...declaration,
    sha256: sha256Hex(data),
    faces: [
      { version: "", licenseName: "Example License", licenseText, fsType: 2 },
    ],
  };
  expect(font).toMatchObject(expected);
  expect(await f.client.showFont(font.id)).toMatchObject(expected);
  await expect(f.outsider.showFont(font.id)).rejects.toMatchObject({
    code: "FONT_NOT_FOUND",
  });
  const local = createMcpOperations({
    clientFactory: () => Promise.resolve(f.client),
  });
  expect(
    await local.runAuthoringOperation?.("search_fonts", {
      collection: "registered",
      fontId: font.id,
    }),
  ).toMatchObject({
    search: { font: expected },
  });
});

it("streams through the gateway and keeps cursor, administrator and owner boundaries", async () => {
  const f = await sourcePipelineFixture({}, { authoringScopes: scopes });
  onTestFinished(f.close);
  const { client, outsider, database } = f;
  const hold = (run: () => Promise<void>) =>
    withZipIntake(f.storage, identity.userId, { bytes: 1, inodes: 1 }, run);
  await hold(() =>
    hold(async () => {
      const response = await fetch(f.origin + "/api/v1/fonts", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + defined(f.token),
          "Content-Type": "application/octet-stream",
        },
        body: "unread",
      });
      await responseContract("gateway")("POST /api/v1/fonts", response, 503);
      expect(response.headers.get("Retry-After")).toBe("2");
      expect(await response.json()).toMatchObject({
        error: { code: "FONT_UPLOAD_BUSY" },
      });
    }),
  );
  const a = await client.uploadFont(declaration, await openAsBlob(file));
  const b = await client.uploadFont(declaration, await openAsBlob(file));
  expect((await outsider.listFonts()).items).toEqual([]);
  await expect(outsider.showFont(a.id)).rejects.toMatchObject({
    code: "FONT_NOT_FOUND",
  });
  await expect(client.changeFont(a.id, "share")).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  database.raw
    .prepare("UPDATE users SET role='admin' WHERE id=?")
    .run(identity.userId);
  expect((await outsider.listFonts()).items).toEqual([]);
  await client.changeFont(a.id, "share");
  expect((await outsider.showFont(a.id)).scope).toBe("shared");
  const first = await fetch(f.origin + "/api/v1/fonts?pageSize=1", {
    headers: { Authorization: "Bearer " + defined(f.token) },
  });
  const page = (await first.json()) as {
    nextCursor: string;
    items: { id: string }[];
  };
  expect(page.items).toHaveLength(1);
  const second = await client.listFonts(page.nextCursor);
  expect([page.items[0]?.id, second.items[0]?.id]).toEqual([a.id, b.id].sort());
  expect(second.nextCursor).toBeNull();
  const local = createMcpOperations({
    clientFactory: () => Promise.resolve(client),
  });
  expect(
    await local.runAuthoringOperation?.("search_fonts", {
      collection: "registered",
    }),
  ).toMatchObject({
    search: {
      matches: expect.arrayContaining([
        expect.stringContaining(a.id),
      ]) as unknown,
    },
  });
  expect(localOperationAvailability(["render:fonts:read"], true)).toMatchObject(
    {
      search_fonts: {
        status: "missing_scope",
        missingScopes: ["render:create"],
      },
      "search_fonts.registered": { status: "available" },
      "search_fonts.check": {
        status: "missing_scope",
        missingScopes: ["render:project:read"],
      },
    },
  );
  expect(localOperationAvailability([], true).search_fonts?.status).toBe(
    "missing_scope",
  );
  const registered = { collection: "registered", fontId: b.id };
  const detail = await local.runAuthoringOperation?.(
    "search_fonts",
    registered,
  );
  expect(detail).toMatchObject({
    search: {
      font: {
        id: b.id,
        engines: ["lualatex", "xelatex"],
        licenseText: "test\n",
      },
    },
  });
  expect(f.renders.registeredFonts(identity, undefined, b.id)).toEqual(
    (detail as { search: unknown }).search,
  );
  expect(() =>
    f.renders.registeredFonts(
      { ...identity, scopes: ["mcp:render"] },
      undefined,
      b.id,
    ),
  ).toThrow(/mcp:read/);
  expect(() =>
    f.renders.registeredFonts(
      { ...identity, userId: "pipeline_other" },
      undefined,
      b.id,
    ),
  ).toThrow(/unavailable/);
  const lookup = rendererApiAuthoringTools().search_fonts;
  expect(lookup.inputSchema.safeParse(registered).success).toBe(true);
  for (const bad of [
    { ...registered, cursor: "1" },
    { fontId: b.id, query: "X" },
    { collection: "registered", pageSize: 51 },
    { ...registered, query: "X" },
  ])
    expect(lookup.inputSchema.safeParse(bad).success).toBe(false);
  expect(
    lookup.outputSchema.safeParse({
      success: true,
      operation: "search_fonts",
      result: detail,
    }).success,
  ).toBe(true);
  expect(
    await local.runAuthoringOperation?.("search_fonts", {
      collection: "registered",
      pageSize: 1,
    }),
  ).toMatchObject({ search: { nextCursor: page.nextCursor } });
  await client.changeFont(a.id, "disable");
  expect((await outsider.listFonts()).items).toEqual([]);
  await client.changeFont(a.id, "delete");
  await client.changeFont(b.id, "delete");
  expect(
    database.raw
      .prepare(
        "SELECT action FROM audit_logs WHERE target_type='font' AND actor_type='service_account'",
      )
      .all(),
  ).toHaveLength(6);
}, 20000);

it("rejects an unscoped key before reading and charges quota on a scoped upload", async () => {
  const f = await sourcePipelineFixture(
    {},
    { authoringScopes: [], maxUserStorageBytes: 1 },
  );
  onTestFinished(f.close);
  const request = new Request("http://localhost/internal/v1/fonts", {
    method: "POST",
    headers: { Authorization: "Bearer " + defined(f.token) },
    body: "unread",
  });
  expect((await f.internalFetch(request)).status).toBe(403);
  expect(request.bodyUsed).toBe(false);
  f.database.raw
    .prepare("UPDATE api_keys SET scopes_json=?")
    .run(JSON.stringify(scopes));
  await expect(
    f.client.uploadFont(declaration, await openAsBlob(file)),
  ).rejects.toMatchObject({ code: "USER_STORAGE_QUOTA" });
});

it("pins standalone saves, file edits, Draft previews and saves, including disabled inheritance", async () => {
  const f = await sourcePipelineFixture({}, { listenForHttp: false });
  onTestFinished(f.close);
  const { database: db, renders } = f;
  const store = new RendererFontStore(db, f.storage, 20000000, 0);
  const { id } = await store.upload(
    identity.userId,
    declaration,
    readFileSync(file),
  );
  const projectId = renders.createProject(identity, "Fonts").id;
  const source = await renders.createSource(identity, [
    { path: "main.tex", text: "Hello" },
  ]);
  const schema = rendererApiAuthoringTools().search_fonts.inputSchema;
  expect(schema.safeParse({ collection: "registered" }).success).toBe(true);
  expect(renders.registeredFonts(identity).matches[0]).toContain(id);
  const bold = await store.upload(
    identity.userId,
    { ...declaration, filename: "Bold.ttf" },
    readFileSync(root + "LiberationSans-Bold.ttf"),
  );
  const ids = [id, bold.id].sort();
  const remote = rendererMcpToolDefinitions(1024 * 1024).create_render;
  const input = { sourceId: source.id, fontIds: ids };
  expect(remote.inputSchema.parse(input)).toMatchObject(input);
  const job = await renders.createRender(identity, input);
  expect(
    remote.outputSchema.parse({
      success: true,
      operation: "create_render",
      result: { job },
    }),
  ).toMatchObject({ result: { job: { fontIds: ids } } });
  expect(job.fontIds).toEqual(ids);
  const saved = renders.attachProjectRevision(identity, {
    projectId,
    sourceId: source.id,
    entrypoint: "main.tex",
    displayName: "Test",
    originalFilename: "test.zip",
    outputs: ["pdf"],
    fontIds: ids,
  });
  expect(revisionFontIds(db, saved.id)).toEqual(ids);
  const edit = await renders.updateProjectFile(identity, {
    projectId,
    revisionId: saved.id,
    file: { path: "main.tex", text: "Edited" },
  });
  expect(edit.revision.fontIds).toEqual(ids);
  const draft = await renders.startSharedDraft(
    identity,
    projectId,
    edit.revision.id,
  );
  const save = (fontIds?: string[], key = "draft-font-order-1") =>
    renders.persistSharedDraft(
      identity,
      projectId,
      draft.version,
      "Selection",
      undefined,
      undefined,
      key,
      fontIds,
    );
  const reversed = ids.toReversed();
  const selected = await save(reversed);
  expect(reversed).toEqual(ids.toReversed());
  expect(await save(ids)).toEqual(selected);
  await expect(save([id])).rejects.toMatchObject({
    code: "IDEMPOTENCY_CONFLICT",
  });
  // A pre-upgrade receipt still accepts the original request.
  db.raw
    .prepare("UPDATE idempotency_records SET request_hash=? WHERE key_hash=?")
    .run(
      sha256Hex(
        JSON.stringify({
          projectId,
          version: draft.version,
          displayName: "Selection",
          fontIds: reversed,
        }),
      ),
      sha256Hex("draft-font-order-1"),
    );
  expect(await save(reversed)).toEqual(selected);
  expect(await save(undefined, "draft-font-inherit")).toMatchObject({
    fontIds: ids,
  });
  await expect(save([], "draft-font-inherit")).rejects.toMatchObject({
    code: "IDEMPOTENCY_CONFLICT",
  });
  const preview = () =>
    renders.queueSharedDraftPreview(identity, projectId, draft.version);
  expect(pinnedFontIds(db, preview().jobId)).toEqual(ids);
  store.change(identity.userId, id, "disable");
  expect(preview).toThrow(/disabled/);
  const next = await renders.persistSharedDraft(
    identity,
    projectId,
    draft.version,
    "Next",
  );
  expect(next.fontIds).toEqual(ids);
  await expect(
    renders.renderProjectRevision(identity, projectId, next.id),
  ).rejects.toMatchObject({ code: "FONT_DISABLED" });
  const plain = await renders.persistSharedDraft(
    identity,
    projectId,
    draft.version,
    "Plain",
    undefined,
    undefined,
    undefined,
    [],
  );
  expect(plain.fontIds).toEqual([]);
  expect(pinnedFontIds(db, preview().jobId)).toEqual([]);
  expect(() => store.change(identity.userId, id, "delete")).toThrow(/revision/);
});

it("requires explicit CLI confirmation and streams a local file with JSON output", async () => {
  const f = await sourcePipelineFixture({}, { authoringScopes: scopes });
  onTestFinished(f.close);
  const run = async (...args: string[]) =>
    (await cli(f, ["fonts", ...args])).reply;
  const uploaded = await run(
    "upload",
    file,
    "--font-version",
    "1",
    "--license-name",
    "fixture",
    "--license-file",
    root + "LICENSE_LIBERATION",
  );
  expect(uploaded).toMatchObject({ success: true, command: "fonts.upload" });
  const { id } = uploaded.result as { id: string };
  expect(await run("list", "--page-size", "1")).toMatchObject({
    success: true,
    result: { items: [{ id }] },
  });
  for (const action of ["delete", "share"])
    expect(await run(action, id)).toMatchObject({
      success: false,
      error: { code: "CLI_USAGE_ERROR" },
    });
  expect(await run("delete", id, "--yes")).toMatchObject({
    success: true,
    command: "fonts.delete",
  });
}, 60000);

it("serializes disable and delete at admission, rolls back rejected Jobs and binds replay to font IDs", async () => {
  const f = await sourcePipelineFixture({}, { authoringScopes: scopes });
  onTestFinished(f.close);
  const { database: db, client, tickets } = f;
  const sourceId = sourceFixture(db, identity.userId);
  const store = new RendererFontStore(db, f.storage, 20000000, 0);
  const issue = tickets.issueJob.bind(tickets);
  const spy = vi.spyOn(tickets, "issueJob");
  const submit = (fontIds: string[]) =>
    client.createSourceJob(
      sourceId,
      "main.tex",
      "font-admission-0001",
      ["pdf"],
      undefined,
      { fontIds },
    );
  for (const action of ["disable", "delete"] as const) {
    const { id } = await client.uploadFont(declaration, await openAsBlob(file));
    // Pause after the initial Source check and before the admission transaction.
    spy.mockImplementationOnce(async (...args) => {
      const result = await issue(...args);
      store.change(identity.userId, id, action);
      return result;
    });
    await expect(submit([id])).rejects.toMatchObject({
      code: action === "disable" ? "FONT_DISABLED" : "FONT_NOT_FOUND",
    });
    expect(db.raw.prepare("SELECT count(*) AS n FROM jobs").get()?.n).toBe(0);
  }
  const { id } = await client.uploadFont(declaration, await openAsBlob(file));
  await expect(submit(Array<string>(17).fill(id))).rejects.toMatchObject({
    code: "FONT_LIMIT",
  });
  await expect(submit([id, id])).rejects.toMatchObject({
    code: "FONT_CONFLICT",
  });
  const projectId = (await client.createProject("Fonts")).id;
  const revision = await client.attachProjectRevision({
    projectId,
    sourceId,
    entrypoint: "main.tex",
    displayName: "Document",
    originalFilename: "source.zip",
    fontIds: [id],
  });
  expect(revision.fontIds).toEqual([id]);
  expect((await client.getProject(projectId)).latestRevision?.fontIds).toEqual([
    id,
  ]);
  const accepted = await submit([id]);
  const local = createMcpOperations({
    clientFactory: () => Promise.resolve(client),
  });
  const replay = await local.createRenderJob(
    sourceId,
    "main.tex",
    ["pdf"],
    undefined,
    undefined,
    "font-admission-0001",
    [id],
  );
  expect(replay.result?.job).toMatchObject({
    id: accepted.jobId,
    fontIds: [id],
  });
  expect(
    (await client.job(accepted.jobId, accepted.jobTicket)).fontIds,
  ).toEqual([id]);
  await expect(client.changeFont(id, "delete")).rejects.toMatchObject({
    code: "FONT_IN_USE",
  });
  await client.changeFont(id, "disable");
  expect((await submit([id])).jobId).toBe(accepted.jobId);
  await expect(submit([])).rejects.toMatchObject({
    code: "IDEMPOTENCY_CONFLICT",
  });
});

it("sends repeated CLI selections on save and render", async () => {
  const f = await sourcePipelineFixture(
    {},
    { authoringScopes: scopes, sameOriginUploads: true },
  );
  onTestFinished(f.close);
  const projectId = (await f.client.createProject("Fonts")).id;
  const path = join(f.root, "cli.zip");
  writeFileSync(path, sourceLimitZip(1));
  const { id } = await f.client.uploadFont(declaration, await openAsBlob(file));
  const args = ["--engine", "xelatex", "--font", id];
  const saved = await cli(f, ["projects", "save", projectId, path, ...args]);
  expect(saved.reply).toMatchObject({
    success: true,
    result: { revision: { engine: "xelatex", fontIds: [id] } },
  });
  const { source } = saved.reply.result as { source: { sourceId: string } };
  const missing = "font_" + "b".repeat(32);
  const reply = await cli(f, [
    "render",
    "--source",
    source.sourceId,
    ...args,
    "--font",
    missing,
    "--output",
    join(f.root, "result"),
  ]);
  expect(reply.reply).toMatchObject({
    success: false,
    error: { code: "FONT_NOT_FOUND" },
  });
}, 60000);

it.each(["", "/import"])(
  "rechecks credentials after a slow upload before publishing a private file (%s)",
  async (suffix) => {
    const f = await sourcePipelineFixture(
      {},
      { authoringScopes: scopes, listenForHttp: false },
    );
    onTestFinished(f.close);
    const data = readFileSync(file);
    if (suffix)
      f.database.raw
        .prepare("UPDATE users SET role='admin' WHERE id=?")
        .run(identity.userId);
    const header = suffix
      ? {
          format: "font-pack-v1",
          files: [
            { ...declaration, size: data.length, sha256: sha256Hex(data) },
          ],
        }
      : declaration;
    const request = new Request("http://localhost/internal/v1/fonts" + suffix, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + defined(f.token),
        "Content-Type": "application/octet-stream",
      },
      body: new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            f.database.raw
              .prepare("UPDATE api_keys SET scopes_json=?")
              .run(JSON.stringify(suffix ? ["render:fonts:write"] : []));
            controller.enqueue(
              Buffer.concat([Buffer.from(JSON.stringify(header) + "\n"), data]),
            );
            controller.close();
          },
        },
        { highWaterMark: 0 },
      ),
      duplex: "half",
    } as RequestInit);
    const response = await f.internalFetch(request);
    expect(request.bodyUsed).toBe(true);
    expect(response.status).toBe(403);
    expect(f.database.fonts.list(identity.userId)).toEqual([]);
    expect(f.database.jobs.storageUsageForUser(identity.userId)).toBe(0);
  },
);

it("checks Web font samples only for the Source owner with CSRF", async () => {
  const { app, database, root } = createAppApiFixture();
  onTestFinished(() => {
    database.close();
    rmSync(root, { recursive: true, force: true });
  });
  const sourceId = sourceFixture(database, "user_one");
  const directory = join(root, "sources", sourceId);
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, "source.zip"),
    zipSingleTex(
      Buffer.from("\\usepackage{fontspec}\n\\setmainfont{PrivateFace}"),
    ),
  );
  const check = (headers: Record<string, string>, diagnosis: object = {}) =>
    app.request("/app/api/v1/fonts/check", {
      method: "POST",
      headers,
      body: JSON.stringify({
        sourceId,
        entrypoint: "main.tex",
        engine: "xelatex",
        diagnosis,
      }),
    });
  expect((await check(assertion("user"))).status).toBe(403);
  const denied = await check(mutation("other"));
  expect(denied.status).toBe(404);
  expect(await denied.text()).not.toMatch(/PrivateFace|main\.tex|fontspec/);
  expect((await check(mutation("user"), { catalogue: [] })).status).toBe(400);
  expect(
    await responseContract("app")(
      "POST /fonts/check",
      await check(mutation("user")),
      200,
    ),
  ).toMatchObject({
    diagnosis: {
      truncated: false,
      items: [
        {
          state: "tex_environment",
          guidance: { action: "tex_environment", packageId: "fontspec" },
        },
      ],
    },
  });
});
