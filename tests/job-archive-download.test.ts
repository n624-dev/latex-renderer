import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { unlinkSync, writeFileSync } from "node:fs";
import { readFile, readdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { artifactStoragePath } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { expect, it, onTestFinished, vi } from "vitest";
import gateway from "../apps/gateway-worker/src/index.js";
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

async function setup() {
  const f = await sourcePipelineFixture(
    {},
    { inProcess: true, authoringScopes: [] },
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
  expect(await readZipBytes(Buffer.from(await plain.arrayBuffer()))).toEqual(
    outputs,
  );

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
  expect(await readZipBytes(body)).toEqual(
    new Map([["source.zip", zip], ...outputs]),
  );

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
  expect(await readZipBytes(Buffer.from(await failed.arrayBuffer()))).toEqual(
    new Map([["source.zip", zip], ...(await stored(f, failedId))]),
  );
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
