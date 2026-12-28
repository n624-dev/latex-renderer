import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  open,
  readdir,
  readlink,
  rm,
  stat,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import yazl from "yazl";
import type { AuthenticatedServiceAccount } from "../packages/auth/src/index.js";
import { RendererDatabase } from "../packages/database/src/index.js";
import { DEFAULT_RESOURCE_LIMITS } from "../packages/shared/src/index.js";
import { TicketService } from "../packages/ticket/src/index.js";
import { withZipIntake } from "../packages/zip-validation/src/index.js";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import { createRendererHttpServer } from "../apps/renderer-api/src/http-server.js";
import { RenderTicketsService } from "../apps/internal-api/src/services/render-tickets.js";
import { SourceTicketsService } from "../apps/internal-api/src/services/source-tickets.js";
import { RemoteRenderService } from "../packages/remote-mcp-core/src/index.js";
import { zipIntakeWorkspaces } from "./fixtures/zip-intake.js";
import { responseContract } from "./helpers/openapi-response.js";

const execFileAsync = promisify(execFile),
  databases: RendererDatabase[] = [],
  roots: string[] = [];
const publicationPhases = [
  "write",
  "file-sync",
  "rename",
  "directory-sync",
  "commit",
] as const;
const uploadCases = (["source", "legacy-job"] as const).flatMap((kind) =>
  publicationPhases.map((phase) => [kind, phase] as const),
);
afterEach(async () => {
  vi.useRealTimers();
  for (const db of databases.splice(0)) db.close();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

describe("immutable shared Sources", () => {
  it("shares per-user intake capacity across HTTP uploads, chunk completion and direct Sources", async () => {
    const { database, actor, tickets, sourceService, storageRoot } =
      await fixture();
    const app = createRendererApp({
      database,
      tickets,
      storageRoot,
      maxUploadBytes: 20 * 1024 * 1024,
      minFreeStorageBytes: 1,
      artifactRetentionHours: 24,
    });
    const remote = new RemoteRenderService(
      database,
      storageRoot,
      "test",
      "https://latex.example.test",
    );
    const identity = { userId: actor.userId, scopes: ["mcp:render"] as const };
    const reserve = async (content: string) => {
      const bytes = await zip([["main.tex", content]]);
      const { value } = await sourceService.create(
        actor,
        {
          size: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
        `parallel-intake-${content}`,
      );
      const upload = async (body: BodyInit, signal?: AbortSignal) => {
        const init: RequestInit & { duplex: "half" } = {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${value.uploadTicket}`,
            "Content-Type": "application/zip",
            "Content-Length": String(bytes.length),
          },
          body,
          duplex: "half",
        };
        if (signal) init.signal = signal;
        return await app.request(
          `/api/v1/sources/${value.sourceId}/content`,
          init,
        );
      };
      return {
        bytes: Uint8Array.from(bytes),
        sourceId: value.sourceId,
        upload,
      };
    };
    const first = await reserve("first"),
      second = await reserve("second"),
      third = await reserve("third");
    const chunkBytes = await zip([["main.tex", "chunked"]]);
    const chunk = await remote.beginSourceUpload(
      identity,
      chunkBytes.length,
      createHash("sha256").update(chunkBytes).digest("hex"),
    );
    await remote.uploadSourceChunk(
      identity,
      chunk.uploadId,
      0,
      chunkBytes.toString("base64"),
    );
    const firstAbort = new AbortController(),
      secondAbort = new AbortController();
    const pending = [
      first.upload(new ReadableStream(), firstAbort.signal),
      second.upload(new ReadableStream(), secondAbort.signal),
    ];
    try {
      await vi.waitFor(() => {
        for (const { sourceId } of [first, second])
          expect(database.sources.get(sourceId)?.status).toBe("uploading");
      });
      const denied = await third.upload(third.bytes);
      expect(denied.status).toBe(503);
      expect(denied.headers.get("Retry-After")).toBe("2");
      await expect(denied.json()).resolves.toMatchObject({
        error: { code: "ZIP_INTAKE_BUSY" },
      });
      expect(database.sources.get(third.sourceId)?.status).toBe("reserved");
      const busy = {
        code: "ZIP_INTAKE_BUSY",
        details: { retryAfterSeconds: 2 },
      };
      await expect(
        remote.finalizeSourceUpload(identity, chunk.uploadId),
      ).rejects.toMatchObject(busy);
      expect(
        database.sources.get(chunk.uploadId)?.upload_lease_owner,
      ).toBeNull();
      await expect(
        remote.createSource(identity, [{ path: "main.tex", text: "direct" }]),
      ).rejects.toMatchObject(busy);
      vi.stubEnv("REMOTE_MCP_FILE_ORIGINS", "https://attachments.example.test");
      try {
        await expect(
          remote.importSourceAttachment(
            identity,
            {
              file: {
                file_id: "fixture",
                download_url: "https://attachments.example.test/source.zip",
              },
            },
            "parallel-intake-attachment",
          ),
        ).rejects.toMatchObject(busy);
      } finally {
        vi.unstubAllEnvs();
      }
    } finally {
      firstAbort.abort();
      secondAbort.abort();
      await Promise.allSettled(pending);
    }
    expect(database.sources.get(first.sourceId)?.status).toBe("reserved");
    expect(database.sources.get(second.sourceId)?.status).toBe("reserved");
    await expect(zipIntakeWorkspaces(storageRoot)).resolves.toEqual([]);
    expect((await third.upload(third.bytes)).status).toBe(204);
    await expect(
      remote.finalizeSourceUpload(identity, chunk.uploadId),
    ).resolves.toMatchObject({ status: "ready" });
    await expect(
      remote.createSource(identity, [{ path: "main.tex", text: "direct" }]),
    ).resolves.toMatchObject({ status: "ready" });
  });

  it("keeps a waiting Source edit's turn for a retry of the same edit only", async () => {
    const { database, storageRoot, actor } = await fixture();
    const remote = new RemoteRenderService(
      database,
      storageRoot,
      "test",
      "https://latex.example.test",
      undefined,
      undefined,
      undefined,
      { ...DEFAULT_RESOURCE_LIMITS, maxExtractedBytes: 513 * 1024 ** 2 },
    );
    const identity = { userId: actor.userId, scopes: ["mcp:render"] as const };
    const source = await remote.createSource(identity, [
      { path: "main.tex", text: "first" },
    ]);
    const edit = (text: string) =>
      remote.updateSourceFile(identity, source.id, { path: "main.tex", text });
    const busy = { code: "ZIP_INTAKE_BUSY" };
    await withZipIntake(
      storageRoot,
      "other-user",
      { bytes: 1, inodes: 1 },
      async () => {
        await expect(edit("second")).rejects.toMatchObject(busy);
      },
    );
    await expect(edit("third")).rejects.toMatchObject(busy);
    await expect(
      remote.createSource(identity, [{ path: "main.tex", text: "direct" }]),
    ).rejects.toMatchObject(busy);
    await expect(edit("second")).resolves.toMatchObject({ status: "ready" });
    await expect(edit("third")).resolves.toMatchObject({ status: "ready" });
  });

  it.each([
    ["ends an upload that stops making progress", 0, 408, 64 * 1024],
    ["accepts a slow upload that keeps making progress", 9, 204, 64 * 1024],
    ["accepts a small file over a slow connection", 8, 204, 1024],
    ["ends a slow upload after its total time", 10, 408, 64 * 1024],
  ] as const)(
    "%s and frees its intake slot",
    async (_name, steps, status, step) => {
      const { database, actor, tickets, sourceService, storageRoot } =
        await fixture();
      const bytes = await zip([
        ["main.tex", "Fixture"],
        ["data.txt", randomBytes((step === 1024 ? 9 : 11) * step)],
      ]);
      const { value } = await sourceService.create(
        actor,
        {
          size: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
        "slow-source-upload",
      );
      const app = createRendererApp({
        database,
        tickets,
        storageRoot,
        maxUploadBytes: 20 * 1024 * 1024,
        minFreeStorageBytes: 1,
        artifactRetentionHours: 24,
      });
      const path = `/api/v1/sources/${value.sourceId}/content`;
      const headers = {
        Authorization: `Bearer ${value.uploadTicket}`,
        "Content-Type": "application/zip",
        "Content-Length": String(bytes.length),
      };
      const directory = join(storageRoot, "sources", value.sourceId);
      const received = async () => {
        const [name] = await readdir(directory);
        return name === undefined
          ? -1
          : (await stat(join(directory, name))).size;
      };
      const server = createRendererHttpServer(app.fetch);
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      const { port } = server.address() as AddressInfo;
      const upload = httpRequest({
        host: "127.0.0.1",
        port,
        path,
        method: "PUT",
        headers,
      });
      const response = once(upload, "response") as Promise<[IncomingMessage]>;
      try {
        upload.flushHeaders();
        await vi.waitFor(async () => expect(await received()).toBe(0));
        let sent = 0;
        for (let index = 0; index < steps; index += 1) {
          upload.write(bytes.subarray(sent, sent + step));
          sent += step;
          await vi.waitFor(async () => expect(await received()).toBe(sent));
          vi.advanceTimersByTime(30_000);
        }
        if (status === 204) upload.end(bytes.subarray(sent));
        else if (steps === 0) vi.advanceTimersByTime(30_000);
        const [reply] = await response;
        expect(reply.statusCode).toBe(status);
        if (status === 408) {
          const body: Buffer[] = [];
          for await (const chunk of reply) body.push(chunk as Buffer);
          expect(JSON.parse(Buffer.concat(body).toString())).toMatchObject({
            error: { code: "UPLOAD_TIMEOUT" },
          });
          expect(database.sources.get(value.sourceId)?.status).toBe("reserved");
          await expect(zipIntakeWorkspaces(storageRoot)).resolves.toEqual([]);
          const retry = await app.request(path, {
            method: "PUT",
            headers,
            body: Uint8Array.from(bytes),
          });
          expect(retry.status).toBe(204);
        }
        expect(database.sources.get(value.sourceId)?.status).toBe("ready");
      } finally {
        vi.useRealTimers();
        upload.on("error", () => {});
        upload.destroy();
        server.closeAllConnections();
        server.close();
      }
    },
  );

  it.each(["configured limit", "ticket size"] as const)(
    "immediately clears a Source reservation when HTTP upload exceeds the %s",
    async (limit) => {
      const { database, actor, tickets, sourceService, storageRoot } =
        await fixture();
      const bytes = await zip([["main.tex", "Fixture"]]);
      const { value } = await sourceService.create(
        actor,
        {
          size: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
        "oversized-source-upload",
      );
      const app = createRendererApp({
        database,
        tickets,
        storageRoot,
        maxUploadBytes:
          limit === "configured limit" ? bytes.length - 1 : bytes.length + 1,
        minFreeStorageBytes: 1,
        artifactRetentionHours: 24,
      });
      const response = await app.request(
        `/api/v1/sources/${value.sourceId}/content`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${value.uploadTicket}`,
            "Content-Type": "application/zip",
            "Content-Length": String(bytes.length),
          },
          body: new Uint8Array(Buffer.concat([bytes, Buffer.of(0)])).buffer,
        },
      );
      expect(response.status).toBe(413);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "UPLOAD_TOO_LARGE" },
      });
      expect(database.sources.get(value.sourceId)).toBeUndefined();
      expect(
        database.security.latestUsableSourceNonce(
          value.sourceId,
          new Date().toISOString(),
        ),
      ).toBeUndefined();
      expect(database.jobs.storageUsageForUser(actor.userId)).toBe(0);
      await expect(
        lstat(join(storageRoot, "sources", value.sourceId)),
      ).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("keeps an over-limit Source upload until its removal is durable", async () => {
    const { database, actor, tickets, sourceService, storageRoot } =
      await fixture();
    const bytes = await zip([
      ["main.tex", "Fixture"],
      ["other.tex", "Fixture"],
    ]);
    const { value } = await sourceService.create(
      actor,
      {
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
      "over-limit-source-upload",
    );
    const probe = await open(storageRoot);
    const prototype = Object.getPrototypeOf(probe) as Pick<FileHandle, "sync">;
    await probe.close();
    const sync = vi.spyOn(prototype, "sync").mockImplementation(async function (
      this: FileHandle,
    ) {
      expect(await readlink(`/proc/self/fd/${this.fd}`)).toBe(
        join(storageRoot, "sources"),
      );
      throw Object.assign(new Error("Injected EIO"), { code: "EIO" });
    });
    try {
      const response = await createRendererApp({
        database,
        tickets,
        storageRoot,
        maxUploadBytes: 20 * 1024 * 1024,
        maxFileCount: 1,
        minFreeStorageBytes: 1,
        artifactRetentionHours: 24,
      }).request(`/api/v1/sources/${value.sourceId}/content`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${value.uploadTicket}`,
          "Content-Type": "application/zip",
          "Content-Length": String(bytes.length),
        },
        body: new Uint8Array(bytes),
      });
      // The client learns the limit even though the files are still there.
      expect(response.status).toBe(422);
      expect(sync).toHaveBeenCalledOnce();
      // The reservation expires, then scheduled cleanup removes the files again.
      expect(database.sources.get(value.sourceId)?.status).toBe("reserved");
      expect(
        database.raw.prepare("SELECT state FROM source_upload_nonces").get(),
      ).toMatchObject({ state: "released" });
    } finally {
      sync.mockRestore();
    }
  });

  it.each([
    ...uploadCases,
    ["source", "mkdir"],
    ["legacy-job", "mkdir"],
  ] as const)(
    "rolls back %s publication on a %s error and allows a retry",
    async (kind, phase) => {
      const f = await publicationFixture(kind);
      expect(await f.upload("error", phase)).toBe(500);
      expect(f.state()).toEqual(["reserved", "released"]);
      expect(await f.files()).toEqual([]);
      expect(await f.upload()).toBe(204);
      await f.expectPublished();
    },
  );

  it.each(["source", "legacy-job"] as const)(
    "checks the destination volume and stages %s uploads beside the archive",
    async (kind) => {
      const f = await publicationFixture(kind);
      const { response } = await f.uploadResponse("", "destination-space");
      const operation =
        kind === "source"
          ? "PUT /api/v1/sources/{sourceId}/content"
          : "PUT /api/v1/jobs/{jobId}/source";
      const assertResponse = responseContract("renderer");
      const body = await assertResponse(operation, response, 503);
      expect(body).toMatchObject({ error: { code: "ZIP_INTAKE_BUSY" } });
      expect(response.headers.get("Retry-After")).toBe("2");
      const invalid = Response.json(body, {
        status: 503,
        headers: { "Retry-After": "0", "X-Request-Id": "invalid-retry" },
      });
      await expect(assertResponse(operation, invalid, 503)).rejects.toThrow(
        /header Retry-After/,
      );
      expect(f.state()[0]).toBe("reserved");
      expect(await f.upload("", "split-volume")).toBe(204);
      await f.expectPublished();
    },
  );

  it.each(["source", "job-backed-source", "legacy-job"] as const)(
    "does not acknowledge a replay after a committed %s archive disappears",
    async (kind) => {
      const f = await publicationFixture(kind);
      expect(await f.upload()).toBe(204);
      await f.expectPublished();
      await rm(f.archivePath);
      const { response } = await f.uploadResponse();
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "SOURCE_NOT_READY" },
      });
      expect(await f.files()).toEqual([]);
      expect(f.state()[1]).toBe("consumed");
    },
  );

  it.each(["source", "job-backed-source"] as const)(
    "returns success and reclaims staging after a committed %s workspace removal fails",
    async (kind) => {
      const f = await publicationFixture(kind);
      const { response, stderr } = await f.uploadResponse(
        "error",
        "workspace-removal",
      );
      expect(response.status).toBe(204);
      expect(stderr).toContain(
        '"event":"zip_intake.cleanup_failed","code":"EIO"',
      );
      expect(f.state()).toEqual(["ready", "consumed"]);
      if (f.jobId) expect(f.database.jobs.get(f.jobId)?.status).toBe("queued");
      await expect(f.workspaceFiles()).resolves.toEqual([["inspection"]]);
      await f.recover(0);
      await f.expectPublished();
    },
  );

  it.each([
    ...uploadCases,
    ["source", "committed"],
    ["legacy-job", "committed"],
    ["job-backed-source", "rename"],
  ] as const)("recovers %s publication stopped at %s", async (kind, phase) => {
    const f = await publicationFixture(kind);
    await expect(f.upload("stop", phase)).rejects.toMatchObject({
      signal: "SIGKILL",
      killed: false,
      stderr: expect.stringContaining(`Stopped at ${phase}\n`) as unknown,
    });
    if (phase === "committed") {
      await expect(f.workspaceFiles()).resolves.toEqual([
        kind === "legacy-job" ? [] : ["inspection"],
      ]);
      await f.recover(0);
      await f.expectPublished();
    } else {
      expect(f.state()).toEqual(["uploading", "claimed"]);
      const files = await f.files();
      expect(files).toEqual(
        ["write", "file-sync"].includes(phase)
          ? [expect.stringMatching(/^source\.zip\.upload_.*\.tmp$/) as unknown]
          : ["source.zip"],
      );
      const staged = [];
      if (kind !== "legacy-job" && phase !== "write") staged.push("inspection");
      await expect(f.workspaceFiles()).resolves.toEqual([staged]);
      if (kind === "source" && phase === "file-sync")
        await f.checkNextIntakeReclaimsWorkspace();
      await f.recover(1);
      expect(f.state()).toEqual(["reserved", "released"]);
      if (f.jobId)
        expect(f.database.jobs.get(f.jobId)?.status).toBe("reserved");
      expect(await f.files()).toEqual([]);
      await expect(f.workspaceFiles()).resolves.toEqual([]);
      await f.recover(0);
    }
    expect(await f.upload()).toBe(204);
    await f.expectPublished();
  });

  it.each(["read-only", "lockdown", "reject-new-jobs"])(
    "rechecks maintenance for a previously reserved Source upload (%s)",
    async (mode) => {
      const { database, actor, tickets, sourceService, storageRoot } =
        await fixture();
      const bytes = await zip([["main.tex", "Fixture"]]);
      const reservation = await sourceService.create(
        actor,
        {
          size: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
        "maintenance-reserved-source",
      );
      database.settings.upsert(
        "maintenance_mode",
        mode,
        "test",
        new Date().toISOString(),
      );
      const app = createRendererApp({
        database,
        tickets,
        storageRoot,
        maxUploadBytes: 20 * 1024 * 1024,
        minFreeStorageBytes: 1,
        artifactRetentionHours: 24,
      });
      const response = await app.request(
        `/api/v1/sources/${reservation.value.sourceId}/content`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${reservation.value.uploadTicket}`,
            "Content-Type": "application/zip",
            "Content-Length": String(bytes.length),
          },
          body: new Uint8Array(bytes).slice().buffer,
        },
      );
      expect(response.status).toBe(mode === "reject-new-jobs" ? 204 : 503);
      expect(database.sources.get(reservation.value.sourceId)?.status).toBe(
        mode === "reject-new-jobs" ? "ready" : "reserved",
      );
      if (mode !== "reject-new-jobs")
        expect(await response.json()).toMatchObject({
          error: { code: mode === "lockdown" ? "LOCKDOWN" : "MAINTENANCE" },
        });
    },
  );

  it("rolls back publication if maintenance changes after an upload is claimed", async () => {
    const { database, actor, tickets, sourceService, storageRoot } =
      await fixture();
    const bytes = await zip([["main.tex", "Fixture"]]);
    const reservation = await sourceService.create(
      actor,
      {
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
      "maintenance-claim-source",
    );
    const actual = database.sources.transition.bind(database.sources);
    const transition = vi
      .spyOn(database.sources, "transition")
      .mockImplementation((...args) => {
        const result = actual(...args);
        if (args[2] === "uploading")
          database.settings.upsert(
            "maintenance_mode",
            "read-only",
            "test",
            new Date().toISOString(),
          );
        return result;
      });
    const app = createRendererApp({
      database,
      tickets,
      storageRoot,
      maxUploadBytes: 20 * 1024 * 1024,
      minFreeStorageBytes: 1,
      artifactRetentionHours: 24,
    });
    try {
      const response = await app.request(
        `/api/v1/sources/${reservation.value.sourceId}/content`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${reservation.value.uploadTicket}`,
            "Content-Type": "application/zip",
            "Content-Length": String(bytes.length),
          },
          body: new Uint8Array(bytes).slice().buffer,
        },
      );
      expect(response.status).toBe(503);
      expect(database.sources.get(reservation.value.sourceId)?.status).toBe(
        "reserved",
      );
      expect(
        database.raw.prepare("SELECT state FROM source_upload_nonces").get(),
      ).toMatchObject({ state: "released" });
    } finally {
      transition.mockRestore();
    }
  });

  it("never deduplicates an unindexed legacy Source without a validated path inventory", async () => {
    const { database, actor, sourceService } = await fixture();
    const input = { size: 1, sha256: "a".repeat(64) };
    const original = await sourceService.create(
      actor,
      input,
      "legacy-source-original-123456",
    );
    database.raw
      .prepare(
        "UPDATE sources SET status='ready',dedupe_eligible=0,paths_json=NULL WHERE id=?",
      )
      .run(original.value.sourceId);
    expect(
      database.sources.findReady(
        actor.userId,
        input.sha256,
        input.size,
        new Date().toISOString(),
      ),
    ).toBeUndefined();
    const next = await sourceService.create(
      actor,
      input,
      "legacy-source-next-123456",
    );
    expect(next.value.sourceId).not.toBe(original.value.sourceId);
    expect(next.value.uploadRequired).toBe(true);
  });
  it.each([
    "reserved",
    "uploading",
    "queued",
    "running",
    "succeeded",
    "failed",
    "timeout",
    "canceled",
    "rejected",
    "deleting",
  ])(
    "keeps an orphan-expired Source reusable while a legacy %s Job retains it",
    async (status) => {
      const { database, actor, sourceService, renderService } = await fixture();
      const input = { size: 1, sha256: "a".repeat(64) };
      const reserved = await sourceService.create(
        actor,
        input,
        "retained-job-source-123456",
      );
      const sourceId = reserved.value.sourceId;
      database.raw
        .prepare(
          "UPDATE sources SET status='ready',paths_json='[\"main.tex\"]' WHERE id=?",
        )
        .run(sourceId);
      const first = await renderService.create(
        actor,
        { sourceId, entrypoint: "main.tex" },
        "retained-first-job-123456",
      );
      database.raw
        .prepare(
          "UPDATE jobs SET status=?,source_retention_hours=NULL WHERE id=?",
        )
        .run(status, first.value.jobId);
      database.raw
        .prepare(
          "UPDATE sources SET expires_at='2000-01-01T00:00:00.000Z',render_retained_until=NULL WHERE id=?",
        )
        .run(sourceId);
      const now = new Date().toISOString();
      expect(database.sources.blockingReferenceCount(sourceId)).toBe(1);
      expect(
        database.sources.getOwnedReady(sourceId, actor.userId, now)?.id,
      ).toBe(sourceId);
      expect(database.sources.getReady(sourceId, now)?.id).toBe(sourceId);
      expect(
        database.sources.findReady(actor.userId, input.sha256, input.size, now)
          ?.id,
      ).toBe(sourceId);
      expect(
        database.sources.getOwnedReady(sourceId, "other-user", now),
      ).toBeUndefined();
      const second = await renderService.create(
        actor,
        { sourceId, entrypoint: "main.tex" },
        "retained-second-job-123456",
      );
      expect(database.jobs.get(second.value.jobId)?.source_id).toBe(sourceId);
      expect(database.sources.markDeleting(sourceId, now)).toBe(0);
    },
  );

  it.each(["project", "job"])(
    "replays %s-retained Source tickets without an expired idempotency row",
    async (kind) => {
      const { database, actor, sourceService, renderService, storageRoot } =
        await fixture();
      const input = { size: 1, sha256: "a".repeat(64) },
        now = new Date().toISOString();
      const {
        value: { sourceId },
      } = await sourceService.create(
        actor,
        input,
        "reuse-original-source-123456",
      );
      const directory = join(storageRoot, "sources", sourceId);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "source.zip"), Buffer.alloc(input.size));
      database.raw
        .prepare(
          "UPDATE sources SET status='ready',paths_json='[\"main.tex\"]' WHERE id=?",
        )
        .run(sourceId);
      if (kind === "project") {
        database.projects.insert({
          id: "project_retained",
          ownerUserId: actor.userId,
          displayName: "Retained",
          timestamp: now,
        });
        database.projects.insertRevision({
          id: "revision_retained",
          projectId: "project_retained",
          sourceId,
          displayName: "Retained",
          originalFilename: "main.tex",
          entrypoint: "main.tex",
          timestamp: now,
        });
      } else
        await renderService.create(
          actor,
          { sourceId, entrypoint: "main.tex" },
          "reuse-retaining-job-123456",
        );
      database.raw
        .prepare(
          "UPDATE sources SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?",
        )
        .run(sourceId);
      const key = "reuse-retained-idempotency-123456";
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await sourceService.create(actor, input, key);
        expect(response.value).toMatchObject({
          sourceId,
          uploadRequired: false,
          retention:
            kind === "project"
              ? { state: "none", deadline: null, reasons: ["revision"] }
              : {
                  state: "timed",
                  deadline: response.value.expiresAt,
                  reasons: ["host", "job"],
                },
        });
      }
      const row = database.raw
        .prepare(
          "SELECT created_at,expires_at FROM idempotency_records WHERE key_hash=?",
        )
        .get(createHash("sha256").update(key).digest("hex"));
      expect(Date.parse(String(row?.expires_at))).toBeGreaterThan(
        Date.parse(now),
      );
      expect(
        Date.parse(String(row?.expires_at)) -
          Date.parse(String(row?.created_at)),
      ).toBe(86_400_000);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 60_000);
      expect(
        (await sourceService.create(actor, input, key)).value.sourceId,
      ).toBe(sourceId);
      expect(
        database.raw
          .prepare(
            "SELECT created_at,expires_at FROM idempotency_records WHERE key_hash=?",
          )
          .get(createHash("sha256").update(key).digest("hex")),
      ).toEqual(row);
      // Replaying the original reservation after upload follows the same rule.
      expect(
        (
          await sourceService.create(
            actor,
            input,
            "reuse-original-source-123456",
          )
        ).value,
      ).toMatchObject({ sourceId, uploadRequired: false });
      await expect(
        sourceService.create(actor, { ...input, size: 2 }, key),
      ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT", status: 409 });
      expect(
        database.raw.prepare("SELECT COUNT(*) AS n FROM sources").get()?.n,
      ).toBe(1);
      if (kind === "project")
        database.projects.softDelete(
          "project_retained",
          actor.userId,
          new Date().toISOString(),
        );
      else {
        database.raw
          .prepare("UPDATE jobs SET status='deleted' WHERE source_id=?")
          .run(sourceId);
        expect(
          (await sourceService.create(actor, input, key)).value.sourceId,
        ).toBe(sourceId);
        database.raw
          .prepare(
            "UPDATE sources SET render_retained_until=?,expires_at='2099-01-01T00:00:00.000Z' WHERE id=?",
          )
          .run(new Date().toISOString(), sourceId);
        expect(
          (await sourceService.create(actor, input, key)).value,
        ).toMatchObject({
          sourceId,
          uploadRequired: false,
          expiresAt: "2099-01-01T00:00:00.000Z",
        });
        database.raw
          .prepare("UPDATE sources SET expires_at=? WHERE id=?")
          .run(new Date().toISOString(), sourceId);
      }
      await expect(
        sourceService.create(actor, input, key),
      ).rejects.toMatchObject({
        code: "IDEMPOTENT_RESOURCE_GONE",
        status: 410,
      });
      expect(
        database.raw.prepare("SELECT COUNT(*) AS n FROM sources").get()?.n,
      ).toBe(1);
    },
  );

  it("rechecks a deduplicated Source inside the idempotency write transaction", async () => {
    const { database, actor, sourceService } = await fixture();
    const input = { size: 1, sha256: "a".repeat(64) };
    const {
      value: { sourceId },
    } = await sourceService.create(actor, input, "race-source-original-123456");
    database.raw
      .prepare("UPDATE sources SET status='ready' WHERE id=?")
      .run(sourceId);
    const findReady = database.sources.findReady.bind(database.sources);
    const spy = vi
      .spyOn(database.sources, "findReady")
      .mockImplementationOnce((...args) => {
        const stale = findReady(...args);
        database.sources.markDeleting(sourceId, new Date().toISOString());
        return stale;
      });
    try {
      await expect(
        sourceService.create(actor, input, "race-source-reuse-123456"),
      ).rejects.toMatchObject({ code: "SOURCE_NOT_READY", status: 409 });
      expect(
        database.raw
          .prepare("SELECT COUNT(*) AS n FROM idempotency_records")
          .get()?.n,
      ).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("reuses an expired request key without depending on scheduled cleanup", async () => {
    const { database, actor, sourceService } = await fixture();
    const key = "expired-source-request-123456",
      input = { size: 1, sha256: "a".repeat(64) };
    await sourceService.create(actor, input, key);
    database.raw
      .prepare(
        "UPDATE idempotency_records SET expires_at='2000-01-01T00:00:00.000Z'",
      )
      .run();
    const response = await sourceService.create(actor, input, key);
    expect(response.status).toBe(201);
    expect(
      database.raw
        .prepare("SELECT COUNT(*) AS n FROM idempotency_records")
        .get()?.n,
    ).toBe(1);
  });

  it.each(["source", "legacy"] as const)(
    "leaves the claim and heartbeat untouched when the destination path is invalid (%s)",
    async (kind) => {
      const {
        database,
        actor,
        tickets,
        sourceService,
        renderService,
        storageRoot,
      } = await fixture();
      const bytes = await zip([["main.tex", "test"]]);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      let path: string, token: string, id: string;
      if (kind === "source") {
        const reserved = await sourceService.create(
          actor,
          { size: bytes.length, sha256 },
          "failed-source-mkdir-123",
        );
        id = reserved.value.sourceId;
        if (!reserved.value.uploadTicket)
          throw new Error("Missing upload ticket");
        token = reserved.value.uploadTicket;
        path = `/api/v1/sources/${id}/content`;
      } else {
        const created = await renderService.create(
          actor,
          { size: bytes.length, sha256 },
          "failed-job-mkdir-12345",
        );
        if (!("uploadTicket" in created.value))
          throw new Error("Upload ticket missing");
        id = created.value.jobId;
        token = created.value.uploadTicket as string;
        database.raw
          .prepare("UPDATE jobs SET source_id=NULL WHERE id=?")
          .run(id);
        path = `/api/v1/jobs/${id}/source`;
      }
      await writeFile(
        join(storageRoot, kind === "source" ? "sources" : "jobs"),
        "not-a-directory",
      );
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      using intervals = vi.spyOn(globalThis, "setInterval");
      const app = createRendererApp({
        database,
        tickets,
        storageRoot,
        maxUploadBytes: 20 * 1024 * 1024,
        minFreeStorageBytes: 1,
        artifactRetentionHours: 24,
      });
      const response = await app.request(path, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/zip",
          "Content-Length": String(bytes.length),
        },
        body: new Uint8Array(bytes).slice().buffer,
      });
      expect(response.status).toBe(500);
      expect(intervals).not.toHaveBeenCalledWith(expect.any(Function), 30_000);
      // The lockdown watcher runs until the response body closes. Drain the
      // error response before checking for a leaked upload heartbeat.
      await response.arrayBuffer();
      expect(vi.getTimerCount()).toBe(0);
      const table = kind === "source" ? "source_upload_nonces" : "used_nonces";
      expect(
        database.raw
          .prepare(`SELECT state,claim_owner,claim_expires_at FROM ${table}`)
          .get(),
      ).toMatchObject({
        state: "unused",
        claim_owner: null,
        claim_expires_at: null,
      });
      expect(
        kind === "source"
          ? database.sources.get(id)?.status
          : database.jobs.get(id)?.status,
      ).toBe("reserved");
    },
  );
  it("uploads one ZIP, validates entrypoints, deduplicates per owner, and queues independent jobs", async () => {
    const {
        database,
        actor,
        tickets,
        sourceService,
        renderService,
        storageRoot,
      } = await fixture(),
      bytes = await zip([
        ["a.tex", "a"],
        ["nested/b.tex", "b"],
      ]),
      sha256 = createHash("sha256").update(bytes).digest("hex");
    const reserved = await sourceService.create(
      actor,
      { size: bytes.length, sha256 },
      "source-reserve-1234567890",
    );
    expect(reserved.status).toBe(201);
    expect(reserved.value).toMatchObject({ uploadRequired: true });
    database.settings.upsert(
      "source_orphan_retention_minutes",
      5,
      "test",
      new Date().toISOString(),
    );
    const uploadStartedAt = Date.now(),
      app = createRendererApp({
        database,
        tickets,
        storageRoot,
        maxUploadBytes: 20 * 1024 * 1024,
        minFreeStorageBytes: 1,
        artifactRetentionHours: 24,
      });
    const upload = await app.request(
      `/api/v1/sources/${reserved.value.sourceId}/content`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${reserved.value.uploadTicket}`,
          "Content-Type": "application/zip",
          "Content-Length": String(bytes.length),
        },
        body: new Uint8Array(bytes).slice().buffer,
      },
    );
    expect(upload.status).toBe(204);
    const source = database.sources.get(reserved.value.sourceId);
    expect(source).toMatchObject({
      status: "ready",
      size: bytes.length,
      sha256,
    });
    expect(Date.parse(source?.expires_at ?? "")).toBeGreaterThanOrEqual(
      uploadStartedAt + 4 * 60_000,
    );
    expect(Date.parse(source?.expires_at ?? "")).toBeLessThanOrEqual(
      uploadStartedAt + 6 * 60_000,
    );
    expect(source && database.sources.paths(source)).toEqual([
      "a.tex",
      "nested/b.tex",
    ]);

    const first = await renderService.create(
        actor,
        { sourceId: reserved.value.sourceId, entrypoint: "a.tex" },
        "source-job-a-123456789",
      ),
      second = await renderService.create(
        actor,
        { sourceId: reserved.value.sourceId, entrypoint: "nested/b.tex" },
        "source-job-b-123456789",
      );
    expect(database.jobs.get(first.value.jobId)).toMatchObject({
      status: "queued",
      source_id: reserved.value.sourceId,
      entrypoint: "a.tex",
    });
    expect(database.jobs.get(second.value.jobId)).toMatchObject({
      status: "queued",
      source_id: reserved.value.sourceId,
      entrypoint: "nested/b.tex",
    });
    expect(database.jobs.storageUsageForUser(actor.userId)).toBe(
      bytes.length + 2,
    );
    await expect(
      renderService.create(
        actor,
        { sourceId: reserved.value.sourceId, entrypoint: "../a.tex" },
        "invalid-path-123456789",
      ),
    ).rejects.toMatchObject({ code: "ZIP_DOT_PATH" });

    const deduplicated = await sourceService.create(
      actor,
      { size: bytes.length, sha256 },
      "source-dedup-1234567890",
    );
    expect(deduplicated.value).toMatchObject({
      sourceId: reserved.value.sourceId,
      uploadRequired: false,
    });
    expect(
      (
        database.raw.prepare("SELECT COUNT(*) AS count FROM sources").get() as {
          count: number;
        }
      ).count,
    ).toBe(1);

    const otherActor: AuthenticatedServiceAccount = {
      ...actor,
      apiKeyId: "other-key",
      serviceAccountId: "other-service",
      userId: "other-user",
    };
    await expect(
      renderService.create(
        otherActor,
        { sourceId: reserved.value.sourceId, entrypoint: "a.tex" },
        "cross-owner-job-123456789",
      ),
    ).rejects.toMatchObject({ code: "SOURCE_NOT_READY", status: 409 });
    const otherReservation = await sourceService.create(
      otherActor,
      { size: bytes.length, sha256 },
      "cross-owner-source-123456",
    );
    expect(otherReservation.value).toMatchObject({ uploadRequired: true });
    expect(otherReservation.value.sourceId).not.toBe(reserved.value.sourceId);
  });

  it("keeps the legacy job-first upload contract while storing through Source", async () => {
    const { database, actor, tickets, renderService, storageRoot } =
        await fixture(),
      bytes = await zip([["main.tex", "ok"]]),
      sha256 = createHash("sha256").update(bytes).digest("hex"),
      created = await renderService.create(
        actor,
        { size: bytes.length, sha256 },
        "legacy-source-1234567890",
      );
    expect(created.value).toHaveProperty("uploadTicket");
    if (
      !("uploadTicket" in created.value) ||
      typeof created.value.uploadTicket !== "string"
    )
      throw new Error("Legacy upload ticket is missing");
    const app = createRendererApp({
        database,
        tickets,
        storageRoot,
        maxUploadBytes: 20 * 1024 * 1024,
        minFreeStorageBytes: 1,
        artifactRetentionHours: 24,
      }),
      response = await app.request(
        `/api/v1/jobs/${created.value.jobId}/source`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${created.value.uploadTicket}`,
            "Content-Type": "application/zip",
            "Content-Length": String(bytes.length),
          },
          body: new Uint8Array(bytes).slice().buffer,
        },
      );
    expect(response.status).toBe(204);
    expect(database.jobs.get(created.value.jobId)).toMatchObject({
      status: "queued",
      entrypoint: "main.tex",
    });
    expect(
      database.sources.get(
        database.jobs.get(created.value.jobId)?.source_id ?? "",
      ),
    ).toMatchObject({ status: "ready" });
  });

  it.each(["source", "legacy-job"] as const)(
    "distinguishes a missing, malformed and mismatched Content-Length on %s uploads",
    async (kind) => {
      const {
          database,
          actor,
          tickets,
          sourceService,
          renderService,
          storageRoot,
        } = await fixture(),
        bytes = await zip([["main.tex", "length"]]),
        sha256 = createHash("sha256").update(bytes).digest("hex");
      let path: string, token: string, operation: string;
      if (kind === "source") {
        const reserved = await sourceService.create(
          actor,
          { size: bytes.length, sha256 },
          "content-length-source-1234",
        );
        if (
          !("uploadTicket" in reserved.value) ||
          typeof reserved.value.uploadTicket !== "string"
        )
          throw new Error("Source upload ticket is missing");
        path = `/api/v1/sources/${reserved.value.sourceId}/content`;
        token = reserved.value.uploadTicket;
        operation = "PUT /api/v1/sources/{sourceId}/content";
      } else {
        const created = await renderService.create(
          actor,
          { size: bytes.length, sha256 },
          "content-length-legacy-1234",
        );
        if (
          !("uploadTicket" in created.value) ||
          typeof created.value.uploadTicket !== "string"
        )
          throw new Error("Legacy upload ticket is missing");
        path = `/api/v1/jobs/${created.value.jobId}/source`;
        token = created.value.uploadTicket;
        operation = "PUT /api/v1/jobs/{jobId}/source";
      }
      const app = createRendererApp({
          database,
          tickets,
          storageRoot,
          maxUploadBytes: 20 * 1024 * 1024,
          minFreeStorageBytes: 1,
          artifactRetentionHours: 24,
        }),
        assertResponse = responseContract("renderer"),
        upload = (length?: string) =>
          app.request(path, {
            method: "PUT",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/zip",
              ...(length === undefined ? {} : { "Content-Length": length }),
            },
            body: new Uint8Array(bytes).slice().buffer,
          });
      for (const [length, status, code] of [
        [undefined, 411, "LENGTH_REQUIRED"],
        ["", 400, "INVALID_CONTENT_LENGTH"],
        ["1e3", 400, "INVALID_CONTENT_LENGTH"],
        ["0x10", 400, "INVALID_CONTENT_LENGTH"],
        [String(bytes.length + 1), 400, "CONTENT_LENGTH_MISMATCH"],
      ] as const)
        await expect(
          assertResponse(operation, await upload(length), status),
          `Content-Length ${JSON.stringify(length)}`,
        ).resolves.toMatchObject({ error: { code } });
      // Rejected requests leave the reservation unconsumed, so a corrected
      // retry with the same ticket still succeeds.
      expect((await upload(String(bytes.length))).status).toBe(204);
    },
  );

  it("returns 422 for an uploaded ZIP whose entry data cannot be decoded", async () => {
    const { database, actor, tickets, sourceService, storageRoot } =
        await fixture(),
      bytes = await zip([["main.tex", "\\relax\n".repeat(128)]]);
    expect(bytes.readUInt16LE(8)).toBe(8);
    // A deflate block header with the reserved block type is never valid.
    bytes[30 + bytes.readUInt16LE(26) + bytes.readUInt16LE(28)] = 0xff;
    const reserved = await sourceService.create(
      actor,
      {
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
      "invalid-entry-data-123456",
    );
    if (
      !("uploadTicket" in reserved.value) ||
      typeof reserved.value.uploadTicket !== "string"
    )
      throw new Error("Source upload ticket is missing");
    const app = createRendererApp({
      database,
      tickets,
      storageRoot,
      maxUploadBytes: 20 * 1024 * 1024,
      minFreeStorageBytes: 1,
      artifactRetentionHours: 24,
    });
    const response = await app.request(
      `/api/v1/sources/${reserved.value.sourceId}/content`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${reserved.value.uploadTicket}`,
          "Content-Type": "application/zip",
          "Content-Length": String(bytes.length),
        },
        body: new Uint8Array(bytes).slice().buffer,
      },
    );
    await expect(
      responseContract("renderer")(
        "PUT /api/v1/sources/{sourceId}/content",
        response,
        422,
      ),
    ).resolves.toMatchObject({ error: { code: "INVALID_ZIP_ENTRY" } });
    expect(database.sources.get(reserved.value.sourceId)?.status).toBe(
      "reserved",
    );
  });
});

async function publicationFixture(
  kind: "source" | "job-backed-source" | "legacy-job",
) {
  const {
    database,
    databasePath,
    storageRoot,
    actor,
    sourceService,
    renderService,
  } = await fixture(true);
  const bytes = await zip([["main.tex", "Fault injection"]]);
  const archive = join(storageRoot, "upload.zip");
  await writeFile(archive, bytes);
  const input = {
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
  const jobBacked = kind !== "source";
  const job = jobBacked
    ? await renderService.create(actor, input, "publication-fault-job")
    : undefined;
  const source = jobBacked
    ? undefined
    : await sourceService.create(actor, input, "publication-fault-source");
  const value = job?.value ?? source?.value;
  const uploadTicket =
    value && "uploadTicket" in value ? value.uploadTicket : undefined;
  if (typeof uploadTicket !== "string")
    throw new Error("Missing upload ticket");
  const jobId = job?.value.jobId;
  const reservedSourceId =
    jobId === undefined
      ? source?.value.sourceId
      : database.jobs.get(jobId)?.source_id;
  if (!reservedSourceId) throw new Error("Missing Source reservation");
  const legacy = kind === "legacy-job";
  if (legacy) {
    if (!jobId) throw new Error("Missing Job reservation");
    database.raw
      .prepare("UPDATE jobs SET source_id=NULL WHERE id=?")
      .run(jobId);
  }
  const sourceId = legacy ? "" : reservedSourceId;
  const directory =
    legacy && jobId
      ? join(storageRoot, "jobs", jobId, "input")
      : join(storageRoot, "sources", sourceId);
  const nonceTable = jobBacked ? "used_nonces" : "source_upload_nonces";
  const state = () => [
    legacy && jobId
      ? database.jobs.get(jobId)?.status
      : database.sources.get(sourceId)?.status,
    database.raw.prepare(`SELECT state FROM ${nonceTable}`).get()?.state,
  ];
  const files = () => readdir(directory);
  const env = {
    ...process.env,
    DATABASE_PATH: databasePath,
    STORAGE_ROOT: storageRoot,
  };
  return {
    database,
    jobId,
    archivePath: join(directory, "source.zip"),
    state,
    files,
    async workspaceFiles() {
      return Promise.all(
        (await zipIntakeWorkspaces(storageRoot)).map(async (path) =>
          (await readdir(path)).sort(),
        ),
      );
    },
    async checkNextIntakeReclaimsWorkspace() {
      await withZipIntake(
        storageRoot,
        "another-user",
        { bytes: 1, inodes: 1 },
        async (workspace) => {
          await expect(zipIntakeWorkspaces(storageRoot)).resolves.toEqual([
            workspace,
          ]);
          await expect(readdir(workspace)).resolves.toEqual([]);
        },
      );
    },
    async upload(mode = "", phase = "") {
      return (await this.uploadResponse(mode, phase)).response.status;
    },
    async uploadResponse(mode = "", phase = "") {
      const { stdout, stderr } = await execFileAsync(
        process.execPath,
        [
          "--import",
          "tsx",
          "tests/fixtures/source-publication-child.mjs",
          archive,
          sourceId,
          jobId ?? "",
          uploadTicket,
          mode,
          phase,
        ],
        { env, timeout: 10_000 },
      );
      if (mode === "error")
        expect(stderr).toContain(`Injected ${phase} failure`);
      const { status, headers, body } = JSON.parse(stdout) as {
        status: number;
        headers: [string, string][];
        body: string | null;
      };
      return { response: new Response(body, { status, headers }), stderr };
    },
    async recover(count: number) {
      database.raw
        .prepare(
          `UPDATE ${nonceTable} SET claim_expires_at=?
        WHERE state='claimed'`,
        )
        .run("2000-01-01T00:00:00.000Z");
      const { stdout } = await execFileAsync(
        process.execPath,
        ["deploy/scripts/cleanup.mjs"],
        { env, timeout: 10_000 },
      );
      expect(JSON.parse(stdout)).toMatchObject({
        result: "success",
        staleJobUploadsRecovered: jobBacked ? count : 0,
        staleSourceUploadsRecovered: jobBacked ? 0 : count,
      });
    },
    async expectPublished() {
      expect(state()).toEqual([legacy ? "queued" : "ready", "consumed"]);
      if (jobId) expect(database.jobs.get(jobId)?.status).toBe("queued");
      expect(await files()).toEqual(["source.zip"]);
      await expect(this.workspaceFiles()).resolves.toEqual([]);
      expect(await readFile(join(directory, "source.zip"))).toEqual(bytes);
    },
  };
}

async function fixture(onDisk = false) {
  const storageRoot = await mkdtemp(join(tmpdir(), "latex-source-test-"));
  roots.push(storageRoot);
  const databasePath = onDisk ? join(storageRoot, "renderer.db") : ":memory:";
  const database = new RendererDatabase(databasePath);
  databases.push(database);
  database.migrate();
  const timestamp = new Date().toISOString();
  database.raw
    .prepare(
      `INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at) VALUES ('user','subject','user@example.test','User','user','active',1,'test',?,?)`,
    )
    .run(timestamp, timestamp);
  database.raw
    .prepare(
      `INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at) VALUES ('service','user','Service','generic','active',1,?,?)`,
    )
    .run(timestamp, timestamp);
  database.raw
    .prepare(
      `INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by) VALUES ('key','service','Key','prefix','hash','v1','["render:create","render:read:own"]',?,'test')`,
    )
    .run(timestamp);
  database.raw
    .prepare(
      `INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at) VALUES ('other-user','other-subject','other@example.test','Other','user','active',1,'test',?,?)`,
    )
    .run(timestamp, timestamp);
  database.raw
    .prepare(
      `INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at) VALUES ('other-service','other-user','Other Service','generic','active',1,?,?)`,
    )
    .run(timestamp, timestamp);
  database.raw
    .prepare(
      `INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by) VALUES ('other-key','other-service','Other Key','other-prefix','hash','v1','["render:create","render:read:own"]',?,'test')`,
    )
    .run(timestamp);
  const actor: AuthenticatedServiceAccount = {
      apiKeyId: "key",
      serviceAccountId: "service",
      userId: "user",
      userSecurityVersion: 1,
      serviceAccountSecurityVersion: 1,
      scopes: ["render:create", "render:read:own"],
      keyKind: "render",
    },
    tickets = new TicketService(
      database,
      "latex-renderer",
      "latex-render",
      { kid: "v1", secret: Buffer.alloc(32, 7) },
      [],
    ),
    deps = {
      database,
      storageRoot,
      apiKeys: {} as never,
      tickets,
      rendererPublicUrl: "https://latex.example.com",
      rendererVersion: "test",
      maxOutputBytes: 1,
      maxQueueLength: 20,
      maxUserStorageBytes: 20 * 1024 * 1024,
    };
  return {
    database,
    databasePath,
    actor,
    tickets,
    storageRoot,
    sourceService: new SourceTicketsService(deps),
    renderService: new RenderTicketsService(deps),
  };
}

async function zip(
  entries: ReadonlyArray<readonly [name: string, value: string | Buffer]>,
): Promise<Buffer> {
  const path = join(roots.at(-1) ?? tmpdir(), `source-${Math.random()}.zip`),
    archive = new yazl.ZipFile(),
    done = pipeline(archive.outputStream, createWriteStream(path));
  for (const [name, value] of entries)
    archive.addBuffer(
      typeof value === "string" ? Buffer.from(value) : value,
      name,
    );
  archive.end();
  await done;
  return readFile(path);
}
