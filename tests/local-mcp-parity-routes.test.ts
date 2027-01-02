import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ApiKeyService } from "@latex-renderer/auth";
import {
  DOCUMENT_CHECKER_VERSION,
  localFontPreparationMessage,
  localFontPreparationScopes,
  localMcpCapabilitiesPreference,
  localMcpProductionPreference,
  localMcpFontEvidencePreference,
  localMcpPdfDetailsPreference,
  localMcpPdfAvailabilityPreference,
  localMcpPdfCheckPreference,
  focusedDiagnosticsPreference,
  fontDiagnosticsPreference,
  localMcpOperationAvailabilityPreference,
  localMcpPreviewLimitsPreference,
  localMcpManifestResourcesPreference,
  localMcpManifestStageDatesPreference,
  localMcpPdfComparisonDatesPreference,
  localMcpDiagnosticsLogDigestPreference,
  localMcpRenderManifestPreference,
  localMcpSplitPdfComparisonPreference,
  localMcpDocumentRequirementsPreference,
  localMcpExternalProcessingPreference,
  storageDiagnosticsPreference,
  type RenderApiScope,
} from "../packages/contracts/src/index.js";
import { rendererApiAuthoringTools } from "../packages/contracts/src/renderer-mcp-definitions.js";
import {
  ProjectOperations,
  RendererDatabase,
  SecurityRepository,
  artifactStoragePath,
} from "@latex-renderer/database";
import { AppError, sha256Hex } from "@latex-renderer/shared";
import { localizedDiagnostic } from "@latex-renderer/shared/diagnostic-locale";
import { terminalDisplayLocale } from "@latex-renderer/shared/locale";
import { authorizeLocalFontPreparation } from "../apps/internal-api/src/local-font-preparation.js";
import { TicketService } from "@latex-renderer/ticket";
import addFormats from "ajv-formats";
import { Ajv2020 } from "ajv/dist/2020.js";
import { createInternalApp } from "../apps/internal-api/src/app.js";
import { createLatexRendererMcpServer } from "../apps/mcp-server/src/server.js";
import { RendererClient } from "../packages/api-client/src/index.js";
import { createMcpOperations } from "../packages/mcp-core/src/index.js";
import {
  gatewayRoute,
  proxyGatewayJson,
} from "../packages/gateway-core/src/index.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import legacyManifestSchema from "./fixtures/legacy-local-mcp-render-manifest.schema.json" with { type: "json" };
import { responseContract } from "./helpers/openapi-response.js";
import {
  assertFactualDescriptions,
  assertToolListingMetadata,
} from "../apps/remote-mcp/testing/catalog.js";
import { connectLocalMcp } from "./helpers/local-mcp.js";
import {
  draftReplyPressureFixture,
  expectAdvertisedStorageOutput,
  expectLegacyStorageOutput,
  seedJobStorageMetadata,
} from "./helpers/storage-diagnostics.js";
import { withoutRequestId } from "./helpers/request-id.js";

const jobId = `job_${"1".repeat(32)}`;
const secondJob = `job_${"2".repeat(32)}`;
const sourceId = `source_${"1".repeat(32)}`;
const runtimeDigest = `sha256:${"a".repeat(64)}`;
const pdfBytes = "%PDF-1.7\n%%EOF\n";
const pdfSha256 = sha256Hex(pdfBytes);
const gatewayResponse = responseContract("gateway");
const legacyManifestAjv = new Ajv2020({ strict: false });
addFormats.default(legacyManifestAjv);
const checkLegacyManifest = legacyManifestAjv.compile(legacyManifestSchema);
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture(withStorage = true) {
  const root = await mkdtemp(join(tmpdir(), "local-mcp-parity-"));
  const database = new RendererDatabase(":memory:");
  cleanups.push(async () => {
    database.close();
    await rm(root, { recursive: true, force: true });
  });
  database.migrate();
  const now = new Date().toISOString();
  const userId = "user_local";
  const serviceAccountId = "service_local";
  const rendererVersion = `renderer@test@${runtimeDigest}`;
  database.users.insertInvitation({
    id: userId,
    displayName: "Local",
    role: "user",
    createdBy: "test",
    timestamp: now,
  });
  database.serviceAccounts.insert({
    id: serviceAccountId,
    ownerUserId: userId,
    name: "Local",
    clientType: "generic",
    timestamp: now,
  });
  const apiKeys = new ApiKeyService(
    database,
    new Map([["v1", Buffer.alloc(32, 5)]]),
    "v1",
  );
  function key(scopes: RenderApiScope[]) {
    const generated = apiKeys.create("render");
    database.apiKeys.insert({
      ...generated,
      serviceAccountId,
      scopes,
      name: generated.id,
      createdAt: now,
      createdBy: "test",
    });
    return generated;
  }
  const scopes: RenderApiScope[] = [
    "render:create",
    "render:read:own",
    "render:pdf:inspect",
  ];
  const original = key(scopes);
  const successor = key(scopes);
  const independent = key(scopes);
  const createOnly = key(["render:create"]);
  const author = key([...scopes, "render:project:read", "render:draft:write"]);
  const readOnly = key(["render:read:own"]);
  const pdfOnly = key(["render:pdf:inspect"]);
  database.sources.insertReserved({
    id: sourceId,
    ownerUserId: userId,
    size: 10,
    sha256: "b".repeat(64),
    storageKey: `sources/${sourceId}/source.zip`,
    timestamp: now,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  database.raw
    .prepare("UPDATE sources SET status='ready' WHERE id=?")
    .run(sourceId);
  function seedJob(id: string, apiKeyId: string) {
    expect(
      database.jobs.insertQueued({
        id,
        apiKeyId,
        userId,
        serviceAccountId,
        rendererVersion,
        sourceId,
        entrypoint: "main.tex",
        timestamp: now,
        outputs: ["pdf", "svg"],
        reservedOutputBytes: 1024,
      }),
    ).toBe(1);
    database.raw
      .prepare("UPDATE jobs SET status='succeeded',completed_at=? WHERE id=?")
      .run(now, id);
  }
  seedJob(jobId, original.id);
  seedJob(secondJob, independent.id);
  database.apiKeys.revoke(original.id, now);
  expect(database.apiKeys.recordRotation(original.id, successor.id)).toBe(true);

  const environmentRoot = join(root, "environment");
  await mkdir(environmentRoot);
  await writeFile(join(environmentRoot, "packages.txt"), "amsmath\ntikz\n");
  await writeFile(join(environmentRoot, "fonts.txt"), "Latin Modern Roman\n");
  const uploadBytes = 1024 * 1024;
  const app = createInternalApp({
    database,
    apiKeys,
    tickets: new TicketService(
      database,
      "latex-renderer",
      "latex-render",
      { kid: "v1", secret: Buffer.alloc(32, 6) },
      [],
    ),
    rendererPublicUrl: "https://renderer.example.test",
    rendererVersion,
    environmentRoot,
    ...(withStorage ? { storageRoot: root } : {}),
    maxUploadBytes: uploadBytes,
    maxOutputBytes: uploadBytes,
    maxQueueLength: 20,
    maxUserStorageBytes: 10 * uploadBytes,
  });
  function request(
    token: string,
    method: string,
    path: string,
    payload?: object,
    prefer?: string,
  ) {
    return app.request(`/internal/v1${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(prefer ? { Prefer: prefer } : {}),
      },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
  }
  async function artifact(
    id: string,
    relativePath: string,
    type: string,
    content: string,
    generation?: number,
  ) {
    const row = {
      id: `artifact_${sha256Hex(id + relativePath).slice(0, 32)}`,
      job_id: id,
      relative_path: relativePath,
      type,
      size: Buffer.byteLength(content),
      sha256: sha256Hex(content),
      created_at: now,
      ...(generation !== undefined && { storage_generation: generation }),
    };
    const path = artifactStoragePath(root, row);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
    database.artifacts.insert(row);
    return row;
  }
  return {
    app,
    apiKeys,
    database,
    environmentRoot,
    rendererVersion,
    request,
    artifact,
    scopes,
    successor,
    independent,
    key,
    createOnly,
    author,
    readOnly,
    pdfOnly,
  };
}

describe("Local MCP parity Internal API routes", () => {
  it("carries each missing private font grant through the gateway and rebuilds Local MCP guidance", async () => {
    const f = await fixture();
    const origin = "https://renderer.example.test";
    const auth = vi.spyOn(f.apiKeys, "authenticate");
    const transport = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) => {
        const request = new Request(input, init);
        const route = gatewayRoute(
          new URL(request.url).pathname,
          request.method,
        );
        if (typeof route !== "object") throw new Error("Missing gateway route");
        return proxyGatewayJson({
          ...route,
          request,
          requestId: "font-tests",
          fetchUpstream: (url, options) =>
            Promise.resolve(f.app.request(url, options)),
        });
      });
    let client = new RendererClient(origin, f.readOnly.token);
    const server = createLatexRendererMcpServer(
      createMcpOperations({ clientFactory: () => Promise.resolve(client) }),
      "test",
    );
    try {
      const mcp = await connectLocalMcp(server);
      const call = () =>
        mcp("tools/call", { name: "list_projects", arguments: {} });
      await expect(call()).resolves.toMatchObject({
        structuredContent: { success: true },
      });
      client = new RendererClient(origin, f.createOnly.token);
      const ordinary = await call();
      expect(ordinary).toMatchObject({
        isError: true,
        structuredContent: {
          error: {
            code: "INSUFFICIENT_SCOPE",
            status: 403,
          },
        },
      });
      expect(JSON.stringify(ordinary)).not.toContain("render:fonts:");
      const required = localFontPreparationScopes;
      const code = "INSUFFICIENT_SCOPE";
      const alternative = { surface: "api_key" };
      const purpose = "local_font_preparation";
      const locale = terminalDisplayLocale(process.env);
      for (const missingScopes of [
        ...required.map((scope) => [scope]),
        [...required],
      ]) {
        const key = f.key(
          required.filter((scope) => !missingScopes.includes(scope)),
        );
        client = new RendererClient(origin, key.token);
        // Substitute only the route's first check. The nested authentication
        // uses the actual key and database, without adding a preparation route.
        auth.mockImplementationOnce((token) =>
          authorizeLocalFontPreparation(f.apiKeys, `Bearer ${token}`, {
            ownerUserId: "user_local",
            scope: "private",
            thirdParty: false,
          }),
        );
        const response = await fetch(origin + "/api/v1/projects", {
          headers: {
            Authorization: `Bearer ${key.token}`,
            "Accept-Language": "ja",
          },
        });
        response.headers.set("X-Request-Id", "font-tests");
        const body = await gatewayResponse(
          "GET /api/v1/projects",
          response,
          403,
        );
        const details = { purpose, missingScopes, alternative };
        const expected = (language: string) =>
          localizedDiagnostic(localFontPreparationMessage, language)
            .replace("{missing}", missingScopes.join(", "))
            .replace("{required}", required.join(", "));
        expect(body).toMatchObject({
          error: { code, message: expected("ja"), details },
        });
        const wire = (body as { error: Record<string, unknown> }).error;
        const poisoned = () =>
          Promise.resolve(
            Response.json(
              { error: { ...wire, message: "private-host", extra: key.token } },
              { status: 403 },
            ),
          );
        transport
          .mockImplementationOnce(poisoned)
          .mockImplementationOnce(poisoned);
        await expect(client.listProjects()).rejects.toMatchObject({
          code,
          status: 403,
          details,
          message: expected("en"),
        });
        const result = await call();
        expect(result).toMatchObject({
          isError: true,
          content: [
            {
              type: "text",
              text: expect.stringContaining(expected(locale)) as unknown,
            },
          ],
          structuredContent: {
            error: { code, status: 403, message: expected(locale) },
          },
        });
        expect(JSON.stringify(result)).not.toMatch(
          /private-host|lrk_|missingScopes|alternative|local_font_preparation/,
        );
      }

      const ordinaryScopes = { missingScopes: ["render:create"], alternative };
      const valid = { purpose, ...ordinaryScopes };
      const secret = "private-host";
      const checkDetails = gatewayResponse.component(
        "LocalFontPreparationDiagnostic",
      );
      expect(checkDetails(valid)).toBe(true);
      const otherPurposes = [
        ordinaryScopes,
        { ...ordinaryScopes, purpose: "list_projects" },
        { ...ordinaryScopes, purpose: [purpose] },
      ];
      for (const details of otherPurposes) {
        expect(checkDetails(details)).toBe(false);
        auth.mockImplementationOnce(() => {
          throw new AppError(
            code,
            "API key lacks the required scope",
            403,
            details,
          );
        });
        const reply = await f.request(f.readOnly.token, "GET", "/projects");
        await expect(reply.json()).resolves.toEqual({
          error: {
            code,
            message: "API key lacks the required scope",
            requestId: expect.any(String) as unknown,
          },
        });
        transport.mockResolvedValueOnce(
          Response.json(
            {
              error: { code, message: secret, details },
            },
            { status: 403 },
          ),
        );
        await expect(client.listProjects()).rejects.toMatchObject({
          code,
          status: 403,
          details: undefined,
        });
      }
      for (const [status, failure, details] of [
        ...otherPurposes.map((details) => [403, code, details] as const),
        [403, code, { ...ordinaryScopes, purpose: secret }],
        [403, code, undefined],
        [403, code, null],
        [403, code, {}],
        [403, code, { purpose, missingScopes: [required[0]] }],
        [403, code, { ...valid, missingScopes: [] }],
        [403, code, { ...valid, missingScopes: required[0] }],
        [403, code, { ...valid, missingScopes: [required[0], required[0]] }],
        [
          403,
          code,
          { ...valid, missingScopes: [required[0], "render:fonts:share"] },
        ],
        [403, code, { ...valid, missingScopes: [secret] }],
        [403, code, { ...valid, alternative: { surface: "web" } }],
        [403, code, { ...valid, alternative: { ...alternative, secret } }],
        [403, code, { ...valid, secret }],
        [401, code, valid],
        [403, "FORBIDDEN", valid],
        [500, "INTERNAL_ERROR", valid],
        [403, "FORBIDDEN", { secret }],
      ] as const) {
        transport.mockResolvedValueOnce(
          Response.json(
            { error: { code: failure, message: secret, details } },
            { status },
          ),
        );
        const result = await call();
        expect(result).toMatchObject({
          isError: true,
          structuredContent: {
            error: {
              code: failure,
              status,
              message: localizedDiagnostic("The operation failed.", locale),
            },
          },
        });
        expect(JSON.stringify(result)).not.toMatch(
          /private-host|render:|missingScopes|alternative|local_font_preparation/,
        );
      }
      auth.mockImplementationOnce(() => {
        throw new AppError(code, secret, 403, { ...valid, secret });
      });
      const invalid = await f.request(f.readOnly.token, "GET", "/projects");
      await expect(invalid.json()).resolves.toEqual({
        error: {
          code,
          message: "The operation failed.",
          requestId: expect.any(String) as unknown,
        },
      });
      const conflict = "DRAFT_VERSION_CONFLICT";
      const message = "Draft version changed";
      auth.mockImplementationOnce(() => {
        throw new AppError(conflict, message, 409, {
          ...ordinaryScopes,
          currentVersion: 7,
        });
      });
      const response = await f.request(f.readOnly.token, "GET", "/projects");
      await expect(response.json()).resolves.toEqual({
        error: {
          code: conflict,
          message,
          currentVersion: 7,
          requestId: expect.any(String) as unknown,
        },
      });
      transport.mockResolvedValueOnce(
        Response.json(
          {
            error: {
              code: conflict,
              message,
              currentVersion: 7,
              details: { ...ordinaryScopes, purpose: "edit_draft", secret },
            },
          },
          { status: 409 },
        ),
      );
      await expect(client.listProjects()).rejects.toMatchObject({
        code: conflict,
        message,
        status: 409,
        details: { currentVersion: 7 },
      });
    } finally {
      transport.mockRestore();
      auth.mockRestore();
      await server.close();
    }
  });

  it("negotiates storage diagnostics through the Local MCP tools and HTTP gateway", async () => {
    const f = await fixture();
    const owner = { type: "user", id: "user_local", userId: "user_local" };
    const { id: projectId } = new ProjectOperations(f.database).create(
      owner,
      "Storage",
    );
    const projectPath = `/api/v1/projects/${projectId}`;
    const storageOperation = "GET /api/v1/projects/{projectId}/storage-usage";
    const editOperation = "POST /api/v1/projects/{projectId}/draft/changes";

    const gateway = async (request: Request) => {
      const route = gatewayRoute(new URL(request.url).pathname, request.method);
      if (typeof route !== "object") throw new Error("Missing gateway route");
      const response = await proxyGatewayJson({
        ...route,
        request,
        requestId: "storage-tests",
        fetchUpstream: (url, init) => Promise.resolve(f.app.request(url, init)),
      });
      // The gateway application adds this header around the shared core.
      response.headers.set("X-Request-Id", "storage-tests");
      return response;
    };
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) => {
        const request = new Request(input, init);
        // Node's HTTP transport supplies this header for a string body.
        if (typeof init?.body === "string")
          request.headers.set(
            "Content-Length",
            String(Buffer.byteLength(init.body)),
          );
        return gateway(request);
      });
    const pressure = draftReplyPressureFixture(f.database);
    const origin = "https://renderer.example.test";
    const http = (path: string, extended: boolean, body?: object) =>
      fetch(origin + projectPath + path, {
        headers: {
          Authorization: `Bearer ${f.author.token}`,
          ...(extended && { Prefer: storageDiagnosticsPreference }),
          ...(body && { "Content-Type": "application/json" }),
        },
        ...(body && { method: "POST", body: JSON.stringify(body) }),
      });
    const internal = (path: string, extended: boolean, body?: object) =>
      f.request(
        f.author.token,
        body === undefined ? "GET" : "POST",
        `/projects/${projectId}${path}`,
        body,
        extended ? storageDiagnosticsPreference : undefined,
      );
    const client = new RendererClient(origin, f.author.token);
    const server = createLatexRendererMcpServer(
      createMcpOperations({ clientFactory: () => Promise.resolve(client) }),
      "test",
    );
    try {
      const mcp = await connectLocalMcp(server);
      const catalogue = await mcp("tools/list", {});
      assertToolListingMetadata(catalogue);
      assertFactualDescriptions(catalogue);
      const call = (name: string, args: Record<string, unknown> = {}) =>
        mcp("tools/call", {
          name,
          arguments: { projectId, ...args },
        }) as Promise<{
          isError?: boolean;
          structuredContent: unknown;
          content: { type: "text"; text: string }[];
        }>;
      const edit = {
        files: [],
        idempotencyKey: "storage-first-edit",
        version: 1,
        engine: "xelatex",
      };
      const revisionId = `revision_${"a".repeat(32)}`;
      f.database.projects.insertRevision({
        id: revisionId,
        projectId,
        sourceId,
        displayName: "Saved",
        originalFilename: "source.zip",
        entrypoint: "main.tex",
        timestamp: new Date().toISOString(),
      });
      f.database.raw
        .prepare("UPDATE sources SET paths_json=? WHERE id=?")
        .run(JSON.stringify(["main.tex"]), sourceId);
      const opened = await call("open_project_draft", { revisionId });
      expect(opened, JSON.stringify(opened.structuredContent)).toMatchObject({
        structuredContent: { success: true },
      });
      const outputBytes = 7;
      f.database.raw
        .prepare(
          "UPDATE jobs SET project_revision_id=?,output_size=? WHERE id=?",
        )
        .run(revisionId, outputBytes, jobId);
      f.database.raw
        .prepare(
          "UPDATE jobs SET project_revision_id=?,status='deleted' WHERE id=?",
        )
        .run(revisionId, secondJob);
      const metadataBytes = seedJobStorageMetadata(f.database, jobId);
      const retainedMetadataBytes = seedJobStorageMetadata(
        f.database,
        secondJob,
      );
      const sourceBytes = 10;
      const legacyJobBytes =
        outputBytes + metadataBytes + retainedMetadataBytes;
      const legacyTotalBytes = sourceBytes + legacyJobBytes;
      const visibleJobBytes = outputBytes + metadataBytes;
      const visibleTotalBytes = sourceBytes + visibleJobBytes;
      expect(f.database.jobs.storageUsageForUser(owner.userId)).toBe(
        legacyTotalBytes,
      );
      const quotaOnly = {
        retainedJobMetadataBytes: retainedMetadataBytes,
        otherInternalBytes: 0,
      };
      const usageTool = "get_project_storage_usage";
      f.database.settings.setUserLimit(
        owner.userId,
        "max_user_active_jobs",
        3,
        false,
      );
      await expect(
        client.runAuthoringOperation(
          usageTool,
          { projectId, storageDiagnostics: "v2" },
          { includeUserLimits: true },
        ),
      ).resolves.toMatchObject({
        activeJobs: {
          used: f.database.jobs.countActiveForUser(owner.userId),
          limit: 3,
        },
        user: { quotaUsedBytes: legacyTotalBytes, quotaOnly },
      });
      for (const extended of [false, true]) {
        const response = await http("/storage-usage", extended);
        const result = await gatewayResponse(storageOperation, response, 200);
        expect(result).not.toHaveProperty("activeJobs");
        const httpOutput = { success: true, operation: usageTool, result };
        expectLegacyStorageOutput(usageTool, httpOutput, !extended);
        const { structuredContent } = await call(
          usageTool,
          extended ? { storageDiagnostics: "v2" } : {},
        );
        expectAdvertisedStorageOutput(catalogue, usageTool, structuredContent);
        expectLegacyStorageOutput(usageTool, structuredContent, !extended);
        const internalResult = await internal("/storage-usage", extended);
        expect(internalResult.status).toBe(200);
        const expectedResult = {
          ...(result as object),
          measuredAt: expect.any(String) as unknown,
        };
        expect(await internalResult.json()).toEqual(expectedResult);
        expect(structuredContent).toEqual({
          ...httpOutput,
          result: expectedResult,
        });
        const expected = {
          project: {
            sourceCount: 1,
            sourceBytes,
            outputBytes,
            reservedOutputBytes: 0,
            previewReservationBytes: 0,
            ...(extended && { jobMetadataBytes: metadataBytes }),
          },
          user: {
            jobAndReservationBytes: extended ? visibleJobBytes : legacyJobBytes,
            totalBytes: extended ? visibleTotalBytes : legacyTotalBytes,
            quotaUsedBytes: legacyTotalBytes,
            ...(extended && {
              jobMetadataBytes: metadataBytes,
              quotaOnly,
              draftReplyQuota: { usedBytes: 0, quotaBytes: 4096 },
            }),
          },
        };
        expect(result).toMatchObject(expected);
        expect(structuredContent).toMatchObject({ result: expected });
      }

      const editTool = "apply_project_changes";
      f.database.settings.upsert(
        "max_user_storage_bytes",
        legacyTotalBytes,
        owner.id,
        new Date().toISOString(),
      );
      const blockedEdit = {
        ...edit,
        files: [{ path: "new.tex", text: "New Draft content" }],
      };
      for (const extended of [false, true]) {
        const expectedQuota = {
          used: legacyTotalBytes,
          maximum: legacyTotalBytes,
          requestedBytes: expect.any(Number) as unknown,
          visible: {
            sourceBytes,
            outputBytes,
            legacyJobSourceBytes: 0,
            reservedOutputBytes: 0,
            previewReservationBytes: 0,
            draftCacheBytes: 0,
            ...(extended && { jobMetadataBytes: metadataBytes }),
          },
          ...(extended && { quotaOnly }),
        };
        const response = await http("/draft/changes", extended, blockedEdit);
        const result = await gatewayResponse(editOperation, response, 429);
        expect(result).toMatchObject({ error: { code: "USER_STORAGE_QUOTA" } });
        expect(result).toHaveProperty(
          "error.details.storageQuota",
          expectedQuota,
        );
        const direct = await internal("/draft/changes", extended, blockedEdit);
        expect(direct.status).toBe(429);
        expect(withoutRequestId(await direct.json())).toEqual(
          withoutRequestId(result),
        );

        const failure = await call(editTool, {
          ...blockedEdit,
          ...(extended && { storageDiagnostics: "v2" }),
        });
        expect(failure).toMatchObject({
          isError: true,
          structuredContent: {
            error: { code: "USER_STORAGE_QUOTA", status: 429 },
          },
        });
        expect(failure.structuredContent).toHaveProperty(
          "error.details.storageQuota",
          expectedQuota,
        );
        expectAdvertisedStorageOutput(
          catalogue,
          editTool,
          failure.structuredContent,
        );
        const text = failure.content[0]?.text;
        expect(text).toContain(
          `Quota usage is ${legacyTotalBytes} of ${legacyTotalBytes} bytes`,
        );
        if (extended) {
          for (const diagnostic of [
            `, Job input metadata ${metadataBytes},`,
            `Quota-only usage in bytes: retained Job input metadata ${retainedMetadataBytes}, other internal usage 0`,
          ]) {
            expect(result).toHaveProperty(
              "error.details.storageUsage",
              expect.stringContaining(diagnostic),
            );
            expect(text).toContain(diagnostic);
          }
        } else {
          const extendedFields = /Job input metadata|Quota-only usage/;
          expect(result).toHaveProperty(
            "error.details.storageUsage",
            expect.not.stringMatching(extendedFields),
          );
          expect(text).not.toMatch(extendedFields);
          expectLegacyStorageOutput(editTool, failure.structuredContent);
        }
      }

      const accepted = await call(editTool, edit);
      expect(accepted.structuredContent).toMatchObject({
        success: true,
        result: {
          projectId,
          baseVersion: 1,
          version: 2,
          changedPaths: [],
          summary: {
            files: [],
            buildSettings: { engine: { before: "lualatex", after: "xelatex" } },
            noOp: false,
          },
        },
      });
      expectLegacyStorageOutput(editTool, accepted.structuredContent);
      const replay = await call(editTool, {
        ...edit,
        storageDiagnostics: "v2",
      });
      expect(replay.structuredContent).toEqual(accepted.structuredContent);
      for (const extended of [false, true]) {
        const httpReplay = await http("/draft/changes", extended, edit);
        const result = await gatewayResponse(editOperation, httpReplay, 200);
        const direct = await internal("/draft/changes", extended, edit);
        expect(direct.status).toBe(200);
        expect(withoutRequestId(await direct.json())).toEqual(
          withoutRequestId(result),
        );
        expect(accepted.structuredContent).toEqual({
          success: true,
          operation: editTool,
          result,
        });
      }

      for (const { status, code, reason, quotaBytes } of [
        {
          status: 429,
          code: "DRAFT_REPLY_STORAGE_QUOTA",
          reason: "account",
          quotaBytes: 4_096,
        },
        {
          status: 503,
          code: "DRAFT_REPLY_STORAGE_RETRY",
          reason: "server",
          quotaBytes: 16_384,
        },
      ]) {
        if (status === 503) pressure.fillServerQuota(6);
        const next = {
          ...edit,
          version: 2,
          idempotencyKey: "storage-next-edit",
        };
        const legacy = await call(editTool, next);
        expect(legacy).toMatchObject({
          isError: true,
          structuredContent: { error: { code, status } },
        });
        expect(legacy.structuredContent).not.toHaveProperty("error.details");
        expectLegacyStorageOutput(editTool, legacy.structuredContent);
        const legacyText = legacy.content[0]?.text;
        expect(legacyText).toContain(code);
        expect(legacyText).not.toMatch(
          /Retained Draft replies|Draft reply limit/,
        );

        const extended = await call(editTool, {
          ...next,
          storageDiagnostics: "v2",
        });
        expect(extended).toMatchObject({
          isError: true,
          structuredContent: { error: { code, status } },
        });
        expect(extended.structuredContent).toHaveProperty("error.details", {
          draftReplyQuota: { usedBytes: 4_096, quotaBytes, reason },
        });
        const extendedText = extended.content[0]?.text;
        expect(extendedText).toContain(
          `Retained Draft replies use 4096 of ${quotaBytes} bytes`,
        );
        expect(extendedText).toContain(
          reason === "account"
            ? "Your account's Draft reply limit blocked this request."
            : "The server-wide Draft reply limit blocked this request.",
        );
        expectAdvertisedStorageOutput(
          catalogue,
          editTool,
          extended.structuredContent,
        );
        expectLegacyStorageOutput(editTool, extended.structuredContent, false);

        for (const versioned of [false, true]) {
          const result = await gatewayResponse(
            editOperation,
            await http("/draft/changes", versioned, next),
            status,
          );
          const direct = await internal("/draft/changes", versioned, next);
          expect(direct.status).toBe(status);
          expect(withoutRequestId(await direct.json())).toEqual(
            withoutRequestId(result),
          );
          expect(result).toHaveProperty("error.code", code);
          if (versioned) {
            expect(result).toHaveProperty("error.details.draftReplyQuota", {
              usedBytes: 4_096,
              quotaBytes,
              reason,
            });
          } else {
            expect(result).not.toHaveProperty("error.details");
          }
        }
      }
    } finally {
      await server.close();
      fetchSpy.mockRestore();
      pressure.restore();
    }
  });

  it("replays accepted Draft edits at capacity and reclaims expired replies after rollback", async () => {
    const f = await fixture();
    const owner = { type: "user", id: "user_local", userId: "user_local" };
    const project = new ProjectOperations(f.database).create(
      owner,
      "Draft reply storage",
    );
    const path = `/projects/${project.id}/draft`;
    const post = (suffix: string, payload: object) =>
      f.request(
        f.author.token,
        "POST",
        path + suffix,
        payload,
        storageDiagnosticsPreference,
      );
    expect((await post("/open", {})).status).toBe(200);

    const limits = {
      replyBytes: 16_384,
      userBytes: 4_096,
      totalBytes: 16_384,
    };
    const records = new SecurityRepository(f.database.raw, limits);
    const write = vi
      .spyOn(f.database.security, "insertIdempotency")
      .mockImplementation((input) => records.insertIdempotency(input));
    const capacity = vi
      .spyOn(f.database.security, "hasDraftReplyCapacity")
      .mockImplementation((...args) => records.hasDraftReplyCapacity(...args));
    const reclaim = vi
      .spyOn(f.database.security, "makeDraftReplyRoom")
      .mockImplementation((...args) => records.makeDraftReplyRoom(...args));
    const reserve = vi.spyOn(f.database.sources, "insertReserved");
    const read = vi.spyOn(f.database.sources, "getOwnedReady");
    try {
      const edit = {
        version: 1,
        idempotencyKey: "draft-settings-reply",
        files: [],
      };
      const accepted = await post("/changes", edit);
      expect(accepted.status).toBe(200);
      const original: unknown = await accepted.json();
      const sourceUsage = f.database.sources.storageUsageForUser(owner.userId);
      const next = { version: 2, idempotencyKey: "draft-next-reply" };
      for (const files of [[], [{ path: "main.tex", text: "Draft notes" }]]) {
        const result = await post("/changes", { ...next, files });
        expect(result.status).toBe(429);
        expect(await result.json()).toMatchObject({
          error: {
            code: "DRAFT_REPLY_STORAGE_QUOTA",
            details: {
              draftReplyQuota: {
                usedBytes: 4_096,
                quotaBytes: limits.userBytes,
                reason: "account",
              },
              storageUsage:
                "Retained Draft replies use 4096 of 4096 bytes in your Draft reply quota.",
            },
          },
        });
      }
      expect(read).not.toHaveBeenCalled();
      expect(reserve).not.toHaveBeenCalled();
      expect(f.database.sources.storageUsageForUser(owner.userId)).toBe(
        sourceUsage,
      );
      expect(
        f.database.drafts.getOwned(project.id, owner.userId),
      ).toMatchObject({
        version: 2,
      });
      expect(await (await post("/changes", edit)).json()).toEqual(original);
      expect(
        f.database.raw
          .prepare(
            "SELECT actor_type, draft_owner_user_id, draft_retained_bytes FROM idempotency_records",
          )
          .all(),
      ).toEqual([
        {
          actor_type: "api_key",
          draft_owner_user_id: owner.userId,
          draft_retained_bytes: 4_096,
        },
      ]);

      // Leave room for the preliminary charge alongside the expired receipt.
      limits.userBytes = 8_192;
      f.database.raw
        .prepare("UPDATE idempotency_records SET expires_at=? WHERE key_hash=?")
        .run("2000-01-01T00:00:00.000Z", sha256Hex(edit.idempotencyKey));
      const draftBefore = f.database.drafts.snapshotOwned(
        project.id,
        owner.userId,
      );
      // The serialized reply exceeds the user budget even after reclamation.
      const files = Array.from({ length: 30 }, (_, index) => ({
        path: `chapters/${"supplement-".repeat(10)}${index}.tex`,
        text: "Supplementary notes",
      }));
      const result = await post("/changes", { ...next, files });
      expect(result.status).toBe(429);
      expect(await result.json()).toMatchObject({
        error: {
          code: "DRAFT_REPLY_STORAGE_QUOTA",
          details: {
            draftReplyQuota: {
              usedBytes: 0,
              quotaBytes: limits.userBytes,
              reason: "account",
            },
          },
        },
      });
      expect(capacity).toHaveLastReturnedWith(true);
      expect(reserve).toHaveBeenCalledTimes(1);
      expect(f.database.sources.storageUsageForUser(owner.userId)).toBe(
        sourceUsage,
      );
      expect(f.database.drafts.snapshotOwned(project.id, owner.userId)).toEqual(
        draftBefore,
      );
      expect(
        f.database.raw
          .prepare("SELECT key_hash FROM idempotency_records")
          .all(),
      ).toEqual([]);
    } finally {
      read.mockRestore();
      reserve.mockRestore();
      reclaim.mockRestore();
      capacity.mockRestore();
      write.mockRestore();
    }
  });

  it("forwards a large accepted Draft reply and its replay through the gateway", async () => {
    const f = await fixture();
    const owner = { type: "user", id: "user_local", userId: "user_local" };
    const project = new ProjectOperations(f.database).create(
      owner,
      "Research collection",
    );
    const path = `/projects/${project.id}/draft`;
    expect(
      (await f.request(f.author.token, "POST", path + "/open", {})).status,
    ).toBe(200);
    const title = '研究資料 "参考" '.repeat(11).trimEnd();
    const directory = Array.from({ length: 9 }, () => title).join("/");
    const files = Array.from({ length: 200 }, (_, index) => ({
      path: `${directory}/${title} ${index}.tex`,
      remove: true,
    }));
    f.database.transaction(() => {
      for (const file of files)
        f.database.drafts.putFile(project.id, {
          path: file.path,
          source_id: sourceId,
          source_path: file.path,
        });
    });

    const body = JSON.stringify({
      version: 1,
      idempotencyKey: "draft-collection-edit",
      files,
    });
    const call = () =>
      proxyGatewayJson({
        request: new Request(
          `https://renderer.example.test/api/v1${path}/changes`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${f.author.token}`,
              "Content-Type": "application/json",
              "Content-Length": String(Buffer.byteLength(body)),
            },
            body,
          },
        ),
        upstreamPath: `/internal/v1${path}/changes`,
        requestId: "draft-collection-edit",
        fetchUpstream: (url, init) => Promise.resolve(f.app.request(url, init)),
      });
    const accepted = await call();
    expect(accepted.status).toBe(200);
    const reply = await accepted.text();
    expect(Buffer.byteLength(reply)).toBeGreaterThan(1024 ** 2);
    expect(JSON.parse(reply) as unknown).toMatchObject({
      baseVersion: 1,
      version: 2,
    });
    const replay = await call();
    expect(replay.status).toBe(200);
    expect(await replay.text()).toBe(reply);
    expect(f.database.drafts.getOwned(project.id, owner.userId)).toMatchObject({
      version: 2,
    });
  });

  it("reports Local MCP operations and preview limits for the authenticated key", async () => {
    const f = await fixture();
    const get = async (token: string, prefer?: string): Promise<unknown> =>
      (
        await proxyGatewayJson({
          request: new Request(
            "https://renderer.example.test/api/v1/environment",
            {
              headers: {
                Authorization: `Bearer ${token}`,
                ...(prefer ? { Prefer: prefer } : {}),
              },
            },
          ),
          upstreamPath: "/internal/v1/environment",
          requestId: "capability-test",
          bodyRequired: false,
          fetchUpstream: async (_url, init) =>
            f.request(
              token,
              "GET",
              "/environment",
              undefined,
              new Headers(init.headers).get("Prefer") ?? undefined,
            ),
        })
      ).json();
    const connection = "capabilities.connection";
    const fonts = f.key(["render:fonts:read"]);
    const report = await get(
      fonts.token,
      localMcpOperationAvailabilityPreference,
    );
    expect(report).toMatchObject({
      operationAvailability: {
        search_fonts: {
          status: "missing_scope",
          missingScopes: ["render:create"],
          alternative: { surface: "api_key" },
        },
        "search_fonts.registered": { status: "available" },
      },
    });
    expect(
      (
        await f.request(
          fonts.token,
          "GET",
          "/environment/fonts/search?query=modern",
        )
      ).status,
    ).toBe(403);
    expect((await f.request(fonts.token, "GET", "/fonts")).status).toBe(200);
    // Reconnecting and refreshing the capability report never grant a scope.
    expect(
      await get(fonts.token, localMcpOperationAvailabilityPreference),
    ).toEqual(report);
    expect(f.database.apiKeys.get(fonts.id)?.scopes_json).toBe(
      '["render:fonts:read"]',
    );
    const reserved = f.key(["render:fonts:prepare"]);
    expect((await f.request(reserved.token, "GET", "/fonts")).status).toBe(403);
    expect(
      (await f.request(reserved.token, "POST", "/fonts/check", {})).status,
    ).toBe(403);
    expect(
      await get(
        f.key(["render:fonts:read", "render:fonts:prepare"]).token,
        localMcpOperationAvailabilityPreference,
      ),
    ).toEqual(report);
    const both = await get(
      f.key(["render:create", "render:fonts:read", "render:project:read"])
        .token,
      localMcpOperationAvailabilityPreference,
    );
    expect(both).toMatchObject({
      operationAvailability: {
        search_fonts: { status: "available" },
        "search_fonts.registered": { status: "available" },
        "search_fonts.check": { status: "available" },
      },
    });
    for (const mode of ["search_fonts.registered", "search_fonts.check"])
      expect(both).not.toHaveProperty(
        connection + ".operations",
        expect.arrayContaining([mode]),
      );
    expect(await get(f.successor.token)).not.toHaveProperty(connection);
    const limited = await get(
      f.createOnly.token,
      localMcpCapabilitiesPreference,
    );
    expect(limited).toHaveProperty(connection + ".previewLimits", {});
    for (const operation of [
      "get_project_revision_file",
      "get_project_revision_diff",
      "apply_project_changes",
      "download_render_artifacts",
      "get_render_preview_sheet",
    ])
      expect(limited).not.toHaveProperty(
        connection + ".operations",
        expect.arrayContaining([operation]),
      );
    f.database.settings.upsert(
      "preview_max_dpi",
      350,
      "owner",
      new Date().toISOString(),
    );
    expect(
      await get(f.author.token, localMcpPreviewLimitsPreference),
    ).toHaveProperty(connection + ".previewLimits.maxDpi", 350);
    const full = await get(f.author.token, localMcpCapabilitiesPreference);
    expect(full).toHaveProperty(connection, {
      operations: expect.arrayContaining([
        "get_project_revision_file",
        "get_project_revision_diff",
        "apply_project_changes",
        "render_project_draft",
        "download_render_artifacts",
        "get_render_preview_pages",
        "get_render_preview_sheet",
      ]) as unknown,
      deliveryModes: ["local_file", "inline_image"],
      previewLimits: {
        selectedPagesPerRequest: 8,
        sheetPagesPerRequest: 4,
        downloadPagesPerRequest: 100,
        inspectionImageBytes: 40_000,
      },
    });
    expect(full).not.toHaveProperty(
      connection + ".operations",
      expect.arrayContaining(["get_render_preview"]),
    );

    const combined = await get(
      f.author.token,
      localMcpOperationAvailabilityPreference,
    );
    expect(combined).toMatchObject({
      capabilities: {
        connection: {
          operations: expect.arrayContaining([
            "get_render_preview_crop",
          ]) as unknown,
          deliveryModes: ["local_file", "inline_image"],
        },
        sourceLimits: { maxZipEntries: expect.any(Number) as unknown },
      },
      operationAvailability: {
        search_fonts: { status: "available" },
        "search_fonts.registered": {
          status: "missing_scope",
          missingScopes: ["render:fonts:read"],
        },
        get_render_preview_crop: { status: "available" },
        get_project_revision_diff: { status: "available" },
        get_render_preview: { status: "local_unsupported" },
      },
    });
    const scoped = await get(
      f.readOnly.token,
      localMcpOperationAvailabilityPreference,
    );
    expect(scoped).toHaveProperty("operationAvailability.upload_source", {
      status: "missing_scope",
      missingScopes: ["render:create"],
      alternative: { surface: "api_key" },
    });
    expect(scoped).not.toHaveProperty("capabilities");
    expect(scoped).toHaveProperty(
      "operationAvailability.get_project_revision_diff",
      {
        status: "missing_scope",
        missingScopes: ["render:project:read"],
        alternative: { surface: "api_key" },
      },
    );
  });

  it("omits storage-dependent operations when Internal API storage is unavailable", async () => {
    const f = await fixture(false);
    const fonts = f.key([
      "render:create",
      "render:fonts:read",
      "render:project:read",
    ]);
    const response = await f.request(
      fonts.token,
      "GET",
      "/environment",
      undefined,
      localMcpOperationAvailabilityPreference,
    );
    expect(await response.json()).toMatchObject({
      operationAvailability: {
        search_fonts: { status: "available" },
        "search_fonts.registered": { status: "server_storage_unavailable" },
        "search_fonts.check": { status: "server_storage_unavailable" },
      },
    });
    const result: unknown = await (
      await f.request(
        f.author.token,
        "GET",
        "/environment",
        undefined,
        localMcpOperationAvailabilityPreference,
      )
    ).json();
    expect(result).toHaveProperty("capabilities.connection.deliveryModes", [
      "local_file",
    ]);
    expect(result).toHaveProperty("capabilities.connection.previewLimits", {
      selectedPagesPerRequest: 8,
      downloadPagesPerRequest: 100,
    });
    expect(result).not.toHaveProperty(
      "capabilities.connection.operations",
      expect.arrayContaining(["get_project_revision_file"]),
    );
    expect(result).not.toHaveProperty(
      "capabilities.connection.operations",
      expect.arrayContaining(["get_project_revision_diff"]),
    );
    expect(result).toHaveProperty(
      "operationAvailability.get_project_revision_diff",
      {
        status: "server_storage_unavailable",
        alternative: { surface: "web" },
      },
    );
  });

  it("gates all environment operations on render:create and queues a deduplicated synthetic probe", async () => {
    const f = await fixture();
    await writeFile(
      join(f.environmentRoot, "document-requirements.json"),
      JSON.stringify({
        version: 1,
        runtime: f.rendererVersion,
        entries: "package\tamsmath\npackage\ttikz\n",
      }),
    );
    const cases = [
      [
        "GET",
        "/environment",
        undefined,
        {
          capabilities: {
            runtimeDigest,
            attachmentImport: false,
            contractVersion: 2,
          },
        },
      ],
      [
        "GET",
        "/environment/profiles",
        undefined,
        { profiles: [{ id: "tagged-ja-v1", state: "not_checked" }] },
      ],
      [
        "POST",
        "/environment/packages/check",
        { names: ["amsmath", "TikZ", "missing"] },
        {
          packages: [
            { name: "amsmath", available: true },
            { name: "TikZ", available: false, suggestedName: "tikz" },
            { name: "missing", available: false },
          ],
        },
      ],
      [
        "GET",
        "/environment/packages/search?query=ams&cursor=0",
        undefined,
        { search: { matches: ["amsmath"] } },
      ],
      [
        "POST",
        "/environment/fonts/check",
        { names: ["Latin Modern Roman"] },
        { fonts: [{ name: "Latin Modern Roman", available: true }] },
      ],
      [
        "GET",
        "/environment/fonts/search?query=modern",
        undefined,
        { search: { matches: ["Latin Modern Roman"] } },
      ],
      [
        "POST",
        "/environment/requirements/check",
        {
          engine: "lualatex",
          requirements: [{ kind: "feature", name: "network" }],
        },
        {
          runtimeDigest,
          items: [{ state: "unsupported_by_sandbox" }],
        },
      ],
      [
        "POST",
        "/environment/requirements/probe",
        { engine: "lualatex", packages: ["amsmath"] },
        {
          runtimeDigest,
          state: "queued",
          scope: "isolated_synthetic_document",
        },
      ],
    ] as const;
    for (const [method, path, payload, expected] of cases) {
      expect(
        (await f.request(f.readOnly.token, method, path, payload)).status,
        path,
      ).toBe(403);
      const response = await f.request(
        f.createOnly.token,
        method,
        path,
        payload,
      );
      expect(response.status, path).toBe(200);
      const result: unknown = await response.json();
      expect(result, path).toMatchObject(expected);
      if (path.endsWith("/probe"))
        expect(
          await (
            await f.request(f.createOnly.token, method, path, payload)
          ).json(),
        ).toEqual(result);
    }
  });

  it("serves both requirements response versions through the gateway", async () => {
    const f = await fixture();
    const tools = rendererApiAuthoringTools();
    const [check, legacyCheck] =
      tools.check_document_requirements.outputSchema.shape.result.unwrap()
        .options;
    const [probe, legacyProbe] =
      tools.probe_document_requirements.outputSchema.shape.result.unwrap()
        .options;
    const viaGateway = async (
      kind: "check" | "probe",
      input: object,
      prefer?: string,
    ) => {
      const path = `/environment/requirements/${kind}`;
      const body = JSON.stringify(input);
      const response = await proxyGatewayJson({
        request: new Request(`https://renderer.example.test/api/v1${path}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${f.createOnly.token}`,
            "Content-Type": "application/json",
            "Content-Length": String(Buffer.byteLength(body)),
            ...(prefer && { Prefer: prefer }),
          },
          body,
        }),
        upstreamPath: `/internal/v1${path}`,
        requestId: "document-requirements-test",
        bodyRequired: true,
        fetchUpstream: async (url, init) =>
          init.method === "HEAD"
            ? f.app.request(url, init)
            : f.request(
                f.createOnly.token,
                "POST",
                path,
                input,
                new Headers(init.headers).get("Prefer") ?? undefined,
              ),
      });
      return gatewayResponse(`POST /api/v1${path}`, response, 200);
    };
    const characters = "AA\u0301";
    await writeFile(
      join(f.environmentRoot, "document-requirements.json"),
      JSON.stringify({
        version: 1,
        runtime: f.rendererVersion,
        entries: "font\tFixture\tBold\t0042",
      }),
    );
    const checkInput = {
      engine: "lualatex",
      requirements: [{ kind: "font", name: "Fixture", characters }],
    };
    const packageInput = {
      engine: "lualatex",
      requirements: [
        { kind: "package", name: "minted" },
        { kind: "package", name: "pythontex" },
        { kind: "package", name: "fixture" },
      ],
    };
    expect(
      check.parse(
        await viaGateway(
          "check",
          packageInput,
          localMcpExternalProcessingPreference,
        ),
      ).items,
    ).toMatchObject([
      {
        state: "not_found",
        externalProcessing: {
          state: "depends_on_use",
          normalUse: "unsupported_by_renderer",
          requires: "shell_escape",
          supportedUse: expect.stringContaining("frozencache=true") as string,
          evidence: "package_documentation",
        },
      },
      {
        externalProcessing: {
          state: "depends_on_use",
          requires: "separate_program",
          supportedUse: null,
        },
      },
      { externalProcessing: { state: "not_checked" } },
    ]);
    // Released clients reject fields that they do not know.
    for (const prefer of [undefined, localMcpDocumentRequirementsPreference]) {
      const reply = (await viaGateway("check", packageInput, prefer)) as {
        items: object[];
      };
      for (const item of reply.items)
        expect(item).not.toHaveProperty("externalProcessing");
    }
    const oldCheck = legacyCheck.parse(await viaGateway("check", checkInput));
    expect(oldCheck).not.toHaveProperty("checkerVersion");
    expect(oldCheck.items[0]).not.toHaveProperty("uncheckedCodePoints");
    expect(
      check.parse(
        await viaGateway(
          "check",
          checkInput,
          localMcpDocumentRequirementsPreference,
        ),
      ),
    ).toMatchObject({
      checkerVersion: DOCUMENT_CHECKER_VERSION,
      items: [
        {
          missingCodePoints: ["U+0041"],
          uncheckedCodePoints: ["U+0041", "U+0301"],
        },
      ],
    });

    const probeInput = {
      engine: "lualatex",
      fontFaces: [{ postScriptName: "Fixture-Bold", characters }],
    };
    const oldProbe = legacyProbe.parse(await viaGateway("probe", probeInput));
    expect(oldProbe).toMatchObject({
      state: "queued",
      evidence: { outcome: "not_checked", reason: "queued" },
    });
    expect(oldProbe).not.toHaveProperty("checkerVersion");
    const preferredProbe = async () =>
      probe.parse(
        await viaGateway(
          "probe",
          probeInput,
          localMcpDocumentRequirementsPreference,
        ),
      );
    expect(await preferredProbe()).toMatchObject({
      probeId: oldProbe.probeId,
      checkerVersion: DOCUMENT_CHECKER_VERSION,
      evidence: {
        fontFaces: [
          {
            glyphs: [
              { sequenceCoverage: "not_checked" },
              { sequenceCoverage: "not_checked" },
            ],
          },
        ],
      },
    });
    const finish = (code: string) =>
      f.database.raw
        .prepare(
          "UPDATE document_probes SET status='failed',result_code=? WHERE id=?",
        )
        .run(code, oldProbe.probeId);
    for (const [code, outcome] of [
      ["DOCUMENT_PROBE_MISSING_IMPORT", "missing_import"],
      ["DOCUMENT_PROBE_INCOMPATIBLE_ENGINE", "incompatible_engine"],
    ] as const) {
      finish(code);
      expect(await preferredProbe()).toMatchObject({
        code,
        evidence: { outcome },
      });
      expect(
        legacyProbe.parse(await viaGateway("probe", probeInput)),
      ).toMatchObject({
        code: "DOCUMENT_PROBE_DID_NOT_COMPILE",
        evidence: { outcome: "load_failed" },
      });
    }
    finish("DOCUMENT_PROBE_TIMEOUT");
    expect(
      legacyProbe.parse(await viaGateway("probe", probeInput)),
    ).toMatchObject({
      evidence: { outcome: "timeout", fontFaces: [{ load: "timeout" }] },
    });
    expect(await preferredProbe()).toMatchObject({
      evidence: {
        outcome: "not_checked",
        reason: "DOCUMENT_PROBE_TIMEOUT",
        fontFaces: [{ load: "not_checked" }],
      },
    });
  });

  it("compares fonts required beforehand with the fonts of the finished PDF", async () => {
    const f = await fixture();
    const pdf = await f.artifact(jobId, "result.pdf", "pdf", pdfBytes);
    // Both faces pass the preliminary check. The PDF contains only one of them.
    await writeFile(
      join(f.environmentRoot, "document-requirements.json"),
      JSON.stringify({
        version: 1,
        runtime: f.rendererVersion,
        entries:
          "font\tHarano Aji Mincho\tRegular\t0041\nfont\tHarano Aji Mincho\tBold\t0041",
      }),
    );
    const font = { kind: "font", name: "Harano Aji Mincho" };
    const requirements = [
      { ...font, style: "Regular" },
      { ...font, style: "Bold", postScriptName: "HaranoAjiMincho-Bold" },
      { ...font, style: "Bold" },
      { ...font, postScriptName: "haranoajimincho-regular" },
      {
        ...font,
        name: "Latin Modern Roman",
        postScriptName: "LMRoman10-Regular",
      },
    ];
    const check = async (token = f.successor.token, renderedPdf = {}) =>
      f.request(
        token,
        "POST",
        "/environment/requirements/check",
        {
          engine: "lualatex",
          requirements,
          renderedPdf: { jobId, pdfSha256, ...renderedPdf },
        },
        localMcpExternalProcessingPreference,
      );
    const fonts = async () => {
      const reply = (await gatewayResponse(
        "POST /api/v1/environment/requirements/check",
        await check(),
        200,
      )) as {
        items: { state: string }[];
        renderedPdfFonts: { items: { state: string; reason: string | null }[] };
      };
      expect(reply.items.slice(0, 3).map(({ state }) => state)).toEqual([
        "installed",
        "installed",
        "installed",
      ]);
      return reply.renderedPdfFonts;
    };
    const states = async () =>
      (await fonts()).items.map(({ state, reason }) => [state, reason]);

    expect((await check(f.createOnly.token)).status).toBe(403);
    expect((await check(f.independent.token)).status).toBe(404);
    expect((await check(undefined, { pdfSha256: "0".repeat(64) })).status).toBe(
      409,
    );
    expect(await fonts()).toMatchObject({
      status: "not_checked",
      observedFonts: [],
      finalQuality: "not_checked",
    });

    const quality = f.database.pdfInspections.request(
      pdf,
      new Date(Date.now() + 60_000).toISOString(),
      new Date().toISOString(),
    );
    const row = (name: string, type: string, encoding: string) =>
      `${name.padEnd(36)} ${type.padEnd(17)} ${encoding.padEnd(16)} yes yes yes      9  0\n`;
    const save = (rows: string, totalPages = 2, truncated = false) =>
      f.database.raw
        .prepare(
          "UPDATE pdf_inspections SET status='ready',result_json=? WHERE id=?",
        )
        .run(
          JSON.stringify({
            coverage: { totalPages },
            checks: {
              "font-info": {
                text: `${"name".padEnd(36)} type              encoding         emb sub uni object ID\n${"-".repeat(36)} ----------------- ---------------- --- --- --- ---------\n${rows}`,
                truncated,
              },
            },
          }),
          quality.id,
        );
    // The first name is wider than its column.
    const listed =
      row(
        "ABCDEF+HaranoAjiMincho-Regular-Identity-H",
        "CID Type 0C",
        "Identity-H",
      ) + row("GHIJKL+LMRoman10-Regular", "Type 1C", "Custom");
    save(listed);
    expect(await fonts()).toEqual({
      jobId,
      pdfSha256,
      status: "compared",
      observedFonts: ["HaranoAjiMincho-Regular", "LMRoman10-Regular"],
      truncated: false,
      items: [
        {
          name: "Harano Aji Mincho",
          style: "Regular",
          state: "listed",
          matchedFonts: ["HaranoAjiMincho-Regular"],
          reason: null,
        },
        {
          name: "Harano Aji Mincho",
          style: "Bold",
          postScriptName: "HaranoAjiMincho-Bold",
          state: "not_listed",
          matchedFonts: [],
          reason: null,
        },
        {
          name: "Harano Aji Mincho",
          style: "Bold",
          state: "not_checked",
          matchedFonts: [],
          reason: "postscript_name_required",
        },
        {
          name: "Harano Aji Mincho",
          postScriptName: "haranoajimincho-regular",
          state: "not_checked",
          matchedFonts: [],
          reason: "similar_font_name",
        },
        {
          name: "Latin Modern Roman",
          postScriptName: "LMRoman10-Regular",
          state: "listed",
          matchedFonts: ["LMRoman10-Regular"],
          reason: null,
        },
      ],
      finalQuality: "not_checked",
    });
    // A font without a usable name could be the missing one.
    for (const [rows, pages, truncated, reason] of [
      [row("[none]", "Type 3", "Custom"), 2, false, "type3_or_unnamed_font"],
      [
        row("Two Words", "TrueType", "WinAnsi"),
        2,
        false,
        "incomplete_font_list",
      ],
      ["", 101, false, "incomplete_font_list"],
      ["", 2, true, "incomplete_font_list"],
    ] as const) {
      save(listed + rows, pages, truncated);
      const found = await states();
      expect(found[0]).toEqual(["listed", null]);
      expect(found[1]).toEqual(["not_checked", reason]);
    }
  });

  it("reports an exhausted probe queue and retries without losing an existing result", async () => {
    const f = await fixture();
    const path = "/environment/requirements/probe";
    const probe = (index: number, extended = true) =>
      f.request(
        f.createOnly.token,
        "POST",
        path,
        {
          engine: "lualatex",
          packages: [`fixture-${index}`],
        },
        extended ? localMcpDocumentRequirementsPreference : undefined,
      );
    const first = (await (await probe(0)).json()) as { probeId: string };
    for (let index = 1; index < 12; index++) {
      expect(await (await probe(index)).json()).toMatchObject({
        state: "queued",
      });
    }
    const busy = await probe(12);
    const legacyBusy = await probe(12, false);
    expect(legacyBusy.status).toBe(503);
    expect(await legacyBusy.json()).toMatchObject({
      error: { code: "DOCUMENT_PROBE_BUSY" },
    });
    const busyResult = await gatewayResponse(`POST /api/v1${path}`, busy, 200);
    expect(busyResult).toMatchObject({
      probeId: null,
      expiresAt: null,
      state: "not_checked",
      checkerVersion: DOCUMENT_CHECKER_VERSION,
      code: "DOCUMENT_PROBE_BUSY",
      evidence: { outcome: "not_checked", reason: "DOCUMENT_PROBE_BUSY" },
    });
    expect(await (await probe(0)).json()).toEqual(first);
    f.database.raw
      .prepare("DELETE FROM document_probes WHERE id=?")
      .run(first.probeId);
    expect(await (await probe(12)).json()).toMatchObject({
      state: "queued",
      requestFingerprint: (busyResult as { requestFingerprint: string })
        .requestFingerprint,
    });
  });

  it("uses the render:create scope and credential lineage for whole-Job retries", async () => {
    const f = await fixture();
    const path = `/jobs/${jobId}/retry`;
    const body = { idempotencyKey: "local-retry-00000001" };
    expect((await f.request(f.readOnly.token, "POST", path, body)).status).toBe(
      403,
    );
    expect(
      (await f.request(f.createOnly.token, "POST", path, body)).status,
    ).toBe(404);
    expect(
      (await f.request(f.independent.token, "POST", path, body)).status,
    ).toBe(404);
    const first = await f.request(f.successor.token, "POST", path, body);
    expect(first.status).toBe(200);
    const result = (await first.json()) as { job: { id: string } };
    expect(result).toMatchObject({
      job: {
        status: "queued",
        sourceId,
        retryOf: jobId,
        outputs: ["pdf", "svg"],
      },
    });
    expect(result.job.id).not.toBe(jobId);
    expect(
      await (await f.request(f.successor.token, "POST", path, body)).json(),
    ).toEqual(result);
    expect(
      (
        await f.request(
          f.successor.token,
          "POST",
          `/jobs/${result.job.id}/retry`,
          {},
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await f.request(
          f.successor.token,
          "POST",
          `/jobs/${result.job.id}/ticket`,
        )
      ).status,
    ).toBe(200);
  });

  it("reads diagnostics, byte or line windows, and manifest only from the same key lineage", async () => {
    const f = await fixture();
    const logText = "one\ntwo\nthree\n";
    const log = await f.artifact(jobId, "compile.log", "log", logText);
    await f.artifact(
      jobId,
      "errors.json",
      "errors",
      JSON.stringify({
        errors: [
          { type: "latex-error", file: "main.tex", line: 1, message: "First" },
        ],
        warnings: [
          {
            type: "latex-warning",
            file: "main.tex",
            line: 2,
            message: "Second",
          },
          {
            type: "latex-warning",
            file: "main.tex",
            line: 3,
            message: "Earlier",
            texPass: { number: 1, isFinal: false },
          },
        ],
      }),
    );
    await f.artifact(jobId, "result.pdf", "pdf", pdfBytes);
    const containerSample = {
      sampledAt: "2026-01-01T00:00:00.000Z",
      memoryPeakBytes: 1024,
      cpuUsageUs: 0,
      ioReadBytes: null,
      ioWriteBytes: null,
      oomKills: 0,
    };
    f.database.jobs.recordStageObservation({
      jobId,
      stage: "pdf",
      generation: 1,
      rendererMs: 7,
      containerSample,
    });
    const cases = [
      [
        "diagnostics?stage=pdf&offset=1&limit=1",
        {
          diagnostics: {
            stage: "pdf",
            diagnostics: [{ message: "Second", severity: "warning" }],
            coverage: { offset: 1, storedItems: 2, nextOffset: null },
            rawLogResourceUri: null,
          },
        },
      ],
      [
        `log?startByte=4&sha256=${log.sha256}`,
        { log: { startByte: 4, text: "two\nthree\n", sha256: log.sha256 } },
      ],
      [
        "log?startLine=3",
        { log: { startLine: 3, startByte: 8, text: "three\n" } },
      ],
      [
        `log?startLine=2&endLine=2&sha256=${log.sha256}`,
        {
          log: {
            jobId,
            stage: "pdf",
            sha256: log.sha256,
            startByte: 4,
            endByte: 8,
            startLine: 2,
            endLine: 2,
            lineRangeComplete: true,
            nextByte: null,
            text: "two\n",
          },
        },
      ],
      [
        "manifest",
        {
          jobId,
          sourceId,
          pdfSha256,
          inputKind: "source_zip",
          schemaVersion: 1,
          workerObservations: [
            {
              stage: "pdf",
              rendererMs: 7,
              containerSample,
              runtimePhaseSeconds: {
                setup: null,
                compile: null,
                pdfinfo: null,
                preview: null,
              },
              workCacheFallbackReason: null,
              containerSampleMissing: false,
            },
          ],
        },
      ],
    ] as const;
    for (const [suffix, expected] of cases) {
      const path = `/jobs/${jobId}/${suffix}`;
      expect((await f.request(f.createOnly.token, "GET", path)).status).toBe(
        403,
      );
      expect((await f.request(f.independent.token, "GET", path)).status).toBe(
        404,
      );
      const response = await f.request(f.successor.token, "GET", path);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject(expected);
    }
    const diagnostics = `/jobs/${jobId}/diagnostics`;
    const focused = await f.request(
      f.successor.token,
      "GET",
      diagnostics,
      undefined,
      focusedDiagnosticsPreference,
    );
    expect(await focused.json()).toMatchObject({
      diagnostics: {
        earlierWarningsOmitted: 1,
        warningsHint: expect.stringContaining(
          "includeEarlierPasses",
        ) as unknown,
        retryable: false,
        retryReason: expect.any(String) as unknown,
        logTool: "read_render_log",
      },
    });
    const all = await f.request(
      f.successor.token,
      "GET",
      diagnostics + "?includeEarlierPasses=true",
      undefined,
      focusedDiagnosticsPreference,
    );
    expect(await all.json()).toMatchObject({
      diagnostics: { earlierWarningsOmitted: 0, coverage: { storedItems: 3 } },
    });
    const legacy = await f.request(f.successor.token, "GET", diagnostics);
    expect(await legacy.json()).not.toHaveProperty("diagnostics.logSha256");
    const preferred = await f.request(
      f.successor.token,
      "GET",
      diagnostics,
      undefined,
      localMcpDiagnosticsLogDigestPreference,
    );
    expect(await preferred.json()).toHaveProperty(
      "diagnostics.logSha256",
      log.sha256,
    );
    const withFonts = await f.request(
      f.successor.token,
      "GET",
      diagnostics,
      undefined,
      fontDiagnosticsPreference,
    );
    expect(await withFonts.json()).toMatchObject({
      diagnostics: { logSha256: log.sha256, missingFonts: [] },
    });
    const compact = await f.request(
      f.successor.token,
      "GET",
      diagnostics + "?offset=1&limit=1",
      undefined,
      "diagnostics-compact",
    );
    const summary: unknown = await compact.json();
    expect(summary).toMatchObject({
      diagnostics: {
        compact: true,
        total: 2,
        totals: { errors: 1, warnings: 1 },
        logOmitted: true,
        entriesOmitted: true,
        diagnostics: [
          { file: "main.tex", line: 2, severity: "warning", message: "Second" },
        ],
      },
    });
    expect(summary).not.toHaveProperty("diagnostics.logExcerpt");
    const offsetOnly = await f.request(
      f.successor.token,
      "GET",
      diagnostics + "?offset=1",
    );
    expect(offsetOnly.status).toBe(416);
    expect(await offsetOnly.json()).toMatchObject({
      error: { code: "DIAGNOSTICS_RANGE" },
    });
    f.database.jobs.recordStageObservation({
      jobId,
      stage: "pdf",
      generation: 2,
      rendererMs: 15,
      containerSample,
      workCacheUsed: true,
      telemetry: {
        runtimePhaseSeconds: { setup: 0, compile: 10 },
        workCacheFallbackReason: "warm_compile_failed",
      },
    });
    const manifest = await f.request(
      f.successor.token,
      "GET",
      `/jobs/${jobId}/manifest`,
    );
    expect(await manifest.json()).toMatchObject({
      workerObservations: [
        {
          generation: 2,
          containerSample,
          runtimePhaseSeconds: {
            setup: 0,
            compile: 10,
            pdfinfo: null,
            preview: null,
          },
          workCacheUsed: true,
          workCacheFallbackReason: "warm_compile_failed",
          containerSampleMissing: false,
        },
      ],
    });
    expect(
      (
        await f.request(
          f.successor.token,
          "GET",
          `/jobs/${jobId}/log?sha256=${"0".repeat(64)}`,
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await f.request(
          f.successor.token,
          "GET",
          `/jobs/${jobId}/log?startByte=1&startLine=2`,
        )
      ).status,
    ).toBe(400);
  });

  it("fingerprints recorded settings independently of input identity and output order", async () => {
    const f = await fixture();
    async function fingerprint() {
      const response = await f.request(
        f.successor.token,
        "GET",
        `/jobs/${jobId}/manifest`,
        undefined,
        localMcpRenderManifestPreference,
      );
      expect(response.status).toBe(200);
      const { settingsFingerprint } = (await response.json()) as {
        settingsFingerprint: string;
      };
      return settingsFingerprint;
    }
    const original = await fingerprint();
    expect(original).toMatch(/^[a-f0-9]{64}$/);
    f.database.raw
      .prepare("UPDATE jobs SET outputs_json=?,source_sha256=? WHERE id=?")
      .run('["svg","pdf"]', "c".repeat(64), jobId);
    expect(await fingerprint()).toBe(original);

    for (const [update, before, after] of [
      ["engine=?", "lualatex", "xelatex"],
      ["outputs_json=?", '["svg","pdf"]', '["pdf"]'],
      ["runtime_digest=?", null, runtimeDigest],
      ["entrypoint=?", "main.tex", "chapter.tex"],
    ] as const) {
      const statement = f.database.raw.prepare(
        `UPDATE jobs SET ${update} WHERE id=?`,
      );
      statement.run(after, jobId);
      expect(await fingerprint()).not.toBe(original);
      statement.run(before, jobId);
      expect(await fingerprint()).toBe(original);
    }

    f.database.jobs.setReproducibility(jobId, "fixed", 1_700_000_000);
    const fixed = await fingerprint();
    expect(fixed).not.toBe(original);
    f.database.raw
      .prepare("UPDATE job_reproducibility SET mode='latest' WHERE job_id=?")
      .run(jobId);
    const latest = await fingerprint();
    expect(latest).not.toBe(fixed);
    f.database.raw
      .prepare(
        "UPDATE job_reproducibility SET epoch_seconds=epoch_seconds+1 WHERE job_id=?",
      )
      .run(jobId);
    expect(await fingerprint()).not.toBe(latest);
  });

  it("keeps the Job settings fingerprint stable across preferences for the same PDF", async () => {
    const f = await fixture();
    await f.artifact(jobId, "result.pdf", "pdf", pdfBytes, 1);
    f.database.jobs.setReproducibility(jobId, "latest", 1_700_000_000);
    const preferences = [
      localMcpRenderManifestPreference,
      localMcpManifestResourcesPreference,
      localMcpManifestStageDatesPreference,
    ];
    const read = async (prefer: string) =>
      gatewayResponse(
        "GET /api/v1/job-tickets/{jobId}/manifest",
        await f.request(
          f.successor.token,
          "GET",
          `/jobs/${jobId}/manifest`,
          undefined,
          prefer,
        ),
        200,
      );
    const before = await read(localMcpManifestStageDatesPreference);
    expect(before).not.toHaveProperty("appliedPdfSettingsFingerprint");
    const { settingsFingerprint } = before as { settingsFingerprint: string };
    expect(settingsFingerprint).toMatch(/^[a-f0-9]{64}$/);
    f.database.jobs.recordStageObservation({
      jobId,
      stage: "pdf",
      generation: 1,
      rendererMs: 1,
      telemetry: {
        runtimePhaseSeconds: {},
        appliedReproducibility: { mode: "latest", epochSeconds: 1_700_000_030 },
      },
    });
    for (const preference of preferences) {
      const manifest = await read(preference);
      expect(manifest).toMatchObject({
        settingsFingerprint,
        canonicalPdf: { sha256: pdfSha256, generation: 1 },
      });
      if (preference === localMcpManifestStageDatesPreference) {
        const { appliedPdfSettingsFingerprint: applied } = manifest as {
          appliedPdfSettingsFingerprint: { version: number; sha256: string };
        };
        expect(applied.version).toBe(1);
        expect(applied.sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(applied.sha256).not.toBe(settingsFingerprint);
      } else {
        expect(manifest).not.toHaveProperty("appliedPdfSettingsFingerprint");
      }
    }
  });

  it("pages retained evidence without hiding collection limits or legacy gaps", async () => {
    const f = await fixture();
    const files = ["a.tex", "b.tex", "c.tex"].map((path) => ({
      path,
      sha256: "f".repeat(64),
    }));
    f.database.raw
      .prepare("UPDATE jobs SET input_file_hashes_json=? WHERE id=?")
      .run(JSON.stringify({ files, truncated: true }), jobId);
    f.database.jobs.recordStageObservation({
      jobId,
      stage: "pdf",
      generation: 3,
      rendererMs: 123,
      telemetry: {
        runtimePhaseSeconds: { compile: 0 },
        recorderResources: {
          evidence: "tex_recorder_final_pass",
          truncated: false,
          items: files.slice(0, 2).map(({ path }) => ({
            scope: "source",
            path,
            inventory: null,
            state: "read",
          })),
        },
      },
    });
    const page = async (offset: number) =>
      gatewayResponse(
        "GET /api/v1/job-tickets/{jobId}/manifest",
        await f.request(
          f.successor.token,
          "GET",
          `/jobs/${jobId}/manifest?limit=1&offset=${offset}`,
        ),
        200,
      );
    expect(await page(1)).toMatchObject({
      page: { offset: 1, limit: 1, nextOffset: 2 },
      production: {
        recorderTrust: "tex_supplied",
        regeneration: "not_checked",
      },
      inputFiles: { files: [files[1]], truncated: true },
      workerObservations: [
        {
          recorderResources: { items: [{ path: "b.tex" }], truncated: false },
          evidence: {
            conditions: null,
            telemetryTruncated: null,
            missing: { queueWaitMs: "not_recorded" },
          },
        },
      ],
    });
    expect(await page(2)).toMatchObject({
      page: { nextOffset: null },
      inputFiles: { files: [files[2]], truncated: true },
      workerObservations: [{ recorderResources: { items: [] } }],
    });
  });
  it("binds installed inventory to the recorded Runtime and separates PDF identity from retention", async () => {
    const f = await fixture();
    const path = `/jobs/${jobId}/manifest`;
    const requestManifest = (prefer?: string, token = f.successor.token) =>
      proxyGatewayJson({
        request: new Request(
          `https://renderer.example.test/api/v1/job-tickets/${jobId}/manifest`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
              ...(prefer && { Prefer: prefer }),
            },
          },
        ),
        upstreamPath: `/internal/v1${path}`,
        requestId: "manifest-test",
        bodyRequired: false,
        fetchUpstream: (_url, init) =>
          Promise.resolve(
            f.request(
              token,
              "GET",
              path,
              undefined,
              new Headers(init.headers).get("Prefer") ?? undefined,
            ),
          ),
      });
    const manifestResponse = async (prefer?: string) =>
      gatewayResponse(
        "GET /api/v1/job-tickets/{jobId}/manifest",
        await requestManifest(prefer),
        200,
      );
    const manifest = () => manifestResponse(localMcpRenderManifestPreference);
    const pdf = await f.artifact(jobId, "result.pdf", "pdf", pdfBytes);
    const appliedReproducibility = {
      mode: "latest",
      epochSeconds: 1_700_000_030,
    } as const;
    f.database.jobs.setReproducibility(jobId, "latest", 1_700_000_000);
    f.database.jobs.recordStageObservation({
      jobId,
      stage: "pdf",
      generation: 1,
      rendererMs: 7,
      queueWaitMs: 10,
      errorCode: null,
      telemetry: {
        runtimePhaseSeconds: {},
        appliedReproducibility,
        recorderResources: {
          evidence: "tex_recorder_final_pass",
          truncated: false,
          items: [
            {
              scope: "runtime",
              path: "/opt/texlive/2026/texmf-dist/fonts/font.otf",
              state: "read",
              inventory: {
                state: "installed",
                packageId: "font-package",
                texLiveRevision: "23",
              },
            },
          ],
        },
      },
    });
    const legacyManifest = await manifestResponse();
    expect(
      checkLegacyManifest(legacyManifest),
      legacyManifestAjv.errorsText(checkLegacyManifest.errors),
    ).toBe(true);
    expect(legacyManifest).not.toHaveProperty("inputFiles");
    expect(legacyManifest).not.toHaveProperty("settingsFingerprint");
    expect(legacyManifest).not.toHaveProperty("canonicalPdf");
    expect(legacyManifest).not.toHaveProperty(
      "workerObservations.0.queueWaitMs",
    );
    expect(await manifest()).not.toHaveProperty("pdfFontResources");
    const resources = () =>
      manifestResponse(localMcpManifestResourcesPreference);
    expect(await resources()).not.toHaveProperty(
      "workerObservations.0.appliedReproducibility",
    );
    expect(
      await manifestResponse(localMcpManifestStageDatesPreference),
    ).toMatchObject({
      reproducibility: { mode: "latest", epochSeconds: 1_700_000_000 },
      workerObservations: [
        {
          stage: "pdf",
          appliedReproducibility,
          recorderResources: { items: [{ state: "read" }] },
        },
      ],
    });
    expect(await resources()).toMatchObject({
      workerObservations: [
        {
          stage: "pdf",
          generation: 1,
          recorderResources: {
            items: [{ state: "read", inventory: { state: "installed" } }],
          },
        },
      ],
      pdfFontResources: { status: "unknown" },
    });
    const quality = f.database.pdfInspections.request(
      pdf,
      new Date(Date.now() + 60_000).toISOString(),
      new Date().toISOString(),
    );
    f.database.raw
      .prepare(
        "UPDATE pdf_inspections SET status='ready',result_json=? WHERE id=?",
      )
      .run(
        JSON.stringify({
          checks: {
            structure: {
              text: "failed\n",
              reasons: ["missing stream"],
              truncated: false,
            },
            "font-info": {
              text:
                "name                                 type              encoding         emb sub uni object ID\n" +
                "------------------------------------ ----------------- ---------------- --- --- --- ---------\n" +
                "ABCDEF+Embedded".padEnd(37) +
                "Type 1            Custom           yes yes yes 1 0\n",
              truncated: false,
            },
          },
        }),
        quality.id,
      );
    // The same account's unrelated read key cannot see the original key's job.
    const unrelated = await requestManifest(
      localMcpPdfAvailabilityPreference,
      f.readOnly.token,
    );
    expect(unrelated.status).toBe(404);
    expect(await unrelated.json()).toMatchObject({
      error: { code: "JOB_NOT_FOUND" },
    });

    // Vary only the active successor's scopes, preserving the job's owner.
    const setScopes = f.database.raw.prepare(
      "UPDATE api_keys SET scopes_json=? WHERE id=?",
    );
    setScopes.run(JSON.stringify(["render:read:own"]), f.successor.id);
    const withoutInspection = await manifestResponse(
      localMcpPdfAvailabilityPreference,
    );
    setScopes.run(JSON.stringify(f.scopes), f.successor.id);
    expect(withoutInspection).toHaveProperty(
      "production.qualityReport.pdfSha256",
      pdfSha256,
    );
    expect(withoutInspection).not.toHaveProperty(
      "production.qualityReport.structure",
    );
    expect(
      (
        await requestManifest(
          localMcpPdfAvailabilityPreference,
          f.pdfOnly.token,
        )
      ).status,
    ).toBe(403);
    expect(await manifestResponse(localMcpPdfDetailsPreference)).toMatchObject({
      production: {
        qualityReport: {
          structure: {
            status: "failed",
            reasons: ["missing stream"],
            truncated: false,
          },
        },
      },
    });
    f.database.raw
      .prepare(
        "UPDATE pdf_inspections SET result_json=json_set(result_json,'$.checks.structure',json(?)) WHERE id=?",
      )
      .run(JSON.stringify({ text: "passed\n", truncated: false }), quality.id);
    expect(await manifestResponse(localMcpPdfCheckPreference)).toMatchObject({
      production: {
        qualityReport: {
          structure: { status: "passed", reasons: [], truncated: false },
        },
      },
    });
    expect(
      await manifestResponse(localMcpPdfDetailsPreference),
    ).not.toHaveProperty("production.qualityReport.structure");
    const unavailable = {
      status: "not_checked",
      reasons: ["Permission denied"],
      truncated: false,
    };
    f.database.raw
      .prepare(
        "UPDATE pdf_inspections SET result_json=json_set(result_json,'$.checks.structure',json(?)) WHERE id=?",
      )
      .run(JSON.stringify({ ...unavailable, text: null }), quality.id);
    expect(
      await manifestResponse(localMcpPdfAvailabilityPreference),
    ).toMatchObject({
      production: { qualityReport: { structure: unavailable } },
    });
    for (const prefer of [
      localMcpPdfDetailsPreference,
      localMcpPdfCheckPreference,
    ]) {
      expect(await manifestResponse(prefer)).not.toHaveProperty(
        "production.qualityReport.structure",
      );
    }
    expect(
      await manifestResponse(localMcpFontEvidencePreference),
    ).not.toHaveProperty("production.qualityReport.structure");
    expect(
      await manifestResponse(localMcpFontEvidencePreference),
    ).toMatchObject({
      fontEvidence: {
        pdf: { items: [{ name: "Embedded", embedded: true, subset: true }] },
      },
    });
    expect(
      await manifestResponse(localMcpProductionPreference),
    ).not.toHaveProperty("fontEvidence");
    expect(await resources()).toMatchObject({
      pdfFontResources: {
        status: "observed",
        evidence: "pdffonts",
        pdfSha256,
        truncated: false,
        items: [
          {
            name: "ABCDEF+Embedded",
            state: "used_in_pdf",
            sourceFile: "unknown",
          },
        ],
      },
    });
    await writeFile(
      join(f.environmentRoot, "document-requirements.json"),
      JSON.stringify({
        version: 1,
        runtime: f.rendererVersion,
        entries: "package\tamsmath\n",
      }),
    );
    expect(await manifest()).toMatchObject({
      inputFiles: null,
      runtimeInventory: null,
      canonicalPdf: { sha256: pdfSha256, generation: null, downloadable: true },
      workerObservations: [{ queueWaitMs: 10, errorCode: null }],
    });
    const setDigest = f.database.raw.prepare(
      "UPDATE jobs SET runtime_digest=? WHERE id=?",
    );
    setDigest.run(runtimeDigest, jobId);
    expect(await manifest()).toMatchObject({
      runtimeInventory: { runtimeDigest, version: 1, scope: "installed" },
    });
    expect(await manifestResponse(localMcpProductionPreference)).toMatchObject({
      production: {
        runtimeSelection: "configured",
        regeneration: "not_checked",
      },
    });
    setDigest.run("sha256:" + "b".repeat(64), jobId);
    f.database.raw
      .prepare("UPDATE jobs SET completed_at=? WHERE id=?")
      .run("2000-01-01T00:00:00.000Z", jobId);
    expect(await manifestResponse(localMcpProductionPreference)).toMatchObject({
      production: {
        runtimeSelection: "different_runtime",
        regeneration: "not_checked",
      },
      runtimeInventory: null,
      canonicalPdf: {
        sha256: pdfSha256,
        generation: null,
        downloadable: false,
      },
      pdfSha256: null,
      artifacts: [],
    });
  });

  it("keeps the PDF source map when its path list exceeds the byte budget", async () => {
    const f = await fixture();
    const pdf = await f.artifact(jobId, "result.pdf", "pdf", pdfBytes);
    const usage = () => f.database.jobs.storageUsageForUser("user_local");
    const before = usage();
    const paths = Array.from(
      { length: 120 },
      (_, index) => `${index}/${"章".repeat(60)}/${"表".repeat(60)}.tex`,
    );
    const sha256 = "f".repeat(64);
    f.database.transaction(() =>
      f.database.artifacts.recordSourceMap(pdf.id, sha256, 10, paths),
    );
    expect(f.database.artifacts.sourceMap(pdf)).toEqual({ sha256, size: 10 });
    expect(usage()).toBe(before);
  });

  it("queues distinct PDF crops, sheets and SyncTeX queries and compares reports only after authorizing both jobs", async () => {
    const f = await fixture();
    const pdf = await f.artifact(jobId, "result.pdf", "pdf", pdfBytes);
    await f.artifact(secondJob, "result.pdf", "pdf", pdfBytes);
    f.database.transaction(() =>
      f.database.artifacts.recordSourceMap(pdf.id, "f".repeat(64), 10, [
        "main.tex",
      ]),
    );
    const path = `/jobs/${jobId}/pdf-inspection`;
    const cases = [
      { page: 1, x: 0, y: 0, width: 1, height: 1 },
      { pages: [2, 1] },
      { pages: [2, 1], longEdgePx: 512 },
      { pages: [1, 2], longEdgePx: 512 },
      { direction: "source_to_pdf", path: "main.tex", line: 5 },
      { direction: "pdf_to_source", page: 1, x: 2, y: 3 },
    ] as const;
    for (const params of cases) {
      const payload = { pdfSha256, params };
      expect(
        (await f.request(f.createOnly.token, "POST", path, payload)).status,
      ).toBe(403);
      expect(
        (await f.request(f.independent.token, "POST", path, payload)).status,
      ).toBe(404);
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await f.request(
          f.successor.token,
          "POST",
          path,
          payload,
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          jobId,
          pdfSha256,
          state: "queued",
        });
      }
    }
    expect(
      f.database.raw
        .prepare(
          "SELECT count(*) AS count FROM pdf_inspections WHERE job_id=? AND params_json IS NOT NULL",
        )
        .get(jobId),
    ).toMatchObject({ count: cases.length });
    expect(
      await (
        await f.request(
          f.successor.token,
          "GET",
          `${path}?pdfSha256=${pdfSha256}`,
        )
      ).json(),
    ).toMatchObject({ state: "not_requested" });
    expect(
      (
        await f.request(f.successor.token, "POST", path, {
          pdfSha256,
          params: { pages: [1, 1] },
        })
      ).status,
    ).toBe(400);
    const before = { jobId, pdfSha256 };
    const compare = "/pdf-inspections/compare";
    expect(
      (
        await f.request(f.readOnly.token, "POST", compare, {
          before,
          after: before,
        })
      ).status,
    ).toBe(403);
    const foreign = { jobId: secondJob, pdfSha256 };
    for (const body of [
      { before, after: foreign },
      { before: foreign, after: before },
    ])
      expect(
        (await f.request(f.successor.token, "POST", compare, body)).status,
      ).toBe(404);
    const response = await f.request(f.successor.token, "POST", compare, {
      before,
      after: before,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      samePdfBytes: true,
      sameEngine: true,
      sourceFileDiff: null,
      renderSettingsDiff: {},
      visual: "not_checked",
      before: { state: "not_requested" },
    });

    const report = {
      checks: {
        versions: { text: "fixture", truncated: false },
        structure: {
          status: "observed",
          text: "requires_review\n",
          reasons: ["broken link"],
          truncated: false,
        },
        "page-rasters": { text: "e".repeat(64), truncated: false },
        "extracted-text": { text: "Example", truncated: false },
      },
    };
    const quality = await f.request(f.successor.token, "POST", path, {
      pdfSha256,
    });
    expect(quality.status).toBe(200);
    const row = f.database.pdfInspections.forArtifact(pdf);
    if (!row) throw new Error("Expected a queued quality report");
    // Simulate the worker publishing an inspection for the exact stored PDF.
    f.database.raw
      .prepare(
        "UPDATE pdf_inspections SET status='ready',result_json=? WHERE id=?",
      )
      .run(JSON.stringify(report), row.id);
    const getReport = async (suffix: string): Promise<unknown> =>
      (
        await f.request(
          f.successor.token,
          "GET",
          `${path}?pdfSha256=${pdfSha256}${suffix}`,
        )
      ).json();
    expect(await getReport("")).not.toHaveProperty(
      "report.checks.structure.reasons",
    );
    expect(await getReport("&details=v2")).toMatchObject({ report });
    const compared = await f.request(f.successor.token, "POST", compare, {
      before,
      after: before,
    });
    expect(compared.status).toBe(200);
    expect(await compared.json()).toMatchObject({
      visual: "same_observation",
      extractedText: "same_observation",
      visualCoverage: { comparedPages: 1, changedPreviewPages: [] },
      before: { state: "ready" },
    });
  });

  it("compares complete PDF rows and visible Job pins independently without requesting an inspection", async () => {
    const f = await fixture();
    const db = f.database.raw;
    db.prepare("UPDATE jobs SET api_key_id=? WHERE id=?").run(
      f.successor.id,
      secondJob,
    );
    const left = await f.artifact(jobId, "result.pdf", "pdf", pdfBytes);
    const right = await f.artifact(
      secondJob,
      "result.pdf",
      "pdf",
      pdfBytes + "\n",
    );
    const compare = async (prefer = localMcpFontEvidencePreference) =>
      gatewayResponse(
        "POST /api/v1/pdf-inspections/compare",
        await f.request(
          f.successor.token,
          "POST",
          "/pdf-inspections/compare",
          {
            before: { jobId, pdfSha256: left.sha256 },
            after: { jobId: secondJob, pdfSha256: right.sha256 },
          },
          prefer,
        ),
        200,
      );
    expect(await compare(localMcpProductionPreference)).not.toHaveProperty(
      "fontDiff",
    );
    expect(await compare()).toMatchObject({
      fontDiff: {
        pdf: {
          before: "not_recorded",
          after: "not_recorded",
          added: [],
          removed: [],
          changed: [],
        },
      },
    });
    expect(
      db.prepare("SELECT count(*) AS n FROM pdf_inspections").get(),
    ).toEqual({ n: 0 });
    function pin(job: string, n: string, userId = "user_local") {
      const id = "font_" + n.repeat(32);
      f.database.fonts.reserve({
        id,
        userId,
        filename: "Example.otf",
        version: n,
        licenseName: "Example",
        licenseText: "Private license",
        faces: "[]",
        sha256: n.repeat(64),
        size: 1,
        charge: 1,
      });
      f.database.fonts.finish(id, "ready");
      db.prepare("INSERT INTO job_fonts(job_id,font_id) VALUES (?,?)").run(
        job,
        id,
      );
      return id;
    }
    db.prepare(
      "UPDATE jobs SET created_at='2000-01-01T00:00:00.000Z' WHERE id=?",
    ).run(jobId);
    const second = pin(secondJob, "2");
    expect(await compare()).toMatchObject({
      fontDiff: {
        pinned: { before: "not_recorded", after: "recorded", added: [] },
      },
    });
    const first = pin(jobId, "1");
    function save(pdf: typeof left, rows: string, truncated = false) {
      const record = f.database.pdfInspections.request(
        pdf,
        new Date(Date.now() + 60000).toISOString(),
        new Date().toISOString(),
      );
      db.prepare(
        "UPDATE pdf_inspections SET status='ready',result_json=? WHERE id=?",
      ).run(
        JSON.stringify({
          version: 4,
          checks: {
            "font-info": {
              text:
                "name type encoding emb sub uni object ID\n---- ---- ---- --- --- --- ----\n" +
                rows.slice(0, 8),
              truncated: true,
            },
          },
          continuations: { "font-info": [{ text: rows.slice(8), truncated }] },
        }),
        record.id,
      );
    }
    save(
      left,
      "ABCDEF+Body TrueType Custom yes yes yes 1 0\nOld Type 1 Custom no no no 2 0\nABCDEF+Same Type 1 Custom yes yes no 3 0\n",
    );
    expect(await compare()).toMatchObject({
      fontDiff: {
        pdf: { before: "recorded", after: "not_recorded", removed: [] },
      },
    });
    save(
      right,
      "UVWXYZ+Same Type 1 Custom yes yes no 1 0\nBody TrueType Custom no no yes 2 0\nNew Type 1 Custom yes no no 3 0\n",
    );
    const result = await compare();
    expect(result).toMatchObject({
      fontDiff: {
        pdf: {
          added: [{ name: "New" }],
          removed: [{ name: "Old" }],
          changed: [
            {
              before: { name: "Body", embedded: true, subset: true },
              after: { name: "Body", embedded: false, subset: false },
            },
          ],
        },
        pinned: {
          changed: [
            {
              before: { id: first, version: "1" },
              after: { id: second, version: "2" },
            },
          ],
        },
      },
    });
    expect(JSON.stringify(result)).not.toContain("Private license");
    save(right, "New Type 1 Custom yes no no 3 0\n", true);
    f.database.users.insertInvitation({
      id: "user_else",
      displayName: "Else",
      role: "user",
      createdBy: "test",
      timestamp: new Date().toISOString(),
    });
    const hidden = pin(secondJob, "3", "user_else");
    const incomplete = await compare();
    expect(JSON.stringify(incomplete)).not.toContain(hidden);
    expect(incomplete).toMatchObject({
      fontDiff: {
        pdf: { after: "partial", added: [], removed: [], changed: [] },
        pinned: { after: "not_recorded", added: [], removed: [], changed: [] },
      },
    });
  });

  it("compares metadata and paged page observations independently", async () => {
    const f = await fixture();
    f.database.raw
      .prepare("UPDATE jobs SET api_key_id=? WHERE id=?")
      .run(f.successor.id, secondJob);
    const left = await f.artifact(jobId, "result.pdf", "pdf", pdfBytes);
    const right = await f.artifact(
      secondJob,
      "result.pdf",
      "pdf",
      pdfBytes + "\n",
    );
    const report = (
      title: string,
      size: number,
      xmp = "",
      omitTail = false,
    ) => {
      // Text inside the Info dictionary can contain lines that look like
      // structural output. The real page block follows them.
      const heading = `Title: ${title}\nPages: 9\nEncrypted: no\nPage 1 size: 999 x 999 pts\n`;
      const pages = `Pages: 1\nEncrypted: no\nPage    1 size: ${size} x 792 pts\nPage    1 rot: 0\nFile size: ${1000 + size} bytes\nOptimized: no\nPDF version: 1.7\nPDF subtype: PDF/A-2\n`;
      return {
        checks: {
          "page-info": { text: heading, truncated: true },
          "pdf-info-metadata": { text: `Title: ${title}\n`, truncated: false },
          "pdf-xmp-metadata": { text: xmp, truncated: false },
        },
        continuations: {
          "page-info": [{ text: pages, truncated: omitTail }],
        },
      };
    };
    const save = (pdf: typeof left, data: ReturnType<typeof report>) => {
      const row = f.database.pdfInspections.request(
        pdf,
        new Date(Date.now() + 60_000).toISOString(),
        new Date().toISOString(),
      );
      f.database.raw
        .prepare(
          "UPDATE pdf_inspections SET status='ready',result_json=? WHERE id=?",
        )
        .run(JSON.stringify(data), row.id);
    };
    const compare = async (prefer?: string) => {
      const result = await f.request(
        f.successor.token,
        "POST",
        "/pdf-inspections/compare",
        {
          before: { jobId, pdfSha256: left.sha256 },
          after: { jobId: secondJob, pdfSha256: right.sha256 },
        },
        prefer,
      );
      expect(result.status).toBe(200);
      return result.json() as Promise<unknown>;
    };

    save(left, report("Baseline", 612));
    save(right, report("Different title", 612));
    expect(await compare()).not.toHaveProperty("pdfMetadata");
    expect(await compare(localMcpSplitPdfComparisonPreference)).toMatchObject({
      pdfMetadata: "changed_observation",
      pageInfo: "same_observation",
    });
    save(right, report("Baseline", 600));
    expect(await compare(localMcpSplitPdfComparisonPreference)).toMatchObject({
      pdfMetadata: "same_observation",
      pageInfo: "changed_observation",
    });
    save(right, report("Baseline", 612, "<xmp>changed</xmp>", true));
    expect(await compare(localMcpSplitPdfComparisonPreference)).toMatchObject({
      pdfMetadata: "changed_observation",
      pageInfo: "not_checked",
    });
  });

  it("reports a legacy latest versus fixed mode change with missing epoch evidence", async () => {
    const f = await fixture();
    f.database.raw
      .prepare("UPDATE jobs SET api_key_id=? WHERE id=?")
      .run(f.successor.id, secondJob);
    await f.artifact(jobId, "result.pdf", "pdf", pdfBytes);
    await f.artifact(secondJob, "result.pdf", "pdf", pdfBytes, 1);
    const epoch = 1_700_000_000;
    f.database.raw
      .prepare(
        "INSERT INTO job_reproducibility(job_id,mode,epoch_seconds) VALUES (?, 'latest', ?)",
      )
      .run(jobId, epoch);
    f.database.jobs.setReproducibility(secondJob, "fixed", epoch);
    f.database.jobs.recordStageObservation({
      jobId: secondJob,
      stage: "pdf",
      generation: 1,
      rendererMs: 1,
      telemetry: {
        runtimePhaseSeconds: {},
        appliedReproducibility: { mode: "fixed", epochSeconds: epoch },
      },
    });
    const before = { jobId, pdfSha256 };
    const after = { jobId: secondJob, pdfSha256 };
    const compare = async (prefer: string, left = before) =>
      gatewayResponse(
        "POST /api/v1/pdf-inspections/compare",
        await f.request(
          f.successor.token,
          "POST",
          "/pdf-inspections/compare",
          { before: left, after },
          prefer,
        ),
        200,
      );
    const dateProfile = {
      before: { mode: "latest", epochSeconds: epoch },
      after: { mode: "fixed", epochSeconds: epoch },
    };
    expect(await compare(localMcpPdfComparisonDatesPreference)).toMatchObject({
      renderSettingsDiff: { dateProfile },
      appliedDateComparison: {
        status: "not_checked",
        beforeEpochSeconds: null,
        afterEpochSeconds: epoch,
      },
    });
    expect(
      await compare(localMcpPdfComparisonDatesPreference, after),
    ).toMatchObject({
      appliedDateComparison: {
        status: "same_observation",
        beforeEpochSeconds: epoch,
        afterEpochSeconds: epoch,
      },
    });
    expect(await compare(localMcpProductionPreference)).toMatchObject({
      executionComparison: {
        before: null,
        after: null,
        regeneration: "not_checked",
      },
    });
    const legacy = await compare(localMcpSplitPdfComparisonPreference);
    expect(legacy).not.toHaveProperty("executionComparison");
    expect(legacy).toMatchObject({ renderSettingsDiff: { dateProfile } });
    expect(legacy).not.toHaveProperty("appliedDateComparison");
  });

  it("polls individual PNG previews in order through the owned PDF inspection route", async () => {
    const f = await fixture();
    const pdf = await f.artifact(jobId, "result.pdf", "pdf", pdfBytes);
    const ready = await f.artifact(
      jobId,
      "previews/page-1.png",
      "preview",
      "png",
    );
    f.database.previews.register({
      job_id: jobId,
      pdf_artifact_id: pdf.id,
      pdf_sha256: pdf.sha256,
      page_count: 3,
      runtime_image: "fixture",
      created_at: pdf.created_at,
    });

    const path = `/jobs/${jobId}/pdf-inspection`;
    const input = { pdfSha256, pages: [2, 1, 4] };
    const post = (token: string, body: object = input) =>
      f.request(token, "POST", path, body);
    expect((await post(f.createOnly.token)).status).toBe(403);
    expect((await post(f.readOnly.token)).status).toBe(403);
    expect((await post(f.independent.token)).status).toBe(404);
    const wrongPdf = await post(f.successor.token, {
      ...input,
      pdfSha256: "0".repeat(64),
    });
    expect(wrongPdf.status).toBe(409);
    expect(await wrongPdf.json()).toMatchObject({
      error: { code: "PDF_CHECKSUM_MISMATCH" },
    });
    expect(
      (await post(f.successor.token, { ...input, pages: [2, 2] })).status,
    ).toBe(400);
    expect(
      (await post(f.successor.token, { ...input, params: { pages: [1] } }))
        .status,
    ).toBe(400);
    expect(f.database.previews.get(jobId, 2)).toBeUndefined();

    const first = await post(f.successor.token);
    expect(first.status).toBe(200);
    const result: unknown = await first.json();
    expect(result).toMatchObject({
      jobId,
      pdfSha256,
      pageCount: 3,
      pages: [
        { page: 2, state: "pending", retryable: true },
        { page: 1, state: "ready", sha256: ready.sha256, resourceUri: null },
        { page: 4, state: "unavailable", retryable: false },
      ],
    });
    const queued = f.database.previews.get(jobId, 2);
    expect(queued).toMatchObject({ status: "queued" });
    const poll = await post(f.successor.token);
    expect(poll.status).toBe(200);
    expect(await poll.json()).toEqual(result);
    expect(f.database.previews.get(jobId, 2)).toEqual(queued);
  });
});

describe("Local MCP parity Gateway allowlist", () => {
  const job = `/job-tickets/${jobId}`;
  const routes = [
    ["GET", "/environment"],
    ["GET", "/environment/profiles"],
    ["POST", "/environment/packages/check"],
    ["GET", "/environment/packages/search"],
    ["POST", "/environment/fonts/check"],
    ["GET", "/environment/fonts/search"],
    ["POST", "/environment/requirements/check"],
    ["POST", "/environment/requirements/probe"],
    ["POST", `${job}/retry`],
    ["GET", `${job}/diagnostics`],
    ["GET", `${job}/log`],
    ["GET", `${job}/manifest`],
    ["GET", `${job}/pdf-inspection`],
    ["POST", `${job}/pdf-inspection`],
    ["POST", "/pdf-inspections/compare"],
  ];
  it.each(routes)(
    "forwards %s %s and rejects an unsupported method",
    (method, path) => {
      expect(gatewayRoute(`/api/v1${path}`, method)).toEqual({
        upstreamPath: `/internal/v1${path.replace("/job-tickets/", "/jobs/")}`,
        bodyRequired: method === "POST",
        idempotencyRequired: false,
      });
      expect(gatewayRoute(`/api/v1${path}`, "PATCH")).toBe(
        "method-not-allowed",
      );
    },
  );

  it("does not allow arbitrary subroutes or job IDs", () => {
    expect(
      gatewayRoute("/api/v1/environment/packages/remove", "POST"),
    ).toBeUndefined();
    expect(gatewayRoute("/api/v1/pdf-inspections", "GET")).toBeUndefined();
    expect(gatewayRoute("/api/v1/job-tickets/wrong/log", "GET")).toBe(
      "invalid-job",
    );
    expect(gatewayRoute(`/api/v1${job}/artifacts`, "GET")).toBe("invalid-job");
  });

  it("preserves query parameters and forwards a supported requirement request larger than the ticket body limit", async () => {
    const authorization = `Bearer lrk_${"a".repeat(32)}_${"A".repeat(43)}`;
    const logUrl = `https://example.test/api/v1${job}/log?stage=svg&startLine=5`;
    const body = JSON.stringify({
      engine: "lualatex",
      requirements: Array.from({ length: 32 }, () => ({
        kind: "font",
        name: "Font",
        characters: "あ".repeat(100),
      })),
    });
    const cases = [
      [
        new Request(logUrl, { headers: { Authorization: authorization } }),
        `/internal/v1/jobs/${jobId}/log`,
        false,
      ],
      [
        new Request(
          "https://example.test/api/v1/environment/requirements/check",
          {
            method: "POST",
            headers: {
              Authorization: authorization,
              "Content-Type": "application/json",
              "Content-Length": String(Buffer.byteLength(body)),
            },
            body,
          },
        ),
        "/internal/v1/environment/requirements/check",
        true,
      ],
    ] as const;
    for (const [request, upstreamPath, bodyRequired] of cases) {
      const response = await proxyGatewayJson({
        request,
        upstreamPath,
        bodyRequired,
        requestId: "test",
        fetchUpstream: async (url, init) => {
          if (init.method === "HEAD")
            return new Response(null, {
              headers: {
                "X-Renderer-Access": "open",
                "X-Renderer-Generation": "initial",
              },
            });
          expect(url.pathname).toBe(upstreamPath);
          expect(url.search).toBe(new URL(request.url).search);
          if (bodyRequired)
            expect(await new Response(init.body).text()).toBe(body);
          return Response.json({ forwarded: true });
        },
      });
      expect(await response.json()).toEqual({ forwarded: true });
    }
  });
});
