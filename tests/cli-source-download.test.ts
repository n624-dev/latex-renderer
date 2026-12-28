import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { sha256Hex } from "@latex-renderer/shared";
import { expect, it, onTestFinished } from "vitest";
import { zipFiles } from "../packages/renderer-core/src/source-archive.js";
import { readZipBytes } from "./fixtures/zip-text-files.mjs";
import { cli } from "./helpers/cli.js";
import {
  pipelineDocument,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

type Fixture = Awaited<ReturnType<typeof sourcePipelineFixture>>;
const main = Buffer.from(pipelineDocument());
const notes = Buffer.from("日本語\r\n\u0000 bytes stay as they are");
const notesPath = "資料/メモ.txt";

async function fixture(
  authoringScopes: ("render:project:read" | "render:draft:write")[] = [],
) {
  const f = await sourcePipelineFixture(
    {},
    { authoringScopes, sameOriginUploads: true },
  );
  onTestFinished(f.close);
  return f;
}

async function upload(f: Fixture, client = f.client) {
  const zip = await zipFiles(
    [
      { path: "main.tex", bytes: main },
      { path: notesPath, bytes: notes },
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
    "cli-source-download",
  );
  await client.uploadSource(info, path, zip.length);
  return { zip, id: info.sourceId };
}

it("lists, describes and saves one-off Sources without replacing local files", async () => {
  const f = await fixture();
  const { zip, id } = await upload(f);
  const foreign = await upload(f, f.outsider);
  const output = join(f.root, "saved", "sources");

  const list = await cli(f, ["source", "list"]);
  expect(list).toMatchObject({ code: 0, reply: { success: true } });
  expect(JSON.stringify(list.reply)).toContain(id);
  expect(JSON.stringify(list.reply)).not.toContain(foreign.id);
  const date = f.database.sources.get(id)?.created_at.slice(0, 10);
  assert.ok(date);
  const args = ["source", "list", "--file-name", "メモ", "--date", date];
  const outside = await cli(f, [
    "source",
    "list",
    "--created-from",
    "2000-01-01T00:00:00Z",
    "--created-before",
    "2000-01-02T00:00:00Z",
  ]);
  expect(outside.code).toBe(0);
  expect(JSON.stringify(outside.reply)).not.toContain(id);
  const matches = await cli(f, args);
  expect(matches.code).toBe(0);
  expect(matches.reply).toMatchObject({
    result: {
      items: [
        {
          id,
          matchedPath: notesPath,
          retention: { state: "timed", reasons: ["host"] },
        },
      ],
    },
  });
  expect(JSON.stringify(matches.reply)).not.toContain(foreign.id);
  const filtered = await cli(f, [...args, "--project", "missing"]);
  expect(filtered.code).toBe(0);
  expect(JSON.stringify(filtered.reply)).not.toContain(id);
  f.database.raw
    .prepare("UPDATE sources SET paths_json=NULL WHERE id=?")
    .run(id);
  expect((await cli(f, args)).reply).toMatchObject({
    result: { skippedFileNameCount: 1, items: [] },
  });
  const human = await cli(f, args, "text");
  expect(human.code).toBe(0);
  expect(human.reply.text).toContain(
    "One source could not be searched by file name.",
  );
  const details = await cli(f, ["source", "get", id]);
  expect(details.code).toBe(0);
  expect(details.reply).toMatchObject({
    result: { retention: { state: "timed", reasons: ["host"] } },
  });
  expect(JSON.stringify(details.reply)).toContain(notesPath);

  const saved = await cli(f, ["source", "download", id, "--output", output]);
  expect(saved.code, JSON.stringify(saved.reply)).toBe(0);
  const [name] = await readdir(output);
  assert.ok(name);
  expect(await readFile(join(output, name))).toEqual(zip);
  expect(JSON.stringify(saved.reply)).toContain(sha256Hex(zip));

  const file = [
    "source",
    "download",
    id,
    "--file",
    notesPath,
    "--output",
    join(f.root, "one"),
  ];
  const one = await cli(f, file);
  expect(one.code, JSON.stringify(one.reply)).toBe(0);
  const onePath = (
    await readdir(join(f.root, "one"), { recursive: true, withFileTypes: true })
  )
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  expect(onePath).toHaveLength(1);
  assert.ok(onePath[0]);
  expect(await readFile(onePath[0])).toEqual(notes);

  await writeFile(onePath[0], "mine");
  expect(await cli(f, file)).toMatchObject({
    code: 1,
    reply: { success: false, error: { code: "OUTPUT_CONFLICT" } },
  });
  expect(await readFile(onePath[0], "utf8")).toBe("mine");

  const elsewhere = join(f.root, "elsewhere");
  await mkdir(elsewhere);
  await symlink(elsewhere, join(f.root, "linked"));
  const linked = await cli(f, [
    "source",
    "download",
    id,
    "--output",
    join(f.root, "linked"),
  ]);
  expect(linked.reply).toMatchObject({ success: false });
  expect(await readdir(elsewhere)).toEqual([]);

  const denied = await cli(f, [
    "source",
    "download",
    foreign.id,
    "--output",
    join(f.root, "denied"),
  ]);
  expect(denied.reply).toMatchObject({ error: { code: "SOURCE_NOT_FOUND" } });
}, 120_000);

it("saves a Job's Source with its outputs, also after a failed or repeated download", async () => {
  const f = await fixture();
  const { zip, id } = await upload(f);
  const job = await f.client.createSourceJob(
    id,
    "main.tex",
    "cli-source-download-job",
    ["pdf"],
    "xelatex",
  );
  await f.runNext();
  const combined = join(f.root, "combined");
  const request = [
    "jobs",
    "download",
    job.jobId,
    "--bundle",
    "--output",
    combined,
  ];
  const conflict = await cli(f, [...request, "--dpi", "300"]);
  expect(conflict).toMatchObject({
    code: 1,
    reply: {
      success: false,
      command: "jobs.download",
      error: { code: "INVALID_REQUEST", status: 400 },
    },
  });
  expect(existsSync(combined)).toBe(false);
  expect((await cli(f, request)).code).toBe(0);
  const files = await readZipBytes(
    await readFile(join(combined, job.jobId + "-artifacts.zip")),
  );
  expect(files.get("source.zip")).toEqual(zip);
  expect(files.has("manifest.json")).toBe(true);
  expect(await cli(f, request)).toMatchObject({
    code: 1,
    reply: { error: { code: "OUTPUT_CONFLICT" } },
  });
  const output = join(f.root, "set");
  const args = [
    "jobs",
    "download",
    job.jobId,
    "--include-source",
    "--output",
    output,
  ];
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await cli(f, args);
    expect(result.code, JSON.stringify(result.reply)).toBe(0);
    expect(await readFile(join(output, `${id}.zip`))).toEqual(zip);
    expect((await readdir(output)).some((name) => name.endsWith(".pdf"))).toBe(
      true,
    );
    expect(JSON.stringify(result.reply)).toContain(`${id}.zip`);
  }
  await writeFile(join(output, `${id}.zip`), "mine");
  expect(await cli(f, args)).toMatchObject({
    code: 1,
    reply: { error: { code: "OUTPUT_CONFLICT" } },
  });
  expect(await readFile(join(output, `${id}.zip`), "utf8")).toBe("mine");

  // A refused option or page leaves no Source behind.
  for (const [index, option] of [
    ["--preview-page", "1", "--dpi", "1"],
    ["--preview-page", "99"],
  ].entries()) {
    const refused = join(f.root, `refused-${String(index)}`);
    expect(
      await cli(f, [...args.slice(0, -1), refused, ...option]),
    ).toMatchObject({ code: 1 });
    expect(existsSync(refused) ? await readdir(refused) : []).toEqual([]);
  }

  f.failNextPdf(1);
  const failing = await f.client.createSourceJob(
    id,
    "main.tex",
    "cli-source-download-failed-job",
    ["pdf"],
    "xelatex",
  );
  await f.runNext();
  const failed = join(f.root, "failed");
  await cli(f, [
    "jobs",
    "download",
    failing.jobId,
    "--include-source",
    "--output",
    failed,
  ]);
  expect(await readFile(join(failed, `${id}.zip`))).toEqual(zip);

  // Without its Source the set is incomplete, so no output is saved either.
  f.database.raw
    .prepare("UPDATE sources SET one_off_download=0 WHERE id=?")
    .run(id);
  const missing = join(f.root, "missing");
  expect(
    await cli(f, [
      "jobs",
      "download",
      job.jobId,
      "--include-source",
      "--output",
      missing,
    ]),
  ).toMatchObject({ code: 1, reply: { error: { code: "SOURCE_NOT_FOUND" } } });
  expect(existsSync(missing) ? await readdir(missing) : []).toEqual([]);
  await rm(output, { recursive: true });
}, 120_000);

it("saves the Source ZIP of a saved revision", async () => {
  const f = await fixture(["render:project:read", "render:draft:write"]);
  const { zip, id } = await upload(f);
  const project = await f.client.createProject("CLI revision");
  const revision = await f.client.attachProjectRevision({
    projectId: project.id,
    sourceId: id,
    entrypoint: "main.tex",
    displayName: "Revision",
    originalFilename: "upload.zip",
  });
  f.database.raw
    .prepare("UPDATE sources SET one_off_download=0 WHERE id=?")
    .run(id);
  const { jobId } = await f.client.renderProjectRevision(
    project.id,
    revision.id,
    "cli-saved-job-archive",
  );
  await f.runNext();
  const combined = join(f.root, "bundle");
  const bundle = await cli(f, [
    "jobs",
    "download",
    jobId,
    "--bundle",
    "--output",
    combined,
  ]);
  expect(bundle.code, JSON.stringify(bundle.reply)).toBe(0);
  const files = await readZipBytes(
    await readFile(join(combined, jobId + "-artifacts.zip")),
  );
  expect(files.get("source.zip")).toEqual(zip);
  expect(files.has("result.pdf")).toBe(true);
  const output = join(f.root, "revision");
  const saved = await cli(f, [
    "projects",
    "source",
    project.id,
    revision.id,
    "--output",
    output,
  ]);
  expect(saved.code, JSON.stringify(saved.reply)).toBe(0);
  const path = join(output, `${revision.id}.zip`);
  expect(await readFile(path)).toEqual(zip);
  const command = [
    "projects",
    "source",
    project.id,
    revision.id,
    "--output",
    output,
  ];
  expect((await cli(f, command)).code).toBe(0);
  await writeFile(path, "mine");
  expect((await cli(f, command)).reply).toMatchObject({
    error: { code: "OUTPUT_CONFLICT" },
  });
  expect(await readFile(path, "utf8")).toBe("mine");
  expect(await readdir(output)).toEqual([`${revision.id}.zip`]);
  expect(
    (
      await cli(f, [
        "projects",
        "source",
        project.id,
        "../outside",
        "--output",
        output,
      ])
    ).reply,
  ).toMatchObject({ error: { code: "CLI_USAGE_ERROR" } });
}, 120_000);
