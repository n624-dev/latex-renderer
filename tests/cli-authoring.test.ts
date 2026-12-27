import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  draftChanges,
  downloadDraftFile,
  renderFailureRecovery,
  renderRecoveryMessage,
  submitDraftOperation,
} from "../packages/client-core/src/index.js";
import { AppError, DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";
import { cli } from "./helpers/cli.js";
import {
  sourcePipelineFixture,
  pipelineDocument,
} from "./helpers/source-pipeline.js";

async function fixture() {
  const f = await sourcePipelineFixture(
    {},
    {
      authoringRuntime: `fixture@sha256:${"1".repeat(64)}`,
      authoringScopes: [
        "render:project:read",
        "render:draft:write",
        "render:draft:read",
        "render:project:state:read",
        "render:project:state:write",
      ],
      sameOriginUploads: true,
    },
  );
  onTestFinished(f.close);
  const project = (await f.client.createProject("Notes")).id;
  const run = async (...args: string[]) => {
    const { code, reply } = await cli(f, args);
    return { code, ...reply };
  };
  return { project, run, root: f.root };
}

it("downloads one exact Draft and keeps both copies after a concurrent edit", async () => {
  const { project, run, root } = await fixture();
  const folder = join(root, "notes");
  await mkdir(folder);
  const original = "a".repeat(3999) + "😀\n" + pipelineDocument();
  await writeFile(join(folder, "main.tex"), original);
  expect(
    await run("projects", "save", project, folder, "--engine", "xelatex"),
  ).toMatchObject({
    code: 0,
    result: { revision: { engine: "xelatex" } },
  });
  const draft = (action: string, ...args: string[]) =>
    run("draft", action, project, ...args);
  expect(await draft("open")).toMatchObject({
    result: { draft: { version: 1, engine: "xelatex" } },
  });
  const local = join(root, "local.tex");
  const get = (v: string, file: string) =>
    draft("get", v, "main.tex", "--output", file);
  expect(await get("1", local)).toMatchObject({
    code: 0,
    command: "draft.get",
  });
  expect(await readFile(local, "utf8")).toBe(original);
  const other = join(root, "other.tex");
  await writeFile(other, pipelineDocument(1, "Remote"));
  await writeFile(local, "Local");
  expect(await get("1", local)).toMatchObject({
    code: 1,
    error: { code: "OUTPUT_CONFLICT" },
  });
  expect(await draft("put", "1", "main.tex", other)).toMatchObject({
    code: 1,
    error: { code: "CLI_USAGE_ERROR" },
  });
  const put = () =>
    draft(
      "put",
      "1",
      "main.tex",
      other,
      "notes.tex",
      local,
      "--yes",
      "--idempotency-key",
      "draft-change-00001",
    );
  expect(await put()).toMatchObject({
    result: { version: 2, changedPaths: ["main.tex", "notes.tex"] },
  });
  expect(await put()).toMatchObject({ result: { version: 2 } });
  expect(await draft("put", "1", "main.tex", local, "--yes")).toMatchObject({
    code: 1,
    command: "draft.put",
    error: {
      code: "DRAFT_VERSION_CONFLICT",
      currentVersion: 2,
      message: expect.stringContaining("draft show") as unknown,
    },
  });
  expect(await readFile(local, "utf8")).toBe("Local");
  const complete = await draft("show");
  expect(complete).toMatchObject({
    result: {
      draft: {
        version: 2,
        files: [{ path: "main.tex" }, { path: "notes.tex" }],
      },
    },
  });
  expect(complete).not.toHaveProperty("result.nextCursor");
  const page = await draft("show", "--page-size", "1");
  expect(page).toMatchObject({
    result: { draft: { version: 2, files: [{ path: "main.tex" }] } },
  });
  if (!("result" in page)) throw new Error("Missing Draft page");
  const { nextCursor } = page.result as { nextCursor: string };
  expect(await draft("show", "--cursor", nextCursor)).toMatchObject({
    result: {
      draft: { version: 2, files: [{ path: "notes.tex" }] },
      nextCursor: null,
    },
  });
  const fresh = join(root, "fresh.tex");
  expect(await get("2", fresh)).toMatchObject({ code: 0 });
  expect(await readFile(fresh, "utf8")).toBe(pipelineDocument(1, "Remote"));
  expect(await draft("render", "2")).toMatchObject({
    result: { version: 2, jobId: expect.any(String) as unknown },
  });
  expect(await draft("save", "2", "Second")).toMatchObject({
    result: { revision: { id: expect.any(String) as unknown } },
  });
  expect(await draft("show", "--cursor", nextCursor)).toMatchObject({
    code: 1,
    error: {
      code: "DRAFT_VERSION_CONFLICT",
      currentVersion: 2,
      message: expect.stringContaining("without --cursor") as unknown,
    },
  });
}, 100_000);

it("reports the key of a Draft change whose reply was lost, but not of a refused one", async () => {
  const input = { projectId: `project_${"a".repeat(32)}`, version: 1 };
  const keys: unknown[] = [];
  const submit = (error: Error, idempotencyKey?: string) =>
    submitDraftOperation(
      {
        runAuthoringOperation: (_, sent) => {
          keys.push(sent.idempotencyKey);
          return Promise.reject(error);
        },
      },
      "save_project_draft",
      input,
      { idempotencyKey },
    ).then(
      () => undefined,
      (reason: unknown) => renderFailureRecovery(reason),
    );
  const recovery = await submit(new TypeError("fetch failed"));
  expect(recovery).toMatchObject({
    admissionUncertain: true,
    projectId: input.projectId,
    idempotencyKey: keys[0],
  });
  expect(renderRecoveryMessage(recovery, "n624-latex")).toContain(
    `Draft command with --idempotency-key ${String(keys[0])}`,
  );
  await submit(new TypeError("fetch failed"), "draft-change-00001");
  expect(keys[1]).toBe("draft-change-00001");
  expect(
    await submit(new AppError("DRAFT_VERSION_CONFLICT", "Changed", 409)),
  ).toBeUndefined();
});

it("accepts as many files and as large a file as the server", async () => {
  const root = await mkdtemp(join(tmpdir(), "draft-limits-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const local = join(root, "a.tex");
  await writeFile(local, "a");
  const pairs = (count: number) =>
    Array.from({ length: count }, (_, i) => [`${i}.tex`, local]).flat();
  expect(await draftChanges(pairs(100))).toHaveLength(100);
  await expect(draftChanges(pairs(101))).rejects.toMatchObject({
    code: "INVALID_AUTHORING_INPUT",
  });

  const input = {
    projectId: `project_${"a".repeat(32)}`,
    version: 1,
    path: "a.tex",
  };
  const get = (
    maxExtractedBytes: number,
    output: string,
    sourceLimits = () =>
      Promise.resolve({ ...DEFAULT_RESOURCE_LIMITS, maxExtractedBytes }),
  ) =>
    downloadDraftFile(
      {
        sourceLimits,
        runAuthoringOperation: () =>
          Promise.resolve({
            ...input,
            offset: 0,
            text: "abc",
            unit: "utf16",
            nextOffset: null,
            totalUnits: 3,
            sha256: createHash("sha256").update("abc").digest("hex"),
          }),
      },
      input,
      join(root, output),
      new AbortController().signal,
    );
  await get(3, "kept.tex");
  expect(await readFile(join(root, "kept.tex"), "utf8")).toBe("abc");
  await expect(get(2, "refused.tex")).rejects.toMatchObject({
    code: "INVALID_DRAFT_FILE",
  });
  // A key that may only read Drafts cannot ask for the upload limits.
  await get(3, "read-only.tex", () =>
    Promise.reject(new AppError("FORBIDDEN", "Forbidden", 403)),
  );
  expect(await readFile(join(root, "read-only.tex"), "utf8")).toBe("abc");
  await expect(
    get(3, "failed.tex", () =>
      Promise.reject(new AppError("INTERNAL_ERROR", "Failed", 500)),
    ),
  ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
});

it("counts UTF-8 bytes across draft pages while advancing by UTF-16 units", async () => {
  const root = await mkdtemp(join(tmpdir(), "draft-bytes-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const input = {
    projectId: "project_" + "a".repeat(32),
    version: 1,
    path: "a.tex",
  };
  const text = "🌱字";
  const download = (maxExtractedBytes: number) =>
    downloadDraftFile(
      {
        sourceLimits: () =>
          Promise.resolve({ ...DEFAULT_RESOURCE_LIMITS, maxExtractedBytes }),
        runAuthoringOperation: (_, { offset }) =>
          Promise.resolve({
            ...input,
            offset,
            unit: "utf16",
            totalUnits: text.length,
            text: offset === 0 ? "🌱" : "字",
            nextOffset: offset === 0 ? 2 : null,
            sha256: createHash("sha256").update(text).digest("hex"),
          }),
      },
      input,
      join(root, input.path),
      new AbortController().signal,
    );
  await expect(download(6)).rejects.toMatchObject({
    code: "INVALID_DRAFT_FILE",
  });
  await download(7);
  expect(await readFile(join(root, input.path), "utf8")).toBe(text);
});

it("guards condition replacement and checks explicit runtime requirements", async () => {
  const { project, run, root } = await fixture();
  const file = join(root, "entries.json");
  const entries = [{ kind: "purpose", basis: "user_specified", text: "Notes" }];
  await writeFile(file, JSON.stringify(entries));
  const edit = ["requirements", "edit", project, "0", file];
  expect(await run(...edit)).toMatchObject({
    error: { code: "CLI_USAGE_ERROR" },
  });
  expect(await run(...edit, "--yes")).toMatchObject({
    result: { entries, version: 1 },
  });
  await writeFile(file, "[]");
  expect(await run(...edit, "--yes")).toMatchObject({
    error: { code: "DOCUMENT_CONDITIONS_CONFLICT", currentVersion: 1 },
  });
  expect(await run("requirements", "show", project)).toMatchObject({
    result: { conditions: { entries, version: 1 } },
  });
  const directory = join(root, "environment");
  await mkdir(directory);
  await writeFile(join(directory, "packages.txt"), "latex\n");
  await writeFile(join(directory, "fonts.txt"), "Latin Modern\n");
  for (const [kind, name] of [
    ["packages", "latex"],
    ["fonts", "Latin Modern"],
  ] as const)
    expect(await run("renderer", kind, "search", name)).toMatchObject({
      result: { search: { matches: [name], state: "not_checked" } },
    });
  expect(await run("renderer", "packages", "check", "latex")).toMatchObject({
    result: {
      packages: [{ name: "latex", available: false, state: "not_checked" }],
    },
  });
  await writeFile(
    join(directory, "document-requirements.json"),
    JSON.stringify({
      version: 1,
      runtime: `fixture@sha256:${"1".repeat(64)}`,
      entries: "package\tlatex\n",
    }),
  );
  expect(await run("renderer", "capabilities")).toMatchObject({
    result: { capabilities: {} },
  });
  expect(await run("renderer", "packages", "check", "LaTeX")).toMatchObject({
    result: {
      packages: [{ name: "LaTeX", available: false, suggestedName: "latex" }],
    },
  });
  for (const [kind, name] of [
    ["packages", "latex"],
    ["fonts", "Latin Modern"],
  ] as const) {
    expect(await run("renderer", kind, "search", name)).toMatchObject({
      result: { search: { matches: [name] } },
    });
    expect(await run("renderer", kind, "check", name)).toMatchObject({
      result: { [kind]: [{ name, available: true }] },
    });
  }
  await writeFile(
    file,
    JSON.stringify({
      engine: "lualatex",
      requirements: [{ kind: "package", name: "latex" }],
    }),
  );
  expect(await run("requirements", "check", file)).toMatchObject({
    code: 0,
    result: { items: [{ name: "latex" }] },
  });
}, 100_000);
