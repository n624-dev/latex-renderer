import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { renderEngineSchema } from "../packages/contracts/src/index.js";
import { createMcpOperations } from "../packages/mcp-core/src/index.js";
import * as docker from "../apps/renderer-worker/src/docker.js";
import {
  pipelineDocument,
  realPipelineImage,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

it(
  "keeps the saved engine and reports a retired Runtime across clients and history",
  async () => {
    const f = await sourcePipelineFixture({}, { inProcess: true });
    try {
      const local = createMcpOperations({
        allowedRoots: [f.root],
        clientFactory: () => Promise.resolve(f.client),
      });
      const identity = {
        userId: "pipeline_user",
        scopes: ["mcp:render", "mcp:read"],
      } as const;
      const source = await f.renders.createSource(identity, [
        { path: "main.tex", text: pipelineDocument() },
      ]);
      const { id } = await f.client.createProject("Saved engines");
      const retired = "sha256:" + "1".repeat(64);
      const current = realPipelineImage ?? "sha256:" + "2".repeat(64);
      for (const engine of renderEngineSchema.options) {
        const revision = await f.client.attachProjectRevision({
          projectId: id,
          sourceId: source.id,
          entrypoint: "main.tex",
          displayName: engine,
          originalFilename: "main.tex",
          engine,
        });
        expect(revision.engine).toBe(engine);
        f.config.image = realPipelineImage ?? retired;
        const first = await f.renders.renderProjectRevision(
          identity,
          id,
          revision.id,
        );
        await f.runNext();
        // On image CI, seed history with an absent digest after a real successful
        // run. Never fetch or start a second Runtime for the comparison.
        if (realPipelineImage)
          f.database.raw
            .prepare("UPDATE jobs SET runtime_digest=? WHERE id=?")
            .run(retired, first.id);
        expect(f.renders.job(identity, first.id)).toMatchObject({
          engine,
          runtimeDigest: retired,
          status: "succeeded",
        });
        // Only the current image is available for subsequent Worker invocations.
        f.config.image = current;
        const spawn = vi.mocked(docker.spawnRenderer);
        spawn.mockClear();
        const key = randomUUID();
        const rerun = await local.renderProjectRevision(id, revision.id, key);
        const ticket = await f.client.renderProjectRevision(
          id,
          revision.id,
          key,
        );
        expect(rerun).toMatchObject({
          result: { job: { id: ticket.jobId, engine } },
        });
        await f.runNext();
        expect(
          spawn.mock.calls.map(([config, , , , , , , , selected]) => [
            config.image,
            selected,
          ]),
        ).toEqual([[current, engine]]);
        const result = {
          engine,
          status: "succeeded",
          runtimeDigest: current,
          previousRuntimeDigest: retired,
        };
        expect(
          await f.client.job(ticket.jobId, ticket.jobTicket),
        ).toMatchObject(result);
        expect(await local.getRenderStatus(ticket.jobId)).toMatchObject({
          result: { job: result },
        });
        const history = await f.client.listProjectRevisionJobs(id, revision.id);
        expect(history.items.map((job) => job.engine)).toEqual([
          engine,
          engine,
        ]);
        expect(new Set(history.items.map((job) => job.id))).toEqual(
          new Set([first.id, ticket.jobId]),
        );
      }
      expect(f.database.projects.revisionCount(id)).toBe(5);
    } finally {
      await f.close();
    }
  },
  realPipelineImage ? 360000 : 30000,
);
