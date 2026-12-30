import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, onTestFinished } from "vitest";
import { pinnedFontIds, revisionFontIds } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { renderFonts } from "../apps/renderer-worker/src/render-fonts.js";
import { packSwitchVerifier } from "../packages/renderer-core/src/font-pack-evidence.js";
import { packGeneration } from "./fixtures/font-pack-generation.js";
import { quiet, retirementObserver } from "./fixtures/font-retirement.js";
import { day } from "./fixtures/scheduled-font-update.js";
import { defined } from "./helpers/assert-defined.js";
import { fontUpdateWorker } from "./helpers/font-evidence.js";
import {
  realPipelineImage,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

const actor = {
  userId: "pipeline_user",
  scopes: ["mcp:render", "mcp:read", "mcp:delete"],
} as const;
const entrypoint = "main.tex";
const text = String.raw`% pipeline-pages: 1
\documentclass{article}
\usepackage{fontspec}
\setmainfont{A}
\begin{document}Saved manuscript\end{document}`;

async function setup() {
  const f = await sourcePipelineFixture({}, { listenForHttp: false });
  onTestFinished(f.close);
  const { database: db, renders, storage } = f;
  const { start, updates, revision, target } = packGeneration(
    db,
    storage,
    actor.userId,
    true,
  );
  async function activate(version: number, expectedActive: string | null) {
    const bytes = Buffer.from(`offline font ${version}`);
    const op = start(version, [], bytes);
    const id = defined((await op.stage())[0]);
    await updates.switchSelection(
      storage,
      {
        action: "activate",
        id: op.id,
        expectedActive,
        revision: revision(),
      },
      fontUpdateWorker(),
      packSwitchVerifier(op.source),
    );
    return {
      operation: op.id,
      id,
      version: String(version),
      sha256: sha256Hex(bytes),
    };
  }
  const a = await activate(1, null);
  const history = () =>
    updates.history(target).find((row) => row.id === a.operation);
  async function switchToC() {
    const b = await activate(2, a.operation);
    const c = await activate(3, b.operation);
    expect(history()).toMatchObject({ role: "retained", retired: false });
    expect(db.fonts.list(actor.userId).map((row) => row.id)).toEqual([c.id]);
    return c;
  }
  const { retention, advance, directory } = retirementObserver(
    db,
    f.root,
    a.operation,
  );
  async function protectedForGracePeriod() {
    expect(await retention.observe()).toBe(false);
    advance();
    expect(await retention.observe()).toBe(false);
    expect(await retention.retireOffline(quiet)).toBe("blocked");
    expect(history()?.retired).toBe(false);
    expect(sha256Hex(readFileSync(join(storage, "fonts", a.sha256)))).toBe(
      a.sha256,
    );
  }
  const source = await renders.createSource(actor, [
    { path: entrypoint, text },
  ]);
  const input = {
    sourceId: source.id,
    entrypoint,
    engine: "lualatex",
  } as const;
  const pdf = (id: string) => renders.artifact(actor, id, "result.pdf");
  async function publish(jobId: string, font: typeof a) {
    expect(pinnedFontIds(db, jobId)).toEqual([font.id]);
    // The offline renderer emits deterministic bytes. Check the Worker input
    // separately because those bytes cannot identify an embedded typeface.
    expect(await renderFonts(db, storage, jobId)).toMatchObject([
      { sha256: font.sha256 },
    ]);
    await f.runNext();
    expect(db.jobs.get(jobId)?.status).toBe("succeeded");
    const manifest = await renders.renderManifest(actor, jobId, {
      includeFonts: true,
    });
    expect(manifest.fontEvidence?.pinned).toEqual({
      status: "recorded",
      items: [{ id: font.id, version: font.version, name: "A.ttf" }],
    });
    const artifact = await pdf(jobId);
    expect(artifact.bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(sha256Hex(artifact.bytes)).toBe(artifact.sha256);
    return artifact;
  }
  // Advance only the cleanup process's clock. Its normal eligibility checks
  // and history deletion must release the Job pins, including retry links.
  async function cleanup(afterHistory = false) {
    const args = ["deploy/scripts/cleanup.mjs"];
    if (afterHistory) {
      const now = Date.now() + (db.jobs.historyDays() + 1) * day;
      const clock = `import { mock } from "node:test";
        mock.timers.enable({apis: ["Date"], now: ${now}});`;
      args.unshift(
        "--import",
        "data:text/javascript," + encodeURIComponent(clock),
      );
    }
    const { stdout } = await promisify(execFile)(process.execPath, args, {
      env: {
        ...process.env,
        DATABASE_PATH: f.config.databasePath,
        STORAGE_ROOT: storage,
        BACKUP_SOURCE_COORDINATION_DIR: directory,
      },
    });
    expect(JSON.parse(stdout)).toMatchObject({
      event: "cleanup.completed",
      itemFailureCount: 0,
    });
  }
  return {
    ...f,
    db,
    a,
    history,
    switchToC,
    retention,
    advance,
    protectedForGracePeriod,
    input,
    pdf,
    publish,
    cleanup,
  };
}

it.skipIf(realPipelineImage !== undefined)(
  "keeps a one-off Job pin after explicit deletion while its history remains",
  async () => {
    const {
      db,
      renders,
      input,
      a,
      switchToC,
      publish,
      protectedForGracePeriod,
      cleanup,
    } = await setup();
    const job = await renders.createRender(actor, {
      ...input,
      outputs: ["pdf"],
      fontIds: [a.id],
    });
    await publish(job.id, a);
    await switchToC();
    await protectedForGracePeriod();
    renders.delete(actor, job.id);
    await cleanup();
    expect(db.jobs.get(job.id)?.status).toBe("deleted");
    expect(pinnedFontIds(db, job.id)).toEqual([a.id]);
    expect(() => renders.retryRender(actor, job.id)).toThrow(
      expect.objectContaining({ code: "JOB_NOT_FOUND" }),
    );
    await protectedForGracePeriod();
  },
);

it.skipIf(realPipelineImage !== undefined)(
  "preserves the final PDF through a pinned retry and an explicit new render after offline retirement",
  async () => {
    const {
      db,
      renders,
      root,
      storage,
      a,
      history,
      switchToC,
      retention,
      advance,
      protectedForGracePeriod,
      input,
      pdf,
      publish,
      cleanup,
    } = await setup();
    const projectId = renders.createProject(actor, "Manuscript").id;
    const save = (displayName: string, fontIds: string[]) =>
      renders.attachProjectRevision(actor, {
        ...input,
        projectId,
        displayName,
        originalFilename: entrypoint,
        outputs: ["pdf"],
        fontIds,
      }).id;
    const revisionId = save("Original", [a.id]);
    const job = await renders.renderProjectRevision(
      actor,
      projectId,
      revisionId,
    );
    const original = await publish(job.id, a);
    const selected = await renders.updateProjectFinalVersion(actor, projectId, {
      expectedSelectionRevision: null,
      target: { revisionId, jobId: job.id },
    });
    expect(
      selected.finalVersion?.artifacts.find(
        (item) => item.relativePath === "result.pdf",
      ),
    ).toMatchObject({ sha256: original.sha256 });
    const c = await switchToC();
    await protectedForGracePeriod();
    expect((await pdf(job.id)).bytes).toEqual(original.bytes);
    expect(() => renders.delete(actor, job.id)).toThrow(
      expect.objectContaining({ code: "FINAL_VERSION_PROTECTED" }),
    );
    const retry = renders.retryRender(actor, job.id);
    expect(retry).toMatchObject({
      retryOf: job.id,
      projectRevisionId: revisionId,
      fontIds: [a.id],
    });
    await publish(retry.id, a);
    expect(renders.projectFinalVersion(actor, projectId)).toEqual(selected);
    const download = await pdf(job.id);
    expect(download.bytes).toEqual(original.bytes);
    const savedPdf = join(root, "saved.pdf");
    const savedSource = join(root, entrypoint);
    writeFileSync(savedPdf, download.bytes);
    const source = await renders.sourceResource(
      actor,
      { sourceId: input.sourceId, path: entrypoint },
      sha256Hex(text),
      new AbortController().signal,
    );
    expect(source.bytes).toEqual(Buffer.from(text));
    writeFileSync(savedSource, source.bytes);

    await renders.updateProjectFinalVersion(actor, projectId, {
      expectedSelectionRevision: defined(selected.selectionRevision),
      target: null,
    });
    // The latest revision is protected. Save a successor with no inherited selection.
    const successor = save("Unpinned", []);
    expect(revisionFontIds(db, successor)).toEqual([]);
    const plan = () =>
      renders.planRevisionCleanup(actor, projectId, [revisionId]);
    renders.delete(actor, retry.id);
    renders.delete(actor, job.id);
    await cleanup();
    expect(plan().entries[0]?.reasons).toContain("linked_job");
    await cleanup(true);
    expect(db.jobs.get(job.id)).toBeUndefined();
    expect(db.jobs.get(retry.id)).toBeUndefined();
    expect(revisionFontIds(db, revisionId)).toEqual([a.id]);
    await protectedForGracePeriod();
    const removable = plan();
    expect(removable.entries[0]?.reasons).toEqual([]);
    expect(
      (
        await renders.applyRevisionCleanup(
          actor,
          projectId,
          [revisionId],
          removable.planHash,
        )
      ).removed,
    ).toEqual([revisionId]);
    expect(await retention.observe()).toBe(false);
    expect(await retention.retireOffline(quiet)).toBe("blocked");
    advance();
    expect(await retention.retireOffline(quiet)).toBe("retired");
    expect(history()?.retired).toBe(true);
    await cleanup(true);
    expect(existsSync(join(storage, "fonts", a.sha256))).toBe(false);
    expect(() => renders.retryRender(actor, job.id)).toThrow(
      expect.objectContaining({ code: "JOB_NOT_FOUND" }),
    );

    const manuscript = readFileSync(savedSource, "utf8");
    expect(manuscript).toBe(text);
    const fresh = await renders.createSource(actor, [
      { path: entrypoint, text: manuscript },
    ]);
    const render = (id: string) =>
      renders.createRender(actor, {
        ...input,
        sourceId: fresh.id,
        outputs: ["pdf"],
        fontIds: [id],
      });
    await expect(render(a.id)).rejects.toMatchObject({
      code: "FONT_NOT_FOUND",
    });
    const newJob = await render(c.id);
    expect(newJob).toMatchObject({
      sourceId: fresh.id,
      retryOf: null,
      fontIds: [c.id],
    });
    await publish(newJob.id, c);
    expect(sha256Hex(readFileSync(savedPdf))).toBe(original.sha256);
  },
);
