import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { ApiKeyService } from "@latex-renderer/auth";
import {
  artifactStoragePath,
  RendererDatabase,
} from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { TicketService } from "@latex-renderer/ticket";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { AdminApiKeysService } from "../apps/admin-api/src/services/api-keys.js";
import { createInternalApp } from "../apps/internal-api/src/app.js";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import { RendererClient } from "../packages/api-client/src/index.js";
import {
  gatewayRoute,
  proxyGatewayJson,
} from "../packages/gateway-core/src/index.js";
import { createMcpOperations } from "../packages/mcp-core/src/index.js";
import { RemoteRenderService } from "../packages/remote-mcp-core/src/index.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";
import { responseContract } from "./helpers/openapi-response.js";

const origin = "https://latex.example.com";
const pdf = Buffer.from("%PDF-1.7\n%%EOF\n");

it("keeps shared Project history and Job permissions consistent across Web, Remote MCP, Local MCP and HTTP", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(join(tmpdir(), "shared-job-access-"));
  const database = new RendererDatabase(":memory:");
  onTestFinished(async () => {
    vi.unstubAllGlobals();
    database.close();
    await rm(root, { recursive: true, force: true });
  });
  database.migrate();
  const timestamp = new Date().toISOString();
  for (const id of ["owner", "outsider"]) {
    database.users.insertInvitation({
      id,
      displayName: id,
      role: "user",
      createdBy: "test",
      timestamp,
    });
    database.raw
      .prepare("UPDATE users SET access_subject=? WHERE id=?")
      .run(id, id);
  }

  const apiKeys = new ApiKeyService(
    database,
    new Map([["v1", Buffer.alloc(32, 1)]]),
    "v1",
  );
  const tickets = new TicketService(
    database,
    "latex-renderer",
    "latex-render",
    {
      kid: "v1",
      secret: Buffer.alloc(32, 2),
    },
    [],
  );
  const browserAuth = legacyTestBrowserAuth(database, {
    verify: (subject) =>
      Promise.resolve({
        subject,
        provider: "cloudflare-access",
        issuer: origin,
        payload: { sub: subject },
      }),
  });
  const deps = {
    database,
    apiKeys,
    tickets,
    storageRoot: root,
    rendererVersion: "test",
    maxUploadBytes: 1024 * 1024,
    maxOutputBytes: 1024,
    maxQueueLength: 20,
    maxUserStorageBytes: 1024 ** 3,
    minFreeStorageBytes: 0,
    artifactRetentionHours: 24,
  };
  const web = createAdminApp({
    ...deps,
    browserAuth,
    deploymentMode: "cloudflare",
    publicOrigin: origin,
    allowedOrigins: new Set(),
    writeEnabled: true,
    environmentRoot: root,
    activeTicketKid: "v1",
    verificationTicketKids: [],
    renderTickets: { tickets, rendererPublicUrl: origin },
  });
  const internal = createInternalApp({ ...deps, rendererPublicUrl: origin });
  const renderer = createRendererApp(deps);
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      // Native fetch supplies Content-Length for these JSON requests on the wire.
      if (typeof init?.body === "string")
        headers.set("Content-Length", String(Buffer.byteLength(init.body)));
      const request = new Request(input, { ...init, headers });
      const route = gatewayRoute(new URL(request.url).pathname, request.method);
      return typeof route === "object"
        ? proxyGatewayJson({
            ...route,
            request,
            requestId: "shared-job-matrix",
            fetchUpstream: async (target, options) =>
              internal.request(target, options),
          })
        : renderer.request(request);
    },
  );
  const webRequest = (path: string, user = "owner", method = "GET") =>
    web.request("/app/api/v1" + path, {
      method,
      headers: {
        "Cf-Access-Jwt-Assertion": user,
        "X-CSRF-Token": "1",
        "Idempotency-Key": "web-project-render-test",
      },
    });
  const http = (token: string, path: string, method = "GET") =>
    fetch(origin + "/api/v1" + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Idempotency-Key": "http-project-render-test",
        "Content-Type": "application/json",
      },
      ...(/\/(render|retry)$/.test(path) ? { body: "{}" } : {}),
    });
  const keys = new AdminApiKeysService({ database, apiKeys });
  const admin = {
    type: "user",
    id: "admin",
    userId: "admin",
    role: "owner",
  } as const;
  for (const [id, ownerUserId] of [
    ["service", "owner"],
    ["other_service", "owner"],
    ["outside", "outsider"],
  ] as const)
    database.serviceAccounts.insert({
      id,
      ownerUserId,
      name: id,
      clientType: "generic",
      timestamp,
    });
  const scopes = ["render:create", "render:read:own"];
  const key = (name: string, serviceAccountId = "service") =>
    keys.create(admin, serviceAccountId, { name, scopes });
  const original = key("original");
  const independent = key("independent");
  const otherService = key("other account", "other_service");
  const outsider = key("outsider", "outside");
  const local = (apiKey: string) =>
    createMcpOperations({
      allowedRoots: [root],
      clientFactory: () => Promise.resolve(new RendererClient(origin, apiKey)),
    });

  const client = new RendererClient(origin, original.apiKey);
  const gateway = globalThis.fetch;
  const keysSent: (string | null)[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      keysSent.push(new Headers(init?.headers).get("Idempotency-Key"));
      const response = await gateway(input, init);
      if (keysSent.length === 1)
        throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      return response;
    },
  );
  const created = await client.createProject("Replay");
  vi.stubGlobal("fetch", gateway);
  expect(keysSent).toEqual([expect.any(String), keysSent[0]]);
  expect((await client.listProjects()).items).toMatchObject([created]);

  const renders = new RemoteRenderService(database, root, "test", origin);
  const identity = { userId: "owner", scopes: ["mcp"] } as const;
  const { id: sourceId } = await renders.createSource(identity, [
    { path: "main.tex", text: "Test source" },
  ]);
  const { id: projectId } = renders.createProject(identity, "Shared");
  const { id: revisionId } = renders.attachProjectRevision(identity, {
    projectId,
    sourceId,
    entrypoint: "main.tex",
    displayName: "First",
    originalFilename: "main.tex",
    outputs: ["pdf"],
  });
  const revision = `/projects/${projectId}/revisions/${revisionId}`;
  const history = revision + "/jobs";
  const { jobId: webJob } = await json<{ jobId: string }>(
    await webRequest(revision + "/render", "owner", "POST"),
    201,
  );
  const { id: remoteJob } = await renders.renderProjectRevision(
    identity,
    projectId,
    revisionId,
  );
  const localRender = await local(original.apiKey).renderProjectRevision(
    projectId,
    revisionId,
  );
  if (!localRender.result) throw new Error("Missing Local MCP Job");
  const localJob = localRender.result.job.id;
  const { jobId: httpJob, jobTicket: oldTicket } = await json<{
    jobId: string;
    jobTicket: string;
  }>(await http(original.apiKey, revision + "/render", "POST"), 201);
  const jobs = [webJob, remoteJob, localJob, httpJob];
  const jobNotFound = expect.objectContaining({
    code: "JOB_NOT_FOUND",
  }) as Error;
  for (const id of jobs) {
    database.raw
      .prepare("UPDATE jobs SET status='succeeded',completed_at=? WHERE id=?")
      .run(timestamp, id);
    const row = {
      id: "pdf_" + id,
      job_id: id,
      type: "pdf",
      relative_path: "result.pdf",
      size: pdf.length,
      sha256: sha256Hex(pdf),
      created_at: timestamp,
    };
    database.artifacts.insert(row);
    const path = artifactStoragePath(root, row);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, pdf);
  }

  const statusPath = (id: string) => `/jobs/${id}`;
  const artifactPath = (id: string) => statusPath(id) + "/artifacts/result.pdf";
  const renew = (apiKey: string, id: string) =>
    http(apiKey, `/job-tickets/${id}`, "POST");
  expect((await http(oldTicket, statusPath(httpJob))).status).toBe(200);
  const successor = keys.rotate(admin, original.id);
  const localSuccessor = local(successor.apiKey);

  expectHistory(await json<History>(await webRequest(history)), jobs, jobs);
  const successorClient = new RendererClient(origin, successor.apiKey);
  expect(
    await successorClient.createProject("Replay", keysSent[0] ?? ""),
  ).toEqual(created);
  expect(await successorClient.listJobs({ status: "failed" })).toMatchObject({
    items: [],
  });
  expect(await successorClient.listJobs({ pageSize: 1 })).toMatchObject({
    hasMore: true,
  });
  expectHistory(renders.listJobs(identity, {}), jobs, [remoteJob]);
  expect(await localSuccessor.listJobs({ status: "failed" })).toMatchObject({
    result: { page: { items: [] } },
  });
  expect(await json(await webRequest("/jobs?status=failed"))).toMatchObject({
    items: [],
  });
  expect(
    await new RendererClient(origin, outsider.apiKey).listJobs(),
  ).toMatchObject({ items: [] });
  expectHistory(
    renders.projectRevisionJobs(identity, projectId, revisionId),
    jobs,
    [remoteJob],
  );
  const localHistory = await localSuccessor.getProjectRevisionJobs(
    projectId,
    revisionId,
    {},
  );
  if (!localHistory.result) throw new Error("Missing Local MCP history");
  expectHistory(localHistory.result.page, jobs, [localJob, httpJob]);
  const accountHistory = "/job-tickets/list";
  for (const page of [
    await successorClient.listJobs({ includeAvailability: true }),
    await successorClient.listProjectRevisionJobs(projectId, revisionId, {
      includeAvailability: true,
    }),
  ]) {
    expectHistory(page, jobs, [localJob, httpJob]);
    for (const item of page.items) {
      if (item.detailAccess === "available")
        expect(item).toMatchObject({
          artifactsAvailable: true,
          pdfAvailable: true,
        });
      else {
        expect(item).not.toHaveProperty("artifactsAvailable");
        expect(item).not.toHaveProperty("pdfAvailable");
      }
    }
  }
  expect((await webRequest("/jobs?status=invalid")).status).toBe(400);
  for (const reader of [successor, independent, otherService]) {
    const account = await json<History>(
      await http(reader.apiKey, accountHistory),
    );
    expectHistory(
      account,
      jobs,
      reader === successor ? [localJob, httpJob] : [],
    );
    for (const item of account.items) {
      expect(item).not.toHaveProperty("artifactsAvailable");
      expect(item).not.toHaveProperty("pdfAvailable");
      if (item.detailAccess === "different_connection")
        expect(item).not.toHaveProperty("entrypoint");
      expect(item).not.toHaveProperty("api_key_id");
    }
    expectHistory(
      await json<History>(await http(reader.apiKey, history)),
      jobs,
      reader === successor ? [localJob, httpJob] : [],
    );
  }

  for (const id of jobs) {
    expect(await json(await webRequest(statusPath(id)))).toMatchObject({
      id,
    });
    expect(await (await webRequest(artifactPath(id))).text()).toBe(
      pdf.toString(),
    );
    if (id === remoteJob) {
      expect(renders.job(identity, id)).toMatchObject({ id });
      expect(
        (await renders.artifact(identity, id, "result.pdf")).bytes,
      ).toEqual(pdf);
    } else {
      expect(() => renders.job(identity, id)).toThrow(jobNotFound);
      await expect(
        renders.artifact(identity, id, "result.pdf"),
      ).rejects.toMatchObject(jobNotFound);
      expect(() => renders.delete(identity, id)).toThrow(jobNotFound);
    }
    if (id === localJob || id === httpJob) {
      expect(await localSuccessor.getRenderStatus(id)).toMatchObject({
        result: { job: { id } },
      });
      const { jobTicket } = await json<{ jobTicket: string }>(
        await renew(successor.apiKey, id),
      );
      expect(await json(await http(jobTicket, statusPath(id)))).toMatchObject({
        id,
      });
      expect(await (await http(jobTicket, artifactPath(id))).text()).toBe(
        pdf.toString(),
      );
    } else {
      await expect(localSuccessor.getRenderStatus(id)).rejects.toMatchObject(
        jobNotFound,
      );
      expect((await renew(successor.apiKey, id)).status).toBe(404);
    }
  }

  const retryPath = `/job-tickets/${httpJob}/retry`;
  expect((await http(independent.apiKey, retryPath, "POST")).status).toBe(404);
  const retry = await json<{ job: { id: string } }>(
    await http(successor.apiKey, retryPath, "POST"),
  );
  expect(retry).toMatchObject({
    job: { retryOf: httpJob, projectRevisionId: revisionId },
  });

  const output = join(root, "local-download");
  await localSuccessor.downloadRenderArtifacts(httpJob, output);
  expect(await readFile(join(output, "result.pdf"))).toEqual(pdf);
  const otherLocal = local(independent.apiKey);
  await expect(
    otherLocal.downloadRenderArtifacts(httpJob, output),
  ).rejects.toMatchObject(jobNotFound);
  await expect(otherLocal.deleteRender(httpJob)).rejects.toMatchObject(
    jobNotFound,
  );

  const setScopes = database.raw.prepare(
    "UPDATE api_keys SET scopes_json=? WHERE id=?",
  );
  setScopes.run('["render:create"]', successor.id);
  expect((await http(successor.apiKey, accountHistory)).status).toBe(403);
  for (const [key, denied] of [
    [original, 401],
    [successor, 403],
    [outsider, 404],
  ] as const) {
    expect((await http(key.apiKey, history)).status).toBe(denied);
    expect((await renew(key.apiKey, httpJob)).status).toBe(denied);
    await expect(
      local(key.apiKey).getRenderStatus(httpJob),
    ).rejects.toMatchObject({ status: denied });
  }
  setScopes.run(JSON.stringify(scopes), successor.id);
  for (const path of [statusPath(httpJob), artifactPath(httpJob)]) {
    expect((await http(oldTicket, path)).status).toBe(401);
    expect((await webRequest(path, "outsider")).status).toBe(404);
  }
  expect((await http(oldTicket, statusPath(httpJob), "DELETE")).status).toBe(
    401,
  );
  expect((await webRequest(history, "outsider")).status).toBe(404);
  expect(
    (await webRequest(statusPath(httpJob), "outsider", "DELETE")).status,
  ).toBe(404);

  const renderOnly = { ...identity, scopes: ["mcp:render"] } as const;
  const missingScope = expect.objectContaining({
    code: "INSUFFICIENT_SCOPE",
  }) as Error;
  expect(() =>
    renders.projectRevisionJobs(renderOnly, projectId, revisionId),
  ).toThrow(missingScope);
  expect(() => renders.job(renderOnly, remoteJob)).toThrow(missingScope);
  expect(() =>
    renders.delete({ ...identity, scopes: ["mcp:read"] }, remoteJob),
  ).toThrow(missingScope);
  expect(() =>
    renders.projectRevisionJobs(
      { ...identity, userId: "outsider" },
      projectId,
      revisionId,
    ),
  ).toThrow(expect.objectContaining({ code: "PROJECT_REVISION_NOT_FOUND" }));
  expect(renders.delete(identity, remoteJob)).toMatchObject({ accepted: true });
  expect(await localSuccessor.deleteRender(localJob)).toMatchObject({
    success: true,
  });
  expect(database.jobs.get(httpJob)).toMatchObject({
    api_key_id: original.id,
    status: "succeeded",
  });
  // Automatic cleanup retains the retry's summary. Explicitly deleted Jobs stay hidden.
  const expiredId = retry.job.id;
  const expireJob = database.raw.prepare(
    `UPDATE jobs SET status='deleted',deletion_status='deleted',deleted_at=?,history_expired_at=?
      WHERE id=?`,
  );
  expireJob.run(timestamp, timestamp, expiredId);
  const expiredSummary = (id: string) => ({
    id,
    status: "expired",
    detailAccess: "expired",
    revisionId,
  });
  const expired = { items: [expiredSummary(expiredId)] };
  await expect(
    responseContract("gateway")(
      "GET /api/v1/job-tickets/list",
      await http(successor.apiKey, "/job-tickets/list?status=expired"),
      200,
    ),
  ).resolves.toMatchObject(expired);
  expect(await successorClient.listJobs({ status: "expired" })).toMatchObject(
    expired,
  );
  expect(await localSuccessor.listJobs({ status: "expired" })).toMatchObject({
    result: { page: expired },
  });
  expect(renders.listJobs(identity, { status: "expired" })).toMatchObject(
    expired,
  );
  const ids = (await successorClient.listJobs()).items.map((job) => job.id);
  expect(ids).toContain(expiredId);
  expect(ids).not.toContain(remoteJob);
  expect(ids).not.toContain(localJob);
  expect((await renew(successor.apiKey, expiredId)).status).toBe(404);
  expect(
    await new RendererClient(origin, outsider.apiKey).listJobs(),
  ).toMatchObject({ items: [] });
  keys.revoke(admin, successor.id);
  expect((await renew(successor.apiKey, httpJob)).status).toBe(401);
  expect((await renew(independent.apiKey, httpJob)).status).toBe(404);
  expect(
    (await webRequest(statusPath(httpJob), "owner", "DELETE")).status,
  ).toBe(204);
  expect(database.jobs.get(httpJob)?.status).toBe("deleting");
  // Revoking the key leaves both expired summaries in account history, newest first.
  expireJob.run(timestamp, timestamp, webJob);
  const expiredAfterRevocation = {
    items: [expiredSummary(expiredId), expiredSummary(webJob)],
  };
  expect(renders.listJobs(identity, { status: "expired" })).toMatchObject(
    expiredAfterRevocation,
  );
  const account = new RendererClient(origin, independent.apiKey);
  expect(await account.listJobs({ status: "expired" })).toMatchObject(
    expiredAfterRevocation,
  );
  expect((await account.listJobs()).items.map(({ id }) => id)).not.toContain(
    httpJob,
  );
});

type History = {
  items: Array<{ id: string; detailAccess?: string | undefined }>;
};

function expectHistory(history: History, jobs: string[], readable: string[]) {
  expect(history.items).toHaveLength(jobs.length);
  const expected = new Map(jobs.map((id) => [id, "different_connection"]));
  for (const id of readable) expected.set(id, "available");
  expect(
    new Map(history.items.map((job) => [job.id, job.detailAccess])),
  ).toEqual(expected);
}

async function json<T>(response: Response, status = 200): Promise<T> {
  expect(response.status).toBe(status);
  return response.json() as Promise<T>;
}
