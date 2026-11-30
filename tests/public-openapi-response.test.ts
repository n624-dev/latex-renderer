import { sha256Hex } from "@latex-renderer/shared";
import { expect, it, onTestFinished } from "vitest";
import gateway from "../apps/gateway-worker/src/index.js";
import {
  ticketResponseSchema,
  sourceRenderResponseSchema,
  sourceTicketResponseSchema,
} from "../packages/contracts/src/index.js";
import { zipFiles } from "../packages/renderer-core/src/source-archive.js";
import { responseContract } from "./helpers/openapi-response.js";
import {
  pipelineDocument,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

const gatewayResponse = responseContract("gateway");
const rendererResponse = responseContract("renderer");

it("validates real Gateway replies for health, Projects, Drafts, environment and authorization", async () => {
  const f = await sourcePipelineFixture(
    {},
    {
      inProcess: true,
      authoringScopes: ["render:draft:read"],
    },
  );
  onTestFinished(f.close);
  const request = gatewayRequest(f);
  const privatePath = "/internal/v1/projects";

  await gatewayResponse(
    "GET /api/v1/health",
    await request("GET", "/api/v1/health"),
    200,
  );
  await gatewayResponse(
    "HEAD /api/v1/health",
    await request("HEAD", "/api/v1/health"),
    200,
  );
  const privateResponse = await request("GET", privatePath);
  expect(privateResponse.status).toBe(404);
  await expect(privateResponse.json()).resolves.toEqual({
    error: { code: "NOT_FOUND", message: "Route not found" },
  });

  const project = { displayName: "Response fixture" };
  const projectOperation = "POST /api/v1/projects";
  const denied = gateway.request("/api/v1/projects", {
    method: "POST",
    body: JSON.stringify(project),
  });
  await expect(
    gatewayResponse(projectOperation, await denied, 401),
  ).resolves.toMatchObject({ error: { code: "UNAUTHORIZED" } });
  const created = (await gatewayResponse(
    projectOperation,
    await request("POST", "/api/v1/projects", project),
    201,
  )) as { id: string };
  const draftOperation = "GET /api/v1/projects/{projectId}/draft";
  const draft = await request("GET", `/api/v1/projects/${created.id}/draft`);
  await expect(gatewayResponse(draftOperation, draft, 200)).resolves.toEqual({
    draft: null,
  });
  const missing = await request(
    "GET",
    `/api/v1/projects/project_${"0".repeat(32)}/draft`,
  );
  await gatewayResponse(draftOperation, missing, 404);
  const documentState = await request(
    "GET",
    `/api/v1/projects/${created.id}/document-state`,
  );
  await expect(
    gatewayResponse(
      "GET /api/v1/projects/{projectId}/document-state",
      documentState,
      403,
    ),
  ).resolves.toMatchObject({ error: { code: "INSUFFICIENT_SCOPE" } });
  const profiles = await request("GET", "/api/v1/environment/profiles");
  await gatewayResponse("GET /api/v1/environment/profiles", profiles, 200);
});

it("validates ticket, ZIP upload, status, binary download, PDF inspection and job mutation replies", async () => {
  const f = await sourcePipelineFixture(
    {},
    {
      inProcess: true,
      authoringScopes: ["render:pdf:inspect"],
    },
  );
  onTestFinished(f.close);
  const gateway = gatewayRequest(f);
  const zip = await zipFiles(
    [{ path: "main.tex", bytes: Buffer.from(pipelineDocument()) }],
    {
      maxArchiveBytes: 1024,
      maxExtractedBytes: 1024,
      maxFileBytes: 1024,
      maxFiles: 1,
      maxEntries: 1,
      maxDepth: 10,
      maxNameLength: 200,
    },
  );
  const payload = { size: zip.byteLength, sha256: sha256Hex(zip) };
  const put = (path: string, token: string) =>
    transfer("PUT", path, token, zip);
  async function transfer(
    method: string,
    path: string,
    token?: string,
    body?: Uint8Array,
  ) {
    return fetch(f.rendererOrigin + path, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body
          ? {
              "Content-Type": "application/zip",
              "Content-Length": String(body.byteLength),
            }
          : {}),
      },
      ...(body ? { body: new Uint8Array(body) } : {}),
    });
  }
  await gatewayResponse(
    "GET /api/v1/source-tickets",
    await gateway("GET", "/api/v1/source-tickets"),
    200,
  );

  const sourcePath = "/api/v1/source-tickets";
  const sourceOperation = `POST ${sourcePath}`;
  const sourceResponse = await gateway(
    "POST",
    sourcePath,
    payload,
    "source-contract-0001",
  );
  const source = sourceTicketResponseSchema.parse(
    await gatewayResponse(sourceOperation, sourceResponse, 201),
  );
  expect(source.uploadRequired).toBe(true);
  const sourceUpload = `/api/v1/sources/${source.sourceId}/content`;
  const sourceUploadOperation = "PUT /api/v1/sources/{sourceId}/content";
  await expect(
    rendererResponse(
      sourceUploadOperation,
      await transfer("PUT", sourceUpload),
      401,
    ),
  ).resolves.toMatchObject({ error: { code: "UNAUTHORIZED" } });
  if (!source.uploadTicket) throw new Error("Expected Source upload ticket");
  await rendererResponse(
    sourceUploadOperation,
    await put(sourceUpload, source.uploadTicket),
    204,
  );
  await gatewayResponse(
    sourceOperation,
    await gateway("POST", sourcePath, payload, "source-contract-0001"),
    200,
  );

  const renderPath = "/api/v1/render-tickets";
  const renderOperation = `POST ${renderPath}`;
  await gatewayResponse(
    renderOperation,
    await gateway("POST", renderPath, {}),
    400,
  );
  const render = (key: string) => gateway("POST", renderPath, payload, key);
  const job = ticketResponseSchema.parse(
    await gatewayResponse(
      renderOperation,
      await render("render-contract-0001"),
      201,
    ),
  );
  const jobPath = `/api/v1/jobs/${job.jobId}`;
  const jobUpload = "PUT /api/v1/jobs/{jobId}/source";
  await expect(
    rendererResponse(
      jobUpload,
      await put(jobPath + "/source", job.jobTicket),
      403,
    ),
  ).resolves.toMatchObject({ error: { code: "TICKET_SCOPE_MISSING" } });
  await rendererResponse(
    jobUpload,
    await put(jobPath + "/source", job.uploadTicket),
    204,
  );
  await f.runNext();

  const readJob = "GET /api/v1/jobs/{jobId}";
  await rendererResponse(readJob, await transfer("GET", jobPath), 401);
  await rendererResponse(
    readJob,
    await transfer("GET", jobPath, job.jobTicket),
    200,
  );

  const artifact = "GET /api/v1/jobs/{jobId}/artifacts/{path}";
  const pdf = await transfer(
    "GET",
    jobPath + "/artifacts/result.pdf",
    job.jobTicket,
  );
  const digest = pdf.headers.get("X-Artifact-SHA256");
  const bytes = await rendererResponse(artifact, pdf, 200);
  expect(Buffer.isBuffer(bytes) && sha256Hex(bytes)).toBe(digest);
  await rendererResponse(
    artifact,
    await transfer("GET", jobPath + "/artifacts/missing.pdf", job.jobTicket),
    404,
  );

  const preview = "GET /api/v1/jobs/{jobId}/previews/{page}";
  await rendererResponse(
    preview,
    await transfer("GET", jobPath + "/previews/invalid.png", job.jobTicket),
    400,
  );
  await rendererResponse(
    preview,
    await transfer("GET", jobPath + "/previews/page-1.png", job.jobTicket),
    200,
  );
  const inspection = "GET /api/v1/job-tickets/{jobId}/pdf-inspection";
  const inspectionPath = `/api/v1/job-tickets/${job.jobId}/pdf-inspection`;
  await gatewayResponse(inspection, await gateway("GET", inspectionPath), 400);
  await expect(
    gatewayResponse(
      inspection,
      await gateway("GET", `${inspectionPath}?pdfSha256=${digest}`),
      200,
    ),
  ).resolves.toMatchObject({
    jobId: job.jobId,
    pdfSha256: digest,
    state: "not_requested",
  });

  const renewal = "POST /api/v1/job-tickets/{jobId}";
  const renewalPath = `/api/v1/job-tickets/${job.jobId}`;
  await gatewayResponse(renewal, await gateway("POST", renewalPath), 200);
  await expect(gatewayResponse(renewal, await gateway("POST", renewalPath, {}), 400))
    .resolves.toMatchObject({ error: { code: "REQUEST_BODY_NOT_ALLOWED" } });

  const cancel = "POST /api/v1/jobs/{jobId}/cancel";
  await rendererResponse(
    cancel,
    await transfer("POST", jobPath + "/cancel", job.jobTicket),
    409,
  );
  const pending = ticketResponseSchema.parse(
    await gatewayResponse(
      renderOperation,
      await render("render-contract-0002"),
      201,
    ),
  );
  const pendingPath = `/api/v1/jobs/${pending.jobId}`;
  await rendererResponse(
    cancel,
    await transfer("POST", pendingPath + "/cancel", pending.jobTicket),
    202,
  );
  const fromSource = sourceRenderResponseSchema.parse(
    await gatewayResponse(
      renderOperation,
      await gateway(
        "POST",
        renderPath,
        { sourceId: source.sourceId, entrypoint: "main.tex" },
        "render-contract-0003",
      ),
      201,
    ),
  );
  expect(fromSource.jobId).not.toBe(job.jobId);
  const remove = "DELETE /api/v1/jobs/{jobId}";
  await rendererResponse(
    remove,
    await transfer("DELETE", jobPath, job.jobTicket),
    202,
  );
});

function gatewayRequest(f: Awaited<ReturnType<typeof sourcePipelineFixture>>) {
  return (
    method: string,
    path: string,
    payload?: object,
    idempotency?: string,
  ) => {
    const body = payload === undefined ? undefined : JSON.stringify(payload);
    return gateway.request(
      path,
      {
        method,
        headers: {
          Authorization: `Bearer ${f.token}`,
          ...(idempotency ? { "Idempotency-Key": idempotency } : {}),
          ...(body === undefined
            ? {}
            : {
                "Content-Type": "application/json",
                "Content-Length": String(Buffer.byteLength(body)),
              }),
        },
        ...(body === undefined ? {} : { body }),
      },
      {
        INTERNAL_API: {
          fetch: (url, init) => f.internalFetch(new Request(url, init)),
        },
      },
    );
  };
}
