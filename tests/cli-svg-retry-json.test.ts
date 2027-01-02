import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  pipelineDocument,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

it.each([true, false])(
  "reports the SVG retry result in JSON when the retry fails: %s",
  async (fails) => {
    let accepted = () => {};
    let original = false;
    const admission = new Promise<void>((done) => (accepted = done));
    const f = await sourcePipelineFixture(
      {},
      {
        dropGatewayReply(request, status) {
          if (
            original &&
            new URL(request.url).pathname.endsWith("/render-tickets") &&
            status < 300
          )
            accepted();
          return false;
        },
      },
    );
    onTestFinished(f.close);
    const { token } = f;
    assert.ok(token);
    const source = await f.renders.createSource(
      { userId: "pipeline_user", scopes: ["mcp:render"] },
      [{ path: "main.tex", text: pipelineDocument() }],
    );
    const { jobId } = await f.client.createSourceJob(
      source.id,
      "main.tex",
      "create-svg-original",
      ["pdf", "svg"],
    );
    f.failNextSvg(79);
    await f.runNext();
    original = true;
    const finished = new Promise<{ code: unknown; stdout: string }>((done) => {
      execFile(
        process.execPath,
        [
          "--import",
          "tsx",
          "apps/cli/src/index.ts",
          "jobs",
          "retry-svg",
          jobId,
          "--output",
          join(f.root, "svg-retry"),
          "--json",
        ],
        {
          cwd: new URL("..", import.meta.url),
          timeout: 30_000,
          env: {
            ...process.env,
            LC_ALL: "en_US.UTF-8",
            LATEX_RENDER_RENDERER_URL: undefined,
            LATEX_RENDER_GATEWAY_URL: undefined,
            LATEX_RENDER_PROFILE: undefined,
            LATEX_RENDER_BASE_URL: f.origin,
            LATEX_RENDER_API_KEY: token,
          },
        },
        (error, stdout) => done({ code: error?.code ?? 0, stdout }),
      );
    });
    await Promise.race([admission, finished]);
    if (fails) f.failNextSvg(79);
    await f.runNext();
    const { code, stdout } = await finished;
    const reply = JSON.parse(stdout) as {
      success: boolean;
      command: string;
      result: { job: { status: string; errorCode: string | null } };
      error?: { code: string; message: string };
    };
    expect({ code, status: reply.result.job.status }).toEqual({
      code: fails ? 2 : 0,
      status: fails ? "failed" : "succeeded",
    });
    expect(reply).toMatchObject({
      success: !fails,
      command: "jobs.retry-svg",
    });
    expect(reply.error?.code).toBe(
      fails ? reply.result.job.errorCode : undefined,
    );
    if (fails) expect(reply.error?.message).toEqual(expect.any(String));
  },
  60_000,
);
