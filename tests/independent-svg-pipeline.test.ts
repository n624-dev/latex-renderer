import { randomUUID, createHash } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as docker from "../apps/renderer-worker/src/docker.js";
import { recoverStaleLeases } from "../apps/renderer-worker/src/recovery.js";
import {
  downloadJobArtifacts,
  renderSource,
  retrySvgJob,
} from "../packages/client-core/src/index.js";
import {
  pipelineDocument,
  realPipelineImage,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";
const identity = {
  userId: "pipeline_user",
  scopes: ["mcp:render", "mcp:read"] as const,
};
const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
describe(`independent stages with ${realPipelineImage === undefined ? "deterministic boundary (not TeX)" : "real pinned TeX Runtime"}`, () => {
  it.each(["plain", "fixture"])(
    "resolves nested bibliography files with %s BST in both PDF and SVG stages",
    async (style) => {
      const f = await sourcePipelineFixture();
      try {
        const source = await f.renders.createSource(identity, [
          {
            path: "main.tex",
            text: pipelineDocument(
              1,
              `Equation: \\(a^2+b^2=c^2\\). \\cite{fixture,extra}\\bibliographystyle{${style}}\\bibliography{references/refs,references/more/extra}`,
            ),
          },
          {
            path: "references/refs.bib",
            text: "@article{fixture, title={Fixture bibliography}, author={Example, A}, year={2026}}",
          },
          {
            path: "references/more/extra.bib",
            text: "@article{extra, title={Extra bibliography}, year={2026}}",
          },
          ...(style === "fixture"
            ? [
                {
                  path: "styles/fixture.bst",
                  text: String.raw`ENTRY { title } {} {}
FUNCTION {begin.bib} { "\begin{thebibliography}{1}" write$ newline$ }
FUNCTION {article} { "\bibitem{" write$ cite$ write$ "}" write$ title write$ newline$ }
FUNCTION {default.type} { article }
FUNCTION {end.bib} { "\end{thebibliography}" write$ newline$ }
READ
EXECUTE {begin.bib}
ITERATE {call.type$}
EXECUTE {end.bib}
`,
                },
              ]
            : []),
        ]);
        const result = await renderSource(f.client, source.id, {
          outputs: ["pdf", "svg"],
          outputDirectory: join(f.root, "bibliography-result"),
          pollTimeoutMs: 120000,
          sleep: f.runNext,
        });
        const diagnostic =
          result.job.status === "succeeded"
            ? undefined
            : JSON.stringify(result.job.stages) +
              "\n" +
              (result.artifacts.log === undefined
                ? "No compile log was published"
                : (await readFile(result.artifacts.log, "utf8")).slice(-12000));
        expect(result.job.stages, diagnostic).toMatchObject({
          pdf: { status: "succeeded" },
          svg: { status: "succeeded" },
        });
        expect(result.artifacts.pdf).toBeDefined();
        expect(result.artifacts.svg.length).toBeGreaterThan(1);
      } finally {
        await f.close();
      }
    },
  );
  it("publishes separate verified PDF/SVG generations through the public API and packaged-client core", async () => {
    const f = await sourcePipelineFixture();
    try {
      const source = await f.renders.createSource(identity, [
        {
          path: "main.tex",
          text: pipelineDocument(1, "Equation: \\(a^2+b^2=c^2\\). "),
        },
      ]);
      const result = await renderSource(f.client, source.id, {
        outputs: ["pdf", "svg"],
        outputDirectory: join(f.root, "staged-results"),
        pollTimeoutMs: 120000,
        sleep: f.runNext,
      });
      expect(result.job.status).toBe("succeeded");
      expect(result.job.stages).toMatchObject({
        pdf: { status: "succeeded" },
        svg: { status: "succeeded", attempt: 1 },
      });
      expect(result.artifacts.pdf).toBeDefined();
      expect(result.artifacts.svg.length).toBeGreaterThan(1);
      const bytes = await readFile(result.artifacts.pdf as string);
      expect(digest(bytes)).toBe(result.job.stages?.pdf.sha256);
      const manifest = JSON.parse(
        await readFile(
          join(result.outputDirectory, "svg/manifest.json"),
          "utf8",
        ),
      ) as {
        document: {
          pdfSha256: string;
          sourceSha256: string;
          entrypoint: string;
          attempt: number;
        };
      };
      expect(manifest.document).toMatchObject({
        pdfSha256: digest(bytes),
        sourceSha256: source.sha256,
        entrypoint: "main.tex",
        attempt: 1,
      });
      expect(result.artifacts.svgDiagnostics).toHaveLength(3);
    } finally {
      await f.close();
    }
  });
  it("succeeds with an empty SVG set when the document has nothing to export", async () => {
    const f = await sourcePipelineFixture();
    try {
      const source = await f.renders.createSource(identity, [
        {
          path: "main.tex",
          text: `% pipeline-svg: none\n${pipelineDocument()}`,
        },
      ]);
      const result = await renderSource(f.client, source.id, {
        outputs: ["pdf", "svg"],
        outputDirectory: join(f.root, "empty-svg-results"),
        pollTimeoutMs: 120000,
        sleep: f.runNext,
      });
      expect(result.job).toMatchObject({
        status: "succeeded",
        stages: { pdf: { status: "succeeded" }, svg: { status: "succeeded" } },
      });
      const path = join(result.outputDirectory, "svg/manifest.json");
      expect(result.artifacts.svg).toEqual([path]);
      expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({
        schemaVersion: 2,
        objects: [],
      });
    } finally {
      await f.close();
    }
  });
});
describe.skipIf(realPipelineImage !== undefined)(
  "independent PDF/SVG HTTP and Worker pipeline (deterministic, not TeX)",
  () => {
    it.each([false, true])(
      "recovers a canceled validation after a Worker crash (daemon inspection fails: %s)",
      async (inspectionFails) => {
        const f = await sourcePipelineFixture();
        const inspect = vi.spyOn(docker, "runDocker");
        try {
          const job = await f.renders.createRender(identity, {
            inlineSource: pipelineDocument(),
            outputs: ["pdf", "svg"],
          });
          f.failNextSvg(79);
          await f.runNext();
          f.renders.retrySvgRender(identity, job.id, randomUUID());
          const now = new Date().toISOString();
          const claimed = f.database.worker.claimNext(
            f.config.workerId,
            now,
            "2000-01-01T00:00:00.000Z",
          );
          expect(claimed?.id).toBe(job.id);
          f.database.jobs.cancel(job.id, now);
          if (inspectionFails)
            inspect.mockRejectedValue(new Error("Daemon unavailable"));
          else inspect.mockResolvedValue("");
          await recoverStaleLeases(f.database, f.config);
          const recovered = f.database.worker.runtimeState(job.id);
          expect(recovered?.status).toBe("canceled");
          if (inspectionFails)
            expect(recovered?.lease_owner).toContain(":recovery:");
          else expect(recovered?.lease_owner).toBeNull();
          expect(f.renders.job(identity, job.id).stages?.pdf.status).toBe(
            "succeeded",
          );
          if (inspectionFails) {
            expect(() =>
              f.renders.retrySvgRender(identity, job.id, randomUUID()),
            ).toThrow();
            inspect.mockResolvedValue("");
            await new Promise((resolve) => setTimeout(resolve, 5));
            await recoverStaleLeases(f.database, f.config);
          }
          f.renders.retrySvgRender(identity, job.id, randomUUID());
          await f.runNext();
          expect(f.renders.job(identity, job.id).status).toBe("succeeded");
        } finally {
          inspect.mockRestore();
          await f.close();
        }
      },
    );
    it.each(["pdf", "svg", "svg-retry"] as const)(
      "releases a canceled validation lease before %s starts",
      async (mode) => {
        const f = await sourcePipelineFixture();
        try {
          const job = await f.renders.createRender(identity, {
            inlineSource: pipelineDocument(),
            outputs: mode === "pdf" ? ["pdf"] : ["pdf", "svg"],
          });
          if (mode === "svg-retry") {
            f.failNextSvg(79);
            await f.runNext();
            f.renders.retrySvgRender(identity, job.id, randomUUID());
          }
          const transition = f.database.worker.transitionOwned.bind(
            f.database.worker,
          );
          const spy = vi
            .spyOn(f.database.worker, "transitionOwned")
            .mockImplementation((...args) => {
              if (args[3].includes("validating") && args[4] === "running")
                f.database.jobs.cancel(job.id, new Date().toISOString());
              return transition(...args);
            });
          const previousContainers = vi.mocked(docker.spawnRenderer).mock.calls
            .length;
          await f.runNext();
          expect(vi.mocked(docker.spawnRenderer).mock.calls.length).toBe(
            previousContainers,
          );
          expect(f.database.worker.runtimeState(job.id)).toMatchObject({
            status: "canceled",
            lease_owner: null,
          });
          expect(f.database.jobs.get(job.id)?.completed_at).not.toBeNull();
          spy.mockRestore();
          if (mode === "svg-retry") {
            f.renders.retrySvgRender(identity, job.id, randomUUID());
            await f.runNext();
            expect(f.renders.job(identity, job.id).status).toBe("succeeded");
          }
        } finally {
          await f.close();
        }
      },
    );
    it("defers uncertain SVG container cleanup without hiding PDF or deleting the live attempt", async () => {
      const f = await sourcePipelineFixture();
      const stop = vi.mocked(docker.dockerStopVerified),
        original = stop.getMockImplementation();
      if (original === undefined)
        throw new Error("Missing deterministic stop boundary");
      try {
        const job = await f.renders.createRender(identity, {
          inlineSource: pipelineDocument(),
          outputs: ["pdf", "svg"],
        });
        f.failNextSvg(79);
        stop.mockRejectedValue(new Error("Daemon state unavailable"));
        await expect(f.runNext()).rejects.toBeInstanceOf(
          docker.RendererCleanupDeferred,
        );
        expect(f.renders.job(identity, job.id)).toMatchObject({
          status: "running",
          stages: { pdf: { status: "succeeded" }, svg: { status: "running" } },
        });
        expect(
          (await f.renders.artifact(identity, job.id, "result.pdf")).bytes
            .byteLength,
        ).toBeGreaterThan(0);
        expect(
          (
            await stat(join(f.storage, "jobs", job.id, "attempts", "1"))
          ).isDirectory(),
        ).toBe(true);
      } finally {
        stop.mockImplementation(original);
        await f.close();
      }
    });
    it("resumes the original attempt after a lost SVG lease without counting the PDF as waiting time", async () => {
      const f = await sourcePipelineFixture();
      const inspect = vi.spyOn(docker, "runDocker").mockResolvedValue("");
      try {
        const job = await f.renders.createRender(identity, {
          inlineSource: pipelineDocument(),
          outputs: ["pdf", "svg"],
        });
        f.failNextSvg(79);
        vi.mocked(docker.dockerStopVerified).mockRejectedValueOnce(
          new Error("Uncertain cleanup"),
        );
        await expect(f.runNext()).rejects.toBeInstanceOf(
          docker.RendererCleanupDeferred,
        );
        const start = f.database.jobs.get(job.id)?.started_at;
        const pdf = f.database.outputStages.checkpoint(
          job.id,
        )?.pdf_completed_at;
        expect(start).toBeTruthy();
        expect(pdf && start && start <= pdf).toBe(true);
        f.database.raw
          .prepare("UPDATE jobs SET lease_expires_at=? WHERE id=?")
          .run("2000-01-01T00:00:00.000Z", job.id);
        // A new process can see an empty Job-label inventory while the
        // disk helper still owns the original lease's exact container name.
        const replacement = {
          ...f.config,
          workerId: "replacement",
          outputDisk: { blocks: 5, inodes: 8 },
        };
        const verify = vi.mocked(docker.dockerStopVerified);
        verify.mockRejectedValueOnce(new Error("helper still present"));
        await recoverStaleLeases(f.database, replacement);
        expect(verify).toHaveBeenLastCalledWith(
          docker.rendererContainerName(job.id, 1),
          true,
        );
        expect(
          f.database.worker.claimNext(
            "other",
            new Date().toISOString(),
            "2099-01-01T00:00:00.000Z",
          ),
        ).toBeUndefined();
        expect(f.database.jobs.get(job.id)).toMatchObject({
          status: "running",
          lease_generation: 2,
          started_at: start,
        });
        verify.mockResolvedValueOnce(undefined);
        await recoverStaleLeases(f.database, replacement);
        expect(verify).toHaveBeenLastCalledWith(
          docker.rendererContainerName(job.id, 1),
          true,
        );
        expect(f.database.jobs.get(job.id)).toMatchObject({
          status: "queued",
          started_at: start,
        });
        await f.runNext();
        expect(f.database.jobs.get(job.id)).toMatchObject({
          status: "succeeded",
          started_at: start,
        });
        expect(
          f.database.outputStages.checkpoint(job.id)?.pdf_completed_at,
        ).toBe(pdf);
        expect(f.database.jobs.stageObservations(job.id)).toMatchObject([
          { stage: "pdf", queueWaitMs: expect.any(Number) as unknown },
          { stage: "svg", queueWaitMs: expect.any(Number) as unknown },
        ]);
        expect(
          vi
            .mocked(docker.spawnRenderer)
            .mock.calls.map((call) => call[7]?.mode),
        ).toEqual(["pdf", "svg", "svg"]);
      } finally {
        inspect.mockRestore();
        await f.close();
      }
    });
    it("never starts the PDF compiler again across repeated failed SVG retries", async () => {
      const f = await sourcePipelineFixture();
      try {
        const job = await f.renders.createRender(identity, {
          inlineSource: pipelineDocument(),
          outputs: ["pdf", "svg"],
        });
        f.failNextSvg(79);
        await f.runNext();
        const first = f.database.outputStages.checkpoint(job.id),
          pdf = await f.renders.artifact(identity, job.id, "result.pdf");
        f.renders.retrySvgRender(identity, job.id, randomUUID());
        expect(f.database.jobs.get(job.id)?.started_at).toBeNull();
        f.failNextSvg(84);
        await f.runNext();
        const retried = f.database.jobs.get(job.id);
        expect(
          retried?.started_at &&
            retried.queued_at &&
            retried.started_at >= retried.queued_at,
        ).toBe(true);
        expect(f.renders.job(identity, job.id)).toMatchObject({
          status: "failed",
          stages: {
            pdf: { status: "succeeded" },
            svg: {
              status: "failed",
              attempt: 2,
              errorCode: "SVG_MEMORY_LIMIT",
            },
          },
        });
        f.renders.retrySvgRender(identity, job.id, randomUUID());
        await f.runNext();
        expect(f.renders.job(identity, job.id).status).toBe("succeeded");
        expect(
          vi
            .mocked(docker.spawnRenderer)
            .mock.calls.map((call) => call[7]?.mode),
        ).toEqual(["pdf", "svg", "svg", "svg"]);
        expect(f.database.outputStages.checkpoint(job.id)).toMatchObject({
          pdf_generation: first?.pdf_generation,
          pdf_completed_at: first?.pdf_completed_at,
          pdf_sha256: digest(pdf.bytes),
        });
        expect(
          (await f.renders.artifact(identity, job.id, "result.pdf")).bytes,
        ).toEqual(pdf.bytes);
      } finally {
        await f.close();
      }
    });
    it("preserves PDF when SVG is canceled and fences a superseded Worker", async () => {
      for (const loseLease of [false, true]) {
        const f = await sourcePipelineFixture();
        try {
          const job = await f.renders.createRender(identity, {
            inlineSource: pipelineDocument(),
            outputs: ["pdf", "svg"],
          });
          const started = f.holdSvgRenderer(),
            running = f.runNext();
          await started;
          const pdf = await f.renders.artifact(identity, job.id, "result.pdf");
          if (loseLease)
            f.database.raw
              .prepare(
                "UPDATE jobs SET lease_owner='replacement',lease_generation=lease_generation+1 WHERE id=?",
              )
              .run(job.id);
          else
            f.renders.cancel(
              { ...identity, scopes: ["mcp:render", "mcp:read", "mcp:cancel"] },
              job.id,
            );
          await running;
          expect(
            (await f.renders.artifact(identity, job.id, "result.pdf")).bytes,
          ).toEqual(pdf.bytes);
          const state = f.renders.job(identity, job.id);
          expect(state.stages?.pdf.status).toBe("succeeded");
          expect(state.artifacts.some((a) => a.type === "svg")).toBe(false);
          if (!loseLease) {
            expect(state).toMatchObject({
              status: "canceled",
              stages: { svg: { status: "canceled" } },
            });
            const manifest = await f.renders.renderManifest(identity, job.id);
            expect(manifest).toMatchObject({
              status: "canceled",
              canonicalPdf: { sha256: digest(pdf.bytes), downloadable: true },
              svgAssociation: null,
              production: {
                missingStages: ["svg"],
                regeneration: "not_checked",
              },
            });
          }
        } finally {
          await f.close();
        }
      }
    });
    it.each(["pdf", "source", "runtime"] as const)(
      "rejects a changed %s on SVG-only retry without overwriting the original PDF",
      async (changed) => {
        const f = await sourcePipelineFixture();
        try {
          const job = await f.renders.createRender(identity, {
            inlineSource: pipelineDocument(),
            outputs: ["pdf", "svg"],
          });
          f.failNextSvg(79);
          await f.runNext();
          const state = f.database.outputStages.checkpoint(job.id);
          expect(state).toBeDefined();
          if (!state) throw new Error("Missing PDF checkpoint");
          const path = join(
              f.storage,
              "jobs",
              job.id,
              "outputs",
              String(state.pdf_generation),
              "result.pdf",
            ),
            original = await readFile(path);
          f.renders.retrySvgRender(identity, job.id, randomUUID());
          if (changed === "pdf") await writeFile(path, "%PDF-changed\n");
          if (changed === "source") {
            const row = f.database.jobs.get(job.id);
            if (!row?.source_id) throw new Error("Missing Source");
            const source = f.database.sources.get(row.source_id);
            if (!source) throw new Error("Missing Source");
            await writeFile(
              join(f.storage, source.storage_key),
              "modified zip",
            );
          }
          if (changed === "runtime")
            f.config.image = `sha256:${"a".repeat(64)}`;
          await f.runNext();
          expect(f.renders.job(identity, job.id).status).toBe("failed");
          expect(f.renders.job(identity, job.id).stages?.pdf).toMatchObject({
            status: "succeeded",
            sha256: digest(original),
          });
          expect(await readFile(path)).toEqual(
            changed === "pdf" ? Buffer.from("%PDF-changed\n") : original,
          );
          if (changed === "runtime")
            expect(f.renders.job(identity, job.id).errorCode).toBe(
              "SVG_RUNTIME_CHANGED",
            );
        } finally {
          await f.close();
        }
      },
    );
    it("returns early for jobs download --pdf-only while SVG is running", async () => {
      const f = await sourcePipelineFixture();
      try {
        const source = await f.renders.createSource(identity, [
          { path: "main.tex", text: pipelineDocument() },
        ]);
        const ticket = await f.client.createSourceJob(
          source.id,
          "main.tex",
          randomUUID(),
          ["pdf", "svg"],
        );
        const started = f.holdSvgRenderer(),
          running = f.runNext();
        await started;
        const downloaded = await downloadJobArtifacts(
          f.client,
          ticket.jobId,
          join(f.root, "early-pdf"),
          { pdfOnly: true, pollTimeoutMs: 2000 },
        );
        expect(downloaded.job.status).toBe("running");
        expect(downloaded.artifacts.pdf).toBeDefined();
        expect(downloaded.artifacts.svg).toEqual([]);
        await f.releaseRenderer();
        await running;
      } finally {
        await f.close();
      }
    });
    it("authenticates and deduplicates SVG retries through the existing public ticket route", async () => {
      const key = randomUUID(),
        statuses: number[] = [];
      const f = await sourcePipelineFixture(
        {},
        {
          dropGatewayReply(request, status) {
            if (
              request.headers.get("Idempotency-Key") !== key ||
              status === 404
            )
              return false;
            statuses.push(status);
            return statuses.length === 1;
          },
        },
      );
      try {
        const source = await f.renders.createSource(identity, [
          { path: "main.tex", text: pipelineDocument() },
        ]);
        const ticket = await f.client.createSourceJob(
          source.id,
          "main.tex",
          randomUUID(),
          ["pdf", "svg"],
        );
        f.failNextSvg(79);
        await f.runNext();
        const initial = await f.client.job(ticket.jobId, ticket.jobTicket);
        await expect(
          f.outsider.retrySvgJob(ticket.jobId, key),
        ).rejects.toMatchObject({ code: "JOB_NOT_FOUND" });
        const retry = () =>
          retrySvgJob(f.client, ticket.jobId, join(f.root, "svg-retry"), {
            idempotencyKey: key,
            sleep: f.runNext,
          });
        await expect(retry()).rejects.toMatchObject({
          code: "RENDER_ADMISSION_UNCERTAIN",
          details: {
            admissionUncertain: true,
            idempotencyKey: key,
            retryOfJobId: ticket.jobId,
          },
        });
        const { job: completed } = await retry();
        expect(completed.id).toBe(ticket.jobId);
        expect(completed.status).toBe("succeeded");
        expect(completed.stages?.svg.attempt).toBe(2);
        expect(completed.stages?.pdf.sha256).toBe(initial.stages?.pdf.sha256);
        expect(statuses).toEqual([202, 200]);
      } finally {
        await f.close();
      }
    });
    it("exposes the immutable PDF while SVG is still running", async () => {
      const f = await sourcePipelineFixture();
      try {
        const job = await f.renders.createRender(identity, {
          inlineSource: pipelineDocument(),
          outputs: ["pdf", "svg"],
        });
        const started = f.holdSvgRenderer(),
          running = f.runNext();
        await started;
        const state = f.renders.job(identity, job.id);
        expect(state.status).toBe("running");
        expect(state.stages).toMatchObject({
          pdf: { status: "succeeded" },
          svg: { status: "running" },
        });
        const bytes = await f.renders.artifact(identity, job.id, "result.pdf");
        expect(digest(bytes.bytes)).toBe(state.stages?.pdf.sha256);
        expect(state.previewAvailable).toBe(true);
        const first = f.database.jobs.get(job.id);
        const waiting = await f.renders.createRender(identity, {
          inlineSource: pipelineDocument(),
        });
        expect(f.database.worker.nextQueued()?.id).toBe(waiting.id);
        expect(first?.lease_generation).toBe(1);
        expect(
          first?.started_at &&
            first.started_at <= (state.stages?.pdf.completedAt ?? ""),
        ).toBe(true);
        await f.releaseRenderer();
        await running;
        expect(f.database.jobs.get(job.id)).toMatchObject({
          started_at: first?.started_at,
          lease_generation: 1,
        });
        expect(f.database.worker.nextQueued()?.id).toBe(waiting.id);
        expect(f.renders.job(identity, job.id)).toMatchObject({
          status: "succeeded",
          stages: {
            pdf: { status: "succeeded" },
            svg: { status: "succeeded" },
          },
        });
      } finally {
        await f.close();
      }
    });
    it.each([79, 83, 84])(
      "keeps PDF after SVG exit %s and retries only SVG without changing its hash",
      async (code) => {
        const f = await sourcePipelineFixture();
        try {
          const job = await f.renders.createRender(identity, {
            inlineSource: pipelineDocument(),
            outputs: ["pdf", "svg"],
          });
          f.failNextSvg(code);
          await f.runNext();
          const first = f.renders.job(identity, job.id),
            checkpoint = f.database.outputStages.checkpoint(job.id);
          expect(first.stages?.pdf.status).toBe("succeeded");
          expect(first.stages?.svg.status).toBe(
            code === 83 ? "timeout" : "failed",
          );
          const pdf = await f.renders.artifact(identity, job.id, "result.pdf");
          const key = randomUUID();
          f.renders.retrySvgRender(identity, job.id, key);
          f.renders.retrySvgRender(identity, job.id, key);
          expect(f.renders.job(identity, job.id).stages?.svg.attempt).toBe(2);
          expect(
            f.renders
              .job(identity, job.id)
              .artifacts.some((a) => a.relativePath === "svg/compile.log"),
          ).toBe(false);
          await f.runNext();
          const result = f.renders.job(identity, job.id);
          expect(result).toMatchObject({
            status: "succeeded",
            stages: {
              pdf: { status: "succeeded", sha256: digest(pdf.bytes) },
              svg: { status: "succeeded", attempt: 2 },
            },
          });
          expect(
            f.database.outputStages.checkpoint(job.id)?.pdf_generation,
          ).toBe(checkpoint?.pdf_generation);
          expect(
            (await f.renders.artifact(identity, job.id, "result.pdf")).bytes,
          ).toEqual(pdf.bytes);
          const manifest = JSON.parse(
            (
              await f.renders.artifact(identity, job.id, "svg/manifest.json")
            ).bytes.toString(),
          ) as { document: { pdfSha256: string } };
          expect(manifest.document.pdfSha256).toBe(digest(pdf.bytes));
          expect(
            await readFile(
              join(
                f.storage,
                "jobs",
                job.id,
                "outputs",
                String(checkpoint?.pdf_generation),
                "result.pdf",
              ),
            ),
          ).toEqual(pdf.bytes);
        } finally {
          await f.close();
        }
      },
    );
  },
);
