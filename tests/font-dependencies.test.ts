import { FontUpdates } from "@latex-renderer/database";
import {
  allowNextFontShare,
  unpackedRegistration,
} from "./helpers/font-evidence.js";
import {
  fontCheckResponseSchema,
  fontReportSchema,
} from "../packages/contracts/src/index.js";
import { mkdirSync, openAsBlob, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it, expect, onTestFinished } from "vitest";
import {
  fontRequests,
  unsupported,
} from "../packages/renderer-core/src/font-requests.js";
import { renderDiagnostics } from "../packages/renderer-core/src/render-diagnostics.js";
import { rendererApiAuthoringTools } from "../packages/contracts/src/renderer-mcp-definitions.js";
import { sourcePipelineFixture } from "./helpers/source-pipeline.js";
import { createMcpOperations } from "../packages/mcp-core/src/index.js";
import { cli } from "./helpers/cli.js";

import { fontFile as file } from "./helpers/fonts.js";
const declaration = {
  filename: "Face.ttf",
  version: "first",
  licenseName: "fixture",
  licenseText: "test",
};
const actor = {
  userId: "pipeline_user",
  scopes: ["mcp:read", "mcp:render"],
} as const;
const scopes = [
  "render:fonts:read",
  "render:project:read",
  "render:fonts:share",
  "render:fonts:write",
] as const;

it.each([
  [
    "lualatex",
    String.raw`\setmainjfont{明朝}\setsansfont{Sans}\setmathfont{Math}\newfontfamily\test{Script}`,
    ["明朝", "Sans", "Math", "Script"],
  ],
  [
    "xelatex",
    String.raw`\setCJKmainfont{明朝}\fontspec{A+B: C}\setmonofont[BoldFont={Bold}]{Type}`,
    ["明朝", "A+B: C", "Type", "Bold"],
  ],
  [
    "pdflatex",
    String.raw`\fontfamily{ptm}\usefont{T1}{cmr}{m}{n}\font\test=cmtt10 at 10pt`,
    ["ptm", "cmr", "cmtt10"],
  ],
  ["platex", String.raw`\kanjifamily{mc}\jfont\test=min10`, ["mc", "min10"]],
  [
    "uplatex",
    String.raw`\tfont\test=utmin10 \renewcommand{\gtdefault}{gt}`,
    ["utmin10", "gt"],
  ],
] as const)(
  "reads %s literals and ignores comments",
  async (engine, text, names) => {
    const { requests } = await fontRequests("main.tex", new Set(), () =>
      Promise.resolve(
        "% \\setmainfont{ignore}\n\\verb|\\fontfamily{skip}|\n" + text,
      ),
    );
    expect(requests.map((r) => r.name)).toEqual(names);
    expect(
      requests.some((r) => unsupported(r.command.split(".")[0] ?? "", engine)),
    ).toBe(false);
  },
);

it("keeps collection indexes and punctuation and leaves macros unchecked", async () => {
  const { requests } = await fontRequests("main.tex", new Set(), () =>
    Promise.resolve(String.raw`
\setmainfont[FontIndex=1]{Collection.ttc}
\setmathfontface\symbols{A-B + 日本語, Test}
\DeclareMathAlphabet{\mathsf}{OT1}{cmss}{m}{n}
\fontspec{Family\suffix}
\setmainfont[FontIndex=\idx]{Collection.ttc}
\begin{verbatim}\fontspec{ignore}\end{verbatim}
`),
  );
  expect(requests.map((r) => r.name)).toEqual([
    "Collection.ttc",
    "A-B + 日本語, Test",
    "cmss",
    null,
    null,
  ]);
  expect(requests[0]?.faceIndex).toBe(1);
  expect(requests[2]?.encoding).toBe("OT1");
});

it("finds a dynamic font in a failed compile log", async () => {
  expect(
    await renderDiagnostics({
      row: { id: "job", engine: "lualatex", status: "failed" },
      stages: undefined,
      selectedStage: "pdf",
      stageWasRequested: false,
      offset: undefined,
      limit: undefined,
      errorsJson: undefined,
      readLog: () =>
        Promise.resolve({
          startByte: 0,
          text: 'Package fontspec Error:\n(fontspec) The font "Lost Face"\n(fontspec) cannot be found.',
        }),
    }),
  ).toMatchObject({ missingFonts: ["Lost Face"] });
});

it("keeps a pending registration out of diagnosis even for the owner with its ID", async () => {
  const f = await sourcePipelineFixture({}, { authoringScopes: scopes });
  onTestFinished(f.close);
  const item = unpackedRegistration(actor.userId);
  const pin = item.record.source;
  if (!pin) throw new Error("Missing source pin");
  const updates = new FontUpdates(f.database.raw);
  const target = updates.create(actor.userId, pin.source, pin.itemId);
  updates.configure(target, 0, {
    enabled: true,
    normal: false,
    security: false,
    pin,
  });
  updates.start(target, 1, {
    id: "updop_check",
    type: "apply",
    priority: "normal",
    pin,
  });
  updates.stage("updop_check", [item]);
  updates.finishStage("updop_check", [item.row.id]);
  const source = await f.renders.createSource(actor, [
    { path: "main.tex", text: String.raw`\setmainfont{Test}` },
  ]);
  const input = {
    sourceId: source.id,
    entrypoint: "main.tex",
    engine: "lualatex",
    diagnosis: {},
  } as const;
  const report = await f.client.checkFonts(input);
  expect(report.candidates).toEqual([]);
  expect(JSON.stringify(report)).not.toContain(item.row.id);
  const direct = await f.client.checkFonts({
    ...input,
    fontIds: [item.row.id],
  });
  expect(direct.candidates).toEqual([]);
  expect(direct.selectionIssues).toEqual([
    { id: item.row.id, reason: "missing_or_inaccessible" },
  ]);
  const projectId = f.renders.createProject(actor, "Pending").id;
  const revisionId = f.renders.attachProjectRevision(actor, {
    projectId,
    sourceId: source.id,
    entrypoint: "main.tex",
    engine: "lualatex",
    displayName: "Empty",
    originalFilename: "main.tex",
    outputs: ["pdf"],
  }).id;
  const recorded = () =>
    f.database.fonts.recordedRevisionSelection(revisionId, actor.userId);
  expect(recorded()).toEqual([]);
  // Simulate a bad pin with a matching selection and an unpublished registration.
  f.database.raw
    .prepare("UPDATE project_revisions SET font_selection=? WHERE id=?")
    .run(item.row.id, revisionId);
  f.database.raw
    .prepare("INSERT INTO revision_fonts VALUES (?,?)")
    .run(revisionId, item.row.id);
  expect(recorded()).toBeNull();
  expect(await f.client.checkFonts({ projectId, revisionId })).toMatchObject({
    candidates: [],
    selectionIssues: direct.selectionIssues,
  });
});

it("checks owned includes, versions and saved pins over HTTP and MCP", async () => {
  const f = await sourcePipelineFixture({}, { authoringScopes: scopes });
  onTestFinished(f.close);
  const { client, renders, outsider } = f;
  mkdirSync(join(f.root, "environment"), { recursive: true });
  writeFileSync(
    join(f.root, "environment/document-requirements.json"),
    JSON.stringify({
      version: 1,
      runtime: "pipeline-test",
      entries:
        "metric\tcmtt10.tfm\nnfss\tot1cmr.fd\nfont\tRuntime\tRegular\t20-7f\n",
    }),
  );
  const metrics = await renders.createSource(actor, [
    {
      path: "main.tex",
      text: String.raw`\usefont{OT1}{cmr}{m}{n}\font\test=cmtt10 at 10pt \font\other=absent at 12pt`,
    },
  ]);
  expect(
    (
      await client.checkFonts({
        sourceId: metrics.id,
        entrypoint: "main.tex",
        engine: "pdflatex",
      })
    ).items.map((item) => item.status),
  ).toEqual(["available", "available", "missing"]);
  allowNextFontShare(f.database, actor.userId);
  const a = await client.uploadFont(declaration, await openAsBlob(file));
  const b = await client.uploadFont(
    { ...declaration, version: "second" },
    await openAsBlob(file),
  );
  const source = await renders.createSource(actor, [
    {
      path: "main.tex",
      text: String.raw`\setmainfont{Liberation Sans}\input{parts/one}\fontspec{\foo}`,
    },
    {
      path: "parts/one.tex",
      text: String.raw`\include{main}\fontspec{Lost}\fontspec{Runtime}`,
    },
    { path: "unused.tex", text: String.raw`\fontspec{Unused}` },
  ]);
  const input = {
    sourceId: source.id,
    entrypoint: "main.tex",
    engine: "xelatex",
  } as const;
  const other = await renders.createSource(
    { ...actor, userId: "pipeline_other" },
    [{ path: "main.tex", text: String.raw`\setmainfont{Liberation Sans}` }],
  );
  const owned = { ...input, sourceId: other.id };
  expect((await outsider.checkFonts(owned)).items[0]?.status).toBe("missing");
  expect(
    (await outsider.checkFonts({ ...owned, fontIds: [a.id] })).candidates,
  ).toEqual([]);
  const hidden = await outsider.checkFonts({ ...owned, diagnosis: {} });
  expect(hidden.candidates).toEqual([]);
  expect(hidden.diagnosis?.items[0]).toEqual({
    state: "missing",
    guidance: { action: "not_checked" },
  });
  expect(JSON.stringify(hidden)).not.toContain(a.id);
  f.database.raw
    .prepare("UPDATE users SET role='admin' WHERE id=?")
    .run(actor.userId);
  await client.changeFont(a.id, "share");
  expect((await outsider.checkFonts(owned)).items[0]?.status).toBe("available");
  const reader = { ...actor, userId: "pipeline_other" };
  const sharedProject = renders.createProject(reader, "Shared").id;
  const sharedRevision = renders.attachProjectRevision(reader, {
    ...owned,
    projectId: sharedProject,
    displayName: "Shared",
    originalFilename: "main.tex",
    outputs: ["pdf"],
    fontIds: [a.id],
  }).id;
  const sharedDisplay = () =>
    f.database.fonts.recordedRevisionSelection(sharedRevision, reader.userId);
  expect(sharedDisplay()).toEqual([
    { name: declaration.filename, id: a.id, version: declaration.version },
  ]);
  const report = await client.checkFonts(input);
  const optIn = { ...input, diagnosis: {} };
  expect(report).not.toHaveProperty("diagnosis");
  expect(fontCheckResponseSchema.parse(report)).toEqual(report);
  const extended = await client.checkFonts(optIn);
  expect(fontReportSchema.parse(extended)).toEqual(report);
  expect(extended.diagnosis?.items[0]).toEqual({
    state: "ambiguous",
    guidance: { action: "choose" },
  });
  const tools = rendererApiAuthoringTools();
  const schema = tools.search_fonts.inputSchema;
  expect(schema.parse({ check: optIn })).toEqual({ check: optIn });
  const atLimit = { ...input, diagnosis: { characters: "😀".repeat(16) } };
  expect(schema.parse({ check: atLimit })).toEqual({ check: atLimit });
  for (const diagnosis of [
    true,
    { characters: "😀".repeat(17) },
    { readiness: [] },
    { catalogue: [] },
    { action: "acquire" },
    { actor },
  ])
    expect(schema.safeParse({ check: { ...input, diagnosis } }).success).toBe(
      false,
    );
  expect(
    tools.check_fonts.inputSchema.safeParse({ names: ["Latin"], diagnosis: {} })
      .success,
  ).toBe(false);
  expect(() =>
    renders.fontDependencies({ ...actor, scopes: ["mcp:render"] }, optIn),
  ).toThrow(/mcp:read/);
  await expect(
    renders.fontDependencies({ ...actor, userId: "pipeline_other" }, optIn),
  ).rejects.toMatchObject({ code: "SOURCE_NOT_FOUND" });
  await expect(outsider.checkFonts(optIn)).rejects.toMatchObject({
    code: "SOURCE_NOT_FOUND",
  });
  expect(report.items.map((item) => item.status)).toEqual([
    "ambiguous",
    "not_checked",
    "missing",
    "available",
  ]);
  expect(report.candidates.map((c) => c.version).sort()).toEqual([
    "first",
    "second",
  ]);
  expect(
    (await client.checkFonts({ ...input, engine: "platex" })).items[0]?.status,
  ).toBe("unsupported_engine");
  await expect(outsider.checkFonts(input)).rejects.toMatchObject({
    code: "SOURCE_NOT_FOUND",
  });
  const projectId = renders.createProject(actor, "Check").id;
  const revisionId = renders.attachProjectRevision(actor, {
    ...input,
    projectId,
    displayName: "Test",
    originalFilename: "test.zip",
    outputs: ["pdf"],
    fontIds: [a.id],
  }).id;
  const check = { projectId, revisionId };
  const saved = { ...check, diagnosis: {} };
  const local = createMcpOperations({
    clientFactory: () => Promise.resolve(client),
  });
  await expect(
    local.runAuthoringOperation?.("search_fonts", { check: saved }),
  ).resolves.toMatchObject({
    report: await client.checkFonts(saved),
  });
  await expect(
    renders.fontDependencies({ ...actor, userId: "pipeline_other" }, saved),
  ).rejects.toMatchObject({ code: "PROJECT_REVISION_NOT_FOUND" });
  await expect(outsider.checkFonts(saved)).rejects.toMatchObject({
    code: "PROJECT_REVISION_NOT_FOUND",
  });
  expect((await client.checkFonts(saved)).diagnosis?.items[0]).toEqual({
    state: "not_checked",
    guidance: { action: "not_checked" },
  });
  expect(
    rendererApiAuthoringTools().search_fonts.inputSchema.safeParse({ check })
      .success,
  ).toBe(true);
  expect((await renders.fontDependencies(actor, check)).items[0]?.status).toBe(
    "available",
  );
  expect(
    (await client.checkFonts(check)).candidates.find((c) => c.selected)?.id,
  ).toBe(a.id);
  await client.changeFont(a.id, "disable");
  expect(await client.checkFonts(check)).toMatchObject({
    unavailable: [a.id],
    selectionIssues: [{ id: a.id, reason: "disabled" }],
  });
  expect(sharedDisplay()).toBeNull();
  expect(
    await outsider.checkFonts({
      projectId: sharedProject,
      revisionId: sharedRevision,
    }),
  ).toMatchObject({
    candidates: [],
    selectionIssues: [{ id: a.id, reason: "missing_or_inaccessible" }],
  });
  expect((await outsider.checkFonts(owned)).candidates).toEqual([]);
  await client.changeFont(b.id, "delete");
  const stale = await client.checkFonts({ ...input, fontIds: [b.id] });
  expect(stale.selectionIssues).toEqual([
    { id: b.id, reason: "missing_or_inaccessible" },
  ]);
  expect(stale.items[0]?.status).toBe("no_permission");
  f.database.raw
    .prepare("DELETE FROM revision_fonts WHERE revision_id=?")
    .run(revisionId);
  await expect(client.checkFonts(check)).rejects.toMatchObject({
    code: "FONT_REVISION",
  });
  expect(
    f.database.fonts.recordedRevisionSelection(revisionId, actor.userId),
  ).toBeNull();
  expect(await client.diagnoseFonts()).toMatchObject({
    findings: expect.arrayContaining([
      { kind: "broken_reference", id: revisionId },
    ]) as unknown,
  });
}, 30000);

it("round trips a private pack through the gateway, CLI and diagnosis", async () => {
  const f = await sourcePipelineFixture({}, { authoringScopes: scopes });
  onTestFinished(f.close);
  const { client, database } = f;
  const a = await client.uploadFont(declaration, await openAsBlob(file));
  await expect(client.exportFonts([a.id])).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  database.raw
    .prepare("UPDATE users SET role='admin' WHERE id=?")
    .run(actor.userId);
  const pack = join(f.root, "pack");
  expect((await cli(f, ["fonts", "export", pack, a.id])).reply).toMatchObject({
    success: true,
  });
  expect((await cli(f, ["fonts", "export", pack, a.id])).reply).toMatchObject({
    success: false,
    error: { code: "OUTPUT_CONFLICT" },
  });
  expect(readFileSync(pack).equals(await client.exportFonts([a.id]))).toBe(
    true,
  );
  expect((await cli(f, ["fonts", "import", pack])).reply).toMatchObject({
    success: true,
  });
  expect((await client.listFonts()).items).toHaveLength(2);
  expect(await client.diagnoseFonts()).toMatchObject({ findings: [] });
}, 30000);

it("skips listings and stops at the shared token limit", async () => {
  const { requests, truncated } = await fontRequests(
    "main.tex",
    new Set(["long.tex"]),
    (path) =>
      Promise.resolve(
        path === "long.tex"
          ? "{}".repeat(50001)
          : "\\begin{lstlisting}\n\\setmainfont{Ignore}\n\\end{lstlisting}\n\\fontspec{Keep}\\input{long}",
      ),
  );
  expect(requests.map((r) => r.name)).toEqual(["Keep"]);
  expect(truncated).toBe(true);
});

it("uses registration engine limits for both candidates and explicit selections", async () => {
  const f = await sourcePipelineFixture({}, { authoringScopes: scopes });
  onTestFinished(f.close);
  const source = await f.renders.createSource(actor, [
    {
      path: "main.tex",
      text: "\\setmainfont{ProofAxis}\\fontspec{ProofColour}",
    },
  ]);
  const input = {
    sourceId: source.id,
    entrypoint: "main.tex",
    engine: "xelatex",
  } as const;
  const upload = async (filename: string) =>
    f.client.uploadFont(
      { ...declaration, filename },
      await openAsBlob(join("tests/fixtures/managed-fonts", filename)),
    );
  const axis = await upload("Axis.ttf");
  const colour = await upload("Colour.ttf");
  const schema = rendererApiAuthoringTools().search_fonts.inputSchema;
  for (const conflict of [
    { fontId: axis.id },
    { pageSize: 1 },
    { collection: "registered" },
    { query: "X" },
    { cursor: "1" },
  ])
    expect(schema.safeParse({ check: input, ...conflict }).success).toBe(false);
  expect((await f.client.checkFonts(input)).items.map((r) => r.status)).toEqual(
    ["unsupported_engine", "unsupported_engine"],
  );
  const selected = { ...input, fontIds: [axis.id, colour.id] };
  expect((await f.client.checkFonts(selected)).unavailable).toEqual(
    selected.fontIds,
  );
  const report = await f.client.checkFonts({ ...selected, engine: "lualatex" });
  expect(report.items.map((r) => r.status)).toEqual([
    "available",
    "unsupported_engine",
  ]);
  expect(report.selectionIssues).toEqual([
    { id: colour.id, reason: "unsupported_engine" },
  ]);
  expect(
    report.candidates.find((c) => c.id === axis.id)?.face.axes?.[0]?.tag,
  ).toBe("wght");
}, 30000);

it("keeps sample coverage, unresolved evidence and explicit TeX imports local to one Runtime", async () => {
  const runtime = "sha256:" + "a".repeat(64);
  const f = await sourcePipelineFixture(
    {},
    { authoringScopes: scopes, authoringRuntime: runtime, inProcess: true },
  );
  onTestFinished(f.close);
  const source = await f.renders.createSource(actor, [
    {
      path: "main.tex",
      text: String.raw`\usepackage{unicode-math,unrelated}
\setmathfont{Math}
\setmainfont{Latin}
\fontspec{Many}
\fontspec{\macro}
\font\test=lostmetric
\input{private/chapter}
`,
    },
    { path: "private/chapter.tex", text: String.raw`\setmathfont{Math}` },
  ]);
  const input = {
    sourceId: source.id,
    entrypoint: "main.tex",
    engine: "xelatex",
  } as const;
  const request = { ...input, diagnosis: { characters: "A字e\u0301" } };
  const unchecked = {
    state: "not_checked",
    guidance: { action: "not_checked" },
  };
  const unavailable = {
    truncated: false,
    items: Array.from({ length: 6 }, () => unchecked),
  };
  expect((await f.client.checkFonts(request)).diagnosis).toEqual(unavailable);
  mkdirSync(join(f.root, "environment"), { recursive: true });
  const writeInventory = (version: string) =>
    writeFileSync(
      join(f.root, "environment/document-requirements.json"),
      JSON.stringify({
        version: 1,
        runtime: version,
        entries:
          "metric\tcmr10.tfm\npackage\tamsmath\nfont\tMath\tRegular\t41\nfont\tLatin\tRegular\t41\nfont\tMany\tRegular\t41\nfont\tMany\tBold\t41 5b57\n",
      }),
    );
  writeInventory(runtime);
  const legacy = await f.client.checkFonts(input);
  const response = await f.client.checkFonts(request);
  expect(fontReportSchema.parse(response)).toEqual(legacy);
  const local = createMcpOperations({
    clientFactory: () => Promise.resolve(f.client),
  });
  const search = (check: object) =>
    local.runAuthoringOperation?.("search_fonts", { check });
  expect(await search(input)).not.toHaveProperty("report.diagnosis");
  expect(await search(request)).toMatchObject({ report: response });
  f.database.raw.exec(
    "UPDATE service_accounts SET purpose='production-smoke' WHERE id='pipeline_account_1'",
  );
  const sibling = createMcpOperations({
    clientFactory: () => Promise.resolve(f.sibling),
  });
  await expect(
    sibling.runAuthoringOperation?.("search_fonts", { check: request }),
  ).rejects.toMatchObject({ code: "SOURCE_NOT_FOUND" });
  const coverage = {
    checked: 2,
    missingCodePoints: ["U+5B57"],
    uncheckedCodePoints: ["U+0065", "U+0301"],
  };
  expect(response.diagnosis).toEqual({
    truncated: false,
    items: [
      {
        state: "tex_environment",
        guidance: { action: "tex_environment", packageId: "unicode-math" },
      },
      { state: "missing_glyphs", coverage },
      unchecked,
      unchecked,
      { state: "tex_environment" },
      {
        state: "missing_glyphs",
        coverage,
        guidance: { action: "not_checked" },
      },
    ],
  });
  expect(JSON.stringify(response.diagnosis)).not.toMatch(
    /private|chapter|Latin|unrelated|sha256|A字/,
  );
  const many = await f.renders.createSource(actor, [
    { path: "main.tex", text: "\\fontspec{Latin}\n".repeat(65) },
  ]);
  const limited = await f.client.checkFonts({ ...request, sourceId: many.id });
  expect(limited.diagnosis).toEqual({
    truncated: true,
    items: Array.from({ length: 64 }, () => unchecked),
  });
  expect(Buffer.byteLength(JSON.stringify(limited))).toBeLessThan(1024 * 1024);
  const bounded = await search({ ...request, sourceId: many.id });
  expect(bounded).toMatchObject({ report: limited });
  expect(Buffer.byteLength(JSON.stringify(bounded))).toBeLessThan(64 * 1024);
  writeInventory("sha256:" + "b".repeat(64));
  expect((await f.client.checkFonts(request)).diagnosis).toEqual(unavailable);
  expect(await search(request)).toMatchObject({
    report: { diagnosis: unavailable },
  });
});

it.each(["render:fonts:read", "render:project:read"] as const)(
  "rejects %s alone before reading the check body",
  async (scope) => {
    const f = await sourcePipelineFixture(
      {},
      { authoringScopes: [scope], inProcess: true },
    );
    onTestFinished(f.close);
    if (!f.token) throw new Error("Missing scoped fixture token");
    const request = new Request("http://localhost/internal/v1/fonts/check", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + f.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ diagnosis: {} }),
    });
    expect((await f.internalFetch(request)).status).toBe(403);
    expect(request.bodyUsed).toBe(false);
  },
);

it.each([
  ["% \\usepackage{fontspec}", []],
  ["\\iffalse\n\\usepackage{fontspec}\n\\fi", []],
  ["\\usepackage{fontspec}", ["fontspec.sty"]],
  ["\\begin{document}\n\\usepackage{fontspec}", []],
  [
    "\\usepackage{fontspec}\n\\begin{filecontents}{fontspec.sty}\n\\end{filecontents}",
    [],
  ],
] as const)(
  "does not infer a Runtime dependency from %s",
  async (text, files) => {
    const scan = await fontRequests(
      "main.tex",
      new Set<string>(files),
      () => Promise.resolve(text + "\n\\setmainfont{Latin}"),
      true,
    );
    expect(scan.packages.size).toBe(0);
  },
);
