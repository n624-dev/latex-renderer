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
