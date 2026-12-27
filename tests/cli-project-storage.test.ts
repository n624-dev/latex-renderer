import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256Hex } from "@latex-renderer/shared";
import { expect, it, onTestFinished } from "vitest";
import { zipFiles } from "../packages/renderer-core/src/source-archive.js";
import { cli } from "./helpers/cli.js";
import {
  pipelineDocument,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

type Fixture = Awaited<ReturnType<typeof sourcePipelineFixture>>;

it("shows storage and removes only planned, unprotected revisions", async () => {
  const f = await sourcePipelineFixture(
    {},
    {
      authoringScopes: [
        "render:project:read",
        "render:project:delete",
        "render:draft:write",
      ],
      sameOriginUploads: true,
    },
  );
  onTestFinished(f.close);
  const project = (await f.client.createProject("Storage")).id;
  const sibling = (await f.client.createProject("Sibling")).id;
  const shared = await addRevision(f, project, 1);
  await addRevision(f, sibling, 1);
  const removable = await addRevision(f, project, 2);
  const latest = await addRevision(f, project, 3);
  const run = async (...args: string[]) => {
    const { code, reply } = await cli(f, ["projects", ...args]);
    return { code, ...reply } as {
      code: number;
      result?: Record<string, unknown>;
      error?: Record<string, unknown>;
    };
  };

  f.database.settings.setUserLimit(
    "pipeline_user",
    "max_user_active_jobs",
    4,
    false,
  );
  f.database.settings.setUserLimit(
    "pipeline_user",
    "max_user_storage_bytes",
    200 * 1024 ** 2,
    true,
  );
  expect(await run("storage", project)).toMatchObject({
    code: 0,
    command: "projects.storage",
    result: {
      projectId: project,
      project: { sourceCount: 3 },
      activeJobs: { used: 0, limit: 4 },
      user: { quotaOnly: {}, quotaBytes: 200 * 1024 ** 2 },
    },
  });

  const selection = [shared.id, removable.id];
  const first = await run("plan-cleanup", project, ...selection);
  expect(first).toMatchObject({
    code: 0,
    result: {
      estimatedSourceBytes: removable.bytes,
      sharedSourceBytes: shared.bytes,
    },
  });
  const firstHash = String(first.result?.planHash);
  expect(
    await run("cleanup", project, ...selection, "--plan-hash", firstHash),
  ).toMatchObject({
    error: { code: "CLI_USAGE_ERROR" },
  });

  expect(await run("protect", project, shared.id)).toMatchObject({
    result: { revisionId: shared.id, protected: true },
  });
  expect(
    await run(
      "cleanup",
      project,
      ...selection,
      "--plan-hash",
      firstHash,
      "--yes",
    ),
  ).toMatchObject({
    code: 1,
    error: {
      code: "REVISION_CLEANUP_CHANGED",
      cleanupRetention: {
        retainedRevisions: expect.arrayContaining([
          { revisionId: shared.id, reasons: ["protected"] },
          { revisionId: removable.id, reasons: ["plan_changed"] },
        ]) as unknown,
      },
    },
  });
  expect(
    await run("plan-cleanup", project, shared.id, latest.id),
  ).toMatchObject({
    result: { estimatedSourceBytes: 0, sharedSourceBytes: 0 },
  });

  await run("unprotect", project, shared.id);
  const { result } = await run("plan-cleanup", project, ...selection);
  const planHash = String(result?.planHash);
  const applied = await run(
    "cleanup",
    project,
    ...selection,
    "--plan-hash",
    planHash,
    "--yes",
  );
  expect(applied).toMatchObject({
    code: 0,
    result: {
      removed: [...selection].sort(),
      estimatedSourceBytes: removable.bytes,
      retainedSources: expect.arrayContaining([
        {
          sourceId: shared.sourceId,
          reasons: ["revision_reference", "source_expiry"],
        },
      ]) as unknown,
    },
  });
  expect(await run("cleanup-status", project, planHash)).toMatchObject({
    result: { cleanup: applied.result },
  });
  const { revisions } = await f.client.getProject(project);
  expect(revisions.map(({ id }) => id)).toEqual([latest.id]);
}, 120_000);

async function addRevision(f: Fixture, projectId: string, version: number) {
  const zip = await zipFiles(
    [
      {
        path: "main.tex",
        bytes: Buffer.from(pipelineDocument(1, `Version ${version}`)),
      },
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
  const path = join(f.root, `version-${version}.zip`);
  await writeFile(path, zip);
  const info = await f.client.createSource(
    zip.length,
    sha256Hex(zip),
    `cli-storage-${projectId.slice(-8)}-${version}`,
  );
  await f.client.uploadSource(info, path, zip.length);
  const { id } = await f.client.attachProjectRevision({
    projectId,
    sourceId: info.sourceId,
    entrypoint: "main.tex",
    displayName: `Version ${version}`,
    originalFilename: "main.zip",
  });
  return { id, sourceId: info.sourceId, bytes: zip.length };
}
