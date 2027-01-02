import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256Hex } from "@latex-renderer/shared";
import { expect, it, onTestFinished } from "vitest";
import gateway from "../apps/gateway-worker/src/index.js";
import { localFontTool } from "./helpers/local-font-tool.js";
import { localFontConnection } from "../packages/contracts/src/font-preparation.js";
import {
  jobStagesSchema,
  renderStageStatusSchema,
  ticketResponseSchema,
  renderApiScopes,
  sourceRenderResponseSchema,
  sourceTicketResponseSchema,
} from "../packages/contracts/src/index.js";
import {
  compactDiagnostics,
  renderDiagnosticsSchema,
  rendererApiAuthoringTools,
} from "../packages/contracts/src/renderer-mcp-definitions.js";
import { zipFiles } from "../packages/renderer-core/src/source-archive.js";
import { openApiOperations } from "./helpers/http-route-contract.js";
import {
  checkFontResponses,
  responseContract,
} from "./helpers/openapi-response.js";
import {
  pipelineDocument,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

const gatewayResponse = responseContract("gateway");
const rendererResponse = responseContract("renderer");

it("distinguishes full and compact diagnostic coverage and nullable counts", () => {
  const validate = gatewayResponse.component("RenderDiagnostics");
  const full = renderDiagnosticsSchema.parse({
    jobId: `job_${"a".repeat(32)}`,
    status: "succeeded",
    engine: "lualatex",
    diagnostics: [
      {
        severity: "warning",
        type: "latex",
        file: null,
        line: null,
        column: null,
        message: "Missing reference",
      },
    ],
    retryable: false,
    logExcerpt: "",
    rawLogResourceUri: null,
    coverage: {
      parser: null,
      storedItems: 1,
      storedListOmitted: 0,
      offset: 0,
      nextOffset: null,
      logStatus: "absent",
      logExcerptTruncated: false,
    },
  });
  const compact = compactDiagnostics(full);
  expect(validate(full)).toBe(true);
  expect(validate(compact)).toBe(true);
  expect(validate({ ...full, logSha256: "a".repeat(64) })).toBe(true);
  expect(validate({ ...full, logSha256: "bad" })).toBe(false);
  expect(validate({ ...compact, logExcerpt: "" })).toBe(false);
  const pageOfSize = (size: number) =>
    compactDiagnostics({
      ...full,
      diagnostics: Array.from({ length: size }).flatMap(() => full.diagnostics),
      coverage: { ...full.coverage, storedItems: size },
    });
  expect(validate(pageOfSize(25))).toBe(true);
  expect(validate(pageOfSize(26))).toBe(false);
  for (const field of ["messageTruncated", "fileTruncated"]) {
    const entry = { ...compact.diagnostics[0], [field]: "wrong" };
    expect(validate({ ...compact, diagnostics: [entry] }), field).toBe(false);
  }
  expect(validate({ ...full, coverage: compact.coverage })).toBe(false);
  expect(validate({ ...compact, coverage: full.coverage })).toBe(false);
  const parser = {
    scannedLines: 3,
    errorsOmitted: 0,
    warningsOmitted: 1,
    messagesTruncated: 0,
  };
  const page = compactDiagnostics({
    ...full,
    coverage: { ...full.coverage, parser, storedItems: 2, nextOffset: 1 },
  });
  expect(page.totals).toBeNull();
  expect(validate(page)).toBe(true);
  for (const field of ["total", "totals", "logOmitted", "entriesOmitted"]) {
    expect(validate({ ...compact, [field]: undefined }), field).toBe(false);
    expect(validate({ ...compact, [field]: "wrong" }), field).toBe(false);
  }
  for (const field of ["errors", "warnings"]) {
    const totals = { ...compact.totals, [field]: -1 };
    expect(validate({ ...compact, totals }), field).toBe(false);
  }
  for (const field of Object.keys(full.coverage)) {
    expect(
      validate({ ...full, coverage: { ...full.coverage, [field]: -1 } }),
      field,
    ).toBe(false);
  }
  for (const field of Object.keys(parser)) {
    const coverage = { ...page.coverage, parser: { ...parser, [field]: -1 } };
    expect(validate({ ...page, coverage }), field).toBe(false);
  }
});

it("documents optional Job stages and required nullable manifest stages", () => {
  const stage = {
    status: "queued",
    completedAt: null,
    errorCode: null,
    errorMessage: null,
  };
  const { pdf, svg } = jobStagesSchema.parse({
    pdf: { ...stage, sha256: null },
    svg: { ...stage, attempt: 1 },
  });
  for (const [response, name, nullable] of [
    [rendererResponse, "Job", false],
    [gatewayResponse, "RenderManifestBase", true],
  ] as const) {
    const schema = response.component(name).schema as { required: string[] };
    expect(schema.required.includes("stages"), name).toBe(nullable);
    const validate = response.component(name + "/properties/stages");
    expect(validate(null), name).toBe(nullable);
    for (const status of renderStageStatusSchema.options) {
      expect(
        validate({ pdf: { ...pdf, status }, svg: { ...svg, status } }),
        name,
      ).toBe(true);
    }
    const completedAt = "2026-01-01T00:00:00Z";
    expect(
      validate({
        pdf: {
          ...pdf,
          status: "succeeded",
          completedAt,
          sha256: "a".repeat(64),
        },
        svg: {
          status: "failed",
          completedAt,
          attempt: 8,
          errorCode: "SVG_GENERATION_FAILED",
          errorMessage: "SVG export failed",
        },
      }),
      name,
    ).toBe(true);
    for (const invalid of [
      { pdf },
      { svg },
      { pdf: stage, svg },
      { pdf, svg: stage },
      { pdf: { ...pdf, status: "unknown" }, svg },
      { pdf: { ...pdf, completedAt: "yesterday" }, svg },
      { pdf: { ...pdf, sha256: "bad" }, svg },
      { pdf, svg: { ...svg, errorCode: 1 } },
      { pdf, svg: { ...svg, errorMessage: 1 } },
      { pdf, svg: { ...svg, attempt: 0 } },
      { pdf, svg: { ...svg, attempt: 9 } },
    ])
      expect(validate(invalid), name).toBe(false);
  }
});

it("identifies unexpected response codes without exposing the error message", async () => {
  const response = Response.json(
    { error: { code: "JOB_NOT_FOUND", message: "private detail" } },
    { status: 404 },
  );
  const check = gatewayResponse(
    "GET /api/v1/job-tickets/{jobId}/manifest",
    response,
    200,
  );
  await expect(check).rejects.toThrow("JOB_NOT_FOUND");
  await expect(check).rejects.not.toThrow("private detail");
  expect(response.bodyUsed).toBe(false);
});

it("validates the unauthenticated error on every protected Gateway operation", async () => {
  const id = "0".repeat(32);
  const env = {
    INTERNAL_API: {
      fetch: () => {
        throw new Error("Unexpected private API call");
      },
    },
  };
  for (const { method, path } of openApiOperations(
    "openapi/gateway.openapi.yaml",
    true,
  )) {
    if (path === "/api/v1/health") continue;
    const url = path.replace(
      /\{(project|revision|job|source|font)Id\}/g,
      (_, kind: string) => `${kind}_${id}`,
    );
    const reply = await gateway.request(url, { method }, env);
    await expect(
      gatewayResponse(`${method} ${path}`, reply, 401),
    ).resolves.toMatchObject({ error: { code: "UNAUTHORIZED" } });
  }
});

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
    error: {
      code: "NOT_FOUND",
      message: "Route not found",
      requestId: privateResponse.headers.get("X-Request-Id"),
    },
  });

  const proxyEnv = {
    INTERNAL_API: {
      fetch: () => {
        throw new Error("Fixture upstream unavailable");
      },
    },
  };
  const operation = "POST /api/v1/projects";
  for (const [status, code, headers] of [
    [415, "UNSUPPORTED_MEDIA_TYPE", {}],
    [411, "LENGTH_REQUIRED", { "Content-Type": "application/json" }],
    [
      413,
      "REQUEST_TOO_LARGE",
      { "Content-Type": "application/json", "Content-Length": "9999999999" },
    ],
    [
      502,
      "GATEWAY_ERROR",
      { "Content-Type": "application/json", "Content-Length": "2" },
    ],
  ] as const) {
    const response = await gateway.request(
      "/api/v1/projects",
      {
        method: "POST",
        body: "{}",
        headers: { Authorization: `Bearer ${f.token}`, ...headers },
      },
      proxyEnv,
    );
    await expect(
      gatewayResponse(operation, response, status),
    ).resolves.toMatchObject({ error: { code } });
  }
  const history = "/api/v1/job-tickets/list";
  await expect(
    gatewayResponse(
      "GET " + history,
      await request("GET", history + "?status=queued"),
      200,
    ),
  ).resolves.toMatchObject({ items: [], nextCursor: null, hasMore: false });
  const project = { displayName: "Response fixture" };
  const projectOperation = "POST /api/v1/projects";
  const create = () =>
    request("POST", "/api/v1/projects", project, "gateway-create-project");
  const created = (await gatewayResponse(
    projectOperation,
    await create(),
    201,
  )) as { id: string };
  const draftOperation = "GET /api/v1/projects/{projectId}/draft";
  const draft = await request("GET", `/api/v1/projects/${created.id}/draft`);
  await expect(gatewayResponse(draftOperation, draft, 200)).resolves.toEqual({
    draft: null,
  });
  const emptyPage = await request(
    "GET",
    `/api/v1/projects/${created.id}/draft?pageSize=1`,
  );
  await expect(
    gatewayResponse(draftOperation, emptyPage, 200),
  ).resolves.toEqual({
    draft: null,
    nextCursor: null,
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
  await gatewayResponse(
    "DELETE /api/v1/projects/{projectId}",
    await request("DELETE", "/api/v1/projects/" + created.id),
    200,
  );
  await expect(
    gatewayResponse(projectOperation, await create(), 410),
  ).resolves.toMatchObject({
    error: { code: "IDEMPOTENT_RESOURCE_GONE" },
  });
  const profiles = await request("GET", "/api/v1/environment/profiles");
  await gatewayResponse("GET /api/v1/environment/profiles", profiles, 200);
});

it("checks Local font preparation through the authenticated Gateway", async () => {
  const f = await localFontTool();
  f.policy();
  const request = gatewayRequest({
    token: f.key.token,
    internalFetch: f.internalFetch,
  });
  const path = "/api/v1/fonts/preparation";
  async function post(body: object) {
    return gatewayResponse(
      "POST " + path,
      await request("POST", path, body),
      200,
    );
  }
  const session = localFontConnection.parse(await post({ action: "connect" }));
  expect(await post({ action: "renew", ...session, sequence: 1 })).toBe(true);
  expect(
    await post({
      action: "call",
      ...session,
      input: {
        action: "result",
        reference: "x".repeat(43),
        digest: "a".repeat(64),
      },
    }),
  ).toEqual({ status: "unknown" });
  expect(await post({ action: "disconnect", ...session })).toBe(true);
});

it("validates ticket, ZIP upload, status, binary download, PDF inspection and job mutation replies", async () => {
  const f = await sourcePipelineFixture(
    {},
    {
      inProcess: true,
      authoringRuntime: `fixture@sha256:${"1".repeat(64)}`,
      authoringScopes: renderApiScopes.filter(
        (scope) =>
          scope !== "render:create" &&
          scope !== "render:read:own" &&
          scope !== "render:fonts:prepare",
      ),
    },
  );
  onTestFinished(f.close);
  const gateway = gatewayRequest(f);
  await gatewayResponse(
    "POST /api/v1/fonts/preparation",
    await gateway("POST", "/api/v1/fonts/preparation", { action: "connect" }),
    403,
  );
  async function check(
    method: string,
    path: string,
    status: number,
    body?: object,
    key?: string,
  ) {
    const operation = path
      .replace(/\?.*$/, "")
      .replace(
        /\b(project|revision|job)_[a-f0-9]{32}\b/g,
        (_, kind: string) => `{${kind}Id}`,
      );
    return gatewayResponse(
      `${method} ${operation}`,
      await gateway(method, path, body, key),
      status,
    );
  }
  const zip = await zipFiles(
    [
      { path: "main.tex", bytes: Buffer.from(pipelineDocument()) },
      { path: "notes.tex", bytes: Buffer.from("% notes") },
    ],
    {
      maxArchiveBytes: 1024,
      maxExtractedBytes: 1024,
      maxFileBytes: 1024,
      maxFiles: 2,
      maxEntries: 2,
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

  await check("GET", "/api/v1/environment", 200);
  await check("GET", "/api/v1/environment/packages/search?query=latex", 503);
  await expect(
    check("POST", "/api/v1/environment/packages/check", 200, {
      names: ["latex"],
    }),
  ).resolves.toMatchObject({
    packages: [
      {
        name: "latex",
        available: false,
        state: "not_checked",
        reason: "no_matching_runtime_inventory",
      },
    ],
  });
  const environment = join(f.root, "environment");
  await mkdir(environment);
  await writeFile(join(environment, "packages.txt"), "helper\n");
  await writeFile(join(environment, "fonts.txt"), "Modern\n");
  for (const [kind, name] of [
    ["packages", "helper"],
    ["fonts", "Modern"],
  ] as const)
    await expect(
      check("GET", `/api/v1/environment/${kind}/search?query=${name}`, 200),
    ).resolves.toMatchObject({
      search: { matches: [name], state: "not_checked" },
    });
  await writeFile(
    join(environment, "document-requirements.json"),
    JSON.stringify({
      version: 1,
      runtime: `fixture@sha256:${"1".repeat(64)}`,
      entries: "package\tlatex\n",
    }),
  );
  await Promise.all([
    writeFile(join(environment, "packages.txt"), "latex\n"),
    writeFile(join(environment, "fonts.txt"), "Latin Modern\n"),
  ]);
  for (const [kind, name] of [
    ["packages", "latex"],
    ["fonts", "Latin Modern"],
  ] as const) {
    await expect(
      check("POST", `/api/v1/environment/${kind}/check`, 200, {
        names: [name],
      }),
    ).resolves.toMatchObject({ [kind]: [{ name, available: true }] });
    await check(
      "GET",
      `/api/v1/environment/${kind}/search?query=${encodeURIComponent(name)}`,
      200,
    );
  }
  const requirementsPath = "/api/v1/environment/requirements/check";
  const requirements = await check("POST", requirementsPath, 200, {
    engine: "lualatex",
    requirements: [{ kind: "package", name: "latex" }],
  });
  const requirementsResult = rendererApiAuthoringTools()
    .check_document_requirements.outputSchema.shape.result.unwrap()
    .parse(requirements);
  await expect(
    gatewayResponse(
      `POST ${requirementsPath}`,
      Response.json({ ...requirementsResult, items: {} }),
      200,
    ),
  ).rejects.toThrow(/\/items must be array/);
  await expect(
    gatewayResponse(
      `POST ${requirementsPath}`,
      Response.json({ ...requirementsResult, items: [{ name: "latex" }] }),
      200,
    ),
  ).rejects.toThrow(/\/items\/0 must have required property 'kind'/);
  await check("POST", "/api/v1/environment/requirements/probe", 200, {
    engine: "lualatex",
    packages: ["latex"],
  });

  const project = (await check("POST", "/api/v1/projects", 201, {
    displayName: "Saved project",
  })) as { id: string };
  const projectPath = `/api/v1/projects/${project.id}`;
  await check("GET", "/api/v1/projects", 200);
  await check("GET", projectPath + "/output-retention", 200);
  await check("PATCH", projectPath + "/output-retention", 200, {
    change: "latest",
  });
  await check("PATCH", projectPath + "/output-retention", 200, {
    change: "cleanup",
  });
  await check("PATCH", projectPath + "/output-retention", 200, {
    change: "release-all",
  });
  await check("GET", projectPath + "/final-version", 200);
  await check("PATCH", projectPath + "/final-version", 200, {
    expectedSelectionRevision: null,
    target: null,
  });
  await check("PATCH", projectPath, 200, { displayName: "Renamed project" });
  const { id: revisionId } = (await check(
    "POST",
    projectPath + "/revisions",
    201,
    {
      sourceId: source.sourceId,
      entrypoint: "main.tex",
      displayName: "First revision",
      originalFilename: "fixture.zip",
      outputs: ["pdf"],
    },
  )) as { id: string };
  const revisionPath = projectPath + "/revisions/" + revisionId;
  await check("GET", projectPath, 200);
  await check("GET", revisionPath + "/jobs", 200);
  await check("GET", revisionPath + "/files", 200);
  await check("GET", revisionPath + "/files?path=main.tex", 200);
  await check("GET", revisionPath + "/files?offset=100", 416);
  expect(await check("GET", revisionPath + "/source.zip", 200)).toEqual(
    Buffer.from(zip),
  );

  await check("GET", projectPath + "/document-state", 200);
  const conditions = {
    expectedVersion: 0,
    entries: [
      { kind: "purpose", basis: "user_specified", text: "Test response" },
    ],
  };
  await check(
    "PATCH",
    projectPath + "/document-state/conditions",
    200,
    conditions,
  );
  await check("PATCH", projectPath + "/document-state/conditions", 409, {
    ...conditions,
    entries: [],
  });
  await check("POST", projectPath + "/document-state/adoption", 200, {
    expectedRevisionId: null,
    revisionId,
  });
  await check("GET", projectPath + "/pdf-reviews", 200);
  await check("GET", projectPath + "/storage-usage", 200);
  await check("POST", projectPath + "/revision-protection", 200, {
    revisionId,
    protected: true,
  });
  const selection = { revisionIds: [revisionId] };
  await check("POST", projectPath + "/revision-cleanup/apply", 409, {
    ...selection,
    planHash: "0".repeat(64),
  });
  await check("POST", projectPath + "/revision-cleanup/plan", 200, selection);
  await check(
    "GET",
    projectPath + "/revision-cleanup/status?planHash=" + "0".repeat(64),
    200,
  );

  await check("POST", projectPath + "/draft/open", 200, { revisionId });
  expect(await check("GET", projectPath + "/draft", 200)).not.toHaveProperty(
    "nextCursor",
  );
  const listing = (query: string, status = 200) =>
    check("GET", projectPath + "/draft?" + query, status);
  for (const query of [
    "pageSize=1.5",
    "pageSize=0",
    "pageSize=51",
    "cursor=",
    "cursor=wrong",
  ])
    await listing(query, 400);
  const firstPage = (await listing("pageSize=1")) as { nextCursor: string };
  expect(firstPage).toMatchObject({
    draft: { version: 1, files: [{ path: "main.tex" }] },
  });
  const continuation = "cursor=" + firstPage.nextCursor;
  expect(await listing(continuation)).toMatchObject({
    draft: { version: 1, files: [{ path: "notes.tex" }] },
    nextCursor: null,
  });
  await check("GET", projectPath + "/draft/file?version=1&path=main.tex", 200);
  const edit = {
    version: 1,
    idempotencyKey: "draft-change-contract",
    files: [{ path: "main.tex", text: pipelineDocument(1, "Revised") }],
  };
  await check("POST", projectPath + "/draft/changes", 200, edit);
  await check("POST", projectPath + "/draft/changes", 200, edit);
  await check("GET", projectPath + "/draft/file?version=1&path=main.tex", 409);
  expect(await listing(continuation, 409)).toMatchObject({
    error: {
      code: "DRAFT_VERSION_CONFLICT",
      currentVersion: 2,
      message: expect.stringContaining("Restart") as unknown,
    },
  });
  const save = {
    version: 2,
    displayName: "Revised",
    idempotencyKey: "draft-save-contract",
  };
  const saved = (await check(
    "POST",
    projectPath + "/draft/save",
    200,
    save,
  )) as {
    revision: { id: string };
  };
  const { revision } = saved;
  expect(await check("POST", projectPath + "/draft/save", 200, save)).toEqual(
    saved,
  );
  await check("POST", projectPath + "/draft/save", 409, {
    ...save,
    displayName: "Changed",
  });
  await check("POST", projectPath + "/revision-diff", 200, {
    before: { revisionId },
    after: { revisionId: revision.id },
    path: "main.tex",
  });
  await check("POST", projectPath + "/draft/preview", 409, { version: 1 });
  const draftPreview = { version: 2, idempotencyKey: "draft-preview-contract" };
  const previewResult = await check(
    "POST",
    projectPath + "/draft/preview",
    200,
    draftPreview,
  );
  await f.runNext();
  expect(
    await check("POST", projectPath + "/draft/preview", 200, draftPreview),
  ).toEqual(previewResult);
  const projectJob = sourceRenderResponseSchema.parse(
    await check(
      "POST",
      revisionPath + "/render",
      201,
      {},
      "project-render-contract",
    ),
  );
  await check(
    "POST",
    revisionPath + "/render",
    200,
    {},
    "project-render-contract",
  );
  await f.runNext();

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
  const replay = ticketResponseSchema.parse(
    await gatewayResponse(
      renderOperation,
      await render("render-contract-0001"),
      200,
    ),
  );
  expect(replay.jobId).toBe(job.jobId);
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
  await expect(
    check("GET", "/api/v1/job-tickets/list?status=succeeded&pageSize=1", 200),
  ).resolves.toMatchObject({ items: [{ status: "succeeded" }] });
  await check("GET", "/api/v1/job-tickets/list?status=invalid", 400);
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

  const target = { jobId: job.jobId, pdfSha256: digest };
  const inspectionInput = { pdfSha256: digest };
  await check("POST", inspectionPath, 200, inspectionInput);
  await check("POST", inspectionPath, 200, { ...inspectionInput, pages: [1] });
  await check("POST", "/api/v1/pdf-inspections/compare", 200, {
    before: target,
    after: target,
  });
  await check("GET", `/api/v1/job-tickets/${job.jobId}/diagnostics`, 200);
  await check("GET", `/api/v1/job-tickets/${job.jobId}/log`, 200);
  await check("GET", `/api/v1/job-tickets/${job.jobId}/manifest`, 200);
  const retryPath = `/api/v1/job-tickets/${job.jobId}/retry`;
  const retry = { idempotencyKey: "contract-job-retry" };
  const firstRetry = await check("POST", retryPath, 200, retry);
  await expect(check("POST", retryPath, 200, retry)).resolves.toEqual(
    firstRetry,
  );
  const projectJobStatus = await transfer(
    "GET",
    `/api/v1/jobs/${projectJob.jobId}/artifacts/result.pdf`,
    projectJob.jobTicket,
  );
  await projectJobStatus.arrayBuffer();
  await check("POST", projectPath + "/pdf-reviews", 200, {
    revisionId,
    jobId: projectJob.jobId,
    pdfSha256: projectJobStatus.headers.get("X-Artifact-SHA256"),
    conditionsVersion: null,
    checks: [{ type: "visual", status: "not_checked" }],
    guideVersion: null,
  });

  const renewal = "POST /api/v1/job-tickets/{jobId}";
  const renewalPath = `/api/v1/job-tickets/${job.jobId}`;
  await gatewayResponse(renewal, await gateway("POST", renewalPath), 200);
  await expect(
    gatewayResponse(renewal, await gateway("POST", renewalPath, {}), 400),
  ).resolves.toMatchObject({ error: { code: "REQUEST_BODY_NOT_ALLOWED" } });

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
  await check("POST", `/api/v1/job-tickets/${pending.jobId}/retry`, 409, {});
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
  const attach = (displayName: string, engine: "xelatex" | "pdflatex") =>
    check("POST", projectPath + "/revisions", 201, {
      sourceId: source.sourceId,
      entrypoint: "main.tex",
      displayName,
      engine,
      originalFilename: "fixture.zip",
      outputs: ["pdf"],
    });
  const unused = (await attach("Unused revision", "xelatex")) as { id: string };
  await attach("Newest revision", "pdflatex");
  const cleanup = { revisionIds: [unused.id] };
  const { planHash } = (await check(
    "POST",
    projectPath + "/revision-cleanup/plan",
    200,
    cleanup,
  )) as { planHash: string };
  const apply = () =>
    check("POST", projectPath + "/revision-cleanup/apply", 200, {
      ...cleanup,
      planHash,
    });
  const result = await apply();
  await expect(apply()).resolves.toEqual(result);
  await expect(
    check(
      "GET",
      projectPath + "/revision-cleanup/status?planHash=" + planHash,
      200,
    ),
  ).resolves.toEqual({ cleanup: result });
  await check("DELETE", projectPath, 200);
  await check("GET", projectPath, 404);
  f.database.settings.upsert(
    "max_user_active_jobs",
    1,
    "fixture",
    new Date().toISOString(),
  );
  await expect(
    check("POST", renderPath, 429, payload, "render-contract-quota"),
  ).resolves.toMatchObject({ error: { code: "USER_QUEUE_LIMIT" } });
  const remove = "DELETE /api/v1/jobs/{jobId}";
  await rendererResponse(
    remove,
    await transfer("DELETE", jobPath, job.jobTicket),
    202,
  );
  f.database.raw.exec("UPDATE users SET role='admin' WHERE id='pipeline_user'");
  await checkFontResponses(
    gatewayResponse,
    "/api/v1",
    source.sourceId,
    gateway,
  );
  gatewayResponse.expectComplete([
    // Checked by the preceding test.
    "GET /api/v1/health",
    "HEAD /api/v1/health",
    // job-archive-download.test.ts
    "GET /api/v1/job-tickets/{jobId}/archive",
    // source-download.test.ts
    "GET /api/v1/sources/downloads/list",
    "GET /api/v1/sources/downloads/{sourceId}",
    "GET /api/v1/sources/downloads/{sourceId}/archive",
    "GET /api/v1/sources/downloads/{sourceId}/file",
  ]);
  rendererResponse.expectComplete();
});

function gatewayRequest(
  f: Pick<
    Awaited<ReturnType<typeof sourcePipelineFixture>>,
    "token" | "internalFetch"
  >,
) {
  return (
    method: string,
    path: string,
    payload?: object,
    idempotency?: string,
  ) => {
    const body =
      payload === undefined || payload instanceof Blob
        ? payload
        : JSON.stringify(payload);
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
                "Content-Type":
                  body instanceof Blob ? body.type : "application/json",
                "Content-Length": String(
                  body instanceof Blob ? body.size : Buffer.byteLength(body),
                ),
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
