import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { reviewFiles } from "../apps/cli/src/preflight.js";
import { reviewArchive } from "../packages/client-core/src/preflight.js";
import {
  zipSourceFiles,
  inspectSourceZip,
} from "@latex-renderer/shared/source-preflight";
import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";
import { cli } from "./helpers/cli.js";
import {
  pipelineDocument,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

it("checks the staged ZIP, rescans additions and only submits the updated archive", async () => {
  const f = await sourcePipelineFixture({}, { sameOriginUploads: true });
  onTestFinished(f.close);
  const zip = join(f.root, "input.zip");
  const original = zipSourceFiles([
    {
      name: "paper.tex",
      bytes: Buffer.from("\\input{chapters/one}\n" + pipelineDocument()),
    },
  ]);
  await writeFile(zip, original);
  const part = join(f.root, "other.tex"),
    image = join(f.root, "photo.png");
  await writeFile(part, "\\includegraphics{plot}");
  await writeFile(image, "image");
  const args = [
    "render",
    zip,
    "--entrypoint",
    "paper.tex",
    "--output",
    join(f.root, "result"),
    "--check-files",
  ];
  expect(await cli(f, args)).toMatchObject({
    code: 1,
    reply: {
      error: {
        code: "MISSING_FILES",
        missingFiles: [
          { path: "chapters/one.tex", source: "paper.tex", line: 1 },
        ],
      },
    },
  });
  expect(
    await cli(f, [...args, "--add-file", "chapters/one.tex=" + image]),
  ).toMatchObject({
    code: 1,
    reply: { error: { code: "SOURCE_ADDITION_FAILED" } },
  });
  expect(f.requests.filter((r) => r.method === "POST")).toEqual([]);
  const result = cli(f, [
    ...args,
    "--add-file",
    "plot=" + image,
    "--add-file",
    "chapters/one.tex=" + part,
  ]);
  await Promise.race([
    vi.waitFor(
      () =>
        expect(
          f.database.raw
            .prepare("SELECT id FROM jobs WHERE status='queued'")
            .get(),
        ).toBeDefined(),
      { timeout: 15000 },
    ),
    result.then(({ reply }) => {
      throw new Error(JSON.stringify(reply));
    }),
  ]);
  await f.runNext();
  expect(await result).toMatchObject({
    code: 0,
    reply: { result: { source: { files: 3 } } },
  });
  expect(new Uint8Array(await readFile(zip))).toEqual(original);
}, 60000);

it("offers only explicit files, checks limits, and defaults to cancel if still missing", async () => {
  const f = await sourcePipelineFixture({}, { inProcess: true });
  onTestFinished(f.close);
  const zip = join(f.root, "temporary.zip");
  const source = zipSourceFiles([
    { name: "main.tex", bytes: Buffer.from("\\input{part}% \\input{ignored}") },
  ]);
  await writeFile(zip, source);
  const part = join(f.root, "external.tex");
  await writeFile(part, "chapter");
  const answers = ["", "", part, part];
  const write = vi.fn();
  const reviewer = reviewFiles(
    {},
    { write, ask: () => Promise.resolve(answers.shift()) },
  );
  if (!reviewer) throw new Error("Expected menu review");
  const run = (maxFileCount: number) =>
    reviewArchive(
      zip,
      "main.tex",
      { ...DEFAULT_RESOURCE_LIMITS, maxFileCount },
      reviewer,
    );
  await expect(run(2)).rejects.toMatchObject({ code: "CANCELED" });
  await expect(run(1)).rejects.toMatchObject({
    code: "SOURCE_ADDITION_FAILED",
  });
  expect(new Uint8Array(await readFile(zip))).toEqual(source);
  await run(2);
  expect(write).toHaveBeenCalledWith("part.tex (main.tex:1)");
  expect(
    inspectSourceZip(await readFile(zip), DEFAULT_RESOURCE_LIMITS).texFiles,
  ).toEqual(["main.tex", "part.tex"]);
});

it("filters one-off Jobs before paging and compares the manifest PDFs", async () => {
  const f = await sourcePipelineFixture(
    {},
    { sameOriginUploads: true, authoringScopes: ["render:pdf:inspect"] },
  );
  onTestFinished(f.close);
  const folder = join(f.root, "project");
  await mkdir(folder);
  await writeFile(join(folder, "main.tex"), pipelineDocument());
  const { reply } = await cli(f, ["source", "upload", folder]);
  const { sourceId } = reply.result as { sourceId: string };
  const first = await f.client.createSourceJob(
    sourceId,
    "main.tex",
    "account-history-first",
  );
  await f.runNext();
  const second = await f.client.createSourceJob(
    sourceId,
    "main.tex",
    "account-history-second",
  );
  expect(
    await cli(f, ["jobs", "list", "--status", "succeeded", "--page-size", "1"]),
  ).toMatchObject({
    code: 0,
    reply: {
      command: "jobs.list",
      result: {
        items: [{ id: first.jobId, status: "succeeded" }],
        hasMore: false,
      },
    },
  });
  const page = await f.client.listJobs({ pageSize: 1 });
  expect(page.items[0]?.id).toBe(second.jobId);
  expect(
    (await f.client.listJobs({ cursor: page.nextCursor ?? "" })).items.map(
      (item) => item.id,
    ),
  ).toEqual([first.jobId]);
  await f.runNext();
  const pdf = f.database.artifacts.getDownloadable(first.jobId, "result.pdf");
  if (!pdf) throw new Error("Missing PDF");
  const now = new Date().toISOString();
  const row = f.database.pdfInspections.request(
    pdf,
    new Date(Date.now() + 120_000).toISOString(),
    now,
  );
  const structure = {
    status: "failed",
    reasons: ["bad xref"],
    truncated: false,
  };
  expect(f.database.pdfInspections.claim("worker", now)?.id).toBe(row.id);
  f.database.pdfInspections.finish(row.id, "worker", {
    json: JSON.stringify({
      version: 7,
      checks: {
        structure: { ...structure, status: "observed", text: "failed\n" },
      },
    }),
  });
  async function manifestHash(jobId: string) {
    const response = await cli(f, [
      "jobs",
      "manifest",
      jobId,
      "--offset",
      "0",
      "--limit",
      "1",
    ]);
    expect(response).toMatchObject({
      code: 0,
      reply: {
        command: "jobs.manifest",
        result: {
          jobId,
          page: { offset: 0, limit: 1 },
          pdfSha256: expect.stringMatching(/^[a-f0-9]{64}$/) as unknown,
        },
      },
    });
    if (jobId === first.jobId)
      expect(response.reply.result).toMatchObject({
        production: { qualityReport: { structure } },
      });
    return (response.reply.result as { pdfSha256: string }).pdfSha256;
  }
  expect(
    await cli(f, [
      "jobs",
      "compare",
      first.jobId,
      await manifestHash(first.jobId),
      second.jobId,
      await manifestHash(second.jobId),
    ]),
  ).toMatchObject({
    code: 0,
    reply: {
      command: "jobs.compare",
      result: {
        before: { jobId: first.jobId },
        after: { jobId: second.jobId },
        visual: "not_checked",
      },
    },
  });
  f.database.raw
    .prepare(
      "UPDATE jobs SET completed_at='2000-01-01T00:00:00.000Z' WHERE id=?",
    )
    .run(first.jobId);
  f.database.raw
    .prepare(
      "UPDATE job_output_stages SET pdf_completed_at='2000-01-01T00:00:00.000Z' WHERE job_id=?",
    )
    .run(first.jobId);
  expect(
    await f.client.listJobs({ status: "expired", pageSize: 1 }),
  ).toMatchObject({
    items: [{ id: first.jobId, status: "expired" }],
    hasMore: false,
  });
  expect(
    await f.client.listJobs({ status: "succeeded", pageSize: 1 }),
  ).toMatchObject({
    items: [{ id: second.jobId }],
    hasMore: false,
  });
  expect((await f.client.listJobs()).items).toContainEqual(
    expect.objectContaining({ id: first.jobId, status: "expired" }),
  );
}, 60000);
