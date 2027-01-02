import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  RendererDatabase,
  ProjectOperations,
  revisionFontIds,
  assertDistinctFontFaces,
  artifactStoragePath,
  registerReadyRender,
  registerWholeRenderRetry,
} from "@latex-renderer/database";
import type { RenderEngine } from "../packages/contracts/src/index.js";
import { parsePdfFontRow } from "../packages/renderer-core/src/pdf-inspection.js";
import { newId, nowIso } from "@latex-renderer/shared";
import { it, onTestFinished, expect, vi } from "vitest";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import { inspectFont } from "../packages/renderer-core/src/font-parser.js";
import { renderFonts } from "../apps/renderer-worker/src/render-fonts.js";
import { rendererRunArguments } from "../apps/renderer-worker/src/docker.js";
import {
  realPipelineImage,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";
import {
  pinnedFontIds,
  pinRenderFonts,
} from "../packages/database/src/font-selection.js";
import { collectFonts } from "../packages/database/src/font-cleanup.js";
import { defined } from "./helpers/assert-defined.js";
import { fontRoot, testFont } from "./helpers/fonts.js";

it("reads format 1 names and bounds the language tag directory, strings and references", () => {
  const tagged = (damage?: (table: Buffer, end: number) => void) =>
    testFont("Regular", (table) => {
      // Replace a Macintosh name record with one tag record and its string.
      const count = table.readUInt16BE(2) - 1;
      const end = 6 + 12 * count;
      expect(table.readUInt16BE(6)).toBe(1);
      table.copyWithin(6, 18, end + 12);
      table.writeUInt16BE(1);
      table.writeUInt16BE(count, 2);
      const strings = table.readUInt16BE(4) - 4;
      table.writeUInt16BE(strings, 4);
      for (let i = 6; i < end; i += 12) {
        table.writeUInt16BE(0x8000, i + 4);
        table.writeUInt16BE(table.readUInt16BE(i + 10) + 4, i + 10);
      }
      table.writeUInt16BE(1, end);
      table.writeUInt16BE(4, end + 2);
      table.writeUInt16BE(0, end + 4);
      table.writeUInt32BE(0x0065006e, strings);
      damage?.(table, end);
    });
  expect(inspectFont("Tagged.ttf", tagged())).toEqual(
    inspectFont("Regular.ttf", testFont()),
  );
  for (const [offset, value] of [
    [0, 2],
    [2, 3],
    [4, 65535],
  ] as const)
    expect(() =>
      inspectFont(
        "Bad.ttf",
        tagged((t, end) => t.writeUInt16BE(value, end + offset)),
      ),
    ).toThrow(expect.objectContaining({ code: "INVALID_FONT" }));
  expect(() =>
    inspectFont(
      "Bad.ttf",
      tagged((t) => t.writeUInt16BE(0x8001, 10)),
    ),
  ).toThrow(/tag index/);
});

async function setup() {
  const f = await sourcePipelineFixture({}, { listenForHttp: false });
  onTestFinished(f.close);
  const db = f.database,
    userId = "pipeline_user";
  const actor = { userId, type: "user", id: userId };
  const store = new RendererFontStore(db, f.storage, 20000000, 0);
  const declaration = {
    filename: "Selected.ttf",
    version: "fixture",
    licenseName: "GPL-2.0 with font exception",
    licenseText: readFileSync(join(fontRoot, "LICENSE_LIBERATION"), "utf8"),
  };
  const font = await store.upload(userId, declaration, testFont());
  expect(font.faces[0]?.family).toBe("SampleType Sans");
  const projectId = newId("project");
  db.projects.insert({
    id: projectId,
    ownerUserId: userId,
    displayName: "Test",
    timestamp: nowIso(),
  });
  const account = "pipeline_account_0";
  const key = defined(
    db.apiKeys.list().find((k) => k.service_account_id === account),
  );
  async function document(text: string) {
    return (
      await f.renders.createSource(
        { userId, scopes: ["mcp:render", "mcp:read"] },
        [
          {
            path: "main.tex",
            text,
          },
        ],
      )
    ).id;
  }
  function source(name: string, text = "Font test") {
    return document(String.raw`\documentclass{article}
\usepackage{fontspec}
\setmainfont{${name}}
\begin{document}${text}\end{document}`);
  }
  function queue(
    sourceId: string,
    engine: RenderEngine,
    ids: string[],
    saved?: string,
  ) {
    const id = newId("job");
    const revision = db.transaction(() =>
      registerReadyRender(
        db,
        {
          rendererVersion: f.config.image,
          maxOutputBytes: 1024 ** 2,
          maxQueueLength: 10,
          maxUserStorageBytes: 20000000,
        },
        {
          userId,
          actor,
          action: "render.created",
          serviceAccountId: account,
          apiKeyId: key.id,
          sourceId,
          engine,
          id,
          outputs: ["pdf"],
          timestamp: nowIso(),
          entrypoint: "main.tex",
          ...(saved
            ? { project: { projectId, revisionId: saved } }
            : {
                fontIds: ids,
                project: {
                  projectId,
                  displayName: "Test",
                  originalFilename: "test.zip",
                  outputs: ["pdf"],
                },
              }),
        },
      ),
    );
    return { id, revision: defined(revision) };
  }
  async function fixture(file: string, filename = file) {
    return store.upload(
      userId,
      {
        filename,
        version: "1.0",
        licenseName: "Apache-2.0",
        licenseText: readFileSync("LICENSE", "utf8"),
      },
      readFileSync(join("tests/fixtures/managed-fonts", file)),
    );
  }
  return {
    f,
    projectId,
    actor,
    db,
    store,
    userId,
    source,
    document,
    queue,
    font,
    declaration,
    fixture,
  };
}

it("checks the new engine even when inheriting a disabled variable font", async () => {
  const { db, projectId, actor, source, queue, fixture, store, userId } =
    await setup();
  const variable = await fixture("Axis.ttf");
  const parentRevisionId = queue(await source(variable.filename), "lualatex", [
    variable.id,
  ]).revision;
  const sourceId = await source(variable.filename, "Edited");
  const save = (engine: RenderEngine) =>
    db.transaction(() =>
      new ProjectOperations(db).attachRevisionInTransaction(actor, {
        projectId,
        parentRevisionId,
        sourceId,
        engine,
        entrypoint: "main.tex",
        displayName: "Edit",
        originalFilename: "test.zip",
        outputs: ["pdf"],
      }),
    );
  expect(() => save("xelatex")).toThrow(
    expect.objectContaining({ code: "FONT_ENGINE" }),
  );
  store.change(userId, variable.id, "disable");
  expect(() => save("xelatex")).toThrow(
    expect.objectContaining({ code: "FONT_ENGINE" }),
  );
  expect(revisionFontIds(db, save("lualatex").id)).toEqual([variable.id]);
});

it("uses the full 128-byte filename limit at registration and Worker preflight", async () => {
  const { f, db, store, userId, source, queue, declaration } = await setup();
  const filename = "A".repeat(124) + ".ttf";
  const upload = (filename: string) =>
    store.upload(userId, { ...declaration, filename }, testFont());
  const font = await upload(filename);
  const job = queue(await source(filename), "lualatex", [font.id]);
  await expect(renderFonts(db, f.storage, job.id)).resolves.toMatchObject([
    { filename },
  ]);
  await expect(upload("B" + filename)).rejects.toMatchObject({
    code: "FONT_DECLARATION",
  });
  const row = defined(db.fonts.forJob(job.id)[0]);
  vi.spyOn(db.fonts, "forJob").mockReturnValueOnce([
    { ...row, filename: "B" + filename },
  ]);
  await expect(renderFonts(db, f.storage, job.id)).rejects.toMatchObject({
    code: "FONT_UNAVAILABLE",
  });
});

it("pins a revision and its Jobs, rejects conflicts and only mounts the chosen content", async () => {
  const { f, db, store, userId, source, queue, font, declaration } =
    await setup();
  const other = await store.upload("pipeline_other", declaration, testFont());
  const same = await store.upload(
    userId,
    { ...declaration, filename: "Other.ttf" },
    testFont(),
  );
  const sourceId = await source(font.filename);
  expect(() => queue(sourceId, "lualatex", [other.id])).toThrow(/unavailable/);
  expect(() => queue(sourceId, "pdflatex", [font.id])).toThrow(/LuaLaTeX/);
  expect(() => queue(sourceId, "xelatex", [font.id, same.id])).toThrow(
    /Ambiguous/,
  );
  const job = queue(sourceId, "xelatex", [font.id]);
  const again = queue(sourceId, "xelatex", [], job.revision);
  expect(queue(sourceId, "xelatex", [font.id]).revision).toBe(job.revision);
  const plain = queue(sourceId, "xelatex", []).revision;
  expect(plain).not.toBe(job.revision);
  const swapped = queue(sourceId, "xelatex", [same.id]).revision;
  expect(new Set([plain, swapped, job.revision]).size).toBe(3);
  const pins = (revision: string) =>
    db.raw
      .prepare("SELECT font_id FROM revision_fonts WHERE revision_id=?")
      .all(revision)
      .map((row) => row.font_id);
  expect([pins(plain), pins(swapped), pins(job.revision)]).toEqual([
    [],
    [same.id],
    [font.id],
  ]);
  store.change(userId, font.id, "disable");
  db.raw.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(job.id);
  const retry = newId("job");
  db.transaction(() => {
    db.jobs.insertRetry({
      id: retry,
      source: defined(db.jobs.get(job.id)),
      timestamp: nowIso(),
      rendererVersion: f.config.image,
      reservedOutputBytes: 1024 ** 2,
    });
    const selection = {
      id: retry,
      userId,
      engine: "xelatex",
      fontIds: pinnedFontIds(db, job.id),
    };
    expect(() => pinRenderFonts(db, selection)).toThrow(/disabled/);
    pinRenderFonts(db, selection, undefined, true);
  });
  expect(pinnedFontIds(db, retry)).toEqual([font.id]);
  db.raw
    .prepare("UPDATE jobs SET status='canceled' WHERE id NOT IN (?,?)")
    .run(job.id, again.id);
  expect(() => queue(sourceId, "xelatex", [], job.revision)).toThrow(
    /disabled/,
  );
  expect(() => store.change(userId, font.id, "delete")).toThrow(/revision/);
  const claimed = db.worker.claimNext(
    f.config.workerId,
    nowIso(),
    new Date(Date.now() + 30000).toISOString(),
  );
  expect(claimed?.hasFonts).toBe(true);
  const selected = await renderFonts(db, f.storage, again.id);
  expect(selected).toHaveLength(1);
  const args = rendererRunArguments(
    { ...f.config, renderFonts: selected },
    again.id,
    "/input",
  );
  expect(args.filter((arg) => arg.includes("dst=/work/fonts/"))).toEqual([
    `type=bind,src=${f.storage}/fonts/${font.sha256},dst=/work/fonts/Selected.ttf,readonly`,
  ]);
  expect(args[args.indexOf("--network") + 1]).toBe("none");
  expect(rendererRunArguments(f.config, again.id, "/input")).toEqual(
    rendererRunArguments({ ...f.config, renderFonts: [] }, again.id, "/input"),
  );
  rmSync(join(f.storage, "fonts", font.sha256));
  await expect(renderFonts(db, f.storage, job.id)).rejects.toThrow(
    /missing or damaged/,
  );
  db.raw.exec("DELETE FROM job_fonts");
  await expect(renderFonts(db, f.storage, job.id)).rejects.toMatchObject({
    code: "FONT_UNAVAILABLE",
  });
  db.raw.prepare("UPDATE users SET role='admin' WHERE id=?").run(userId);
  expect((await store.diagnose(userId)).findings).toContainEqual({
    kind: "broken_reference",
    id: job.id,
  });
  expect(() => store.change(userId, font.id, "delete")).toThrow(/revision/);
});

it("deletes a font after its Project and the Jobs that pinned it are gone", async () => {
  const { f, db, store, userId, actor, projectId, source, queue, font } =
    await setup();
  const projects = new ProjectOperations(db);
  const sourceId = await source(font.filename);
  const job = queue(sourceId, "lualatex", [font.id]);
  const blocked = () =>
    db.fonts.families(userId, "private", "", 50)[0]?.deleteBlocked;
  db.raw.prepare("UPDATE users SET role='admin' WHERE id=?").run(userId);

  // A revision of another Project keeps its own pin.
  const other = projects.create(actor, "Other").id;
  const kept = projects.attachRevision(actor, {
    projectId: other,
    sourceId,
    entrypoint: "main.tex",
    displayName: "Kept",
    originalFilename: "test.zip",
    outputs: ["pdf"],
    engine: "lualatex",
    fontIds: [font.id],
  });
  projects.delete(actor, projectId);
  expect(revisionFontIds(db, kept.id)).toEqual([font.id]);
  projects.delete(actor, other);
  expect(
    db.raw.prepare("SELECT count(*) AS n FROM revision_fonts").get()?.n,
  ).toBe(0);
  expect(
    db.raw
      .prepare("SELECT font_selection FROM project_revisions WHERE id=?")
      .get(job.revision)?.font_selection,
  ).toBe(font.id);

  // The accepted Job and its retry still use and protect the font.
  expect(blocked()).toBe("in-use");
  expect(() => store.change(userId, font.id, "delete")).toThrow(/job/);
  await expect(renderFonts(db, f.storage, job.id)).resolves.toHaveLength(1);
  db.raw.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(job.id);
  const { id: retry } = db.transaction(() =>
    registerWholeRenderRetry(
      db,
      {
        rendererVersion: f.config.image,
        maxOutputBytes: 1024 ** 2,
        maxQueueLength: 10,
        maxUserStorageBytes: 20000000,
      },
      {
        originalId: job.id,
        timestamp: nowIso(),
        notRetryable: "Not retryable",
        sourceUnavailable: () => new Error("Source unavailable") as never,
      },
    ),
  );
  await expect(renderFonts(db, f.storage, retry)).resolves.toHaveLength(1);
  expect((await store.diagnose(userId)).findings).toEqual([]);

  db.raw.prepare("DELETE FROM jobs WHERE id=?").run(retry);
  db.raw.prepare("DELETE FROM jobs WHERE id=?").run(job.id);
  expect(blocked()).toBeUndefined();
  store.change(userId, font.id, "delete");
  const before = db.jobs.storageUsageForUser(userId);
  collectFonts(db.raw, f.storage, new Set(), nowIso(), 100);
  expect(db.jobs.storageUsageForUser(userId)).toBeLessThan(before);
  expect(db.raw.prepare("SELECT 1 FROM font_versions").get()).toBeUndefined();
  expect((await store.diagnose(userId)).findings).toEqual([]);
});

it("selects a shared family with four static styles and checks each face on retry", async () => {
  const { f, db, store, userId, font, declaration, source, queue } =
    await setup();
  db.raw
    .prepare("UPDATE users SET role='admin' WHERE id='pipeline_other'")
    .run();
  const family = [font];
  for (const style of ["Bold", "Italic", "BoldItalic"]) {
    const sibling = await store.upload(
      "pipeline_other",
      { ...declaration, filename: style + ".ttf" },
      testFont(style),
    );
    store.change("pipeline_other", sibling.id, "share");
    family.push(sibling);
  }
  const ids = family.map(({ id }) => id);
  const sourceId = await source("SampleType Sans");
  const saved = queue(sourceId, "lualatex", ids);
  const job = queue(sourceId, "lualatex", [], saved.revision);
  expect(pinnedFontIds(db, job.id)).toEqual([...ids].sort());
  const selected = await renderFonts(db, f.storage, job.id);
  const args = rendererRunArguments(
    { ...f.config, renderFonts: selected },
    job.id,
    "/input",
  );
  const faces = Array.from({ length: 32 }, (_, index) => ({
    ...defined(font.faces[0]),
    index,
    family: "字".repeat(500) + String(index),
    legacyFamily: "字".repeat(500) + String(index),
    postScriptName: "Long" + String(index),
  }));
  const rows = db.fonts.forJob(job.id);
  const forJob = vi.spyOn(db.fonts, "forJob");
  const rename = (value: unknown) =>
    forJob.mockReturnValue([
      { ...defined(rows[0]), faces_json: JSON.stringify(value) },
    ]);
  rename(faces.map((face) => ({ ...face, index: 0 })));
  await expect(renderFonts(db, f.storage, job.id)).rejects.toMatchObject({
    code: "FONT_UNAVAILABLE",
  });
  rename(faces);
  await expect(renderFonts(db, f.storage, job.id)).resolves.toHaveLength(1);
  rename(faces.map((face) => ({ ...face, family: face.family.repeat(12) })));
  await expect(renderFonts(db, f.storage, job.id)).rejects.toThrow(/too long/);
  forJob.mockRestore();
  for (const { filename, faces } of family) {
    const face = defined(faces[0]);
    expect(face.variable).toBe(false);
    expect(face.width).toBe(5);
    expect(face.slant).toBe(filename.includes("Italic") ? "italic" : "upright");
    expect(face.weight).toBe(filename.includes("Bold") ? 700 : 400);
    expect(args).toContain("SampleType Sans:style=" + face.style);
    expect(args).toContain("/work/fonts/" + filename + "#0");
  }
  store.change("pipeline_other", defined(family[1]).id, "disable");
  db.raw.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(job.id);
  const retry = newId("job");
  db.transaction(() => {
    db.jobs.insertRetry({
      id: retry,
      source: defined(db.jobs.get(job.id)),
      timestamp: nowIso(),
      rendererVersion: f.config.image,
      reservedOutputBytes: 1024 ** 2,
    });
    pinRenderFonts(
      db,
      { id: retry, userId, engine: "lualatex", fontIds: ids },
      undefined,
      true,
    );
  });
  expect(pinnedFontIds(db, retry)).toEqual([...ids].sort());
  expect(() => queue(sourceId, "lualatex", [], saved.revision)).toThrow(
    /disabled/,
  );
});

it("rejects ambiguous labels, aliases, coordinates, variable overlap and duplicate filenames", async () => {
  const { font } = await setup();
  const regular = defined(font.faces[0]);
  const sibling = { ...regular, postScriptName: "Distinct", style: "Book" };
  const check = (change: Partial<typeof regular>, filename = "Other.ttf") =>
    assertDistinctFontFaces([
      font,
      { filename, faces: [{ ...sibling, ...change }] },
    ]);
  expect(() => check({})).toThrow(/Ambiguous/);
  expect(() =>
    check({ family: "Different", legacyFamily: regular.family }),
  ).toThrow(/Ambiguous/);
  expect(() => check({ style: "ＲＥＧＵＬＡＲ", weight: 700 })).toThrow(
    /Ambiguous/,
  );
  expect(() => check({ weight: 700, variable: true })).toThrow(/Ambiguous/);
  expect(() =>
    check({ weight: 700, postScriptName: regular.postScriptName }),
  ).toThrow(/Ambiguous/);
  expect(() => check({ weight: 700 }, font.filename.toUpperCase())).toThrow(
    /filename/,
  );
  check({ weight: 700 });
  check({ width: 3 });
  check({ slant: "oblique" });
});

it.skipIf(!realPipelineImage).each(["lualatex", "xelatex"] as const)(
  "embeds the selected Regular and Bold files by family and resolves a filename with %s",
  async (engine) => {
    const { f, db, source, queue, font, store, userId, declaration } =
      await setup();
    const bold = await store.upload(
      userId,
      { ...declaration, filename: "Bold.ttf" },
      testFont("Bold"),
    );
    for (const [name, pair] of [
      ["SampleType Sans", false],
      [font.filename, false],
      ["SampleType Sans", true],
    ] as const) {
      const text = pair
        ? String.raw`\pagestyle{empty}Regular\newpage\textbf{Bold}`
        : String.raw`\pagestyle{empty}Font test`;
      const { id } = queue(
        await source(name, text),
        engine,
        pair ? [font.id, bold.id] : [font.id],
      );
      await f.runNext();
      const job = defined(db.jobs.get(id));
      expect(job.status, job.error_message ?? "").toBe("succeeded");
      expectPage(f, id, 1, "SampleTypeSans");
      if (pair) expectPage(f, id, 2, "SampleTypeSans-Bold");
    }
  },
  240000,
);

function expectPage(
  f: Awaited<ReturnType<typeof sourcePipelineFixture>>,
  id: string,
  page: number,
  expected: string,
) {
  const db = f.database;
  const pdf = defined(db.artifacts.getDownloadable(id, "result.pdf"));
  const listing = execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "--pull=never",
      "--network",
      "none",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--user",
      `${f.config.containerUid}:${f.config.containerGid}`,
      "--mount",
      `type=bind,src=${artifactStoragePath(f.storage, pdf)},dst=/input.pdf,readonly`,
      "--entrypoint",
      "pdffonts",
      f.config.image,
      "-f",
      String(page),
      "-l",
      String(page),
      "/input.pdf",
    ],
    { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "pipe"] },
  );
  const rows = listing.trimEnd().split("\n").slice(2).map(parsePdfFontRow);
  expect(rows, listing).toContainEqual({ name: expected, embedded: true });
  expect(
    rows.every((row) => row?.embedded && row.name === expected),
    listing,
  ).toBe(true);
}

it("reads the embedding column independently of subset and Unicode flags", () => {
  expect(
    parsePdfFontRow(
      "ABCDEF+Example-Identity-H CID Type 0C Identity-H no yes yes 5 0",
    ),
  ).toEqual({ name: "Example", embedded: false });
  expect(
    parsePdfFontRow("Example-Bold TrueType WinAnsi yes no no 12 0"),
  ).toEqual({ name: "Example-Bold", embedded: true });
  expect(parsePdfFontRow("Example TrueType WinAnsi yes no")).toBeUndefined();
});

it("admits each file and engine pair before queuing, without treating colour as monochrome", async () => {
  const { fixture, font, queue, db, source } = await setup();
  const sourceId = await source(font.filename);
  const variable = await fixture("Axis.ttf");
  const colour = await fixture("Colour.ttf");
  expect(variable.faces[0]?.axes).toEqual([
    { tag: "wght", min: 400, default: 400, max: 900 },
  ]);
  expect(colour.faces[0]?.colorTables).toEqual(["COLR"]);
  const staticFonts = [
    font,
    await fixture("Features.otf"),
    await fixture("Pair.ttc"),
    await fixture("Pair.otc", "PairCFF.ttc"),
  ];
  for (const selected of [...staticFonts, colour, variable]) {
    const engines =
      selected === colour
        ? []
        : selected === variable
          ? ["lualatex"]
          : ["lualatex", "xelatex"];
    expect(selected.engines).toEqual(engines);
    for (const engine of [
      "pdflatex",
      "uplatex",
      "platex",
      "lualatex",
      "xelatex",
    ] as const) {
      const submit = () => queue(sourceId, engine, [selected.id]);
      if (engines.includes(engine)) {
        const { id } = submit();
        expect(pinnedFontIds(db, id)).toEqual([selected.id]);
        db.raw.prepare("UPDATE jobs SET status='canceled' WHERE id=?").run(id);
      } else
        expect(submit).toThrow(
          expect.objectContaining({ code: "FONT_ENGINE", status: 422 }),
        );
    }
  }
  expect(() =>
    queue(sourceId, "lualatex", Array<string>(17).fill(font.id)),
  ).toThrow(expect.objectContaining({ code: "FONT_LIMIT" }));
  // Exercise the aggregate quota without allocating 64 MiB of fixture data.
  const large = [newId("font"), newId("font")];
  for (const id of large) {
    const size = 32 * 1024 ** 2;
    db.fonts.reserve({
      ...font,
      id,
      userId: "pipeline_other",
      size,
      charge: size,
      filename: id + ".ttf",
      faces: JSON.stringify(font.faces),
    });
    db.fonts.finish(id, "ready");
    db.raw
      .prepare("UPDATE font_versions SET scope='shared' WHERE id=?")
      .run(id);
  }
  expect(() => queue(sourceId, "lualatex", [...large, font.id])).toThrow(
    expect.objectContaining({ code: "FONT_LIMIT" }),
  );
  expect(db.raw.prepare("SELECT count(*) AS n FROM jobs").get()?.n).toBe(9);
});

const extended = !!realPipelineImage;
it.skipIf(!extended).each(["lualatex", "xelatex"] as const)(
  "checks collection indices, CFF shaping, styles, CJK and OpenType math with %s",
  async (engine) => {
    const {
      fixture,
      f,
      db,
      document,
      queue,
      store,
      userId,
      declaration,
      font,
    } = await setup();
    const fonts = [font];
    for (const style of ["Bold", "Italic", "BoldItalic"]) {
      fonts.push(
        await store.upload(
          userId,
          { ...declaration, filename: style + ".ttf" },
          testFont(style),
        ),
      );
    }
    for (const file of ["Features.otf", "Pair.ttc"])
      fonts.push(await fixture(file));
    // Neither engine opens a collection by an .otc name.
    expect((await fixture("Pair.otc")).filename).toBe("Pair.ttc");
    fonts.push(await fixture("Pair.otc", "PairCFF.ttc"));
    const sourceId = await document(String.raw`\documentclass{article}
\usepackage{fontspec,unicode-math}
\setmainfont{SampleType Sans}
\setmathfont{latinmodern-math.otf}
\newfontface\testfeatures{Features.otf}
\newfontface\testttc[FontIndex=1]{Pair.ttc}
\newfontface\testotc[FontIndex=1]{PairCFF.ttc}
\newfontface\testcjk{HaranoAjiMincho-Regular.otf}
\pagestyle{empty}
\tracinglostchars=3
\begin{document}
Regular\newpage
\textbf{Bold}\newpage
\textit{Italic}\newpage
\textbf{\textit{Both}}\newpage
{\testfeatures
\setbox0=\hbox{\addfontfeatures{Ligatures=NoCommon}fi}
\setbox2=\hbox{\addfontfeatures{Ligatures=Common}fi}
\ifdim\wd2<\wd0\else\errmessage{Ligature missing}\fi
\setbox4=\hbox{A}
\setbox6=\hbox{\addfontfeatures{StylisticSet=1}A}
\ifdim\wd6>\wd4\else\errmessage{Alternate missing}\fi
\box2\box6}\newpage
{\testttc A}\newpage
{\testotc A}\newpage
{\testcjk 日本語}\newpage
$\int_0^1 x^2\,dx$
\end{document}`);
    const { id } = queue(
      sourceId,
      engine,
      fonts.map(({ id }) => id),
    );
    await f.runNext();
    const job = defined(db.jobs.get(id));
    expect(job.status, job.error_message ?? "").toBe("succeeded");
    const expected = [
      "SampleTypeSans",
      "SampleTypeSans-Bold",
      "SampleTypeSans-Italic",
      "SampleTypeSans-BoldItalic",
      "ProofFeatures-Regular",
      "ProofTTCSecond-Regular",
      "ProofOTCSecond-Regular",
      "HaranoAjiMincho-Regular",
      "LatinModernMath-Regular",
    ];
    expected.forEach((face, i) => expectPage(f, id, i + 1, face));
  },
  240000,
);

it.skipIf(!extended)(
  "applies a non-default weight in LuaLaTeX",
  async () => {
    const { fixture, f, db, document, queue } = await setup();
    const axis = await fixture("Axis.ttf");
    const sourceId = await document(String.raw`\documentclass{article}
\usepackage{fontspec}
\newfontface\normalaxis[Renderer=HarfBuzz,RawFeature={axis={wght=400}}]{Axis.ttf}
\newfontface\heavyaxis[Renderer=HarfBuzz,RawFeature={axis={wght=900}}]{Axis.ttf}
\pagestyle{empty}
\begin{document}
\setbox0=\hbox{\normalaxis A}
\setbox2=\hbox{\heavyaxis A}
\ifdim\wd2>\wd0\else\errmessage{Weight axis ignored}\fi
\box2
\end{document}`);
    const { id } = queue(sourceId, "lualatex", [axis.id]);
    await f.runNext();
    const job = defined(db.jobs.get(id));
    expect(job.status, job.error_message ?? "").toBe("succeeded");
    expectPage(f, id, 1, "ProofAxis-Regular");
  },
  120000,
);

it.skipIf(!extended).each([
  ["pdflatex", "article", "Office", "CMR10"],
  [
    "platex",
    "tarticle",
    String.raw`\iftdir 縦組日本語\else\errmessage{Horizontal}\fi`,
    "HaranoAjiMincho-Regular",
  ],
  [
    "uplatex",
    "utarticle",
    String.raw`\iftdir 縦組日本語\else\errmessage{Horizontal}\fi`,
    "HaranoAjiMincho-Regular",
  ],
] as const)(
  "embeds the Runtime face with %s",
  async (engine, cls, text, face) => {
    const { f, db, document, queue } = await setup();
    const sourceId = await document(String.raw`\documentclass{${cls}}
\pagestyle{empty}
\begin{document}${text}\end{document}`);
    const { id } = queue(sourceId, engine, []);
    await f.runNext();
    const job = defined(db.jobs.get(id));
    expect(job.status, job.error_message ?? "").toBe("succeeded");
    expectPage(f, id, 1, face);
  },
  120000,
);

it("keeps a single claim and checks the same pinned bytes on independent Worker connections", async () => {
  const { f, db, source, queue, font, store, userId } = await setup();
  const peer = new RendererDatabase(f.config.databasePath);
  try {
    const { id } = queue(await source(font.filename), "lualatex", [font.id]);
    const expires = new Date(Date.now() + 30000).toISOString();
    expect(peer.worker.claimNext("second", nowIso(), expires)).toMatchObject({
      id,
      hasFonts: true,
    });
    expect(db.worker.claimNext("first", nowIso(), expires)).toBeUndefined();
    store.change(userId, font.id, "disable");
    expect(() => store.change(userId, font.id, "delete")).toThrow(/revision/);
    const files = await renderFonts(peer, f.storage, id);
    expect(files).toEqual(await renderFonts(db, f.storage, id));
    const args = rendererRunArguments(
      { ...f.config, renderFonts: files },
      id,
      "/input",
    );
    expect(args).toContain(font.sha256);
    expect(args.some((arg) => arg.includes("sha256sum -c"))).toBe(true);
    await expect(renderFonts(peer, f.root, id)).rejects.toMatchObject({
      code: "FONT_UNAVAILABLE",
    });
    writeFileSync(
      join(f.storage, "fonts", font.sha256),
      Buffer.alloc(font.size),
    );
    await expect(renderFonts(peer, f.storage, id)).rejects.toMatchObject({
      code: "FONT_UNAVAILABLE",
    });
    expect(pinnedFontIds(peer, id)).toEqual([font.id]);
  } finally {
    peer.close();
  }
});

it("lets the optional AppArmor profile run the font preparation commands", () => {
  const profile = readFileSync(
    "deploy/security/latex-renderer.apparmor",
    "utf8",
  );
  for (const name of [
    "awk",
    "basename",
    "fc-list",
    "fc-match",
    "find",
    "mkdir",
    "sha256sum",
  ])
    expect(profile).toContain(`/usr/bin/${name} rix,`);
});
