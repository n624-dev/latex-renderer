import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { unlinkSync, writeFileSync } from "node:fs";
import { readFile, readdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { artifactStoragePath } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  createMcpOperations,
  downloadArtifactsOutputSchema,
} from "../packages/mcp-core/src/index.js";
import gateway from "../apps/gateway-worker/src/index.js";
import { jobArchiveManifest } from "../packages/renderer-core/src/job-archive-manifest.js";
import { zipFiles } from "../packages/renderer-core/src/source-archive.js";
import { readZipBytes } from "./fixtures/zip-text-files.mjs";
import { responseContract } from "./helpers/openapi-response.js";
import {
  pipelineDocument,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

type Fixture = Awaited<ReturnType<typeof sourcePipelineFixture>>;
const contract = responseContract("gateway");
const operation = "GET /api/v1/job-tickets/{jobId}/archive";

async function setup(
  authoringScopes: (
    "render:project:read" | "render:draft:write" | "render:draft:read"
  )[] = [],
) {
  const f = await sourcePipelineFixture(
    {},
    { inProcess: true, authoringScopes },
  );
  onTestFinished(f.close);
  return f;
}

async function upload(f: Fixture, client = f.client) {
  const zip = await zipFiles(
    [
      { path: "main.tex", bytes: Buffer.from(pipelineDocument()) },
      { path: "資料/データ.dat", bytes: randomBytes(1024 * 1024) },
    ],
    {
      ...f.config,
      maxArchiveBytes: f.config.maxUploadBytes,
      maxFileBytes: f.config.maxUploadBytes,
      maxEntries: f.config.maxZipEntries,
      maxFiles: f.config.maxFileCount,
      maxDepth: 10,
      maxNameLength: 200,
    },
  );
  const path = join(f.root, "upload.zip");
  await writeFile(path, zip);
  const info = await client.createSource(
    zip.length,
    sha256Hex(zip),
    "job-archive-source",
  );
  await client.uploadSource(info, path, zip.length);
  return { zip, id: info.sourceId };
}

async function queue(
  f: Fixture,
  sourceId: string,
  key: string,
  client = f.client,
) {
  return (
    await client.createSourceJob(sourceId, "main.tex", key, ["pdf"], "xelatex")
  ).jobId;
}

function url(jobId: string, includeSource = true) {
  return `/api/v1/job-tickets/${jobId}/archive${includeSource ? "?includeSource=true" : ""}`;
}

function get(f: Fixture, path: string, token = f.token, signal?: AbortSignal) {
  return fetch(f.origin + path, {
    headers: { Authorization: `Bearer ${token}` },
    ...(signal && { signal }),
  });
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
    name: "archive",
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

function leases(f: Fixture) {
  const count = (table: string) =>
    f.database.raw.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()
      ?.count;
  return [count("source_download_leases"), count("artifact_download_leases")];
}
const idle = (f: Fixture) =>
  vi.waitFor(() => expect(leases(f)).toEqual([0, 0]));

async function failure(
  f: Fixture,
  reply: Response,
  status: number,
  code: string,
) {
  await expect(contract(operation, reply, status)).resolves.toMatchObject({
    error: { code },
  });
  await idle(f);
}

async function stored(f: Fixture, jobId: string) {
  const files = new Map<string, Buffer>();
  for (const row of f.database.artifacts.listDownloadable(jobId, {
    retentionHours: 24,
  }))
    files.set(
      row.relative_path,
      await readFile(artifactStoragePath(f.storage, row)),
    );
  return files;
}

async function checkBundle(bytes: Buffer, expected: Map<string, Buffer>) {
  const actual = await readZipBytes(bytes);
  const metadata = actual.get("manifest.json");
  assert.ok(metadata);
  actual.delete("manifest.json");
  expect(actual).toEqual(expected);
  const manifest = JSON.parse(metadata.toString()) as {
    files: { path: string; size: number; sha256: string }[];
  };
  expect(manifest.files).toHaveLength(actual.size);
  for (const [path, file] of actual)
    expect(manifest.files).toContainEqual(
      expect.objectContaining({
        path,
        size: file.length,
        sha256: sha256Hex(file),
      }),
    );
  return manifest;
}

it("returns the exact outputs, with the original Source only on request", async () => {
  const f = await setup();
  const { zip, id } = await upload(f);
  const jobId = await queue(f, id, "job-archive-exact-bytes");
  await f.runNext();
  const outputs = await stored(f, jobId);
  expect(outputs.has("result.pdf")).toBe(true);
  expect(outputs.size).toBeGreaterThan(1);

  const plain = await get(f, url(jobId, false));
  expect(plain.headers.get("Content-Disposition")).toBe(
    `attachment; filename="${jobId}-artifacts.zip"`,
  );
  expect(plain.headers.get("Cache-Control")).toContain("no-store");
  expect(plain.headers.get("X-Accel-Buffering")).toBe("no");
  expect(
    await checkBundle(Buffer.from(await plain.arrayBuffer()), outputs),
  ).toMatchObject({
    jobId,
    engine: "xelatex",
    entrypoint: "main.tex",
    sourceId: id,
    inputSha256: sha256Hex(zip),
    production: { rendererVersion: expect.any(String) as unknown },
    recordedTiming: {
      createdAt: expect.any(String) as unknown,
      finishedAt: expect.any(String) as unknown,
    },
    omitted: expect.arrayContaining([
      { path: "source.zip", reason: "not_requested" },
      { path: "svg/manifest.json", reason: "not_requested" },
    ]) as unknown,
  });

  // Through the Gateway Worker application as well.
  const edge = await gateway.request(
    url(jobId),
    { headers: { Authorization: `Bearer ${f.token}` } },
    {
      INTERNAL_API: {
        fetch: (input, init) => f.internalFetch(new Request(input, init)),
      },
    },
  );
  const body = await contract(operation, edge, 200);
  assert.ok(Buffer.isBuffer(body));
  await checkBundle(body, new Map([["source.zip", zip], ...outputs]));

  const destination = join(f.root, "job.zip");
  await f.client.downloadJobArchive(jobId, destination, {
    includeSource: true,
  });
  expect(
    (await readZipBytes(await readFile(destination))).get("source.zip"),
  ).toEqual(zip);
  await idle(f);

  // A Job that failed keeps its log and Source together.
  f.failNextPdf(1);
  const failedId = await queue(f, id, "job-archive-failed-job");
  await f.runNext();
  const failed = await get(f, url(failedId));
  expect(failed.status).toBe(200);
  expect(
    await checkBundle(
      Buffer.from(await failed.arrayBuffer()),
      new Map([["source.zip", zip], ...(await stored(f, failedId))]),
    ),
  ).toMatchObject({
    jobId: failedId,
    status: "failed",
    omitted: expect.arrayContaining([
      { path: "result.pdf", reason: "failed" },
    ]) as unknown,
  });
});

it("infers diagnostic expiry without a checkpoint only for successful PDF rendering", async () => {
  const f = await setup();
  const { id } = await upload(f);
  const jobId = await queue(f, id, "job-archive-no-checkpoint");
  await f.runNext();
  const job = f.database.jobs.get(jobId);
  assert.ok(job);
  expect(f.database.outputStages.checkpoint(jobId)).toBeUndefined();
  f.database.raw
    .prepare(
      "DELETE FROM artifacts WHERE job_id=? AND relative_path IN ('compile.log','errors.json')",
    )
    .run(jobId);
  const omitted = (changes: Partial<typeof job>) => {
    const { bytes } = jobArchiveManifest(
      f.database,
      {
        ...job,
        completed_at: new Date(Date.now() - 2 * 3600000).toISOString(),
        artifact_retention_hours: 1,
        log_retention_hours: 1,
        ...changes,
      },
      24,
      f.origin,
      {},
      [],
    );

    const { omitted } = JSON.parse(bytes.toString()) as {
      omitted: { path: string; reason: string }[];
    };
    return Object.fromEntries(
      omitted.map(({ path, reason }) => [path, reason]),
    );
  };
  expect(omitted({ artifact_retention_hours: 24 })).toMatchObject({
    "compile.log": "expired",
    "errors.json": "not_kept",
  });
  expect(omitted({})).toMatchObject({
    "errors.json": "expired",
    "svg/manifest.json": "not_requested",
  });
  expect(
    omitted({ outputs_json: JSON.stringify(["pdf", "svg"]) }),
  ).toMatchObject({
    "svg/compile.log": "not_kept",
    "svg/dependencies.json": "not_kept",
  });
  expect(omitted({ status: "failed" })).toMatchObject({
    "compile.log": "failed",
    "errors.json": "failed",
    // A recorded row takes precedence over the stage fallback.
    "dependencies.json": "expired",
  });
});

it("reports expired logs and only embeds current inspection evidence without requesting more", async () => {
  const f = await setup();
  const { id } = await upload(f);
  const jobId = await queue(f, id, "job-archive-expiry");
  await f.runNext();
  const past = new Date(Date.now() - 2 * 3600000).toISOString();
  f.database.raw
    .prepare(
      "UPDATE jobs SET completed_at=?,artifact_retention_hours=24,log_retention_hours=1 WHERE id=?",
    )
    .run(past, jobId);
  f.database.raw
    .prepare("UPDATE job_output_stages SET pdf_completed_at=? WHERE job_id=?")
    .run(past, jobId);
  const pdf = f.database.artifacts.recordedPdf(jobId);
  assert.ok(pdf);
  const timestamp = new Date().toISOString();
  const report = f.database.pdfInspections.request(
    pdf,
    new Date(Date.now() + 60000).toISOString(),
    timestamp,
  );
  const json = '{"checks":{}}';
  f.database.raw
    .prepare(
      "UPDATE pdf_inspections SET status='ready',result_json=? WHERE id=?",
    )
    .run(json, report.id);
  const request = vi.spyOn(f.database.pdfInspections, "request");
  onTestFinished(() => request.mockRestore());
  const download = async () => {
    const reply = await get(f, url(jobId, false));
    const files = await readZipBytes(Buffer.from(await reply.arrayBuffer()));
    expect(files.has("compile.log")).toBe(false);
    return JSON.parse(files.get("manifest.json")?.toString() ?? "") as Record<
      string,
      unknown
    >;
  };
  expect(await download()).toMatchObject({
    qualityReport: { checks: {} },
    production: { qualityReport: { sha256: sha256Hex(json) } },
    omitted: expect.arrayContaining([
      { path: "compile.log", reason: "expired" },
    ]) as unknown,
  });
  f.database.raw
    .prepare("UPDATE pdf_inspections SET expires_at=? WHERE id=?")
    .run(past, report.id);
  const expired = await download();
  expect(expired).not.toHaveProperty("qualityReport");
  expect(expired.omitted).toContainEqual({
    path: "quality-report.json",
    reason: "expired",
  });
  f.database.raw
    .prepare(
      "UPDATE pdf_inspections SET status='failed',error_code='PDF_INSPECTION_OUTPUT_LIMIT',result_json=NULL,expires_at=? WHERE id=?",
    )
    .run(new Date(Date.now() + 60000).toISOString(), report.id);
  expect((await download()).omitted).toContainEqual({
    path: "quality-report.json",
    reason: "too_large",
  });
  expect(request).not.toHaveBeenCalled();
});

it("saves the combined ZIP exclusively under an allowed Local MCP root", async () => {
  const f = await setup();
  const { id, zip } = await upload(f);
  const jobId = await queue(f, id, "job-archive-local");
  await f.runNext();
  const operations = createMcpOperations({
    clientFactory: () => Promise.resolve(f.client),
    allowedRoots: [f.root],
  });
  const save = (directory: string) =>
    operations.downloadRenderArtifacts(
      jobId,
      directory,
      undefined,
      undefined,
      undefined,
      true,
    );
  await expect(save(dirname(f.root))).rejects.toMatchObject({
    code: "OUTSIDE_ALLOWED_ROOT",
  });
  const output = join(f.root, "local");
  const result = downloadArtifactsOutputSchema.parse(await save(output)).result;
  assert.ok(result?.bundle);
  const bytes = await readFile(result.bundle.path);
  expect(result.bundle).toMatchObject({
    size: bytes.length,
    sha256: sha256Hex(bytes),
  });
  await checkBundle(
    bytes,
    new Map([["source.zip", zip], ...(await stored(f, jobId))]),
  );
  await expect(save(output)).rejects.toMatchObject({ code: "OUTPUT_CONFLICT" });
  expect(await readFile(result.bundle.path)).toEqual(bytes);
});

it.each([false, true])(
  "requires revision access for the exact saved Job ZIP (project read %s)",
  async (allowed) => {
    const f = await setup(allowed ? ["render:project:read"] : []);
    const { id, zip } = await upload(f);
    const project = await f.client.createProject("Paper");
    const revision = await f.client.attachProjectRevision({
      projectId: project.id,
      sourceId: id,
      entrypoint: "main.tex",
      engine: "xelatex",
      displayName: "Original",
      originalFilename: "paper.zip",
    });
    const { jobId } = await f.client.renderProjectRevision(
      project.id,
      revision.id,
      "job-archive-revision",
    );
    await f.runNext();
    f.database.raw
      .prepare("UPDATE sources SET one_off_download=0 WHERE id=?")
      .run(id);
    const plain = await get(f, url(jobId, false));
    await checkBundle(
      Buffer.from(await plain.arrayBuffer()),
      await stored(f, jobId),
    );
    const response = await get(f, url(jobId));
    if (!allowed) {
      await failure(f, response, 403, "INSUFFICIENT_SCOPE");
      return;
    }
    const expected = new Map([
      ["source.zip", zip] as const,
      ...(await stored(f, jobId)),
    ]);
    expect(
      await checkBundle(Buffer.from(await response.arrayBuffer()), expected),
    ).toMatchObject({
      projectRevisionId: revision.id,
      sourceId: id,
    });
    const operations = createMcpOperations({
      clientFactory: () => Promise.resolve(f.client),
      allowedRoots: [f.root],
    });
    const local = downloadArtifactsOutputSchema.parse(
      await operations.downloadRenderArtifacts(
        jobId,
        join(f.root, "saved"),
        undefined,
        undefined,
        undefined,
        true,
      ),
    );
    assert.ok(local.result?.bundle);
    await checkBundle(await readFile(local.result.bundle.path), expected);
    f.database.raw
      .prepare("UPDATE jobs SET entrypoint='another.tex' WHERE id=?")
      .run(jobId);
    await failure(f, await get(f, url(jobId)), 409, "DELIVERY_TARGET_MISMATCH");
    f.database.raw
      .prepare("UPDATE projects SET deleted_at=? WHERE id=?")
      .run(new Date().toISOString(), project.id);
    await failure(f, await get(f, url(jobId)), 404, "SOURCE_NOT_FOUND");
  },
);

it("explains how to recover the rendered draft version without substituting the base revision", async () => {
  const f = await setup([
    "render:project:read",
    "render:draft:read",
    "render:draft:write",
  ]);
  const { id } = await upload(f);
  const { id: projectId } = await f.client.createProject("Draft");
  const revision = await f.client.attachProjectRevision({
    projectId,
    sourceId: id,
    entrypoint: "main.tex",
    engine: "xelatex",
    displayName: "Base",
    originalFilename: "draft.zip",
  });
  await f.client.runAuthoringOperation("open_project_draft", {
    projectId,
    revisionId: revision.id,
  });
  const { jobId } = (await f.client.runAuthoringOperation(
    "render_project_draft",
    { projectId, version: 1 },
  )) as { jobId: string };
  await f.runNext();
  const reply = await get(f, url(jobId));
  expect(reply.status).toBe(200);
  const manifest = await checkBundle(
    Buffer.from(await reply.arrayBuffer()),
    await stored(f, jobId),
  );
  expect(manifest).toMatchObject({
    inputKind: "draft_manifest",
    omitted: expect.arrayContaining([
      {
        path: "source.zip",
        reason: "unsaved_draft",
        recovery: {
          projectId,
          requiredDraftVersion: 1,
          ifCurrent: {
            cli: [
              "n624-latex draft save <projectId> <requiredDraftVersion> <name>",
              "n624-latex projects source <projectId> <revisionId>",
            ],
            mcp: ["save_project_draft", "get_project_revision_downloads"],
          },
          otherwise: "use_original_files",
        },
      },
    ]) as unknown,
  });
  await idle(f);
});

it("answers HEAD like the Source download routes and keeps no lease", async () => {
  const f = await setup();
  const { id } = await upload(f);
  const jobId = await queue(f, id, "job-archive-head-request");
  await f.runNext();
  const path = url(jobId);
  const internal = (method: string) =>
    f.internalFetch(
      new Request(
        `http://internal.invalid/internal/v1/jobs/${jobId}/archive?includeSource=true`,
        {
          method,
          headers: { Authorization: `Bearer ${f.token}` },
        },
      ),
    );
  const head = await internal("HEAD");
  expect(head.status).toBe(200);
  expect(head.headers.get("Content-Type")).toBe("application/zip");
  expect(await head.text()).toBe("");
  await idle(f);
  const edge = await gateway.request(path, { method: "HEAD" });
  const sibling = await gateway.request(
    `/api/v1/sources/downloads/${id}/archive`,
    { method: "HEAD" },
  );
  expect([edge.status, sibling.status]).toEqual([405, 405]);
});

it("gives a key no more than its Job tickets and Source downloads", async () => {
  const f = await setup();
  const { id } = await upload(f);
  const jobId = await queue(f, id, "job-archive-access-checks");
  await f.runNext();
  const foreign = await upload(f, f.outsider);
  const foreignJob = await queue(
    f,
    foreign.id,
    "job-archive-foreign-job",
    f.outsider,
  );
  await f.runNext();
  const sameUser = createKey(f, ["render:read:own"], "pipeline_account_1");
  const sameAccount = createKey(f, ["render:read:own"]);
  const createOnly = createKey(f, ["render:create"]);
  const admin = createKey(f, ["admin:*"], undefined, "admin");
  for (const includeSource of [false, true]) {
    const path = url(jobId, includeSource);
    await failure(
      f,
      await get(f, url(foreignJob, includeSource)),
      404,
      "JOB_NOT_FOUND",
    );
    for (const { token } of [sameUser, sameAccount]) {
      // The ticket route refuses the same keys.
      const ticket = await fetch(`${f.origin}/api/v1/job-tickets/${jobId}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(ticket.status).toBe(404);
      await failure(f, await get(f, path, token), 404, "JOB_NOT_FOUND");
    }
    await failure(
      f,
      await get(f, path, createOnly.token),
      403,
      "INSUFFICIENT_SCOPE",
    );
    await failure(f, await get(f, path, admin.token), 401, "UNAUTHORIZED");
    const direct = await f.internalFetch(
      new Request(
        `http://internal.invalid${path.replace("/api/v1/job-tickets", "/internal/v1/jobs")}`,
        {
          headers: { Authorization: `Bearer ${admin.token}` },
        },
      ),
    );
    expect(direct.status).toBe(403);
    const { jobTicket } = await f.client.renewJobTicket(jobId);
    await failure(f, await get(f, path, jobTicket), 401, "UNAUTHORIZED");
  }
  await failure(
    f,
    await get(f, url(jobId, false) + "?includeSource=1"),
    400,
    "INVALID_REQUEST",
  );
});

it("rejects a key that is revoked before or while the files are checked", async () => {
  const f = await setup();
  const { id } = await upload(f);
  const jobId = await queue(f, id, "job-archive-revoked-key");
  await f.runNext();
  const revoke = () =>
    f.database.raw
      .prepare(
        "UPDATE api_keys SET revoked_at=? WHERE service_account_id='pipeline_account_0'",
      )
      .run(new Date().toISOString());
  for (const includeSource of [false, true]) {
    f.database.raw.prepare("UPDATE api_keys SET revoked_at=NULL").run();
    const createLease = f.database.artifacts.createLease.bind(
      f.database.artifacts,
    );
    const spy = vi
      .spyOn(f.database.artifacts, "createLease")
      .mockImplementationOnce((lease) => {
        createLease(lease);
        queueMicrotask(revoke);
      });
    await failure(
      f,
      await get(f, url(jobId, includeSource)),
      401,
      "API_KEY_INACTIVE",
    );
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    await failure(
      f,
      await get(f, url(jobId, includeSource)),
      401,
      "API_KEY_INACTIVE",
    );
  }
});

it("fails before the first byte when the Source or an output is unavailable", async () => {
  const f = await setup();
  const { id, zip } = await upload(f);
  const jobId = await queue(f, id, "job-archive-unavailable");
  await failure(f, await get(f, url(jobId)), 409, "JOB_NOT_FINISHED");
  await f.runNext();
  const source = join(f.storage, "sources", id, "source.zip");
  const log = f.database.artifacts
    .listDownloadable(jobId, { retentionHours: 24 })
    .find(({ type }) => type !== "pdf");
  assert.ok(log);
  const output = artifactStoragePath(f.storage, log);

  await rename(source, source + ".held");
  await failure(f, await get(f, url(jobId)), 410, "SOURCE_ARCHIVE_UNAVAILABLE");
  const outputsOnly = await get(f, url(jobId, false));
  expect(outputsOnly.status).toBe(200);
  await outputsOnly.arrayBuffer();
  await rename(source + ".held", source);

  await rename(output, output + ".held");
  await failure(f, await get(f, url(jobId)), 410, "ARTIFACT_NOT_AVAILABLE");
  const original = await readFile(output + ".held");
  const changed = Buffer.from(original);
  changed[0] = (changed[0] ?? 0) ^ 1;
  await writeFile(output, changed);
  await failure(
    f,
    await get(f, url(jobId, false)),
    410,
    "ARTIFACT_NOT_AVAILABLE",
  );
  await rename(output + ".held", output);

  const set = (column: string, value: string | number) =>
    f.database.raw
      .prepare(`UPDATE sources SET ${column}=? WHERE id=?`)
      .run(value, id);
  set("one_off_download", 0);
  await failure(f, await get(f, url(jobId)), 404, "SOURCE_NOT_FOUND");
  set("one_off_download", 1);
  set("status", "expired");
  await failure(f, await get(f, url(jobId)), 410, "SOURCE_EXPIRED");
  set("status", "ready");
  f.database.raw
    .prepare("UPDATE jobs SET source_sha256=? WHERE id=?")
    .run("0".repeat(64), jobId);
  await failure(f, await get(f, url(jobId)), 409, "SOURCE_DOWNLOAD_STALE");
  f.database.raw
    .prepare("UPDATE jobs SET source_sha256=? WHERE id=?")
    .run(sha256Hex(zip), jobId);

  const past = "2000-01-01T00:00:00.000Z";
  f.database.raw
    .prepare("UPDATE jobs SET completed_at=? WHERE id=?")
    .run(past, jobId);
  f.database.raw
    .prepare("UPDATE job_output_stages SET pdf_completed_at=? WHERE job_id=?")
    .run(past, jobId);
  for (const includeSource of [false, true])
    await failure(
      f,
      await get(f, url(jobId, includeSource)),
      410,
      "ARTIFACT_NOT_AVAILABLE",
    );
});

it("applies the Source transfer limit and releases every lease on cancellation", async () => {
  const f = await setup();
  const { id, zip } = await upload(f);
  const jobId = await queue(f, id, "job-archive-transfer-limit");
  await f.runNext();
  const active = [await get(f, url(jobId)), await get(f, url(jobId))];
  expect(active.map(({ status }) => status)).toEqual([200, 200]);
  expect(leases(f)[0]).toBe(2);
  const limited = await get(f, url(jobId));
  await expect(contract(operation, limited, 429)).resolves.toMatchObject({
    error: { code: "SOURCE_DOWNLOAD_LIMIT" },
  });
  expect(leases(f)[0]).toBe(2);
  for (const reply of active) await reply.body?.cancel();
  await idle(f);
  const reply = await get(f, url(jobId));
  expect(
    (await readZipBytes(Buffer.from(await reply.arrayBuffer()))).get(
      "source.zip",
    ),
  ).toEqual(zip);
  await idle(f);
});

it.each(["replaced", "removed"])(
  "aborts the ZIP when an output is %s after verification",
  async (change) => {
    const f = await setup();
    const { id } = await upload(f);
    const jobId = await queue(f, id, "job-archive-interrupted");
    await f.runNext();
    const row = f.database.artifacts
      .listDownloadable(jobId, {
        retentionHours: 24,
      })
      .find(({ type }) => type === "pdf");
    assert.ok(row);
    const path = artifactStoragePath(f.storage, row);
    // Leases are renewed after the preflight and before starting the ZIP.
    const renew = f.database.artifacts.renewLease.bind(f.database.artifacts);
    const spy = vi
      .spyOn(f.database.artifacts, "renewLease")
      .mockImplementationOnce((...args) => {
        unlinkSync(path);
        if (change === "replaced") writeFileSync(path, Buffer.alloc(row.size));
        return renew(...args);
      });
    onTestFinished(() => spy.mockRestore());
    const reply = await get(f, url(jobId));
    expect(reply.status).toBe(200);
    await expect(reply.arrayBuffer()).rejects.toThrow();
    expect(spy).toHaveBeenCalled();
    await idle(f);
  },
);

it("does not save an interrupted transfer as a complete ZIP", async () => {
  const f = await setup();
  const jobId = `job_${"a".repeat(32)}`;
  const destination = join(f.root, "partial.zip");
  const download = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([80, 75]));
          controller.error(new TypeError("terminated"));
        },
      }),
      { headers: { "Content-Type": "application/zip" } },
    ),
  );
  onTestFinished(() => {
    download.mockRestore();
  });
  await expect(
    f.client.downloadJobArchive(jobId, destination),
  ).rejects.toThrow();
  expect(
    (await readdir(dirname(destination))).filter((name) =>
      name.startsWith("partial"),
    ),
  ).toEqual([]);
});
