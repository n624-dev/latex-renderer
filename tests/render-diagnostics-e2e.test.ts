import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createLatexRendererMcpServer } from "../apps/mcp-server/src/server.js";
import { parseMcpEventStream } from "../apps/public-mcp-gateway/src/https-json.js";
import { createRemoteMcpHandler } from "../apps/remote-mcp/src/mcp.js";
import { createMcpOperations } from "../packages/mcp-core/src/index.js";
import { defined } from "./helpers/assert-defined.js";
import { connectLocalMcp } from "./helpers/local-mcp.js";
import {
  pipelineDocument,
  realPipelineImage,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

const identity = {
  userId: "pipeline_user",
  scopes: ["mcp:read", "mcp:render"] as const,
};

describe("compile diagnostics through MCP", () => {
  it.skipIf(realPipelineImage !== undefined).each([
    { errorsOmitted: 0, warningsOmitted: 0 },
    { errorsOmitted: 1, warningsOmitted: 0 },
    { errorsOmitted: 0, warningsOmitted: 1 },
  ])(
    "pages the 200 stored errors and 500 stored warnings in text with $errorsOmitted errors and $warningsOmitted warnings omitted",
    async ({ errorsOmitted, warningsOmitted }) => {
      const errors = Array.from({ length: 200 + errorsOmitted }, (_, index) => {
        const message = `fixture-error-${index + 1}`;
        const file = index < 25 ? `${"d".repeat(300)}.tex` : "main.tex";
        const detail =
          index === 0
            ? `${"x".repeat(2_100)} recovered-diagnostic-detail`
            : index < 25
              ? "\\".repeat(600)
              : "";
        return `/work/input/${file}:${index + 1}: ${message} ${detail}`;
      });
      const warnings = Array.from(
        { length: 500 + warningsOmitted },
        (_, index) => `LaTeX Warning: fixture-warning-${index + 1}`,
      );
      const preamble = "Compiler fixture preamble\n";
      const compileLog = preamble + [...errors, ...warnings].join("\n");
      const f = await sourcePipelineFixture(
        {},
        {
          authoringScopes: [],
          inProcess: true,
          compileLog,
        },
      );
      try {
        const source = await f.renders.createSource(identity, [
          { path: "main.tex", text: pipelineDocument() },
        ]);
        await withDiagnosticTools(
          f,
          source.id,
          async (surface, call, queue) => {
            const jobId = await queue();
            f.failNextPdf(1);
            await f.runNext();
            expect(f.database.jobs.get(jobId)?.status, surface).toBe("failed");
            const expected = [
              ...errors.slice(0, 200).map((_, i) => `error-${i + 1}`),
              ...warnings.slice(0, 500).map((_, i) => `warning-${i + 1}`),
            ];
            const entries = (text: string) =>
              Array.from(
                text.matchAll(
                  /^- severity=(error|warning);.*?\bfixture-\1-(\d+)\b/gm,
                ),
                ([, severity, number]) => [severity, number].join("-"),
              );
            const short = await call("get_render_diagnostics", {
              jobId,
              compact: true,
              limit: 1,
            });
            expect(JSON.parse(short) as unknown, surface).toMatchObject({
              compact: true,
              total: 700 + errorsOmitted + warningsOmitted,
              totals: {
                errors: 200 + errorsOmitted,
                warnings: 500 + warningsOmitted,
              },
              logOmitted: true,
              entriesOmitted: true,
              coverage: { nextOffset: 1 },
              diagnostics: [
                { line: 1, severity: "error", messageTruncated: true },
              ],
            });
            expect(short).not.toContain("Compiler fixture preamble");
            const first = await call("get_render_diagnostics", { jobId });
            expect(first, surface).toContain("Status: failed");
            expect(first, surface).toContain("Offset: 0; nextOffset: 25.");
            expect(first, surface).toContain("with offset 25 and limit 25");
            expect(first, surface).toContain(
              `Omitted errors: ${errorsOmitted}. Omitted warnings: ${warningsOmitted}. Clipped messages: 1.`,
            );
            expect(first, surface).toContain(
              "Additional stored entries omitted: 0.",
            );
            const clipped =
              /^- severity=error;.*logLine=(\d+);.*fixture-error-1 .* \[clipped\]$/m.exec(
                first,
              );
            expect(clipped?.[1], surface).toBe("2");
            expect(clipped?.[0], surface).not.toContain(
              "recovered-diagnostic-detail",
            );
            expect(first, surface).toContain("[log excerpt truncated]");
            expect(entries(first), surface).toEqual(expected.slice(0, 25));
            expect(first.length, surface).toBeLessThanOrEqual(16_000);

            const sha256 = defined(
              /Log SHA-256 ([a-f0-9]{64})/.exec(first)?.[1],
            );
            expect(first, surface).toContain(
              `with stage pdf and sha256 ${sha256}`,
            );
            const log = await call("read_render_log", {
              jobId,
              stage: "pdf",
              sha256,
              startLine: Number(clipped?.[1]),
            });
            expect(log, surface).toContain(
              `Job ${jobId}, stage pdf, log SHA-256`,
            );
            expect(log, surface).toContain(`log SHA-256 ${sha256}`);
            const nextByte = Number(/\bnextByte: (\d+)\./.exec(log)?.[1]);
            expect(nextByte, surface).toBe(preamble.length + 8_192);
            expect(log, surface).toContain(`with startByte ${nextByte}.`);
            const compilerOutput = "Untrusted compiler output:\n";
            expect(log, surface).toContain("recovered-diagnostic-detail");
            expect(log.split(compilerOutput)[1], surface).toBe(
              compileLog.slice(preamble.length, nextByte),
            );
            const continued = await call("read_render_log", {
              jobId,
              stage: "pdf",
              sha256,
              startByte: nextByte,
            });
            expect(continued.split(compilerOutput)[1], surface).toBe(
              compileLog.slice(nextByte, nextByte + 8_192),
            );

            for (const omittedLine of [
              ...(errorsOmitted ? [202] : []),
              ...(warningsOmitted ? [1 + errors.length + warnings.length] : []),
            ]) {
              const raw = await call("read_render_log", {
                jobId,
                stage: "pdf",
                sha256,
                startLine: omittedLine,
                endLine: omittedLine,
              });
              expect(raw, surface).toContain(
                `Physical lines ${omittedLine}–${omittedLine} (inclusive). Requested line range complete.`,
              );
              const logLines = compileLog.split("\n");
              expect(raw.split(compilerOutput)[1], surface).toBe(
                defined(logLines[omittedLine - 1]) +
                  (omittedLine < logLines.length ? "\n" : ""),
              );
            }

            let offset: number | null = 0;
            for (let page = 0; page < 28; page++) {
              if (offset === null)
                throw new Error(`${surface} ended paging at page ${page}`);
              const text = await call("get_render_diagnostics", {
                jobId,
                offset,
                limit: 25,
              });
              const end = offset + 25;
              const next = /\bnextOffset: (\d+|null)\./.exec(text)?.[1];
              expect(next, surface).toBe(
                end === expected.length ? "null" : String(end),
              );
              expect(text, surface).toContain(
                `Diagnostics: 25 on this page of 700 stored. Offset: ${offset};`,
              );
              expect(entries(text), surface).toEqual(
                expected.slice(offset, end),
              );
              if (next === "null") {
                expect(text, surface).not.toContain(
                  "Continue with get_render_diagnostics",
                );
                expect(text, surface).toContain(
                  `Omitted errors: ${errorsOmitted}. Omitted warnings: ${warningsOmitted}.`,
                );
              }
              offset = next === "null" ? null : Number(next);
            }
            expect(offset, surface).toBeNull();
            const boundary = await call("get_render_diagnostics", {
              jobId,
              offset: 199,
              limit: 2,
            });
            expect(entries(boundary), surface).toEqual([
              "error-200",
              "warning-1",
            ]);
            expect(boundary, surface).toContain(
              "Offset: 199; nextOffset: 201.",
            );
            expect(boundary, surface).toContain("with offset 201 and limit 2");
          },
        );
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage !== undefined)(
    "resumes a single long log line and stops before the sentinel line",
    async () => {
      const line = "x".repeat(10_213) + "\n";
      const sentinel = "NEXT-LINE-SENTINEL";
      const compilerOutput = "Untrusted compiler output:\n";
      const f = await sourcePipelineFixture(
        {},
        {
          authoringScopes: [],
          inProcess: true,
          compileLog: line + sentinel + "\n",
        },
      );
      try {
        const source = await f.renders.createSource(identity, [
          { path: "main.tex", text: pipelineDocument() },
        ]);
        await withDiagnosticTools(
          f,
          source.id,
          async (surface, call, queue) => {
            const jobId = await queue();
            await f.runNext();
            const target = { jobId, stage: "pdf" };
            const first = await call("read_render_log", {
              ...target,
              startLine: 1,
              endLine: 1,
            });
            expect(first, surface).toContain(
              "Requested line range clipped by the byte limit.",
            );
            expect(first, surface).not.toContain("with startByte");
            const cursor = defined(/\bcursor (\S+)\.$/m.exec(first)?.[1]);
            const last = await call("read_render_log", { ...target, cursor });
            expect(last, surface).toContain(
              "Physical lines 1–1 (inclusive). Requested line range complete.",
            );
            expect(last, surface).not.toContain("Continue");
            expect(first + last, surface).not.toContain(sentinel);
            expect(
              [first, last]
                .map((reply) => reply.split(compilerOutput)[1])
                .join(""),
              surface,
            ).toBe(line);
          },
        );
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage !== undefined)(
    "uses only diagnostics values to read an SVG error before and after a retry",
    async () => {
      const f = await sourcePipelineFixture({}, { inProcess: true });
      try {
        const job = await f.renders.createRender(identity, {
          inlineSource: pipelineDocument(),
          outputs: ["pdf", "svg"],
        });
        const remote = createRemoteMcpHandler(f.renders, "0.2.0-test");
        let id = 0;
        const diagnosticTarget = async () => {
          const reply = await callRemoteDiagnosticTool(
            remote,
            ++id,
            "get_render_diagnostics",
            { jobId: job.id },
          );
          const text = diagnosticText(reply);
          const sha256 = defined(/Log SHA-256 ([a-f0-9]{64})/.exec(text)?.[1]);
          const stage = defined(/^Stage: (pdf|svg)$/m.exec(text)?.[1]);
          const startLine = Number(defined(/\blogLine=(\d+);/.exec(text)?.[1]));
          expect(stage).toBe("svg");
          expect(text).toContain(`with stage svg and sha256 ${sha256}`);
          expect(reply).toMatchObject({
            structuredContent: {
              result: { diagnostics: { logSha256: sha256, stage } },
            },
          });
          return {
            jobId: defined(/^Job ID: (job_[a-f0-9]{32})$/m.exec(text)?.[1]),
            stage,
            sha256,
            startLine,
            endLine: startLine,
          };
        };
        f.failNextSvg(79);
        await f.runNext();
        const firstTarget = await diagnosticTarget();
        const read = (target: typeof firstTarget) =>
          callRemoteDiagnosticTool(remote, ++id, "read_render_log", target);
        expect(diagnosticText(await read(firstTarget))).toContain(
          "SVG deterministic fixture, exit 79",
        );

        f.renders.retrySvgRender(identity, job.id, randomUUID());
        expect(await read(firstTarget)).toMatchObject({
          isError: true,
          structuredContent: { error: { code: "LOG_NOT_FOUND" } },
        });
        f.failNextSvg(84);
        await f.runNext();
        expect(await read(firstTarget)).toMatchObject({
          isError: true,
          structuredContent: { error: { code: "LOG_CHANGED" } },
        });
        const replacementTarget = await diagnosticTarget();
        expect(replacementTarget.sha256).not.toBe(firstTarget.sha256);
        expect(diagnosticText(await read(replacementTarget))).toContain(
          "SVG deterministic fixture, exit 84",
        );
      } finally {
        await f.close();
      }
    },
  );

  it("publishes a Biber duplicate-key warning on a successful Job", async () => {
    const fixtureFile = (name: string) =>
      readFile(
        new URL(`./fixtures/runtime-biber/${name}`, import.meta.url),
        "utf8",
      );
    const [main, refs] = await Promise.all([
      fixtureFile("main.tex"),
      fixtureFile("refs.bib"),
    ]);
    const duplicate = "Duplicate entry key: 'qa'";
    const f = await sourcePipelineFixture(
      {},
      {
        authoringScopes: [],
        inProcess: true,
        ...(realPipelineImage === undefined
          ? {
              compileLog: `WARN - ${duplicate} in file 'refs.bib', skipping ...\n`,
            }
          : {}),
      },
    );
    try {
      const source = await f.renders.createSource(identity, [
        { path: "main.tex", text: "% pipeline-pages: 1\n" + main },
        { path: "refs.bib", text: refs + "\n" + refs },
      ]);
      await withDiagnosticTools(f, source.id, async (surface, call, queue) => {
        const jobId = await queue();
        await f.runNext();
        expect(f.database.jobs.get(jobId), surface).toMatchObject({
          status: "succeeded",
          exit_code: 0,
        });
        expect(
          f.database.artifacts.getDownloadable(jobId, "result.pdf"),
          surface,
        ).toBeDefined();
        const text = await call("get_render_diagnostics", { jobId });
        expect(text, surface).toContain("Status: succeeded");
        expect(text, surface).toMatch(
          /^- severity=warning; type=biber-warning;.*Duplicate entry key: 'qa'.*refs\.bib/m,
        );
      });
    } finally {
      await f.close();
    }
  });
});

type Fixture = Awaited<ReturnType<typeof sourcePipelineFixture>>;
type DiagnosticTool = "get_render_diagnostics" | "read_render_log";
type DiagnosticCall = (
  name: DiagnosticTool,
  args: Record<string, unknown>,
) => Promise<string>;

async function withDiagnosticTools(
  f: Fixture,
  sourceId: string,
  check: (
    surface: string,
    call: DiagnosticCall,
    queue: () => Promise<string>,
  ) => Promise<void>,
): Promise<void> {
  const server = createLatexRendererMcpServer(
    createMcpOperations({ clientFactory: () => Promise.resolve(f.client) }),
    "0.2.0-test",
  );
  const local = await connectLocalMcp(server);
  const remote = createRemoteMcpHandler(f.renders, "0.2.0-test");
  let id = 0;
  try {
    await check(
      "Remote MCP",
      async (name, args) =>
        diagnosticText(
          await callRemoteDiagnosticTool(remote, ++id, name, args),
        ),
      async () => (await f.renders.createRender(identity, { sourceId })).id,
    );
    await check(
      "Local MCP",
      async (name, args) =>
        diagnosticText(await local("tools/call", { name, arguments: args })),
      async () =>
        (await f.client.createSourceJob(sourceId, "main.tex", randomUUID()))
          .jobId,
    );
  } finally {
    await server.close();
  }
}

async function callRemoteDiagnosticTool(
  remote: ReturnType<typeof createRemoteMcpHandler>,
  id: number,
  name: DiagnosticTool,
  args: Record<string, unknown>,
): Promise<unknown> {
  const response = await remote.fetch(
    new Request("https://renderer.example.test/mcp", {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
    {
      authInfo: {
        token: "fixture",
        clientId: "fixture",
        scopes: [...identity.scopes],
        extra: { userId: identity.userId },
      },
    },
  );
  expect(response.status).toBe(200);
  const reply = response.headers
    .get("Content-Type")
    ?.includes("text/event-stream")
    ? parseMcpEventStream(await response.text())
    : ((await response.json()) as unknown);
  return (reply as { result?: unknown }).result;
}

function diagnosticText(reply: unknown): string {
  const result = reply as
    | { content?: { type: string; text?: string }[]; isError?: boolean }
    | undefined;
  if (!result?.content)
    throw new Error("MCP reply did not contain tool content");
  const text = result.content
    .filter(({ type }) => type === "text")
    .map(({ text }) => text)
    .join("\n");
  expect(result.isError, text).not.toBe(true);
  expect(text).not.toBe("");
  return text;
}
