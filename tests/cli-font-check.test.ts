import { expect, it, onTestFinished } from "vitest";
import { cli } from "./helpers/cli.js";
import { sourcePipelineFixture } from "./helpers/source-pipeline.js";

const sourceId = "source_" + "1".repeat(32);
const projectId = "project_" + "2".repeat(32);
const revisionId = "revision_" + "3".repeat(32);
const jobId = "job_" + "4".repeat(32);
const font = "font_" + "5".repeat(32);
const command = ["fonts", "check"];

it("keeps default checks and Job diagnostics separate from opt-in reports", async () => {
  const f = await sourcePipelineFixture();
  onTestFinished(f.close);
  const item = {
    path: "main.tex",
    line: 1,
    command: "setmathfont",
    name: "Math",
    runtime: "not_found",
    candidates: [],
    status: "missing",
  };
  const legacy = {
    engine: "lualatex",
    truncated: false,
    unavailable: [],
    selectionIssues: [],
    candidates: [],
    items: [item, item, item],
  };
  const extended = {
    ...legacy,
    diagnosis: {
      truncated: false,
      items: [
        {
          state: "tex_environment",
          guidance: { action: "tex_environment", packageId: "unicode-math" },
        },
        { state: "tex_environment" },
        {
          state: "missing_glyphs",
          coverage: {
            checked: 1,
            missingCodePoints: ["U+5B57"],
            uncheckedCodePoints: ["U+0301"],
          },
        },
      ],
    },
  };
  const job = { diagnostics: { missingFonts: [] } };
  const calls: unknown[] = [];
  let reply: object = legacy;
  const origin = await f.http(async (request) => {
    const url = new URL(request.url);
    calls.push([
      request.method,
      url.pathname + url.search,
      request.method === "POST" ? await request.json() : null,
    ]);
    return Response.json(reply);
  });
  const connection = { origin, token: f.token };
  const run = async (args: string[], result: object) => {
    reply = result;
    expect(await cli(connection, [...command, ...args])).toEqual({
      code: 0,
      reply: { success: true, command: "fonts.check", result },
    });
  };
  await run([sourceId], legacy);
  await run([projectId, revisionId], legacy);
  await run([sourceId, "--diagnosis"], legacy);
  const characters = " 字" + "😀".repeat(15);
  const sample = ["--diagnosis", "--characters", characters];
  await run(
    [
      sourceId,
      "--entrypoint",
      "book.tex",
      "--engine",
      "xelatex",
      "--font",
      font,
      ...sample,
    ],
    extended,
  );
  await run([projectId, revisionId, ...sample], extended);
  const human = await cli(
    connection,
    [...command, projectId, revisionId, ...sample],
    "text",
  );
  expect(human.reply.text).toBe(JSON.stringify(extended, null, 2) + "\n");
  expect(human.reply.stderr).toContain("diagnosis.items[0] (unicode-math)");
  expect(human.reply.stderr).toContain(
    "diagnosis.items[1] — Ask the administrator",
  );
  expect(human.reply.stderr).not.toContain("diagnosis.items[2]");
  expect(human.reply.stderr).not.toContain(characters);
  await run([jobId], job);
  const post = (body: object) => ["POST", "/api/v1/fonts/check", body];
  const source = { sourceId, entrypoint: "main.tex", engine: "lualatex" };
  const saved = { projectId, revisionId };
  expect(calls).toEqual([
    post(source),
    post(saved),
    post({ ...source, diagnosis: {} }),
    post({
      sourceId,
      entrypoint: "book.tex",
      engine: "xelatex",
      fontIds: [font],
      diagnosis: { characters },
    }),
    post({ ...saved, diagnosis: { characters } }),
    post({ ...saved, diagnosis: { characters } }),
    ["GET", `/api/v1/job-tickets/${jobId}/diagnostics?limit=25`, null],
  ]);
}, 90000);

it("rejects incompatible flags and invalid samples before contacting the server", async () => {
  const f = await sourcePipelineFixture();
  onTestFinished(f.close);
  const initial = f.requests.length;
  for (const args of [
    [projectId, "--diagnosis"],
    [sourceId, revisionId, "--diagnosis"],
    [jobId, "--diagnosis"],
    [jobId, "--characters", "a"],
    [jobId, "--font", font],
    [jobId, revisionId],
    [jobId, "--entrypoint", "main.tex"],
    [jobId, "--engine", "xelatex"],
    [projectId, revisionId, "--diagnosis", "--entrypoint="],
    [projectId, revisionId, "--font", font],
    [projectId, revisionId, "--engine", "xelatex"],
    [sourceId, "--characters", "x"],
    [sourceId, "--diagnosis", "--characters="],
    [sourceId, "--diagnosis", "--characters", "😀".repeat(16) + "x"],
    [sourceId, "--diagnosis", "--characters", "x", "--characters", "y"],
  ]) {
    expect(await cli(f, [...command, ...args]), args.join(" ")).toMatchObject({
      code: 1,
      reply: {
        success: false,
        error: {
          code:
            args[0] === projectId && args[1] === revisionId
              ? "FONT_REVISION"
              : "CLI_USAGE_ERROR",
        },
      },
    });
  }
  expect(f.requests).toHaveLength(initial);
}, 120000);

it.each(["render:fonts:read", "render:project:read"] as const)(
  "cannot diagnose with only %s",
  async (scope) => {
    const f = await sourcePipelineFixture({}, { authoringScopes: [scope] });
    onTestFinished(f.close);
    expect(await cli(f, [...command, sourceId, "--diagnosis"])).toMatchObject({
      code: 1,
      reply: { success: false, error: { status: 403 } },
    });
  },
  30000,
);

it("hides another user's Source and revision even with both read scopes", async () => {
  const f = await sourcePipelineFixture(
    {},
    { authoringScopes: ["render:fonts:read", "render:project:read"] },
  );
  onTestFinished(f.close);
  const actor = {
    userId: "pipeline_other",
    scopes: ["mcp:read", "mcp:render"],
  } as const;
  const own = await f.renders.createSource(
    { ...actor, userId: "pipeline_user" },
    [{ path: "main.tex", text: String.raw`\setmainfont{Example}` }],
  );
  expect(await cli(f, [...command, own.id, "--diagnosis"])).toMatchObject({
    code: 0,
    reply: {
      success: true,
      result: { diagnosis: { items: [{ state: "not_checked" }] } },
    },
  });
  const source = await f.renders.createSource(actor, [
    { path: "main.tex", text: String.raw`\setmainfont{PrivateFace}` },
  ]);
  const project = f.renders.createProject(actor, "Private");
  const revision = f.renders.attachProjectRevision(actor, {
    projectId: project.id,
    sourceId: source.id,
    displayName: "Private",
    originalFilename: "book.zip",
    entrypoint: "main.tex",
    engine: "lualatex",
    outputs: ["pdf"],
    fontIds: [],
  });
  for (const [args, code] of [
    [[source.id], "SOURCE_NOT_FOUND"],
    [[project.id, revision.id], "PROJECT_REVISION_NOT_FOUND"],
  ] as const) {
    const result = await cli(f, [
      ...command,
      ...args,
      "--diagnosis",
      "--characters",
      "A",
    ]);
    expect(result).toMatchObject({
      code: 1,
      reply: { success: false, error: { code } },
    });
    expect(JSON.stringify(result.reply)).not.toContain("PrivateFace");
  }
}, 30000);
