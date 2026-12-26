import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished } from "vitest";
import { measuredShortage } from "./helpers/resource-shortage.js";
import {
  pipelineDocument,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

const exec = promisify(execFile);
const entrypoint = "chapters/report.tex";

function cli(origin: string, token: string | undefined) {
  assert.ok(token);
  return async (...args: string[]) => {
    try {
      const output = await exec(
        process.execPath,
        ["--import", "tsx", "apps/cli/src/index.ts", "jobs", "retry", ...args],
        {
          cwd: new URL("..", import.meta.url),
          timeout: 15_000,
          env: {
            ...process.env,
            N624_LATEX_COMMAND: "1",
            LC_ALL: "en_US.UTF-8",
            LANGUAGE: "",
            LATEX_RENDER_RENDERER_URL: undefined,
            LATEX_RENDER_GATEWAY_URL: undefined,
            LATEX_RENDER_PROFILE: undefined,
            LATEX_RENDER_BASE_URL: origin,
            LATEX_RENDER_API_KEY: token,
          },
        },
      );
      return { code: 0, ...output };
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        typeof error.code !== "number" ||
        !("stdout" in error) ||
        typeof error.stdout !== "string" ||
        !("stderr" in error) ||
        typeof error.stderr !== "string"
      )
        throw error;
      return { code: error.code, stdout: error.stdout, stderr: error.stderr };
    }
  };
}

async function createOriginal(
  f: Awaited<ReturnType<typeof sourcePipelineFixture>>,
) {
  const source = await f.renders.createSource(
    { userId: "pipeline_user", scopes: ["mcp:render"] },
    [{ path: entrypoint, text: pipelineDocument() }],
  );
  const job = await f.client.createSourceJob(
    source.id,
    entrypoint,
    "create-original-job",
    ["pdf", "svg"],
    "xelatex",
  );
  return { jobId: job.jobId, sourceId: source.id };
}

describe("normal-user CLI whole-Job retry", () => {
  it("recovers a lost reply with the generated key and the original render settings", async () => {
    let dropped = false;
    const f = await sourcePipelineFixture(
      {},
      {
        dropGatewayReply(request, status) {
          if (dropped || !new URL(request.url).pathname.endsWith("/retry"))
            return false;
          expect(status).toBe(200);
          dropped = true;
          return true;
        },
      },
    );
    onTestFinished(f.close);
    const { jobId, sourceId } = await createOriginal(f);
    await f.runNext();
    expect(f.database.jobs.get(jobId)?.status).toBe("succeeded");
    const other = await f.client.createSourceJob(
      sourceId,
      entrypoint,
      "create-another-original",
    );
    await f.runNext();
    const retry = cli(f.origin, f.token);
    const lost = await retry(jobId, "--json");
    expect(lost).toMatchObject({ code: 1, stderr: "" });
    const recovery = JSON.parse(lost.stdout) as {
      error: { idempotencyKey: string };
    };
    expect(recovery.error.idempotencyKey).toMatch(/^[a-f0-9-]{36}$/);
    expect(recovery).toMatchObject({
      success: false,
      command: "jobs.retry",
      error: {
        code: "RENDER_ADMISSION_UNCERTAIN",
        admissionUncertain: true,
        retryOfJobId: jobId,
      },
    });
    const select = f.database.raw.prepare(
      "SELECT id FROM jobs WHERE retry_of_job_id IS NOT NULL",
    );
    const accepted = select.get();
    assert.ok(typeof accepted?.id === "string");
    const newJobId = accepted.id;
    expect(newJobId).toMatch(/^job_[a-f0-9]{32}$/);
    expect(f.database.jobs.get(newJobId)).toMatchObject({
      status: "queued",
      source_id: sourceId,
      entrypoint,
      engine: "xelatex",
      outputs_json: '["pdf","svg"]',
      retry_of_job_id: jobId,
    });
    expect(lost.stdout).not.toMatch(/lrk_|uploadTicket|jobTicket/);
    const key = ["--idempotency-key", recovery.error.idempotencyKey];
    const replay = await retry(jobId, ...key, "--json");
    expect(replay).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(replay.stdout) as unknown).toEqual({
      success: true,
      command: "jobs.retry",
      result: { jobId: newJobId, retryOfJobId: jobId, status: "queued" },
    });

    f.failNextPdf(1);
    await f.runNext();
    expect(await retry(jobId, ...key)).toEqual({
      code: 0,
      stdout: `${newJobId}: failed\n`,
      stderr: "",
    });
    const conflict = await retry(other.jobId, ...key, "--json");
    expect(conflict).toMatchObject({ code: 1, stderr: "" });
    expect(JSON.parse(conflict.stdout) as unknown).toMatchObject({
      success: false,
      command: "jobs.retry",
      error: { code: "IDEMPOTENCY_CONFLICT", status: 409 },
    });
    expect(select.all()).toEqual([accepted]);
  }, 30_000);

  it("rejects invalid state, other owners, insufficient permission, and unavailable inputs", async () => {
    const f = await sourcePipelineFixture();
    onTestFinished(f.close);
    const { jobId, sourceId } = await createOriginal(f);
    const key = "retry-rejected-original";
    const retry = cli(f.origin, f.token);
    const expectFailure = async (
      code: string,
      status: number,
      retryKey = key,
    ) => {
      const result = await retry(
        jobId,
        "--idempotency-key",
        retryKey,
        "--json",
      );
      expect(result).toMatchObject({ code: 1, stderr: "" });
      expect(JSON.parse(result.stdout) as unknown).toMatchObject({
        success: false,
        command: "jobs.retry",
        error: { code, status },
      });
    };
    await expectFailure("INVALID_IDEMPOTENCY_KEY", 400, "short");
    await expectFailure("JOB_NOT_RETRYABLE", 409);
    await f.runNext();
    for (const client of [f.sibling, f.outsider])
      await expect(client.retryJob(jobId, key)).rejects.toMatchObject({
        code: "JOB_NOT_FOUND",
        status: 404,
      });
    const original = f.database.jobs.get(jobId);
    assert.ok(original);
    expect(original.status).toBe("succeeded");
    const updateScopes = f.database.raw.prepare(
      "UPDATE api_keys SET scopes_json=? WHERE id=?",
    );
    updateScopes.run('["render:read:own"]', original.api_key_id);
    await expectFailure("INSUFFICIENT_SCOPE", 403);
    updateScopes.run('["render:create"]', original.api_key_id);
    f.database.raw
      .prepare("UPDATE sources SET status='expired' WHERE id=?")
      .run(sourceId);
    await expectFailure("SOURCE_NOT_READY", 409);
    expect(
      f.database.raw
        .prepare("SELECT id FROM jobs WHERE retry_of_job_id=?")
        .all(jobId),
    ).toEqual([]);
  }, 30_000);

  it("reuses only the owned one-off recipe after automatic output cleanup", async () => {
    const f = await sourcePipelineFixture({}, { authoringScopes: [] });
    onTestFinished(f.close);
    const { database, renders, client } = f;
    const owner = { userId: "pipeline_user", scopes: ["mcp:render"] } as const;
    const now = new Date().toISOString();
    database.settings.upsert("source_retention_hours", 336, "admin", now);
    const { jobId, sourceId } = await createOriginal(f);
    await f.runNext();
    const remote = await renders.createRender(owner, { sourceId, entrypoint });
    await f.runNext();
    const deleted = await client.createSourceJob(
      sourceId,
      entrypoint,
      "explicitly-deleted-job",
    );
    await f.runNext();
    expect(database.jobs.markDeleting(deleted.jobId, now)).toBe(1);
    const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
    database.raw.prepare("UPDATE jobs SET completed_at=?").run(old);
    database.raw
      .prepare("UPDATE job_output_stages SET pdf_completed_at=?")
      .run(old);
    expect(database.artifacts.listDownloadable(jobId)).toEqual([]);
    const held = database.sources.get(sourceId)?.render_retained_until;
    assert.ok(held);
    await exec(process.execPath, ["deploy/scripts/cleanup.mjs"], {
      timeout: 15_000,
      env: {
        ...process.env,
        DATABASE_PATH: f.config.databasePath,
        STORAGE_ROOT: f.storage,
        BACKUP_SOURCE_COORDINATION_DIR: undefined,
      },
    });
    expect(database.jobs.get(jobId)?.status).toBe("deleted");
    expect(database.jobs.getVisible(jobId)).toMatchObject({
      history_expired_at: expect.any(String) as unknown,
      outputs_expired: 1,
    });
    expect(database.jobs.getVisible(deleted.jobId)).toMatchObject({
      history_expired_at: null,
      outputs_expired: 0,
    });
    expect(database.jobs.findRetrySource(deleted.jobId)).toBeUndefined();
    expect(database.artifacts.listDownloadable(jobId)).toEqual([]);
    expect(await client.getSource(sourceId)).toMatchObject({
      availability: "ready",
      expiresAt: held,
      paths: [entrypoint],
    });
    const key = "retry-after-cleanup";
    for (const denied of [f.sibling, f.outsider])
      await expect(denied.retryJob(jobId, key)).rejects.toMatchObject({
        status: 404,
      });
    await expect(client.retryJob(deleted.jobId, key)).rejects.toMatchObject({
      status: 404,
    });
    expect(() => renders.retryRender(owner, jobId, key)).toThrow(
      expect.objectContaining({ code: "JOB_NOT_FOUND" }),
    );
    database.settings.upsert("source_retention_hours", 1, "admin", now);
    const result = await client.retryJob(jobId, key);
    expect(await client.retryJob(jobId, key)).toEqual(result);
    expect(database.jobs.getVisible(result.jobId)).toMatchObject({
      source_id: sourceId,
      engine: "xelatex",
      entrypoint,
      retry_of_job_id: jobId,
      outputs_json: '["pdf","svg"]',
      source_retention_hours: 1,
    });
    expect(renders.retryRender(owner, remote.id, key)).toMatchObject({
      retryOf: remote.id,
      status: "queued",
      sourceId,
    });
    expect(database.sources.get(sourceId)?.render_retained_until).toBe(held);
    await f.runNext();
    expect(database.jobs.get(result.jobId)?.status).toBe("succeeded");
    database.raw
      .prepare("UPDATE jobs SET source_size=source_size+1 WHERE id=?")
      .run(remote.id);
    expect(() =>
      renders.retryRender(owner, remote.id, "retry-changed-source"),
    ).toThrow(expect.objectContaining({ code: "SOURCE_NOT_READY" }));
    database.raw
      .prepare(
        "UPDATE sources SET expires_at=?,render_retained_until=? WHERE id=?",
      )
      .run(old, old, sourceId);
    await expect(
      client.retryJob(jobId, "expired-input-retry"),
    ).rejects.toMatchObject({
      code: "SOURCE_NOT_READY",
    });
    expect(
      database.artifacts.listDownloadable(result.jobId).length,
    ).toBeGreaterThan(0);
  }, 30_000);

  it("reports a long resource shortage while existing results stay available", async () => {
    const f = await sourcePipelineFixture();
    onTestFinished(f.close);
    const source = await f.renders.createSource(
      { userId: "pipeline_user", scopes: ["mcp:render"] },
      [{ path: entrypoint, text: pipelineDocument() }],
    );
    const submit = (key: string) =>
      f.client.createSourceJob(source.id, entrypoint, key, ["pdf"], "xelatex");
    const accepted = await submit("create-before-shortage");
    await f.runNext();
    measuredShortage(f.database);
    const rejected = {
      code: "RESOURCE_SHORTAGE",
      status: 503,
      details: undefined,
    };
    await expect(submit("create-during-shortage")).rejects.toMatchObject(
      rejected,
    );
    await expect(
      f.client.retryJob(accepted.jobId, "retry-during-shortage"),
    ).rejects.toMatchObject(rejected);
    const result = await cli(f.origin, f.token)(accepted.jobId, "--json");
    expect(result).toMatchObject({ code: 1, stderr: "" });
    expect(JSON.parse(result.stdout) as unknown).toMatchObject({
      success: false,
      command: "jobs.retry",
      error: { code: "RESOURCE_SHORTAGE", status: 503 },
    });
    expect(f.database.jobs.countActive()).toBe(0);

    const replay = await submit("create-before-shortage");
    expect(replay.jobId).toBe(accepted.jobId);
    const job = await f.client.job(replay.jobId, replay.jobTicket);
    const pdf = job.artifacts.find(({ type }) => type === "pdf");
    assert.ok(pdf);
    const target = join(f.root, "during-shortage.pdf");
    await f.client.download(
      f.client.artifactUrl(replay.jobId, pdf.relativePath),
      replay.jobTicket,
      target,
      pdf,
    );
    expect((await stat(target)).size).toBe(pdf.size);
  }, 30_000);
});
