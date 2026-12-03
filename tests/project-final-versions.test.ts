import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, onTestFinished } from "vitest";
import { artifactStoragePath, ProjectDocumentState } from "@latex-renderer/database";
import { pipelineDocument, realPipelineImage, sourcePipelineFixture } from "./helpers/source-pipeline.js";

const exec = promisify(execFile);

it.skipIf(realPipelineImage !== undefined)("marks exact saved output bytes via the CLI and restores the frozen deadline on unmark", async () => {
  const f = await sourcePipelineFixture({}, {
    authoringScopes: ["render:project:state:read", "render:project:state:write"],
  });
  onTestFinished(f.close);
  const actor = { userId: "pipeline_user", type: "user", id: "pipeline_user" };
  const source = await f.renders.createSource({ userId: actor.userId, scopes: ["mcp:render"] }, [
    { path: "main.tex", text: pipelineDocument(1, "Final version") },
  ]);
  const { id: projectId } = await f.client.createProject("Paper");
  const revision = await f.client.attachProjectRevision({
    projectId, sourceId: source.id, entrypoint: "main.tex", displayName: "Saved",
    originalFilename: "paper.zip", outputs: ["pdf", "svg"],
  });
  const { jobId } = await f.client.renderProjectRevision(projectId, revision.id, "final-render-original");
  const target = { revisionId: revision.id, jobId };
  const select = { expectedJobId: null, target };
  expect(await f.client.projectFinalVersion(projectId)).toEqual({ projectId, finalVersion: null });
  await expect(f.outsider.projectFinalVersion(projectId, select)).rejects.toMatchObject({ status: 404 });
  await expect(f.client.projectFinalVersion(projectId, select)).rejects.toMatchObject({ code: "FINAL_VERSION_UNAVAILABLE" });
  await f.runNext();
  const { jobId: trialId } = await f.client.renderProjectRevision(projectId, revision.id, "final-render-trial");
  f.failNextSvg(83);
  await f.runNext();

  const cli = async (command: string, ...args: string[]) => {
    const { stdout, stderr } = await exec(process.execPath, ["apps/cli/dist/index.js", "--json", "projects", command, projectId, ...args], {
      timeout: 15_000,
      env: { ...process.env, N624_LATEX_COMMAND: "1", LATEX_RENDER_BASE_URL: f.origin,
        LATEX_RENDER_API_KEY: f.token, LATEX_RENDER_RENDERER_URL: undefined,
        LATEX_RENDER_GATEWAY_URL: undefined, LATEX_RENDER_PROFILE: undefined },
    });
    expect(stderr).toBe("");
    return JSON.parse(stdout) as unknown;
  };
  const originalPdf = f.database.artifacts.getDownloadable(jobId, "result.pdf");
  if (!originalPdf) throw new Error("Expected the original PDF");
  expect(originalPdf.storage_generation).toEqual(expect.any(Number));
  const marked = await cli("mark-final", revision.id, jobId);
  expect(marked).toMatchObject({ success: true, command: "projects.mark-final", result: {
    projectId, finalVersion: { ...target, sourceId: source.id },
  } });
  const current = await f.client.projectFinalVersion(projectId);
  const artifacts = current.finalVersion?.artifacts ?? [];
  expect(artifacts.find(({ relativePath }) => relativePath === "result.pdf"))
    .toMatchObject({ sha256: originalPdf.sha256, generation: originalPdf.storage_generation });
  expect(artifacts.find(({ relativePath }) => relativePath === "svg/manifest.json")).toMatchObject({ type: "svg_manifest" });
  expect(artifacts.every(({ type }) => ["pdf", "svg", "svg_manifest"].includes(type))).toBe(true);
  expect(await f.client.projectFinalVersion(projectId, select)).toEqual(current);
  expect(new ProjectDocumentState(f.database).get(actor, projectId).adoptedRevisionId).toBeNull();
  await expect(f.client.projectFinalVersion(projectId, {
    expectedJobId: null, target: { revisionId: revision.id, jobId: trialId },
  })).rejects.toMatchObject({ code: "FINAL_VERSION_CHANGED" });
  await expect(f.client.deleteProject(projectId)).rejects.toMatchObject({ code: "PROJECT_HAS_FINAL_VERSION" });
  expect(f.database.jobs.markDeleting(jobId, new Date().toISOString())).toBe(0);

  // The trial publishes a newer Job for the same revision. The selected PDF
  // remains the same generation past its ordinary deadline.
  const expired = new Date(Date.now() - 31 * 86_400_000).toISOString();
  f.database.raw.prepare("UPDATE job_output_stages SET pdf_completed_at=? WHERE job_id=?").run(expired, jobId);
  expect(f.database.artifacts.getDownloadable(jobId, "result.pdf")).toEqual(originalPdf);
  expect(f.database.artifacts.getDownloadable(jobId, "compile.log")).toBeUndefined();
  expect(await f.client.projectFinalVersion(projectId)).toEqual(current);
  const { jobTicket } = await f.client.renewJobTicket(jobId);
  const copy = join(f.root, "final.pdf");
  await f.client.download(`${f.rendererOrigin}/api/v1/jobs/${jobId}/artifacts/result.pdf`, jobTicket, copy, originalPdf);
  expect(await readFile(copy)).toEqual(await readFile(artifactStoragePath(f.storage, originalPdf)));
  const partial = await cli("mark-final", revision.id, trialId, "--replace", jobId);
  expect(partial).toMatchObject({ success: true, result: { finalVersion: { jobId: trialId, artifacts: [
    expect.objectContaining({ relativePath: "result.pdf" }),
  ] } } });
  await expect(f.client.retrySvgJob(trialId, "final-svg-retry-key")).rejects.toMatchObject({ code: "FINAL_VERSION_PROTECTED" });
  await expect(f.client.projectFinalVersion(projectId, { expectedJobId: jobId, target: null }))
    .rejects.toMatchObject({ code: "FINAL_VERSION_CHANGED" });
  expect(await cli("unmark-final", trialId)).toMatchObject({ success: true, result: { finalVersion: null } });
  expect(f.database.artifacts.getDownloadable(jobId, "result.pdf")).toBeUndefined();
  await expect(f.client.projectFinalVersion(projectId, select)).rejects.toMatchObject({ code: "FINAL_VERSION_UNAVAILABLE" });

  const trialPdf = f.database.artifacts.getDownloadable(trialId, "result.pdf");
  if (trialPdf === undefined) throw new Error("Expected a trial PDF");
  await rm(artifactStoragePath(f.storage, trialPdf));
  await expect(f.client.projectFinalVersion(projectId, {
    expectedJobId: null, target: { revisionId: revision.id, jobId: trialId },
  })).rejects.toMatchObject({ code: "FINAL_VERSION_UNAVAILABLE" });
}, 25_000);
