import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AppError } from "@latex-renderer/shared";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { connectLocalMcp } from "./helpers/local-mcp.js";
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
  it.each([
    "malformed admission ID",
    "failed first status read",
    "lost reply to every status read",
  ])(
    "replays an accepted revision after a %s with a create-only credential",
    async (failure) => {
      // One lost reply is recovered by the retry; six exhaust the retry budget.
      let dropStatus =
        failure === "failed first status read"
          ? 1
          : failure === "lost reply to every status read"
            ? 6
            : 0;
      const f = await sourcePipelineFixture(
        {},
        {
          renderScopes: ["render:create"],
          dropGatewayReply(request, status) {
            if (
              dropStatus === 0 ||
              request.method !== "GET" ||
              !/^\/api\/v1\/jobs\/job_[a-f0-9]{32}$/.test(
                new URL(request.url).pathname,
              )
            )
              return false;
            expect(status).toBe(200);
            dropStatus--;
            return true;
          },
        },
      );
      onTestFinished(f.close);
      const source = await f.renders.createSource(
        { userId: "pipeline_user", scopes: ["mcp:render"] },
        [{ path: "main.tex", text: pipelineDocument() }],
      );
      const project = await f.client.createProject("Create-only replay");
      const revision = await f.client.attachProjectRevision({
        projectId: project.id,
        sourceId: source.id,
        entrypoint: "main.tex",
        displayName: "Replay",
        originalFilename: "replay.zip",
      });
      const server = createLatexRendererMcpServer(
        createMcpOperations({
          clientFactory: () => Promise.resolve(f.client),
          statusRetrySleep: () => Promise.resolve(),
        }),
        "0.2.0-test",
      );
      onTestFinished(() => server.close());
      const request = await connectLocalMcp(server);
      const submit = (idempotencyKey?: string) =>
        request("tools/call", {
          name: "render_project_revision",
          arguments: {
            projectId: project.id,
            revisionId: revision.id,
            idempotencyKey,
          },
        });
      const realFetch = globalThis.fetch;
      let corruptAdmission = failure === "malformed admission ID";
      const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (input, options) => {
          const response = await realFetch(input, options);
          const url = new URL(input instanceof Request ? input.url : input);
          if (
            corruptAdmission &&
            url.origin === f.origin &&
            url.pathname.endsWith(`/revisions/${revision.id}/render`)
          ) {
            corruptAdmission = false;
            const body = (await response.json()) as Record<string, unknown>;
            return Response.json(
              { ...body, jobId: "unusable" },
              { status: response.status },
            );
          }
          return response;
        });
      try {
        const jobs = f.database.raw.prepare(
          "SELECT id, reserved_output_bytes FROM jobs",
        );
        if (failure === "failed first status read") {
          // The read-only status request is retried, so one lost reply is
          // recovered without a replay.
          const recovered = await submit();
          const only = jobs.all();
          expect(only).toHaveLength(1);
          expect(dropStatus).toBe(0);
          expect(recovered).toMatchObject({
            structuredContent: {
              success: true,
              result: { job: { id: String(only[0]?.id) } },
            },
          });
          return;
        }
        const result = (await submit()) as {
          structuredContent: { error: { idempotencyKey: string } };
        };
        const key = result.structuredContent.error.idempotencyKey;
        const accepted = jobs.get();
        const jobId = String(accepted?.id);
        expect(jobId).toMatch(/^job_[a-f0-9]{32}$/);
        expect(key).toMatch(/^[a-f0-9-]{36}$/);
        expect(result).toMatchObject({
          isError: true,
          structuredContent: {
            error: {
              idempotencyKey: key,
              projectId: project.id,
              revisionId: revision.id,
              ...(failure === "malformed admission ID"
                ? { code: "INVALID_RESPONSE", admissionUncertain: true }
                : {
                    code: "RENDER_STATUS_UNAVAILABLE",
                    jobId,
                    lastStatus: null,
                  }),
            },
          },
          content: [
            {
              type: "text",
              text: expect.stringContaining(`idempotencyKey ${key}`) as unknown,
            },
          ],
        });
        if (failure === "malformed admission ID")
          expect(result).not.toHaveProperty("structuredContent.error.jobId");
        else expect(dropStatus).toBe(0);
        expect(JSON.stringify(result)).not.toMatch(/unusable|jobTicket/);
        expect(
          await request("tools/call", {
            name: "get_render_status",
            arguments: { jobId },
          }),
        ).toMatchObject({
          isError: true,
          structuredContent: { error: { status: 403 } },
        });
        expect(await submit(key)).toMatchObject({
          structuredContent: { success: true, result: { job: { id: jobId } } },
        });
        expect(jobs.all()).toEqual([accepted]);
      } finally {
        fetch.mockRestore();
      }
    },
  );

  it.each(["create_render_job", "render_project_revision", "render_project"])(
    "recovers the original %s Job when admission or a follow-up read loses its reply",
    async (name) => {
      const idempotencyKey = "mcp-lost-render-reply";
      const statuses: number[] = [];
      let lostReadPath: string | undefined;
      const f = await sourcePipelineFixture(
        {},
        {
          dropGatewayReply(request, status) {
            const { pathname } = new URL(request.url);
            if (request.method === "GET" && pathname === lostReadPath) {
              lostReadPath = undefined;
              expect(status).toBe(200);
              return true;
            }
            if (
              pathname.endsWith("/source-tickets") ||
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
        const request = await connectLocalMcp(server);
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
        const lostPost = await submit(idempotencyKey);
        expect(lostPost).toMatchObject({
          isError: true,
          structuredContent: {
            success: false,
            operation: name,
            error: {
              code: "RENDER_ADMISSION_UNCERTAIN",
              admissionUncertain: true,
              idempotencyKey,
              ...(name === "render_project" ? {} : input),
            },
          },
          content: [
            {
              type: "text",
              text: expect.stringContaining(idempotencyKey) as unknown,
            },
          ],
        });
        const jobs = f.database.raw.prepare(
          "SELECT id, reserved_output_bytes FROM jobs",
        );
        const accepted = jobs.get();
        const jobId = String(accepted?.id);
        expect(jobId).toMatch(/^job_/);
        expect(accepted?.reserved_output_bytes).toBeGreaterThan(0);

        if (name === "render_project") await f.runNext();
        const jobPath = `/api/v1/jobs/${jobId}`;
        lostReadPath =
          name === "render_project"
            ? `${jobPath}/artifacts/result.pdf`
            : jobPath;
        const lostRead = await submit(idempotencyKey);
        expect(lostReadPath).toBeUndefined();
        if (name === "render_project") {
          // Artifact downloads are never retried, so the replay details remain.
          expect(lostRead).toMatchObject({
            isError: true,
            structuredContent: { error: { jobId, lastStatus: "succeeded" } },
            content: [
              {
                type: "text",
                text: expect.stringContaining(
                  `get_render_status with jobId ${jobId}`,
                ) as unknown,
              },
            ],
          });
          expect(lostRead).not.toMatchObject({
            structuredContent: { error: { admissionUncertain: true } },
          });
        } else {
          // A lost status reply is recovered by retrying the read-only request.
          expect(lostRead).toMatchObject({
            structuredContent: {
              success: true,
              result: { job: { id: jobId } },
            },
          });
        }
        expect(JSON.stringify(lostRead)).not.toMatch(
          /jobTicket|\/api\/v1\/jobs/,
        );
        const status = await request("tools/call", {
          name: "get_render_status",
          arguments: { jobId },
        });
        expect(status).toMatchObject({
          structuredContent: { success: true, result: { job: { id: jobId } } },
        });
        const resumed = jobs.get();
        const replay = await submit(idempotencyKey);
        expect(replay, JSON.stringify(replay)).toMatchObject({
          structuredContent: {
            success: true,
            operation: name,
            result: { job: { id: jobId } },
          },
        });
        expect(statuses).toEqual([201, 200, 200]);
        expect(jobs.all()).toEqual([resumed]);
        if (name !== "render_project") {
          const fresh = await submit();
          expect(fresh).toMatchObject({ structuredContent: { success: true } });
          expect(fresh).not.toMatchObject({
            structuredContent: { result: { job: { id: jobId } } },
          });
          expect(jobs.all()).toHaveLength(2);
        }
      } finally {
        await f.close();
      }
    },
  );
});
