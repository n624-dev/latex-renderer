import { expect, it, onTestFinished, vi } from "vitest";
import {
  renderFontReceiptPreference,
  renderFontReceiptSchema,
} from "../packages/contracts/src/render-production.js";
import {
  retryJob,
  submitProjectRevisionRender,
} from "../packages/client-core/src/index.js";
import { createMcpOperations } from "../packages/mcp-core/src/index.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import { defined } from "./helpers/assert-defined.js";
import { allowNextFontShare } from "./helpers/font-evidence.js";
import { fontDeclaration, testFont } from "./helpers/fonts.js";
import { responseContract } from "./helpers/openapi-response.js";
import { sourcePipelineFixture } from "./helpers/source-pipeline.js";

const renderKey = "receipt-saved-render";
const retryKey = "receipt-whole-retry";
const conform = responseContract("gateway");

async function setup(shared: boolean) {
  const f = await sourcePipelineFixture(
    {},
    { inProcess: true, authoringScopes: [] },
  );
  onTestFinished(f.close);
  const { client, database: db } = f;
  const store = new RendererFontStore(db, f.storage, 20000000, 0);
  const uploader = "pipeline_other";
  async function share() {
    db.raw.prepare("UPDATE users SET role='admin' WHERE id=?").run(uploader);
    allowNextFontShare(db, uploader);
    const font = await store.upload(uploader, fontDeclaration, testFont());
    store.change(uploader, font.id, "share");
    return font.id;
  }
  const fontIds = shared ? [await share()] : [];
  const source = await f.renders.createSource(
    { userId: "pipeline_user", scopes: ["mcp:render"] },
    [{ path: "main.tex", text: "test" }],
  );
  const projectId = (await client.createProject("Receipt")).id;
  const { id: revisionId } = await client.attachProjectRevision({
    projectId,
    sourceId: source.id,
    entrypoint: "main.tex",
    displayName: "Saved",
    originalFilename: "test.zip",
    engine: "xelatex",
    fontIds,
  });
  function post(
    path: string,
    retry: boolean,
    prefer = renderFontReceiptPreference,
  ) {
    return fetch(f.origin + "/api/v1" + path, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + defined(f.token),
        "Content-Type": "application/json",
        Prefer: prefer,
        ...(!retry && { "Idempotency-Key": renderKey }),
      },
      body: JSON.stringify(retry ? { idempotencyKey: retryKey } : {}),
    });
  }
  const render = (prefer?: string) =>
    post(
      `/projects/${projectId}/revisions/${revisionId}/render`,
      false,
      prefer,
    );
  const retry = (id: string) => post(`/job-tickets/${id}/retry`, true);
  function finish(id: string) {
    db.raw
      .prepare("UPDATE jobs SET status='failed',completed_at=? WHERE id=?")
      .run(new Date().toISOString(), id);
  }
  return {
    ...f,
    db,
    projectId,
    revisionId,
    render,
    retry,
    finish,
    fontIds,
    store,
    uploader,
  };
}

it("reads the admitted Job on both paths, rechecks shared visibility and preserves CLI and MCP responses", async () => {
  const f = await setup(true);
  const { projectId, revisionId, client, db } = f;
  const [id] = f.fontIds;
  if (!id) throw new Error("Missing shared font");
  const recorded = {
    status: "recorded",
    items: [{ id, version: fontDeclaration.version }],
  };
  const reads = vi.spyOn(db.fonts, "recordedSelection");
  const first = await f.render();
  const render = (await conform(
    "POST /api/v1/projects/{projectId}/revisions/{revisionId}/render",
    first,
    201,
  )) as { jobId: string; fontReceipt: unknown };
  expect(renderFontReceiptSchema.parse(render.fontReceipt)).toEqual(recorded);
  const { jobId } = render;
  f.finish(jobId);
  const second = await f.retry(jobId);
  const retry = (await conform(
    "POST /api/v1/job-tickets/{jobId}/retry",
    second,
    200,
  )) as { job: { id: string }; fontReceipt: unknown };
  expect(retry.job.id).not.toBe(jobId);
  expect(reads).toHaveBeenLastCalledWith(retry.job.id, "pipeline_user");
  expect(renderFontReceiptSchema.parse(retry.fontReceipt)).toEqual(recorded);
  expect(await (await f.render()).json()).toMatchObject({
    jobId,
    fontReceipt: recorded,
  });
  expect(await (await f.retry(jobId)).json()).toEqual(retry);

  // Pass the extended wire responses through the existing CLI admission parsers.
  vi.mocked(fetch).mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const admitted = await submitProjectRevisionRender(
    client,
    projectId,
    revisionId,
    { idempotencyKey: renderKey },
  );
  expect(admitted.jobId).toBe(jobId);
  expect(admitted).not.toHaveProperty("fontReceipt");
  expect(await retryJob(client, jobId, { idempotencyKey: retryKey })).toEqual({
    jobId: retry.job.id,
    retryOfJobId: jobId,
    status: "queued",
  });

  reads.mockClear();
  const local = createMcpOperations({
    clientFactory: () => Promise.resolve(client),
  });
  expect(
    await local.runAuthoringOperation?.("retry_render", {
      jobId,
      idempotencyKey: retryKey,
    }),
  ).toEqual({ job: retry.job });
  expect(
    await (await f.render("render-production-v2")).json(),
  ).not.toHaveProperty("fontReceipt");
  expect(reads).not.toHaveBeenCalled();
  function requestReceipt() {
    vi.mocked(fetch).mockImplementationOnce((input, init) => {
      const headers = new Headers(init?.headers);
      headers.set("Prefer", renderFontReceiptPreference);
      return fetch(input, { ...init, headers });
    });
  }
  requestReceipt();
  await expect(
    f.outsider.renderProjectRevision(projectId, revisionId, renderKey),
  ).rejects.toMatchObject({ status: 404 });
  for (const denied of [f.sibling, f.outsider]) {
    requestReceipt();
    await expect(denied.retryJob(jobId, retryKey)).rejects.toMatchObject({
      code: "JOB_NOT_FOUND",
    });
  }
  expect(reads).not.toHaveBeenCalled();

  f.store.change(f.uploader, id, "disable");
  for (const response of [await f.render(), await f.retry(jobId)]) {
    expect(response.status).toBe(200);
    expect(
      ((await response.json()) as { fontReceipt: unknown }).fontReceipt,
    ).toEqual({ status: "unavailable", items: [] });
  }
});

it("keeps create-only admissions successful and distinguishes empty, historical and unreadable evidence on replay", async () => {
  const f = await setup(false);
  const scopes = (values: string[]) =>
    f.db.raw
      .prepare(
        "UPDATE api_keys SET scopes_json=? WHERE service_account_id='pipeline_account_0'",
      )
      .run(JSON.stringify(values));
  scopes(["render:create"]);
  const reads = vi.spyOn(f.db.fonts, "recordedSelection");
  const response = await f.render();
  expect(response.status).toBe(201);
  const accepted = (await response.json()) as { jobId: string };
  expect(accepted).not.toHaveProperty("fontReceipt");
  f.finish(accepted.jobId);
  const retry = await f.retry(accepted.jobId);
  expect(retry.status).toBe(200);
  expect(await retry.json()).not.toHaveProperty("fontReceipt");
  expect(reads).not.toHaveBeenCalled();
  scopes(["render:create", "render:read:own"]);
  const replay = async (): Promise<unknown> => (await f.render()).json();
  expect(await replay()).toMatchObject({
    jobId: accepted.jobId,
    fontReceipt: { status: "recorded", items: [] },
  });
  f.db.raw
    .prepare("UPDATE jobs SET created_at='2000-01-01T00:00:00.000Z' WHERE id=?")
    .run(accepted.jobId);
  expect(await replay()).toMatchObject({
    fontReceipt: { status: "not_recorded", items: [] },
  });
  expect(await (await f.retry(accepted.jobId)).json()).toMatchObject({
    fontReceipt: { status: "recorded", items: [] },
  });
  reads.mockImplementationOnce(() => {
    throw new Error("private failure");
  });
  expect(await replay()).toMatchObject({
    jobId: accepted.jobId,
    fontReceipt: { status: "unavailable", items: [] },
  });
});
