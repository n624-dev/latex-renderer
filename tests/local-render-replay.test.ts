import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AppError } from "@latex-renderer/shared";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createLatexRendererMcpServer } from "../apps/mcp-server/src/server.js";
import {
  createProjectArchive,
  hashFile,
  renderProject,
} from "../packages/client-core/src/index.js";
import { createMcpOperations } from "../packages/mcp-core/src/index.js";
import {
  pipelineDocument,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

describe("local project render replay", () => {
  it.each(["directory", "ZIP"])(
    "recovers the accepted %s render when identical source reservations overlap",
    async (kind) => {
      const idempotencyKey = randomUUID(),
        statuses: number[] = [];
      const f = await sourcePipelineFixture(
        {},
        {
          dropGatewayReply(request, status) {
            if (new URL(request.url).pathname !== "/api/v1/render-tickets")
              return false;
            statuses.push(status);
            return statuses.length === 1;
          },
        },
      );
      try {
        const directory = join(f.root, "project"),
          zip = join(f.root, "project.zip");
        await mkdir(directory, { mode: 0o700 });
        await writeFile(join(directory, "main.tex"), pipelineDocument());
        if (kind === "ZIP") await createProjectArchive(directory, zip);

        const upload = f.client.uploadSource.bind(f.client);
        let overlappingSourceId: string | undefined;
        const uploadSpy = vi
          .spyOn(f.client, "uploadSource")
          .mockImplementationOnce(async (ticket, path, size, options) => {
            const digest = await hashFile(path);
            const sameSubmission = await f.client.createSource(
              size,
              digest,
              idempotencyKey,
              { forRender: true },
            );
            const overlapping = await f.client.createSource(
              size,
              digest,
              randomUUID(),
            );
            expect(sameSubmission).toMatchObject({
              sourceId: ticket.sourceId,
              uploadRequired: true,
            });
            expect(overlapping.uploadRequired).toBe(true);
            expect(overlapping.sourceId).not.toBe(ticket.sourceId);
            overlappingSourceId = overlapping.sourceId;
            await upload(ticket, path, size, options);
            await upload(overlapping, path, size, options);
          });
        const submit = (path = kind === "ZIP" ? zip : directory) =>
          renderProject(f.client, path, {
            idempotencyKey,
            outputDirectory: join(f.root, "output"),
            sleep: f.runNext,
          });
        const error = await submit().catch((cause: unknown) => cause);
        const jobs = f.database.raw.prepare("SELECT id,source_id FROM jobs");
        const accepted = jobs.get();
        expect(accepted?.id).toMatch(/^job_/);
        expect(accepted?.source_id).toMatch(/^source_/);
        expect(accepted?.source_id).not.toBe(overlappingSourceId);
        expect(error).toBeInstanceOf(AppError);
        expect(error).toMatchObject({
          code: "RENDER_ADMISSION_UNCERTAIN",
          message: "The server did not return a Job admission reply.",
          status: 503,
          details: {
            admissionUncertain: true,
            idempotencyKey,
            sourceId: accepted?.source_id,
          },
        });

        // The competing source is newer, and the original reservation's key
        // has expired while the accepted job's key is still active.
        f.database.raw
          .prepare(
            "UPDATE sources SET created_at='2000-01-01T00:00:00.000Z' WHERE id=?",
          )
          .run(String(accepted?.source_id));
        f.database.raw
          .prepare(
            "UPDATE idempotency_records SET expires_at='2000-01-01T00:00:00.000Z' WHERE operation='source.create_for_render'",
          )
          .run();
        await expect(submit()).resolves.toMatchObject({
          job: { id: accepted?.id, status: "succeeded" },
          source: { sourceId: accepted?.source_id, uploadRequired: false },
        });
        expect(uploadSpy).toHaveBeenCalledTimes(1);
        expect(statuses).toEqual([201, 200]);
        expect(jobs.all()).toEqual([accepted]);

        await writeFile(
          join(directory, "main.tex"),
          pipelineDocument(1, "Changed"),
        );
        if (kind === "ZIP") {
          const changedZip = join(f.root, "changed.zip");
          await createProjectArchive(directory, changedZip);
          await expect(submit(changedZip)).rejects.toMatchObject({
            code: "IDEMPOTENCY_CONFLICT",
          });
        } else {
          await expect(submit()).rejects.toMatchObject({
            code: "IDEMPOTENCY_CONFLICT",
          });
        }
        expect(jobs.all()).toEqual([accepted]);
      } finally {
        await f.close();
      }
    },
  );
});

describe("local MCP render replay", () => {
  it.each(["create_render_job", "render_project_revision", "render_project"])(
    "recovers the original %s Job when the POST reply is lost",
    async (name) => {
      const idempotencyKey = "mcp-lost-render-reply";
      const statuses: number[] = [];
      const f = await sourcePipelineFixture(
        {},
        {
          dropGatewayReply(request, status) {
            if (
              new URL(request.url).pathname.endsWith("/source-tickets") ||
              request.headers.get("Idempotency-Key") !== idempotencyKey
            )
              return false;
            statuses.push(status);
            return statuses.length === 1;
          },
        },
      );
      try {
        const directory = join(f.root, "project");
        await mkdir(directory, { mode: 0o700 });
        await writeFile(join(directory, "main.tex"), pipelineDocument());
        const server = createLatexRendererMcpServer(
          createMcpOperations({
            allowedRoots: [f.root],
            clientFactory: () => Promise.resolve(f.client),
          }),
          "0.2.0-test",
        );
        const request = await connect(server);
        onTestFinished(() => server.close());

        let input: Record<string, string> = { directory };
        if (name !== "render_project") {
          const source = await f.renders.createSource(
            { userId: "pipeline_user", scopes: ["mcp:render"] },
            [{ path: "main.tex", text: pipelineDocument() }],
          );
          input = { sourceId: source.id };
          if (name === "render_project_revision") {
            const project = await f.client.createProject("MCP replay");
            const revision = await f.client.attachProjectRevision({
              projectId: project.id,
              sourceId: source.id,
              entrypoint: "main.tex",
              displayName: "Replay",
              originalFilename: "replay.zip",
            });
            input = { projectId: project.id, revisionId: revision.id };
          }
        }
        const submit = (key?: string) =>
          request("tools/call", {
            name,
            arguments: { ...input, idempotencyKey: key },
          });
        expect(await submit(idempotencyKey)).toMatchObject({
          isError: true,
          structuredContent: { success: false, operation: name },
        });
        const jobs = f.database.raw.prepare("SELECT id FROM jobs");
        const accepted = jobs.get();
        expect(accepted?.id).toMatch(/^job_/);
        if (name === "render_project") await f.runNext();
        const replay = await submit(idempotencyKey);
        expect(replay, JSON.stringify(replay)).toMatchObject({
          structuredContent: {
            success: true,
            operation: name,
            result: { job: accepted },
          },
        });
        expect(statuses).toEqual([201, 200]);
        expect(jobs.all()).toEqual([accepted]);
        if (name !== "render_project") {
          const fresh = await submit();
          expect(fresh).toMatchObject({ structuredContent: { success: true } });
          expect(fresh).not.toMatchObject({
            structuredContent: { result: { job: accepted } },
          });
          expect(jobs.all()).toHaveLength(2);
        }
      } finally {
        await f.close();
      }
    },
  );
});

async function connect(
  server: ReturnType<typeof createLatexRendererMcpServer>,
) {
  let nextId = 0;
  const pending = new Map<
      number,
      {
        resolve: (value: unknown) => void;
        reject: (error: Error) => void;
      }
    >(),
    transport: Parameters<typeof server.connect>[0] = {
      start: () => Promise.resolve(),
      close: () => {
        transport.onclose?.();
        return Promise.resolve();
      },
      send: (message) => {
        if ("id" in message && typeof message.id === "number") {
          const response = pending.get(message.id);
          pending.delete(message.id);
          if ("result" in message) response?.resolve(message.result);
          if ("error" in message)
            response?.reject(new Error(message.error.message));
        }
        return Promise.resolve();
      },
    };
  const request = (method: string, params: Record<string, unknown>) =>
    new Promise<unknown>((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      transport.onmessage?.({ jsonrpc: "2.0", id, method, params });
    });
  await server.connect(transport);
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "vitest", version: "1.0.0" },
  });
  transport.onmessage?.({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  return request;
}
