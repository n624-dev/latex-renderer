import { execFile } from "node:child_process";
import { link, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, onTestFinished } from "vitest";
import {
  artifactStoragePath,
  ProjectDocumentState,
  ProjectOperations,
} from "@latex-renderer/database";
import type {
  ProjectFinalVersion,
  RendererMcpScope,
} from "@latex-renderer/contracts";
import { createRemoteMcpHandler } from "../apps/remote-mcp/src/mcp.js";
import { dispatchRelayOperation } from "../apps/remote-mcp/src/relay-operations.js";
import {
  pipelineDocument,
  realPipelineImage,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

const exec = promisify(execFile);

it.skipIf(realPipelineImage !== undefined)(
  "marks exact saved output bytes via the CLI and restores the frozen deadline on unmark",
  async () => {
    const {
      f,
      actor,
      source,
      projectId,
      revision,
      jobId,
      target,
      select,
      renderTrial,
    } = await finalVersionFixture();
    expect(await f.client.projectFinalVersion(projectId)).toEqual({
      projectId,
      selectionRevision: null,
      finalVersion: null,
    });
    await expect(
      f.outsider.projectFinalVersion(projectId, select),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      f.client.projectFinalVersion(projectId, select),
    ).rejects.toMatchObject({ code: "FINAL_VERSION_UNAVAILABLE" });
    await f.runNext();
    const trialId = await renderTrial();

    const cli = async (command: string, ...args: string[]) => {
      const { stdout, stderr } = await exec(
        process.execPath,
        [
          "apps/cli/dist/index.js",
          "--json",
          "projects",
          command,
          projectId,
          ...args,
        ],
        {
          timeout: 15_000,
          env: {
            ...process.env,
            N624_LATEX_COMMAND: "1",
            LATEX_RENDER_BASE_URL: f.origin,
            LATEX_RENDER_API_KEY: f.token,
            LATEX_RENDER_RENDERER_URL: undefined,
            LATEX_RENDER_GATEWAY_URL: undefined,
            LATEX_RENDER_PROFILE: undefined,
          },
        },
      );
      expect(stderr).toBe("");
      return JSON.parse(stdout) as unknown;
    };
    const originalPdf = f.database.artifacts.getDownloadable(
      jobId,
      "result.pdf",
    );
    if (!originalPdf) throw new Error("Expected the original PDF");
    expect(originalPdf.storage_generation).toEqual(expect.any(Number));
    const marked = await cli("mark-final", revision.id, jobId);
    expect(marked).toMatchObject({
      success: true,
      command: "projects.mark-final",
      result: {
        projectId,
        finalVersion: { ...target, sourceId: source.id },
      },
    });
    const current = await f.client.projectFinalVersion(projectId);
    if (current.selectionRevision === null)
      throw new Error("Expected a selection revision");
    const artifacts = current.finalVersion?.artifacts ?? [];
    expect(
      artifacts.find(({ relativePath }) => relativePath === "result.pdf"),
    ).toMatchObject({
      sha256: originalPdf.sha256,
      generation: originalPdf.storage_generation,
    });
    expect(
      artifacts.find(
        ({ relativePath }) => relativePath === "svg/manifest.json",
      ),
    ).toMatchObject({ type: "svg_manifest" });
    expect(
      artifacts.every(({ type }) =>
        ["pdf", "svg", "svg_manifest"].includes(type),
      ),
    ).toBe(true);
    expect(
      await f.client.projectFinalVersion(projectId, {
        ...select,
        expectedSelectionRevision: current.selectionRevision,
      }),
    ).toEqual(current);
    expect(
      new ProjectDocumentState(f.database).get(actor, projectId)
        .adoptedRevisionId,
    ).toBeNull();
    await expect(
      f.client.projectFinalVersion(projectId, {
        expectedSelectionRevision: null,
        target: { revisionId: revision.id, jobId: trialId },
      }),
    ).rejects.toMatchObject({ code: "FINAL_VERSION_CHANGED" });
    await expect(f.client.deleteProject(projectId)).rejects.toMatchObject({
      code: "PROJECT_HAS_FINAL_VERSION",
    });
    expect(f.database.jobs.markDeleting(jobId, new Date().toISOString())).toBe(
      0,
    );

    // The trial publishes a newer Job for the same revision. The selected PDF
    // remains the same generation past its ordinary deadline.
    const expired = new Date(Date.now() - 31 * 86_400_000).toISOString();
    f.database.raw
      .prepare("UPDATE job_output_stages SET pdf_completed_at=? WHERE job_id=?")
      .run(expired, jobId);
    expect(f.database.artifacts.getDownloadable(jobId, "result.pdf")).toEqual(
      originalPdf,
    );
    expect(
      f.database.artifacts.getDownloadable(jobId, "compile.log"),
    ).toBeUndefined();
    expect(await f.client.projectFinalVersion(projectId)).toEqual(current);
    const { jobTicket } = await f.client.renewJobTicket(jobId);
    await expect(
      f.client.action(jobId, jobTicket, "delete"),
    ).rejects.toMatchObject({
      code: "FINAL_VERSION_PROTECTED",
      status: 409,
    });
    const copy = join(f.root, "final.pdf");
    await f.client.download(
      `${f.rendererOrigin}/api/v1/jobs/${jobId}/artifacts/result.pdf`,
      jobTicket,
      copy,
      originalPdf,
    );
    expect(await readFile(copy)).toEqual(
      await readFile(artifactStoragePath(f.storage, originalPdf)),
    );
    const partial = await cli(
      "mark-final",
      revision.id,
      trialId,
      "--expected-selection-revision",
      current.selectionRevision,
    );
    expect(partial).toMatchObject({
      success: true,
      result: {
        finalVersion: {
          jobId: trialId,
          artifacts: [expect.objectContaining({ relativePath: "result.pdf" })],
        },
      },
    });
    await expect(
      f.client.retrySvgJob(trialId, "final-svg-retry-key"),
    ).rejects.toMatchObject({ code: "FINAL_VERSION_PROTECTED" });
    await expect(
      f.client.projectFinalVersion(projectId, {
        expectedSelectionRevision: current.selectionRevision,
        target: null,
      }),
    ).rejects.toMatchObject({ code: "FINAL_VERSION_CHANGED" });
    const selectedTrial = await f.client.projectFinalVersion(projectId);
    expect(
      await cli("unmark-final", selectedTrial.selectionRevision ?? ""),
    ).toMatchObject({ success: true, result: { finalVersion: null } });
    const released = await f.client.projectFinalVersion(projectId);
    expect(
      f.database.artifacts.getDownloadable(jobId, "result.pdf"),
    ).toBeUndefined();
    await expect(
      f.client.projectFinalVersion(projectId, {
        ...select,
        expectedSelectionRevision: released.selectionRevision,
      }),
    ).rejects.toMatchObject({ code: "FINAL_VERSION_UNAVAILABLE" });

    const trialPdf = f.database.artifacts.getDownloadable(
      trialId,
      "result.pdf",
    );
    if (!trialPdf) throw new Error("Expected a trial PDF");
    await rm(artifactStoragePath(f.storage, trialPdf));
    await expect(
      f.client.projectFinalVersion(projectId, {
        expectedSelectionRevision: released.selectionRevision,
        target: { revisionId: revision.id, jobId: trialId },
      }),
    ).rejects.toMatchObject({ code: "FINAL_VERSION_UNAVAILABLE" });
  },
  25_000,
);

it.skipIf(realPipelineImage !== undefined)(
  "rejects a delayed unmark after the same Job is marked again",
  async () => {
    const { f, projectId, select } = await finalVersionFixture();
    await f.runNext();
    const initial = await f.client.projectFinalVersion(projectId, select);
    const unmark = {
      expectedSelectionRevision: initial.selectionRevision,
      target: null,
    };
    const cleared = await f.client.projectFinalVersion(projectId, unmark);
    expect(cleared.finalVersion).toBeNull();
    expect(cleared.selectionRevision).not.toBe(initial.selectionRevision);

    const selectedAgain = await f.client.projectFinalVersion(projectId, {
      ...select,
      expectedSelectionRevision: cleared.selectionRevision,
    });
    expect(selectedAgain.finalVersion?.jobId).toBe(select.target.jobId);
    expect(selectedAgain.selectionRevision).not.toBe(initial.selectionRevision);
    await expect(
      f.client.projectFinalVersion(projectId, unmark),
    ).rejects.toMatchObject({ code: "FINAL_VERSION_CHANGED" });
    expect(await f.client.projectFinalVersion(projectId)).toEqual(
      selectedAgain,
    );
  },
);

it.skipIf(realPipelineImage !== undefined)(
  "keeps the expired final selected until its replacement's bytes and identities are verified",
  async () => {
    const { f, actor, projectId, revision, jobId, select, renderTrial } =
      await finalVersionFixture();
    await f.runNext();
    const trialId = await renderTrial();
    const originalPdf = f.database.artifacts.getDownloadable(
      jobId,
      "result.pdf",
    );
    const current = await f.client.projectFinalVersion(projectId, select);
    const expired = new Date(Date.now() - 31 * 86_400_000).toISOString();
    f.database.raw
      .prepare("UPDATE job_output_stages SET pdf_completed_at=? WHERE job_id=?")
      .run(expired, jobId);

    const projects = new ProjectOperations(f.database);
    const trialPdf = f.database.artifacts.getDownloadable(
      trialId,
      "result.pdf",
    );
    if (trialPdf === undefined) throw new Error("Expected a trial PDF");
    const trialPath = artifactStoragePath(f.storage, trialPdf);
    const trialBytes = await readFile(trialPath);
    const damaged = Buffer.from(trialBytes);
    damaged[0] = (damaged[0] ?? 0) ^ 1;
    const replace = {
      expectedSelectionRevision: current.selectionRevision,
      target: { revisionId: revision.id, jobId: trialId },
    };
    await writeFile(trialPath, damaged);
    await expect(
      f.client.projectFinalVersion(projectId, replace),
    ).rejects.toMatchObject({ code: "FINAL_VERSION_UNAVAILABLE" });
    expect(await f.client.projectFinalVersion(projectId)).toEqual(current);
    expect(f.database.artifacts.getDownloadable(jobId, "result.pdf")).toEqual(
      originalPdf,
    );
    expect(f.database.jobs.markDeleting(jobId, new Date().toISOString())).toBe(
      0,
    );
    await writeFile(trialPath, trialBytes);

    const hardLink = join(f.root, "trial-link.pdf");
    await link(trialPath, hardLink);
    await expect(
      f.client.projectFinalVersion(projectId, replace),
    ).rejects.toMatchObject({ code: "FINAL_VERSION_UNAVAILABLE" });
    await rm(hardLink);
    const checking = projects.updateFinalVersion(
      actor,
      projectId,
      replace,
      f.storage,
    );
    f.database.raw
      .prepare("UPDATE artifacts SET size=size+1 WHERE id=?")
      .run(trialPdf.id);
    await expect(checking).rejects.toMatchObject({
      code: "FINAL_VERSION_UNAVAILABLE",
    });
    expect(await f.client.projectFinalVersion(projectId)).toEqual(current);
    f.database.raw
      .prepare("UPDATE artifacts SET size=? WHERE id=?")
      .run(trialPdf.size, trialPdf.id);

    const checkingSelection = projects.updateFinalVersion(
      actor,
      projectId,
      replace,
      f.storage,
    );
    const cleared = await projects.updateFinalVersion(
      actor,
      projectId,
      {
        expectedSelectionRevision: current.selectionRevision,
        target: null,
      },
      f.storage,
    );
    await expect(checkingSelection).rejects.toMatchObject({
      code: "FINAL_VERSION_CHANGED",
    });
    expect(await f.client.projectFinalVersion(projectId)).toEqual(cleared);
  },
);

it.skipIf(realPipelineImage !== undefined)(
  "keeps the previous final when a replacement has an incomplete SVG set",
  async () => {
    const { f, projectId, revision, select } = await finalVersionFixture();
    await f.runNext();
    const current = await f.client.projectFinalVersion(projectId, select);
    const { jobId } = await f.client.renderProjectRevision(
      projectId,
      revision.id,
      "final-render-replacement",
    );
    await f.runNext();
    expect(f.database.outputStages.publicState(jobId)?.svg.status).toBe(
      "succeeded",
    );
    const artifacts = f.database.artifacts.listDownloadable(jobId);
    const object = artifacts.find(({ type }) => type === "svg");
    const manifest = artifacts.find(({ type }) => type === "svg_manifest");
    if (!object || !manifest) throw new Error("Expected published SVG output");
    const replace = {
      expectedSelectionRevision: current.selectionRevision,
      target: { revisionId: revision.id, jobId },
    };
    const remove = f.database.raw.prepare("DELETE FROM artifacts WHERE id=?");
    for (const missing of [[object], [manifest], [object, manifest]]) {
      for (const row of missing) remove.run(row.id);
      await expect(
        f.client.projectFinalVersion(projectId, replace),
      ).rejects.toMatchObject({ code: "FINAL_VERSION_UNAVAILABLE" });
      expect(await f.client.projectFinalVersion(projectId)).toEqual(current);
      for (const row of missing) f.database.artifacts.insert(row);
    }
    expect(
      (await f.client.projectFinalVersion(projectId, replace)).finalVersion
        ?.jobId,
    ).toBe(jobId);
  },
);

it.skipIf(realPipelineImage !== undefined)(
  "changes the final version through Remote MCP only with the deletion scope and the current token",
  async () => {
    const { f, actor, projectId, revision, jobId, target, renderTrial } =
      await finalVersionFixture();
    await f.runNext();
    const trialId = await renderTrial();
    const handler = createRemoteMcpHandler(f.renders, "test");
    const call = async (
      name: "get_project_final_version" | "update_project_final_version",
      args: Record<string, unknown> = {},
      scopes: RendererMcpScope[] = ["mcp:read", "mcp:render", "mcp:delete"],
    ) => {
      const response = await dispatchRelayOperation({
        handler,
        publicOrigin: f.rendererOrigin,
        userId: actor.userId,
        scopes,
        clientId: "final-version-test",
        operation: {
          method: "tools/call",
          name,
          arguments: { projectId, ...args },
        },
        signal: new AbortController().signal,
      });
      return (
        (await response.json()) as {
          result: {
            content: { text: string }[];
            structuredContent: {
              result?: ProjectFinalVersion;
              error?: { code: string };
            };
          };
        }
      ).result;
    };
    const update = { expectedSelectionRevision: null, target };
    await expect(
      call("update_project_final_version", update, ["mcp:read", "mcp:render"]),
    ).rejects.toMatchObject({ code: "INSUFFICIENT_SCOPE" });
    expect(() =>
      f.renders.updateProjectFinalVersion(
        { userId: actor.userId, scopes: ["mcp:read", "mcp:render"] },
        projectId,
        update,
      ),
    ).toThrow("Scope mcp:delete is required");

    const selected = (await call("update_project_final_version", update))
      .structuredContent.result;
    expect(selected).toMatchObject({ finalVersion: { jobId } });
    expect(await f.client.projectFinalVersion(projectId)).toEqual(selected);
    const read = await call("get_project_final_version");
    expect(read.structuredContent.result).toEqual(selected);
    expect(read.content[0]?.text).toContain(jobId);
    expect(read.content[0]?.text).toContain("original expiry");

    const replacement = { revisionId: revision.id, jobId: trialId };
    // The token from before the first selection no longer describes what the user confirmed.
    expect(
      (
        await call("update_project_final_version", {
          ...update,
          target: replacement,
        })
      ).structuredContent.error,
    ).toMatchObject({ code: "FINAL_VERSION_CHANGED" });
    const replaced = await call("update_project_final_version", {
      expectedSelectionRevision: selected?.selectionRevision,
      target: replacement,
    });
    expect(replaced.structuredContent.result).toMatchObject({
      finalVersion: { jobId: trialId },
    });
    expect(replaced.content[0]?.text).toContain(
      "returned to their original expiry",
    );
    const cleared = await call("update_project_final_version", {
      expectedSelectionRevision:
        replaced.structuredContent.result?.selectionRevision,
      target: null,
    });
    expect(cleared.structuredContent.result).toMatchObject({
      finalVersion: null,
    });
  },
  25_000,
);

async function finalVersionFixture() {
  const f = await sourcePipelineFixture(
    {},
    {
      authoringScopes: [
        "render:project:state:read",
        "render:project:state:write",
      ],
    },
  );
  onTestFinished(f.close);
  const actor = {
    userId: "pipeline_user",
    type: "user",
    id: "pipeline_user",
  };
  const source = await f.renders.createSource(
    { userId: actor.userId, scopes: ["mcp:render"] },
    [{ path: "main.tex", text: pipelineDocument(1, "Final version") }],
  );
  const { id: projectId } = await f.client.createProject("Paper");
  const revision = await f.client.attachProjectRevision({
    projectId,
    sourceId: source.id,
    entrypoint: "main.tex",
    displayName: "Saved",
    originalFilename: "paper.zip",
    outputs: ["pdf", "svg"],
  });
  const { jobId } = await f.client.renderProjectRevision(
    projectId,
    revision.id,
    "final-render-original",
  );
  const target = { revisionId: revision.id, jobId };
  const select = { expectedSelectionRevision: null, target };
  const renderTrial = async () => {
    const { jobId: trialId } = await f.client.renderProjectRevision(
      projectId,
      revision.id,
      "final-render-trial",
    );
    f.failNextSvg(83);
    await f.runNext();
    return trialId;
  };
  return {
    f,
    actor,
    source,
    projectId,
    revision,
    jobId,
    target,
    select,
    renderTrial,
  };
}
