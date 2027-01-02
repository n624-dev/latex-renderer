import { createHash, createPublicKey, sign } from "node:crypto";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { signedIngressTlsFixture } from "./fixtures/server-ingress.js";
import { createAgent } from "../apps/public-mcp-agent/src/agent.js";
import {
  legacyGateway,
  legacyRequest,
  legacyResponse,
} from "../apps/public-mcp-gateway/testing/v178-pairing.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RendererDatabase } from "@latex-renderer/database";
import { fontDeclaration, fontFile } from "./helpers/fonts.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it, vi } from "vitest";
import { RelayRpc } from "@latex-renderer/shared/relay-rpc";
import type { ResourceLimits } from "@latex-renderer/shared";
import {
  attachmentRelayVersion,
  rendererRelayAgentPaths,
  rendererRelayOperationPath,
  rendererRelayRequestSchema,
  rendererRelaySocketMessage,
  rendererRelayVersion,
  rendererMcpToolPolicies,
  type RendererMcpScope,
  type RendererRelayDownloadRequest,
  type RendererRelayDownloadTarget,
} from "../packages/contracts/src/index.js";
import {
  RemoteOAuthService,
  RemoteRenderService,
} from "../packages/remote-mcp-core/src/index.js";
import { rendererMcpToolDefinitions } from "../packages/contracts/src/renderer-mcp-definitions.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import { createAgentEnrollmentKeys } from "../apps/public-mcp-agent/src/enrollment.js";
import { createGatewayAgentSockets } from "../apps/public-mcp-gateway/src/agent-sockets.js";
import { GatewayAgentPairing } from "../apps/public-mcp-gateway/src/agent-pairing.js";
import { createBrowserConsent } from "../apps/public-mcp-gateway/src/browser-consent.js";
import { dispatchLimits } from "../apps/public-mcp-gateway/src/dispatch-capacity.js";
import { createDownloads } from "../apps/public-mcp-gateway/src/downloads.js";
import { HttpsCredentialKeys } from "../apps/public-mcp-gateway/src/https-credential-keys.js";
import { createHttpsDispatch } from "../apps/public-mcp-gateway/src/https-dispatch.js";
import {
  HttpsResponseError,
  type HttpsJsonClient,
} from "../apps/public-mcp-gateway/src/https-json.js";
import { browserMessages } from "../apps/public-mcp-gateway/src/browser-messages.js";
import { displayLocales } from "@latex-renderer/shared/locale";
import {
  createNativeUploads,
  nativeUploadPolicy,
} from "../apps/public-mcp-gateway/src/native-uploads.js";
import {
  authorizationLifetimeMs,
  GatewayOAuthTokens,
} from "../apps/public-mcp-gateway/src/oauth-tokens.js";
import { createPublicMcp } from "../apps/public-mcp-gateway/src/public-mcp.js";
import {
  isRecord,
  maxPublicReferenceLength,
  RelayReferences,
} from "../apps/public-mcp-gateway/src/relay-references.js";
import {
  DispatchFailure,
  RendererDispatch,
  type DispatchTransport,
} from "../apps/public-mcp-gateway/src/renderer-dispatch.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";
import {
  publicGatewayBearer,
  publicGatewaySession,
  publicGatewayTokenPair,
  switchToHttps,
} from "./helpers/public-mcp.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";
import {
  loweredSourceLimits,
  raisedSourceLimits,
  sourceLimitFiles,
  sourceLimitZip,
} from "./helpers/source-limit-files.js";
import { createRemoteMcpApp } from "../apps/remote-mcp/src/app.js";
import { createRemoteMcpHandler } from "../apps/remote-mcp/src/mcp.js";
import { dispatchRelayOperation } from "../apps/remote-mcp/src/relay-operations.js";
import {
  assertCatalogHeadroom,
  assertFactualDescriptions,
  assertCompleteWireCatalog,
  assertToolListingMetadata,
} from "../apps/remote-mcp/testing/catalog.js";
import { previewPng } from "./fixtures/preview-png.js";

const key = Buffer.alloc(32, 10);
const origin = "https://gateway.example.com";
const capabilitiesPath = "result.structuredContent.result.capabilities";
const jobId = `job_${"a".repeat(32)}`;
const pdf = Buffer.from("%PDF-fixture");
const target = {
  kind: "artifact",
  jobId,
  path: "result.pdf",
  sha256: createHash("sha256").update(pdf).digest("hex"),
} satisfies RendererRelayDownloadTarget;

function authorization(
  store: SqliteConnectionStore,
  kind: "https" | "agent",
  scopes: RendererMcpScope[] = ["mcp:read", "mcp:render"],
  httpsCredential: (id: string) => string = () => "fixture-opaque-credentials",
) {
  const keys = createAgentEnrollmentKeys();
  const publicKey =
    createPublicKey(keys.agentPrivateKey).export({ format: "jwk" }).x ?? "";
  store.putVerifiedInstance({
    id: keys.instanceId,
    publicKey:
      createPublicKey(keys.instancePrivateKey).export({ format: "jwk" }).x ??
      "",
  });
  const profile = store.profileFor(keys.instanceId, "local-user");
  const transport = store.addTransport(
    keys.instanceId,
    kind === "agent"
      ? { kind, publicKey }
      : { kind, mcpUrl: "https://renderer.example.com/mcp" },
  );
  const now = Date.now();
  const credential = kind === "https" ? httpsCredential : undefined;
  const input = {
    profileId: profile.id,
    transportId: transport.id,
    localGrantId: "local-grant",
    scopes,
    expiresAt: now + authorizationLifetimeMs,
  };
  if (
    scopes.includes("mcp:delete") &&
    !scopes.includes("mcp:read") &&
    !scopes.includes("mcp:render")
  )
    store.createAuthorization(
      { ...input, localGrantId: "base-grant", scopes: ["mcp:read"] },
      now,
      credential,
    );
  const auth = store.createAuthorization(input, now, credential);
  return { keys, auth, transport };
}

async function publicRequest<T>(
  mcp: ReturnType<typeof createPublicMcp>,
  token: string,
  method: string,
  params: unknown,
): Promise<T> {
  return toolRequest(mcp, origin, token, method, params);
}

async function toolRequest<T>(
  handle: (request: Request) => Response | Promise<Response | undefined>,
  endpointOrigin: string,
  token: string,
  method: string,
  params: unknown,
  language = "en",
): Promise<T> {
  const response = await handle(
    new Request(`${endpointOrigin}/mcp`, {
      method: "POST",
      headers: {
        Host: new URL(endpointOrigin).host,
        "Accept-Language": language,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  expect(response?.status).toBe(200);
  const body = await response?.text();
  const event = body?.split(/\r?\n/).find((line) => line.startsWith("data: "));
  return JSON.parse(event?.slice(6) ?? body ?? "null") as T;
}

function catalogFixture(
  store: SqliteConnectionStore,
  transport?: DispatchTransport,
  maxSourceBytes = 20 * 1024 ** 2,
  maxResponseBytes = 24 * 1024 ** 2,
  scopes: RendererMcpScope[] = [
    "mcp:read",
    "mcp:render",
    "mcp:cancel",
    "mcp:delete",
  ],
  kind: "https" | "agent" = "https",
  nativeUploads = false,
) {
  const tokens = new GatewayOAuthTokens(origin, store.oauth, key, 300_000);
  const { auth, token } = publicGatewaySession(
    tokens,
    authorization(store, kind, scopes).auth,
  );
  const { auth: other, token: otherToken } = publicGatewaySession(
    tokens,
    authorization(store, "https", scopes).auth,
  );
  const references = new RelayReferences(key);
  const forward = vi.fn<DispatchTransport>().mockResolvedValue({
    result: { structuredContent: { success: true, result: {} } },
  });
  if (transport) forward.mockImplementation(transport);
  const probe = vi
    .fn<DispatchTransport>()
    .mockResolvedValue({ available: true });
  const relay: DispatchTransport = (input) =>
    input.operation.method === "tools/call" &&
    input.operation.name === "check_renderer_availability"
      ? probe(input)
      : forward(input);
  const dispatch = new RendererDispatch(
    store,
    { https: relay, agent: relay },
    2,
  );
  const mcp = createPublicMcp({
    version: "test",
    tokens,
    dispatch,
    ...(nativeUploads && {
      nativeUploadsAllowed: () => true,
      uploads: createNativeUploads({
        origin,
        store,
        dispatch,
        maxBytes: maxSourceBytes,
        maxFrameBytes: 1024 * 1024,
        pending: 16,
        concurrency: 2,
      }),
    }),
    agentSupportsAttachments: () => true,
    references,
    maxRequestBytes: 1024 * 1024,
    maxResponseBytes,
    maxSourceBytes,
    transport: (id) => store.transport(id),
  });
  return {
    auth,
    mcp,
    tokens,
    token,
    probe,
    forward,
    seal: (id: string, kind = "object") => references.seal(auth, kind, id),
    sealOther: (id: string) => references.seal(other, "object", id),
    open: (ref: string) => references.open(auth, "object", ref),
    catalog: () =>
      publicRequest<{
        result: {
          tools: { name: string; description: string; inputSchema: object }[];
        };
      }>(mcp, token, "tools/list", {}),
    call: (name: string, args: Record<string, unknown>, foreign = false) =>
      publicRequest<ToolReply>(
        mcp,
        foreign ? otherToken : token,
        "tools/call",
        { name, arguments: args },
      ),
  };
}

interface ToolReply {
  result: {
    isError?: boolean;
    structuredContent: {
      result?: Record<string, unknown>;
      error?: Record<string, unknown>;
    };
    content: { type: string; text?: string }[];
  };
}

function returnedReference(reply: ToolReply, field: string) {
  const object = reply.result.structuredContent.result?.[field];
  if (!isRecord(object) || typeof object.id !== "string")
    throw new Error(`Missing ${field} reference`);
  expect(object.id).toMatch(/^lrref_/);
  return object.id;
}

async function rendererFixture(
  resourceLimits?: ResourceLimits,
  publicMaxBytes?: number,
  maxUserStorageBytes = 1024 ** 3,
) {
  const storage = await mkdtemp(join(tmpdir(), "public-mcp-renderer-"));
  const database = new RendererDatabase(":memory:");
  const store = new SqliteConnectionStore(":memory:");
  const cleanup = async () => {
    store.close();
    database.close();
    await rm(storage, { recursive: true, force: true });
  };
  try {
    const issuer = "https://renderer.example.com";
    const resource = `${issuer}/mcp`;
    const userId = "user_test";
    database.migrate();
    database.users.insertInvitation({
      id: userId,
      email: "user@example.test",
      displayName: "Fixture User",
      role: "admin",
      createdBy: "test",
      timestamp: new Date().toISOString(),
    });
    const renders = new RemoteRenderService(
      database,
      storage,
      "renderer:test",
      issuer,
      100,
      maxUserStorageBytes,
      join(storage, "environment"),
      resourceLimits,
    );
    const mcp = createRemoteMcpHandler(renders, "test");
    const oauth = new RemoteOAuthService(database, issuer, resource);
    const app = createRemoteMcpApp({
      database,
      oauth,
      mcp,
      publicOrigin: issuer,
      browserAuth: legacyTestBrowserAuth(database, {
        verify: () =>
          Promise.reject(new Error("Unexpected browser authentication")),
      }),
    });
    const redirectUri = "http://127.0.0.1:49152/callback";
    const client = oauth.registerClient({
      clientName: "Direct fixture",
      redirectUris: [redirectUri],
    });
    const verifier = "v".repeat(64);
    const request = oauth.validateAuthorizationRequest(
      new URLSearchParams({
        client_id: client.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        resource,
        scope: "mcp:read mcp:render",
        code_challenge_method: "S256",
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
      }),
    );
    const code = oauth.authorize(userId, request).searchParams.get("code");
    if (!code) throw new Error("Missing direct OAuth code");
    const token = oauth.exchangeAuthorizationCode({
      code,
      clientId: client.clientId,
      redirectUri,
      resource,
      codeVerifier: verifier,
    }).access_token;
    const gateway = catalogFixture(
      store,
      async ({ authorization, operation, signal }) => {
        const response = await dispatchRelayOperation({
          handler: mcp,
          publicOrigin: issuer,
          userId,
          clientId: authorization.localGrantId,
          scopes: authorization.scopes,
          operation,
          signal,
        });
        expect(response.status).toBe(200);
        return response.json() as Promise<unknown>;
      },
      publicMaxBytes,
    );
    return {
      database,
      store,
      renders,
      storage,
      userId,
      gateway,
      direct: (name: string, args: Record<string, unknown>) =>
        toolRequest<ToolReply>(app.fetch, issuer, token, "tools/call", {
          name,
          arguments: args,
        }),
      [Symbol.asyncDispose]: cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

function catalogInputs(seal: ReturnType<typeof catalogFixture>["seal"]) {
  const projectId = seal(`project_${"a".repeat(32)}`);
  const revisionId = seal(`revision_${"b".repeat(32)}`);
  const sourceId = seal(`source_${"c".repeat(32)}`);
  const uploadId = sourceId;
  const job = { jobId: seal(jobId) };
  const project = { projectId };
  const revision = { projectId, revisionId };
  const draft = { projectId, version: 1 };
  const path = "main.tex";
  const file = { path, text: "Hello" };
  const sha256 = "f".repeat(64);
  const quality = { ...job, pdfSha256: sha256 };
  const crop = { page: 1, x: 0, y: 0, width: 0.5, height: 0.5 };
  const selection = { projectId, revisionIds: [revisionId] };
  const displayName = "Test project";
  const idempotencyKey = "catalog-input-key-01";
  const attachment = {
    idempotencyKey,
    file: {
      file_id: "test-file",
      download_url: "https://files.example.test/file",
    },
  };
  return {
    get_authoring_guide: [{ topic: "remote" }],
    list_authoring_profiles: [{}],
    get_profile: [{}],
    get_source_attachment_status: [{ idempotencyKey }],
    import_source_attachment: [
      attachment,
      {
        idempotencyKey,
        files: [
          attachment.file,
          { ...attachment.file, file_id: "second-file" },
        ],
        paths: ["章/main.tex", "章/data.csv"],
        entrypoint: "章/main.tex",
      },
    ],
    create_source: [{ files: [file] }],
    begin_source_upload: [{ expectedBytes: 4, sha256 }],
    upload_source_chunk: [{ uploadId, offset: 0, base64: "QUJDRA==" }],
    get_source_upload_status: [{ uploadId }],
    finalize_source_upload: [{ uploadId }],
    update_source_file: [{ sourceId, file }],
    delete_source_file: [{ sourceId, path }],
    create_source_ref: [{ sourceId }],
    create_render: [
      { inlineSource: file.text, reproducibility: { mode: "latest" } },
      { inlineSource: file.text, fontIds: [seal(`font_${"d".repeat(32)}`)] },
      {
        sourceId,
        reproducibility: { mode: "fixed", date: "2026-01-01T00:00:00Z" },
      },
      { sourceRef: seal(`source_ref_${"d".repeat(32)}`, "source-ref") },
    ],
    retry_render: [job],
    retry_svg_render: [{ ...job, idempotencyKey }],
    get_render_status: [job],
    request_render_quality_report: [quality],
    get_render_quality_report: [quality],
    get_render_preview_crop: [
      { ...quality, crop },
      {
        ...quality,
        crop,
        compareTo: {
          jobId: seal(`job_${"b".repeat(32)}`),
          pdfSha256: "e".repeat(64),
        },
      },
    ],
    request_attached_pdf_inspection: [attachment],
    get_attached_pdf_inspection: [
      { uploadId: seal(`pdfupload_${"e".repeat(32)}`), pdfSha256: sha256 },
    ],
    locate_render_source: [
      { ...quality, query: { direction: "source_to_pdf", path, line: 1 } },
      {
        ...quality,
        query: { direction: "pdf_to_source", page: 1, x: 0, y: 0 },
      },
    ],
    get_render_preview_sheet: [{ ...quality, sheet: { pages: [1] } }],
    compare_render_quality: [{ before: quality, after: quality }],
    get_render_manifest: [job, { ...job, offset: 1, limit: 25 }],
    get_render_diagnostics: [job],
    read_render_log: [job],
    get_render_preview_pages: [{ ...quality, pages: [1] }],
    get_render_preview: [job],
    get_render_artifacts: [
      job,
      { ...job, bundle: true },
      { sourceId },
      { sourceId, path },
    ],
    get_renderer_capabilities: [{}],
    check_document_requirements: [
      {
        engine: "lualatex",
        revision: { ...revision, inspectEntrypoint: true },
      },
    ],
    probe_document_requirements: [
      { engine: "lualatex" },
      {
        engine: "lualatex",
        fontFaces: [{ postScriptName: "LMRoman10-Bold", characters: "字" }],
      },
    ],
    cancel_render: [job],
    delete_render: [job],
    check_packages: [{ names: ["amsmath"] }],
    search_packages: [{ query: "ams", cursor: seal("40", "cursor") }],
    check_fonts: [{ names: ["Latin Modern"] }],
    search_fonts: [
      { query: "Latin" },
      { collection: "registered", pageSize: 50 },
      { collection: "registered", fontId: seal("font_" + "a".repeat(32)) },
      { check: { projectId, revisionId } },
      {
        check: {
          sourceId,
          entrypoint: path,
          engine: "xelatex",
          fontIds: [seal("font_" + "a".repeat(32))],
        },
      },
    ],
    list_projects: [
      {},
      { sources: true, pageSize: 1 },
      { sources: true, project: "Paper" },
      { sourceId, offset: 1 },
      job,
    ],
    get_project: [project],
    get_project_document_state: [project],
    update_project_document_conditions: [
      { projectId, expectedVersion: 0, entries: [] },
    ],
    adopt_project_revision: [
      { ...revision, expectedRevisionId: revisionId },
      { projectId, revisionId: null, expectedRevisionId: revisionId },
      { ...revision, expectedRevisionId: null },
      { projectId, revisionId: null, expectedRevisionId: null },
    ],
    record_project_pdf_review: [
      {
        ...revision,
        ...quality,
        conditionsVersion: null,
        guideVersion: null,
        checks: [{ type: "visual", status: "passed" }],
      },
    ],
    list_project_pdf_reviews: [project],
    get_project_storage_usage: [project],
    protect_project_revision: [{ ...revision, protected: true }],
    plan_project_revision_cleanup: [selection],
    apply_project_revision_cleanup: [{ ...selection, planHash: sha256 }],
    get_project_revision_cleanup_status: [{ ...project, planHash: sha256 }],
    get_project_output_retention: [project],
    update_project_output_retention: [
      { ...project, change: "latest", immediate: true },
      {
        ...project,
        change: "hours",
        hours: 48,
        target: { revisionId, jobId: job.jobId },
      },
      { ...project, change: "inherit", planHash: sha256 },
      {
        ...project,
        change: "release",
        target: { revisionId, jobId: job.jobId },
        planHash: sha256,
      },
      {
        ...project,
        change: "cleanup",
        cursor: seal("job_1", "cursor"),
        planHash: sha256,
      },
      { ...project, change: "release-all", planHash: sha256 },
    ],
    get_project_final_version: [project],
    update_project_final_version: [
      {
        projectId,
        expectedSelectionRevision: null,
        target: { revisionId, jobId: job.jobId },
      },
      {
        projectId,
        expectedSelectionRevision: seal(`final_${"f".repeat(32)}`),
        target: null,
      },
    ],
    get_project_draft: [
      project,
      { ...project, pageSize: 50 },
      { ...project, cursor: seal("page", "cursor") },
    ],
    open_project_draft: [revision],
    get_project_draft_file: [{ ...draft, path }],
    apply_project_changes: [
      {
        ...draft,
        idempotencyKey,
        files: [file, { path: "old.tex", remove: true }],
      },
    ],
    render_project_draft: [draft],
    save_project_draft: [{ ...draft, displayName }],
    get_project_revision_downloads: [revision],
    list_project_revision_files: [revision],
    get_project_revision_file: [{ ...revision, path }],
    get_project_revision_diff: [
      { ...project, before: { revisionId }, after: { revisionId }, path },
    ],
    get_project_revision_jobs: [revision],
    create_project: [{ displayName }],
    rename_project: [{ projectId, displayName }],
    delete_project: [project],
    attach_project_revision: [
      { projectId, sourceId, displayName, originalFilename: path },
    ],
    update_project_file: [{ ...revision, file }],
    delete_project_file: [{ ...revision, path }],
    render_project_revision: [revision],
  } satisfies Record<string, Record<string, unknown>[]>;
}

describe("public gateway wire", () => {
  it("binds registered font lists, details and render pins to the selected connection", async () => {
    await using fixture = await rendererFixture();
    const { database, storage, userId, gateway, direct } = fixture;
    const store = new RendererFontStore(database, storage, 1024 ** 2, 0);
    const font = await store.upload(
      userId,
      {
        filename: "Features.otf",
        version: "1",
        licenseName: "Apache-2.0",
        licenseText: await readFile("LICENSE", "utf8"),
      },
      await readFile("tests/fixtures/managed-fonts/Features.otf"),
    );
    const registered = { collection: "registered" };
    const detail = { ...registered, fontId: font.id };
    expect(
      (await direct("search_fonts", detail)).result.structuredContent.result,
    ).toMatchObject({ search: { font } });
    const list = await gateway.call("search_fonts", registered);
    expect(JSON.stringify(list)).not.toContain(font.id);
    const search = list.result.structuredContent.result?.search as {
      matches: string[];
    };
    const ref = search.matches[0]?.split(" ")[0] ?? "";
    expect(gateway.open(ref)).toBe(font.id);
    const lookup = { ...registered, fontId: ref };
    for (const result of [
      await gateway.call("search_fonts", detail),
      await gateway.call("search_fonts", lookup, true),
    ])
      expect(result.result.isError).toBe(true);
    const shown = await gateway.call("search_fonts", lookup);
    expect(JSON.stringify(shown)).not.toContain(font.id);
    expect(shown.result.structuredContent.result).toMatchObject({
      search: {
        font: { sha256: font.sha256, engines: ["lualatex", "xelatex"] },
      },
    });
    const created = await gateway.call("create_render", {
      inlineSource: "Test",
      fontIds: [ref],
    });
    expect(JSON.stringify(created)).not.toContain(font.id);
    const job = created.result.structuredContent.result?.job as {
      fontIds: string[];
    };
    expect(gateway.open(job.fontIds[0] ?? "")).toBe(font.id);
    const source = await gateway.call("create_source", {
      files: [{ path: "main.tex", text: "\\setmainfont{ProofFeatures}" }],
    });
    store.change(userId, font.id, "disable");
    const check = {
      sourceId: returnedReference(source, "source"),
      entrypoint: "main.tex",
      engine: "lualatex",
      fontIds: [ref],
    };
    const checked = await gateway.call("search_fonts", { check });
    expect(JSON.stringify(checked)).not.toContain(font.id);
    expect(checked.result.structuredContent.result).not.toHaveProperty(
      "report.diagnosis",
    );
    const optIn = { ...check, diagnosis: {} };
    gateway.forward.mockClear();
    for (const fontId of [font.id, gateway.sealOther(font.id)]) {
      const refused = await gateway.call("search_fonts", {
        check: { ...optIn, fontIds: [fontId] },
      });
      expect(refused.result.structuredContent.error?.code).toBe(
        "invalid_reference",
      );
      expect(JSON.stringify(refused)).not.toContain(font.id);
    }
    expect(gateway.forward).not.toHaveBeenCalled();
    const diagnosed = await gateway.call("search_fonts", { check: optIn });
    expect(JSON.stringify(diagnosed)).not.toContain(font.id);
    expect(diagnosed.result.structuredContent.result).toHaveProperty(
      "report.diagnosis.items",
    );
    for (const reply of [checked, diagnosed]) {
      const report = reply.result.structuredContent.result?.report as {
        unavailable: string[];
        candidates: { id: string }[];
        selectionIssues: { id: string }[];
      };
      for (const id of [
        report.unavailable[0],
        report.candidates[0]?.id,
        report.selectionIssues[0]?.id,
      ])
        expect(gateway.open(id ?? "")).toBe(font.id);
    }
  });

  it("rechecks the same Source and saved revision on direct and public read-only calls", async () => {
    await using fixture = await rendererFixture();
    const { storage, renders, gateway, direct, userId } = fixture;
    const root = join(storage, "environment");
    await mkdir(root, { recursive: true });
    await writeFile(
      join(root, "document-requirements.json"),
      JSON.stringify({
        version: 1,
        runtime: "renderer:test",
        entries:
          "package\tamsmath\nfont\tMath\tRegular\t41\nfont\tLatin\tRegular\t41\n",
      }),
    );
    const owner = { userId, scopes: ["mcp:render", "mcp:read"] } as const;
    const entrypoint = "main.tex";
    const sourceId = (
      await renders.createSource(owner, [
        {
          path: entrypoint,
          text: "\\usepackage{unicode-math}\n\\setmathfont{Math}\n\\setmainfont{Latin}",
        },
      ])
    ).id;
    const projectId = renders.createProject(owner, "Fonts").id;
    const engine = "xelatex";
    const revisionId = renders.attachProjectRevision(owner, {
      sourceId,
      projectId,
      entrypoint,
      engine,
      displayName: "Fonts",
      originalFilename: "files.zip",
      outputs: ["pdf"],
    }).id;
    const diagnosis = { characters: "A字" };
    const expected = {
      truncated: false,
      items: [
        {
          state: "tex_environment",
          guidance: { action: "tex_environment", packageId: "unicode-math" },
        },
        {
          state: "missing_glyphs",
          coverage: {
            checked: 2,
            missingCodePoints: ["U+5B57"],
            uncheckedCodePoints: [],
          },
        },
      ],
    };
    const name = "search_fonts";
    const listing = await gateway.catalog();
    assertCatalogHeadroom(listing);
    const tool = listing.result.tools.find((item) => item.name === name);
    if (!tool) throw new Error("Missing font search");
    const accepts = new Ajv2020().compile(tool.inputSchema);
    for (const [raw, check] of [
      [
        { sourceId, entrypoint, engine, diagnosis },
        { sourceId: gateway.seal(sourceId), entrypoint, engine, diagnosis },
      ],
      [
        { projectId, revisionId, diagnosis },
        {
          projectId: gateway.seal(projectId),
          revisionId: gateway.seal(revisionId),
          diagnosis,
        },
      ],
    ] as const) {
      expect(accepts({ check })).toBe(true);
      expect(accepts({ check: raw })).toBe(false);
      const reply = await direct(name, { check: raw });
      expect(reply.result.structuredContent.result).toMatchObject({
        report: { diagnosis: expected },
      });
      expect(reply.result.content[0]?.text).toContain("unicode-math");
      gateway.forward.mockClear();
      for (const refused of [
        await gateway.call(name, { check: raw }),
        await gateway.call(name, { check }, true),
      ])
        expect(refused.result.structuredContent.error?.code).toBe(
          "invalid_reference",
        );
      expect(gateway.forward).not.toHaveBeenCalled();
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await gateway.call(name, { check });
        expect(result.result.structuredContent.result).toEqual(
          reply.result.structuredContent.result,
        );
        const wire = JSON.stringify(result);
        expect(wire).not.toMatch(
          /(?:source|project|revision|font)_[a-f0-9]{32}|A字|amsmath|renderer:test/,
        );
        expect(Buffer.byteLength(wire)).toBeLessThan(16 * 1024);
      }
      expect(gateway.forward).toHaveBeenCalledTimes(2);
      expect(gateway.forward.mock.lastCall?.[0].operation).toMatchObject({
        name,
        arguments: { check: raw },
      });
    }
    const invalid = await gateway.call(name, {
      check: {
        projectId: gateway.seal(projectId),
        revisionId: gateway.seal(revisionId),
        diagnosis: { characters: "private".repeat(5) },
      },
    });
    expect(invalid.result.isError).toBe(true);
    expect(JSON.stringify(invalid)).not.toContain("private");
  });

  it("refuses private evidence and reports older renderers without retrying a different check", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const gateway = catalogFixture(store);
      const check = {
        projectId: gateway.seal("project_" + "a".repeat(32)),
        revisionId: gateway.seal("revision_" + "b".repeat(32)),
        diagnosis: {},
      };
      const report = {
        engine: "xelatex",
        items: [],
        candidates: [],
        unavailable: [],
        selectionIssues: [],
        truncated: false,
      };
      for (const [extension, code] of [
        [{}, "renderer_upgrade_required"],
        [
          {
            diagnosis: {
              items: [],
              truncated: false,
              evidence: "private-evidence",
            },
          },
          "renderer_unavailable",
        ],
        [
          {
            diagnosis: {
              items: Array.from({ length: 65 }, () => ({ state: "missing" })),
              truncated: true,
            },
          },
          "renderer_unavailable",
        ],
      ] as const) {
        gateway.forward.mockResolvedValueOnce({
          result: {
            structuredContent: {
              success: true,
              operation: "search_fonts",
              result: {
                report: { ...report, ...extension },
                search: { query: "check", matches: [], nextCursor: null },
              },
            },
          },
        });
        const reply = await gateway.call("search_fonts", { check });
        expect(reply.result.structuredContent.error?.code).toBe(code);
        expect(JSON.stringify(reply)).not.toContain("private-evidence");
      }
      expect(gateway.forward).toHaveBeenCalledTimes(3);
    } finally {
      store.close();
    }
  });

  it("shares references across grants for one client without sharing permissions", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const f = catalogFixture(store, undefined, undefined, undefined, [
        "mcp:read",
        "mcp:render",
      ]);
      const reconnect = (
        localGrantId: string,
        scopes: RendererMcpScope[],
        client?: string,
      ) =>
        publicGatewaySession(
          f.tokens,
          store.createAuthorization(
            { ...f.auth, localGrantId, scopes },
            Date.now(),
            () => "credentials",
          ),
          client,
        );
      const projectId = `project_${"a".repeat(32)}`;
      const job = { jobId: f.seal(jobId) };
      const project = { projectId: f.seal(projectId) };
      const call = (
        token: string,
        name: string,
        args: Record<string, string>,
      ) =>
        publicRequest<ToolReply>(f.mcp, token, "tools/call", {
          name,
          arguments: args,
        });
      const status = (token: string) => call(token, "get_render_status", job);
      const other = reconnect("other", ["mcp:read"], "other-client");
      expect(other.auth.profileId).toBe(f.auth.profileId);
      const denied = await status(other.token);
      expect(denied.result.structuredContent.error).toEqual({
        code: "invalid_reference",
      });
      expect(JSON.stringify(denied)).not.toContain("other-client");
      expect(f.forward).not.toHaveBeenCalled();

      const added = reconnect("added", [
        "mcp:read",
        "mcp:render",
        "mcp:cancel",
      ]);
      const reduced = reconnect("reduced", ["mcp:read"]);
      const cancel = reconnect("cancel", ["mcp:cancel"]);
      const deletion = reconnect("delete", ["mcp:delete"]);
      const refreshed = f.tokens.refresh(
        "test-client",
        new URLSearchParams({
          resource: f.tokens.resource,
          refresh_token: added.pair.refresh_token,
          scope: "mcp:read",
        }),
      );
      for (const token of [reduced.token, refreshed.access_token]) {
        expect(
          (await status(token)).result.structuredContent.error,
        ).toBeUndefined();
        expect(
          (await call(token, "cancel_render", job)).result.structuredContent
            .error?.code,
        ).toBe("insufficient_scope");
      }
      for (const token of [added.token, cancel.token]) {
        expect(
          (await call(token, "cancel_render", job)).result.structuredContent
            .error,
        ).toBeUndefined();
        expect(f.forward.mock.calls.at(-1)?.[0].operation).toMatchObject({
          name: "cancel_render",
          arguments: { jobId },
        });
      }
      expect(
        (await call(deletion.token, "delete_project", project)).result
          .structuredContent.error,
      ).toBeUndefined();
      expect(f.forward.mock.calls.at(-1)?.[0].operation).toMatchObject({
        name: "delete_project",
        arguments: { projectId },
      });
      for (const token of [cancel.token, deletion.token])
        expect((await status(token)).result.structuredContent.error?.code).toBe(
          "insufficient_scope",
        );
      expect(f.forward).toHaveBeenCalledTimes(5);
    } finally {
      store.close();
    }
  });

  it.each(["https", "agent"] as const)(
    "requires a live font grant on %s when recomputing tool scopes",
    async (kind) => {
      const store = new SqliteConnectionStore(":memory:");
      try {
        const read = ["mcp:read"] as const;
        const all = [...read, "mcp:fonts:prepare"] as const;
        const { auth } = authorization(store, kind, [...all]);
        const old = authorization(store, kind, [...read]).auth;
        const relay = vi
          .fn<DispatchTransport>()
          .mockResolvedValue({ available: true, scopes: all });
        const dispatch = new RendererDispatch(
          store,
          { https: relay, agent: relay },
          2,
        );
        const signal = new AbortController().signal;
        expect(await dispatch.toolScopes(auth, signal)).toEqual(all);
        expect(
          await dispatch.toolScopes({ ...auth, scopes: read }, signal),
        ).toEqual(read);
        expect(
          await dispatch.toolScopes({ ...old, scopes: all }, signal),
        ).toEqual(read);
        expect(
          await dispatch.toolScopes(
            { ...auth, localGrantId: "previous" },
            signal,
          ),
        ).toEqual(read);
        expect(
          await dispatch.toolScopes(
            { ...auth, transportId: old.transportId },
            signal,
          ),
        ).toEqual(read);
        relay.mockRejectedValueOnce(new DispatchFailure("connection_revoked"));
        expect(await dispatch.toolScopes(auth, signal)).toEqual([]);
        for (const reply of [
          { available: true },
          { available: true, scopes: ["mcp:read", "mcp"] },
          { available: false },
        ]) {
          relay.mockResolvedValueOnce(reply);
          expect(await dispatch.toolScopes(auth, signal)).toEqual(read);
        }
        relay.mockRejectedValueOnce(new DispatchFailure("connection_offline"));
        expect(await dispatch.toolScopes(auth, signal)).toEqual(read);
      } finally {
        store.close();
      }
    },
  );

  it.each(["https", "agent"] as const)(
    "limits %s capability operations to the current catalog with one probe per reply",
    async (kind) => {
      const store = new SqliteConnectionStore(":memory:");
      try {
        const f = catalogFixture(
          store,
          undefined,
          undefined,
          undefined,
          ["mcp:read", "mcp:render"],
          kind,
        );
        const read = ["get_profile", "get_renderer_capabilities"];
        const attachments = [
          "import_source_attachment",
          "request_attached_pdf_inspection",
        ];
        const operations = [
          ...read,
          ...attachments,
          "cancel_render",
          "verify_attachment_delivery_origin",
          "unknown_tool",
        ];
        f.forward.mockResolvedValue({
          attachmentRelay: attachmentRelayVersion,
          result: {
            structuredContent: {
              success: true,
              result: {
                capabilities: {
                  connection: {
                    operations,
                    deliveryModes: [],
                    previewLimits: {},
                  },
                },
              },
            },
          },
        });
        const check = async (expected: string[]) => {
          f.probe.mockClear();
          const listing = await f.catalog();
          assertCatalogHeadroom(listing);
          assertToolListingMetadata(listing.result);
          assertFactualDescriptions(listing.result);
          const catalog = listing.result.tools.map(({ name }) => name);
          expect(f.probe).toHaveBeenCalledTimes(1);
          expect(operations.filter((name) => catalog.includes(name))).toEqual(
            expected,
          );
          f.probe.mockClear();
          const reply = await f.call("get_renderer_capabilities", {});
          expect(f.probe).toHaveBeenCalledTimes(1);
          expect(reply).toHaveProperty(
            `${capabilitiesPath}.connection.operations`,
            expected,
          );
          if (kind === "agent")
            expect(reply).toHaveProperty(
              `${capabilitiesPath}.attachmentImport`,
              expected.includes("import_source_attachment"),
            );
          for (const name of operations)
            expect(reply.result.content[0]?.text?.includes(name)).toBe(
              expected.includes(name),
            );
        };
        f.probe.mockResolvedValue({
          available: true,
          scopes: ["mcp:read", "mcp:cancel"],
        });
        await check(read);
        f.probe.mockRejectedValue(new DispatchFailure("connection_revoked"));
        await check(["get_profile"]);
        f.probe.mockResolvedValue({ available: true });
        await check([...read, ...attachments]);
      } finally {
        store.close();
      }
    },
  );

  it.each(
    [[], ["mcp:cancel"], ["mcp:delete"], ["mcp:cancel", "mcp:delete"]].map(
      (extra) => ({ extra }),
    ),
  )("lists only granted operations with $extra", async ({ extra }) => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const scopes: RendererMcpScope[] = [
        "mcp:read",
        "mcp:render",
        ...(extra as RendererMcpScope[]),
      ];
      const fixture = catalogFixture(
        store,
        undefined,
        undefined,
        undefined,
        scopes,
      );
      const expected = (allowed: readonly string[]) =>
        Object.entries(rendererMcpToolPolicies)
          .filter(
            ([name, { scope }]) =>
              name !== "verify_attachment_delivery_origin" &&
              (!scope || allowed.includes(scope)),
          )
          .map(([name]) => name)
          .sort();
      const list = async () =>
        (await fixture.catalog()).result.tools.map((tool) => tool.name).sort();
      expect(await list()).toEqual(expected(scopes));
      fixture.probe.mockResolvedValue({
        available: true,
        scopes: ["mcp:read", "mcp:cancel"],
      });
      expect(await list()).toEqual(
        expected(
          scopes.filter(
            (scope) => scope === "mcp:read" || scope === "mcp:cancel",
          ),
        ),
      );
      if (!extra.includes("mcp:delete")) {
        const reply = await fixture.call("delete_project", {
          projectId: fixture.seal("project_" + "a".repeat(32)),
        });
        expect(reply.result.structuredContent.error?.code).toBe(
          "insufficient_scope",
        );
        expect(reply.result.content[0]?.text).toContain("Connect again");
      }
      if (!extra.includes("mcp:cancel")) {
        const reply = await fixture.call("cancel_render", {
          jobId: fixture.seal(jobId),
        });
        expect(reply.result.structuredContent.error?.code).toBe(
          "insufficient_scope",
        );
        expect(reply.result.content[0]?.text).toContain("Connect again");
        expect(fixture.forward).not.toHaveBeenCalled();
      }
    } finally {
      store.close();
    }
  });

  it.each(["https", "agent"] as const)(
    "releases the only %s slot between status reads and stops on disconnect or shutdown",
    async (kind) => {
      const store = new SqliteConnectionStore(":memory:");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const { auth } = authorization(store, kind, [
          "mcp:read",
          "mcp:render",
          "mcp:cancel",
        ]);
        let status = "queued";
        const transport = vi.fn<DispatchTransport>(({ operation }) => {
          if (operation.method === "tools/call")
            expect(operation.arguments).not.toHaveProperty("waitSeconds");
          return Promise.resolve({
            result: {
              structuredContent: {
                success: true,
                result: { job: { id: jobId, status } },
              },
            },
          });
        });
        const dispatch = new RendererDispatch(
          store,
          { https: transport, agent: transport },
          1,
        );
        const request = (signal: AbortSignal, waitSeconds?: number) =>
          dispatch.call(
            auth,
            {
              method: "tools/call",
              name: "get_render_status",
              arguments:
                waitSeconds === undefined ? { jobId } : { jobId, waitSeconds },
            },
            signal,
          );
        const stop = new AbortController();
        const pending = request(stop.signal, 10);
        await vi.advanceTimersByTimeAsync(0);
        expect(transport).toHaveBeenCalledTimes(1);
        await expect(request(stop.signal, 1)).rejects.toMatchObject({
          code: "gateway_busy",
        });
        expect(transport).toHaveBeenCalledTimes(1);
        await request(stop.signal, 0);
        status = "failed";
        await vi.advanceTimersByTimeAsync(1000);
        expect(await pending).toHaveProperty(
          "result.structuredContent.result.job.status",
          "failed",
        );
        expect(transport).toHaveBeenCalledTimes(3);
        status = "running";
        const timed = request(stop.signal, 2);
        await vi.advanceTimersByTimeAsync(0);
        await Promise.all([
          request(stop.signal),
          dispatch.call(
            auth,
            {
              method: "tools/call",
              name: "cancel_render",
              arguments: { jobId },
            },
            stop.signal,
          ),
        ]);
        await vi.advanceTimersByTimeAsync(2000);
        expect(await timed).toHaveProperty(
          "result.structuredContent.result.job.status",
          "running",
        );
        const interrupted = expect(
          request(stop.signal, 10),
        ).rejects.toMatchObject({
          code: "connection_revoked",
        });
        await vi.advanceTimersByTimeAsync(0);
        const lookup = vi
          .spyOn(store, "authorization")
          .mockReturnValueOnce(undefined);
        await vi.advanceTimersByTimeAsync(1000);
        await interrupted;
        lookup.mockRestore();
        for (const end of [() => stop.abort(), () => dispatch.close()]) {
          const waiting = request(
            stop.signal.aborted ? new AbortController().signal : stop.signal,
            10,
          );
          await vi.advanceTimersByTimeAsync(0);
          end();
          await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
        }
        await expect(
          request(new AbortController().signal, 10),
        ).rejects.toMatchObject({
          name: "AbortError",
        });
        const reads = transport.mock.calls.length;
        await vi.advanceTimersByTimeAsync(10000);
        expect(transport).toHaveBeenCalledTimes(reads);
      } finally {
        vi.useRealTimers();
        store.close();
      }
    },
  );

  it.each(["https", "agent"] as const)(
    "bounds automatic %s status reads across grants for a minute and refills per profile",
    async (kind) => {
      const store = new SqliteConnectionStore(":memory:");
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      try {
        const { auth } = authorization(store, kind);
        const grant = (localGrantId: string, profileId = auth.profileId) =>
          store.createAuthorization(
            { ...auth, localGrantId, profileId },
            Date.now(),
            kind === "https" ? () => "credentials" : undefined,
          );
        const callers = [
          auth,
          grant("second"),
          grant("third"),
          grant("fourth"),
        ];
        const immediate = grant("immediate");
        const other = grant(
          "other",
          store.profileFor(auth.instanceId, "other-user").id,
        );
        const latest = new Map<string, unknown>();
        let reads = 0;
        let otherReads = 0;
        const transport = vi.fn<DispatchTransport>(
          ({ authorization, operation }) => {
            expect(operation).toEqual({
              method: "tools/call",
              name: "get_render_status",
              arguments: { jobId },
            });
            const observation =
              authorization.profileId === auth.profileId
                ? ++reads
                : ++otherReads;
            const reply = {
              result: {
                structuredContent: {
                  success: true,
                  result: { job: { status: "running", observation } },
                },
              },
            };
            latest.set(authorization.id, reply);
            return Promise.resolve(reply);
          },
        );
        const dispatch = new RendererDispatch(
          store,
          { https: transport, agent: transport },
          dispatchLimits({
            GATEWAY_MAX_OPERATIONS: "4",
            GATEWAY_MAX_OPERATIONS_PER_PROFILE: "4",
          }),
        );
        const signal = new AbortController().signal;
        const request = (token: typeof auth, waitSeconds?: number) =>
          dispatch.call(
            token,
            {
              method: "tools/call",
              name: "get_render_status",
              arguments:
                waitSeconds === undefined ? { jobId } : { jobId, waitSeconds },
            },
            signal,
          );

        for (let round = 0; round < 6; round++) {
          const before = reads;
          let finished = 0;
          const waits = callers.map((token) =>
            request(token, 10).finally(() => {
              finished++;
            }),
          );
          await vi.advanceTimersByTimeAsync(0);
          expect(reads).toBe(before + 4);
          await vi.advanceTimersByTimeAsync(2000);
          if (!round) expect(reads).toBe(8);
          await vi.advanceTimersByTimeAsync(1000);
          // Four follow-ups at 1s, only one more at 3s across all grants.
          if (!round) {
            expect(reads).toBe(9);
            expect(finished).toBe(3);
          }
          const count = reads;
          await request(immediate, round % 2 ? undefined : 0);
          expect(reads).toBe(count + 1);
          if (!round) {
            const independent = request(other, 1);
            await vi.advanceTimersByTimeAsync(1000);
            expect(await independent).toBe(latest.get(other.id));
            expect(otherReads).toBe(2);
          }
          await vi.advanceTimersByTimeAsync(round ? 7000 : 6000);
          const replies = await Promise.all(waits);
          expect(reads).toBeGreaterThan(before + 5);
          callers.forEach((token, i) =>
            expect(replies[i]).toBe(latest.get(token.id)),
          );
        }
        // 24 initial reads, six ordinary requests, at most 24 automatic reads.
        expect(reads).toBeLessThanOrEqual(54);
        await vi.advanceTimersByTimeAsync(15_000);
        const baseline = reads;
        const recovered = request(auth, 10);
        await vi.advanceTimersByTimeAsync(2000);
        expect(reads).toBe(baseline + 2);
        await vi.advanceTimersByTimeAsync(4000);
        expect(reads).toBe(baseline + 3);
        const limited = {
          result: {
            isError: true,
            structuredContent: {
              success: false,
              error: { code: "REMOTE_MCP_RATE_LIMIT", retryAfterSeconds: 60 },
            },
          },
        };
        transport.mockResolvedValueOnce(limited);
        await vi.advanceTimersByTimeAsync(1000);
        expect(await recovered).toBe(limited);
      } finally {
        vi.useRealTimers();
        store.close();
      }
    },
  );

  it("explains bad arguments without forwarding or reflecting values", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const f = catalogFixture(store);
      const secret = "private-document-data";
      const draft = await f.call("get_project_draft_file", {
        projectId: f.seal(`project_${"a".repeat(32)}`),
        path: secret,
        offset: secret,
        [secret]: secret,
      });
      expect(draft.result.structuredContent.error).toEqual({
        code: "invalid_operation",
        message: draft.result.content[0]?.text,
      });
      const text = draft.result.content[0]?.text;
      expect(text).toMatch(/Missing version.*Expected (number|integer)/);
      expect(text).toMatch(/Invalid offset.*Expected (number|integer)/);
      expect(text).toContain("Unknown field [field]. Remove it.");
      expect(JSON.stringify(draft)).not.toContain(secret);

      const invalid = await f.call("check_document_requirements", {
        engine: secret,
        requirements: [{ kind: secret, name: secret }],
      });
      expect(invalid.result.content[0]?.text).toMatch(
        /engine.*lualatex.*xelatex/,
      );
      expect(invalid.result.content[0]?.text).toMatch(
        /requirements\[0\]\.kind.*package.*font.*feature/,
      );
      expect(JSON.stringify(invalid)).not.toContain(secret);
      const range = await f.call("get_render_status", {
        jobId: f.seal(jobId),
        waitSeconds: 11,
      });
      expect(range.result.content[0]?.text).toMatch(/waitSeconds.*at most 10/);
      const badId = await f.call("get_render_status", { jobId: secret });
      expect(badId.result.content[0]?.text).toMatch(/jobId.*reference/);
      expect(JSON.stringify(badId)).not.toContain(secret);
      const privateKey = await f.call("get_render_status", {
        confidentialJobId: secret,
      });
      expect(privateKey.result.structuredContent.error).toEqual({
        code: "invalid_reference",
      });
      expect(JSON.stringify(privateKey)).not.toMatch(
        /confidentialJobId|private-document-data/,
      );
      const combination = await f.call("check_document_requirements", {});
      expect(combination.result.content[0]?.text).toContain(
        "revision.inspectEntrypoint",
      );
      const excess = await f.call("get_profile", {
        ["unsafe\n" + secret]: secret,
        ...Object.fromEntries(
          Array.from({ length: 40 }, (_, i) => [`extra${i}`, secret]),
        ),
      });
      const summary = excess.result.content[0]?.text ?? "";
      expect(summary.length).toBeLessThan(550);
      expect(summary.match(/Unknown field/g)).toHaveLength(5);
      expect(summary).toContain("omitted");
      expect(JSON.stringify(excess)).not.toContain(secret);
      const unknown = await f.call("missing_tool", { version: secret });
      expect(unknown.result.content[0]?.text).toContain("tools/list");
      expect(unknown.result.structuredContent.error).toEqual({
        code: "invalid_operation",
        message: unknown.result.content[0]?.text,
      });
      expect(JSON.stringify(unknown)).not.toContain(secret);
      expect(f.forward).not.toHaveBeenCalled();
    } finally {
      store.close();
    }
  });

  it("advertises an optional engine and forwards a concrete engine", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const f = catalogFixture(store);
      const name = "check_document_requirements";
      const schema = (await f.catalog()).result.tools.find(
        (tool) => tool.name === name,
      )?.inputSchema;
      if (!schema) throw new Error("Missing check schema");
      const args = { requirements: [{ kind: "package", name: "tikz" }] };
      const ajv = new Ajv2020();
      addFormats.default(ajv);
      const validate = ajv.compile(schema);
      expect(validate(args)).toBe(true);
      expect(validate({ ...args, engine: null })).toBe(false);
      for (const engine of ["lualatex", "xelatex"]) {
        await f.call(name, engine === "lualatex" ? args : { ...args, engine });
        expect(f.forward.mock.lastCall?.[0].operation).toMatchObject({
          name,
          arguments: { ...args, engine },
        });
      }
    } finally {
      store.close();
    }
  });

  it("uses the caller’s language throughout validation, sign-in and recovery", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const f = catalogFixture(store);
      const call = async (name: string, args: Record<string, unknown> = {}) =>
        (
          await toolRequest<ToolReply>(
            f.mcp,
            origin,
            f.token,
            "tools/call",
            { name, arguments: args },
            "ja",
          )
        ).result.content[0]?.text;
      expect(await call("get_render_status", { jobId: "private" })).toMatch(
        /jobId が正しくありません。.*参照/,
      );
      expect(
        await call("get_project_draft_file", {
          projectId: f.seal("project_" + "a".repeat(32)),
          path: "a.tex",
        }),
      ).toContain("version がありません。");
      const invalid = await call("get_project_draft_file", {
        projectId: f.seal("project_" + "a".repeat(32)),
        offset: 1.5,
      });
      expect(invalid).toContain("version がありません。数値");
      expect(invalid).toContain("path がありません。文字列");
      expect(invalid).toContain("offset が正しくありません。整数");
      expect(
        await call("get_render_status", {
          jobId: f.seal(jobId),
          waitSeconds: 11,
        }),
      ).toContain("waitSeconds が正しくありません。10以下");
      expect(f.forward).not.toHaveBeenCalled();
      for (const [code, pattern] of [
        [
          "reauthentication_required",
          /承認したブラウザー.*oauth\/connection.*ログイン/,
        ],
        ["insufficient_scope", /権限/],
        ["outcome_unknown", /送信後.*同じキー/],
      ] as const) {
        f.forward.mockRejectedValueOnce(new DispatchFailure(code));
        expect(await call("get_renderer_capabilities")).toMatch(pattern);
      }
      f.forward.mockResolvedValueOnce({
        result: {
          isError: true,
          structuredContent: { error: { code: "MAINTENANCE" } },
        },
      });
      expect(await call("get_renderer_capabilities")).toContain("保守");
    } finally {
      store.close();
    }
  });

  it("keeps legacy result JSON first and adds notices only for confirmed outcomes", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const f = catalogFixture(store);
      const args = { jobId: f.seal(jobId) };
      for (const status of ["running", "canceled", "succeeded", "failed"]) {
        const result = { job: { status } };
        f.forward.mockResolvedValueOnce({
          result: { structuredContent: { success: true, result } },
        });
        const reply = await f.call("cancel_render", args);
        expect(reply.result.structuredContent).toEqual({
          success: true,
          result,
        });
        expect(reply.result.content).toEqual([
          { type: "text", text: JSON.stringify(result) },
          ...(status === "running"
            ? [{ type: "text", text: "Cancellation request accepted." }]
            : []),
        ]);
      }
      for (const message of [
        "The rendering service is busy. New work is waiting.",
        "legacy pending with private-host",
        undefined,
      ]) {
        const error = { code: "PREVIEW_PENDING", retryAfterSeconds: 7 };
        f.forward.mockResolvedValueOnce({
          result: {
            isError: true,
            structuredContent: {
              success: false,
              error: { ...error, message, availableMiB: 98765 },
            },
          },
        });
        const reply = await toolRequest<ToolReply>(
          f.mcp,
          origin,
          f.token,
          "tools/call",
          { name: "get_render_preview", arguments: args },
          "ja",
        );
        const expected = message?.startsWith("The rendering")
          ? {
              ...error,
              message:
                "描画サービスが混雑しているため、新しい処理は開始を待っています。",
            }
          : error;
        expect(reply.result.structuredContent).toEqual({
          success: false,
          error: expected,
        });
        expect(reply.result.content).toEqual([
          { type: "text", text: JSON.stringify(expected) },
        ]);
        expect(JSON.stringify(reply)).not.toMatch(/private-host|98765/);
      }
      const uri =
        "latex-renderer://relay/" +
        f.seal(`latex-renderer://jobs/${jobId}/preview/1`, "resource");
      f.forward.mockResolvedValueOnce({
        error: {
          code: -32603,
          message: "The rendering service is busy. New work is waiting.",
          data: {
            code: "PREVIEW_PENDING",
            retryAfterSeconds: 7,
            host: "private-host",
          },
        },
      });
      const resource = await publicRequest<unknown>(
        f.mcp,
        f.token,
        "resources/read",
        { uri },
      );
      expect(resource).toMatchObject({
        error: {
          message: "The rendering service is busy. New work is waiting.",
          data: { code: "PREVIEW_PENDING", retryAfterSeconds: 7 },
        },
      });
      expect(JSON.stringify(resource)).not.toContain("private-host");
      const projectId = f.seal(`project_${"b".repeat(32)}`);
      f.forward.mockResolvedValueOnce({
        result: {
          structuredContent: {
            success: true,
            result: { project: { deleted: true } },
          },
        },
      });
      const deleted = await f.call("delete_project", { projectId });
      expect(deleted.result.content).toEqual([
        { type: "text", text: '{"project":{"deleted":true}}' },
        {
          type: "text",
          text: "Save any revision source ZIPs first. Deletion ends download access.",
        },
      ]);
      for (const [name, input] of [
        ["cancel_render", args],
        ["delete_project", { projectId }],
      ] as const) {
        f.forward.mockResolvedValueOnce({
          result: {
            isError: true,
            structuredContent: {
              success: false,
              error: { code: "FORBIDDEN", message: "secret" },
            },
          },
        });
        const failed = await f.call(name, input);
        expect(failed.result.structuredContent).toEqual({
          success: false,
          error: { code: "FORBIDDEN" },
        });
        expect(JSON.stringify(failed)).not.toMatch(/accepted|ZIP|secret/);
      }
    } finally {
      store.close();
    }
  });

  it.each(displayLocales)(
    "uses fixed gateway advice in %s without echoing the renderer",
    async (locale) => {
      const store = new SqliteConnectionStore(":memory:");
      try {
        const f = catalogFixture(store);
        const messages = browserMessages[locale];
        for (const [key, field] of [
          ["ATTACHMENT_UNSUPPORTED", "enableAttachments"],
          ["SVG_NOT_RETRYABLE", "svgRetry"],
          ["RETENTION_CONFLICT", "retentionConflict"],
        ] as const) {
          const message = messages[field];
          expect(message).not.toBe(messages.checkOperation);
          if (locale !== "en")
            expect(message).not.toBe(browserMessages.en[field]);
          if (field === "svgRetry") expect(message).toMatch(/PDF.*SVG/);
          for (const code of [key, key.toLowerCase()]) {
            f.forward.mockResolvedValueOnce({
              result: {
                isError: true,
                structuredContent: {
                  error: { code, message: "secret", expectedOffset: 1234 },
                },
                content: [{ type: "text", text: "secret" }],
              },
            });
            const reply = await toolRequest<ToolReply>(
              f.mcp,
              origin,
              f.token,
              "tools/call",
              { name: "get_renderer_capabilities", arguments: {} },
              locale,
            );
            expect(reply.result.structuredContent).toEqual({
              success: false,
              error: { code, message },
            });
            expect(reply.result.content).toEqual([
              { type: "text", text: message },
            ]);
          }
        }
      } finally {
        store.close();
      }
    },
  );

  it("adds next steps to bare gateway and Renderer errors", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const f = catalogFixture(store);
      for (const code of [
        "renderer_unavailable",
        "connection_offline",
        "connection_revoked",
        "insufficient_scope",
        "invalid_operation",
        "operation_expired",
        "attachment_unsupported",
        "renderer_upgrade_required",
      ] as const) {
        f.forward.mockRejectedValueOnce(new DispatchFailure(code));
        const reply = await f.call("get_renderer_capabilities", {});
        expect(reply.result.structuredContent.error).toEqual({
          code,
          ...((code === "invalid_operation" ||
            code === "attachment_unsupported") && {
            message: reply.result.content[0]?.text,
          }),
        });
        if (code === "attachment_unsupported")
          expect(reply.result.content[0]?.text).toBe(
            browserMessages.en.enableAttachments,
          );
        expect(reply.result.content[0]?.text).toMatch(/\. .{12,}\.$/);
      }
      f.forward.mockResolvedValueOnce({
        result: {
          isError: true,
          structuredContent: {
            error: { code: "UNLISTED_ERROR", message: "private text" },
          },
        },
      });
      const reply = await f.call("get_renderer_capabilities", {});
      expect(reply.result.content[0]?.text).toContain("before retrying");
      expect(JSON.stringify(reply)).not.toContain("private text");
    } finally {
      store.close();
    }
  });

  it("returns retry guidance only for a known busy refusal", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const f = catalogFixture(store);
      f.forward.mockRejectedValueOnce(new DispatchFailure("gateway_busy"));
      const busy = await f.call("create_render", { inlineSource: "test" });
      expect(busy.result.structuredContent.error).toEqual({
        code: "gateway_busy",
        retryAfterSeconds: 2,
      });
      expect(busy.result.content[0]?.text).toMatch(
        /did not carry out.*2 seconds/,
      );
      f.forward.mockRejectedValueOnce(new Error("connection lost"));
      const lost = await f.call("create_render", { inlineSource: "test" });
      expect(lost.result.structuredContent.error).toEqual({
        code: "outcome_unknown",
      });
      expect(lost.result.content[0]?.text).not.toContain("did not carry out");
      for (const waitSeconds of [-1, 1.5, 11]) {
        const reply = await f.call("get_render_status", {
          jobId: f.seal(jobId),
          waitSeconds,
        });
        expect(reply.result.structuredContent.error?.code).toBe(
          "invalid_operation",
        );
      }
      expect(f.forward).toHaveBeenCalledTimes(2);
      f.forward
        .mockResolvedValueOnce({
          result: {
            structuredContent: {
              success: true,
              result: { job: { status: "running" } },
            },
          },
        })
        .mockRejectedValueOnce(new DispatchFailure("gateway_busy"));
      const interrupted = await f.call("get_render_status", {
        jobId: f.seal(jobId),
        waitSeconds: 5,
      });
      expect(interrupted.result.structuredContent.error).toEqual({
        code: "gateway_busy",
        retryAfterSeconds: 2,
      });
      expect(interrupted.result.content[0]?.text).not.toContain(
        "did not carry out",
      );
    } finally {
      store.close();
    }
  });

  it("propagates lockdown for a gateway view and a forwarded tool without replay", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const { mcp, token, forward, probe } = catalogFixture(store, () =>
        Promise.reject(new DispatchFailure("LOCKDOWN")),
      );
      probe.mockRejectedValue(new DispatchFailure("LOCKDOWN"));
      for (const name of ["get_profile", "get_renderer_capabilities"]) {
        probe.mockClear();
        forward.mockClear();
        const response = await mcp(
          new Request(origin + "/mcp", {
            method: "POST",
            headers: {
              Authorization: "Bearer " + token,
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name, arguments: {} },
            }),
          }),
        );
        expect(response?.status).toBe(503);
        expect(await response?.json()).toMatchObject({
          error: { code: "LOCKDOWN" },
        });
        expect(probe).toHaveBeenCalledTimes(name === "get_profile" ? 1 : 0);
        expect(forward).toHaveBeenCalledTimes(name === "get_profile" ? 0 : 1);
      }
    } finally {
      store.close();
    }
  });

  it("reports a Renderer maintenance refusal as a distinct tool error", async () => {
    await using fixture = await rendererFixture();
    fixture.database.settings.upsert(
      "maintenance_mode",
      "reject-new-jobs",
      "test",
      new Date().toISOString(),
    );
    const blocked = await fixture.gateway.call("create_render", {
      inlineSource:
        "\\documentclass{article}\n\\begin{document}Test\\end{document}",
    });
    expect(blocked.result.isError).toBe(true);
    expect(blocked.result.structuredContent.error).toEqual({
      code: "renderer_maintenance",
    });
    expect(blocked.result.content[0]?.text).toContain(
      "Try again after maintenance ends",
    );
    expect(fixture.database.jobs.countActive()).toBe(0);
    const allowed = await fixture.gateway.call("get_authoring_guide", {
      topic: "remote",
    });
    expect(allowed.result.structuredContent).toMatchObject({
      success: true,
      result: { topic: "remote" },
    });
  });

  it("preserves unmarked resumable uploads through malformed and staged completions", async () => {
    await using fixture = await rendererFixture();
    const { database, renders, storage, userId } = fixture;
    const identity = { userId, scopes: ["mcp:render"] } as const;
    const handler = createRemoteMcpHandler(renders, "test");
    const complete = async (
      name: "import_source_attachment" | "request_attached_pdf_inspection",
      args: Record<string, unknown>,
    ) => {
      const response = await dispatchRelayOperation({
        handler,
        publicOrigin: "https://renderer.example.com",
        userId,
        scopes: identity.scopes,
        clientId: "test-relay",
        operation: { method: "tools/call", name, arguments: args },
        signal: new AbortController().signal,
      });
      expect(response.status).toBe(200);
      return (await response.json()) as ToolReply;
    };

    const zip = sourceLimitZip(4);
    const sha256 = createHash("sha256").update(zip).digest("hex");
    const { uploadId } = await renders.beginSourceUpload(
      identity,
      zip.length,
      sha256,
    );
    const firstChunk = zip.subarray(0, 64);
    await renders.uploadSourceChunk(
      identity,
      uploadId,
      0,
      firstChunk.toString("base64"),
    );
    const reserved = database.sources.get(uploadId);
    expect(reserved).toMatchObject({
      status: "uploading",
      upload_received_bytes: 64,
    });
    const chunkPath = join(storage, "sources", uploadId, ".chunks", "0");

    expect(
      await complete("import_source_attachment", {
        stagedFiles: [{ file_id: uploadId, file_name: "main.tex" }],
        paths: ["../main.tex"],
        idempotencyKey: "malformed-completion",
      }),
    ).toMatchObject({
      result: { structuredContent: { error: { code: "ZIP_DOT_PATH" } } },
    });
    expect(database.sources.get(uploadId)).toEqual(reserved);
    expect(await readFile(chunkPath)).toEqual(firstChunk);

    await renders.uploadSourceChunk(
      identity,
      uploadId,
      64,
      zip.subarray(64).toString("base64"),
    );
    expect(
      await complete("request_attached_pdf_inspection", {
        stagedFile: { file_id: uploadId },
        idempotencyKey: "unmarked-completion",
      }),
    ).toMatchObject({
      result: {
        structuredContent: { error: { code: "SOURCE_UPLOAD_MISMATCH" } },
      },
    });
    expect(database.sources.get(uploadId)).toMatchObject({
      status: "uploading",
      upload_received_bytes: zip.length,
      native_attachment: 0,
    });
    expect(
      await renders.finalizeSourceUpload(identity, uploadId),
    ).toMatchObject({
      id: uploadId,
      status: "ready",
      sha256,
    });
  });

  it("does not trust native operation names from a peer with partial capabilities", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const f = catalogFixture(store);
      f.forward.mockResolvedValueOnce({
        result: {
          structuredContent: {
            success: true,
            result: {
              capabilities: {
                connection: {
                  operations: [
                    "get_profile",
                    "import_attached_source_files",
                    "import_attached_tex_zip",
                    "inspect_attached_pdf",
                  ],
                },
              },
            },
          },
        },
      });
      expect(await f.call("get_renderer_capabilities", {})).toHaveProperty(
        capabilitiesPath + ".connection.operations",
        ["get_profile"],
      );
    } finally {
      store.close();
    }
  });

  it("rejects ambiguous native upload settings at startup", () => {
    const id = "profile_" + "a".repeat(32);
    for (const mode of ["", "ON", "true", " test"])
      expect(() =>
        nativeUploadPolicy({ GATEWAY_NATIVE_UPLOADS: mode }),
      ).toThrow(/GATEWAY_NATIVE_UPLOADS.*off.*test.*on/);
    for (const list of [
      "",
      "local-user",
      "*",
      id.toUpperCase(),
      id + ",",
      id + "," + id,
      id + " ",
      id.slice(1),
    ])
      expect(() =>
        nativeUploadPolicy({
          GATEWAY_NATIVE_UPLOADS: "test",
          GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS: list,
        }),
      ).toThrow(/GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS.*profile_.*32/);
    for (const mode of [undefined, "off", "on"])
      expect(() =>
        nativeUploadPolicy({
          GATEWAY_NATIVE_UPLOADS: mode,
          GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS: id,
        }),
      ).toThrow(/GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS.*empty/);
  });

  it.each([
    "https",
    "agent",
    "agent with lost completion",
    "switch during PUT",
    "switch after PUT",
  ] as const)(
    "streams native ZIP, loose files and PDF through the %s dispatch path with bound completion",
    async (route) => {
      const kind = route === "https" ? "https" : "agent";
      let expectedRoute = kind;
      const quota = 4096;
      await using fixture = await rendererFixture(undefined, undefined, quota);
      const { store, database } = fixture;
      const { auth, keys } = authorization(store, kind);
      const other = store.createAuthorization(
        { ...auth, localGrantId: "other-grant" },
        Date.now(),
        kind === "https" ? () => "other-opaque-credentials" : undefined,
      );
      const { auth: readOnly } = authorization(store, kind, ["mcp:read"]);
      const tokens = new GatewayOAuthTokens(origin, store.oauth, key, 300_000);
      const pair = publicGatewayTokenPair(tokens, auth);
      const token = pair.access_token;
      const otherToken = publicGatewayBearer(tokens, other);
      const readToken = publicGatewayBearer(tokens, readOnly);
      const references = new RelayReferences(key);
      let loseChunkReply = true;
      let loseFinalizeReply = true;
      let chunksSent = 0;
      let switchOnChunk = false;
      let pdfCompletions = 0;
      let stagedImportKey: unknown;
      const batchReservations: unknown[] = [];
      let loseLooseReply = true;
      let losePdfReply = false;
      let narrowed = false;
      const forwarded: string[] = [];
      const forward: DispatchTransport = async (input) => {
        forwarded.push(
          input.operation.method === "tools/call"
            ? input.operation.name
            : input.operation.method,
        );
        if (
          narrowed &&
          input.operation.method === "tools/call" &&
          input.operation.name === "check_renderer_availability"
        )
          return { available: true, scopes: ["mcp:read"] };
        // A different grant stays on its original route and can only probe
        // availability when its locally invalid completion is rejected.
        if (input.authorization.id === other.id) {
          expect(input.operation).toMatchObject({
            name: "check_renderer_availability",
          });
          expect(input.transport.endpoint.kind).toBe(kind);
        } else expect(input.transport.endpoint.kind).toBe(expectedRoute);
        const reply = await fixture.gateway.forward(input);
        if (input.operation.method === "tools/call") {
          if (input.operation.name === "upload_source_chunk") {
            chunksSent++;
            if (switchOnChunk) {
              switchOnChunk = false;
              switchToHttps(store, auth, keys.instancePrivateKey);
              expectedRoute = "https";
            }
          }
          if (input.operation.name === "request_attached_pdf_inspection")
            pdfCompletions++;
          if (
            input.operation.name === "begin_source_upload" &&
            "nativeAttachments" in input.operation.arguments
          )
            batchReservations.push(reply);
          if (
            input.operation.name === "upload_source_chunk" &&
            loseChunkReply
          ) {
            loseChunkReply = false;
            throw new Error("Lost reply after local chunk acceptance");
          }
          if (
            input.operation.name === "finalize_source_upload" &&
            loseFinalizeReply
          ) {
            loseFinalizeReply = false;
            throw new Error("Lost reply after local finalization");
          }
          if (
            input.operation.name === "import_source_attachment" &&
            loseLooseReply
          ) {
            stagedImportKey = input.operation.arguments.idempotencyKey;
            loseLooseReply = false;
            throw new Error("Lost reply after local loose-file import");
          }
          if (
            input.operation.name === "request_attached_pdf_inspection" &&
            losePdfReply
          ) {
            losePdfReply = false;
            throw new Error("Lost reply after local PDF acceptance");
          }
        }
        return reply;
      };
      const dispatch = new RendererDispatch(
        store,
        { https: forward, agent: forward },
        2,
      );
      let now = Date.now();
      const uploads = createNativeUploads({
        origin,
        store,
        dispatch,
        maxBytes: 4096,
        maxFrameBytes: 4224,
        pending: 16,
        concurrency: 2,
        clock: () => now,
      });
      const on = nativeUploadPolicy({ GATEWAY_NATIVE_UPLOADS: "on" });
      let allowed = on;
      const mcp = createPublicMcp({
        version: "test",
        tokens,
        dispatch,
        references,
        nativeUploadsAllowed: (id) => allowed(id),
        download: () => undefined,
        maxRequestBytes: 8192,
        maxResponseBytes: 8192,
        maxSourceBytes: 4096,
        transport: (id) => store.transport(id),
        uploads,
      });
      const bytes = sourceLimitZip(4);
      const digest = createHash("sha256").update(bytes).digest("base64url");
      const file = {
        id: "file-1",
        name: "tex.zip",
        size: bytes.length,
        mimeType: "application/octet-stream",
        digest: { algorithm: "sha-256", value: digest },
      };
      const name = "import_attached_tex_zip";
      const revision = "2026-07-28";
      const extension = "io.modelcontextprotocol/files";
      const params = { name, arguments: { file } };
      async function rpc<T>(
        method: string,
        parameters: Record<string, unknown>,
        { bearer = token, capability = true, status = 200, language = "" } = {},
      ) {
        const response = await mcp(
          new Request(`${origin}/mcp`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${bearer}`,
              ...(language && { "Accept-Language": language }),
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
              "Mcp-Protocol-Version": revision,
              "Mcp-Method": method,
              ...(typeof parameters.name === "string"
                ? { "Mcp-Name": parameters.name }
                : {}),
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method,
              params: {
                ...parameters,
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": revision,
                  "io.modelcontextprotocol/clientInfo": {
                    name: "wire test",
                    version: "1",
                  },
                  "io.modelcontextprotocol/clientCapabilities": capability
                    ? { extensions: { [extension]: { upload: {} } } }
                    : {},
                },
              },
            }),
          }),
        );
        const raw = await response?.text();
        expect(response?.status, raw).toBe(status);
        return JSON.parse(raw ?? "null") as T;
      }
      async function put(url: string, data = bytes, length = bytes.length) {
        return (
          await uploads.handle(
            new Request(url, {
              method: "PUT",
              headers: {
                "Content-Type": "application/octet-stream",
                "Content-Length": String(length),
              },
              body: new Uint8Array(data),
            }),
          )
        )?.status;
      }
      type Handshake = {
        result: { requestState: string; uploads: { url: string }[] };
      };
      const toolsCall = "tools/call";
      const nativeNames = [
        "import_attached_source_files",
        "import_attached_tex_zip",
        "inspect_attached_pdf",
      ];
      const unknown = { name: "unknown_tool", arguments: {} };
      async function checkOffer(
        visible: boolean,
        bearer = token,
        render = true,
      ) {
        const discovered = await rpc<{
          result: { capabilities: { extensions: Record<string, unknown> } };
        }>("server/discover", {}, { bearer });
        expect(discovered.result.capabilities.extensions[extension]).toEqual(
          visible ? { upload: {} } : {},
        );
        const list = await rpc<{ result: { tools: { name: string }[] } }>(
          "tools/list",
          {},
          { bearer },
        );
        expect(list.result).toMatchObject({ cacheScope: "private", ttlMs: 0 });
        const names = list.result.tools.map((tool) => tool.name);
        const caps = await rpc<ToolReply>(
          toolsCall,
          { name: "get_renderer_capabilities", arguments: {} },
          { bearer },
        );
        const result = caps.result.structuredContent.result as {
          capabilities: { connection: { operations: string[] } };
        };
        expect(JSON.parse(caps.result.content[0]?.text ?? "null")).toEqual(
          result,
        );
        for (const set of [names, result.capabilities.connection.operations])
          expect(
            set.filter((item) => nativeNames.includes(item)).sort(),
          ).toEqual(visible ? nativeNames : []);
        for (const host of [
          "import_source_attachment",
          "request_attached_pdf_inspection",
        ])
          expect(names.includes(host)).toBe(render);
        if (!visible) {
          const before = forwarded.length;
          const missing = await rpc(toolsCall, unknown, { bearer });
          for (const name of nativeNames)
            expect(
              await rpc(
                toolsCall,
                { name, arguments: { profileId: readOnly.profileId } },
                { bearer },
              ),
            ).toEqual(missing);
          // Even unknown tools check whether the Renderer has stopped.
          expect(forwarded.slice(before)).toEqual(
            Array.from(
              { length: nativeNames.length + 1 },
              () => "check_renderer_availability",
            ),
          );
        }
      }
      if (route === "https") {
        allowed = nativeUploadPolicy({});
        await checkOffer(false);
        allowed = nativeUploadPolicy({ GATEWAY_NATIVE_UPLOADS: "off" });
        await checkOffer(false);
        expect(
          await rpc(toolsCall, { name: "get_profile", arguments: {} }),
        ).toMatchObject({
          result: { structuredContent: { id: auth.profileId } },
        });
        const testProfiles = (ids: string) =>
          nativeUploadPolicy({
            GATEWAY_NATIVE_UPLOADS: "test",
            GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS: ids,
          });
        allowed = testProfiles(readOnly.profileId);
        await checkOffer(false);
        allowed = testProfiles(readOnly.profileId + "," + auth.profileId);
        await checkOffer(true);
        await checkOffer(false, readToken, false);
        allowed = on;
        await checkOffer(true);
        narrowed = true;
        await checkOffer(false, token, false);
        narrowed = false;
        const legacy = await publicRequest<{ result: object }>(
          mcp,
          token,
          "tools/list",
          {},
        );
        expect(legacy.result).not.toHaveProperty("cacheScope");
      }
      expect(await rpc("server/discover", {})).toMatchObject({
        result: {
          capabilities: { extensions: { [extension]: { upload: {} } } },
        },
      });
      const listing = await rpc<{
        result: { tools: { name: string; description?: string }[] };
      }>("tools/list", {}, { capability: false });
      assertCatalogHeadroom(listing);
      assertToolListingMetadata(listing.result);
      const uploadTool = listing.result.tools.find(
        (tool) => tool.name === name,
      );
      expect(uploadTool).not.toHaveProperty("inputSchema.$schema");
      expect(uploadTool).toMatchObject({
        inputSchema: {
          properties: { file: { "x-mcp-file": { maxSize: 4096 } } },
        },
      });
      const malformed = await rpc<ToolReply>(toolsCall, {
        name,
        arguments: { file: { ...file, size: "sensitive-size" } },
      });
      expect(malformed.result.isError).toBe(true);
      expect(malformed.result.structuredContent).toEqual({
        success: false,
        error: {
          code: "invalid_operation",
          message: malformed.result.content[0]?.text,
        },
      });
      expect(malformed.result.content[0]?.text).toContain("file.size");
      expect(JSON.stringify(malformed)).not.toContain("sensitive-size");
      const invalidFiles = await rpc<ToolReply>(
        toolsCall,
        {
          name: "import_attached_source_files",
          arguments: { files: [], paths: ["sensitive-path".repeat(100)] },
        },
        { language: "ja" },
      );
      const guidance = invalidFiles.result.content[0]?.text;
      expect(invalidFiles.result.structuredContent).toEqual({
        success: false,
        error: { code: "invalid_operation", message: guidance },
      });
      expect(guidance).toMatch(/files.*要素数が1以上の配列/);
      expect(guidance).toMatch(/paths\[0\].*文字数が1024以下の文字列/);
      expect(JSON.stringify(invalidFiles)).not.toContain("sensitive-path");
      // Native intake only adds new Sources or inspection requests.
      for (const tool of [
        "import_attached_tex_zip",
        "import_attached_source_files",
        "inspect_attached_pdf",
      ])
        expect(
          listing.result.tools.find((item) => item.name === tool),
        ).toMatchObject({
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            openWorldHint: false,
          },
        });
      const lookupTool = listing.result.tools.find(
        ({ name }) => name === "get_source_attachment_status",
      );
      expect(lookupTool?.description).toContain(
        "host-URL import_source_attachment",
      );
      expect(
        await rpc(toolsCall, params, { capability: false, status: 400 }),
      ).toMatchObject({
        error: {
          code: -32021,
          data: {
            requiredCapabilities: {
              extensions: { [extension]: { upload: {} } },
            },
          },
        },
      });
      expect(await rpc(toolsCall, params, { bearer: readToken })).toEqual(
        await rpc(toolsCall, unknown, { bearer: readToken }),
      );
      expect(
        await fixture.direct("begin_source_upload", {
          expectedBytes: bytes.length,
          sha256: Buffer.from(digest, "base64url").toString("hex"),
          nativeAttachment: true,
        }),
      ).toMatchObject({ result: { isError: true } });
      expect(database.sources.list()).toHaveLength(0);
      const { result } = await rpc<Handshake>(toolsCall, params);
      expect(result).toMatchObject({
        resultType: "upload_required",
        uploads: [{ fileId: file.id, credentials: "omit" }],
      });
      expect(database.sources.list()).toMatchObject([{ native_attachment: 1 }]);
      const url = result.uploads[0]?.url ?? "";
      expect(new URL(url).origin).toBe(origin);
      const second = { ...params, requestState: result.requestState };
      allowed = nativeUploadPolicy({});
      expect(await rpc(toolsCall, params)).toEqual(
        await rpc(toolsCall, unknown),
      );
      // A made-up state must not even reach native client capability validation.
      const invented = "x".repeat(43);
      expect(
        await rpc(
          toolsCall,
          { ...params, requestState: invented },
          { capability: false },
        ),
      ).toEqual(
        await rpc(
          toolsCall,
          { ...unknown, requestState: invented },
          { capability: false },
        ),
      );
      expect(await rpc(toolsCall, second)).toMatchObject({
        result: { isError: true },
      });
      expect(
        await rpc(toolsCall, second, { bearer: otherToken }),
      ).toMatchObject({
        error: { code: -32602 },
      });
      expect(
        await rpc(toolsCall, {
          ...second,
          arguments: { file: { ...file, name: "replacement.zip" } },
        }),
      ).toMatchObject({ error: { code: -32602 } });
      expect(
        await rpc(toolsCall, {
          ...second,
          name: "get_profile",
          arguments: {},
        }),
      ).toMatchObject({ error: { code: -32602 } });
      expect(await put(url, bytes, 1)).toBe(400);
      expect(await put(url)).toBe(503);
      expect(database.sources.list()).toMatchObject([
        { status: "uploading", upload_received_bytes: 96 },
      ]);
      expect(await put(url, Buffer.concat([bytes, Buffer.from("extra")]))).toBe(
        413,
      );
      const changed = Buffer.from(bytes);
      changed[changed.length - 1] = (changed.at(-1) ?? 0) ^ 1;
      expect(await put(url, changed)).toBe(422);
      expect(database.sources.list()[0]?.upload_received_bytes).toBeLessThan(
        bytes.length,
      );
      // Discard the first successful HTTP acknowledgement and retry the same PUT.
      switchOnChunk = route === "switch during PUT";
      const beforePut = chunksSent;
      expect(await put(url)).toBe(204);
      const acceptedChunks = chunksSent;
      expect(acceptedChunks - beforePut).toBeGreaterThan(1);
      if (route === "switch after PUT") {
        switchToHttps(store, auth, keys.instancePrivateKey);
        expectedRoute = "https";
        expect(await put(url)).toBe(204);
        const current = store.authorization(auth.id);
        if (!current) throw new Error("Expected switched authorization");
        const lookup = vi.spyOn(store, "authorization");
        for (const change of [
          { profileId: "other" },
          { instanceId: "other" },
          { scopes: ["mcp:read"] as const },
        ]) {
          lookup.mockReturnValueOnce({ ...current, ...change });
          expect(await put(url)).toBe(404);
        }
        lookup.mockRestore();
      }
      expect(await put(url, changed)).toBe(422);
      expect(await put(url)).toBe(204);
      expect(chunksSent).toBe(acceptedChunks);
      expect(database.sources.list()).toMatchObject([
        { status: "uploading", upload_received_bytes: bytes.length },
      ]);
      // Member order and a new access token for this same grant do not change the operation.
      const reordered = {
        ...second,
        arguments: {
          file: {
            digest: file.digest,
            size: file.size,
            mimeType: file.mimeType,
            name: file.name,
            id: file.id,
          },
        },
      };
      const uncertain = await rpc<ToolReply>(toolsCall, reordered, {
        language: "en",
      });
      expect(uncertain).toMatchObject({
        result: { structuredContent: { error: { code: "outcome_unknown" } } },
      });
      expect(uncertain.result.content[0]?.text).toContain(
        "Retry the same completion call",
      );
      expect(JSON.stringify(uncertain)).not.toContain(
        "get_source_upload_status",
      );
      const renewed = tokens.refresh(
        "test-client",
        new URLSearchParams({
          refresh_token: pair.refresh_token,
          resource: tokens.resource,
        }),
      );
      const completed = await rpc<ToolReply>(toolsCall, reordered, {
        bearer: renewed.access_token,
      });
      expect(returnedReference(completed, "source")).toMatch(/^lrref_/);
      expect(database.sources.list()).toMatchObject([
        { status: "ready", size: bytes.length },
      ]);
      expect(
        await rpc(toolsCall, second, { bearer: renewed.access_token }),
      ).toEqual(completed);
      expect(await put(url)).toBe(204);
      expect(chunksSent).toBe(acceptedChunks);

      allowed = on;
      const invalidZip = Buffer.alloc(bytes.length);
      const invalidParams = {
        name,
        arguments: {
          file: {
            ...file,
            digest: {
              algorithm: "sha-256",
              value: createHash("sha256")
                .update(invalidZip)
                .digest("base64url"),
            },
          },
        },
      };
      const invalid = await rpc<Handshake>(toolsCall, invalidParams);
      expect(await put(invalid.result.uploads[0]?.url ?? "", invalidZip)).toBe(
        204,
      );
      expect(
        await rpc(toolsCall, {
          ...invalidParams,
          requestState: invalid.result.requestState,
        }),
      ).toMatchObject({ result: { isError: true } });
      expect(
        database.sources.list().filter((source) => source.status === "ready"),
      ).toHaveLength(1);

      function attachment(
        id: string,
        name: string,
        bytes: Buffer,
        mimeType: string,
      ) {
        return {
          id,
          name,
          mimeType,
          size: bytes.length,
          digest: {
            algorithm: "sha-256",
            value: createHash("sha256").update(bytes).digest("base64url"),
          },
        };
      }
      const tex = Buffer.from("Loose TeX document");
      const sty = Buffer.from("% local style");
      const loose = {
        name: "import_attached_source_files",
        arguments: {
          files: [
            attachment("tex", "main.tex", tex, "text/plain"),
            attachment("style", "style.sty", sty, "application/octet-stream"),
          ],
          paths: ["docs/main.tex", "styles/style.sty"],
          entrypoint: "docs/main.tex",
        },
      };
      expect(
        listing.result.tools.find((tool) => tool.name === loose.name),
      ).toMatchObject({
        inputSchema: {
          properties: { files: { items: { "x-mcp-file": { maxSize: 4096 } } } },
        },
      });
      expect(
        await rpc(toolsCall, {
          ...loose,
          arguments: {
            ...loose.arguments,
            files: [loose.arguments.files[0], loose.arguments.files[0]],
          },
        }),
      ).toMatchObject({ result: { isError: true } });
      // There is room for the first file alone. The second reservation must
      // fail without leaving the first reservation counted against the user.
      const used = database.jobs.storageUsageForUser(fixture.userId);
      const identity = {
        userId: fixture.userId,
        scopes: ["mcp:render"],
      } as const;
      const filler = await fixture.renders.beginSourceUpload(
        identity,
        quota - used - tex.length - sty.length,
        "1".repeat(64),
      );
      const blocker = await fixture.renders.beginSourceUpload(
        identity,
        sty.length,
        "2".repeat(64),
      );
      const beforeBatch = database.sources.list();
      const beforeDirectories = await readdir(join(fixture.storage, "sources"));
      expect(await rpc(toolsCall, loose)).toMatchObject({
        result: { isError: true },
      });
      expect(batchReservations).toHaveLength(1);
      expect(batchReservations[0]).toMatchObject({
        result: {
          structuredContent: { error: { code: "USER_STORAGE_QUOTA" } },
        },
      });
      expect(database.jobs.storageUsageForUser(fixture.userId)).toBe(
        quota - tex.length,
      );
      expect(database.sources.list()).toEqual(beforeBatch);
      expect(await readdir(join(fixture.storage, "sources"))).toEqual(
        beforeDirectories,
      );
      database.sources.discardReservation(blocker.uploadId);
      const batch = await rpc<Handshake>(toolsCall, loose);
      const stagedBatch = database.sources
        .list()
        .filter((source) => !beforeBatch.some(({ id }) => id === source.id));
      expect(stagedBatch).toMatchObject([
        { native_attachment: 1 },
        { native_attachment: 1 },
      ]);
      const batchIds = stagedBatch.map(({ id }) => id);
      expect(database.jobs.storageUsageForUser(fixture.userId)).toBe(quota);
      database.sources.discardReservation(filler.uploadId);
      expect(batch.result.uploads).toMatchObject([
        { fileId: "tex" },
        { fileId: "style" },
      ]);
      const batchSecond = { ...loose, requestState: batch.result.requestState };
      expect(
        await put(batch.result.uploads[1]?.url ?? "", sty, sty.length),
      ).toBe(204);
      expect(await rpc(toolsCall, batchSecond)).toMatchObject({
        result: { isError: true },
      });
      expect(
        await put(batch.result.uploads[0]?.url ?? "", tex, tex.length),
      ).toBe(204);
      expect(await rpc(toolsCall, batchSecond)).toMatchObject({
        result: { structuredContent: { error: { code: "outcome_unknown" } } },
      });
      expect(batchIds).toHaveLength(2);
      await expectStagingDiscarded(batchIds);
      const imported = await rpc<ToolReply>(toolsCall, batchSecond);
      expect(returnedReference(imported, "source")).toMatch(/^lrref_/);
      expect(imported.result.structuredContent.result).toMatchObject({
        source: { paths: ["docs/main.tex", "styles/style.sty"] },
        entrypoint: "docs/main.tex",
        receipts: [
          {
            originalName: "main.tex",
            path: "docs/main.tex",
            sha256: createHash("sha256").update(tex).digest("hex"),
          },
          {
            originalName: "style.sty",
            path: "styles/style.sty",
            sha256: createHash("sha256").update(sty).digest("hex"),
          },
        ],
      });
      expect(typeof stagedImportKey).toBe("string");
      expect(
        await rpc(toolsCall, {
          name: "get_source_attachment_status",
          arguments: { idempotencyKey: stagedImportKey },
        }),
      ).toMatchObject({
        result: {
          structuredContent: { success: true, result: { status: "unknown" } },
        },
      });

      function currentSourceIds() {
        return new Set(database.sources.list().map(({ id }) => id));
      }
      function newSourceIds(before: ReadonlySet<string>) {
        return [...currentSourceIds()].filter((id) => !before.has(id));
      }
      async function expectStagingDiscarded(ids: string[]) {
        const directories = await readdir(join(fixture.storage, "sources"));
        for (const id of ids) {
          expect(database.sources.get(id)).toBeUndefined();
          expect(directories).not.toContain(id);
        }
      }
      const single = {
        ...loose,
        arguments: {
          files: [loose.arguments.files[0]],
          paths: ["single/main.tex"],
          entrypoint: "single/main.tex",
        },
      };
      const beforeSingle = currentSourceIds();
      const singleRequest = await rpc<Handshake>(toolsCall, single);
      expect(singleRequest.result.uploads).toHaveLength(1);
      const singleIds = newSourceIds(beforeSingle);
      expect(singleIds).toHaveLength(1);
      expect(
        await put(singleRequest.result.uploads[0]?.url ?? "", tex, tex.length),
      ).toBe(204);
      const singleCompletion = {
        ...single,
        requestState: singleRequest.result.requestState,
      };
      const quotaFiller = await fixture.renders.beginSourceUpload(
        identity,
        quota - database.jobs.storageUsageForUser(fixture.userId),
        "3".repeat(64),
      );
      expect(await rpc(toolsCall, singleCompletion)).toMatchObject({
        result: {
          structuredContent: { error: { code: "USER_STORAGE_QUOTA" } },
        },
      });
      expect(database.sources.get(singleIds[0] ?? "")?.status).toBe(
        "uploading",
      );
      database.sources.discardReservation(quotaFiller.uploadId);
      expect(await rpc(toolsCall, singleCompletion)).toMatchObject({
        result: {
          structuredContent: {
            result: {
              source: { paths: ["single/main.tex"] },
              entrypoint: "single/main.tex",
            },
          },
        },
      });
      await expectStagingDiscarded(singleIds);

      const invalidLoose = {
        ...loose,
        arguments: {
          ...loose.arguments,
          paths: ["../main.tex", "styles/style.sty"],
        },
      };
      const beforeInvalidLoose = currentSourceIds();
      const invalidBatch = await rpc<Handshake>(toolsCall, invalidLoose);
      const invalidLooseIds = newSourceIds(beforeInvalidLoose);
      expect(invalidLooseIds).toHaveLength(2);
      expect(
        await put(invalidBatch.result.uploads[0]?.url ?? "", tex, tex.length),
      ).toBe(204);
      expect(
        await put(invalidBatch.result.uploads[1]?.url ?? "", sty, sty.length),
      ).toBe(204);
      expect(
        await rpc(toolsCall, {
          ...invalidLoose,
          requestState: invalidBatch.result.requestState,
        }),
      ).toMatchObject({ result: { isError: true } });
      await expectStagingDiscarded(invalidLooseIds);

      async function uploadPdf(bytes: Buffer) {
        const args = {
          name: "inspect_attached_pdf",
          arguments: {
            file: attachment("pdf", "draft.pdf", bytes, "application/pdf"),
          },
        };
        const request = await rpc<Handshake>(toolsCall, args);
        expect(
          await put(request.result.uploads[0]?.url ?? "", bytes, bytes.length),
        ).toBe(204);
        return { ...args, requestState: request.result.requestState };
      }
      const beforeInvalidPdf = currentSourceIds();
      const quotaBeforePdf = database.jobs.storageUsageForUser(fixture.userId);
      const invalidPdf = await uploadPdf(Buffer.from("This is not a PDF"));
      const invalidPdfIds = newSourceIds(beforeInvalidPdf);
      expect(invalidPdfIds).toHaveLength(1);
      expect(await rpc(toolsCall, invalidPdf)).toMatchObject({
        result: {
          structuredContent: { error: { code: "PDF_UPLOAD_INVALID" } },
        },
      });
      await expectStagingDiscarded(invalidPdfIds);
      expect(database.jobs.storageUsageForUser(fixture.userId)).toBe(
        quotaBeforePdf,
      );
      const pdfCompletion = await uploadPdf(pdf);
      const pdfIds = newSourceIds(beforeInvalidPdf);
      expect(pdfIds).toHaveLength(1);
      const beforePdf = pdfCompletions;
      losePdfReply = true;
      expect(await rpc(toolsCall, pdfCompletion)).toMatchObject({
        result: { structuredContent: { error: { code: "outcome_unknown" } } },
      });
      await expectStagingDiscarded(pdfIds);
      // The first successful response is dropped on the client side. The
      // retry must recover the exact reference without calling the Renderer.
      if (route === "agent with lost completion") {
        switchToHttps(store, auth, keys.instancePrivateKey);
        expectedRoute = "https";
      }
      const droppedPdfReply = await rpc<ToolReply>(toolsCall, pdfCompletion);
      expect(
        await rpc(toolsCall, pdfCompletion, { bearer: otherToken }),
      ).toMatchObject({ error: { code: -32602 } });
      expect(
        await rpc(toolsCall, {
          ...pdfCompletion,
          arguments: {
            file: { ...pdfCompletion.arguments.file, name: "changed.pdf" },
          },
        }),
      ).toMatchObject({ error: { code: -32602 } });
      if (route === "agent") {
        switchToHttps(store, auth, keys.instancePrivateKey);
        expectedRoute = "https";
      }
      const retriedPdf = await rpc<ToolReply>(toolsCall, pdfCompletion, {
        bearer: renewed.access_token,
      });
      expect(retriedPdf).toEqual(droppedPdfReply);
      expect(pdfCompletions - beforePdf).toBe(2);
      const acceptedPdf = retriedPdf.result.structuredContent.result;
      expect(acceptedPdf).toMatchObject({
        pdfSha256: target.sha256,
        state: "queued",
      });
      expect(acceptedPdf?.uploadId).toMatch(/^lrref_/);
      expect(
        await rpc(toolsCall, {
          name: "get_attached_pdf_inspection",
          arguments: {
            uploadId: acceptedPdf?.uploadId,
            pdfSha256: target.sha256,
          },
        }),
      ).toMatchObject({
        result: { structuredContent: { result: { pdfSha256: target.sha256 } } },
      });

      const reduced = tokens.refresh(
        "test-client",
        new URLSearchParams({
          refresh_token: renewed.refresh_token,
          resource: tokens.resource,
          scope: "mcp:read",
        }),
      );
      const narrow = await rpc<{ result: { tools: { name: string }[] } }>(
        "tools/list",
        {},
        { bearer: reduced.access_token },
      );
      expect(narrow.result.tools.map((tool) => tool.name)).not.toContain(
        "inspect_attached_pdf",
      );
      expect(
        await rpc(toolsCall, pdfCompletion, { bearer: reduced.access_token }),
      ).toEqual(
        await rpc(
          toolsCall,
          { ...unknown, requestState: pdfCompletion.requestState },
          { bearer: reduced.access_token },
        ),
      );

      const expiring = await rpc<Handshake>(toolsCall, params);
      now += 20 * 60_000 + 1;
      expect(await put(url)).toBe(404);
      expect(await put(expiring.result.uploads[0]?.url ?? "")).toBe(404);
      now += 5 * 60_000;
      expect(
        await rpc(toolsCall, {
          ...params,
          requestState: expiring.result.requestState,
        }),
      ).toMatchObject({ error: { code: -32602 } });
      expect(await rpc(toolsCall, pdfCompletion)).toMatchObject({
        error: { code: -32602 },
      });
      uploads.cleanup();
      now = Date.now();
      const revoked = await rpc<Handshake>(toolsCall, params);
      const revokedUrl = revoked.result.uploads[0]?.url ?? "";
      expect(await put(revokedUrl)).toBe(204);
      const revokedCompletion = {
        ...params,
        requestState: revoked.result.requestState,
      };
      expect(
        returnedReference(
          await rpc<ToolReply>(toolsCall, revokedCompletion),
          "source",
        ),
      ).toMatch(/^lrref_/);
      store.revokeAuthorization(auth.id, now);
      expect(await put(revokedUrl)).toBe(404);
      expect(
        await rpc(toolsCall, revokedCompletion, { status: 401 }),
      ).toMatchObject({ error: "invalid_token" });
    },
  );

  it("preserves selected Renderer capabilities and enforces the distinct public upload ceiling", async () => {
    const publicMaxBytes = 1024 ** 2;
    await using fixture = await rendererFixture(
      raisedSourceLimits,
      publicMaxBytes,
    );
    const { database, direct, gateway, storage } = fixture;
    database.settings.upsert(
      "preview_max_pixels",
      4000000,
      "owner",
      new Date().toISOString(),
    );
    const capabilities = await direct("get_renderer_capabilities", {});
    const sourceLimits = {
      inlineBytes: 64 * 1024,
      directBytes: 4 * 1024 ** 2,
      directFiles: 100,
      directFileBytes: 1024 ** 2,
      uploadBytes: raisedSourceLimits.maxUploadBytes,
      files: raisedSourceLimits.maxFileCount,
      fileBytes: raisedSourceLimits.maxUploadBytes,
      chunkBytes: 512 * 1024,
      maxZipEntries: raisedSourceLimits.maxZipEntries,
      maxExtractedBytes: raisedSourceLimits.maxExtractedBytes,
    };
    expect(capabilities).toHaveProperty(
      `${capabilitiesPath}.sourceLimits`,
      sourceLimits,
    );
    expect(capabilities.result.content[0]?.text).toContain(
      "ZIP limits allow up to 1200 entries and 125829120 extracted bytes.",
    );
    const publicCapabilities = await gateway.call(
      "get_renderer_capabilities",
      {},
    );
    for (const reply of [capabilities, publicCapabilities])
      expect(reply).toHaveProperty(
        `${capabilitiesPath}.connection.previewLimits.maxPixels`,
        4000000,
      );
    expect(publicCapabilities).toHaveProperty(
      `${capabilitiesPath}.sourceLimits`,
      sourceLimits,
    );
    // Clients that pass only text to the model get the same result.
    expect(
      JSON.parse(publicCapabilities.result.content[0]?.text ?? "null"),
    ).toEqual(publicCapabilities.result.structuredContent.result);
    expect(publicCapabilities).toHaveProperty(
      `${capabilitiesPath}.transportLimits`,
      {
        maxChunkedUploadBytes: publicMaxBytes,
      },
    );
    expect(publicCapabilities).toHaveProperty(
      `${capabilitiesPath}.connection.deliveryModes`,
      ["inline_image", "mcp_resource"],
    );
    expect(publicCapabilities.result.content).toHaveLength(1);
    const accepted = { result: { structuredContent: { success: true } } };
    const files = sourceLimitFiles(101);
    expect(
      await gateway.call("create_source", { files: files.slice(0, 100) }),
    ).toMatchObject(accepted);
    expect(await direct("create_source", { files })).not.toMatchObject(
      accepted,
    );
    expect(await gateway.call("create_source", { files })).toMatchObject({
      result: {
        structuredContent: {
          success: false,
          error: { code: "invalid_operation" },
        },
      },
    });

    const uploadZip = async (count: number) => {
      const archive = sourceLimitZip(count);
      const sha256 = createHash("sha256").update(archive).digest("hex");
      const reservation = await gateway.call("begin_source_upload", {
        expectedBytes: archive.length,
        sha256,
      });
      const upload = reservation.result.structuredContent.result?.upload;
      if (!isRecord(upload) || typeof upload.uploadId !== "string")
        throw new Error("Missing upload reference");
      const { uploadId } = upload;
      expect(uploadId).toMatch(/^lrref_/);
      expect(
        await gateway.call("upload_source_chunk", {
          uploadId,
          offset: 0,
          base64: archive.toString("base64"),
        }),
      ).toMatchObject(accepted);
      const sourceId = gateway.open(uploadId);
      const uploadRoot = join(storage, "sources", sourceId);
      expect(await readdir(join(uploadRoot, ".chunks"))).toEqual(["0"]);
      return {
        sourceId,
        uploadRoot,
        result: await gateway.call("finalize_source_upload", { uploadId }),
      };
    };
    const withinLimit = await uploadZip(sourceLimits.files);
    expect(withinLimit.result).toMatchObject({
      result: {
        structuredContent: {
          success: true,
          result: { source: { status: "ready" } },
        },
      },
    });
    const overLimit = await uploadZip(sourceLimits.files + 1);
    expect(overLimit.result).toMatchObject({
      result: {
        structuredContent: {
          success: false,
          error: { code: "ZIP_TOO_MANY_FILES" },
        },
      },
    });
    expect(database.sources.get(overLimit.sourceId)).toBeUndefined();
    await expect(readdir(overLimit.uploadRoot)).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(
      database.raw.prepare("SELECT COUNT(*) AS n FROM jobs").get(),
    ).toEqual({
      n: 0,
    });

    const upload = {
      expectedBytes: publicMaxBytes,
      sha256: "f".repeat(64),
    };
    expect(await gateway.call("begin_source_upload", upload)).toMatchObject(
      accepted,
    );
    const beforeDenied = gateway.forward.mock.calls.length;
    const oversizedUpload = { ...upload, expectedBytes: publicMaxBytes + 1 };
    expect(
      await gateway.call("begin_source_upload", oversizedUpload),
    ).toMatchObject({
      result: {
        structuredContent: {
          success: false,
          error: { code: "invalid_operation" },
        },
      },
    });
    expect(gateway.forward).toHaveBeenCalledTimes(beforeDenied);
    expect(await direct("begin_source_upload", oversizedUpload)).toMatchObject(
      accepted,
    );
    expect(
      await direct("begin_source_upload", {
        ...upload,
        expectedBytes: sourceLimits.uploadBytes,
      }),
    ).toMatchObject(accepted);
  });

  it.each([1024, 4096])(
    "keeps reduced Renderer ZIP limits when the gateway allows %i upload bytes",
    async (publicMaxBytes) => {
      await using fixture = await rendererFixture(
        loweredSourceLimits,
        publicMaxBytes,
      );
      const { database, direct, gateway } = fixture;
      const sourceLimits = {
        uploadBytes: loweredSourceLimits.maxUploadBytes,
        files: loweredSourceLimits.maxFileCount,
        maxZipEntries: loweredSourceLimits.maxZipEntries,
        maxExtractedBytes: loweredSourceLimits.maxExtractedBytes,
      };
      for (const call of [direct, gateway.call]) {
        const reply = await call("get_renderer_capabilities", {});
        expect(reply).toHaveProperty(
          `${capabilitiesPath}.sourceLimits`,
          expect.objectContaining(sourceLimits),
        );
        expect(reply).not.toHaveProperty(`${capabilitiesPath}.transportLimits`);
        const oversized = {
          expectedBytes: loweredSourceLimits.maxUploadBytes + 1,
          sha256: "f".repeat(64),
        };
        expect(await call("begin_source_upload", oversized)).toMatchObject({
          result: { isError: true },
        });
      }
      expect(database.raw.prepare("SELECT id FROM sources").all()).toEqual([]);
      const accepted = {
        expectedBytes: loweredSourceLimits.maxUploadBytes,
        sha256: "f".repeat(64),
      };
      expect(await gateway.call("begin_source_upload", accepted)).toMatchObject(
        { result: { structuredContent: { success: true } } },
      );
    },
  );

  it("reports the gateway ceiling when an older Renderer omits the ZIP fields", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const sourceLimits = { uploadBytes: 2048 };
      const { call } = catalogFixture(
        store,
        () =>
          Promise.resolve({
            result: {
              structuredContent: {
                success: true,
                result: { capabilities: { sourceLimits } },
              },
            },
          }),
        1024,
      );
      const reply = await call("get_renderer_capabilities", {});
      expect(reply).toHaveProperty(capabilitiesPath, {
        sourceLimits,
        transportLimits: { maxChunkedUploadBytes: 1024 },
      });
    } finally {
      store.close();
    }
  });

  it.each(["https", "agent"] as const)(
    "checks %s native upload permissions only after receiving an operation list",
    async (kind) => {
      const store = new SqliteConnectionStore(":memory:");
      try {
        const { call, forward, probe } = catalogFixture(
          store,
          undefined,
          undefined,
          undefined,
          undefined,
          kind,
          true,
        );
        const capabilities = (connection: object) => ({
          result: {
            structuredContent: {
              success: true,
              result: { capabilities: { connection } },
            },
          },
        });
        forward
          .mockResolvedValueOnce(capabilities({}))
          .mockResolvedValueOnce({ result: { isError: true } })
          .mockRejectedValueOnce(new Error("disconnected"))
          .mockResolvedValueOnce(
            capabilities({ operations: ["get_profile", "create_render"] }),
          );
        const read = () => call("get_renderer_capabilities", {});
        await read();
        await read();
        await read();
        expect(probe).not.toHaveBeenCalled();
        probe.mockResolvedValueOnce({ available: true, scopes: ["mcp:read"] });
        expect(await read()).toHaveProperty(
          `${capabilitiesPath}.connection.operations`,
          ["get_profile"],
        );
        expect(probe).toHaveBeenCalledOnce();
        expect(forward).toHaveBeenCalledTimes(4);
      } finally {
        store.close();
      }
    },
  );

  it("keeps Source limits unavailable for older or unreachable Renderer connections", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const { call, forward, probe } = catalogFixture(store);
      forward.mockResolvedValueOnce({
        result: {
          structuredContent: { success: true, result: { capabilities: {} } },
        },
      });
      const legacy = await call("get_renderer_capabilities", {});
      expect(legacy).toHaveProperty(capabilitiesPath, {});

      forward.mockRejectedValueOnce(new Error("Renderer disconnected"));
      const unreachable = await call("get_renderer_capabilities", {}, true);
      expect(unreachable).toMatchObject({
        result: {
          structuredContent: {
            success: false,
            error: { code: "renderer_unavailable" },
          },
        },
      });
      expect(unreachable).not.toHaveProperty(capabilitiesPath);
      expect(probe).not.toHaveBeenCalled();
    } finally {
      store.close();
    }
  });

  it("reaches the end of a shortened Draft using only public text and refuses stale or foreign cursors", async () => {
    await using fixture = await rendererFixture();
    const { gateway, renders, userId } = fixture;
    const owner = { userId, scopes: ["mcp:render", "mcp:read"] } as const;
    const id = renders.createProject(owner, "Large draft").id;
    const projectId = gateway.seal(id);
    // Escaped paths make the complete public JSON exceed the text limit.
    const prefix = ('"'.repeat(180) + "/").repeat(6);
    const paths = Array.from(
      { length: 99 },
      (_, i) => prefix + String(i).padStart(2, "0") + ".tex",
    );
    paths.push("main.tex");
    const source = await renders.createSource(
      owner,
      paths.map((path) => ({ path, text: "% file" })),
    );
    const revision = renders.attachProjectRevision(owner, {
      projectId: id,
      sourceId: source.id,
      entrypoint: "main.tex",
      displayName: "Revision",
      originalFilename: "files.zip",
      outputs: ["pdf"],
    });
    await renders.startSharedDraft(owner, id, revision.id);
    const name = "get_project_draft";
    const direct = await fixture.direct(name, { projectId: id, pageSize: 50 });
    const directText = direct.result.content[0]?.text ?? "";
    expect(directText.length).toBeLessThanOrEqual(12_000);
    const directPage = JSON.parse(directText) as {
      draft: { files: { path: string }[] };
      nextCursor: string;
    };
    expect(directPage.nextCursor).toEqual(
      direct.result.structuredContent.result?.nextCursor,
    );
    expect(directPage.draft.files.map((file) => file.path)).toEqual(
      paths.slice(0, directPage.draft.files.length),
    );
    const legacy = await gateway.call(name, { projectId });
    expect(legacy.result.content[0]?.text).toContain("[Shortened after 400000");
    expect(legacy.result.structuredContent.result).not.toHaveProperty(
      "nextCursor",
    );
    const read = async (cursor?: string) => {
      const { result } = await gateway.call(name, {
        projectId,
        ...(cursor ? { cursor } : { pageSize: 50 }),
      });
      const text = result.content[0]?.text ?? "";
      expect(text).not.toContain(id);
      expect(text).not.toContain(source.id);
      const page = JSON.parse(text) as {
        draft: { version: number; files: { path: string }[] };
        nextCursor: string | null;
      };
      expect(page).toEqual(result.structuredContent.result);
      expect(page.draft.version).toBe(1);
      expect(page.draft.files.length).toBeGreaterThan(0);
      return page;
    };
    let page = await read();
    const cursor = page.nextCursor;
    expect(cursor).toMatch(/^lrref_/);
    const seen: string[] = [];
    for (;;) {
      seen.push(...page.draft.files.map((file) => file.path));
      expect(seen.length).toBeLessThanOrEqual(paths.length);
      if (page.nextCursor === null) break;
      page = await read(page.nextCursor);
    }
    expect(seen).toEqual(paths);
    gateway.forward.mockClear();
    const foreign = await gateway.call(
      name,
      { projectId: gateway.sealOther(id), cursor },
      true,
    );
    expect(foreign.result.structuredContent.error).toEqual({
      code: "invalid_reference",
    });
    expect(gateway.forward).not.toHaveBeenCalled();
    await renders.startSharedDraft(owner, id, revision.id, 1);
    const stale = await gateway.call(name, { projectId, cursor });
    expect(stale.result.structuredContent.error).toEqual({
      code: "DRAFT_VERSION_CONFLICT",
      currentVersion: 2,
    });
    expect(stale.result.content[0]?.text).toContain("Restart");
  });

  it("forwards a saved revision diff with both revision references bound to the connection", async () => {
    await using fixture = await rendererFixture();
    const { gateway, direct, renders, userId } = fixture;
    const owner = { userId, scopes: ["mcp:render"] } as const;
    const projectId = renders.createProject(owner, "Diff fixture").id;
    const path = "main.tex";
    async function save(text: string) {
      const source = await renders.createSource(owner, [{ path, text }]);
      return renders.attachProjectRevision(owner, {
        projectId,
        sourceId: source.id,
        entrypoint: path,
        displayName: "Revision",
        originalFilename: path,
        outputs: ["pdf"],
      }).id;
    }
    const before = await save("old\n");
    const after = await save("new\n");
    const name = "get_project_revision_diff";
    const input = {
      projectId: gateway.seal(projectId),
      before: { revisionId: gateway.seal(before) },
      after: { revisionId: gateway.seal(after) },
      path,
    };
    const directReply = await direct(name, {
      projectId,
      before: { revisionId: before },
      after: { revisionId: after },
      path,
    });
    const reply = await gateway.call(name, input);
    expect(reply.result.structuredContent).toMatchObject({
      success: true,
      result: {
        before: { exists: true },
        after: { exists: true },
        kind: "text",
        text: "@@ -1,1 +1,1 @@\n-old\n+new\n",
        nextOffset: null,
      },
    });
    expect(reply.result.structuredContent.result?.text).toEqual(
      directReply.result.structuredContent.result?.text,
    );
    gateway.forward.mockClear();
    expect(
      (await gateway.call(name, input, true)).result.structuredContent,
    ).toMatchObject({ success: false });
    expect(gateway.forward).not.toHaveBeenCalled();
  });

  it("delivers document instructions and project lookup guidance through the gateway", async () => {
    await using fixture = await rendererFixture();
    const { gateway, direct, renders, userId } = fixture;
    const initialized = await publicRequest<{
      result: { instructions: string };
    }>(gateway.mcp, gateway.token, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "fixture", version: "1" },
    });
    expect(initialized.result.instructions).toMatch(
      /ask which document.*just one project.*without asking when the document is clear or the user requests a new one.*PDF download.*pending/,
    );
    expect(initialized.result.instructions).toMatch(
      /Read a file completely, following nextOffset until it is null, before replacing it.*Cancel a Job, delete a Job or Project, .*only when the user explicitly requests it.*deleting a Project, explain that its draft.*permanently deleted, and offer to save any revision Source ZIPs.*then wait for the user's confirmation.*replacing a draft and discarding its edits.*revision cleanup, changing output retention, or replacing or clearing a Project final version, explain the effect, show exactly which .*wait for the user's confirmation/,
    );
    const { result } = await gateway.catalog();
    expect(
      result.tools.find((tool) => tool.name === "list_projects")?.description,
    ).toMatch(
      /^Lists projects with displayName when project and sources are absent\. nextCursor is the next cursor\. sources=true lists owned Sources by fileName, project and UTC date/,
    );
    const owner = { userId, scopes: ["mcp:render"] as const };
    for (const name of ["First", "Second"]) renders.createProject(owner, name);
    for (const call of [direct, gateway.call]) {
      const guide = await call("get_authoring_guide", { topic: "remote" });
      expect(guide.result.structuredContent.result?.body).toContain(
        "Renderer cannot publish to other sites",
      );
      const first = await call("list_projects", { pageSize: 1 });
      const page = first.result.structuredContent.result?.page as {
        items: { displayName: string }[];
        nextCursor: string;
      };
      expect(page.nextCursor).toBeTruthy();
      if (call === gateway.call) expect(page.nextCursor).toMatch(/^lrref_/);
      const second = await call("list_projects", {
        cursor: page.nextCursor,
        pageSize: 1,
      });
      const last = second.result.structuredContent.result?.page as typeof page;
      expect(last.nextCursor).toBeNull();
      expect(
        [...page.items, ...last.items].map((item) => item.displayName).sort(),
      ).toEqual(["First", "Second"]);
      const secret = "privateDocument";
      for (const [name, args, pattern] of [
        [
          "list_projects",
          { project: secret },
          /omit project and sources.*displayName.*nextCursor as cursor.*sources=true/,
        ],
        [
          "create_render",
          { latex: secret, output: secret },
          /\[field\].*inlineSource.*outputs.*\[field\]/,
        ],
      ] as const) {
        const reply = await call(name, args);
        expect(reply.result.isError).toBe(true);
        const message = reply.result.structuredContent.error?.message;
        expect(message).toMatch(pattern);
        expect(reply.result.content[0]?.text).toContain(message);
        expect(JSON.stringify(reply)).not.toMatch(
          /privateDocument|\blatex\b|\boutput\b/,
        );
      }
    }
  });

  it("binds Source pages, file details and failed Job lookups to one connection", async () => {
    await using fixture = await rendererFixture();
    const { gateway, database, renders, userId } = fixture;
    const owner = { userId, scopes: ["mcp:render"] as const };
    for (const text of ["a", "b"])
      await renders.createSource(owner, [{ path: "main.tex", text }]);
    const browse = (args: Record<string, unknown>, foreign = false) =>
      gateway.call("list_projects", args, foreign);
    const first = await browse({ sources: true, pageSize: 1 });
    const page = first.result.structuredContent.result?.sources as {
      items: { id: string }[];
      nextCursor: string;
    };
    const sourceId = page.items[0]?.id ?? "";
    const local = gateway.open(sourceId);
    expect(JSON.stringify(first)).not.toContain(local);
    expect(page.nextCursor).toMatch(/^lrref_/);
    const next = { sources: true, cursor: page.nextCursor };
    expect((await browse(next)).result.structuredContent.result).toMatchObject({
      sources: { nextCursor: null },
    });
    expect((await browse(next, true)).result.isError).toBe(true);
    expect((await browse({ sourceId: local })).result.isError).toBe(true);
    expect((await browse({ sourceId, sources: true })).result.isError).toBe(
      true,
    );
    expect(
      (await browse({ sourceId: gateway.seal(jobId) })).result.isError,
    ).toBe(true);
    expect((await browse({ sourceId }, true)).result.isError).toBe(true);
    const job = await renders.createRender(owner, { sourceId: local });
    database.raw
      .prepare("UPDATE jobs SET status='failed' WHERE id=?")
      .run(job.id);
    for (const selector of [{ sourceId }, { jobId: gateway.seal(job.id) }]) {
      const reply = await browse(selector);
      expect(JSON.stringify(reply)).not.toContain(local);
      expect(gateway.open(returnedReference(reply, "source"))).toBe(local);
      expect(reply.result.structuredContent.result).toMatchObject({
        source: { paths: ["main.tex"], availability: "ready" },
      });
    }
    const { id: projectId } = renders.createProject(owner, "Paper");
    renders.attachProjectRevision(owner, {
      projectId,
      sourceId: local,
      entrypoint: "main.tex",
      displayName: "First",
      originalFilename: "source.zip",
      outputs: ["pdf"],
    });
    const named = await browse({ sources: true, project: "Paper" });
    expect(named.result.structuredContent.result).toMatchObject({
      sources: { items: [{ id: sourceId }] },
    });
    for (const project of ["lrref_test", `lrref_${"a".repeat(38)}`]) {
      database.projects.rename(
        projectId,
        userId,
        project,
        new Date().toISOString(),
      );
      const literal = await browse({ sources: true, project });
      expect(literal.result.structuredContent.result).toMatchObject({
        sources: { items: [{ id: sourceId }] },
      });
    }
    const invalid = await browse({
      sources: true,
      project: `lrref_${"a".repeat(39)}`,
    });
    expect(invalid.result.structuredContent.error).toMatchObject({
      code: "invalid_reference",
    });
    const raw = await browse({ sources: true, project: projectId });
    expect(raw.result.structuredContent.error).toMatchObject({
      code: "invalid_reference",
    });
    database.raw
      .prepare("UPDATE sources SET paths_json=NULL WHERE id=?")
      .run(local);
    const filtered = await browse({ sources: true, fileName: "main" });
    expect(filtered.result.structuredContent.result).toMatchObject({
      sources: {
        skippedFileNameCount: 1,
        items: [{ matchedPath: "main.tex" }],
      },
    });
    expect(JSON.stringify(filtered.result.content)).toContain(
      "One source could not be searched by file name.",
    );
    const search = {
      sources: true,
      fileName: "main",
      project: gateway.seal(projectId),
    };
    expect(
      (await browse(search)).result.structuredContent.result,
    ).toMatchObject({ sources: { items: [], skippedFileNameCount: 1 } });
    expect((await browse(search, true)).result.isError).toBe(true);
    expect(
      (await browse({ ...search, project: sourceId })).result.isError,
    ).toBe(true);
  });

  it("executes all reference and null combinations for both adoption IDs and rejects either omission", async () => {
    await using fixture = await rendererFixture();
    const { gateway } = fixture;
    const name = "adopt_project_revision";
    const {
      result: { tools },
    } = await gateway.catalog();
    const tool = tools.find((entry) => entry.name === name);
    if (!tool) throw new Error("Missing adoption tool");
    const validate = new Ajv2020().compile(tool.inputSchema);
    const project = await gateway.call("create_project", {
      displayName: "Adoption fixture",
    });
    const projectId = returnedReference(project, "project");
    const source = await gateway.call("create_source", {
      files: [{ path: "main.tex", text: "Adoption fixture" }],
    });
    const sourceId = returnedReference(source, "source");
    const attached = await gateway.call("attach_project_revision", {
      projectId,
      sourceId,
      displayName: "First revision",
      originalFilename: "main.tex",
    });
    const revisionId = returnedReference(attached, "revision");
    for (const [next, expected] of [
      [null, null],
      [revisionId, null],
      [revisionId, revisionId],
      [null, revisionId],
    ]) {
      const args = {
        projectId,
        revisionId: next,
        expectedRevisionId: expected,
      };
      expect(validate(args)).toBe(true);
      const reply = await gateway.call(name, args);
      expect(reply.result.structuredContent).toMatchObject({
        success: true,
        result: {
          adoptedRevisionId:
            next === null
              ? null
              : (expect.stringMatching(/^lrref_/) as unknown),
        },
      });
      const adopted = reply.result.structuredContent.result?.adoptedRevisionId;
      if (typeof adopted === "string")
        expect(gateway.open(adopted)).toBe(gateway.open(revisionId));
    }
    for (const args of [
      { projectId, revisionId: null },
      { projectId, expectedRevisionId: null },
    ]) {
      expect(validate(args)).toBe(false);
      gateway.forward.mockClear();
      const rejected = await gateway.call(name, args);
      expect(rejected.result.content[0]?.text).toEqual(expect.any(String));
      expect(rejected.result.structuredContent.error).toEqual({
        code: "invalid_operation",
        message: rejected.result.content[0]?.text,
      });
      expect(gateway.forward).not.toHaveBeenCalled();
    }
  });

  it.each(["upload_source_chunk", "finalize_source_upload"])(
    "checks the same upload before retrying %s after a lost reply",
    async (name) => {
      const store = new SqliteConnectionStore(":memory:");
      try {
        const gateway = catalogFixture(store);
        const raw = `source_${"c".repeat(32)}`;
        const uploadId = gateway.seal(raw);
        gateway.forward.mockRejectedValueOnce(new Error(raw));
        const { result } = await toolRequest<ToolReply>(
          gateway.mcp,
          origin,
          gateway.token,
          "tools/call",
          {
            name,
            arguments:
              name === "upload_source_chunk"
                ? { uploadId, offset: 0, base64: "QUJDRA==" }
                : { uploadId },
          },
          "ja",
        );
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toEqual({
          success: false,
          error: { code: "outcome_unknown" },
        });
        expect(result.content[0]?.text).toContain(
          "同じアップロードIDで get_source_upload_status を呼び出し、返された状態に応じた案内に従ってください。",
        );
        expect(JSON.stringify(result)).not.toContain(raw);
        expect(result.content[0]?.text).not.toMatch(
          /receivedBytes|再開|同じキー/,
        );
      } finally {
        store.close();
      }
    },
  );

  it("explains offset conflicts in Japanese using only validated recovery fields", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const gateway = catalogFixture(store);
      const raw = `source_${"c".repeat(32)}`;
      const uploadId = gateway.seal(raw);
      const mismatch = async (expectedOffset: number) => {
        gateway.forward.mockResolvedValueOnce({
          result: {
            isError: true,
            content: [{ type: "text", text: raw }],
            structuredContent: {
              error: {
                code: "SOURCE_UPLOAD_OFFSET",
                expectedOffset,
                retryAfterSeconds: 3,
                message: "/private/source",
                uploadId: raw,
              },
            },
          },
        });
        const { result } = await toolRequest<ToolReply>(
          gateway.mcp,
          origin,
          gateway.token,
          "tools/call",
          {
            name: "upload_source_chunk",
            arguments: { uploadId, offset: 4, base64: "QUJDRA==" },
          },
          "ja",
        );
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result)).not.toContain(raw);
        expect(JSON.stringify(result)).not.toContain("/private/source");
        expect(result.content[1]?.text).toContain(
          "同じアップロードIDで get_source_upload_status",
        );
        return result;
      };
      const valid = await mismatch(0);
      const error = {
        code: "SOURCE_UPLOAD_OFFSET",
        retryAfterSeconds: 3,
        expectedOffset: 0,
      };
      expect(valid.structuredContent).toEqual({ success: false, error });
      expect(JSON.parse(valid.content[0]?.text ?? "null")).toEqual(error);
      expect(valid.content[1]?.text).toContain(
        "チャンクのデータまたはオフセットが受信済みのソースと一致しません",
      );
      expect(valid.content[1]?.text).toContain(
        "状態が uploading で、receivedBytes が 0 と一致し、expectedBytes 未満の場合のみ",
      );
      const invalid = await mismatch(-1);
      expect(invalid.structuredContent.error).toEqual({
        code: "SOURCE_UPLOAD_OFFSET",
      });
      expect(invalid.content[1]?.text).not.toContain("再開");
    } finally {
      store.close();
    }
  });

  it("recovers a real conditions conflict and upload offset using the direct and public reply fields", async () => {
    await using fixture = await rendererFixture();
    const { gateway, direct, renders, userId } = fixture;
    const identity = { userId, scopes: ["mcp:read", "mcp:render"] as const };
    const { id } = renders.createProject(identity, "Conditions fixture");
    const projectId = gateway.seal(id);
    const name = "update_project_document_conditions";
    const conditions = {
      expectedVersion: 0,
      entries: [
        { kind: "preserve", basis: "user_specified", text: "Keep math fonts" },
      ],
    };
    expect(
      (await direct(name, { projectId: id, ...conditions })).result
        .structuredContent,
    ).toMatchObject({ result: { version: 1 } });
    const directConflict = await direct(name, { projectId: id, ...conditions });
    const publicConflict = await gateway.call(name, {
      projectId,
      ...conditions,
    });
    const versionError = {
      code: "DOCUMENT_CONDITIONS_CONFLICT",
      currentVersion: 1,
    };
    expect(directConflict.result.structuredContent.error).toMatchObject(
      versionError,
    );
    expect(directConflict.result.content[0]?.text).toContain(
      "Current version: 1",
    );
    expect(publicConflict.result.structuredContent.error).toEqual(versionError);
    const { currentVersion } = JSON.parse(
      publicConflict.result.content[0]?.text ?? "null",
    ) as { currentVersion: number };
    expect(
      (
        await gateway.call(name, {
          projectId,
          expectedVersion: currentVersion,
          entries: [],
        })
      ).result.structuredContent,
    ).toMatchObject({ result: { version: 2, entries: [] } });

    const bytes = Buffer.from("ABCDEFGH");
    const upload = await renders.beginSourceUpload(
      identity,
      bytes.length,
      createHash("sha256").update(bytes).digest("hex"),
    );
    const uploadId = gateway.seal(upload.uploadId);
    const uploadTool = "upload_source_chunk";
    const chunk = {
      offset: 0,
      base64: bytes.subarray(0, 4).toString("base64"),
    };
    const received = await gateway.call(uploadTool, { uploadId, ...chunk });
    expect(received.result.structuredContent).toMatchObject({
      result: { upload: { receivedBytes: 4 } },
    });
    const text = ({ result }: ToolReply) =>
      result.content.map((item) => item.text).join("\n");
    expect(text(received)).toContain("Received bytes: 4 / 8");
    expect(text(received)).toContain(
      "After a lost reply, call get_source_upload_status",
    );
    gateway.forward.mockRejectedValueOnce(new Error("The reply was lost"));
    const lost = await gateway.call(uploadTool, { uploadId, ...chunk });
    expect(lost.result.structuredContent.error).toEqual({
      code: "outcome_unknown",
    });
    expect(text(lost)).toContain("get_source_upload_status");
    expect(text(lost)).toContain(
      "with the same upload ID and follow the instructions for the returned status",
    );
    expect(text(lost)).not.toContain("receivedBytes");
    const status = await gateway.call("get_source_upload_status", { uploadId });
    expect(text(status)).toMatch(
      /Upload ID: lrref_\S+\nStatus: uploading\nReceived bytes: 4 \/ 8\nSend the next chunk with offset set to receivedBytes\.$/,
    );
    expect(text(status)).not.toContain("get_source_upload_status");
    const next = { offset: 0, base64: bytes.subarray(4).toString("base64") };
    const offsetError = { code: "SOURCE_UPLOAD_OFFSET", expectedOffset: 4 };
    const directMismatch = await direct(uploadTool, {
      uploadId: upload.uploadId,
      ...next,
    });
    const publicMismatch = await gateway.call(uploadTool, {
      uploadId,
      ...next,
    });
    expect(directMismatch.result.structuredContent.error).toMatchObject(
      offsetError,
    );
    expect(directMismatch.result.content[0]?.text).toContain(
      "Resume at byte 4",
    );
    expect(publicMismatch.result.structuredContent.error).toEqual(offsetError);
    expect(publicMismatch.result.content[1]?.text).toContain(
      "Chunk does not match the accepted Source data or offset\nCall get_source_upload_status with the same upload ID",
    );
    expect(publicMismatch.result.content[1]?.text).toContain(
      "Resume at byte 4 only if the status is uploading, receivedBytes matches this offset and receivedBytes is less than expectedBytes.",
    );
    expect(JSON.stringify(publicMismatch)).not.toContain(upload.uploadId);
    const { expectedOffset } = JSON.parse(
      publicMismatch.result.content[0]?.text ?? "null",
    ) as { expectedOffset: number };
    expect(
      (
        await gateway.call(uploadTool, {
          ...next,
          uploadId,
          offset: expectedOffset,
        })
      ).result.structuredContent,
    ).toMatchObject({ result: { upload: { receivedBytes: 8 } } });
  });

  it("distinguishes receipt of the last chunk from a finalized source", async () => {
    await using fixture = await rendererFixture();
    const { gateway, userId, renders } = fixture;
    const zip = sourceLimitZip(1);
    const upload = await renders.beginSourceUpload(
      { userId, scopes: ["mcp:render"] },
      zip.length,
      createHash("sha256").update(zip).digest("hex"),
    );
    const uploadId = gateway.seal(upload.uploadId);
    const chunk = await gateway.call("upload_source_chunk", {
      uploadId,
      offset: 0,
      base64: zip.toString("base64"),
    });
    const counts = `Received bytes: ${zip.length} / ${zip.length}`;
    const finalize =
      "All bytes received. Call finalize_source_upload with this upload ID.";
    expect(chunk.result.content[1]?.text).toMatch(
      /^Upload ID: lrref_\S+\nReceived bytes:/,
    );
    expect(chunk.result.content[1]?.text?.split("\n").slice(1)).toEqual([
      counts,
      finalize,
    ]);

    const checkStatus = async (status: string, advice: string) => {
      const { result } = await gateway.call("get_source_upload_status", {
        uploadId,
      });
      const progress = result.structuredContent.result?.upload;
      if (!isRecord(progress) || typeof progress.uploadId !== "string")
        throw new Error("Missing upload reference");
      expect(progress.uploadId).toMatch(/^lrref_/);
      expect(gateway.open(progress.uploadId)).toBe(upload.uploadId);
      expect(progress).toMatchObject({
        status,
        receivedBytes: zip.length,
        expectedBytes: zip.length,
      });
      expect(result.content[1]?.text).toBe(
        `Upload ID: ${progress.uploadId}\nStatus: ${status}\n${counts}\n${advice}`,
      );
      expect(JSON.stringify(result.content)).not.toContain(upload.uploadId);
    };
    await checkStatus("uploading", finalize);
    const finalized = await gateway.call("finalize_source_upload", {
      uploadId,
    });
    expect(gateway.open(returnedReference(finalized, "source"))).toBe(
      upload.uploadId,
    );
    await checkStatus(
      "ready",
      "The source is ready. Use sourceId to refer to it.",
    );
  });

  it("recognizes a ready source reused by begin_source_upload without a status field", async () => {
    await using fixture = await rendererFixture();
    const { gateway, userId, renders } = fixture;
    const source = await renders.createSource(
      { userId, scopes: ["mcp:render"] },
      sourceLimitFiles(1),
    );
    const { result } = await gateway.call("begin_source_upload", {
      expectedBytes: source.size,
      sha256: source.sha256,
    });
    const upload = result.structuredContent.result?.upload;
    if (
      !isRecord(upload) ||
      typeof upload.uploadId !== "string" ||
      typeof upload.sourceId !== "string"
    )
      throw new Error("Missing upload reference");
    expect(gateway.open(upload.uploadId)).toBe(source.id);
    expect(gateway.open(upload.sourceId)).toBe(source.id);
    expect(upload).not.toHaveProperty("status");
    expect(result.content[1]?.text).toBe(
      `Upload ID: ${upload.uploadId}\nReceived bytes: ${source.size} / ${source.size}\nThe source is ready. Use sourceId to refer to it.`,
    );
    expect(JSON.stringify(result.content)).not.toContain(source.id);
  });

  it("preserves package spelling suggestions through the gateway", async () => {
    await using f = await rendererFixture();
    const root = join(f.storage, "environment");
    await mkdir(root, { recursive: true });
    await writeFile(
      join(root, "document-requirements.json"),
      JSON.stringify({
        version: 1,
        runtime: "renderer:test",
        entries:
          "package\ttikz\nclass\tarticle\ndistribution\tbundle\npackage\tminted\n",
      }),
    );
    await writeFile(join(root, "packages.txt"), "bundle\n");
    await writeFile(join(root, "fonts.txt"), "Roman\n");
    const response = await f.gateway.call("check_packages", {
      names: ["TikZ", "article.cls", "bundle", "minted.sty"],
    });
    expect(response.result.structuredContent.result).toMatchObject({
      packages: [
        {
          name: "TikZ",
          available: false,
          suggestedName: "tikz",
          reason: "case_mismatch",
        },
        { name: "article.cls", available: true, kind: "class" },
        { name: "bundle", available: false, reason: "distribution_only" },
        {
          name: "minted.sty",
          available: true,
          hint: expect.stringContaining("shell escape") as unknown,
          externalProcessing: { requires: "shell_escape" },
        },
      ],
    });
    expect(response.result.content[0]?.text).toContain("tikz");
    await writeFile(
      join(root, "document-requirements.json"),
      JSON.stringify({
        version: 1,
        runtime: "other",
        entries: "package\tbundle\n",
      }),
    );
    for (const [tool, query] of [
      ["search_packages", "bundle"],
      ["search_fonts", "Roman"],
    ] as const) {
      const reply = await f.gateway.call(tool, { query });
      expect(reply.result.structuredContent.result).toMatchObject({
        search: { matches: [query], state: "not_checked" },
      });
      expect(reply.result.content[0]?.text).toContain("not_checked");
    }
    expect(
      (await f.gateway.call("check_packages", { names: ["bundle"] })).result
        .structuredContent.result,
    ).toMatchObject({
      packages: [{ name: "bundle", state: "not_checked", available: false }],
    });
  });

  it("localizes job and upload follow-up text while keeping public references and status values", async () => {
    await using fixture = await rendererFixture();
    const { gateway } = fixture;
    const call = (
      language: string,
      name: string,
      args: Record<string, unknown>,
    ) =>
      toolRequest<ToolReply>(
        gateway.mcp,
        origin,
        gateway.token,
        "tools/call",
        {
          name,
          arguments: args,
        },
        language,
      );
    const text = (reply: ToolReply) =>
      reply.result.content.map((item) => item.text).join("\n");

    const accepted = await call("ja", "create_render", {
      inlineSource: "\\documentclass{article}",
    });
    const jobId = returnedReference(accepted, "job");
    expect(text(accepted)).toContain(
      `ジョブID：${jobId}\n状態：queued\nこのジョブIDで get_render_status を呼び出すと、変換の状態を確認できます。`,
    );
    expect(text(accepted)).not.toContain(gateway.open(jobId));
    const compact = await call("ja", "get_render_status", {
      jobId,
      compact: true,
      waitSeconds: 0,
    });
    expect(compact.result.structuredContent.result).toMatchObject({
      job: { compact: true },
    });
    expect(text(compact)).not.toContain("get_render_status");

    const bytes = Buffer.from("ABCDEFGH");
    const started = await call("es", "begin_source_upload", {
      expectedBytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
    const upload = started.result.structuredContent.result?.upload;
    if (!isRecord(upload) || typeof upload.uploadId !== "string")
      throw new Error("Missing upload reference");
    expect(upload.uploadId).toMatch(/^lrref_/);
    expect(text(started)).toContain(
      `ID de carga: ${upload.uploadId}\nBytes recibidos: 0 / 8\nSi no recibes respuesta, llama a get_source_upload_status con el mismo ID de carga y sigue las instrucciones del estado devuelto.`,
    );
    expect(text(started)).not.toContain(gateway.open(upload.uploadId));
    const uploadId = upload.uploadId;
    const status = () => call("es", "get_source_upload_status", { uploadId });
    const active = await status();
    expect(active.result.content[1]?.text).toMatch(
      /^ID de carga: lrref_\S+\nEstado: uploading\nBytes recibidos: 0 \/ 8\nEnvía el siguiente bloque con el valor de receivedBytes en offset\.$/,
    );
    fixture.database.raw
      .prepare("UPDATE sources SET expires_at=? WHERE id=?")
      .run("2000-01-01T00:00:00.000Z", gateway.open(uploadId));
    const expired = await status();
    expect(expired.result.structuredContent.result).toMatchObject({
      upload: { status: "expired", receivedBytes: 0, expectedBytes: 8 },
    });
    expect(expired.result.content[1]?.text).toMatch(
      /^ID de carga: lrref_\S+\nEstado: expired\nBytes recibidos: 0 \/ 8\nLa carga ha caducado\. Inicia otra con begin_source_upload\.$/,
    );
    expect(text(expired)).not.toContain(gateway.open(uploadId));
    fixture.database.raw
      .prepare("UPDATE sources SET status='deleting' WHERE id=?")
      .run(gateway.open(uploadId));
    expect((await status()).result.content[1]?.text).toMatch(
      /^ID de carga: lrref_\S+\nEstado: deleting\nBytes recibidos: 0 \/ 8$/,
    );
  });

  it("shows the accepted Job in gateway text and returns it for a repeated keyed request", async () => {
    await using fixture = await rendererFixture();
    const { gateway, database } = fixture;
    const input = {
      inlineSource: "\\documentclass{article}",
      idempotencyKey: "gateway-replay-fixture-001",
    };
    const submit = async () => {
      const reply = await gateway.call("create_render", input);
      const id = returnedReference(reply, "job");
      const text = reply.result.content.map((item) => item.text).join("\n");
      expect(text).toContain(`Job ID: ${id}\nStatus: queued`);
      expect(text).toContain("get_render_status");
      const jobId = gateway.open(id);
      expect(text).not.toContain(jobId);
      return jobId;
    };
    const accepted = await submit();
    const status = await gateway.call("get_render_status", {
      jobId: gateway.seal(accepted),
      waitSeconds: 0,
      compact: true,
    });
    expect(status.result.structuredContent.result).toMatchObject({
      nextCheckSeconds: 2,
      job: { compact: true, status: "queued" },
    });
    expect(JSON.stringify(status)).not.toContain(accepted);
    expect(await submit()).toBe(accepted);
    expect(database.jobs.countActive()).toBe(1);
    expect(
      (await gateway.call("create_render", { ...input, engine: "xelatex" }))
        .result.structuredContent.error,
    ).toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });

  it("delivers the completed Job PDF directly from full render status", async () => {
    await using fixture = await rendererFixture();
    const { gateway, database, renders, storage, store, userId } = fixture;
    const identity = { userId, scopes: ["mcp:read", "mcp:render"] as const };
    const job = await renders.createRender(identity, {
      inlineSource: "Handout",
    });
    const timestamp = new Date().toISOString();
    database.raw
      .prepare("UPDATE jobs SET status='succeeded', completed_at=? WHERE id=?")
      .run(timestamp, job.id);
    const output = join(storage, "jobs", job.id, "output");
    await mkdir(output, { recursive: true });
    await writeFile(join(output, target.path), pdf);
    database.artifacts.insert({
      id: `artifact_${"a".repeat(32)}`,
      job_id: job.id,
      type: "pdf",
      relative_path: target.path,
      sha256: target.sha256,
      size: pdf.length,
      created_at: timestamp,
    });
    const references = new RelayReferences(key);
    const downloads = createDownloads({
      origin,
      store,
      references,
      capacity: 1,
      maxBytes: 1024,
      pull: (_auth, _transport, request) => {
        expect(request.target).toEqual({ ...target, jobId: job.id });
        return renders.relayDownload(
          identity,
          request.target,
          request.offset,
          request.limit,
        );
      },
    });
    const mcp = createPublicMcp({
      version: "test",
      tokens: gateway.tokens,
      references,
      dispatch: new RendererDispatch(
        store,
        { https: gateway.forward, agent: gateway.forward },
        2,
      ),
      maxRequestBytes: 1024 * 1024,
      maxResponseBytes: 24 * 1024 ** 2,
      maxSourceBytes: 20 * 1024 ** 2,
      transport: (id) => store.transport(id),
      download: downloads.link,
    });
    const { result } = await publicRequest<ToolReply>(
      mcp,
      gateway.token,
      "tools/call",
      {
        name: "get_render_status",
        arguments: { jobId: gateway.seal(job.id) },
      },
    );
    const status = result.structuredContent.result?.job;
    if (!isRecord(status) || !Array.isArray(status.artifacts))
      throw new Error("Missing Job artifacts");
    const file: unknown = status.artifacts[0];
    if (!isRecord(file) || typeof file.downloadUrl !== "string")
      throw new Error("Missing PDF download link");
    expect(status.status).toBe("succeeded");
    expect(result.content.map(({ text }) => text).join("\n")).toContain(
      file.downloadUrl,
    );
    const response = await downloads.handle(new Request(file.downloadUrl));
    if (!response) throw new Error("Missing gateway download route");
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(pdf);
  });

  it("shows diagnostics coverage and usable log continuations in gateway text", async () => {
    await using fixture = await rendererFixture();
    const { gateway, database, renders, storage, userId } = fixture;
    const job = await renders.createRender(
      { userId, scopes: ["mcp:read", "mcp:render"] },
      { inlineSource: "Log fixture" },
    );
    const timestamp = new Date().toISOString();
    database.raw
      .prepare("UPDATE jobs SET status='failed', completed_at=? WHERE id=?")
      .run(timestamp, job.id);
    const log = Buffer.from(
      `first\n${`${"x".repeat(50)}\n`.repeat(200)}./main.tex:7: Undefined control sequence.\nlast\n`,
    );
    const sha256 = createHash("sha256").update(log).digest("hex");
    const output = join(storage, "jobs", job.id, "output");
    await mkdir(output, { recursive: true });
    await writeFile(join(output, "compile.log"), log);
    database.artifacts.insert({
      id: `artifact_${"b".repeat(32)}`,
      job_id: job.id,
      type: "log",
      relative_path: "compile.log",
      size: log.length,
      sha256,
      created_at: timestamp,
    });
    const reference = gateway.seal(job.id);
    const textOf = (reply: ToolReply) =>
      reply.result.content.map((item) => item.text).join("\n");

    const diagnostics = textOf(
      await gateway.call("get_render_diagnostics", { jobId: reference }),
    );
    expect(diagnostics).toContain("Parser coverage is unknown.");
    expect(diagnostics).toContain(`Log SHA-256 ${sha256}`);
    expect(diagnostics).toContain("Undefined control sequence.");
    expect(diagnostics).not.toContain(job.id);
    const compact = await gateway.call("get_render_diagnostics", {
      jobId: reference,
      compact: true,
    });
    expect(compact.result.structuredContent.result).toMatchObject({
      diagnostics: { compact: true, logOmitted: true, total: 0 },
    });
    const status = await gateway.call("get_render_status", {
      jobId: reference,
      compact: true,
      waitSeconds: 10,
    });
    expect(status.result.structuredContent.result).toMatchObject({
      job: {
        compact: true,
        status: "failed",
        observedAt: expect.any(String) as unknown,
        artifactCounts: { log: 1 },
      },
    });
    for (const reply of [compact, status]) {
      expect(JSON.stringify(reply)).not.toContain(job.id);
      expect(JSON.stringify(reply)).not.toMatch(
        /downloadUrl|resourceUri|Undefined control sequence|compile\.log/,
      );
      expect(textOf(reply)).toContain("lrref_");
    }

    const range = await gateway.call("read_render_log", {
      jobId: reference,
      startLine: 2,
      endLine: 200,
    });
    const text = textOf(range);
    expect(text).not.toContain(job.id);
    expect(text).toContain("clipped by the byte limit");
    const cursor = /and cursor (\S+)\.\n/.exec(text)?.[1];
    expect(cursor).toMatch(/^lrref_/);
    const next = await gateway.call("read_render_log", {
      jobId: reference,
      cursor,
    });
    expect(next.result.structuredContent).toMatchObject({
      success: true,
      result: { log: { startByte: "first\n".length + 8192 } },
    });
  });

  it("returns the same crop error for foreign and missing Jobs on both MCP routes", async () => {
    await using fixture = await rendererFixture();
    const { gateway, direct, database, renders, userId } = fixture;
    const timestamp = new Date().toISOString();
    const otherUserId = "user_crop_other";
    database.users.insertInvitation({
      id: otherUserId,
      email: "other-crop@example.test",
      displayName: "Other crop owner",
      role: "user",
      createdBy: "test",
      timestamp,
    });
    const seedPdf = async (ownerId: string) => {
      const { id } = await renders.createRender(
        { userId: ownerId, scopes: ["mcp:render"] },
        { inlineSource: "Crop fixture" },
      );
      database.raw
        .prepare(
          "UPDATE jobs SET status='succeeded', completed_at=? WHERE id=?",
        )
        .run(timestamp, id);
      database.artifacts.insert({
        id: `artifact_${id.slice(4)}`,
        job_id: id,
        type: "pdf",
        relative_path: "result.pdf",
        size: pdf.length,
        sha256: target.sha256,
        created_at: timestamp,
      });
      return id;
    };
    const ownedId = await seedPdf(userId);
    const foreignId = await seedPdf(otherUserId);
    const missingId = `job_${"0".repeat(32)}`;
    const crop = { page: 1, x: 0, y: 0, width: 0.5, height: 0.5 };
    const name = "get_render_preview_crop";
    for (const [call, reference] of [
      [direct, (id: string) => id],
      [gateway.call, gateway.seal],
    ] as const) {
      // Seal both comparison IDs for the caller to exercise renderer authorization.
      const pdfTarget = (id: string) => ({
        jobId: reference(id),
        pdfSha256: target.sha256,
      });
      const primary = { ...pdfTarget(ownedId), crop };
      const missing = pdfTarget(missingId);
      const singleMissing = await call(name, { ...missing, crop });
      expect(singleMissing).toMatchObject({
        result: {
          isError: true,
          structuredContent: { error: { code: "JOB_NOT_FOUND" } },
        },
      });
      expect(await call(name, { ...pdfTarget(foreignId), crop })).toEqual(
        singleMissing,
      );
      for (const compareTo of [pdfTarget(foreignId), missing])
        expect(await call(name, { ...primary, compareTo })).toEqual(
          singleMissing,
        );
      expect(
        (await call(name, { ...primary, compareTo: pdfTarget(ownedId) })).result
          .structuredContent,
      ).toMatchObject({
        result: { state: "queued", comparison: { state: "queued" } },
      });
    }
  });

  it("uses one public wait description for legacy Job records and blocked previews", async () => {
    await using fixture = await rendererFixture();
    const { gateway, direct, database, renders, userId } = fixture;
    const job = await renders.createRender(
      { userId, scopes: ["mcp:read", "mcp:render"] },
      { inlineSource: "Waiting" },
    );
    const message = "The rendering service is busy. New work is waiting.";
    for (const [reason, expected] of [
      ["memory_low", message],
      ["metrics_unavailable", null],
      ["unknown", null],
    ] as const) {
      database.worker.setAdmissionReason(
        true,
        new Date().toISOString(),
        job.id,
        `Waiting for host resources (reason=${reason}; availableMiB=1234; requiredMiB=5678; longWait=false). private-host`,
      );
      for (const reply of [
        await direct("get_render_status", { jobId: job.id }),
        await gateway.call("get_render_status", {
          jobId: gateway.seal(job.id),
          compact: true,
        }),
      ]) {
        expect(reply.result.structuredContent.result).toMatchObject({
          job: {
            status: "queued",
            errorCode: "HOST_RESOURCE_WAIT",
            errorMessage: expected,
          },
        });
        expect(JSON.stringify(reply)).not.toMatch(
          /availableMiB|requiredMiB|private-host/,
        );
      }
    }
  });

  it("keeps preview retryability and rate-limit backoff in both MCP reply forms", async () => {
    await using fixture = await rendererFixture();
    const { gateway, direct, database, renders, userId } = fixture;
    const identity = { userId, scopes: ["mcp:read", "mcp:render"] as const };
    vi.setSystemTime(new Date());
    try {
      const now = Date.now();
      const timestamp = new Date(now).toISOString();
      const job = await renders.createRender(identity, {
        inlineSource: "Preview fixture",
      });
      database.raw
        .prepare(
          "UPDATE jobs SET status='succeeded', completed_at=? WHERE id=?",
        )
        .run(timestamp, job.id);
      const artifactId = `artifact_${"a".repeat(32)}`;
      const pdfSha256 = createHash("sha256").update(pdf).digest("hex");
      database.artifacts.insert({
        id: artifactId,
        job_id: job.id,
        type: "pdf",
        relative_path: "result.pdf",
        size: pdf.length,
        sha256: pdfSha256,
        created_at: timestamp,
      });
      database.previews.register({
        job_id: job.id,
        pdf_artifact_id: artifactId,
        pdf_sha256: pdfSha256,
        page_count: 1,
        runtime_image: "renderer:test",
        created_at: timestamp,
      });
      database.previews.request(job.id, 1, timestamp);
      const preview = database.previews.claim("worker", timestamp);
      if (!preview) throw new Error("Missing queued preview");
      expect(
        database.previews.finish(
          preview,
          "worker",
          timestamp,
          "PREVIEW_CONVERSION_FAILED",
        ),
      ).toBe(true);

      const reference = gateway.seal(job.id);
      const directFailure = await direct("get_render_preview", {
        jobId: job.id,
        page: 1,
      });
      const publicFailure = await gateway.call("get_render_preview", {
        jobId: reference,
        page: 1,
      });
      const previewError = {
        code: "PREVIEW_FAILED",
        previewErrorCode: "PREVIEW_CONVERSION_FAILED",
        retryable: true,
        retryAfterSeconds: 60,
      };
      expect(directFailure.result.structuredContent.error).toMatchObject(
        previewError,
      );
      expect(directFailure.result.content[0]?.text).toContain(
        "Retryable: true",
      );
      expect(publicFailure.result.structuredContent.error).toEqual(
        previewError,
      );
      expect(
        JSON.parse(publicFailure.result.content[0]?.text ?? "null") as unknown,
      ).toEqual(previewError);

      const tool = "get_render_status";
      for (let i = 0; i < 60; i++) renders.enforceRateLimit(userId, tool, 60);
      const directLimited = await direct(tool, { jobId: job.id });
      const publicLimited = await gateway.call(tool, { jobId: reference });
      const rateError = {
        code: "REMOTE_MCP_RATE_LIMIT",
        retryAfterSeconds: 60,
      };
      expect(directLimited.result.structuredContent.error).toMatchObject(
        rateError,
      );
      expect(directLimited.result.content[0]?.text).toMatch(/Retry after.*60/i);
      expect(publicLimited.result.structuredContent.error).toEqual(rateError);
      const { retryAfterSeconds } = JSON.parse(
        publicLimited.result.content[0]?.text ?? "null",
      ) as { retryAfterSeconds: number };
      expect(retryAfterSeconds).toBe(60);
      vi.setSystemTime(now + retryAfterSeconds * 1000);
      expect(
        (await gateway.call(tool, { jobId: reference })).result
          .structuredContent,
      ).toMatchObject({ success: true });
      expect(
        (
          await gateway.call("get_render_preview_pages", {
            jobId: reference,
            pdfSha256,
            pages: [1],
          })
        ).result.structuredContent,
      ).toMatchObject({
        success: true,
        result: { pages: [{ page: 1, state: "pending" }] },
      });
      expect(database.previews.get(job.id, 1)?.status).toBe("queued");

      database.raw
        .prepare("UPDATE jobs SET completed_at=? WHERE id=?")
        .run(new Date(Date.now() - 168 * 3_600_000).toISOString(), job.id);
      const expired = {
        page: 1,
        state: "expired",
        sha256: null,
        resourceUri: null,
        errorCode: "PREVIEW_EXPIRED",
        retryable: false,
      };
      const directStatus = await direct("get_render_preview_pages", {
        jobId: job.id,
        pdfSha256,
        pages: [1],
      });
      const publicStatus = await gateway.call("get_render_preview_pages", {
        jobId: reference,
        pdfSha256,
        pages: [1],
      });
      for (const status of [directStatus, publicStatus])
        expect(status.result.structuredContent).toMatchObject({
          success: true,
          result: { pages: [expired] },
        });
      expect(directStatus.result.content[0]?.text).toContain("Page 1: expired");
      const publicPreview = await gateway.call("get_render_preview", {
        jobId: reference,
        page: 1,
      });
      expect(publicPreview.result.structuredContent.error).toEqual({
        code: "PREVIEW_EXPIRED",
        retryable: false,
      });
      expect(database.previews.get(job.id, 1)).toMatchObject({
        status: "queued",
        attempt: 1,
      });
    } finally {
      vi.useRealTimers();
    }
  });
  it("round-trips Project cleanup cursors from preview and apply and rejects them on another Renderer", async () => {
    await using fixture = await rendererFixture();
    const { database, gateway, renders, userId } = fixture;
    const owner = { userId, scopes: ["mcp:render", "mcp:read"] } as const;
    const id = renders.createProject(owner, "Cleanup pages").id;
    const source = await renders.createSource(owner, [
      { path: "main.tex", text: "% example" },
    ]);
    const revision = renders.attachProjectRevision(owner, {
      projectId: id,
      sourceId: source.id,
      entrypoint: "main.tex",
      displayName: "Revision",
      originalFilename: "files.zip",
      outputs: ["pdf"],
    });
    const principal = database.webPrincipals.ensure(userId);
    const jobId = (n: number) => `job_${n.toString(16).padStart(32, "0")}`;
    // Queued Jobs stay protected, so applying the first page leaves both pages intact.
    for (let n = 1; n <= 26; n++) {
      database.jobs.insertQueued({
        id: jobId(n),
        userId,
        serviceAccountId: principal.service_account_id,
        apiKeyId: principal.api_key_id,
        rendererVersion: "test",
        sourceId: source.id,
        entrypoint: "main.tex",
        projectRevisionId: revision.id,
        timestamp: new Date().toISOString(),
        reservedOutputBytes: 0,
      });
    }
    const name = "update_project_output_retention";
    const input = { projectId: gateway.seal(id), change: "cleanup" };
    const preview = await gateway.call(name, input);
    const plan = preview.result.structuredContent.result?.plan;
    if (
      !isRecord(plan) ||
      !isRecord(plan.cleanup) ||
      typeof plan.planHash !== "string"
    )
      throw new Error("Missing cleanup plan");
    const applied = await gateway.call(name, {
      ...input,
      planHash: plan.planHash,
    });
    const receipt = applied.result.structuredContent.result?.cleanup;
    if (!isRecord(receipt)) throw new Error("Missing cleanup receipt");
    expect(receipt.applied).toBe(true);
    for (const reply of [preview, applied])
      expect(JSON.stringify(reply)).not.toContain(jobId(25));
    for (const cursor of [plan.cleanup.nextCursor, receipt.nextCursor]) {
      expect(cursor).toMatch(/^lrref_/);
      gateway.forward.mockClear();
      const foreign = await gateway.call(
        name,
        { ...input, projectId: gateway.sealOther(id), cursor },
        true,
      );
      expect(foreign.result.structuredContent.error).toEqual({
        code: "invalid_reference",
      });
      expect(gateway.forward).not.toHaveBeenCalled();
      const next = await gateway.call(name, { ...input, cursor });
      expect(gateway.forward.mock.calls[0]?.[0].operation).toMatchObject({
        name,
        arguments: { projectId: id, cursor: jobId(25) },
      });
      expect(next.result.structuredContent.result).toMatchObject({
        plan: {
          cleanup: { nextCursor: null, entries: [{ reasons: ["job_lease"] }] },
        },
      });
    }
  });

  it("describes all tools and parameters factually with native uploads enabled", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const fixture = catalogFixture(
        store,
        undefined,
        undefined,
        undefined,
        undefined,
        "https",
        true,
      );
      const listing = await fixture.catalog();
      assertCatalogHeadroom(listing);
      const { result } = listing;
      assertToolListingMetadata(result);
      expect(result.tools).toHaveLength(77);
      assertFactualDescriptions(result);
    } finally {
      store.close();
    }
  });

  it("accepts a shared wire input fixture for every published tool at the dispatch boundary", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const fixture = catalogFixture(store);
      const listing = await fixture.catalog();
      assertCatalogHeadroom(listing);
      const { result } = listing;
      const inputs: Record<string, Record<string, unknown>[]> = catalogInputs(
        fixture.seal,
      );
      assertFactualDescriptions(result);
      const { toolCount, bytes } = assertCompleteWireCatalog(result);
      const render = result.tools.find(({ name }) => name === "create_render");
      expect(render?.description).toBe(
        "Creates a render from inlineSource (short LaTeX) with optional outputs (default PDF only). It also accepts an owned sourceId or an owner-scoped sourceRef instead of inlineSource. Local paths are unsupported. PDFs are downloadable. External publishing is unavailable.",
      );
      expect(render?.inputSchema).toMatchObject({
        additionalProperties: false,
        properties: {
          inlineSource: {
            description:
              "inlineSource accepts up to 65,536 bytes of UTF-8 TeX. Larger or multi-file inputs require create_source or chunked upload.",
          },
          outputs: {
            description:
              'outputs is an optional array, default ["pdf"]. pdf is required, svg is optional. No duplicates.',
          },
        },
      });
      expect(toolCount).toBe(Object.keys(inputs).length);
      expect(bytes).toBeLessThan(256 * 1024);
      expect(result.tools.map(({ name }) => name).sort()).toEqual(
        Object.keys(inputs).sort(),
      );
      const ajv = new Ajv2020({ strictSchema: true, strictTypes: false });
      addFormats.default(ajv);
      const direct = rendererMcpToolDefinitions(20 * 1024 ** 2);
      for (const tool of result.tools) {
        const { name, inputSchema } = tool;
        expect(tool, name).toMatchObject({
          annotations: direct[name as keyof typeof direct].annotations,
        });
        const validate = ajv.compile(inputSchema);
        for (const args of inputs[name] ?? []) {
          fixture.forward.mockClear();
          expect(
            validate(args),
            `${name}: ${ajv.errorsText(validate.errors)}`,
          ).toBe(true);
          const reply = await fixture.call(name, args);
          if (name === "get_profile") {
            expect(reply).toMatchObject({
              result: { structuredContent: { id: fixture.auth.profileId } },
            });
            expect(fixture.forward).not.toHaveBeenCalled();
          } else {
            expect(reply, name).toMatchObject({
              result: { structuredContent: { success: true } },
            });
            expect(fixture.forward).toHaveBeenCalledTimes(
              name === "get_source_attachment_status" ? 2 : 1,
            );
            expect(fixture.forward).toHaveBeenLastCalledWith(
              expect.objectContaining({
                operation: expect.objectContaining({
                  name,
                  method: "tools/call",
                }) as unknown,
              }),
            );
            fixture.forward.mockClear();
            const extra = { ...args, unexpectedField: true };
            expect(validate(extra), name).toBe(false);
            expect(await fixture.call(name, extra), name).toMatchObject({
              result: {
                structuredContent: { error: { code: "invalid_operation" } },
              },
            });
            expect(fixture.forward).not.toHaveBeenCalled();
          }
        }
      }
    } finally {
      store.close();
    }
  });

  it("accepts a public reference at the published length limit and rejects one character more", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const fixture = catalogFixture(store);
      const {
        result: { tools },
      } = await fixture.catalog();
      const tool = tools.find(({ name }) => name === "search_packages");
      if (!tool) throw new Error("Missing search_packages");
      const validate = new Ajv2020().compile(tool.inputSchema);

      // The unpadded base64url payload includes a 12-byte nonce and a 16-byte tag.
      const payloadBytes = Math.floor(
        ((maxPublicReferenceLength - "lrref_".length) * 3) / 4,
      );
      const cursor = "1".repeat(payloadBytes - 28);
      const query = "ams";
      const atLimit = { query, cursor: fixture.seal(cursor, "cursor") };
      const overLimit = { query, cursor: fixture.seal(`${cursor}1`, "cursor") };
      expect(atLimit.cursor).toHaveLength(maxPublicReferenceLength);
      expect(overLimit.cursor).toHaveLength(maxPublicReferenceLength + 1);

      expect(validate(atLimit)).toBe(true);
      expect(
        (await fixture.call(tool.name, atLimit)).result.structuredContent,
      ).toMatchObject({ success: true });
      expect(fixture.forward).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          operation: {
            method: "tools/call",
            name: tool.name,
            arguments: { query, cursor },
          },
        }),
      );
      fixture.forward.mockClear();

      expect(validate(overLimit)).toBe(false);
      expect(validate.errors?.[0]?.keyword).toBe("maxLength");
      expect(
        (await fixture.call(tool.name, overLimit)).result.structuredContent
          .error,
      ).toEqual({ code: "invalid_reference" });
      expect(fixture.forward).not.toHaveBeenCalled();
    } finally {
      store.close();
    }
  });

  it("binds registered font search results, selections and Job pins to the same connection", async () => {
    await using fixture = await rendererFixture();
    const { database, storage, userId, gateway } = fixture;
    const store = new RendererFontStore(database, storage, 1024 ** 3, 0);
    const { id, faces } = await store.upload(
      userId,
      fontDeclaration,
      await readFile(fontFile),
    );
    const reply = await gateway.call("search_fonts", {
      collection: "registered",
    });
    expect(JSON.stringify(reply)).not.toContain(id);
    const search = reply.result.structuredContent.result?.search;
    if (
      !isRecord(search) ||
      !Array.isArray(search.matches) ||
      typeof search.matches[0] !== "string"
    )
      throw new Error("Missing registered font");
    const [reference = ""] = search.matches[0].split(" ");
    expect(gateway.open(reference)).toBe(id);
    expect(search.matches[0]).toBe(
      [reference, faces[0]?.family, "ready"].join(" "),
    );
    const render = (font: string, foreign = false) =>
      gateway.call(
        "create_render",
        { inlineSource: "Text", fontIds: [font] },
        foreign,
      );
    gateway.forward.mockClear();
    for (const denied of [
      await render(id),
      await render(gateway.seal(jobId)),
      await render(reference, true),
    ])
      expect(denied.result.structuredContent.error).toEqual({
        code: "invalid_reference",
      });
    expect(gateway.forward).not.toHaveBeenCalled();

    const created = await render(reference);
    expect(JSON.stringify(created)).not.toContain(id);
    const job = created.result.structuredContent.result?.job;
    if (
      !isRecord(job) ||
      !Array.isArray(job.fontIds) ||
      typeof job.fontIds[0] !== "string"
    )
      throw new Error("Missing Job font");
    expect(job.fontIds).toHaveLength(1);
    expect(gateway.open(job.fontIds[0])).toBe(id);
  });

  it("opens nested and array references only for the bound installation", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const fixture = catalogFixture(store);
      const inputs = catalogInputs(fixture.seal);
      const [nested] = inputs.check_document_requirements;
      const [array] = inputs.plan_project_revision_cleanup;
      const projectId = `project_${"a".repeat(32)}`;
      const revisionId = `revision_${"b".repeat(32)}`;
      for (const [name, input, decoded, malformed] of [
        [
          "check_document_requirements",
          nested,
          { revision: { projectId, revisionId } },
          {
            ...nested,
            revision: { ...nested?.revision, revisionId: "lrref_invalid" },
          },
        ],
        [
          "plan_project_revision_cleanup",
          array,
          { projectId, revisionIds: [revisionId] },
          { ...array, revisionIds: ["lrref_invalid"] },
        ],
      ] as const) {
        if (!input) throw new Error(`Missing catalog fixture for ${name}`);
        await fixture.call(name, input);
        expect(fixture.forward.mock.lastCall?.[0].operation).toMatchObject({
          name,
          arguments: decoded,
        });
        fixture.forward.mockClear();
        for (const [args, foreign] of [
          [input, true],
          [malformed, false],
        ] as const)
          expect(await fixture.call(name, args, foreign)).toMatchObject({
            result: {
              structuredContent: { error: { code: "invalid_reference" } },
            },
          });
        expect(fixture.forward).not.toHaveBeenCalled();
      }
    } finally {
      store.close();
    }
  });

  it("seals every Project, Source, cleanup and storage ID and cursor it relays", async () => {
    // The copied Job history counts against the storage quota.
    await using fixture = await rendererFixture(
      undefined,
      undefined,
      1024 ** 4,
    );
    const { gateway, direct, database, storage } = fixture;
    // Any newId(prefix) value, including review_ and change_ IDs.
    const rawId = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)*_[a-f0-9]{32}\b/;
    const directCursors = new Set<string>();
    const collectCursors = (value: unknown, key = ""): void => {
      if (Array.isArray(value))
        value.forEach((item) => collectCursors(item, key));
      else if (isRecord(value))
        for (const [name, item] of Object.entries(value))
          collectCursors(item, key === "nextCursors" ? "cursor" : name);
      else if (typeof value === "string" && /cursor$/i.test(key))
        directCursors.add(value);
    };
    const relayed: string[] = [];
    let lastDirect: unknown;
    // Each call is made through the gateway with references and directly with
    // the opened IDs, so every Renderer cursor can be compared with the relay.
    const call = async (
      name: string,
      args: Record<string, unknown>,
      opened: Record<string, unknown> = args,
    ) => {
      const reply = await gateway.call(name, args);
      expect(
        reply.result.isError,
        `${name}: ${JSON.stringify(reply)}`,
      ).toBeFalsy();
      relayed.push(JSON.stringify(reply.result.structuredContent));
      if (name.startsWith("get_")) {
        lastDirect = (await direct(name, opened)).result.structuredContent;
        expect(field(lastDirect, "success"), name).toBe(true);
        collectCursors(lastDirect);
      }
      return reply.result.structuredContent.result ?? {};
    };
    const field = (value: unknown, ...path: (string | number)[]) =>
      path.reduce<unknown>(
        (item, key) =>
          Array.isArray(item) || isRecord(item)
            ? (item as Record<string | number, unknown>)[key]
            : undefined,
        value,
      );
    const reference = (value: unknown) => {
      expect(value).toMatch(/^lrref_/);
      return value as string;
    };

    const projectId = reference(
      field(
        await call("create_project", { displayName: "Relay fixture" }),
        "project",
        "id",
      ),
    );
    const created = await call("create_source", {
      files: [{ path: "main.tex", text: "\\documentclass{article}" }],
    });
    const firstSource = reference(field(created, "source", "id"));
    const edited = await call("update_source_file", {
      sourceId: firstSource,
      file: { path: "main.tex", text: "\\documentclass{book}" },
    });
    const sourceId = reference(field(edited, "source", "id"));
    expect(field(edited, "source", "revisionOf")).toMatch(/^lrref_/);
    expect(gateway.open(field(edited, "source", "revisionOf") as string)).toBe(
      gateway.open(firstSource),
    );
    const third = await call("update_source_file", {
      sourceId,
      file: { path: "main.tex", text: "\\documentclass{report}" },
    });
    const revisions: string[] = [];
    for (const [displayName, revisionSource] of [
      ["First", firstSource],
      ["Second", sourceId],
      ["Third", reference(field(third, "source", "id"))],
    ] as const)
      revisions.push(
        reference(
          field(
            await call("attach_project_revision", {
              projectId,
              sourceId: revisionSource,
              displayName,
              originalFilename: "main.tex",
            }),
            "revision",
            "id",
          ),
        ),
      );
    const [removedRevision, , latestRevision] = revisions as [
      string,
      string,
      string,
    ];
    const rendered = await call("render_project_revision", {
      projectId,
      revisionId: latestRevision,
    });
    const firstJob = gateway.open(reference(field(rendered, "job", "id")));
    // Add a retry and enough history to page the latest revision's Jobs.
    const columns = (
      database.raw.prepare("PRAGMA table_info(jobs)").all() as {
        name: string;
      }[]
    ).map(({ name }) => name);
    const insert = database.raw.prepare(
      `INSERT INTO jobs (${columns.join(",")}) SELECT ${columns
        .map((name) =>
          name === "id"
            ? "?"
            : name === "retry_of_job_id"
              ? "?"
              : name === "created_at"
                ? "?"
                : name,
        )
        .join(",")} FROM jobs WHERE id=?`,
    );
    for (let index = 1; index <= 51; index++)
      insert.run(
        ...columns.flatMap((name) =>
          name === "id"
            ? [`job_${index.toString(16).padStart(32, "0")}`]
            : name === "retry_of_job_id"
              ? [firstJob]
              : name === "created_at"
                ? [new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString()]
                : [],
        ),
        firstJob,
      );
    await call("open_project_draft", { projectId, revisionId: latestRevision });

    const opened = (args: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(args).map(([key, value]) => [key, gateway.open(value)]),
      );
    const project = await call(
      "get_project",
      { projectId, pageSize: 1 },
      { projectId: gateway.open(projectId), pageSize: 1 },
    );
    const directProject = field(lastDirect, "result", "project");
    const latest = field(project, "project", "latestRevision");
    expect(field(latest, "jobs", 1, "retryOfJobId")).toMatch(/^lrref_/);
    const revisionsCursor = reference(
      field(project, "project", "revisionsNextCursor"),
    );
    const jobsCursor = reference(field(latest, "jobsNextCursor"));
    expect(field(project, "project", "revisions", 0, "jobsNextCursor")).toMatch(
      /^lrref_/,
    );
    // Cursors open only as cursors; an ID reference is not a cursor.
    expect(
      (await gateway.call("get_project", { projectId, cursor: projectId }))
        .result.structuredContent.error,
    ).toEqual({ code: "invalid_reference" });
    const nextProject = await call(
      "get_project",
      { projectId, pageSize: 1, cursor: revisionsCursor },
      {
        projectId: gateway.open(projectId),
        pageSize: 1,
        cursor: field(directProject, "revisionsNextCursor"),
      },
    );
    expect(field(nextProject, "project", "revisions", 0, "id")).toMatch(
      /^lrref_/,
    );
    const jobs = await call(
      "get_project_revision_jobs",
      { projectId, revisionId: latestRevision, cursor: jobsCursor },
      {
        ...opened({ projectId, revisionId: latestRevision }),
        cursor: field(directProject, "latestRevision", "jobsNextCursor"),
      },
    );
    const retry = field(jobs, "page", "items", 0, "retryOfJobId");
    expect(retry).toMatch(/^lrref_/);
    expect(gateway.open(retry as string)).toBe(firstJob);
    // A revision reference cannot stand in for a Job ID.
    expect(
      (await gateway.call("get_render_status", { jobId: latestRevision }))
        .result.structuredContent.error,
    ).toEqual({ code: "invalid_reference" });

    const usage = await call(
      "get_project_storage_usage",
      { projectId },
      opened({ projectId }),
    );
    const attribution = field(usage, "project", "sourceAttribution");
    expect(JSON.stringify(attribution)).toContain('"draftProjectIds":["lrref_');
    const selection = { projectId, revisionIds: [removedRevision] };
    const plan = await call("plan_project_revision_cleanup", selection);
    const planHash = field(plan, "plan", "planHash") ?? field(plan, "planHash");
    expect(planHash).toEqual(expect.any(String));
    const applied = await call("apply_project_revision_cleanup", {
      ...selection,
      planHash,
    });
    expect(field(applied, "removed")).toEqual([
      expect.stringMatching(/^lrref_/),
    ]);
    expect(gateway.open((field(applied, "removed") as string[])[0] ?? "")).toBe(
      gateway.open(removedRevision),
    );
    await call(
      "get_project_revision_cleanup_status",
      { projectId, planHash },
      { projectId: gateway.open(projectId), planHash },
    );

    // Review and document-state records carry their own ID prefixes.
    const timestamp = new Date().toISOString();
    database.raw
      .prepare("UPDATE jobs SET status='succeeded', completed_at=? WHERE id=?")
      .run(timestamp, firstJob);
    await mkdir(join(storage, "jobs", firstJob, "output"), { recursive: true });
    await writeFile(
      join(storage, "jobs", firstJob, "output", "result.pdf"),
      pdf,
    );
    database.artifacts.insert({
      id: `artifact_${firstJob.slice(4)}`,
      job_id: firstJob,
      type: "pdf",
      relative_path: "result.pdf",
      size: pdf.length,
      sha256: target.sha256,
      created_at: timestamp,
    });
    const jobReference = gateway.seal(firstJob);
    const recorded = await call("record_project_pdf_review", {
      projectId,
      revisionId: latestRevision,
      jobId: jobReference,
      pdfSha256: target.sha256,
      conditionsVersion: null,
      guideVersion: null,
      checks: [{ type: "visual", status: "passed" }],
    });
    const reviewId = reference(field(recorded, "review", "id"));
    expect(gateway.open(reviewId)).toMatch(/^review_[a-f0-9]{32}$/);
    const reviews = await call(
      "list_project_pdf_reviews",
      { projectId },
      opened({ projectId }),
    );
    expect(gateway.open(reference(field(reviews, "items", 0, "id")))).toBe(
      gateway.open(reviewId),
    );
    const fileUpdate = await call("update_project_file", {
      projectId,
      revisionId: latestRevision,
      file: {
        path: "main.tex",
        text: "\\documentclass{article}\\begin{document}x",
      },
    });
    const changedRevision = reference(field(fileUpdate, "revision", "id"));
    const state = await call(
      "get_project_document_state",
      {
        projectId,
        history: { revisionId: changedRevision, includeDirectEdits: true },
      },
      {
        projectId: gateway.open(projectId),
        history: {
          revisionId: gateway.open(changedRevision),
          includeDirectEdits: true,
        },
      },
    );
    const change = field(state, "revisionChanges", "items", 0);
    expect(gateway.open(reference(field(change, "id")))).toMatch(
      /^change_[a-f0-9]{32}$/,
    );
    expect(gateway.open(reference(field(change, "parentRevisionId")))).toBe(
      gateway.open(latestRevision),
    );

    expect(directCursors.size).toBeGreaterThanOrEqual(3);
    for (const reply of relayed) {
      expect(reply).not.toMatch(rawId);
      for (const cursor of directCursors) expect(reply).not.toContain(cursor);
    }
  });

  it("relays every quality report page with usable cursors and literal navigation sources", async () => {
    await using fixture = await rendererFixture();
    const { gateway, direct, database, renders, userId } = fixture;
    const timestamp = new Date().toISOString();
    const { id } = await renders.createRender(
      { userId, scopes: ["mcp:render"] },
      { inlineSource: "Quality report fixture" },
    );
    database.raw
      .prepare("UPDATE jobs SET status='succeeded', completed_at=? WHERE id=?")
      .run(timestamp, id);
    database.artifacts.insert({
      id: `artifact_${id.slice(4)}`,
      job_id: id,
      type: "pdf",
      relative_path: "result.pdf",
      size: pdf.length,
      sha256: target.sha256,
      created_at: timestamp,
    });
    const resolved = { status: "resolved", page: 2 } as const;
    const pages = {
      "page-info": [
        { status: "observed", text: "Pages: 2\n", truncated: true },
        {
          status: "observed",
          text: "Page 2 size: 420 x 595\n",
          truncated: false,
        },
      ],
      "internal-destinations": [
        {
          status: "observed",
          text: null,
          truncated: true,
          items: [{ source: "outline", outline: 1, destination: resolved }],
        },
        {
          status: "observed",
          text: null,
          truncated: true,
          items: [
            { source: "link", page: 1, annotation: 1, destination: resolved },
          ],
        },
        {
          status: "observed",
          text: null,
          truncated: false,
          items: [
            {
              source: "named_destination",
              name: "source",
              destination: resolved,
            },
          ],
        },
      ],
    };
    const request = { jobId: gateway.seal(id), pdfSha256: target.sha256 };
    expect(
      (await gateway.call("request_render_quality_report", request)).result
        .structuredContent.result,
    ).toMatchObject({ state: "queued" });
    const claim = database.pdfInspections.claim("worker", timestamp);
    if (!claim) throw new Error("Inspection not queued");
    expect(
      database.pdfInspections.finish(claim.id, "worker", {
        json: JSON.stringify({
          version: claim.inspector_version,
          runtimeImage: "sha256:" + "a".repeat(64),
          checks: Object.fromEntries(
            Object.entries(pages).map(([name, [first]]) => [name, first]),
          ),
          continuations: Object.fromEntries(
            Object.entries(pages).map(([name, [, ...rest]]) => [name, rest]),
          ),
          visual: "not_checked",
          sourceComparison: "not_checked",
        }),
      }),
    ).toBe(true);

    type Report = {
      checks: Record<string, { items?: unknown[]; truncated: boolean }>;
      nextCursors?: Record<string, unknown>;
    };
    const report = async (cursor?: string) => {
      const reply = await gateway.call("get_render_quality_report", {
        ...request,
        ...(cursor === undefined ? {} : { cursor }),
      });
      expect(reply.result.isError, JSON.stringify(reply)).toBeFalsy();
      return reply.result.structuredContent.result?.report as Report;
    };
    const first = await report();
    expect(Object.keys(first.nextCursors ?? {}).sort()).toEqual(
      Object.keys(pages).sort(),
    );
    const directFirst = (
      await direct("get_render_quality_report", {
        jobId: id,
        pdfSha256: target.sha256,
      })
    ).result.structuredContent.result?.report as Report;
    const relayedPages: Record<string, unknown[]> = {};
    for (const [name, parts] of Object.entries(pages)) {
      const relayed = [first.checks[name]];
      relayedPages[name] = relayed;
      let current = first;
      for (;;) {
        const cursor = current.nextCursors?.[name];
        if (cursor === undefined) break;
        // Cursors stay sealed to this connection, never the Renderer's value.
        expect(cursor).toMatch(/^lrref_/);
        expect(cursor).not.toBe(directFirst.nextCursors?.[name]);
        expect(
          await gateway.call(
            "get_render_quality_report",
            { ...request, cursor },
            true,
          ),
        ).toMatchObject({
          result: {
            structuredContent: { error: { code: "invalid_reference" } },
          },
        });
        current = await report(cursor as string);
        expect(Object.keys(current.checks)).toEqual([name]);
        relayed.push(current.checks[name]);
      }
      expect(relayed).toEqual(parts);
    }
    const sources = (relayedPages["internal-destinations"] ?? []).flatMap(
      (part) =>
        (part as { items: { source: unknown }[] }).items.map(
          ({ source }) => source,
        ),
    );
    expect(sources).toEqual(["outline", "link", "named_destination"]);
  });

  it("rejects get_profile arguments that its published schema forbids", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const fixture = catalogFixture(store);
      const {
        result: { tools },
      } = await fixture.catalog();
      const tool = tools.find(({ name }) => name === "get_profile");
      if (!tool) throw new Error("Missing get_profile");
      const args = { unexpectedField: true };
      expect(new Ajv2020().compile(tool.inputSchema)(args)).toBe(false);
      const rejected = await fixture.call(tool.name, args);
      expect(rejected.result.content[0]?.text).toEqual(expect.any(String));
      expect(rejected.result.structuredContent.error).toEqual({
        code: "invalid_operation",
        message: rejected.result.content[0]?.text,
      });
    } finally {
      store.close();
    }
  });

  it.each(["https", "agent"] as const)(
    "refuses known service names before forwarding attachment URLs over %s",
    async (kind) => {
      const store = new SqliteConnectionStore(":memory:");
      try {
        const f = catalogFixture(
          store,
          undefined,
          undefined,
          undefined,
          undefined,
          kind,
        );
        const hosts = ["GATEWAY.example.com."];
        if (kind === "https") hosts.push("renderer%2Eexample.com");
        for (const host of hosts) {
          const file = {
            file_id: "file-1",
            download_url: `https://${host}:443/doc?sig=private`,
          };
          for (const result of [
            await f.call("request_attached_pdf_inspection", {
              idempotencyKey: "attachment-origin-check",
              file,
            }),
            await f.call("import_source_attachment", {
              idempotencyKey: "attachment-origin-check",
              files: [
                {
                  file_id: "file-2",
                  download_url: "https://files.example.test/doc",
                },
                file,
              ],
            }),
          ]) {
            expect(result.result.structuredContent.error?.code).toBe(
              "ATTACHMENT_ORIGIN_INVALID",
            );
            expect(JSON.stringify(result)).not.toMatch(
              /example.com|sig=private/,
            );
          }
        }
        expect(f.forward).not.toHaveBeenCalled();
      } finally {
        store.close();
      }
    },
  );

  it("preserves attachment expiry guidance and protects the recovered Source reference", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const fixture = catalogFixture(store);
      const [request] = catalogInputs(fixture.seal).import_source_attachment;
      if (!request) throw new Error("Missing attachment request");
      const { idempotencyKey } = request;
      const capabilities = {
        result: {
          structuredContent: {
            success: true,
            result: {
              capabilities: {
                connection: { operations: ["get_source_attachment_status"] },
              },
            },
          },
        },
      };
      fixture.forward
        .mockResolvedValueOnce({
          result: {
            isError: true,
            structuredContent: {
              error: {
                code: "ATTACHMENT_EXPIRED",
                message: "private-host-url",
              },
            },
          },
        })
        .mockResolvedValueOnce(capabilities);
      const expired = await fixture.call("import_source_attachment", request);
      expect(expired.result.structuredContent.error).toEqual({
        code: "ATTACHMENT_EXPIRED",
      });
      expect(expired.result.content[0]?.text).toContain(
        "get_source_attachment_status",
      );
      expect(JSON.stringify(expired)).not.toContain("private-host-url");

      const sourceId = `source_${"a".repeat(32)}`;
      for (const language of ["en", "ja"]) {
        fixture.forward
          .mockResolvedValueOnce(capabilities)
          .mockResolvedValueOnce({
            result: {
              structuredContent: {
                success: true,
                result: {
                  status: "accepted",
                  source: { id: sourceId, status: "ready" },
                },
              },
            },
          });
        const recovered = await toolRequest<ToolReply>(
          fixture.mcp,
          origin,
          fixture.token,
          "tools/call",
          {
            name: "get_source_attachment_status",
            arguments: { idempotencyKey },
          },
          language,
        );
        expect(fixture.forward.mock.lastCall?.[0].operation).toEqual({
          method: "tools/call",
          name: "get_source_attachment_status",
          arguments: { idempotencyKey },
        });
        expect(recovered.result.structuredContent.result?.status).toBe(
          "accepted",
        );
        const sourceRef = returnedReference(recovered, "source");
        expect(fixture.open(sourceRef)).toBe(sourceId);
        expect(
          recovered.result.content.map(({ text }) => text).join("\n"),
        ).toContain(sourceRef);
        expect(recovered.result.content.map(({ text }) => text)).toContain(
          language === "ja"
            ? `添付ファイルの取り込みを受け付けました。入力IDは "${sourceRef}" です。`
            : `Attachment import accepted. Source ID: "${sourceRef}"`,
        );
        expect(JSON.stringify(recovered)).not.toContain(sourceId);
      }
    } finally {
      store.close();
    }
  });

  it.each([true, false])(
    "handles attachment recovery with a v1.7.2 Renderer (read scope: %s)",
    async (canRead) => {
      const store = new SqliteConnectionStore(":memory:");
      try {
        const scopes: RendererMcpScope[] = canRead
          ? ["mcp:read", "mcp:render"]
          : ["mcp:render"];
        const keys = new HttpsCredentialKeys("test", new Map([["test", key]]));
        const { auth } = authorization(store, "https", scopes, (id) =>
          keys.seal(id, {
            clientId: "fixture",
            accessToken: "renderer-token",
            refreshToken: null,
            scopes,
            expiresAt: Date.now() + 300_000,
          }),
        );
        const operations: string[] = [];
        const request: HttpsJsonClient = ({ url, body }) => {
          expect(url.pathname).toBe(rendererRelayOperationPath);
          const { operation } = rendererRelayRequestSchema.parse(
            JSON.parse(body?.text ?? ""),
          );
          if (operation.method !== "tools/call")
            throw new Error("Expected tool call");
          operations.push(operation.name);
          switch (operation.name) {
            case "import_source_attachment":
              return Promise.resolve({
                result: {
                  isError: true,
                  structuredContent: { error: { code: "ATTACHMENT_EXPIRED" } },
                },
              });
            case "get_renderer_capabilities":
              return Promise.resolve({
                result: {
                  structuredContent: {
                    success: true,
                    result: {
                      capabilities: {
                        serverVersion: "1.7.2",
                        attachmentImport: true,
                      },
                    },
                  },
                },
              });
            case "get_source_attachment_status":
              return Promise.reject(new HttpsResponseError(400));
            default:
              throw new Error("Unexpected upstream operation");
          }
        };
        const https = createHttpsDispatch({
          store,
          keys,
          request,
          maxResponseBytes: 8192,
          timeoutMs: 2000,
        });
        const forward: DispatchTransport = (input) => https.dispatch(input);
        const references = new RelayReferences(key);
        const tokens = new GatewayOAuthTokens(
          origin,
          store.oauth,
          key,
          300_000,
        );
        const mcp = createPublicMcp({
          version: "test",
          tokens,
          dispatch: new RendererDispatch(
            store,
            { https: forward, agent: forward },
            1,
          ),
          references,
          maxRequestBytes: 8192,
          maxResponseBytes: 8192,
          maxSourceBytes: 4096,
          transport: (id) => store.transport(id),
        });
        const token = publicGatewayBearer(tokens, auth);
        const idempotencyKey = "attachment-replay-key";
        const expired = await publicRequest<ToolReply>(
          mcp,
          token,
          "tools/call",
          {
            name: "import_source_attachment",
            arguments: {
              idempotencyKey,
              file: {
                file_id: "file-1",
                download_url: "https://files.example.test/source.zip",
              },
            },
          },
        );
        expect(expired.result.structuredContent.error).toEqual({
          code: "ATTACHMENT_EXPIRED",
        });
        expect(expired.result.content[0]?.text).toContain(
          canRead
            ? "Upgrade the connected Renderer"
            : "If the connected Renderer supports",
        );
        if (canRead)
          expect(expired.result.content[0]?.text).not.toContain(
            "get_source_attachment_status",
          );
        const lookup = await publicRequest<ToolReply>(
          mcp,
          token,
          "tools/call",
          {
            name: "get_source_attachment_status",
            arguments: { idempotencyKey },
          },
        );
        expect(lookup.result).toMatchObject({
          isError: true,
          structuredContent: { error: { code: "renderer_upgrade_required" } },
        });
        expect(operations).toEqual(
          canRead
            ? [
                "import_source_attachment",
                "get_renderer_capabilities",
                "get_renderer_capabilities",
              ]
            : ["import_source_attachment", "get_source_attachment_status"],
        );
      } finally {
        store.close();
      }
    },
  );

  it.each([
    ["create_render", () => ({})],
    ["create_render", ({ inlineSource }) => ({ latex: inlineSource })],
    ["create_render", (args) => ({ ...args, output: ["pdf"] })],
    ["create_source", () => ({ files: [{ path: "main.tex" }] })],
    [
      "import_source_attachment",
      (args) => ({ ...args, files: [args.file, args.file] }),
    ],
    ["read_render_log", (args) => ({ ...args, startByte: 0, startLine: 1 })],
    ["check_document_requirements", () => ({ engine: "lualatex" })],
    [
      "open_project_draft",
      ({ projectId }) => ({ projectId, replaceVersion: 1 }),
    ],
    [
      "attach_project_revision",
      (args) => ({ ...args, originalFilename: "folder/main.tex" }),
    ],
  ] satisfies [
    keyof ReturnType<typeof catalogInputs>,
    (args: Record<string, unknown>) => Record<string, unknown>,
  ][])(
    "advertises the input constraints enforced by %s",
    async (name, invalidInput) => {
      const store = new SqliteConnectionStore(":memory:");
      try {
        const fixture = catalogFixture(store);
        const {
          result: { tools },
        } = await fixture.catalog();
        const tool = tools.find((entry) => entry.name === name);
        const [valid] = catalogInputs(fixture.seal)[name];
        if (!tool || !valid) throw new Error(`Missing fixture for ${name}`);
        const args = invalidInput(valid);
        const rejected = await fixture.call(name, args);
        expect(rejected.result.content[0]?.text).toEqual(expect.any(String));
        expect(rejected.result.structuredContent.error).toEqual({
          code: "invalid_operation",
          message: rejected.result.content[0]?.text,
        });
        expect(fixture.forward).not.toHaveBeenCalled();
        const ajv = new Ajv2020();
        addFormats.default(ajv);
        expect(ajv.compile(tool.inputSchema)(args)).toBe(false);
      } finally {
        store.close();
      }
    },
  );

  it("serves the tool catalog, binds references to the installation, and omits lower download URLs", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const tokens = new GatewayOAuthTokens(origin, store.oauth, key, 300_000);
      const { auth, token } = publicGatewaySession(
        tokens,
        authorization(store, "https").auth,
      );
      const otherToken = publicGatewayBearer(
        tokens,
        authorization(store, "agent").auth,
      );
      const https = vi.fn<() => Promise<unknown>>(async () =>
        Promise.resolve({
          result: {
            structuredContent: {
              success: true,
              result: {
                job: {
                  id: jobId,
                  webResultUrl: "https://private.example.com/result",
                  artifacts: [
                    {
                      relativePath: target.path,
                      sha256: target.sha256,
                      size: 42,
                    },
                  ],
                },
              },
            },
          },
        }),
      );
      const agent = vi
        .fn<DispatchTransport>()
        .mockResolvedValue({ available: true });
      const references = new RelayReferences(key);
      const mcp = createPublicMcp({
        version: "test",
        tokens,
        dispatch: new RendererDispatch(store, { https, agent }, 2),
        references,
        maxRequestBytes: 1024 * 1024,
        maxResponseBytes: 24 * 1024 ** 2,
        maxSourceBytes: 20 * 1024 * 1024,
        transport: (id) => store.transport(id),
        download: (_owner, file) =>
          file.sha256 === target.sha256
            ? `${origin}/downloads/opaque`
            : undefined,
      });
      const request = (method: string, params: unknown, access: string) =>
        mcp(
          new Request(`${origin}/mcp`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${access}`,
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          }),
        );
      const catalogResponse = await request("tools/list", {}, token);
      expect(https).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          operation: expect.objectContaining({
            name: "check_renderer_availability",
          }) as unknown,
        }),
      );
      https.mockClear();
      const catalogText = await catalogResponse?.text();
      const data =
        catalogText
          ?.split(/\r?\n/)
          .find((line) => line.startsWith("data: "))
          ?.slice(6) ?? catalogText;
      const catalog = JSON.parse(data ?? "null") as {
        result: { tools: { name: string; inputSchema: object }[] };
      };
      expect(catalog).toMatchObject({
        result: {
          tools: expect.arrayContaining([
            expect.objectContaining({ name: "get_authoring_guide" }),
            expect.objectContaining({ name: "apply_project_changes" }),
            expect.objectContaining({ name: "get_render_quality_report" }),
          ]) as unknown,
        },
      });
      const adoption = catalog.result.tools.find(
        ({ name }) => name === "adopt_project_revision",
      );
      if (!adoption) throw new Error("Missing adoption tool");
      const validate = new Ajv2020().compile(adoption.inputSchema);
      const raw = `revision_${"b".repeat(32)}`;
      const projectId = references.seal(
        auth,
        "object",
        `project_${"a".repeat(32)}`,
      );
      const revision = references.seal(auth, "object", raw);
      const selection = {
        projectId,
        revisionId: revision,
        expectedRevisionId: revision,
      };
      expect(validate(selection)).toBe(true);
      for (const key of ["revisionId", "expectedRevisionId"]) {
        expect(validate({ ...selection, [key]: null })).toBe(true);
        expect(validate({ ...selection, [key]: raw })).toBe(false);
        expect(validate({ ...selection, [key]: "lrref_!" })).toBe(false);
      }
      expect(adoption.inputSchema).toHaveProperty("$defs");
      expect(adoption.inputSchema).toMatchObject({
        properties: {
          projectId: { type: "string" },
          revisionId: {
            anyOf: [{ $ref: expect.any(String) as unknown }, { type: "null" }],
          },
          expectedRevisionId: { anyOf: expect.any(Array) as unknown },
        },
      });
      expect(adoption.inputSchema).not.toHaveProperty("$schema");
      const protectedId = references.seal(auth, "object", jobId);
      const result = await request(
        "tools/call",
        { name: "get_render_artifacts", arguments: { jobId: protectedId } },
        token,
      );
      const wire = await result?.text();
      expect(wire).toContain(`${origin}/downloads/opaque`);
      expect(wire).not.toContain(jobId);
      expect(wire).not.toContain("private.example.com");
      expect(https).toHaveBeenCalledOnce();
      const denied = await request(
        "tools/call",
        { name: "get_render_artifacts", arguments: { jobId: protectedId } },
        otherToken,
      );
      expect(await denied?.text()).toContain("invalid_reference");
      expect(agent).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          operation: expect.objectContaining({
            name: "check_renderer_availability",
          }) as unknown,
        }),
      );

      https.mockResolvedValueOnce({
        result: {
          isError: true,
          structuredContent: {
            success: false,
            error: {
              code: "SOURCE_UPLOAD_OFFSET",
              expectedOffset: 512,
              retryAfterSeconds: 3,
              message: "/private/renderer/source",
            },
          },
        },
      });
      const failed = await request(
        "tools/call",
        { name: "get_render_artifacts", arguments: { jobId: protectedId } },
        token,
      );
      const failure = await failed?.text();
      expect(failure).toContain('"expectedOffset":512');
      expect(failure).toContain('"retryAfterSeconds":3');
      expect(failure).not.toContain("/private/renderer/source");
    } finally {
      store.close();
    }
  });

  it.each([
    {
      label: "legacy descriptor for a 20 MiB PDF",
      mib: 20,
      confirmed: false,
      readable: false,
    },
    {
      label: "legacy descriptor for a small PDF",
      mib: 1,
      confirmed: false,
      readable: false,
    },
    {
      label: "base64 exceeding the gateway limit",
      mib: 7,
      confirmed: true,
      readable: false,
    },
    {
      label: "base64 filling the limit before framing",
      mib: 6,
      confirmed: true,
      readable: false,
    },
    {
      label: "base64 fitting both limits",
      mib: 5,
      confirmed: true,
      readable: true,
    },
  ])(
    "reports MCP resource availability for $label",
    async ({ mib, confirmed, readable }) => {
      const store = new SqliteConnectionStore(":memory:");
      try {
        const fixture = catalogFixture(
          store,
          () =>
            Promise.resolve({
              result: {
                structuredContent: {
                  success: true,
                  result: {
                    job: {
                      id: jobId,
                      artifacts: [
                        {
                          relativePath: target.path,
                          mimeType: "application/pdf",
                          size: mib * 1024 ** 2,
                          resourceUri: `latex-renderer://jobs/${jobId}/output.pdf`,
                          ...(confirmed
                            ? {
                                inlineMaxBytes: 16 * 1024 ** 2,
                                deliveryModes: ["mcp_resource"],
                              }
                            : {}),
                        },
                      ],
                    },
                  },
                },
              },
            }),
          20 * 1024 ** 2,
          8 * 1024 ** 2,
        );
        const reply = await fixture.call("get_render_artifacts", {
          jobId: fixture.seal(jobId),
        });
        expect(reply.result.structuredContent.result?.job).toMatchObject({
          artifacts: [
            {
              resourceUri: expect.stringMatching(
                /^latex-renderer:\/\/relay\//,
              ) as unknown,
              deliveryModes: readable ? ["mcp_resource"] : [],
            },
          ],
        });
        expect(fixture.forward).toHaveBeenCalledOnce();
      } finally {
        store.close();
      }
    },
  );

  it("keeps local replies available when an older Renderer rejects the probe", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const { catalog, probe, forward } = catalogFixture(store);
      probe.mockRejectedValue(new DispatchFailure("invalid_operation"));
      expect((await catalog()).result.tools.length).toBeGreaterThan(0);
      expect(probe).toHaveBeenCalledOnce();
      expect(forward).not.toHaveBeenCalled();
    } finally {
      store.close();
    }
  });

  it.each([
    "busy",
    "timeout",
    "older",
    "transport",
    "no generation",
    "resumed",
    "resumed before final chunk",
  ])("checks a stalled download across a %s probe", async (scenario) => {
    vi.useFakeTimers();
    const store = new SqliteConnectionStore(":memory:");
    try {
      const { auth } = authorization(store, "agent");
      let releaseSlot!: () => void, sendBytes!: () => void;
      const occupied = new Promise<void>((resolve) => {
        releaseSlot = resolve;
      });
      const probe = vi
        .fn<DispatchTransport>()
        .mockResolvedValue({ available: true, generation: "" });
      const relay: DispatchTransport = (input) =>
        input.operation.method === "tools/call" &&
        input.operation.name === "check_renderer_availability"
          ? probe(input)
          : occupied;
      const dispatch = new RendererDispatch(
        store,
        { https: relay, agent: relay },
        // A pending download now takes one dispatch slot. Leave the other
        // available for the periodic probe or the competing busy call.
        dispatchLimits(
          {
            GATEWAY_MAX_OPERATIONS: "2",
            GATEWAY_MAX_OPERATIONS_PER_PROFILE: "2",
          },
          1024 ** 2,
          60000,
          1024,
        ),
      );
      const bytes = new Promise<void>((resolve) => {
        sendBytes = resolve;
      });
      let transfer: AbortSignal | undefined;
      const downloads = createDownloads({
        origin,
        store,
        dispatch,
        references: new RelayReferences(key),
        capacity: 1,
        maxBytes: 1024,
        pull: async (_auth, _transport, { offset, limit }, signal) => {
          transfer = signal;
          if (limit) await bytes;
          return {
            sha256: target.sha256,
            mimeType: "application/pdf",
            size: pdf.length,
            offset,
            data: pdf.subarray(offset, offset + limit).toString("base64"),
          };
        },
      });
      if (scenario === "older")
        probe.mockRejectedValue(new DispatchFailure("invalid_operation"));
      const response = await downloads.handle(
        new Request(downloads.link(auth, target) ?? ""),
      );
      expect(response?.status).toBe(200);
      const busy =
        scenario === "busy" &&
        dispatch.call(
          auth,
          {
            method: "tools/call",
            name: "get_renderer_capabilities",
            arguments: {},
          },
          new AbortController().signal,
        );
      if (scenario === "timeout")
        probe.mockRejectedValue(new DispatchFailure("operation_expired"));
      if (scenario === "transport")
        probe.mockRejectedValue(new TypeError("offline"));
      if (scenario === "no generation")
        probe.mockResolvedValue({ available: true });
      if (scenario === "resumed")
        probe.mockResolvedValue({ available: true, generation: "stop_1" });
      await vi.advanceTimersByTimeAsync(1500);
      expect(probe).toHaveBeenCalledTimes(scenario === "busy" ? 1 : 2);
      expect(transfer?.aborted).toBe(scenario === "resumed");
      if (scenario === "resumed before final chunk")
        probe.mockResolvedValue({ available: true, generation: "stop_1" });
      sendBytes();
      if (scenario.startsWith("resumed"))
        await expect(response?.text()).rejects.toThrow();
      else expect(await response?.text()).toBe(pdf.toString());
      expect(dispatch.responseBytes).toBe(0);
      releaseSlot();
      await busy;
    } finally {
      store.close();
      vi.useRealTimers();
    }
  });

  it.each(["resumed", "older", "timeout"])(
    "checks a native upload before its final chunk (%s)",
    async (scenario) => {
      const store = new SqliteConnectionStore(":memory:");
      try {
        const { auth } = authorization(store, "https");
        const probe = vi
          .fn<DispatchTransport>()
          .mockResolvedValueOnce({ available: true, generation: "" })
          .mockResolvedValue({ available: true, generation: "stop_1" });
        if (scenario === "older")
          probe
            .mockReset()
            .mockRejectedValue(new DispatchFailure("invalid_operation"));
        if (scenario === "timeout")
          probe.mockRejectedValue(new DispatchFailure("operation_expired"));
        let appended = false;
        const relay: DispatchTransport = async (input) => {
          if (input.operation.method !== "tools/call")
            throw new Error("Unexpected request");
          if (input.operation.name === "check_renderer_availability")
            return probe(input);
          appended = input.operation.name === "upload_source_chunk";
          if (appended)
            expect(dispatch.responseBytes).toBe(
              pdf.length + pdf.toString("base64").length,
            );
          const upload = {
            uploadId: "source_" + "a".repeat(32),
            expectedBytes: pdf.length,
            receivedBytes: appended ? pdf.length : 0,
            maxChunkBytes: 1024,
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
          };
          return {
            result: {
              structuredContent: { success: true, result: { upload } },
            },
          };
        };
        const dispatch = new RendererDispatch(
          store,
          { https: relay, agent: relay },
          1,
        );
        const uploads = createNativeUploads({
          origin,
          store,
          dispatch,
          maxBytes: 1024,
          maxFrameBytes: 8192,
          pending: 1,
          concurrency: 1,
        });
        const reply = await uploads.call(
          "inspect_attached_pdf",
          auth,
          {
            file: {
              id: "file",
              size: pdf.length,
              mimeType: "application/pdf",
              digest: {
                algorithm: "sha-256",
                value: createHash("sha256").update(pdf).digest("base64url"),
              },
            },
          },
          undefined,
          {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {
              extensions: { "io.modelcontextprotocol/files": { upload: {} } },
            },
          },
          new AbortController().signal,
          () => ({ content: [] }),
        );
        const target: unknown =
          Array.isArray(reply.uploads) && reply.uploads[0];
        if (!isRecord(target) || typeof target.url !== "string")
          throw new Error("Expected upload target");
        const response = await uploads.handle(
          new Request(target.url, {
            method: "PUT",
            body: new Uint8Array(pdf),
            headers: {
              "Content-Type": "application/octet-stream",
              "Content-Length": String(pdf.length),
            },
          }),
        );
        expect(probe).toHaveBeenCalledTimes(2);
        expect(dispatch.responseBytes).toBe(0);
        expect(appended).toBe(scenario !== "resumed");
        expect(response?.status).toBe(scenario === "resumed" ? 503 : 204);
        if (scenario === "resumed")
          expect(await response?.json()).toMatchObject({
            error: { code: "LOCKDOWN" },
          });
      } finally {
        store.close();
      }
    },
  );

  it("refuses a signed gateway download issued before lockdown", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const { auth } = authorization(store, "agent");
      const pull = vi
        .fn()
        .mockResolvedValue({ relayStatus: 503, relayCode: "LOCKDOWN" });
      const downloads = createDownloads({
        origin,
        store,
        references: new RelayReferences(key),
        capacity: 1,
        maxBytes: 1024,
        pull,
      });
      const url = downloads.link(auth, target) ?? "";
      const response = await downloads.handle(new Request(url));
      expect(response?.status).toBe(503);
      expect(await response?.json()).toMatchObject({
        error: { code: "LOCKDOWN" },
      });
      expect(pull).toHaveBeenCalledOnce();
    } finally {
      store.close();
    }
  });

  it("waits for a periodic probe on the only agent channel slot between chunks", async () => {
    vi.useFakeTimers();
    const store = new SqliteConnectionStore(":memory:");
    try {
      const { auth } = authorization(store, "agent");
      const bytes = Buffer.alloc(512 * 1024 + 1, 7);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      let finishProbe!: () => void;
      const paused = new Promise<void>((resolve) => {
        finishProbe = resolve;
      });
      let probes = 0;
      const maxFrame = 1024 ** 2;
      const channel: RelayRpc = new RelayRpc(
        (wire) => {
          void peer.receive(wire);
        },
        maxFrame,
        1,
        () => Promise.resolve(),
      );
      const peer = new RelayRpc(
        (wire) => {
          void channel.receive(wire);
        },
        maxFrame,
        1,
        async (method, payload) => {
          if (method === "renderer.call") {
            if (++probes === 2) await paused;
            return { available: true, generation: "active" };
          }
          const { offset, limit } = payload as RendererRelayDownloadRequest;
          return {
            sha256,
            offset,
            size: bytes.length,
            mimeType: "application/pdf",
            data: bytes.subarray(offset, offset + limit).toString("base64"),
          };
        },
      );
      const relay: DispatchTransport = ({ operation, signal }) =>
        channel.call("renderer.call", operation, signal);
      const downloads = createDownloads({
        origin,
        store,
        references: new RelayReferences(key),
        dispatch: new RendererDispatch(
          store,
          { agent: relay, https: relay },
          1,
        ),
        capacity: 1,
        maxBytes: bytes.length,
        pull: (_auth, _transport, input, signal) =>
          channel.call("renderer.download", input, signal),
      });
      const response = await downloads.handle(
        new Request(downloads.link(auth, { ...target, sha256 }) ?? ""),
      );
      const reader = response?.body?.getReader();
      if (!reader) throw new Error("Expected a download stream");
      // Backpressure holds the first chunk in the queue while the probe starts.
      await vi.advanceTimersByTimeAsync(1500);
      expect(probes).toBe(2);
      expect((await reader.read()).value?.length).toBe(512 * 1024);
      finishProbe();
      expect((await reader.read()).value).toEqual(Buffer.from([7]));
      expect((await reader.read()).done).toBe(true);
      expect(probes).toBe(3);
    } finally {
      store.close();
      vi.useRealTimers();
    }
  });

  it("pulls subsequent download chunks through the new grant", async () => {
    const store = new SqliteConnectionStore(":memory:");
    try {
      const { auth, keys } = authorization(store, "agent");
      const bytes = Buffer.alloc(512 * 1024 + 7, 1);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const routes: string[] = [];
      const downloads = createDownloads({
        origin,
        store,
        references: new RelayReferences(key),
        capacity: 1,
        maxBytes: bytes.length,
        pull: (_authorization, transport, { grant, offset, limit }) => {
          if (limit) routes.push(transport.endpoint.kind + "/" + grant);
          if (limit && !offset)
            switchToHttps(store, auth, keys.instancePrivateKey, ["mcp:read"]);
          return Promise.resolve({
            sha256,
            mimeType: "application/pdf",
            size: bytes.length,
            offset,
            data: bytes.subarray(offset, offset + limit).toString("base64"),
          });
        },
      });
      const url = downloads.link(auth, { ...target, sha256 }) ?? "";
      const response = await downloads.handle(new Request(url));
      expect((await response?.arrayBuffer())?.byteLength).toBe(bytes.length);
      expect(routes).toEqual(["agent/local-grant", "https/https-grant"]);
    } finally {
      store.close();
    }
  });

  it.each([undefined, 75_000])(
    "serves ranges and expires download URLs with a lifetime override of %s",
    async (lifetimeMs) => {
      const store = new SqliteConnectionStore(":memory:");
      try {
        const { auth } = authorization(store, "agent");
        let now = Date.now();
        const downloads = createDownloads({
          origin,
          store,
          references: new RelayReferences(key),
          capacity: 2,
          maxBytes: 1024,
          ...(lifetimeMs === undefined ? {} : { lifetimeMs }),
          clock: () => now,
          pull: async (_authorization, _transport, request) =>
            Promise.resolve({
              sha256: target.sha256,
              mimeType: "application/pdf",
              size: pdf.length,
              offset: request.offset,
              data: pdf
                .subarray(request.offset, request.offset + request.limit)
                .toString("base64"),
            }),
        });
        const url = downloads.link(auth, target) ?? "";
        const partial = await downloads.handle(
          new Request(url, { headers: { Range: "bytes=0-3" } }),
        );
        expect(partial?.status).toBe(206);
        expect(partial?.headers.get("Content-Range")).toBe(
          `bytes 0-3/${pdf.length}`,
        );
        expect(await partial?.text()).toBe("%PDF");
        expect(
          (
            await downloads.handle(
              new Request(url, { headers: { Range: "bytes=100-" } }),
            )
          )?.status,
        ).toBe(416);
        expect(
          (
            await downloads.handle(new Request(url, { method: "HEAD" }))
          )?.headers.get("ETag"),
        ).toBe(`"sha256-${target.sha256}"`);
        now += lifetimeMs ?? 600_000;
        expect((await downloads.handle(new Request(url)))?.status).toBe(410);
        const refreshed = downloads.link(auth, target) ?? "";
        store.revokeAuthorization(auth.id, now);
        expect((await downloads.handle(new Request(refreshed)))?.status).toBe(
          404,
        );
      } finally {
        store.close();
      }
    },
  );

  it.each(["https", "agent"] as const)(
    "delivers native files through the %s relay when the modern call opts in",
    async (kind) => {
      const store = new SqliteConnectionStore(":memory:");
      try {
        const tokens = new GatewayOAuthTokens(
          origin,
          store.oauth,
          key,
          300_000,
        );
        const { auth, token } = publicGatewaySession(
          tokens,
          authorization(store, kind).auth,
        );
        const references = new RelayReferences(key);
        let now = Date.now();
        const { managedAuthorization } = createBrowserConsent({
          tokens,
          store,
          references,
          keys: new HttpsCredentialKeys("test", new Map([["test", key]])),
          pairing: new GatewayAgentPairing(store.agentPairing, key, {
            perTransport: 2,
            perInstance: 2,
            total: 5,
          }),
          capacity: 2,
          timeoutMs: 1000,
          maxMetadataBytes: 8192,
          revokeHttps: () => Promise.resolve(),
          deliverAgentRevocations: () => Promise.resolve(),
          agentOnline: () => true,
        });
        const cookie = `relay_manage_${auth.id}=${references.seal(auth, "manage-connection", auth.id)}`;
        const sourceBytes = Buffer.alloc(40, 1);
        const manifestBytes = Buffer.from('{"manifest":"fixture"}');
        const reportBytes = Buffer.from('{"report":"fixture"}');
        const paddedPreviewPath = "previews/page-01.png";
        let reportSize = reportBytes.length;
        let productionSupported = true;
        let evidenceStale = false;
        let legacyRenderer = false;
        const downloads = createDownloads({
          origin,
          references,
          store,
          capacity: 2,
          maxBytes: 1024,
          approveBrowser: managedAuthorization,
          clock: () => now,
          pull: async (
            owner,
            transport,
            { offset, limit, target: requested },
          ) => {
            expect(owner.id).toBe(auth.id);
            expect(transport.endpoint.kind).toBe(kind);
            if (requested.kind === "job_archive")
              throw new Error("Unexpected Job archive in revision download");
            if (evidenceStale && requested.kind === "production")
              return { relayStatus: 409 };
            const bytes =
              requested.kind === "source"
                ? sourceBytes
                : requested.kind === "production"
                  ? requested.filename === "production-manifest.json"
                    ? manifestBytes
                    : reportBytes
                  : requested.path === paddedPreviewPath
                    ? previewPng
                    : pdf;
            const mimeType =
              requested.kind === "source"
                ? "application/zip"
                : requested.kind === "production"
                  ? "application/json"
                  : requested.path === paddedPreviewPath
                    ? "image/png"
                    : "application/pdf";
            return Promise.resolve({
              sha256: createHash("sha256").update(bytes).digest("hex"),
              mimeType,
              size: bytes.length,
              offset,
              data: bytes.subarray(offset, offset + limit).toString("base64"),
            });
          },
        });
        const finishedAt = new Date(now).toISOString();
        const expiresAt = new Date(now + 3_600_000).toISOString();
        const preview = {
          type: "preview",
          relativePath: "previews/page-1.png",
          filename: "page.png",
          sha256: "c".repeat(64),
          mimeType: "image/png",
          size: 44,
          pageCount: null,
          inlineMaxBytes: 64,
          resourceUri: `latex-renderer://jobs/${jobId}/preview/1`,
          deliveryModes: ["mcp_resource"],
          protectedFallback: undefined,
        };
        const paddedPreview = {
          ...preview,
          relativePath: paddedPreviewPath,
          filename: "page-01.png",
          sha256: createHash("sha256").update(previewPng).digest("hex"),
          size: previewPng.length,
          inlineMaxBytes: previewPng.length - 1,
          deliveryModes: [],
        };
        const sourceZip = {
          sha256: createHash("sha256").update(sourceBytes).digest("hex"),
          mimeType: "application/zip",
          size: sourceBytes.length,
          availability: "available",
          protectedFallback: { url: "https://private.example.com/source.zip" },
        };
        const production = (filename: string, bytes: Buffer) => ({
          filename,
          availability: "available",
          mimeType: "application/json",
          size: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          protectedFallback: {
            url: "https://private.example.com/bundle.zip",
            archiveEntry: filename,
          },
        });
        const projectId = `project_${"a".repeat(32)}`;
        const revisionId = `revision_${"b".repeat(32)}`;
        const artifacts = [
          paddedPreview,
          ...Array.from({ length: 10 }, (_, index) => ({
            ...preview,
            relativePath: `previews/page-${index + 2}.png`,
          })),
          {
            ...preview,
            relativePath: "previews/page-12.png",
            filename: "page-12.png",
            size: 1025,
            deliveryModes: [],
          },
          {
            type: "pdf",
            relativePath: target.path,
            filename: "result.pdf",
            sha256: target.sha256,
            mimeType: "application/pdf",
            size: pdf.length,
            pageCount: 1,
            inlineMaxBytes: pdf.length - 1,
            deliveryModes: [],
            resourceUri: `latex-renderer://jobs/${jobId}/output.pdf`,
            protectedFallback: {
              url: "https://private.example.com/pdf",
              access: "renderer_sign_in",
            },
          },
        ];
        const forward: DispatchTransport = ({ operation }) => {
          if (operation.method === "resources/read")
            return Promise.resolve({
              error: {
                data: {
                  code: operation.uri.includes("/archive/")
                    ? "JOB_ARCHIVE_STALE"
                    : "EXPORT_DESCRIPTOR_STALE",
                },
              },
            });
          return Promise.resolve({
            result: {
              structuredContent: {
                success: true,
                operation: operation.name,
                result:
                  operation.name === "get_project_revision_downloads"
                    ? {
                        projectId,
                        revisionId,
                        sourceZip,
                        pdf: {
                          jobId,
                          availability: "available",
                          mimeType: "application/pdf",
                          size: pdf.length,
                          sha256: target.sha256,
                          resourceUri: null,
                          inlineMaxBytes: pdf.length - 1,
                          bundle: {
                            downloadUrl:
                              "https://private.example.com/bundle.zip",
                            qualityReportAvailable: true,
                          },
                        },
                        manifest: {
                          ...production(
                            "production-manifest.json",
                            manifestBytes,
                          ),
                          resourceUri: `latex-renderer://jobs/${jobId}/manifest/${target.sha256}`,
                        },
                        report: {
                          ...production("quality-report.json", reportBytes),
                          size: reportSize,
                        },
                      }
                    : {
                        job: {
                          id: jobId,
                          status: "succeeded",
                          engine: "lualatex",
                          runtimeDigest: null,
                          rendererVersion: "test",
                          sourceId: `source_${"c".repeat(32)}`,
                          projectRevisionId: revisionId,
                          entrypoint: "main.tex",
                          outputs: ["pdf"],
                          createdAt: finishedAt,
                          updatedAt: finishedAt,
                          queuedAt: null,
                          startedAt: null,
                          finishedAt,
                          retentionExpiresAt: expiresAt,
                          exitCode: 0,
                          retryOf: null,
                          errorCode: null,
                          errorMessage: null,
                          previewAvailable: true,
                          previewPages: [1],
                          webResultUrl: "https://private.example.com/pdf",
                          artifacts: artifacts.map(
                            ({
                              inlineMaxBytes,
                              deliveryModes,
                              protectedFallback,
                              ...file
                            }) =>
                              legacyRenderer
                                ? file
                                : {
                                    ...file,
                                    availability: "available",
                                    expiresAt,
                                    inlineMaxBytes,
                                    deliveryModes,
                                    protectedFallback,
                                  },
                          ),
                          ...(legacyRenderer
                            ? {}
                            : { unavailableArtifacts: [] }),
                        },
                      },
              },
            },
          });
        };
        const mcp = createPublicMcp({
          version: "test",
          tokens,
          references,
          dispatch: new RendererDispatch(
            store,
            { https: forward, agent: forward },
            2,
          ),
          maxRequestBytes: 1024 * 1024,
          maxResponseBytes: 24 * 1024 ** 2,
          maxSourceBytes: 1024,
          maxDownloadBytes: 1024,
          transport: (id) => store.transport(id),
          agentSupportsProductionDownloads: () => productionSupported,
          download: downloads.link,
          browserDownload: downloads.browserLink,
        });
        const archive = references.result(auth, {
          resourceUri: `latex-renderer://jobs/${jobId}/archive/${target.sha256}`,
        });
        expect(
          await publicRequest(mcp, token, "resources/read", {
            uri: archive.resourceUri,
          }),
        ).toMatchObject({
          error: {
            data: { code: "JOB_ARCHIVE_STALE" },
            message: expect.stringContaining("get_render_artifacts") as unknown,
          },
        });
        const revision = "2026-07-28";
        const files = "io.modelcontextprotocol/files";
        const params = {
          name: "get_render_artifacts",
          arguments: { jobId: references.seal(auth, "object", jobId) },
        };
        const { result: catalog } = await publicRequest<{
          result: { tools: { name: string; outputSchema?: object }[] };
        }>(mcp, token, "tools/list", {});
        const schema = catalog.tools.find(
          ({ name }) => name === params.name,
        )?.outputSchema;
        if (!schema) throw new Error("Missing artifact output schema");
        const ajv = new Ajv2020({ strictSchema: true, strictTypes: false });
        addFormats.default(ajv);
        const validateInventory = ajv.compile(schema);
        async function modern<T>(
          method: string,
          params: object,
          extension?: object,
        ) {
          const response = await mcp(
            new Request(`${origin}/mcp`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
                Accept: "application/json, text/event-stream",
                "Mcp-Protocol-Version": revision,
                "Accept-Language": "ja",
                "Mcp-Method": method,
                ...("name" in params && typeof params.name === "string"
                  ? { "Mcp-Name": params.name }
                  : {}),
              },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method,
                params: {
                  ...params,
                  _meta: {
                    "io.modelcontextprotocol/protocolVersion": revision,
                    "io.modelcontextprotocol/clientInfo": {
                      name: "hosted-test",
                      version: "1",
                    },
                    "io.modelcontextprotocol/clientCapabilities": extension
                      ? { extensions: { [files]: extension } }
                      : {},
                  },
                },
              }),
            }),
          );
          const body = await response?.text();
          expect(response?.status, body).toBe(200);
          return JSON.parse(body ?? "null") as T;
        }
        expect(await modern("server/discover", {})).toMatchObject({
          result: {
            supportedVersions: [revision],
            capabilities: { extensions: { [files]: {} } },
          },
        });
        type NativeReply = ToolReply & {
          result: { _meta: Record<string, { downloads: { url: string }[] }> };
        };
        function firstNativeUrl(reply: NativeReply) {
          const url = reply.result._meta[files]?.downloads[0]?.url;
          if (!url) throw new Error("Missing native download target");
          return url;
        }
        const native = await modern<NativeReply>("tools/call", params, {
          download: {},
        });
        expect(native).toMatchObject({ result: { resultType: "complete" } });
        expect(
          native.result.content.map((item) => item.text).join(" "),
        ).toContain("Web画面から保存してください");
        expect(
          validateInventory(native.result.structuredContent),
          ajv.errorsText(validateInventory.errors),
        ).toBe(true);
        const filesOffered = native.result._meta[files]?.downloads ?? [];
        expect(filesOffered).toHaveLength(10);
        expect(filesOffered.slice(0, 2)).toMatchObject([
          {
            name: "result.pdf",
            mimeType: "application/pdf",
            size: pdf.length,
            digest: {
              algorithm: "sha-256",
              value: createHash("sha256").update(pdf).digest("base64url"),
            },
            credentials: "omit",
          },
          {
            name: "page-01.png",
            mimeType: "image/png",
            size: previewPng.length,
          },
        ]);
        const url = firstNativeUrl(native);
        expect(new URL(url).origin).toBe(origin);
        expect(JSON.stringify(native.result.structuredContent)).not.toContain(
          `${origin}/downloads/`,
        );
        // The client refuses signed URLs that are repeated outside the offer.
        expect(JSON.stringify(native.result.content)).not.toContain(
          `${origin}/downloads/`,
        );
        expect(JSON.stringify(native)).not.toContain("private.example.com");
        const nativeInventory = native.result.structuredContent.result?.job;
        if (
          !isRecord(nativeInventory) ||
          !Array.isArray(nativeInventory.artifacts)
        )
          throw new Error("Missing render artifact inventory");
        expect(nativeInventory.artifacts[0]).toMatchObject({
          deliveryModes: ["protected_web_download", "native_file_download"],
        });
        expect(nativeInventory.artifacts[1]).toMatchObject({
          deliveryModes: [
            "mcp_resource",
            "protected_web_download",
            "native_file_download",
          ],
        });
        expect(nativeInventory.artifacts[10]).toMatchObject({
          deliveryModes: ["mcp_resource", "protected_web_download"],
        });
        expect(nativeInventory.artifacts[11]).toMatchObject({
          deliveryModes: [],
          fallbackUnavailableReason: "gateway_size_limit",
        });
        expect(nativeInventory.artifacts[11]).not.toHaveProperty(
          "protectedFallback",
        );
        expect(nativeInventory.artifacts[12]).toMatchObject({
          deliveryModes: ["protected_web_download", "native_file_download"],
          protectedFallback: {
            access: "gateway_approved_browser",
            renewWith: "get_render_artifacts",
          },
        });
        const partial = await downloads.handle(
          new Request(url, { headers: { Range: "bytes=0-3" } }),
        );
        expect(partial?.status).toBe(206);
        expect(await partial?.text()).toBe("%PDF");
        expect(await (await downloads.handle(new Request(url)))?.text()).toBe(
          pdf.toString(),
        );
        const nativePreview = filesOffered[1];
        if (!nativePreview) throw new Error("Missing native preview URL");
        const downloadedPreview = await downloads.handle(
          new Request(nativePreview.url),
        );
        if (!downloadedPreview)
          throw new Error("Missing native preview response");
        expect(downloadedPreview.status).toBe(200);
        expect(Buffer.from(await downloadedPreview.arrayBuffer())).toEqual(
          previewPng,
        );

        const revisionParams = {
          name: "get_project_revision_downloads",
          arguments: {
            projectId: references.seal(auth, "object", projectId),
            revisionId: references.seal(auth, "object", revisionId),
            jobId: references.seal(auth, "object", jobId),
          },
        };
        const revisionNative = await modern("tools/call", revisionParams, {
          download: {},
        });
        expect(revisionNative).toMatchObject({
          result: {
            structuredContent: {
              result: {
                sourceZip: {
                  deliveryModes: [
                    "protected_web_download",
                    "native_file_download",
                  ],
                },
                pdf: {
                  deliveryModes: [
                    "protected_web_download",
                    "native_file_download",
                  ],
                },
                manifest: {
                  deliveryModes: ["mcp_resource", "protected_web_download"],
                },
                report: { deliveryModes: ["protected_web_download"] },
              },
            },
            _meta: {
              [files]: {
                downloads: [
                  { name: "source.zip", mimeType: "application/zip", size: 40 },
                  {
                    name: "result.pdf",
                    mimeType: "application/pdf",
                    size: pdf.length,
                  },
                ],
              },
            },
          },
        });
        const revisionFallback = await publicRequest<ToolReply>(
          mcp,
          token,
          "tools/call",
          revisionParams,
        );
        expect(JSON.stringify(revisionFallback)).not.toContain(
          "private.example.com",
        );
        expect(JSON.stringify(revisionFallback)).not.toContain(files);
        const exported = revisionFallback.result.structuredContent.result;
        if (!isRecord(exported))
          throw new Error("Missing revision delivery descriptor");
        expect(exported.pdf).not.toHaveProperty("bundle");
        const fixtures = {
          sourceZip: sourceBytes,
          pdf,
          manifest: manifestBytes,
          report: reportBytes,
        };
        const browserUrls: string[] = [];
        for (const [component, bytes] of Object.entries(fixtures)) {
          const file = exported[component];
          expect(file).toMatchObject({
            deliveryModes:
              component === "manifest"
                ? ["mcp_resource", "protected_web_download"]
                : component === "report"
                  ? ["protected_web_download"]
                  : ["gateway_download", "protected_web_download"],
            protectedFallback: {
              access: "gateway_approved_browser",
              renewWith: "get_project_revision_downloads",
              linkExpiresAt: new Date(now + 600_000).toISOString(),
            },
          });
          if (
            !isRecord(file) ||
            !isRecord(file.protectedFallback) ||
            typeof file.protectedFallback.url !== "string"
          )
            throw new Error(`Missing ${component} fallback URL`);
          const browserUrl = file.protectedFallback.url;
          if (component === "sourceZip" || component === "pdf") {
            if (typeof file.downloadUrl !== "string")
              throw new Error("Missing signed download URL");
            expect(new URL(file.downloadUrl).pathname).toMatch(
              /^\/downloads\//,
            );
            // Clients that read only text need the link there as well.
            expect(
              revisionFallback.result.content.some(({ text }) =>
                text?.includes(String(file.downloadUrl)),
              ),
            ).toBe(true);
            const headless = await downloads.handle(
              new Request(file.downloadUrl),
            );
            if (!headless) throw new Error("Missing signed download route");
            expect(headless.status).toBe(200);
            expect(Buffer.from(await headless.arrayBuffer())).toEqual(bytes);
          }
          if (component === "manifest") {
            expect(
              await publicRequest(mcp, token, "resources/read", {
                uri: file.resourceUri,
              }),
            ).toMatchObject({
              error: {
                data: { code: "EXPORT_DESCRIPTOR_STALE" },
                message: expect.stringContaining(
                  "get_project_revision_downloads",
                ) as unknown,
              },
            });
          }
          if (component === "report") {
            evidenceStale = true;
            const stale = await downloads.handle(
              new Request(browserUrl, { headers: { Cookie: cookie } }),
            );
            expect(stale?.status).toBe(409);
            await expect(stale?.json()).resolves.toMatchObject({
              error: { code: "EXPORT_DESCRIPTOR_STALE" },
            });
            evidenceStale = false;
          }
          expect(new URL(browserUrl).pathname).toMatch(/^\/oauth\/downloads\//);
          expect(
            (await downloads.handle(new Request(browserUrl)))?.status,
          ).toBe(404);
          expect(
            (
              await downloads.handle(
                new Request(
                  browserUrl.replace("/oauth/downloads/", "/downloads/"),
                ),
              )
            )?.status,
          ).toBe(404);
          const response = await downloads.handle(
            new Request(browserUrl, { headers: { Cookie: cookie } }),
          );
          if (!response) throw new Error("Browser download route is missing");
          expect(response.status).toBe(200);
          expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
          browserUrls.push(browserUrl);
        }
        reportSize = 1025;
        const overLimit = await toolRequest<ToolReply>(
          mcp,
          origin,
          token,
          "tools/call",
          revisionParams,
          "ja",
        );
        const instructions = overLimit.result.content
          .map((item) => item.text)
          .join(" ");
        expect(instructions).toContain("Web画面から保存してください");
        expect(instructions).toContain("接続を承認したブラウザー");
        expect(instructions).not.toContain("Renderer Web app");
        expect(overLimit.result.structuredContent.result?.report).toMatchObject(
          {
            availability: "available",
            deliveryModes: [],
            fallbackUnavailableReason: "gateway_size_limit",
          },
        );
        expect(
          overLimit.result.structuredContent.result?.report,
        ).not.toHaveProperty("protectedFallback");
        reportSize = reportBytes.length;
        if (kind === "agent") {
          productionSupported = false;
          const older = await toolRequest<ToolReply>(
            mcp,
            origin,
            token,
            "tools/call",
            revisionParams,
            "de",
          );
          expect(
            older.result.content.map((item) => item.text).join(" "),
          ).toContain("Aktualisieren Sie den verbundenen Renderer-Agenten");
          const result = older.result.structuredContent.result;
          for (const key of ["manifest", "report"]) {
            expect(result?.[key]).toMatchObject({
              availability: "available",
              fallbackUnavailableReason: "agent_upgrade_required",
              deliveryModes: key === "manifest" ? ["mcp_resource"] : [],
            });
            expect(result?.[key]).not.toHaveProperty("protectedFallback");
            expect(result?.[key]).not.toHaveProperty("downloadUrl");
          }
          for (const key of ["sourceZip", "pdf"]) {
            expect(result?.[key]).toMatchObject({
              deliveryModes: ["gateway_download", "protected_web_download"],
              downloadUrl: expect.stringContaining(
                `${origin}/downloads/`,
              ) as unknown,
            });
          }
          productionSupported = true;
        }
        legacyRenderer = true;
        const legacy = await publicRequest<ToolReply>(
          mcp,
          token,
          "tools/call",
          params,
        );
        expect(JSON.stringify(legacy)).toContain("/downloads/");
        expect(JSON.stringify(legacy)).not.toContain(files);
        expect(
          validateInventory(legacy.result.structuredContent),
          ajv.errorsText(validateInventory.errors),
        ).toBe(true);
        const legacyInventory = legacy.result.structuredContent.result?.job;
        if (
          !isRecord(legacyInventory) ||
          !Array.isArray(legacyInventory.artifacts)
        )
          throw new Error("Missing render artifact inventory");
        expect(legacyInventory.unavailableArtifacts).toEqual([]);
        const legacyPdf: unknown = legacyInventory.artifacts[12];
        expect(legacyPdf).toMatchObject({
          availability: "available",
          expiresAt,
          inlineMaxBytes: null,
          deliveryModes: ["gateway_download", "protected_web_download"],
        });
        if (
          !isRecord(legacyPdf) ||
          !isRecord(legacyPdf.protectedFallback) ||
          typeof legacyPdf.protectedFallback.url !== "string"
        )
          throw new Error("Missing PDF fallback");
        const pdfFallback = legacyPdf.protectedFallback.url;
        expect(
          legacy.result.content.some(({ text }) => text?.includes(pdfFallback)),
        ).toBe(true);
        expect((await downloads.handle(new Request(pdfFallback)))?.status).toBe(
          404,
        );
        const browserPdf = await downloads.handle(
          new Request(pdfFallback, { headers: { Cookie: cookie } }),
        );
        expect(browserPdf?.status).toBe(200);
        expect(await browserPdf?.text()).toBe(pdf.toString());
        browserUrls.push(pdfFallback);
        const legacyPreview: unknown = legacyInventory.artifacts[0];
        expect(legacyPreview).toMatchObject({
          deliveryModes: ["gateway_download", "protected_web_download"],
          relativePath: paddedPreviewPath,
        });
        if (
          !isRecord(legacyPreview) ||
          !isRecord(legacyPreview.protectedFallback) ||
          typeof legacyPreview.protectedFallback.url !== "string"
        )
          throw new Error("Missing padded preview fallback");
        const previewFallback = legacyPreview.protectedFallback.url;
        expect(
          (await downloads.handle(new Request(previewFallback)))?.status,
        ).toBe(404);
        const browserPreview = await downloads.handle(
          new Request(previewFallback, { headers: { Cookie: cookie } }),
        );
        if (!browserPreview)
          throw new Error("Missing browser preview response");
        expect(browserPreview.status).toBe(200);
        expect(Buffer.from(await browserPreview.arrayBuffer())).toEqual(
          previewPng,
        );
        browserUrls.push(previewFallback);
        for (const extension of [
          undefined,
          { download: {}, revision: "unknown" },
          { upload: {} },
        ]) {
          const fallback = await modern<ToolReply>(
            "tools/call",
            params,
            extension,
          );
          expect(JSON.stringify(fallback)).toContain("/downloads/");
          expect(JSON.stringify(fallback)).not.toContain(files);
          expect(fallback.result.content.at(-1)?.text).toContain(
            "No native file was sent",
          );
        }

        now += 600_000;
        for (const browserUrl of browserUrls)
          expect(
            (
              await downloads.handle(
                new Request(browserUrl, { headers: { Cookie: cookie } }),
              )
            )?.status,
          ).toBe(410);
        expect((await downloads.handle(new Request(url)))?.status).toBe(410);
        const renewed = await modern<NativeReply>("tools/call", params, {
          download: {},
        });
        const renewedUrl = firstNativeUrl(renewed);
        const renewedRevision = await publicRequest<ToolReply>(
          mcp,
          token,
          "tools/call",
          revisionParams,
        );
        const renewedReport =
          renewedRevision.result.structuredContent.result?.report;
        if (
          !isRecord(renewedReport) ||
          !isRecord(renewedReport.protectedFallback) ||
          typeof renewedReport.protectedFallback.url !== "string"
        )
          throw new Error("Missing renewed report link");
        const renewedBrowser = new Request(
          renewedReport.protectedFallback.url,
          { headers: { Cookie: cookie } },
        );
        const renewedResponse = await downloads.handle(renewedBrowser);
        expect(renewedResponse?.status).toBe(200);
        await renewedResponse?.body?.cancel();
        expect(
          (await downloads.handle(new Request(renewedUrl, { method: "HEAD" })))
            ?.status,
        ).toBe(200);
        store.revokeAuthorization(auth.id, now);
        expect((await downloads.handle(renewedBrowser))?.status).toBe(404);
        expect((await downloads.handle(new Request(renewedUrl)))?.status).toBe(
          404,
        );
      } finally {
        store.close();
      }
    },
  );

  it.each([
    "v1.7.8",
    "both then neither",
    "individual headers",
    "body flags",
    "personal fonts",
  ])(
    "negotiates pair.claim over the gateway control channel (%s)",
    async (scenario) => {
      const tls = signedIngressTlsFixture();
      const trust = getCACertificates();
      setDefaultCACertificates([...trust, tls.ca.toString()]);
      const server = createHttpsServer({ cert: tls.certificate, key: tls.key });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("No gateway listener");
      const gatewayOrigin = `https://127.0.0.1:${address.port}`;
      const store = new SqliteConnectionStore(":memory:");
      const { keys, transport } = authorization(store, "agent");
      const pairing = new GatewayAgentPairing(store.agentPairing, key, {
        perTransport: 2,
        perInstance: 2,
        total: 5,
      });
      const claims: unknown[] = [];
      const expectedClaims: unknown[] = [];
      const sockets =
        scenario === "v1.7.8"
          ? legacyGateway(server, claims)
          : createGatewayAgentSockets({
              origin: gatewayOrigin,
              store,
              pairing,
              maxFrameBytes: 8192,
              capacity: 2,
              maxSockets: 4,
              timeoutMs: 2000,
              heartbeatMs: 1000,
            });
      if ("listen" in sockets) sockets.listen(server);
      const options = {
        origin: gatewayOrigin,
        transportId: transport.id,
        instanceId: keys.instanceId,
        key: keys.agentPrivateKey,
        maximumBytes: 8192,
        capacity: 2,
        timeoutMs: 2000,
        localPort: 0,
        secret: "fixture",
        adminSecret: "admin-fixture",
      };
      const agent = createAgent(options);
      const stop = new AbortController();
      const running = agent.connection.run(stop.signal);
      try {
        agent.server.listen(0, "127.0.0.1");
        await once(agent.server, "listening");
        const local = agent.server.address();
        if (!local || typeof local === "string")
          throw new Error("No agent listener");
        options.localPort = local.port;
        await vi.waitFor(() => expect(agent.connection.online).toBe(true), {
          timeout: 3000,
        });
        const tokens = new GatewayOAuthTokens(
          gatewayOrigin,
          store.oauth,
          key,
          60_000,
        );
        const request = {
          clientId: "registered",
          redirectUri: "http://localhost:4000/callback",
          resource: tokens.resource,
          codeChallenge: "c".repeat(43),
          state: null,
          scopes: ["mcp:read"] as const,
        };
        const claim = async (
          headers: Record<string, string>,
          flags: {
            clientLabel?: true;
            permissionChoices?: true;
            prepareFonts?: true;
          } = {},
        ) => {
          const consent = tokens.beginConsent(request, {
            lifetimeMs: 60_000,
            capacity: 5,
          });
          const code = pairing.start(consent, request);
          const body = legacyRequest.parse({
            code,
            localProfileId: "local-user",
          });
          const result = await fetch(
            `http://127.0.0.1:${local.port}/pair/claim`,
            {
              method: "POST",
              headers: {
                Authorization: "Bearer fixture",
                "Content-Type": "application/json",
                ...headers,
              },
              body: JSON.stringify({ ...body, ...flags }),
            },
          );
          expect(result.status).toBe(200);
          if (scenario === "v1.7.8") {
            expectedClaims.push(body);
            expect(claims).toEqual(expectedClaims);
          }
          return result.json() as Promise<unknown>;
        };
        const label = { "Relay-Client-Label": "1" };
        const choices = { "Relay-Permission-Choices": "1" };
        const both = { ...label, ...choices };
        const flags = { clientLabel: true, permissionChoices: true } as const;
        const offered = ["mcp:read", "mcp:cancel", "mcp:delete"];
        const original = { clientId: request.clientId, scopes: request.scopes };
        const labeledResponse = (result: unknown) => {
          if (!isRecord(result)) throw new Error("Missing claim response");
          const { clientLabel, ...rest } = result;
          expect(clientLabel).toBe("localhost:4000");
          return legacyResponse.parse(rest);
        };
        if (scenario === "v1.7.8") {
          for (const body of [{}, flags])
            expect(legacyResponse.parse(await claim(both, body))).toMatchObject(
              {
                clientId: "legacy",
                scopes: request.scopes,
              },
            );
          expect(claims).toHaveLength(2);
        } else if (scenario === "personal fonts") {
          const negotiated = await claim({
            ...choices,
            "Relay-Fonts-Prepare": "1",
          });
          expect(negotiated).toMatchObject({
            scopes: [...offered, "mcp:fonts:prepare"],
          });
          expect(
            legacyResponse.parse(await claim(choices, { prepareFonts: true })),
          ).toMatchObject({ scopes: offered });
        } else if (scenario === "both then neither") {
          expect(labeledResponse(await claim(both))).toMatchObject({
            clientId: request.clientId,
            scopes: offered,
          });
          expect(legacyResponse.parse(await claim({}))).toMatchObject(original);
        } else if (scenario === "individual headers") {
          expect(legacyResponse.parse(await claim(choices))).toMatchObject({
            clientId: request.clientId,
            scopes: offered,
          });
          expect(labeledResponse(await claim(label))).toMatchObject(original);
        } else {
          expect(legacyResponse.parse(await claim({}, flags))).toMatchObject(
            original,
          );
          const invalid = {
            "Relay-Client-Label": "true",
            "Relay-Permission-Choices": "true",
          };
          expect(
            legacyResponse.parse(await claim(invalid, flags)),
          ).toMatchObject(original);
        }
      } finally {
        stop.abort();
        await running;
        agent.server.close();
        sockets.close();
        server.close();
        store.close();
        setDefaultCACertificates(trust);
        tls.cleanup();
      }
    },
  );

  it("authenticates both real socket channels and keeps control available after file disconnect", async () => {
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("No HTTP test listener");
    const authority = `127.0.0.1:${address.port}`,
      gatewayOrigin = `https://${authority}`;
    const store = new SqliteConnectionStore(":memory:");
    const { keys, auth, transport } = authorization(store, "agent");
    const sockets = createGatewayAgentSockets({
      origin: gatewayOrigin,
      store,
      pairing: new GatewayAgentPairing(store.agentPairing, key, {
        perTransport: 2,
        perInstance: 2,
        total: 5,
      }),
      maxFrameBytes: 2_000_000,
      capacity: 2,
      maxSockets: 8,
      timeoutMs: 1000,
      heartbeatMs: 500,
    });
    sockets.listen(server);
    async function connect(
      channel: "control" | "files",
      generation: string | null,
      productionDownloads = false,
    ) {
      const ws = new WebSocket(
        `ws://${authority}${rendererRelayAgentPaths[channel]}`,
      );
      const execute = vi.fn((method: string) =>
        Promise.resolve<unknown>(
          method === "renderer.revoke" ? { revoked: true } : { channel },
        ),
      );
      const rpc = new RelayRpc(
        (frame) => ws.send(frame),
        2_000_000,
        2,
        execute,
      );
      let handshake = 0;
      const verified = new Promise<string>((resolve, reject) => {
        ws.addEventListener(
          "close",
          () => {
            rpc.close();
            reject(new Error("Connection closed"));
          },
          { once: true },
        );
        ws.addEventListener("message", (event: MessageEvent<unknown>) => {
          if (typeof event.data !== "string") return;
          if (handshake === 2) {
            void rpc.receive(event.data).catch(reject);
            return;
          }
          const frame = JSON.parse(event.data) as {
            nonce: string;
            generation: string;
            productionDownloads?: boolean;
          };
          if (handshake++ === 1) {
            resolve(frame.generation);
            return;
          }
          const proof = {
            version: rendererRelayVersion,
            instanceId: keys.instanceId,
            transportId: transport.id,
            generation,
            ...(productionDownloads
              ? { productionDownloads: true as const }
              : {}),
          } as const;
          expect(frame.productionDownloads).toBe(
            channel === "files" ? true : undefined,
          );
          const message = productionDownloads
            ? rendererRelaySocketMessage(
                gatewayOrigin,
                channel,
                frame.nonce,
                proof,
              )
            : JSON.stringify([
                "latex-renderer-agent-channel",
                rendererRelayVersion,
                gatewayOrigin,
                channel,
                frame.nonce,
                keys.instanceId,
                transport.id,
                generation,
              ]);
          const signature = sign(
            null,
            Buffer.from(message),
            keys.agentPrivateKey,
          ).toString("base64url");
          ws.send(JSON.stringify({ ...proof, signature }));
        });
      });
      return { ws, execute, generation: await verified };
    }
    try {
      const control = await connect("control", null);
      const file = await connect("files", control.generation);
      const read = {
        method: "tools/call",
        name: "get_render_status",
        arguments: { jobId },
      } as const;
      const request = {
        authorization: auth,
        transport,
        signal: new AbortController().signal,
      };
      expect(await sockets.dispatch({ ...request, operation: read })).toEqual({
        channel: "files",
      });
      await expect(
        sockets.dispatch({
          ...request,
          operation: {
            method: "tools/call",
            name: "import_source_attachment",
            arguments: {
              file: {
                file_id: "file",
                download_url: "https://files.example.test/file",
              },
            },
          },
        }),
      ).rejects.toMatchObject({ code: "agent_upgrade_required" });
      file.execute.mockResolvedValueOnce({
        relayStatus: 503,
        relayCode: "LOCKDOWN",
      });
      await expect(
        sockets.dispatch({ ...request, operation: read }),
      ).rejects.toMatchObject({ code: "LOCKDOWN" });
      file.execute.mockResolvedValueOnce({ relayStatus: 503 });
      await expect(
        sockets.dispatch({ ...request, operation: read }),
      ).rejects.toMatchObject({ code: "renderer_unavailable" });
      file.execute.mockResolvedValueOnce({ relayStatus: 400 });
      await expect(
        sockets.dispatch({
          ...request,
          operation: {
            method: "tools/call",
            name: "get_source_attachment_status",
            arguments: { idempotencyKey: "attachment-replay-key" },
          },
        }),
      ).rejects.toMatchObject({ code: "renderer_upgrade_required" });
      const pull: RendererRelayDownloadRequest = {
        version: rendererRelayVersion,
        instanceId: auth.instanceId,
        grant: auth.localGrantId,
        target: {
          kind: "production",
          jobId,
          pdfSha256: target.sha256,
          filename: "production-manifest.json",
          sha256: "0".repeat(64),
        },
        offset: 0,
        limit: 0,
      };
      expect(sockets.supportsProductionDownloads(transport.id)).toBe(false);
      await expect(
        sockets.download(transport.id, pull, request.signal),
      ).rejects.toMatchObject({ code: "renderer_upgrade_required" });
      await expect(
        sockets.download(transport.id, { ...pull, target }, request.signal),
      ).resolves.toEqual({ channel: "files" });
      const closed = new Promise<void>((resolve) =>
        file.ws.addEventListener("close", () => resolve(), { once: true }),
      );
      file.ws.close();
      await closed;
      await expect(
        sockets.dispatch({ ...request, operation: read }),
      ).rejects.toMatchObject({ code: "connection_offline" });
      const resumed = await connect("files", control.generation, true);
      expect(await sockets.dispatch({ ...request, operation: read })).toEqual({
        channel: "files",
      });
      expect(sockets.supportsProductionDownloads(transport.id)).toBe(true);
      await expect(
        sockets.download(transport.id, pull, request.signal),
      ).resolves.toEqual({ channel: "files" });
      resumed.ws.close();
      await vi.waitFor(() =>
        expect(sockets.supportsProductionDownloads(transport.id)).toBe(false),
      );
      const downgraded = await connect("files", control.generation);
      await expect(
        sockets.download(transport.id, pull, request.signal),
      ).rejects.toMatchObject({ code: "renderer_upgrade_required" });
      downgraded.ws.close();
      const controlClosed = new Promise<void>((resolve) =>
        control.ws.addEventListener("close", () => resolve(), { once: true }),
      );
      control.ws.close();
      await controlClosed;
      expect(store.disconnect(auth.id, Date.now(), false)).toBe(true);
      expect(store.disconnect(auth.id, Date.now(), true)).toBe(true);
      expect(store.authorization(auth.id)).toBeUndefined();
      expect(store.pendingAgentRevocations(transport.id, Date.now())).toEqual([
        auth.localGrantId,
      ]);
      const reconnected = await connect("control", null);
      await vi.waitFor(() => {
        expect(reconnected.execute).toHaveBeenCalledWith(
          "renderer.revoke",
          { grant: auth.localGrantId },
          expect.any(AbortSignal),
        );
        expect(store.pendingAgentRevocations(transport.id, Date.now())).toEqual(
          [],
        );
      });
      reconnected.ws.close();
    } finally {
      sockets.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    }
  });
});
