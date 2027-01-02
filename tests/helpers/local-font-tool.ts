import { expect, onTestFinished, vi } from "vitest";
import { localFontPreparationScopes } from "../../packages/contracts/src/index.js";
import { localFontConnection } from "../../packages/contracts/src/font-preparation.js";
import {
  personalFontToolResult,
  fontToolName,
} from "../../packages/contracts/src/personal-font-tool.js";
import { pinnedFontIds } from "@latex-renderer/database";
import {
  RendererSourceStore,
  zipFiles,
} from "../../packages/renderer-core/src/index.js";
import { createMcpOperations } from "../../packages/mcp-core/src/index.js";
import { DEFAULT_RESOURCE_LIMITS, nowIso } from "@latex-renderer/shared";
import { TicketService } from "@latex-renderer/ticket";
import gateway from "../../apps/gateway-worker/src/index.js";
import { createInternalApp } from "../../apps/internal-api/src/app.js";
import { createRendererApp } from "../../apps/renderer-api/src/app.js";
import { renderFonts } from "../../apps/renderer-worker/src/render-fonts.js";
import { createLatexRendererMcpServer } from "../../apps/mcp-server/src/server.js";
import { connectLocalMcp } from "./local-mcp.js";
import { transferFixture } from "./font-transfer.js";

export async function localFontTool() {
  const fixture = await transferFixture();
  const { db, deps } = fixture;
  const timestamp = nowIso();
  for (const ownerUserId of ["alice", "owner"])
    db.serviceAccounts.insert({
      id: ownerUserId,
      name: ownerUserId,
      ownerUserId,
      clientType: "mcp",
      timestamp,
    });
  function issue(
    serviceAccountId = "alice",
    scopes: readonly string[] = localFontPreparationScopes,
  ) {
    const key = deps.apiKeys.create("render");
    db.apiKeys.insert({
      ...key,
      serviceAccountId,
      scopes: [...scopes],
      name: key.id,
      createdAt: timestamp,
      createdBy: "test",
    });
    return key;
  }
  const key = issue();
  const shutdown = new AbortController();
  const common = {
    ...deps,
    shutdown: shutdown.signal,
    sourceLimits: DEFAULT_RESOURCE_LIMITS,
    maxUploadBytes: DEFAULT_RESOURCE_LIMITS.maxUploadBytes,
    artifactRetentionHours: 24,
    rendererPublicUrl: deps.publicOrigin,
    tickets: new TicketService(
      db,
      "latex-renderer",
      "latex-render",
      { kid: "v1", secret: Buffer.alloc(32, 6) },
      [],
    ),
  };
  const internal = createInternalApp(common);
  const renderer = createRendererApp(common);
  vi.stubEnv("LATEX_RENDER_BASE_URL", deps.publicOrigin);
  vi.stubEnv("LATEX_RENDER_PROFILE", undefined);
  vi.stubEnv("LATEX_RENDER_API_KEY", key.token);
  const connections: string[] = [];
  const actions: string[] = [];
  const wire = { loseConfirm: false };
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url, init) => {
      if (url instanceof Request) throw new TypeError();
      const path = new URL(url);
      expect(path.origin).toBe(deps.publicOrigin);
      expect(init?.redirect).toBe("error");
      if (path.pathname.startsWith("/api/v1/jobs/"))
        return renderer.request(path, init);
      if (path.pathname === "/api/v1/environment")
        return Response.json({
          operationAvailability: { [fontToolName]: { status: "available" } },
        });
      // Emulate the length added by the HTTP client, then use the normal
      // Gateway binding for both preparation and render admission.
      const headers = new Headers(init?.headers);
      if (typeof init?.body === "string")
        headers.set("Content-Length", String(Buffer.byteLength(init.body)));
      const response = await gateway.request(
        path,
        { ...init, headers },
        {
          INTERNAL_API: {
            fetch: (url, options) => internal.request(url, options),
          },
        },
      );
      if (path.pathname === "/api/v1/fonts/preparation") {
        expect(init?.signal).toBeDefined();
        if (typeof init?.body !== "string") throw new TypeError();
        const body = JSON.parse(init.body) as {
          action: string;
          input?: { action: string };
        };
        actions.push(body.input?.action ?? body.action);
        if (body.action === "connect" && response.ok)
          connections.push(
            localFontConnection.parse(await response.clone().json())
              .connectionId,
          );
        if (
          wire.loseConfirm &&
          body.input?.action === "confirm" &&
          response.ok
        ) {
          wire.loseConfirm = false;
          throw new TypeError("Response lost");
        }
      }
      return response;
    });
  async function connect() {
    const server = createLatexRendererMcpServer(createMcpOperations(), "test");
    const request = await connectLocalMcp(server);
    onTestFinished(() => server.close());
    function call(input: object) {
      return request("tools/call", { name: fontToolName, arguments: input });
    }
    async function run(input: object) {
      const reply = (await call(input)) as {
        structuredContent: { result?: unknown };
      };
      expect(JSON.stringify(reply)).not.toMatch(
        /connectionId|serviceAccountId|ownerUserId|lrk_|Bearer/,
      );
      return personalFontToolResult.parse(reply.structuredContent.result);
    }
    return { server, request, call, run };
  }
  onTestFinished(() => {
    shutdown.abort();
    fetch.mockRestore();
  });
  const client = await connect();
  async function documentSource() {
    const store = new RendererSourceStore(
      db,
      deps.storageRoot,
      DEFAULT_RESOURCE_LIMITS,
      deps.maxUserStorageBytes,
    );
    const path = "main.tex";
    const archive = await zipFiles(
      [
        {
          path,
          bytes: Buffer.from(String.raw`\documentclass{article}
\usepackage{fontspec}
\setmainfont{Test}
\begin{document}Font test\end{document}`),
        },
      ],
      store.zipLimits(),
    );
    const source = await store.storeReadySource("alice", archive, [path], {
      oneOffDownload: false,
    });
    return source.id;
  }
  async function render(fontIds: string[]) {
    const sourceId = await documentSource();
    const reply = (await client.request("tools/call", {
      name: "create_render_job",
      arguments: { sourceId, engine: "lualatex", outputs: ["pdf"], fontIds },
    })) as { structuredContent: { result: { job: { id: string } } } };
    expect(reply).toMatchObject({
      structuredContent: {
        success: true,
        result: { job: { status: "queued", fontIds } },
      },
    });
    const { id } = reply.structuredContent.result.job;
    expect(pinnedFontIds(db, id)).toEqual(fontIds);
    return renderFonts(db, deps.storageRoot, id);
  }
  function post(body: object, token = key.token, signal?: AbortSignal) {
    return internal.request("/internal/v1/fonts/preparation", {
      ...(signal && { signal }),
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  }
  return {
    ...fixture,
    ...client,
    key,
    issue,
    post,
    wire,
    connect,
    connections,
    actions,
    documentSource,
    render,
    shutdown,
    internalFetch: (request: Request) => internal.fetch(request),
  };
}
