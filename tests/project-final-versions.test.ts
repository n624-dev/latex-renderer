import { execFile } from "node:child_process";
import { link, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, onTestFinished } from "vitest";
import {
  artifactStoragePath,
  retentionFor,
  ProjectDocumentState,
  ProjectOperations,
  ProjectOutputRetention,
} from "@latex-renderer/database";
import {
  projectRetentionSchema,
  type ProjectFinalVersion,
  type ProjectRetentionUpdate,
  type RendererMcpScope,
} from "../packages/contracts/src/index.js";
import { createRemoteMcpHandler } from "../apps/remote-mcp/src/mcp.js";
import { dispatchRelayOperation } from "../apps/remote-mcp/src/relay-operations.js";
import { artifactAvailabilityParameters } from "../packages/database/src/artifact-availability.js";
import { auxiliaryCleanupEligibleSql } from "../packages/database/src/cleanup-backlog.js";
import { readZipBytes } from "./fixtures/zip-text-files.mjs";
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
    expect(await cli("set-retention", "hours", "--hours", "48")).toMatchObject({
      result: { plan: { change: "hours", proposedHours: 48 } },
    });
    expect(await cli("set-retention", "cleanup")).toMatchObject({
      result: { plan: { change: "cleanup", cleanup: { applied: false } } },
    });
    const preview = (await cli("set-retention", "all")) as {
      result: { plan: { planHash: string } };
    };
    expect(
      await cli(
        "set-retention",
        "all",
        "--plan-hash",
        preview.result.plan.planHash,
      ),
    ).toMatchObject({ result: { mode: "all", keptJobs: [] } });
    expect(await cli("retention")).toMatchObject({ result: { mode: "all" } });
    const release = (await cli("set-retention", "release-all")) as {
      result: unknown;
    };
    const { plan } = projectRetentionSchema.parse(release.result);
    expect(plan?.releaseAll).toEqual({ count: 0, bytes: 0, expireNow: 0 });
    if (!plan) throw new Error("Missing release plan");
    expect(
      await cli("set-retention", "release-all", "--plan-hash", plan.planHash),
    ).toMatchObject({ result: { mode: "all", plan: null } });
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
  "keeps final PDF and SVG downloads and expired diagnostic reasons across cleanup",
  async () => {
    const { f, projectId, jobId, select } = await finalVersionFixture();
    await f.runNext();
    await f.client.projectFinalVersion(projectId, select);
    const db = f.database.raw;
    db.prepare(
      "UPDATE job_output_stages SET pdf_completed_at=? WHERE job_id=?",
    ).run(new Date(Date.now() - 31 * 86_400_000).toISOString(), jobId);
    const diagnostics = ["", "svg/"].flatMap((prefix) =>
      ["compile.log", "errors.json", "dependencies.json"].map(
        (name) => prefix + name,
      ),
    );
    const checkArchive = async (name: string) => {
      const path = join(f.root, name);
      await f.client.downloadJobArchive(jobId, path);
      const files = await readZipBytes(await readFile(path));
      for (const output of [
        "result.pdf",
        "svg/manifest.json",
        "svg/objects/math-000001.svg",
      ])
        expect(files.get(output)?.length).toBeGreaterThan(0);
      const manifest = JSON.parse(
        files.get("manifest.json")?.toString() ?? "",
      ) as { omitted: unknown[] };
      for (const path of diagnostics) {
        expect(files.has(path)).toBe(false);
        expect(manifest.omitted).toContainEqual({ path, reason: "expired" });
      }
    };
    await checkArchive("before.zip");
    const eligible =
      db.prepare(`SELECT a.id FROM artifacts a JOIN jobs j ON j.id=a.job_id
      WHERE a.id=? AND ${auxiliaryCleanupEligibleSql}`);
    const rows = f.database.artifacts
      .listRecorded(jobId)
      .filter((row) => diagnostics.includes(row.relative_path));
    expect(rows).toHaveLength(diagnostics.length);
    for (const row of rows) {
      expect(
        eligible.get(
          {
            ...artifactAvailabilityParameters(),
            now: new Date().toISOString(),
          },
          row.id,
        ),
      ).toBeDefined();
      await rm(artifactStoragePath(f.storage, row));
      expect(
        db.prepare("DELETE FROM artifacts WHERE id=?").run(row.id).changes,
      ).toBe(1);
    }
    await checkArchive("after.zip");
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
      name:
        | "get_project_final_version"
        | "update_project_final_version"
        | "get_project_output_retention"
        | "update_project_output_retention",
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
    expect(
      (await call("get_project_output_retention")).structuredContent.result,
    ).toMatchObject({ mode: "final", keptJobs: [] });
    expect(
      (await call("update_project_output_retention", { change: "latest" }))
        .structuredContent.result,
    ).toMatchObject({ mode: "final", plan: { change: "latest" } });
    const hours = await call("update_project_output_retention", {
      change: "hours",
      hours: 48,
    });
    expect(hours.structuredContent.result).toMatchObject({
      hours: { effective: 720, maximum: 720 },
      plan: { change: "hours", proposedHours: 48 },
    });
    const bulk = await call("update_project_output_retention", {
      change: "release-all",
    });
    expect(bulk.structuredContent.result).toMatchObject({
      plan: {
        change: "release-all",
        releaseAll: { count: 0, bytes: 0, expireNow: 0 },
      },
    });
    expect(bulk.content[0]?.text).toContain("expireNow");
    await expect(
      call("update_project_output_retention", { change: "latest" }, [
        "mcp:render",
      ]),
    ).rejects.toMatchObject({ code: "INSUFFICIENT_SCOPE" });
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

it.skipIf(realPipelineImage !== undefined)(
  "keeps successful generations by admission policy and releases only reviewed outputs",
  async () => {
    const { f, actor, projectId, revision, target, renderTrial } =
      await finalVersionFixture();
    const retention = new ProjectOutputRetention(f.database);
    const change = async (input: ProjectRetentionUpdate) => {
      const { plan } = await retention.update(
        actor,
        projectId,
        input,
        f.storage,
      );
      if (!plan) throw new Error("Missing review");
      return retention.update(
        actor,
        projectId,
        { ...input, planHash: plan.planHash },
        f.storage,
      );
    };
    await change({ change: "latest", immediate: true });
    await f.runNext();
    expect(retention.get(actor, projectId).keptJobs).toEqual([]);
    const render = async (key: string) => {
      const { jobId } = await f.client.renderProjectRevision(
        projectId,
        revision.id,
        key,
      );
      await f.runNext();
      return { jobId, revisionId: revision.id };
    };
    const first = await render("retention-success-1");
    expect(retention.get(actor, projectId).keptJobs).toMatchObject([
      { ...first, reason: "latest" },
    ]);
    const partialId = await renderTrial();
    expect(retention.get(actor, projectId).keptJobs).toMatchObject([first]);
    expect(
      f.database.artifacts.getDownloadable(partialId, "result.pdf"),
    ).toBeDefined();
    const second = await render("retention-success-2");
    expect(
      f.database.artifacts.getDownloadable(first.jobId, "result.pdf"),
    ).toBeUndefined();
    expect(retention.get(actor, projectId).keptJobs).toMatchObject([second]);
    await change({ change: "all" });
    const third = await render("retention-success-3");
    const fourth = await render("retention-success-4");
    const kept = retention.get(actor, projectId).keptJobs;
    expect(kept).toHaveLength(3);
    for (const job of [second, third, fourth])
      expect(kept).toContainEqual(expect.objectContaining(job));
    const future = Date.now() + 32 * 86400000;
    expect(
      f.database.artifacts
        .listDownloadable(third.jobId, { now: future })
        .map((a) => a.type),
    ).toEqual(expect.arrayContaining(["pdf", "svg_manifest"]));
    expect(
      f.database.artifacts.getDownloadable(third.jobId, "compile.log", {
        now: future,
      }),
    ).toBeUndefined();
    expect(
      f.database.jobs.markDeleting(third.jobId, new Date().toISOString()),
    ).toBe(0);
    expect(f.database.jobs.deletionProtection(third.jobId)?.code).toBe(
      "OUTPUTS_PROTECTED",
    );
    expect(f.database.artifacts.isFinalJob(third.jobId)).toBe(false);
    const usage = () =>
      f.database.jobs.storageBreakdownForProject(actor.userId, projectId)
        .outputBytes;
    const beforeFinal = usage();
    const selected = await f.client.projectFinalVersion(projectId, {
      expectedSelectionRevision: null,
      target: third,
    });
    const selectedRow = f.database.jobs.get(third.jobId);
    if (!selectedRow) throw new Error("Missing selected Job");
    expect(
      retentionFor(f.database, {
        kind: "job",
        row: selectedRow,
        stages: undefined,
        hours: 24,
      }),
    ).toMatchObject({
      state: "none",
      deadline: null,
      reasons: ["final", "project"],
    });
    expect(usage()).toBe(beforeFinal);
    const bytes = kept.reduce((total, job) => total + job.bytes, 0);
    expect(retention.get(actor, projectId).retainedBytes).toEqual({
      project: bytes,
      user: bytes,
    });
    expect(
      retention
        .get(actor, projectId)
        .keptJobs.filter((job) => job.jobId === third.jobId),
    ).toMatchObject([{ ...third, reason: "all", final: true }]);
    await change({ change: "release", target: third });
    expect(
      f.database.artifacts.getDownloadable(third.jobId, "result.pdf", {
        now: future,
      }),
    ).toBeDefined();
    await f.client.projectFinalVersion(projectId, {
      expectedSelectionRevision: selected.selectionRevision,
      target: null,
    });
    expect(
      f.database.artifacts.getDownloadable(third.jobId, "result.pdf", {
        now: future,
      }),
    ).toBeUndefined();
    const blocked = f.client.deleteProject(projectId);
    await expect(blocked).rejects.toMatchObject({
      code: "PROJECT_HAS_KEPT_OUTPUTS",
    });
    await expect(blocked).rejects.toThrow("release-all");
    await change({ change: "individual" });
    await change({ change: "pin", target });
    const release = { change: "release", target } as const;
    const stale = await retention.update(actor, projectId, release, f.storage);
    await change({ change: "timed" });
    await expect(
      retention.update(
        actor,
        projectId,
        { ...release, planHash: stale.plan?.planHash },
        f.storage,
      ),
    ).rejects.toMatchObject({ code: "RETENTION_CHANGED" });
    const old = new Date(Date.now() - 32 * 86400000).toISOString();
    f.database.raw
      .prepare("UPDATE job_output_stages SET pdf_completed_at=? WHERE job_id=?")
      .run(old, target.jobId);
    expect(
      (await retention.update(actor, projectId, release, f.storage)).plan
        ?.expiresOnRelease,
    ).toBe(true);
    await change(release);
    expect(
      f.database.artifacts.getDownloadable(target.jobId, "result.pdf"),
    ).toBeUndefined();
    await change({ change: "individual" });
    await expect(change({ change: "pin", target })).rejects.toMatchObject({
      code: "FINAL_VERSION_UNAVAILABLE",
    });
    expect(
      f.database.raw
        .prepare(
          `SELECT actor_id FROM audit_logs WHERE action='project.output_retention.updated'
    AND target_id=? AND json_extract(metadata_json,'$.change')='pin'`,
        )
        .get(projectId),
    ).toEqual({ actor_id: actor.id });
    expect(f.database.raw.prepare("PRAGMA foreign_key_check").all()).toEqual(
      [],
    );
  },
  30000,
);

it.skipIf(realPipelineImage !== undefined)(
  "reviews trials made after a final, refuses a new hold and never deletes the final or running Jobs",
  async () => {
    const {
      f,
      db,
      select,
      projectId,
      jobId,
      renderTrial,
      update,
      apply,
      start,
    } = await retentionFixture();
    await f.runNext();
    await f.client.projectFinalVersion(projectId, select);
    await apply({ change: "individual" });
    const trial = await renderTrial();
    const running = start(700);
    const cleanup = { change: "cleanup" } as const;
    const stale = await update(cleanup);
    expect(stale.plan?.cleanup?.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: jobId, reasons: ["final"] }),
        expect.objectContaining({ id: running, reasons: ["job_lease"] }),
        expect.objectContaining({ id: trial, reasons: [] }),
      ]),
    );
    const reviewed = stale.plan?.cleanup?.entries.find(
      (entry) => entry.id === trial,
    );
    expect(reviewed?.currentRetention).toMatchObject({
      state: "timed",
      deadline: reviewed?.currentExpiresAt,
    });
    expect(reviewed?.proposedRetention).toMatchObject({
      origin: "project",
      deadline: reviewed?.proposedExpiresAt,
    });
    const target = { ...select.target, jobId: trial };
    await apply({ change: "pin", target });
    if (!stale.plan) throw new Error("Missing cleanup plan");
    await expect(
      update({ ...cleanup, planHash: stale.plan.planHash }),
    ).rejects.toMatchObject({ code: "RETENTION_CHANGED" });
    expect(
      (await update(cleanup)).plan?.cleanup?.entries.find((e) => e.id === trial)
        ?.reasons,
    ).toContain("separate_hold");
    await apply({ change: "release", target });
    const pdf = db.artifacts.recordedPdf(trial);
    const beforeDownload = await update(cleanup);
    if (!pdf || !beforeDownload.plan)
      throw new Error("Missing trial PDF or plan");
    db.artifacts.createLease({
      id: "trial-transfer",
      jobId: trial,
      artifactId: pdf.id,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await expect(
      update({ ...cleanup, planHash: beforeDownload.plan.planHash }),
    ).rejects.toMatchObject({ code: "RETENTION_CHANGED" });
    expect(
      (await update(cleanup)).plan?.cleanup?.entries.find((e) => e.id === trial)
        ?.reasons,
    ).toContain("download_lease");
    db.artifacts.deleteLease("trial-transfer");
    const { plan } = await update(cleanup);
    expect(plan?.cleanup?.estimatedReleaseBytes).toBeGreaterThan(0);
    if (!plan) throw new Error("Missing cleanup plan");
    const request = { ...cleanup, planHash: plan.planHash };
    const receipt = await update(request);
    expect(receipt.cleanup).toMatchObject({
      changed: 1,
      applied: true,
      freedBytes: 0,
    });
    expect((await update(request)).cleanup).toEqual(receipt.cleanup);
    expect(db.jobs.get(trial)?.deletion_status).toBe("pending");
    expect(db.jobs.get(jobId)?.deletion_status).toBe("retained");
    expect(db.jobs.get(running)?.status).toBe("running");
    expect(
      (await f.client.projectFinalVersion(projectId)).finalVersion?.jobId,
    ).toBe(jobId);
  },
);

async function retentionFixture() {
  const fixture = await finalVersionFixture();
  const { f, jobId, actor, source, projectId, revision } = fixture;
  const db = f.database;
  const original = db.jobs.get(jobId);
  if (!original) throw new Error("Missing initial Job");
  const timestamp = new Date().toISOString();
  // Start Jobs at the same instant and let the test choose publication order.
  const start = (number: number) => {
    const id = `job_${number.toString(16).padStart(32, "0")}`;
    expect(
      db.jobs.insertQueued({
        id,
        userId: actor.userId,
        serviceAccountId: original.service_account_id,
        apiKeyId: original.api_key_id,
        rendererVersion: original.renderer_version,
        sourceId: source.id,
        entrypoint: original.entrypoint,
        projectRevisionId: revision.id,
        timestamp,
        reservedOutputBytes: 0,
      }),
    ).toBe(1);
    db.raw.prepare("UPDATE jobs SET status='running' WHERE id=?").run(id);
    return id;
  };
  const finish = (id: string) => {
    db.artifacts.insert({
      id: `artifact_${id}`,
      job_id: id,
      type: "pdf",
      relative_path: "result.pdf",
      size: 10,
      sha256: "a".repeat(64),
      created_at: timestamp,
    });
    db.raw
      .prepare("UPDATE jobs SET status='succeeded',completed_at=? WHERE id=?")
      .run(timestamp, id);
  };
  const update = async (input: ProjectRetentionUpdate) =>
    projectRetentionSchema.parse(
      await f.client.runAuthoringOperation("update_project_output_retention", {
        projectId,
        ...input,
      }),
    );
  const apply = async (input: ProjectRetentionUpdate) => {
    const { plan } = await update(input);
    if (!plan) throw new Error("Missing plan");
    return update({ ...input, planHash: plan.planHash });
  };
  return { ...fixture, db, start, finish, update, apply };
}

it.skipIf(realPipelineImage !== undefined).each([false, true])(
  "orders latest by admission across overlapping Jobs (immediate=%s)",
  async (immediate) => {
    const { db, start, finish, apply, update, actor, projectId } =
      await retentionFixture();
    await apply({ change: "latest", immediate });
    const older = start(3),
      newer = start(2);
    finish(newer);
    finish(older);
    const retention = new ProjectOutputRetention(db);
    expect(retention.get(actor, projectId).keptJobs).toMatchObject([
      { jobId: newer },
    ]);
    for (const id of [older, newer])
      expect(db.artifacts.getDownloadable(id, "result.pdf")).toBeDefined();
    const future = Date.now() + 32 * 86400000;
    expect(
      db.artifacts.getDownloadable(older, "result.pdf", { now: future }),
    ).toBeUndefined();
    expect(
      db.artifacts.getDownloadable(newer, "result.pdf", { now: future }),
    ).toBeDefined();

    const { plan } = await update({ change: "release-all" });
    expect(plan?.releaseAll).toEqual({ count: 1, bytes: 10, expireNow: 0 });
    db.raw
      .prepare(
        `UPDATE jobs SET deletion_attempts=3,deletion_error='old',
      deletion_next_attempt_at=updated_at WHERE id=?`,
      )
      .run(newer);
    finish(start(1));
    expect(db.jobs.get(newer)).toMatchObject(
      immediate
        ? {
            status: "deleting",
            render_status: "succeeded",
            deletion_status: "pending",
            deletion_attempts: 0,
            deletion_error: null,
            deletion_next_attempt_at: null,
          }
        : { status: "succeeded", deletion_status: "retained" },
    );
    await expect(
      update({ change: "release-all", planHash: plan?.planHash }),
    ).rejects.toMatchObject({ code: "RETENTION_CHANGED" });
  },
);

it
  .skipIf(realPipelineImage !== undefined)
  .each(["release", "release-all"] as const)(
  "does not keep an older Job that finishes after the newest result was released (%s)",
  async (change) => {
    const { db, start, finish, apply, actor, projectId, revision } =
      await retentionFixture();
    await apply({ change: "latest" });
    const older = start(1),
      newer = start(2);
    finish(newer);
    await apply(
      change === "release"
        ? { change, target: { jobId: newer, revisionId: revision.id } }
        : { change },
    );
    finish(older);
    const retention = new ProjectOutputRetention(db);
    expect(retention.get(actor, projectId).keptJobs).toEqual([]);
    // Deleting the newest admissions must not make the next one look older.
    db.raw.prepare("DELETE FROM job_output_policies").run();
    const next = start(3);
    finish(next);
    expect(retention.get(actor, projectId).keptJobs).toMatchObject([
      { jobId: next },
    ]);
  },
);

it.skipIf(realPipelineImage !== undefined)(
  "reviews every separate hold across pages, rejects additions and preserves the final version",
  async () => {
    const {
      f,
      db,
      start,
      finish,
      update,
      apply,
      projectId,
      jobId,
      select,
      target,
    } = await retentionFixture();
    await f.runNext();
    const final = await f.client.projectFinalVersion(projectId, select);
    await apply({ change: "individual" });
    const pinned = await apply({ change: "pin", target });
    const pinnedBytes = pinned.keptJobs[0]?.bytes;
    if (!pinnedBytes) throw new Error("Missing pinned outputs");
    await apply({ change: "all" });
    const first = start(1);
    finish(first);
    for (let i = 2; i <= 50; i++) finish(start(i));
    const expired = new Date(Date.now() - 32 * 86400000).toISOString();
    db.raw
      .prepare("UPDATE job_output_stages SET pdf_completed_at=? WHERE job_id=?")
      .run(expired, jobId);
    db.raw
      .prepare("UPDATE jobs SET completed_at=? WHERE id=?")
      .run(expired, first);
    const preview = await update({ change: "release-all" });
    expect(preview.keptJobs).toHaveLength(50);
    expect(preview.nextCursor).toBeTruthy();
    expect(preview.plan).toMatchObject({
      releaseAll: { count: 51, bytes: 500 + pinnedBytes, expireNow: 1 },
      expiresOnRelease: true,
      target: null,
    });
    finish(start(51));
    await expect(
      update({ change: "release-all", planHash: preview.plan?.planHash }),
    ).rejects.toMatchObject({ code: "RETENTION_CHANGED" });
    const { plan } = await update({ change: "release-all" });
    expect(plan?.releaseAll?.count).toBe(52);
    expect(
      await update({ change: "release-all", planHash: plan?.planHash }),
    ).toMatchObject({
      mode: "all",
      keptJobs: [{ jobId, final: true, reason: "final" }],
      nextCursor: null,
    });
    expect(db.artifacts.getDownloadable(jobId, "result.pdf")).toBeDefined();
    expect(db.artifacts.getDownloadable(first, "result.pdf")).toBeUndefined();
    const audits = db.raw
      .prepare(
        `SELECT metadata_json FROM audit_logs WHERE target_id=?
      AND action='project.output_retention.updated' AND json_extract(metadata_json,'$.change')='release-all'`,
      )
      .all(projectId);
    expect(audits).toHaveLength(1);
    expect(JSON.parse(String(audits[0]?.metadata_json))).toMatchObject({
      planHash: plan?.planHash,
      releaseAll: { count: 52, bytes: 510 + pinnedBytes, expireNow: 1 },
    });
    await f.client.projectFinalVersion(projectId, {
      expectedSelectionRevision: final.selectionRevision,
      target: null,
    });
    await f.client.deleteProject(projectId);
  },
);

it.skipIf(realPipelineImage !== undefined)(
  "caps Project hours at admission and blocks new holds without releasing old ones",
  async () => {
    const {
      db,
      actor,
      f,
      jobId,
      projectId,
      start,
      finish,
      update,
      apply,
      revision,
    } = await retentionFixture();
    const key = "project_artifact_retention_hours";
    const pinning = "allow_project_artifact_pinning";
    const now = new Date().toISOString();
    const read = () => new ProjectOutputRetention(db).get(actor, projectId);
    expect(read().hours).toEqual({
      maximum: 720,
      effective: 720,
      override: null,
      source: "default",
    });
    db.settings.upsert(key, 180, "admin", now);
    const stale = await update({ change: "hours", hours: 100 });
    expect(stale.plan?.proposedHours).toBe(100);
    db.settings.setUserRetention(actor.userId, key, 120);
    await expect(
      update({ change: "hours", hours: 100, planHash: stale.plan?.planHash }),
    ).rejects.toMatchObject({ code: "RETENTION_CHANGED" });
    await expect(update({ change: "hours", hours: 121 })).rejects.toMatchObject(
      { status: 400 },
    );
    expect((await apply({ change: "hours", hours: 100 })).hours).toEqual({
      effective: 100,
      override: 100,
      maximum: 120,
      source: "project",
    });
    await apply({ change: "latest", immediate: true });
    const first = start(301);
    finish(first);
    expect(db.jobs.get(first)?.artifact_retention_hours).toBe(100);
    expect(read().keptJobs[0]?.originalRetention).toMatchObject({
      state: "timed",
      origin: "project",
      reasons: ["project"],
    });
    expect(db.jobs.get(jobId)?.artifact_retention_hours).toBe(720);
    db.settings.upsert(key, 50, "admin", now);
    expect(read().hours).toMatchObject({
      effective: 50,
      override: 100,
      source: "database",
    });
    const second = start(302);
    expect(db.jobs.get(second)?.artifact_retention_hours).toBe(50);
    db.settings.upsert(pinning, 0, "owner", now);
    finish(second);
    expect(read()).toMatchObject({
      pinningAllowed: false,
      keptJobs: [{ jobId: first }],
    });
    expect(db.jobs.get(first)?.status).toBe("succeeded");
    await expect(
      f.client.projectFinalVersion(projectId, {
        expectedSelectionRevision: null,
        target: { revisionId: revision.id, jobId: second },
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(update({ change: "all" })).rejects.toMatchObject({
      status: 403,
    });
    const third = start(303);
    db.settings.delete(pinning);
    finish(third);
    expect(read().keptJobs).toMatchObject([{ jobId: first }]);
    await apply({ change: "individual" });
    db.settings.setUserRetention(actor.userId, pinning, 0);
    await expect(
      update({
        change: "pin",
        target: { revisionId: revision.id, jobId: second },
      }),
    ).rejects.toMatchObject({ status: 403 });
    await apply({ change: "release-all" });
    expect(read().keptJobs).toEqual([]);
    db.settings.delete(key);
    expect((await apply({ change: "inherit" })).hours).toMatchObject({
      effective: 120,
      source: "user",
      override: null,
    });
    db.settings.setUserRetention(actor.userId, key);
    expect(db.jobs.get(start(304))?.artifact_retention_hours).toBe(720);
    expect(db.jobs.get(first)?.artifact_retention_hours).toBe(100);
  },
);

it.skipIf(realPipelineImage !== undefined)(
  "reviews one live Job, rejects stale plans and never revives expired files",
  async () => {
    const { db, start, finish, apply, update, revision, projectId } =
      await retentionFixture();
    await apply({ change: "hours", hours: 72 });
    const jobId = start(401);
    finish(jobId);
    const target = { revisionId: revision.id, jobId };
    const input = { change: "hours", hours: 24, target } as const;
    await expect(update({ ...input, hours: 73 })).rejects.toMatchObject({
      status: 400,
    });
    const preview = await update(input);
    expect(preview.plan?.job).toMatchObject({
      ...target,
      bytes: 10,
      artifactCount: 1,
      currentHours: 72,
      currentRetention: { state: "timed", origin: "project" },
      proposedRetention: { state: "timed", origin: "project" },
      overridden: false,
      expiresNow: false,
      estimatedReleaseBytes: 0,
    });
    expect(db.jobs.get(jobId)?.artifact_retention_hours).toBe(72);
    db.artifacts.createLease({
      id: "active-transfer",
      jobId,
      artifactId: `artifact_${jobId}`,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const downloading = db.jobs.get(jobId);
    if (!downloading) throw new Error("Missing Job");
    expect(
      retentionFor(db, {
        kind: "job",
        row: downloading,
        stages: undefined,
        hours: 24,
      }),
    ).toMatchObject({
      state: "timed",
      deadline: preview.plan?.job?.currentExpiresAt,
      reasons: ["project", "download"],
    });
    await expect(
      update({ ...input, planHash: preview.plan?.planHash }),
    ).rejects.toMatchObject({
      code: "RETENTION_CONFLICT",
    });
    expect(db.jobs.get(jobId)?.artifact_retention_hours).toBe(72);
    db.artifacts.deleteLease("active-transfer");
    db.raw
      .prepare("UPDATE artifacts SET sha256=? WHERE job_id=?")
      .run("b".repeat(64), jobId);
    await expect(
      update({ ...input, planHash: preview.plan?.planHash }),
    ).rejects.toMatchObject({
      code: "RETENTION_CHANGED",
    });
    const confirmed = {
      ...input,
      planHash: (await update(input)).plan?.planHash,
    };
    await update(confirmed);
    expect(db.jobs.get(jobId)?.artifact_retention_hours).toBe(24);
    await expect(update(confirmed)).rejects.toMatchObject({
      code: "RETENTION_CHANGED",
    });
    expect(
      (await update({ change: "inherit", target })).plan?.job?.overridden,
    ).toBe(true);
    await apply({ change: "inherit", target });
    expect(db.jobs.get(jobId)).toMatchObject({
      artifact_retention_hours: 72,
      auxiliary_retention_hours: 24,
      log_retention_hours: 24,
    });
    db.raw
      .prepare("UPDATE jobs SET completed_at=? WHERE id=?")
      .run(new Date(Date.now() - 25 * 3600000).toISOString(), jobId);
    const plan = (await update(input)).plan;
    expect(plan?.job).toMatchObject({
      expiresNow: true,
      estimatedReleaseBytes: 10,
    });
    expect(db.artifacts.getDownloadable(jobId, "result.pdf")).toBeDefined();
    await update({ ...input, planHash: plan?.planHash });
    expect(db.artifacts.getDownloadable(jobId, "result.pdf")).toBeUndefined();
    await expect(update({ change: "inherit", target })).rejects.toMatchObject({
      code: "RETENTION_CONFLICT",
    });
    expect(db.jobs.get(start(402))?.artifact_retention_hours).toBe(72);
    expect(
      db.raw
        .prepare(
          `SELECT 1 FROM audit_logs WHERE target_id=?
    AND json_extract(metadata_json,'$.planHash')=?`,
        )
        .get(projectId, plan?.planHash ?? ""),
    ).toBeDefined();
  },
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
