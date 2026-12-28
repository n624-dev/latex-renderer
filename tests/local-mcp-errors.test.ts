import { AppError } from "@latex-renderer/shared";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { RendererClient } from "../packages/api-client/src/index.js";
import { createMcpOperations } from "../packages/mcp-core/src/index.js";
import { connectLocalMcp } from "./helpers/local-mcp.js";

const secret = `lrk_${"b".repeat(32)}_${"C".repeat(43)}`;
const jobId = `job_${"a".repeat(32)}`;
const projectId = `project_${"c".repeat(32)}`;
const revisionId = `revision_${"d".repeat(32)}`;
const sourceId = `source_${"e".repeat(32)}`;
const idempotencyKey = "fixture-admission-replay-key";
const fallback = "処理に失敗しました。";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function connectJapaneseServer() {
  // The local server reads its terminal locale at module load.
  vi.stubEnv("LC_ALL", "ja_JP.UTF-8");
  vi.stubEnv("LANGUAGE", "");
  const { createLatexRendererMcpServer } =
    await import("../apps/mcp-server/src/server.js");
  const client = new RendererClient("https://renderer.example.test", secret);
  const server = createLatexRendererMcpServer(
    createMcpOperations({ clientFactory: () => Promise.resolve(client) }),
    "0.2.0-test",
  );
  onTestFinished(() => server.close());
  return connectLocalMcp(server);
}

it("explains local input errors before contacting the renderer", async () => {
  const request = await connectJapaneseServer();
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(refused());
  const result = await request("tools/call", {
    name: "get_render_status",
    arguments: { jobId: secret, waitSeconds: 11 },
  });
  expect(result).toMatchObject({
    isError: true,
    structuredContent: {
      success: false,
      operation: "get_render_status",
      error: {
        code: "INVALID_REQUEST",
        status: 400,
        message: expect.stringMatching(
          /jobId.*tools\/list のパターン.*waitSeconds が正しくありません。10以下/,
        ) as unknown,
      },
    },
  });
  expect(JSON.stringify(result)).toMatch(/jobId.*tools\/list のパターン/);
  expect(JSON.stringify(result)).toContain(
    "waitSeconds が正しくありません。10以下",
  );
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(fetch).not.toHaveBeenCalled();
});

async function call(
  name: string,
  args: Record<string, unknown>,
  failure: unknown,
) {
  const request = await connectJapaneseServer();
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(failure);
  const result = await request("tools/call", { name, arguments: args });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({
    isError: true,
    structuredContent: { success: false, operation: name },
  });
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(JSON.stringify(result)).not.toMatch(
    /private|Cause:|The operation failed/,
  );
  return result;
}

function refused() {
  return new TypeError(`private URL ${secret}`, {
    cause: Object.assign(new Error("private address"), {
      code: "ECONNREFUSED",
    }),
  });
}

it.each([
  { name: "get_render_status", args: { jobId } },
  { name: "get_renderer_capabilities", args: {} },
  { name: "list_project_revision_files", args: { projectId, revisionId } },
  {
    name: "get_project_revision_file",
    args: { projectId, revisionId, path: "main.tex" },
  },
])(
  "keeps the connection cause in both localized $name outputs",
  async ({ name, args }) => {
    const result = await call(name, args, refused());
    const message = `${fallback} (ECONNREFUSED)`;
    expect(result).toMatchObject({
      structuredContent: {
        error: { code: "RENDERER_CONNECTION_FAILED", status: 503, message },
      },
      content: [
        { type: "text", text: expect.stringContaining(message) as unknown },
      ],
    });
  },
);

it("preserves the connection cause, replay key and Source after a lost admission reply", async () => {
  const result = await call(
    "create_render_job",
    { sourceId, idempotencyKey },
    refused(),
  );
  const code = "RENDER_ADMISSION_UNCERTAIN";
  const message = `${fallback} (ECONNREFUSED)`;
  expect(result).toMatchObject({
    structuredContent: {
      error: {
        code,
        status: 503,
        message,
        sourceId,
        idempotencyKey,
        admissionUncertain: true,
      },
    },
    content: [
      {
        type: "text",
        text: `create_render_job ${code} ${message} idempotencyKey=${idempotencyKey} 受け付けたか不明な場合は、24時間以内に同じキーで同じ要求を再送してください。`,
      },
    ],
  });
});

it("keeps accepted Job status and explains that the client did not cancel it", async () => {
  const code = "RENDERER_CONNECTION_FAILED";
  const result = await call(
    "get_render_status",
    { jobId },
    new AppError(code, `private URL ${secret}`, 503, {
      cause: "ENOTFOUND",
      jobId,
      lastStatus: "running",
      jobTicket: "private-ticket",
    }),
  );
  const message = `${fallback} (ENOTFOUND)`;
  expect(result).toMatchObject({
    structuredContent: {
      error: { code, message, jobId, lastStatus: "running" },
    },
    content: [
      {
        type: "text",
        text: `get_render_status ${code} ${message} get_render_status (jobId=${jobId}) 再試行する前に状態を確認してください。 このクライアントは変換を中止していません。`,
      },
    ],
  });
});

it.each([
  ["RENDERER_CONNECTION_FAILED", "PRIVATE_CODE"],
  ["RENDERER_CONNECTION_FAILED", `ECONNREFUSED private ${secret}`],
  ["RENDER_ADMISSION_UNCERTAIN", "private-ticket"],
  ["UNKNOWN_FAILURE", "ECONNREFUSED"],
])(
  "keeps unknown messages and untrusted causes generic for %s",
  async (code, cause) => {
    const result = await call(
      "get_render_status",
      { jobId },
      new AppError(code, `private ${secret} Cause: ECONNREFUSED.`, 503, {
        cause,
      }),
    );
    expect(result).toMatchObject({
      structuredContent: { error: { code, message: fallback } },
      content: [
        { type: "text", text: `get_render_status ${code} ${fallback}` },
      ],
    });
  },
);
