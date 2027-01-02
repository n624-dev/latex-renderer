import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { buffer } from "node:stream/consumers";
import yazl from "yazl";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  artifactStoragePath,
  ProjectOperations,
  type RendererDatabase,
} from "@latex-renderer/database";
import { assertion, createAppApiFixture, mutation } from "./helpers/app-api.js";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import { previewPng } from "./fixtures/preview-png.js";
import { readZipBytes, readZipTextFiles } from "./fixtures/zip-text-files.mjs";

import { responseContract } from "./helpers/openapi-response.js";

const conform = responseContract("app");
const databases: RendererDatabase[] = [],
  roots: string[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

describe("user Web application API", () => {
  it("reports effective source limits to the signed-in user and enforces them when reserving storage", async () => {
    const limits = {
      maxUploadBytes: 1024,
      maxExtractedBytes: 2048,
      maxFileCount: 110,
      maxZipEntries: 220,
    };
    const { app, database } = setup(limits);
    const session = await app.request("/app/api/v1/me", {
      headers: assertion("user"),
    });
    expect(session.status).toBe(200);
    await expect(session.json()).resolves.toMatchObject({
      sourceLimits: limits,
    });
    const rejected = await app.request("/app/api/v1/source-tickets", {
      method: "POST",
      headers: {
        ...mutation("user"),
        "Idempotency-Key": "oversize-source-limits-regression",
      },
      body: JSON.stringify({
        size: limits.maxUploadBytes + 1,
        sha256: "0".repeat(64),
      }),
    });
    expect(rejected.status).toBe(400);
    expect(
      database.raw.prepare("SELECT COUNT(*) AS count FROM sources").get()
        ?.count,
    ).toBe(0);
  });

  it("replays a Project creation once for the same user and name", async () => {
    const { app, database } = setup();
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const initial = Date.now();
    const create = (displayName: string) =>
      app.request("/app/api/v1/projects", {
        method: "POST",
        headers: {
          ...mutation("user"),
          "Idempotency-Key": "app-project-replay-01",
        },
        body: JSON.stringify({ displayName }),
      });
    const first = await conform("POST /projects", await create("Paper"), 201);
    expect(await conform("POST /projects", await create("Paper"), 201)).toEqual(
      first,
    );
    vi.setSystemTime(initial + 24 * 60 * 60 * 1000 - 1);
    expect(await conform("POST /projects", await create("Paper"), 201)).toEqual(
      first,
    );
    await expect(
      conform("POST /projects", await create("Changed"), 409),
    ).resolves.toMatchObject({
      error: { code: "IDEMPOTENCY_CONFLICT" },
    });
    expect(database.projects.listOwnedPage("user_one").items).toHaveLength(1);
    vi.setSystemTime(initial + 24 * 60 * 60 * 1000);
    expect(
      await conform("POST /projects", await create("Paper"), 201),
    ).not.toEqual(first);
  });

  it.each(["\u0000Leading", "Embedded\u0000Name"])(
    "rejects a Project display name containing NUL (%j) without changing stored names",
    async (displayName) => {
      const { app, database } = setup();
      const send = (method: string, path: string, body: unknown) =>
        app.request("/app/api/v1" + path, {
          method,
          headers: mutation("user"),
          body: JSON.stringify(body),
        });
      const projectCount = () =>
        (
          database.raw
            .prepare("SELECT COUNT(*) AS count FROM projects")
            .get() as { count: number }
        ).count;
      const created = await send("POST", "/projects", {
        displayName: "Stored name",
      });
      const { id } = (await conform("POST /projects", created, 201)) as {
        id: string;
      };
      const before = projectCount();
      await expect(
        conform(
          "POST /projects",
          await send("POST", "/projects", { displayName }),
          400,
        ),
      ).resolves.toMatchObject({ error: { code: "INVALID_REQUEST" } });
      expect(projectCount()).toBe(before);
      await expect(
        conform(
          "PATCH /projects/{id}",
          await send("PATCH", `/projects/${id}`, { displayName }),
          400,
        ),
      ).resolves.toMatchObject({ error: { code: "INVALID_REQUEST" } });
      expect(database.projects.getOwned(id, "user_one")?.display_name).toBe(
        "Stored name",
      );

      // Callers that bypass the HTTP schema receive the same client error.
      const expectClientError = (action: () => unknown) =>
        expect(action).toThrow(
          expect.objectContaining({ code: "INVALID_REQUEST", status: 400 }),
        );
      expectClientError(() =>
        database.projects.rename(
          id,
          "user_one",
          displayName,
          new Date().toISOString(),
        ),
      );
      expectClientError(() =>
        database.projects.insert({
          id: "project_00000000000000000000000000000000",
          ownerUserId: "user_one",
          displayName,
          timestamp: new Date().toISOString(),
        }),
      );
      for (const names of [
        { displayName, originalFilename: "main.zip" },
        { displayName: "Revision", originalFilename: displayName },
      ])
        expectClientError(() =>
          database.projects.insertRevision({
            id: "revision_00000000000000000000000000000000",
            projectId: id,
            sourceId: "source_00000000000000000000000000000000",
            entrypoint: "main.tex",
            timestamp: new Date().toISOString(),
            ...names,
          }),
        );
      expect(projectCount()).toBe(before);
      expect(database.projects.getOwned(id, "user_one")?.display_name).toBe(
        "Stored name",
      );
    },
  );

  it("serves PDF ranges, nested SVG paths, and digest-bound downloads only to the owning user", async () => {
    const { app, database, root } = setup();
    const post = (path: string, body?: string) =>
      app.request("/app/api/v1" + path, {
        method: "POST",
        headers: mutation("user"),
        ...(body === undefined ? {} : { body }),
      });
    const created = await post("/projects", '{"displayName":"Range test"}');
    const { id } = (await conform("POST /projects", created, 201)) as {
      id: string;
    };
    const base = `/projects/${id}/draft`;
    await conform("POST /projects/{id}/draft", await post(base), 200);
    const queued = await post(base + "/preview", '{"version":1}');
    const { jobId } = (await conform(
      "POST /projects/{id}/draft/preview",
      queued,
      202,
    )) as { jobId: string };
    await conform(
      "POST /projects/{id}/draft/preview",
      await post(base + "/preview", '{"version":1}'),
      200,
    );
    const content = Buffer.from("%PDF-test");
    const now = new Date().toISOString();
    database.raw
      .prepare(
        `UPDATE jobs SET status='succeeded',completed_at=?,artifact_retention_hours=72,
        auxiliary_retention_hours=72 WHERE id=?`,
      )
      .run(new Date(Date.now() - 48 * 3_600_000).toISOString(), jobId);
    const row = {
      id: "artifact_range",
      job_id: jobId,
      type: "pdf",
      relative_path: "result.pdf",
      storage_generation: 2,
      size: content.length,
      sha256: createHash("sha256").update(content).digest("hex"),
      created_at: now,
    };
    database.artifacts.insert(row);
    const readManifest = (user: "user" | "other", query = "") =>
      app.request("/app/api/v1/jobs/" + jobId + "/manifest" + query, {
        headers: assertion(user),
      });
    const manifestRoute = "GET /jobs/{id}/manifest";
    await conform(manifestRoute, await readManifest("other"), 404);
    database.raw.exec("UPDATE users SET role='admin' WHERE id='user_two'");
    await conform(manifestRoute, await readManifest("other"), 404);
    const otherTarget = { jobId, pdfSha256: row.sha256 };
    await conform(
      "POST /pdf-inspections/compare",
      await app.request("/app/api/v1/pdf-inspections/compare", {
        method: "POST",
        headers: mutation("other"),
        body: JSON.stringify({ before: otherTarget, after: otherTarget }),
      }),
      404,
    );
    database.raw.exec("UPDATE users SET role='user' WHERE id='user_two'");
    await conform(manifestRoute, await readManifest("user", "?limit=51"), 400);
    await expect(
      conform(manifestRoute, await readManifest("user", "?limit=1"), 200),
    ).resolves.toMatchObject({
      production: {
        projectId: id,
        draftVersion: 1,
        qualityReport: null,
        missingStages: ["pdf"],
        runtimeSelection: "unknown",
      },
      page: { offset: 0, limit: 1, nextOffset: null },
      workerObservations: [],
      canonicalPdf: { sha256: row.sha256, generation: 2 },
    });
    const target = { jobId, pdfSha256: row.sha256 };
    const compare = (after: typeof target) =>
      post(
        "/pdf-inspections/compare",
        JSON.stringify({ before: target, after }),
      );
    await conform(
      "POST /pdf-inspections/compare",
      await compare({ ...target, jobId: "job_" + "a".repeat(32) }),
      404,
    );
    await expect(
      conform("POST /pdf-inspections/compare", await compare(target), 200),
    ).resolves.toMatchObject({
      samePdfBytes: true,
      executionComparison: {
        before: null,
        after: null,
        regeneration: "not_checked",
      },
      visual: "not_checked",
    });
    const path = artifactStoragePath(root, row);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    const artifactsUrl = `/app/api/v1/jobs/${jobId}/artifacts`;
    const url = `${artifactsUrl}/result.pdf?disposition=inline`;
    const operation = "GET /jobs/{id}/artifacts/{path}";
    const request = (range: string, ifRange?: string) =>
      app.request(url, {
        headers: {
          ...assertion("user"),
          Range: range,
          ...(ifRange ? { "If-Range": ifRange } : {}),
        },
      });

    expect(
      (await app.request(url, { headers: { Range: "bytes=0-1" } })).status,
    ).toBe(401);
    const other = await app.request(url, {
      headers: { ...assertion("other"), Range: "bytes=0-1" },
    });
    expect(other.status).toBe(404);
    expect(other.headers.has("Content-Range")).toBe(false);
    const partial = await request("bytes=0-3");
    await expect(conform(operation, partial, 206)).resolves.toEqual(
      content.subarray(0, 4),
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get("Accept-Ranges")).toBe("bytes");
    expect(partial.headers.get("Content-Range")).toBe("bytes 0-3/9");
    expect(partial.headers.get("Content-Length")).toBe("4");
    expect(partial.headers.get("Content-Disposition")).toBe(
      'inline; filename="result.pdf"',
    );
    expect(partial.headers.get("Cache-Control")).toContain("no-store");
    expect(partial.headers.has("Content-Digest")).toBe(false);
    expect(partial.headers.get("Repr-Digest")).toBe(
      `sha-256=:${Buffer.from(row.sha256, "hex").toString("base64")}:`,
    );
    expect(await partial.text()).toBe("%PDF");

    const suffix = await request("bytes=-4", partial.headers.get("ETag") ?? "");
    expect(suffix.status).toBe(206);
    expect(await suffix.text()).toBe("test");
    const tail = await request("bytes=5-");
    expect(tail.status).toBe(206);
    expect(await tail.text()).toBe("test");
    const unsatisfied = await request("bytes=9-");
    await conform(operation, unsatisfied, 416);
    expect(unsatisfied.status).toBe(416);
    expect(unsatisfied.headers.get("Content-Range")).toBe("bytes */9");
    expect(await unsatisfied.text()).toBe("");
    for (const full of [
      await request("bytes=0-1,4-5"),
      await request("bytes=0-1", '"stale"'),
    ]) {
      expect(full.headers.get("ETag")).toBe(`"sha256:${row.sha256}"`);
      expect(full.headers.get("Content-Disposition")).toBe(
        'inline; filename="result.pdf"',
      );
      await expect(conform(operation, full, 200)).resolves.toEqual(content);
    }

    const svgPath = "svg/objects/math-000001.svg";
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
    const svgRow = {
      ...row,
      id: "artifact_nested_svg",
      type: "svg",
      relative_path: svgPath,
      size: svg.length,
      sha256: createHash("sha256").update(svg).digest("hex"),
    };
    database.artifacts.insert(svgRow);
    const svgFile = artifactStoragePath(root, svgRow);
    mkdirSync(dirname(svgFile), { recursive: true });
    writeFileSync(svgFile, svg);

    const download = (suffix: string, user: "user" | "other" = "user") =>
      app.request(`${artifactsUrl}/${suffix}?disposition=inline`, {
        headers: assertion(user),
      });
    const encodedPath = encodeURIComponent(svgPath);
    for (const suffix of [svgPath, encodedPath]) {
      const response = await download(suffix);
      expect(response.headers.get("Content-Disposition")).toBe(
        'attachment; filename="math-000001.svg"',
      );
      await expect(conform(operation, response, 200)).resolves.toEqual(svg);
    }
    await expect(
      conform(operation, await download(encodedPath, "other"), 404),
    ).resolves.toMatchObject({ error: { code: "JOB_NOT_FOUND" } });
    for (const invalid of [
      encodeURIComponent(encodedPath),
      encodeURIComponent(`svg/../${svgPath}`),
      encodeURIComponent(svgPath.replaceAll("/", "\\")),
      encodeURIComponent(svgPath + "\0"),
      `${encodedPath}%ZZ`,
      `extra/artifacts/${svgPath}`,
    ]) {
      await expect(
        conform(operation, await download(invalid), 404),
        invalid,
      ).resolves.toMatchObject({ error: { code: "ARTIFACT_NOT_FOUND" } });
    }

    const pinned = `${artifactsUrl}/result.pdf?sha256=`;
    const pinnedPdf = await app.request(pinned + row.sha256, {
      headers: assertion("user"),
    });
    expect(pinnedPdf.headers.get("Content-Disposition")).toBe(
      'attachment; filename="result.pdf"',
    );
    await expect(conform(operation, pinnedPdf, 200)).resolves.toEqual(content);
    const stale = await app.request(pinned + "0".repeat(64), {
      headers: assertion("user"),
    });
    await expect(conform(operation, stale, 409)).resolves.toMatchObject({
      error: { code: "EXPORT_DESCRIPTOR_STALE" },
    });
    const pinnedOther = await app.request(pinned + row.sha256, {
      headers: assertion("other"),
    });
    await expect(conform(operation, pinnedOther, 404)).resolves.toMatchObject({
      error: { code: "JOB_NOT_FOUND" },
    });

    const previewRow = {
      ...row,
      id: "artifact_pinned_preview",
      type: "preview",
      relative_path: "previews/page-001.png",
      size: previewPng.length,
      sha256: createHash("sha256").update(previewPng).digest("hex"),
    };
    const previewPath = artifactStoragePath(root, previewRow);
    mkdirSync(dirname(previewPath), { recursive: true });
    writeFileSync(previewPath, previewPng);
    database.artifacts.insert(previewRow);
    const preview = await app.request(
      `/app/api/v1/jobs/${jobId}/previews/page-001.png?sha256=${previewRow.sha256}`,
      { headers: assertion("user") },
    );
    expect(preview.headers.get("Content-Disposition")).toBe(
      'attachment; filename="page-001.png"',
    );
    await expect(
      conform("GET /jobs/{id}/previews/{name}", preview, 200),
    ).resolves.toEqual(previewPng);

    database.raw
      .prepare("UPDATE jobs SET artifact_retention_hours=36 WHERE id=?")
      .run(jobId);
    await expect(
      conform(operation, await download(encodedPath), 410),
    ).resolves.toMatchObject({ error: { code: "ARTIFACT_NOT_AVAILABLE" } });
  });

  it("replays fresh Source reservations for 10 minutes and revision renders for 24 hours", async () => {
    const { app, database } = setup();
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const initial = Date.now();
    const post = (path: string, key: string, body?: string) =>
      app.request("/app/api/v1" + path, {
        method: "POST",
        headers: { ...mutation("user"), "Idempotency-Key": key },
        ...(body === undefined ? {} : { body }),
      });
    const project = (await conform(
      "POST /projects",
      await post(
        "/projects",
        "project-replay-window",
        JSON.stringify({ displayName: "Repeat" }),
      ),
      201,
    )) as { id: string };
    const reserve = () =>
      post(
        "/source-tickets",
        "source-replay-window",
        JSON.stringify({
          size: 123,
          sha256: "a".repeat(64),
        }),
      );
    const sourceOperation = "POST /source-tickets";
    const first = (await conform(sourceOperation, await reserve(), 201)) as {
      sourceId: string;
    };
    const reservationDeadline = initial + 10 * 60_000;
    vi.setSystemTime(reservationDeadline - 1);
    await expect(
      conform(sourceOperation, await reserve(), 200),
    ).resolves.toMatchObject({
      sourceId: first.sourceId,
      uploadRequired: true,
      expiresAt: new Date(reservationDeadline).toISOString(),
    });
    vi.setSystemTime(reservationDeadline);
    const fresh = (await conform(sourceOperation, await reserve(), 201)) as {
      sourceId: string;
    };
    expect(fresh.sourceId).not.toBe(first.sourceId);
    database.raw
      .prepare(
        "UPDATE sources SET status='ready',paths_json='[\"main.tex\"]' WHERE id=?",
      )
      .run(fresh.sourceId);
    const projects = new ProjectOperations(database);
    const actor = { type: "user", id: "user_one", userId: "user_one" };
    const revision = projects.attachRevision(actor, {
      projectId: project.id,
      sourceId: fresh.sourceId,
      entrypoint: "main.tex",
      displayName: "Original",
      originalFilename: "source.zip",
      outputs: ["pdf"],
    });
    const revisionPath = `/projects/${project.id}/revisions/${revision.id}`;
    const render = () => post(`${revisionPath}/render`, "render-replay-window");
    const renderOperation = "POST /projects/{id}/revisions/{revisionId}/render";
    const original = (await conform(renderOperation, await render(), 201)) as {
      jobId: string;
    };
    const renderDeadline = reservationDeadline + 24 * 60 * 60_000;
    vi.setSystemTime(renderDeadline - 1);
    await expect(
      conform(renderOperation, await render(), 200),
    ).resolves.toMatchObject({
      jobId: original.jobId,
    });
    vi.setSystemTime(renderDeadline);
    const list = () =>
      app.request(`/app/api/v1${revisionPath}/jobs`, {
        headers: assertion("user"),
      });
    const listOperation = "GET /projects/{id}/revisions/{revisionId}/jobs";
    await expect(
      conform(listOperation, await list(), 200),
    ).resolves.toMatchObject({
      items: [{ id: original.jobId }],
    });
    const duplicate = (await conform(renderOperation, await render(), 201)) as {
      jobId: string;
    };
    expect(duplicate.jobId).not.toBe(original.jobId);
    const readPage = (cursor = "") =>
      app.request(
        `/app/api/v1${revisionPath}/jobs?includeFonts=true&pageSize=1${cursor}`,
        { headers: assertion("user") },
      );
    const firstPage = (await conform(listOperation, await readPage(), 200)) as {
      nextCursor: string;
    };
    expect(firstPage).toMatchObject({
      items: [{ id: duplicate.jobId }],
    });
    expect(typeof firstPage.nextCursor).toBe("string");
    const pins = vi.spyOn(database.fonts, "recordedRevisionSelection");
    const more = await conform(
      listOperation,
      await readPage("&cursor=" + encodeURIComponent(firstPage.nextCursor)),
      200,
    );
    expect(more).toMatchObject({
      items: [{ id: original.jobId }],
      nextCursor: null,
    });
    expect(more).not.toHaveProperty("fontEvidence");
    expect(pins).not.toHaveBeenCalled();
    pins.mockRestore();
    database.raw
      .prepare("UPDATE project_revisions SET created_at=? WHERE id=?")
      .run("2000-01-01T00:00:00.000Z", revision.id);
    await expect(
      conform(listOperation, await readPage(), 200),
    ).resolves.toMatchObject({
      fontEvidence: { pinned: { status: "not_recorded", items: [] } },
    });
  });

  it("opens a blank draft, replaces it only at the confirmed version, and keeps previews in the editor", async () => {
    const { app, database } = setup();
    const post = (
      path: string,
      data: unknown,
      user: "user" | "other" = "user",
    ) =>
      app.request(path, {
        method: "POST",
        headers: mutation(user),
        body: JSON.stringify(data),
      });
    const read = (path: string, user: "user" | "other" = "user") =>
      app.request(path, { headers: assertion(user) });
    const create = await post("/app/api/v1/projects", {
      displayName: "Empty draft",
    });
    const { id } = (await create.json()) as { id: string };
    const base = `/app/api/v1/projects/${id}/draft`;
    const opened = await post(base, {});
    expect(opened.status).toBe(200);
    await expect(opened.json()).resolves.toMatchObject({
      version: 1,
      entrypoint: "main.tex",
      files: [{ path: "main.tex" }],
    });
    await expect(
      (await read(base + "/file?path=main.tex&version=1")).json(),
    ).resolves.toMatchObject({ text: "" });
    const original = await post(base + "/revisions", {
      version: 1,
      displayName: "First",
    });
    expect(original.status).toBe(200);
    const { revisionId } = (await original.json()) as { revisionId: string };
    const edited = await app.request(base + "/file", {
      method: "PUT",
      headers: mutation("user"),
      body: '{"version":1,"path":"main.tex","text":"Edited"}',
    });
    expect(edited.status).toBe(200);
    const queued = await post(base + "/preview", { version: 2 });
    expect(queued.status).toBe(202);
    const { jobId } = (await queued.json()) as { jobId: string };
    await expect(
      (await read(`/app/api/v1/jobs/${jobId}`)).json(),
    ).resolves.toMatchObject({ id: jobId, engine: "lualatex" });
    await expect((await read(base + "/preview")).json()).resolves.toEqual({
      latest: { jobId, version: 2, status: "queued" },
      successful: null,
    });
    expect((await read(base + "/preview", "other")).status).toBe(404);
    await expect(
      (await read("/app/api/v1/jobs")).json(),
    ).resolves.toMatchObject({ items: [] });
    expect(
      (await post(base + "/replace", { revisionId, version: 1 })).status,
    ).toBe(409);
    expect(
      (await post(base + "/replace", { revisionId, version: 2 }, "other"))
        .status,
    ).toBe(404);
    expect(database.jobs.get(jobId)?.status).toBe("queued");
    const replaced = await post(base + "/replace", { revisionId, version: 2 });
    expect(replaced.status).toBe(200);
    await expect(replaced.json()).resolves.toMatchObject({
      version: 3,
      entrypoint: "main.tex",
    });
    await expect(
      (await read(base + "/file?path=main.tex&version=3")).json(),
    ).resolves.toMatchObject({ text: "" });
    expect(database.jobs.get(jobId)?.error_code).toBe("DRAFT_SUPERSEDED");
    await expect(
      (await read("/app/api/v1/jobs/" + jobId + "/manifest")).json(),
    ).resolves.toMatchObject({
      status: "canceled",
      errorCode: "DRAFT_SUPERSEDED",
      production: { missingStages: ["pdf"] },
      canonicalPdf: null,
      workerObservations: [],
    });
    expect(database.projects.revisionCount(id)).toBe(1);
    expect(database.drafts.renderInput(jobId)?.files).toHaveLength(0);
  });

  it("authorizes and streams Draft attachment content without raising the JSON body limit", async () => {
    const { app, database } = setup(),
      headers = mutation("user");
    const created = await app.request("/app/api/v1/projects", {
      method: "POST",
      headers,
      body: '{"displayName":"Draft files"}',
    });
    const { id } = (await created.json()) as { id: string };
    const reserved = await app.request("/app/api/v1/source-tickets", {
      method: "POST",
      headers: { ...headers, "Idempotency-Key": "draft-test-source-012345" },
      body: JSON.stringify({ size: 123, sha256: "1".repeat(64) }),
    });
    const { sourceId } = (await reserved.json()) as { sourceId: string };
    database.raw
      .prepare(
        "UPDATE sources SET status='ready',paths_json='[\"main.tex\"]' WHERE id=?",
      )
      .run(sourceId);
    const actor = { type: "user", userId: "user_one", id: "user_one" };
    new ProjectOperations(database).attachRevision(actor, {
      projectId: id,
      sourceId,
      entrypoint: "main.tex",
      originalFilename: "main.tex",
      displayName: "Original",
      outputs: ["pdf"],
    });
    const base = `/app/api/v1/projects/${id}/draft`;
    expect(
      (await app.request(base, { method: "POST", headers, body: "{}" })).status,
    ).toBe(200);
    const text = "% 日本語 Draft\n".repeat(4000);
    const operation = "PUT /projects/{id}/draft/file/content";
    const upload = (
      user: "user" | "other",
      contentHeaders: Record<string, string> = {},
    ) =>
      app.request(
        `${base}/file/content?path=chapter.tex&version=1&size=${Buffer.byteLength(text)}`,
        {
          method: "PUT",
          headers: {
            ...mutation(user),
            "Content-Type": "text/plain; charset=utf-8",
            ...contentHeaders,
          },
          body: text,
        },
      );
    await conform(operation, await upload("other"), 404);
    await expect(
      conform(
        operation,
        await upload("user", { "Content-Type": "text/plain" }),
        415,
      ),
    ).resolves.toMatchObject({ error: { code: "INVALID_REQUEST" } });
    await expect(
      conform(
        operation,
        await upload("user", { "Content-Length": String(text.length) }),
        400,
      ),
    ).resolves.toMatchObject({ error: { code: "CONTENT_LENGTH_MISMATCH" } });
    await conform(operation, await upload("user"), 200);
    await conform(
      operation,
      await app.request(
        `${base}/file/content?path=empty.txt&version=2&size=0`,
        {
          method: "PUT",
          headers: {
            ...headers,
            "Content-Type": "application/octet-stream",
            "Content-Length": "0",
          },
        },
      ),
      200,
    );
    await expect(
      (
        await app.request(`${base}/file?path=chapter.tex&version=3`, {
          headers: assertion("user"),
        })
      ).json(),
    ).resolves.toMatchObject({ text });
    expect(
      (
        await app.request(`${base}/file`, {
          method: "PUT",
          headers,
          body: JSON.stringify({ version: 3, path: "chapter.tex", text }),
        })
      ).status,
    ).toBe(413);
    expect((await upload("user")).status).toBe(409);
  });

  it("serves the saved display locale only to the corresponding account", async () => {
    const { app } = setup();
    expect(
      (
        await app.request("/app/api/v1/me/locale", {
          method: "PATCH",
          headers: mutation("user"),
          body: '{"locale":"de"}',
        })
      ).status,
    ).toBe(200);
    for (const [user, displayLocale] of [
      ["user", "de"],
      ["other", null],
    ] as const) {
      const response = await app.request("/app/api/v1/me", {
        headers: assertion(user),
      });
      await expect(response.json()).resolves.toMatchObject({ displayLocale });
    }
    expect(
      (
        await app.request("/app/api/v1/me/locale", {
          method: "PATCH",
          headers: mutation("user"),
          body: '{"locale":"xx"}',
        })
      ).status,
    ).toBe(400);
  });

  it("reports a localized protection error when the Job is marked final before the deletion transaction", async () => {
    const { app, database } = setup();
    const headers = mutation("user");
    const projectResponse = await app.request("/app/api/v1/projects", {
      method: "POST",
      headers,
      body: '{"displayName":"Final version"}',
    });
    const project = (await conform("POST /projects", projectResponse, 201)) as {
      id: string;
    };
    const source = await app.request("/app/api/v1/source-tickets", {
      method: "POST",
      headers: { ...headers, "Idempotency-Key": "final-delete-source" },
      body: JSON.stringify({ size: 123, sha256: "b".repeat(64) }),
    });
    expect(source.status).toBe(201);
    const { sourceId } = (await source.json()) as { sourceId: string };
    database.raw
      .prepare(
        `UPDATE sources SET status='ready',paths_json='["main.tex"]' WHERE id=?`,
      )
      .run(sourceId);
    const render = await app.request("/app/api/v1/render-tickets", {
      method: "POST",
      headers: { ...headers, "Idempotency-Key": "final-delete-render" },
      body: JSON.stringify({
        sourceId,
        entrypoint: "main.tex",
        projectId: project.id,
        displayName: "Original",
        originalFilename: "main.tex",
        outputs: ["pdf"],
      }),
    });
    expect(render.status).toBe(201);
    const { jobId } = (await render.json()) as { jobId: string };
    database.raw
      .prepare("UPDATE jobs SET status='succeeded' WHERE id=?")
      .run(jobId);

    const transaction = database.transaction.bind(database);
    const startingDeletion = vi
      .spyOn(database, "transaction")
      .mockImplementationOnce((work) => {
        transaction(() =>
          database.raw
            .prepare(
              "INSERT INTO project_final_versions(project_id,job_id,marked_at) VALUES (?,?,?)",
            )
            .run(project.id, jobId, new Date().toISOString()),
        );
        return transaction(work);
      });
    onTestFinished(() => {
      startingDeletion.mockRestore();
    });
    const response = await app.request(`/app/api/v1/jobs/${jobId}`, {
      method: "DELETE",
      headers: { ...headers, "Accept-Language": "de" },
    });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: "FINAL_VERSION_PROTECTED",
        message:
          "Heben Sie die Auswahl der Endfassung des Projekts auf, bevor Sie diesen Auftrag löschen.",
      },
    });
    expect(database.jobs.get(jobId)?.status).toBe("succeeded");
  });

  it("shares Sources across output-specific revisions and retains revision identity on rerender", async () => {
    const { app, database, root } = setup(),
      headers = mutation("user");
    const project = (await (
      await app.request("/app/api/v1/projects", {
        method: "POST",
        headers,
        body: JSON.stringify({ displayName: "Outputs" }),
      })
    ).json()) as { id: string };
    const source = (await (
      await app.request("/app/api/v1/source-tickets", {
        method: "POST",
        headers: { ...headers, "Idempotency-Key": "outputs-source-123456" },
        body: JSON.stringify({ size: 123, sha256: "b".repeat(64) }),
      })
    ).json()) as { sourceId: string };
    database.raw
      .prepare(
        `UPDATE sources SET status='ready',paths_json='["main.tex"]' WHERE id=?`,
      )
      .run(source.sourceId);
    const directory = join(root, "sources", source.sourceId);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "source.zip"), Buffer.alloc(123));
    const render = async (key: string, outputs: string[]) =>
      app.request("/app/api/v1/render-tickets", {
        method: "POST",
        headers: { ...headers, "Idempotency-Key": key },
        body: JSON.stringify({
          sourceId: source.sourceId,
          entrypoint: "main.tex",
          projectId: project.id,
          displayName: "Original",
          originalFilename: "main.tex",
          engine: "xelatex",
          outputs,
        }),
      });
    const firstResponse = await render("outputs-first-123456", ["pdf"]);
    expect(firstResponse.status).toBe(201);
    const first = (await firstResponse.json()) as {
      jobId: string;
      revisionId: string;
    };
    database.raw
      .prepare(
        "UPDATE sources SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?",
      )
      .run(source.sourceId);
    const secondResponse = await render("outputs-second-123456", [
      "pdf",
      "svg",
    ]);
    expect(secondResponse.status).toBe(201);
    const second = (await secondResponse.json()) as {
      jobId: string;
      revisionId: string;
    };
    expect(second.revisionId).not.toBe(first.revisionId);
    expect(database.jobs.get(first.jobId)?.outputs_json).toBe('["pdf"]');
    expect(database.jobs.get(second.jobId)?.outputs_json).toBe('["pdf","svg"]');
    expect(database.projects.revisionCount(project.id)).toBe(2);
    for (let retry = 0; retry < 2; retry++) {
      const reused = await app.request("/app/api/v1/source-tickets", {
        method: "POST",
        headers: {
          ...headers,
          "Idempotency-Key": "retained-source-reuse-123456",
        },
        body: JSON.stringify({ size: 123, sha256: "b".repeat(64) }),
      });
      expect(reused.status).toBe(200);
      expect(await reused.json()).toMatchObject({
        sourceId: source.sourceId,
        uploadRequired: false,
      });
    }
    const url = `/app/api/v1/projects/${project.id}/revisions/${first.revisionId}/render`;
    for (const [index, body, expected] of [
      [0, {}, '["pdf"]'],
      [1, { outputs: ["pdf", "svg"] }, '["pdf","svg"]'],
      [2, undefined, '["pdf"]'],
    ] as const) {
      const response = await app.request(url, {
        method: "POST",
        headers: {
          ...headers,
          "Idempotency-Key": `outputs-rerender-123456-${index}`,
        },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(201);
      const job = (await response.json()) as { jobId: string };
      expect(database.jobs.get(job.jobId)).toMatchObject({
        project_revision_id: first.revisionId,
        outputs_json: expected,
        engine: "xelatex",
      });
      if (index === 0) {
        const retired = "sha256:" + "1".repeat(64);
        const current = "sha256:" + "2".repeat(64);
        const record = database.raw.prepare(
          "UPDATE jobs SET runtime_digest=? WHERE id=?",
        );
        record.run(retired, first.jobId);
        record.run(current, job.jobId);
        const path = `/app/api/v1/jobs/${job.jobId}`;
        const response = await app.request(path, {
          headers: assertion("user"),
        });
        expect(await response.json()).toMatchObject({
          engine: "xelatex",
          runtimeDigest: current,
          previousRuntimeDigest: retired,
        });
        expect(
          (await app.request(path, { headers: assertion("other") })).status,
        ).toBe(404);
      }
    }
    expect(
      (
        await app.request(url, {
          method: "POST",
          headers: { ...headers, "Idempotency-Key": "invalid-outputs-123456" },
          body: '{"outputs":["exe"]}',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(url, {
          method: "POST",
          headers: {
            ...mutation("other"),
            "Idempotency-Key": "other-outputs-123456",
          },
          body: "{}",
        })
      ).status,
    ).toBe(404);
    const detail = (await (
      await app.request(`/app/api/v1/projects/${project.id}`, {
        headers: assertion("user"),
      })
    ).json()) as { revisions: { jobs: { id: string; outputs: string[] }[] }[] };
    expect(detail.revisions.flatMap((revision) => revision.jobs)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: first.jobId, outputs: ["pdf"] }),
        expect.objectContaining({ id: second.jobId, outputs: ["pdf", "svg"] }),
      ]),
    );
    expect(database.sources.storageUsageForUser("user_one")).toBe(123);
    database.projects.softDelete(
      project.id,
      "user_one",
      new Date().toISOString(),
    );
    expect(
      database.sources.getOwnedReady(
        source.sourceId,
        "user_one",
        new Date().toISOString(),
      )?.id,
    ).toBe(source.sourceId);
    // Finished Jobs still retain the Source, but do not consume queue slots.
    database.raw
      .prepare("UPDATE jobs SET status='succeeded' WHERE source_id=?")
      .run(source.sourceId);
    const deletedProject = await render("outputs-deleted-123456", ["pdf"]);
    expect(deletedProject.status).toBe(404);
    expect(await deletedProject.json()).toMatchObject({
      error: { code: "PROJECT_NOT_FOUND" },
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      const reused = await app.request("/app/api/v1/source-tickets", {
        method: "POST",
        headers: {
          ...headers,
          "Idempotency-Key": "job-only-retained-reuse-123456",
        },
        body: JSON.stringify({ size: 123, sha256: "b".repeat(64) }),
      });
      expect(reused.status).toBe(200);
      expect(await reused.json()).toMatchObject({
        sourceId: source.sourceId,
        uploadRequired: false,
      });
    }
    database.raw
      .prepare("UPDATE jobs SET status='deleted' WHERE source_id=?")
      .run(source.sourceId);
    expect(
      database.sources.getOwnedReady(
        source.sourceId,
        "user_one",
        new Date().toISOString(),
      ),
    ).toBeUndefined();
    expect(
      (
        await app.request("/app/api/v1/source-tickets", {
          method: "POST",
          headers: {
            ...headers,
            "Idempotency-Key": "job-only-retained-reuse-123456",
          },
          body: JSON.stringify({ size: 123, sha256: "b".repeat(64) }),
        })
      ).status,
    ).toBe(410);
  });

  it("shows a retryable one-off after automatic expiry until the owner removes its history", async () => {
    const { app, database } = setup();
    const userId = "user_one",
      sourceId = "source_" + "a".repeat(32),
      id = "job_" + "b".repeat(32);
    const principal = database.webPrincipals.ensure(userId);
    const now = new Date().toISOString();
    database.raw
      .prepare(
        `INSERT INTO sources(id,owner_user_id,size,sha256,storage_key,status,created_at,updated_at,expires_at)
      VALUES (?,?,1,?,?,'ready',?,?,?)`,
      )
      .run(
        sourceId,
        userId,
        "a".repeat(64),
        `sources/${sourceId}/source.zip`,
        now,
        now,
        new Date(Date.now() + 3600000).toISOString(),
      );
    expect(
      database.jobs.insertQueued({
        id,
        userId,
        sourceId,
        serviceAccountId: principal.service_account_id,
        apiKeyId: principal.api_key_id,
        rendererVersion: "test",
        entrypoint: "main.tex",
        timestamp: now,
        reservedOutputBytes: 0,
      }),
    ).toBe(1);
    database.raw
      .prepare(
        `UPDATE jobs SET status='deleted',deletion_status='deleted',
      deleted_at=?,history_expired_at=?,outputs_expired=1 WHERE id=?`,
      )
      .run(now, now, id);
    const path = "/app/api/v1/jobs";
    const get = (url: string) =>
      app.request(url, { headers: assertion("user") });
    const expected = { id, status: "expired", canRetry: true, expiredAt: now };
    expect(await (await get(path)).json()).toMatchObject({ items: [expected] });
    expect(await (await get(`${path}/${id}`)).json()).toMatchObject({
      ...expected,
      hasOutputs: false,
    });
    const retry = (key: string) =>
      app.request(`${path}/${id}/retry`, {
        method: "POST",
        headers: { ...mutation("user"), "Idempotency-Key": key },
      });
    expect(
      await conform(
        "POST /jobs/{id}/retry",
        await retry("retry-after-cleanup"),
        202,
      ),
    ).toMatchObject({ retryOfJobId: id });
    expect(
      (
        await app.request(`${path}/${id}`, {
          method: "DELETE",
          headers: mutation("user"),
        })
      ).status,
    ).toBe(204);
    expect((await get(`${path}/${id}`)).status).toBe(404);
    expect(database.jobs.findRetrySource(id)).toBeUndefined();
    expect(
      await conform(
        "POST /jobs/{id}/retry",
        await retry("retry-after-removal"),
        409,
      ),
    ).toMatchObject({
      error: { code: "JOB_NOT_RETRYABLE" },
    });
    expect(database.sources.getOwnedReady(sourceId, userId, now)).toBeDefined();
  });

  it("uses a fixed secretless principal and owns Projects, revisions, Jobs, and renewed tickets", async () => {
    const fixture = setup(),
      headers = mutation("user"),
      me = await fixture.app.request("/app/api/v1/me", {
        headers: assertion("user"),
      });
    expect(me.status).toBe(200);
    await expect(me.json()).resolves.toMatchObject({
      role: "user",
      isAdmin: false,
    });
    expect(
      (
        await fixture.app.request("/admin/api/v1/me", {
          headers: assertion("user"),
        })
      ).status,
    ).toBe(403);

    const createdProject = await fixture.app.request("/app/api/v1/projects", {
      method: "POST",
      headers,
      body: JSON.stringify({ displayName: "研究ノート" }),
    });
    expect(createdProject.status).toBe(201);
    const project = (await createdProject.json()) as { id: string };

    const sourceFiles = new Map([
      ["chapters/report.tex", "\\input{chapters/本文.tex}"],
      ["chapters/本文.tex", "再取り込みの原稿"],
      ["data/table.csv", "x,y\n1,2\n"],
    ]);
    const zip = new yazl.ZipFile();
    for (const [name, contents] of sourceFiles)
      zip.addBuffer(Buffer.from(contents), name);
    zip.end();
    const archive = await buffer(zip.outputStream);
    const archiveSha = createHash("sha256").update(archive).digest("hex");
    const sourceResponse = await fixture.app.request(
      "/app/api/v1/source-tickets",
      {
        method: "POST",
        headers: { ...headers, "Idempotency-Key": "web-source-1234567890" },
        body: JSON.stringify({ size: archive.length, sha256: archiveSha }),
      },
    );
    const source = (await conform(
      "POST /source-tickets",
      sourceResponse,
      201,
    )) as { sourceId: string };
    const now = new Date().toISOString();
    fixture.database.raw
      .prepare(
        `UPDATE sources SET status='ready',paths_json=?,uploaded_at=?,expires_at=?
         WHERE id=?`,
      )
      .run(
        JSON.stringify([...sourceFiles.keys()]),
        now,
        new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        source.sourceId,
      );

    const render = await fixture.app.request("/app/api/v1/render-tickets", {
      method: "POST",
      headers: { ...headers, "Idempotency-Key": "web-render-1234567890" },
      body: JSON.stringify({
        sourceId: source.sourceId,
        entrypoint: "chapters/report.tex",
        projectId: project.id,
        displayName: "第1稿",
        originalFilename: "research.zip",
        outputs: ["pdf", "svg"],
      }),
    });
    const rendered = (await conform("POST /render-tickets", render, 201)) as {
      jobId: string;
      jobTicket: string;
      revisionId: string;
    };
    expect(rendered).not.toHaveProperty("apiKeyId");
    expect(fixture.database.jobs.get(rendered.jobId)).toMatchObject({
      user_id: "user_one",
      status: "queued",
      project_revision_id: rendered.revisionId,
      outputs_json: '["pdf","svg"]',
    });
    const reused = await fixture.app.request("/app/api/v1/render-tickets", {
      method: "POST",
      headers: { ...headers, "Idempotency-Key": "web-render-1234567890" },
      body: JSON.stringify({
        sourceId: source.sourceId,
        entrypoint: "chapters/report.tex",
        projectId: project.id,
        displayName: "第1稿",
        originalFilename: "research.zip",
        outputs: ["pdf", "svg"],
      }),
    });
    await expect(
      conform("POST /render-tickets", reused, 200),
    ).resolves.toMatchObject({
      jobId: rendered.jobId,
      revisionId: rendered.revisionId,
    });

    const secondProjectResponse = await fixture.app.request(
      "/app/api/v1/projects",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ displayName: "別プロジェクト" }),
      },
    );
    const secondProject = (await secondProjectResponse.json()) as {
      id: string;
    };
    const crossProjectReuse = await fixture.app.request(
      "/app/api/v1/render-tickets",
      {
        method: "POST",
        headers: { ...headers, "Idempotency-Key": "web-render-1234567890" },
        body: JSON.stringify({
          sourceId: source.sourceId,
          entrypoint: "chapters/report.tex",
          projectId: secondProject.id,
          displayName: "第1稿",
          originalFilename: "research.zip",
        }),
      },
    );
    expect(crossProjectReuse.status).toBe(409);
    await expect(crossProjectReuse.json()).resolves.toMatchObject({
      error: { code: "IDEMPOTENCY_CONFLICT" },
    });
    expect(fixture.database.jobs.get(rendered.jobId)?.project_revision_id).toBe(
      rendered.revisionId,
    );

    const jobsBeforeFailedProject = (
      fixture.database.raw
        .prepare("SELECT COUNT(*) AS count FROM jobs")
        .get() as {
        count: number;
      }
    ).count;
    const failedProject = await fixture.app.request(
      "/app/api/v1/render-tickets",
      {
        method: "POST",
        headers: {
          ...headers,
          "Idempotency-Key": "web-render-invalid-project",
        },
        body: JSON.stringify({
          sourceId: source.sourceId,
          entrypoint: "chapters/report.tex",
          projectId: `project_${"f".repeat(32)}`,
          displayName: "存在しないProject",
          originalFilename: "research.zip",
        }),
      },
    );
    expect(failedProject.status).toBe(404);
    expect(
      (
        fixture.database.raw
          .prepare("SELECT COUNT(*) AS count FROM jobs")
          .get() as { count: number }
      ).count,
    ).toBe(jobsBeforeFailedProject);
    const principal = fixture.database.webPrincipals.get("user_one");
    expect(principal).toBeDefined();
    if (principal === undefined)
      throw new Error("Web principal was not provisioned");
    expect(
      fixture.database.raw
        .prepare("SELECT secret_hash,created_by FROM api_keys WHERE id=?")
        .get(principal.api_key_id),
    ).toEqual({ secret_hash: "0".repeat(64), created_by: "web-principal" });

    const detail = await fixture.app.request(
      `/app/api/v1/projects/${project.id}`,
      { headers: assertion("user") },
    );
    await expect(detail.json()).resolves.toMatchObject({
      displayName: "研究ノート",
      revisions: [
        {
          id: rendered.revisionId,
          revisionNumber: 1,
          originalFilename: "research.zip",
          jobs: [{ id: rendered.jobId }],
        },
      ],
    });
    expect(fixture.database.sources.referenceCount(source.sourceId)).toBe(2);
    expect(fixture.database.sources.markDeleting(source.sourceId, now)).toBe(0);

    const savedZip = join(
      fixture.root,
      "sources",
      source.sourceId,
      "source.zip",
    );
    mkdirSync(dirname(savedZip), { recursive: true });
    writeFileSync(savedZip, archive);
    const downloadPath = `/app/api/v1/projects/${project.id}/revisions/${rendered.revisionId}/source.zip`;
    const download = await fixture.app.request(downloadPath, {
      headers: assertion("user"),
    });
    expect(download.status).toBe(200);
    expect(download.headers.get("etag")).toBe(`"${archiveSha}"`);
    await expect(
      conform(
        "GET /projects/{id}/revisions/{revisionId}/source.zip",
        download,
        200,
      ),
    ).resolves.toEqual(archive);

    const { app, database, root, tickets } = fixture;
    const pdf = Buffer.from("%PDF-1.7\nsaved test PDF\n");
    const pdfSha256 = createHash("sha256").update(pdf).digest("hex");
    const artifact = {
      id: "artifact_export",
      job_id: rendered.jobId,
      relative_path: "result.pdf",
      type: "pdf",
      storage_generation: 2,
      size: pdf.length,
      sha256: pdfSha256,
      created_at: now,
    };
    const pdfPath = artifactStoragePath(root, artifact);
    mkdirSync(dirname(pdfPath), { recursive: true });
    writeFileSync(pdfPath, pdf);
    database.artifacts.insert(artifact);
    database.raw
      .prepare("UPDATE jobs SET status='succeeded',completed_at=? WHERE id=?")
      .run(now, rendered.jobId);
    const bundleUrl = downloadPath.replace(
      /source\.zip$/,
      `jobs/${rendered.jobId}/bundle.zip?pdfSha256=${pdfSha256}`,
    );
    const requestBundle = (path = bundleUrl, signal?: AbortSignal) =>
      app.request(path, { headers: assertion("user"), signal: signal ?? null });
    expect((await app.request(bundleUrl)).status).toBe(401);
    expect(
      (await app.request(bundleUrl, { headers: assertion("other") })).status,
    ).toBe(404);
    expect(
      (
        await app.request(bundleUrl, {
          method: "HEAD",
          headers: assertion("user"),
        })
      ).status,
    ).toBe(405);
    expect(
      (await requestBundle(bundleUrl.replace(pdfSha256, "0".repeat(64))))
        .status,
    ).toBe(409);

    const otherRevision = database.transaction(() =>
      new ProjectOperations(database).attachRevisionInTransaction(
        { type: "user", id: "user_one", userId: "user_one" },
        {
          sourceId: source.sourceId,
          projectId: secondProject.id,
          entrypoint: "chapters/report.tex",
          displayName: "Other revision",
          originalFilename: "source.zip",
          outputs: ["pdf"],
        },
      ),
    );
    const wrongRevision = await requestBundle(
      bundleUrl
        .replace(project.id, secondProject.id)
        .replace(rendered.revisionId, otherRevision.id),
    );
    expect(wrongRevision.status).toBe(409);
    await expect(wrongRevision.json()).resolves.toMatchObject({
      error: { code: "DELIVERY_TARGET_MISMATCH" },
    });

    const assertStale = async (path: string) => {
      const response = await requestBundle(path);
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: {
          code: "EXPORT_DESCRIPTOR_STALE",
          message: expect.stringContaining(
            "get_project_revision_downloads",
          ) as unknown,
        },
      });
    };
    const withoutReport = await bundleEntries(await requestBundle());
    expect(withoutReport.has("quality-report.json")).toBe(false);
    const originalManifest = withoutReport.get("production-manifest.json");
    if (!originalManifest) throw new Error("Bundle is missing the manifest");
    const manifestUrl = `${bundleUrl}&manifestSha256=${createHash("sha256").update(originalManifest).digest("hex")}`;
    expect(await bundleEntries(await requestBundle(manifestUrl))).toEqual(
      withoutReport,
    );
    const report = {
      version: 7,
      checks: {
        "page-info": { text: "Pages: 1" },
        structure: {
          text: "failed\n",
          reasons: ["bad xref"],
          truncated: false,
        },
      },
    };
    database.pdfInspections.request(
      artifact,
      new Date(Date.now() + 60_000).toISOString(),
      now,
    );
    const inspection = database.pdfInspections.claim("worker", now);
    if (!inspection) throw new Error("Inspection request was not claimed");
    expect(
      database.pdfInspections.finish(
        inspection.id,
        "worker",
        {
          json: JSON.stringify(report),
        },
        now,
      ),
    ).toBe(true);
    await assertStale(manifestUrl);
    const bundle = await requestBundle();
    expect(bundle.headers.get("content-type")).toBe("application/zip");
    expect(bundle.headers.get("cache-control")).toContain("no-store");
    const entries = await bundleEntries(bundle);
    expect([...entries.keys()]).toEqual([
      "result.pdf",
      "source.zip",
      "production-manifest.json",
      "quality-report.json",
    ]);
    expect(entries.get("result.pdf")).toEqual(pdf);
    const reportBytes = entries.get("quality-report.json");
    const manifestBytes = entries.get("production-manifest.json");
    const exportedSource = entries.get("source.zip");
    if (!reportBytes || !manifestBytes || !exportedSource)
      throw new Error("Bundle is missing an expected entry");
    // A newly linked report changes the production manifest digest.
    expect(manifestBytes).not.toEqual(originalManifest);
    expect(JSON.parse(manifestBytes.toString())).toMatchObject({
      production: {
        qualityReport: {
          pdfSha256,
          generation: 2,
          inspectorVersion: inspection.inspector_version,
          structure: {
            status: "failed",
            reasons: ["bad xref"],
            truncated: false,
          },
          sha256: createHash("sha256").update(reportBytes).digest("hex"),
        },
      },
    });
    expect(JSON.parse(reportBytes.toString())).toEqual(report);
    const manifest = JSON.parse(manifestBytes.toString()) as {
      entrypoint: string;
    };
    expect(manifest).toMatchObject({
      jobId: rendered.jobId,
      projectRevisionId: rendered.revisionId,
      inputSha256: archiveSha,
      pdfSha256,
      entrypoint: "chapters/report.tex",
      engine: "lualatex",
    });
    expect(exportedSource).toEqual(archive);

    const reportDigest = `&reportSha256=${createHash("sha256").update(reportBytes).digest("hex")}`;
    const reportUrl = `${bundleUrl}${reportDigest}`;
    const fullBundleUrl =
      bundleUrl +
      "&manifestSha256=" +
      createHash("sha256").update(manifestBytes).digest("hex") +
      reportDigest;
    expect(await bundleEntries(await requestBundle(fullBundleUrl))).toEqual(
      entries,
    );
    expect(
      (await bundleEntries(await requestBundle(reportUrl))).get(
        "quality-report.json",
      ),
    ).toEqual(reportBytes);

    database.raw
      .prepare("UPDATE jobs SET started_at=? WHERE id=?")
      .run(now, rendered.jobId);
    await assertStale(fullBundleUrl);
    expect(
      (await bundleEntries(await requestBundle(reportUrl))).get(
        "quality-report.json",
      ),
    ).toEqual(reportBytes);
    database.raw
      .prepare("UPDATE pdf_inspections SET expires_at=? WHERE id=?")
      .run("2000-01-01T00:00:00.000Z", inspection.id);
    await assertStale(reportUrl);
    const unpinnedBundle = await bundleEntries(await requestBundle());
    expect(unpinnedBundle.has("quality-report.json")).toBe(false);
    expect(unpinnedBundle.get("production-manifest.json")).not.toEqual(
      manifestBytes,
    );

    const reimport = await app.request("/app/api/v1/source-tickets", {
      method: "POST",
      headers: {
        ...mutation("other"),
        "Idempotency-Key": "reimport-exported-source",
      },
      body: JSON.stringify({ size: exportedSource.length, sha256: archiveSha }),
    });
    expect(reimport.status).toBe(201);
    const imported = (await reimport.json()) as {
      sourceId: string;
      uploadTicket: string;
    };
    const renderer = createRendererApp({
      database,
      tickets,
      storageRoot: root,
      minFreeStorageBytes: 1,
      maxUploadBytes: 1024 * 1024,
      artifactRetentionHours: 24,
    });
    const uploaded = await renderer.request(
      `/api/v1/sources/${imported.sourceId}/content`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${imported.uploadTicket}`,
          "Content-Type": "application/zip",
          "Content-Length": String(exportedSource.length),
        },
        body: Uint8Array.from(exportedSource),
      },
    );
    expect(uploaded.status).toBe(204);
    const importedRow = database.sources.get(imported.sourceId);
    if (!importedRow) throw new Error("Reimported Source is missing");
    expect(importedRow).toMatchObject({ status: "ready", sha256: archiveSha });
    expect(database.sources.paths(importedRow)).toContain(manifest.entrypoint);
    expect(await readZipTextFiles(join(root, importedRow.storage_key))).toEqual(
      sourceFiles,
    );

    const leases = database.raw.prepare(
      "SELECT COUNT(*) AS count FROM artifact_download_leases",
    );
    const canceled = await requestBundle();
    expect(leases.get()?.count).toBe(1);
    await canceled.body?.cancel();
    await vi.waitFor(() => expect(leases.get()?.count).toBe(0));

    const disconnect = new AbortController();
    const interrupted = await requestBundle(bundleUrl, disconnect.signal);
    const reader = interrupted.body?.getReader();
    if (!reader) throw new Error("The bundle has no stream");
    expect((await reader.read()).done).toBe(false);
    expect(leases.get()?.count).toBe(1);
    disconnect.abort();
    await expect(reader.read()).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(leases.get()?.count).toBe(0));
    expect(await bundleEntries(await requestBundle())).toEqual(unpinnedBundle);
    writeFileSync(pdfPath, Buffer.alloc(pdf.length));
    expect((await requestBundle()).status).toBe(410);
    writeFileSync(pdfPath, pdf);
    database.raw
      .prepare("UPDATE jobs SET completed_at=? WHERE id=?")
      .run("2000-01-01T00:00:00Z", rendered.jobId);
    expect((await requestBundle()).status).toBe(410);
    // A separate hold survives the timed deadline without selecting a final version.
    database.raw
      .prepare(
        "INSERT INTO project_kept_jobs VALUES (?,?,'individual','test',?)",
      )
      .run(rendered.jobId, project.id, now);
    const keptSummary = {
      id: rendered.jobId,
      status: "succeeded",
      retentionExpiresAt: null,
      retention: expect.objectContaining({
        state: "none",
        reasons: ["hold"],
      }) as unknown,
      expiredAt: null,
    };
    const keptDetail = await app.request("/app/api/v1/jobs/" + rendered.jobId, {
      headers: assertion("user"),
    });
    expect(await keptDetail.json()).toMatchObject({
      ...keptSummary,
      isFinal: false,
      hasOutputs: true,
    });
    const keptPage = await app.request("/app/api/v1/jobs?status=succeeded", {
      headers: assertion("user"),
    });
    const keptItems = ((await keptPage.json()) as { items: unknown[] }).items;
    expect(keptItems).toContainEqual(expect.objectContaining(keptSummary));
    database.raw
      .prepare("DELETE FROM project_kept_jobs WHERE job_id=?")
      .run(rendered.jobId);
    database.raw
      .prepare("UPDATE jobs SET status='queued',completed_at=NULL WHERE id=?")
      .run(rendered.jobId);

    const corrupted = Buffer.from(archive);
    corrupted[0] = 0;
    writeFileSync(savedZip, corrupted);
    const mismatched = await fixture.app.request(downloadPath, {
      headers: assertion("user"),
    });
    await conform(
      "GET /projects/{id}/revisions/{revisionId}/source.zip",
      mismatched,
      410,
    );

    const renewed = await fixture.app.request(
      `/app/api/v1/jobs/${rendered.jobId}/access-ticket`,
      { method: "POST", headers, body: "{}" },
    );
    const renewedBody = (await conform(
      "POST /jobs/{id}/access-ticket",
      renewed,
      200,
    )) as { jobTicket: string };
    await expect(
      fixture.tickets.verify(renewedBody.jobTicket, "status", rendered.jobId),
    ).resolves.toMatchObject({ user_id: "user_one" });

    const rerender = await fixture.app.request(
      `/app/api/v1/projects/${project.id}/revisions/${rendered.revisionId}/render`,
      {
        method: "POST",
        headers: { ...headers, "Idempotency-Key": "web-rerender-123456789" },
        body: "{}",
      },
    );
    const rerendered = (await conform(
      "POST /projects/{id}/revisions/{revisionId}/render",
      rerender,
      201,
    )) as { jobId: string };
    expect(fixture.database.jobs.get(rerendered.jobId)).toMatchObject({
      project_revision_id: rendered.revisionId,
      source_id: source.sourceId,
      outputs_json: '["pdf","svg"]',
    });
    const setSucceeded = fixture.database.raw.prepare(
      "UPDATE jobs SET status='succeeded',updated_at=?,completed_at=? WHERE id=?",
    );
    setSucceeded.run(now, now, rerendered.jobId);
    const jobsBeforeDenial = fixture.database.raw
      .prepare("SELECT * FROM jobs ORDER BY id")
      .all();
    const retryPath = `/app/api/v1/jobs/${rerendered.jobId}/retry`;
    const retryHeaders = { "Idempotency-Key": "web-retry-without-permission" };
    const noCsrf = await fixture.app.request(retryPath, {
      method: "POST",
      headers: { ...assertion("user"), ...retryHeaders },
    });
    expect(noCsrf.status).toBe(403);
    await expect(noCsrf.json()).resolves.toMatchObject({
      error: { code: "CSRF_TOKEN_REQUIRED" },
    });
    const adminOnly = await fixture.app.request(
      retryPath.replace("/app/", "/admin/"),
      { method: "POST", headers: { ...headers, ...retryHeaders } },
    );
    expect(adminOnly.status).toBe(403);
    await expect(adminOnly.json()).resolves.toMatchObject({
      error: { code: "ADMIN_FORBIDDEN" },
    });
    for (const [method, path] of [
      ["POST", `${rendered.jobId}/cancel`],
      ["DELETE", rendered.jobId],
      ["DELETE", rerendered.jobId],
      ["POST", `${rerendered.jobId}/retry`],
    ] as const) {
      const denied = await fixture.app.request(`/app/api/v1/jobs/${path}`, {
        method,
        headers: {
          ...mutation("other"),
          "Idempotency-Key": "web-other-owner-job-retry",
        },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      expect(denied.status, `${method} ${path}`).toBe(404);
      await expect(denied.json()).resolves.toMatchObject({
        error: { code: "JOB_NOT_FOUND" },
      });
    }
    expect(
      fixture.database.raw.prepare("SELECT * FROM jobs ORDER BY id").all(),
    ).toEqual(jobsBeforeDenial);

    const old = new Date(Date.now() - 31 * 86_400_000).toISOString();
    const history = async (who = "user") =>
      (await (
        await fixture.app.request("/app/api/v1/jobs", {
          headers: assertion(who),
        })
      ).json()) as { items: { id: string }[] };
    const expiredDetail = (who = "user") =>
      fixture.app.request(`/app/api/v1/jobs/${rerendered.jobId}`, {
        headers: assertion(who),
      });
    const deadline = (hours: number) =>
      new Date(Date.parse(old) + hours * 3600000).toISOString();
    fixture.database.raw
      .prepare(
        "UPDATE jobs SET artifact_retention_hours=720,auxiliary_retention_hours=24,log_retention_hours=48 WHERE id=?",
      )
      .run(rerendered.jobId);
    const recent = new Date(Date.now() - 72 * 3600000).toISOString();
    setSucceeded.run(recent, recent, rerendered.jobId);
    const recentDeadline = (hours: number) =>
      new Date(Date.parse(recent) + hours * 3600000).toISOString();
    expect(await (await expiredDetail()).json()).toMatchObject({
      status: "succeeded",
      expiredAt: null,
      retentionExpiresAt: recentDeadline(720),
      retention: { state: "timed", deadline: recentDeadline(720) },
      previewRetention: { deadline: recentDeadline(24) },
      logRetention: { deadline: recentDeadline(48) },
      previewExpiresAt: recentDeadline(24),
      logExpiresAt: recentDeadline(48),
    });
    setSucceeded.run(old, old, rerendered.jobId);
    database.raw
      .prepare(
        `INSERT INTO project_kept_jobs(job_id,project_id,reason,policy_id,kept_at)
      VALUES (?,?,'individual','policy',?)`,
      )
      .run(rerendered.jobId, project.id, now);
    const kept = {
      id: rerendered.jobId,
      status: "succeeded",
      expiredAt: null,
      retentionExpiresAt: null,
    };
    expect((await history()).items).toContainEqual(
      expect.objectContaining(kept),
    );
    expect(await (await expiredDetail()).json()).toMatchObject({
      ...kept,
      isFinal: false,
      logExpiresAt: deadline(48),
    });
    database.raw
      .prepare("DELETE FROM project_kept_jobs WHERE job_id=?")
      .run(rerendered.jobId);
    const expected = {
      id: rerendered.jobId,
      status: "expired",
      expiredAt: deadline(720),
      canRetry: true,
    };
    expect(await history()).toHaveProperty(
      "historyRetentionDays",
      fixture.database.jobs.historyDays(),
    );
    expect((await history()).items).toContainEqual(
      expect.objectContaining(expected),
    );
    expect(
      await conform("GET /jobs/{id}", await expiredDetail(), 200),
    ).toMatchObject({
      ...expected,
      previewExpiresAt: deadline(24),
      logExpiresAt: deadline(48),
      hasOutputs: false,
    });
    for (const status of ["expired", "succeeded"]) {
      const page = await fixture.app.request(
        "/app/api/v1/jobs?status=" + status,
        { headers: assertion("user") },
      );
      const { items } = (await page.json()) as { items: { id: string }[] };
      expect(items.some((item) => item.id === rerendered.jobId)).toBe(
        status === "expired",
      );
    }
    expect((await history("other")).items).toEqual([]);
    expect((await expiredDetail("other")).status).toBe(404);
    const revokePrincipal = fixture.database.raw.prepare(
      "UPDATE api_keys SET revoked_at=? WHERE id=?",
    );
    revokePrincipal.run(now, principal.api_key_id);
    const unavailable = { ...expected, canRetry: false };
    expect((await history()).items).toContainEqual(
      expect.objectContaining(unavailable),
    );
    expect(await (await expiredDetail()).json()).toMatchObject(unavailable);
    expect(
      (
        await fixture.app.request(retryPath, {
          method: "POST",
          headers: { ...headers, ...retryHeaders },
          body: "{}",
        })
      ).status,
    ).toBe(403);
    revokePrincipal.run(null, principal.api_key_id);
    const expired = await fixture.app.request(
      `/app/api/v1/jobs/${rerendered.jobId}/access-ticket`,
      { method: "POST", headers, body: "{}" },
    );
    expect(expired.status).toBe(410);
    await expect(expired.json()).resolves.toMatchObject({
      error: { code: "JOB_UNAVAILABLE" },
    });

    const hidden = await fixture.app.request(
      `/app/api/v1/jobs/${rendered.jobId}`,
      { headers: assertion("other") },
    );
    expect(hidden.status).toBe(404);

    expect(fixture.database.apiKeys.revoke(principal.api_key_id, now)).toBe(0);
    const activeDeletion = await fixture.app.request(
      `/app/api/v1/jobs/${rendered.jobId}`,
      { method: "DELETE", headers },
    );
    expect(activeDeletion.status).toBe(409);
    const ownDeletion = await fixture.app.request(
      `/app/api/v1/jobs/${rerendered.jobId}`,
      { method: "DELETE", headers },
    );
    expect(ownDeletion.status).toBe(204);
    expect(fixture.database.jobs.get(rerendered.jobId)?.status).toBe(
      "deleting",
    );

    expect((await expiredDetail()).status).toBe(404);
    const retired = fixture.database.raw.prepare(
      "UPDATE jobs SET status='deleted',deletion_status='deleted',deleted_at=?,history_expired_at=? WHERE id=?",
    );
    retired.run(now, null, rerendered.jobId);
    expect((await expiredDetail()).status).toBe(404);
    expect((await history()).items.map((row) => row.id)).not.toContain(
      rerendered.jobId,
    );
    retired.run(now, deadline(720), rerendered.jobId);
    expect((await history()).items).toContainEqual(
      expect.objectContaining(unavailable),
    );
    expect(await (await expiredDetail()).json()).toMatchObject(unavailable);
    expect(
      (
        await fixture.app.request(retryPath, {
          method: "POST",
          headers: { ...headers, ...retryHeaders },
          body: "{}",
        })
      ).status,
    ).toBe(409);
    expect((await expiredDetail("other")).status).toBe(404);
    expect(
      (
        await fixture.app.request(`/app/api/v1/jobs/${rerendered.jobId}`, {
          method: "DELETE",
          headers,
        })
      ).status,
    ).toBe(204);
    expect((await expiredDetail()).status).toBe(404);

    // Simulate a database affected by a legacy administrative operation.
    revokePrincipal.run(now, principal.api_key_id);
    const revoked = await fixture.app.request(
      `/app/api/v1/jobs/${rendered.jobId}/access-ticket`,
      { method: "POST", headers, body: "{}" },
    );
    expect(revoked.status).toBe(403);
    await expect(revoked.json()).resolves.toMatchObject({
      error: { code: "JOB_IDENTITY_REVOKED" },
    });
    revokePrincipal.run(null, principal.api_key_id);

    writeFileSync(savedZip, archive);
    setSucceeded.run(now, now, rendered.jobId);
    const transfer = await requestBundle();
    expect(transfer.status).toBe(200);
    expect(database.artifacts.hasActiveTransfers(rendered.jobId, now)).toBe(
      true,
    );
    const pendingBeforeDeletion = database.cleanupBacklog().count;
    const removedJob = await app.request(`/app/api/v1/jobs/${rendered.jobId}`, {
      method: "DELETE",
      headers,
    });
    expect(removedJob.status).toBe(204);
    expect(database.cleanupBacklog().count).toBe(pendingBeforeDeletion);
    expect((await requestBundle()).status).toBe(410);
    const removedProject = await app.request(
      `/app/api/v1/projects/${project.id}`,
      {
        method: "DELETE",
        headers,
      },
    );
    expect(removedProject.status).toBe(204);
    expect((await requestBundle()).status).toBe(404);
    const completed = await bundleEntries(transfer);
    expect(completed.get("result.pdf")).toEqual(pdf);
    expect(completed.get("source.zip")).toEqual(archive);
    await vi.waitFor(() =>
      expect(database.cleanupBacklog().count).toBe(pendingBeforeDeletion + 1),
    );
    expect(
      (await app.request(downloadPath, { headers: assertion("user") })).status,
    ).toBe(404);
    const siblingDownload = await app.request(
      `/app/api/v1/projects/${secondProject.id}/revisions/${otherRevision.id}/source.zip`,
      { headers: assertion("user") },
    );
    expect(siblingDownload.status).toBe(200);
    expect(Buffer.from(await siblingDownload.arrayBuffer())).toEqual(archive);
  });

  it("shares the deployed package and font inventory with Remote MCP", async () => {
    const fixture = setup();
    const capabilities = await fixture.app.request("/app/api/v1/environment", {
      headers: assertion("user"),
    });
    await expect(
      conform("GET /environment", capabilities, 200),
    ).resolves.toMatchObject({
      texliveVersion: "2026",
      engines: ["lualatex"],
      shellEscape: false,
      networkAccess: false,
    });
    const check = await fixture.app.request(
      "/app/api/v1/environment/packages/check",
      {
        method: "POST",
        headers: mutation("user"),
        body: JSON.stringify({ names: ["TikZ", "tikz"] }),
      },
    );
    await expect(
      conform("POST /environment/packages/check", check, 200),
    ).resolves.toMatchObject({
      items: [
        { name: "TikZ", available: false, suggestedName: "tikz" },
        { name: "tikz", available: true },
      ],
    });
    const search = await fixture.app.request(
      "/app/api/v1/environment/packages/search?query=TikZ",
      { headers: assertion("user") },
    );
    await expect(
      conform("GET /environment/packages/search", search, 200),
    ).resolves.toMatchObject({ matches: ["tikz"], suggestedName: "tikz" });
    const packages = await fixture.app.request(
      "/app/api/v1/environment/packages/search?query=tabular",
      { headers: assertion("user") },
    );
    await expect(
      conform("GET /environment/packages/search", packages, 200),
    ).resolves.toMatchObject({
      matches: ["tabularray"],
      check: { name: "tabular", available: false, state: "not_found" },
    });
    const fonts = await fixture.app.request(
      "/app/api/v1/environment/fonts/search?query=harano",
      { headers: assertion("user") },
    );
    await expect(
      conform("GET /environment/fonts/search", fonts, 200),
    ).resolves.toMatchObject({
      matches: ["Harano Aji Mincho"],
    });
  });
});

function setup(limits?: Parameters<typeof createAppApiFixture>[0]) {
  const fixture = createAppApiFixture(limits);
  databases.push(fixture.database);
  roots.push(fixture.root);
  return fixture;
}

async function bundleEntries(response: Response) {
  expect(response.status).toBe(200);
  return readZipBytes(Buffer.from(await response.arrayBuffer()));
}
