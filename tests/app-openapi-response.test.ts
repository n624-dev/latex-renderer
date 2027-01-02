import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  artifactStoragePath,
  type ArtifactRow,
} from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { expect, it, onTestFinished } from "vitest";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import { zipFiles } from "../packages/renderer-core/src/source-archive.js";
import { previewPng } from "./fixtures/preview-png.js";
import { assertion, createAppApiFixture, mutation } from "./helpers/app-api.js";
import { openApiOperations } from "./helpers/http-route-contract.js";
import {
  checkFontResponses,
  responseContract,
} from "./helpers/openapi-response.js";

it("validates a successful reply from every Browser App operation", async () => {
  const { app, database, root, tickets } = createAppApiFixture();
  onTestFinished(() => {
    database.close();
    rmSync(root, { recursive: true });
  });
  const conform = responseContract("app");
  let keys = 0;

  /** Expands the documented path and checks the reply against its schema. */
  async function check<T>(
    operation: string,
    status: number,
    parameters: Record<string, string> = {},
    body?: object,
    query = "",
  ): Promise<T> {
    const [method = "", path = ""] = operation.split(" ");
    const url = path.replace(/\{(\w+)\}/g, (_, name: string) => {
      const value = parameters[name];
      if (value === undefined) throw new Error(`Missing ${name}: ${operation}`);
      return value;
    });
    const response = await app.request(`/app/api/v1${url}${query}`, {
      method,
      headers:
        method === "GET"
          ? assertion("user")
          : {
              ...mutation("user"),
              "Idempotency-Key": `app-openapi-response-${++keys}`,
            },
      ...(body && { body: JSON.stringify(body) }),
    });
    return (await conform(operation, response, status)) as T;
  }

  function finishJob(jobId: string, files: Record<string, Buffer>) {
    const now = new Date().toISOString();
    for (const [path, content] of Object.entries(files)) {
      const artifact: ArtifactRow = {
        id: `artifact_${jobId}_${path}`,
        job_id: jobId,
        type: path.endsWith(".pdf") ? "pdf" : "preview",
        relative_path: path,
        storage_generation: 1,
        size: content.length,
        sha256: sha256Hex(content),
        created_at: now,
      };
      const stored = artifactStoragePath(root, artifact);
      mkdirSync(dirname(stored), { recursive: true });
      writeFileSync(stored, content);
      database.artifacts.insert(artifact);
    }
    database.raw
      .prepare("UPDATE jobs SET status='succeeded',completed_at=? WHERE id=?")
      .run(now, jobId);
  }

  await check("GET /me", 200);
  await check("PATCH /me/locale", 200, {}, { locale: "ja" });

  await check("GET /environment", 200);
  for (const [kind, name] of [
    ["packages", "amsmath"],
    ["fonts", "Latin Modern Roman"],
  ] as const) {
    await check(
      `POST /environment/${kind}/check`,
      200,
      {},
      { names: [name, "missing"] },
    );
    await check(
      `GET /environment/${kind}/search`,
      200,
      {},
      undefined,
      "?query=a",
    );
  }

  // One-off Source
  const tex = Buffer.from("\\documentclass{article}");
  const zip = await zipFiles([{ path: "main.tex", bytes: tex }], {
    maxArchiveBytes: 4096,
    maxFileBytes: 4096,
    maxExtractedBytes: 4096,
    maxEntries: 10,
    maxFiles: 10,
    maxDepth: 10,
    maxNameLength: 200,
  });
  const { sourceId, uploadTicket } = await check<{
    sourceId: string;
    uploadTicket: string;
  }>(
    "POST /source-tickets",
    201,
    {},
    { size: zip.length, sha256: sha256Hex(zip) },
  );
  const uploaded = await createRendererApp({
    database,
    tickets,
    storageRoot: root,
    minFreeStorageBytes: 1,
    maxUploadBytes: 4096,
    artifactRetentionHours: 24,
  }).request(`/api/v1/sources/${sourceId}/content`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${uploadTicket}`,
      "Content-Type": "application/zip",
      "Content-Length": String(zip.length),
    },
    body: Uint8Array.from(zip),
  });
  expect(uploaded.status).toBe(204);
  const source = { id: sourceId };
  await expect(check("GET /sources/{id}", 200, source)).resolves.toMatchObject({
    availability: "ready",
    paths: ["main.tex"],
  });
  await expect(
    check("GET /sources/{id}/archive", 200, source),
  ).resolves.toEqual(zip);
  await expect(
    check("GET /sources/{id}/file", 200, source, undefined, "?path=main.tex"),
  ).resolves.toEqual(tex);
  await expect(
    check(
      "GET /sources/downloads/{sourceId}/{kind}",
      200,
      { sourceId, kind: "archive" },
      undefined,
      `?sha256=${sha256Hex(zip)}`,
    ),
  ).resolves.toEqual(zip);

  // Project, Draft and document state
  const { id } = await check<{ id: string }>(
    "POST /projects",
    201,
    {},
    { displayName: "Contract" },
  );
  const project = { id };
  await check("GET /projects", 200);
  await check("PATCH /projects/{id}", 200, project, { displayName: "Renamed" });
  await check("GET /projects/{id}/storage-usage", 200, project);
  await check("PATCH /projects/{id}/document-state/conditions", 200, project, {
    expectedVersion: 0,
    entries: [
      { kind: "purpose", basis: "user_specified", text: "Check the contract" },
    ],
  });
  await check("GET /projects/{id}/document-state", 200, project);
  await expect(
    check("GET /projects/{id}/draft", 200, project),
  ).resolves.toBeNull();
  await check("POST /projects/{id}/draft", 200, project);
  await check("PUT /projects/{id}/draft/file", 200, project, {
    version: 1,
    path: "main.tex",
    text: tex.toString(),
  });
  await expect(
    check(
      "GET /projects/{id}/draft/file",
      200,
      project,
      undefined,
      "?path=main.tex&version=2",
    ),
  ).resolves.toMatchObject({ text: tex.toString() });
  const contentPath = "/projects/{id}/draft/file/content";
  await conform(
    `PUT ${contentPath}`,
    await app.request(
      `/app/api/v1${contentPath.replace("{id}", id)}?path=notes.txt&version=2&size=5`,
      {
        method: "PUT",
        headers: {
          ...mutation("user"),
          "Content-Type": "application/octet-stream",
        },
        body: "Notes",
      },
    ),
    200,
  );
  await check("PATCH /projects/{id}/draft", 200, project, {
    version: 3,
    files: [{ path: "notes.txt", remove: true }],
  });
  await check("GET /projects/{id}/draft", 200, project);
  const { revisionId } = await check<{ revisionId: string }>(
    "POST /projects/{id}/draft/revisions",
    200,
    project,
    { version: 4, displayName: "First" },
  );
  await check("POST /projects/{id}/draft/preview", 202, project, {
    version: 4,
  });
  await check("GET /projects/{id}/draft/preview", 200, project);
  await check("POST /projects/{id}/draft/replace", 200, project, {
    revisionId,
    version: 4,
  });

  // Saved revision and its outputs
  const revision = { id, revisionId };
  const revisionPath = "/projects/{id}/revisions/{revisionId}";
  await check(`GET ${revisionPath}/source.zip`, 200, revision);
  const { jobId } = await check<{ jobId: string }>(
    `POST ${revisionPath}/render`,
    201,
    revision,
    { outputs: ["pdf", "svg"] },
  );
  const job = { id: jobId };
  const pdf = Buffer.from("%PDF-1.7\nfixture\n");
  finishJob(jobId, { "result.pdf": pdf, "previews/page-001.png": previewPng });
  const manifest = await check<{ jobId: string; pdfSha256: string }>(
    "GET /jobs/{id}/manifest",
    200,
    job,
    undefined,
    "?offset=0&limit=1",
  );
  expect(manifest).toMatchObject({
    jobId,
    pdfSha256: sha256Hex(pdf),
    production: { projectId: id },
    fontEvidence: { pdf: { status: "not_recorded", items: [] } },
    page: { offset: 0, limit: 1 },
  });
  await expect(
    check(`GET ${revisionPath}/jobs`, 200, revision),
  ).resolves.not.toHaveProperty("fontEvidence");
  await expect(
    check(
      `GET ${revisionPath}/jobs`,
      200,
      revision,
      undefined,
      "?includeFonts=true&pageSize=1",
    ),
  ).resolves.toMatchObject({
    projectId: id,
    revisionId,
    fontEvidence: { pinned: { status: "recorded", items: [] } },
  });
  await check("GET /projects/{id}", 200, project);
  await check("GET /jobs", 200);
  const input = String(database.jobs.getVisible(jobId)?.source_id);
  await expect(
    check("GET /jobs", 200, {}, undefined, "?sourceId=" + input),
  ).resolves.toMatchObject({
    items: [
      {
        id: jobId,
        sourceId: input,
        results: { pdf: true, svg: [], bundleEligible: true },
      },
    ],
    hasMore: false,
  });
  await check("GET /jobs", 400, {}, undefined, "?sourceId=invalid");
  await check("GET /storage-usage", 200);
  await check("GET /storage-usage", 200, {}, undefined, "?inputs=true");
  await check("GET /projects/{id}", 200, project, undefined, "?cleanup=true");
  await check("POST /projects/{id}/revision-protection", 200, project, {
    revisionId,
    protected: true,
  });
  const { planHash } = await check<{ planHash: string }>(
    "POST /projects/{id}/revision-cleanup/plan",
    200,
    project,
    { revisionIds: [revisionId] },
  );
  await check("POST /projects/{id}/revision-cleanup/apply", 409, project, {
    revisionIds: [revisionId],
    planHash,
  });
  await check(
    "GET /projects/{id}/revision-cleanup/status",
    200,
    project,
    undefined,
    "?planHash=" + planHash,
  );
  await expect(check("GET /jobs/{id}", 200, job)).resolves.toMatchObject({
    engine: "lualatex",
    fontIds: [],
    fontEvidence: { pinned: { status: "recorded", items: [] } },
    runtimeDigest: null,
  });
  const pdfSha256 = sha256Hex(pdf);
  await expect(
    check("GET /jobs/{id}/manifest", 200, job, undefined, "?offset=0&limit=1"),
  ).resolves.toMatchObject({
    jobId,
    production: { projectId: id },
    canonicalPdf: { sha256: pdfSha256, generation: 1, downloadable: true },
    page: { offset: 0, limit: 1, nextOffset: 1 },
  });
  await check("POST /jobs/{id}/access-ticket", 200, job);
  await check("GET /jobs/{id}/archive", 200, job);
  await expect(
    check("GET /jobs/{id}/artifacts/{path}", 200, {
      ...job,
      path: "result.pdf",
    }),
  ).resolves.toEqual(pdf);
  await expect(
    check("GET /jobs/{id}/previews/{name}", 200, {
      ...job,
      name: "page-001.png",
    }),
  ).resolves.toEqual(previewPng);
  await check(
    `GET ${revisionPath}/jobs/{jobId}/bundle.zip`,
    200,
    { ...revision, jobId },
    undefined,
    `?pdfSha256=${pdfSha256}`,
  );

  const rendered = await check<{ jobId: string; revisionId: string }>(
    "POST /render-tickets",
    201,
    {},
    {
      sourceId,
      entrypoint: "main.tex",
      projectId: id,
      displayName: "Second",
      originalFilename: "source.zip",
      outputs: ["pdf"],
    },
  );
  finishJob(rendered.jobId, { "result.pdf": pdf });
  const before = { jobId, pdfSha256 };
  const after = { jobId: rendered.jobId, pdfSha256 };
  await expect(
    check("POST /pdf-inspections/compare", 200, {}, { before, after }),
  ).resolves.toMatchObject({
    before: { ...before, revisionId },
    after: { ...after, revisionId: rendered.revisionId },
    samePdfBytes: true,
    pdfMetadata: "not_checked",
    extractedText: "not_checked",
    visual: "not_checked",
    executionComparison: { regeneration: "not_checked" },
    fontDiff: {
      pdf: {
        before: "not_recorded",
        after: "not_recorded",
        added: [],
        removed: [],
        changed: [],
      },
    },
  });

  // Retry the failed SVG stage after comparing the two completed jobs.
  database.raw
    .prepare(
      `INSERT INTO job_output_stages
        (job_id,source_sha256,source_id,entrypoint,project_revision_id,renderer_image,
         pdf_status,svg_status,pdf_generation,pdf_sha256,synctex_sha256,pdf_completed_at)
       SELECT id,source_sha256,source_id,entrypoint,project_revision_id,?,
              'succeeded','failed',1,?,?,completed_at
       FROM jobs WHERE id=?`,
    )
    .run(
      process.env.RENDERER_IMAGE ?? "fixture",
      pdfSha256,
      "f".repeat(64),
      jobId,
    );
  database.raw.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(jobId);
  await check("POST /jobs/{id}/retry-svg", 202, job);
  await check("POST /jobs/{id}/cancel", 202, job);

  const old = "2020-01-01T00:00:00.000Z";
  const heldJob = { id: rendered.jobId };
  database.raw
    .prepare("UPDATE jobs SET completed_at=? WHERE id=?")
    .run(old, rendered.jobId);
  database.raw
    .prepare(
      "INSERT INTO project_kept_jobs(job_id,project_id,reason,policy_id,kept_at) VALUES (?,?,'individual','policy_test',?)",
    )
    .run(rendered.jobId, id, old);
  database.raw
    .prepare("UPDATE jobs SET output_size=? WHERE id=?")
    .run(pdf.length, rendered.jobId);
  const storageResults = await check<{ items: unknown[] }>(
    "GET /jobs",
    200,
    {},
    undefined,
    "?sort=size",
  );
  expect(storageResults.items).toContainEqual(
    expect.objectContaining({
      id: rendered.jobId,
      isFinal: false,
      keptReason: "individual",
    }),
  );
  const held = {
    id: rendered.jobId,
    status: "succeeded",
    keptReason: "individual",
    retentionExpiresAt: null,
    expiredAt: null,
  };
  expect(await check("GET /jobs/{id}", 200, heldJob)).toMatchObject({
    ...held,
    hasOutputs: true,
  });
  const jobs = await check<{ items: unknown[] }>(
    "GET /jobs",
    200,
    {},
    undefined,
    "?projectId=" + id,
  );
  expect(jobs.items).toContainEqual(expect.objectContaining(held));
  expect(
    await check(
      "GET /jobs",
      200,
      {},
      undefined,
      `?projectId=${id}&status=succeeded`,
    ),
  ).toMatchObject({ items: [held] });
  expect(
    await check(
      "GET /jobs",
      200,
      {},
      undefined,
      "?projectId=project_" + "0".repeat(32),
    ),
  ).toMatchObject({ items: [] });
  database.raw
    .prepare("DELETE FROM project_kept_jobs WHERE job_id=?")
    .run(rendered.jobId);
  expect(await check("GET /jobs/{id}", 200, heldJob)).toMatchObject({
    status: "expired",
    hasOutputs: false,
  });
  for (const status of ["expired", "succeeded"]) {
    expect(
      await check(
        "GET /jobs",
        200,
        {},
        undefined,
        `?projectId=${id}&status=${status}&pageSize=1`,
      ),
    ).toMatchObject({
      items: status === "expired" ? [{ id: rendered.jobId, status }] : [],
      hasMore: false,
    });
  }
  database.raw
    .prepare("UPDATE jobs SET completed_at=? WHERE id=?")
    .run(new Date().toISOString(), rendered.jobId);
  await check("GET /projects/{id}/output-retention", 200, project);
  await check("PATCH /projects/{id}/output-retention", 200, project, {
    change: "all",
  });
  await check("PATCH /projects/{id}/output-retention", 200, project, {
    change: "cleanup",
  });
  await check("PATCH /projects/{id}/output-retention", 200, project, {
    change: "release-all",
  });
  await check("PATCH /projects/{id}/final-version", 200, project, {
    expectedSelectionRevision: null,
    target: { revisionId: rendered.revisionId, jobId: rendered.jobId },
  });
  database.raw
    .prepare("UPDATE jobs SET output_size=? WHERE id=?")
    .run(pdf.length + 1, jobId);
  const largest = await check<{ items: { id: string }[]; nextCursor: string }>(
    "GET /jobs",
    200,
    {},
    undefined,
    "?sort=size&pageSize=1",
  );
  expect(largest.items.map((item) => item.id)).toEqual([jobId]);
  expect(
    await check(
      "GET /jobs",
      200,
      {},
      undefined,
      "?sort=size&pageSize=1&status=running&projectId=project_" +
        "0".repeat(32),
    ),
  ).toMatchObject({ items: [job] });
  const bySize = await check<{ items: { id: string }[] }>(
    "GET /jobs",
    200,
    {},
    undefined,
    "?sort=size&pageSize=1&cursor=" + encodeURIComponent(largest.nextCursor),
  );
  expect(bySize.items.find((item) => item.id === rendered.jobId)).toMatchObject(
    { isFinal: true, outputBytes: pdf.length },
  );
  const newest = await check<{ items: { id: string }[]; nextCursor: string }>(
    "GET /jobs",
    200,
    {},
    undefined,
    "?sort=newest&pageSize=1",
  );
  const oldest = await check<{ items: { id: string }[] }>(
    "GET /jobs",
    200,
    {},
    undefined,
    "?sort=oldest&pageSize=1",
  );
  expect(newest.items[0]).toHaveProperty("outputBytes");
  expect(oldest.items[0]).toHaveProperty("outputBytes");
  expect(
    [...newest.items, ...oldest.items].map((item) => item.id).sort(),
  ).toEqual([jobId, rendered.jobId].sort());
  for (const query of ["?sort=", "?sort=unknown"])
    await expect(
      check("GET /jobs", 400, {}, undefined, query),
    ).resolves.toMatchObject({
      error: { code: "INVALID_REQUEST" },
    });
  await expect(
    check("GET /jobs", 400, {}, undefined, "?sort=oldest&pageSize=51"),
  ).resolves.toMatchObject({
    error: { code: "INVALID_PAGE_SIZE" },
  });
  for (const prefix of ["?", "?sort=oldest&", "?sort=size&"])
    await expect(
      check(
        "GET /jobs",
        400,
        {},
        undefined,
        prefix + "cursor=" + newest.nextCursor,
      ),
    ).resolves.toMatchObject({
      error: { code: "INVALID_CURSOR" },
    });
  const { selectionRevision } = await check<{ selectionRevision: string }>(
    "GET /projects/{id}/final-version",
    200,
    project,
  );
  await check("PATCH /projects/{id}/final-version", 200, project, {
    expectedSelectionRevision: selectionRevision,
    target: null,
  });
  database.raw
    .prepare("UPDATE jobs SET status='failed' WHERE id=?")
    .run(rendered.jobId);
  await check("GET /jobs/{id}/diagnostics", 200, { id: rendered.jobId });
  await check("POST /jobs/{id}/retry", 202, { id: rendered.jobId });
  await check("DELETE /jobs/{id}", 204, { id: rendered.jobId });
  await check("DELETE /projects/{id}", 204, project);

  const cleanupProject = await check<{ id: string }>(
    "POST /projects",
    201,
    {},
    { displayName: "Cleanup" },
  );
  const removable = "revision_" + "f".repeat(32);
  for (const key of [removable, "revision_" + "e".repeat(32)])
    database.projects.insertRevision({
      id: key,
      projectId: cleanupProject.id,
      sourceId,
      displayName: "Old",
      originalFilename: "main.tex",
      entrypoint: key + ".tex",
      timestamp: new Date().toISOString(),
    });
  const selection = { revisionIds: [removable] };
  const plan = await check<{ planHash: string }>(
    "POST /projects/{id}/revision-cleanup/plan",
    200,
    cleanupProject,
    selection,
  );
  await check(
    "POST /projects/{id}/revision-cleanup/apply",
    200,
    cleanupProject,
    { ...selection, planHash: plan.planHash },
  );
  for (const { method, path } of openApiOperations(
    "openapi/app.openapi.yaml",
  )) {
    if (!path.startsWith("/fonts")) continue;
    const url = path.replace("{fontId}", "font_" + "0".repeat(32));
    await conform(
      method + " " + path,
      await app.request("/app/api/v1" + url, { method }),
      401,
    );
  }
  // Sharing requires an administrator who owns the registration.
  database.raw.exec("UPDATE users SET role='admin' WHERE id='user_one'");
  await checkFontResponses(conform, "", sourceId, (method, path, body) =>
    app.request("/app/api/v1" + path, {
      method,
      headers: {
        ...(method === "GET" ? assertion("user") : mutation("user")),
        ...(body && { "Content-Type": body.type }),
      },
      ...(body && { body }),
    }),
  );
  // Authenticated, isolated successes are exercised by font-transfer-api.test.ts.
  conform.expectComplete([
    "GET /fonts/families",
    "POST /fonts/transfers",
    "POST /fonts/transfers/{transferId}/files",
    "POST /fonts/transfers/{transferId}/selection",
    "GET /fonts/transfers/{transferId}",
    "DELETE /fonts/transfers/{transferId}",
  ]);
});
