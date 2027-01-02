import { missingLocalFontPreparationScopes } from "../apps/internal-api/src/local-font-preparation.js";
import {
  reviewFixture,
  toolName,
  checkFontCatalogue,
} from "./helpers/font-mcp.js";
import { start as startReader } from "./helpers/font-load-reader.js";
import { localRegistration } from "./helpers/local-font-registration.js";
import { releaseTime } from "./fixtures/font-release.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, onTestFinished, vi } from "vitest";
import { ApiKeyService } from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import {
  DEFAULT_RESOURCE_LIMITS,
  nowIso,
  sha256Hex,
} from "@latex-renderer/shared";
import { TicketService } from "@latex-renderer/ticket";
import { createInternalApp } from "../apps/internal-api/src/app.js";
import { mountOfflineLocalFonts } from "../apps/internal-api/src/local-font-transport.js";
import { attachOfflineLocalFonts } from "../apps/mcp-server/src/local-font-transport.js";
import { createLatexRendererMcpServer } from "../apps/mcp-server/src/server.js";
import { RendererClient } from "../packages/api-client/src/index.js";
import {
  fontPreparationViewSchema,
  localFontRequest,
  type FontPreparationView,
} from "../packages/contracts/src/font-preparation.js";
import { localFontPreparationScopes } from "../packages/contracts/src/index.js";
import { displayLocales } from "@latex-renderer/shared/locale";
import {
  rendererApiAuthoringRoutes,
  savedRevisionFileTools,
} from "../packages/contracts/src/renderer-mcp-definitions.js";
import {
  MCP_TOOL_NAMES,
  createMcpOperations,
} from "../packages/mcp-core/src/index.js";
import { defined } from "./helpers/assert-defined.js";
import { reviewedSnapshot } from "./helpers/font-preparation-view.js";
import { connectLocalMcp } from "./helpers/local-mcp.js";

const input = {
  sourceId: "source_" + "a".repeat(32),
  entrypoint: "main.tex",
  engine: "lualatex" as const,
  fontIds: [],
};
const signal = () => new AbortController().signal;
const lookup = ({ reference, digest }: FontPreparationView) => ({
  reference,
  digest,
});
const attempted = { status: "attempted", publication: "unpublished" };

function fixture(
  mode: "inspection" | "registration" | "worker mismatch" = "inspection",
  preciseExpiry = false,
) {
  if (mode === "inspection") vi.useFakeTimers();
  else {
    // Freeze both clock sources for the exact 15 s boundary. Real timers still run.
    vi.useFakeTimers({
      toFake: preciseExpiry ? ["Date", "performance"] : ["Date"],
    });
    vi.setSystemTime(releaseTime);
  }
  const logs = vi.spyOn(console, "error").mockImplementation(() => {});
  const root = mkdtempSync(join(tmpdir(), "font-transport-"));
  const path = join(root, "renderer.db");
  const database = new RendererDatabase(path);
  database.migrate();
  const reader = new RendererDatabase(path, { readonly: true });
  const peppers = new Map([["v1", Buffer.alloc(32, 7)]]);
  const apiKeys = new ApiKeyService(database, peppers, "v1");
  const timestamp = nowIso();
  const userId = "alice";
  const serviceAccountId = "local";
  database.users.insertInvitation({
    id: userId,
    displayName: userId,
    role: "owner",
    createdBy: "test",
    timestamp,
  });
  database.serviceAccounts.insert({
    id: serviceAccountId,
    name: "local",
    ownerUserId: userId,
    clientType: "mcp",
    timestamp,
  });
  function issue(legacy = false) {
    const key = apiKeys.create("render");
    database.apiKeys.insert({
      ...key,
      serviceAccountId,
      scopes: legacy
        ? localFontPreparationScopes.slice(1)
        : [...localFontPreparationScopes],
      name: key.id,
      createdAt: timestamp,
      createdBy: "test",
    });
    return key;
  }
  const key = issue();
  database.sources.insertReserved({
    id: input.sourceId,
    ownerUserId: userId,
    size: 1,
    sha256: sha256Hex("x"),
    storageKey: "source.zip",
    timestamp,
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
  });
  database.sources.transition(
    input.sourceId,
    ["reserved"],
    "ready",
    timestamp,
    { paths_json: JSON.stringify(["main.tex"]) },
  );
  const settings = {
    database,
    peppers,
    activePepperId: "v1",
    storageRoot: root,
    sourceLimits: DEFAULT_RESOURCE_LIMITS,
    maxUserStorageBytes: 1024 ** 2,
  };
  const product = () =>
    createInternalApp({
      ...settings,
      apiKeys,
      tickets: new TicketService(
        database,
        "latex-renderer",
        "latex-render",
        { kid: "v1", secret: Buffer.alloc(32, 6) },
        [],
      ),
      rendererPublicUrl: "https://renderer.invalid",
      rendererVersion: "test",
      maxOutputBytes: 1024,
      maxQueueLength: 10,
    });
  const state: {
    deadline: number;
    lose: string;
    receipt?: unknown;
    substitute: boolean;
  } = { deadline: Date.now() + 60000, lose: "", substitute: false };
  const claim = vi.fn(() => true);
  const attempt = vi.fn<(plan: unknown, signal: AbortSignal) => Promise<void>>(
    () => Promise.resolve(),
  );
  const readReceipt = vi.fn(() => state.receipt);
  const locks: boolean[] = [];
  // Keep the offline fixture behind the same middleware without shadowing
  // the production handler registered by createInternalApp.
  const offlinePath = "/internal/v1/fonts/preparation/offline";
  function start() {
    const app = product();
    const registry = mountOfflineLocalFonts(
      app,
      settings,
      mode !== "inspection"
        ? localRegistration(settings, reader, mode === "worker mismatch")
        : {
            capacity: 4,
            reader,
            readReceipt,
            open(_, preparationId, actor) {
              const snapshot = reviewedSnapshot(actor).state;
              snapshot.thirdParty = false;
              snapshot.scopes = new Set(localFontPreparationScopes);
              return {
                claim,
                attempt,
                current() {
                  locks.push(database.inWriteTransaction);
                  return {
                    preparationId: state.substitute
                      ? "different"
                      : preparationId,
                    snapshot: { ...snapshot, deadline: state.deadline },
                  };
                },
              };
            },
          },
      offlinePath,
    );
    return { app, ...registry };
  }
  let api = start();
  const calls: ReturnType<typeof localFontRequest.parse>[] = [];
  const clients: ReturnType<typeof attachOfflineLocalFonts>[] = [];
  function client(token = key.token) {
    const server = createLatexRendererMcpServer(createMcpOperations(), "1.0.0");
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const post = RendererClient.offlineFontPreparation(
      token,
      async (url, init) => {
        if (typeof init.body !== "string") throw new TypeError();
        const body = localFontRequest.parse(JSON.parse(init.body));
        calls.push(body);
        expect(url.pathname).toBe("/api/v1/fonts/preparation");
        expect(init.redirect).toBe("error");
        const response = await api.app.request(offlinePath, init);
        if (state.lose === body.action) {
          await response.text();
          throw new Error("Reply lost");
        }
        return response;
      },
    );
    const local = attachOfflineLocalFonts(server, post, stdin, stdout);
    clients.push(local);
    const display = vi.fn<(view: FontPreparationView) => Promise<void>>(() =>
      Promise.resolve(),
    );
    const preview = async (request = signal()) =>
      fontPreparationViewSchema.parse(
        await local.preview(input, request, display),
      );
    return { ...local, server, stdin, stdout, post, preview, display, local };
  }
  onTestFinished(async () => {
    await Promise.all(clients.map((c) => c.close()));
    api.dispose();
    reader.close();
    database.close();
    rmSync(root, { recursive: true, force: true });
    logs.mockRestore();
    vi.useRealTimers();
  });
  function commit(view: FontPreparationView) {
    const { userSecurityVersion, serviceAccountSecurityVersion } =
      apiKeys.authenticate(key.token, undefined, { recordUsage: false });
    state.receipt = {
      referenceHash: sha256Hex(view.reference),
      digest: view.digest,
      ownerUserId: userId,
      serviceAccountId,
      apiKeyId: key.id,
      userSecurityVersion,
      serviceAccountSecurityVersion,
      scope: "private",
      thirdParty: false,
      state: "committed",
      readableUntil: Date.now() + 60000,
    };
  }
  return {
    database,
    reader,
    apiKeys,
    client,
    key,
    issue,
    product,
    state,
    commit,
    calls,
    claim,
    attempt,
    readReceipt,
    locks,
    logs,
    revoke: () => database.apiKeys.revoke(key.id, nowIso()),
    restart() {
      api.dispose();
      api = start();
    },
    proof(view: FontPreparationView) {
      const call = defined(
        calls.find(
          (c) => c.action === "delivered" && c.reference === view.reference,
        ),
      );
      if (call.action !== "delivered") throw new Error();
      return { connectionId: call.connectionId, ...lookup(view) };
    },
  };
}

it("delivers only the reviewed view and renews through the final write check", async () => {
  const f = fixture(),
    c = f.client();
  const request = new AbortController();
  const view = await c.preview(request.signal);
  request.abort();
  expect(c.display).toHaveBeenCalledWith(view);
  expect(JSON.stringify(view)).not.toMatch(
    /connectionId|preparationId|Bearer|lrk_|internal-item|input.tex|alice/,
  );
  expect(f.claim).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(4999);
  expect(f.calls.map((c) => c.action)).toEqual([
    "connect",
    "preview",
    "delivered",
  ]);
  await vi.advanceTimersByTimeAsync(1);
  const renewal = defined(f.calls.at(-1));
  expect(renewal).toMatchObject({ action: "renew", sequence: 1 });
  await expect(c.post(renewal)).rejects.toThrow();
  f.attempt.mockImplementationOnce(
    () => new Promise<void>((resolve) => setTimeout(resolve, 16000)),
  );
  const done = c.confirm(view, signal());
  await vi.advanceTimersByTimeAsync(16000);
  expect(await done).toEqual(attempted);
  expect(
    f.calls.filter((c) => c.action === "renew").map((c) => c.sequence),
  ).toEqual([1, 1, 2, 3, 4]);
  expect(f.locks.filter(Boolean).length).toBeGreaterThanOrEqual(2);
  expect(await c.result(lookup(view))).toBe("unknown");
  await expect(
    c.post({ action: "confirm", ...f.proof(view), view }),
  ).rejects.toThrow();
  expect(f.attempt).toHaveBeenCalledOnce();
  expect(JSON.stringify(f.logs.mock.calls)).not.toContain(view.reference);
  expect(JSON.stringify(f.logs.mock.calls)).not.toContain(f.key.token);
});

it("isolates cancellations, malformed acceptance and foreign connections", async () => {
  const f = fixture(),
    c = f.client(),
    other = f.client();
  const a = await c.preview(),
    b = await c.preview(),
    d = await other.preview();
  await expect(
    other.post({
      ...f.proof(a),
      action: "cancel",
      connectionId: f.proof(d).connectionId,
    }),
  ).rejects.toThrow();
  expect(await c.cancel(a)).toBe(true);
  await expect(
    c.post({ ...f.proof(a), action: "confirm", view: a }),
  ).rejects.toThrow();
  expect(
    await c.post({ ...f.proof(b), action: "confirm", view: d }),
  ).toMatchObject({ status: "stopped" });
  await expect(
    c.post({ ...f.proof(b), action: "confirm", view: b }),
  ).rejects.toThrow();
  expect(await other.confirm(d, signal())).toEqual(attempted);
  expect(f.claim).toHaveBeenCalledOnce();
});

it.each(["end", "error", "server"] as const)(
  "disconnects on stdio %s during confirmation",
  async (event) => {
    const f = fixture(),
      c = f.client();
    await connectLocalMcp(c.server);
    const a = await c.preview(),
      b = await c.preview();
    let aborted = false;
    f.attempt.mockImplementationOnce(
      (_, stop) =>
        new Promise<void>((resolve) => {
          stop.addEventListener(
            "abort",
            () => {
              aborted = true;
              resolve();
            },
            { once: true },
          );
        }),
    );
    const done = c.confirm(a, signal());
    await vi.advanceTimersByTimeAsync(1);
    expect(f.attempt).toHaveBeenCalledOnce();
    if (event === "server") await c.server.close();
    else if (event === "end") c.stdin.emit("end");
    else c.stdout.emit("error", new Error());
    await vi.advanceTimersByTimeAsync(1);
    expect(f.calls.filter((c) => c.action === "disconnect")).toHaveLength(1);
    expect(aborted).toBe(true);
    expect(await done).toMatchObject({ status: "unknown" });
    await expect(
      c.post({ ...f.proof(b), action: "confirm", view: b }),
    ).rejects.toThrow();
  },
);

it.each(["revoked", "restart", "substituted", "expired", "deadline"] as const)(
  "cannot resume a %s operation",
  async (reason) => {
    const f = fixture(),
      c = f.client();
    if (reason === "deadline") f.state.deadline = Date.now() + 11000;
    const a = await c.preview();
    if (reason === "revoked") f.revoke();
    if (reason === "restart") f.restart();
    if (reason === "substituted") f.state.substitute = true;
    if (reason === "expired") vi.setSystemTime(Date.now() + 15000);
    else
      await vi.advanceTimersByTimeAsync(reason === "deadline" ? 11000 : 5000);
    await expect(
      c.post({ ...f.proof(a), action: "renew", sequence: 3 }),
    ).rejects.toThrow();
    expect(await c.confirm(a, signal())).not.toEqual(attempted);
    expect(f.claim).not.toHaveBeenCalled();
  },
);

it("keeps lost replies unknown and allows only original-key read-only evidence after restart", async () => {
  const f = fixture(),
    c = f.client();
  const a = await c.preview();
  f.state.lose = "confirm";
  expect(await c.confirm(a, signal())).toMatchObject({ status: "unknown" });
  expect(f.locks.filter(Boolean).length).toBeGreaterThanOrEqual(2);
  expect(await c.result(lookup(a))).toBe("unknown");
  f.commit(a);
  await c.close();
  f.restart();
  const next = f.client();
  expect(await next.result(lookup(a))).toBe("committed");
  expect(await next.result({ ...lookup(a), digest: sha256Hex("other") })).toBe(
    "unknown",
  );
  expect(await f.client(f.issue().token).result(lookup(a))).toBe("unknown");
  f.state.lose = "result";
  expect(await next.result(lookup(a))).toBe("unknown");
  f.state.lose = "";
  f.revoke();
  expect(await next.result(lookup(a))).toBe("unknown");
  expect(f.calls.filter((c) => c.action === "connect")).toHaveLength(1);
  expect(f.attempt).toHaveBeenCalledOnce();
});

it("keeps legacy clients unchanged and checks their grant on the installed route", async () => {
  const f = fixture();
  const legacy = f.client(f.issue(true).token);
  const request = await connectLocalMcp(legacy.server);
  const list = await request("tools/list", {});
  const original = createLatexRendererMcpServer(createMcpOperations(), "1.0.0");
  const old = await connectLocalMcp(original);
  expect(list).toEqual(await old("tools/list", {}));
  await original.close();
  expect(f.calls).toEqual([]);
  const response = await f.product().request("/internal/v1/fonts/preparation", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + f.issue(true).token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "connect" }),
  });
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({
    error: {
      code: "INSUFFICIENT_SCOPE",
      details: { missingScopes: ["render:fonts:prepare"] },
    },
  });
  await expect(legacy.preview()).rejects.toMatchObject({
    code: "INSUFFICIENT_SCOPE",
  });
  expect(f.claim).not.toHaveBeenCalled();
  await legacy.server.close();
});

it("removes an undelivered view without affecting another preview", async () => {
  const f = fixture(),
    c = f.client();
  const other = await c.preview();
  const failed = await c.local.preview(input, signal(), () =>
    Promise.reject(new Error()),
  );
  expect(failed).toEqual({ status: "stopped", reason: "cancelled" });
  expect(f.calls.filter((call) => call.action === "delivered")).toHaveLength(1);
  expect(f.calls.filter((call) => call.action === "cancel")).toHaveLength(1);
  expect(await c.confirm(other, signal())).toEqual(attempted);
});

it("rejects edited details and consumes the same reference even on failed authentication", async () => {
  const f = fixture(),
    c = f.client();
  const a = await c.preview(),
    b = await c.preview();
  const altered = structuredClone(a);
  altered.details.chargedBytes++;
  expect(await c.confirm(altered, signal())).toMatchObject({
    status: "stopped",
  });
  await expect(
    c.post({ ...f.proof(a), action: "confirm", view: a }),
  ).rejects.toThrow();
  const other = f.client(f.issue().token);
  expect(
    await other.post({ ...f.proof(b), action: "confirm", view: b }),
  ).toMatchObject({ status: "stopped" });
  await expect(
    c.post({ ...f.proof(b), action: "confirm", view: b }),
  ).rejects.toThrow();
  expect(f.claim).not.toHaveBeenCalled();
});

it.each([
  "commit",
  "lost reply",
  "cancel",
  "disconnect",
  "scope",
  "document",
  "expiry",
  "worker mismatch",
])(
  "binds Local confirmation to the issuing SQLite transaction (%s)",
  async (fault) => {
    const f = fixture(
      fault === "worker mismatch" ? fault : "registration",
      fault === "expiry",
    );
    const c = f.client();
    const view = await c.preview();
    const proof = f.proof(view);
    const other = f.client(f.issue().token);
    const request = new AbortController();
    const commits = () =>
      f.reader.raw
        .prepare("SELECT reference_hash FROM font_preparation_commits")
        .all();
    const rows = () =>
      f.reader.raw
        .prepare("SELECT state,scope,owner_user_id FROM font_versions")
        .all();
    expect(await c.result(lookup(view))).toBe("unknown");
    expect(rows()).toEqual([]);
    let finalWrites = 0;
    if (fault === "lost reply") f.state.lose = "confirm";
    if (fault === "commit") {
      vi.setSystemTime(releaseTime + 5000);
      expect(await c.post({ ...proof, action: "renew", sequence: 1 })).toBe(
        true,
      );
      vi.setSystemTime(releaseTime + 15000);
    }
    // Dispatch starts later than the Local lifetime. Expire only the latter
    // while its timer is still queued and SQLite has already promoted the row.
    if (fault === "expiry") vi.setSystemTime(releaseTime + 4000);
    f.database.raw.function("at_commit", () => {
      finalWrites++;
      if (fault === "cancel") request.abort();
      if (fault === "disconnect") c.stdin.emit("end");
      if (fault === "expiry") vi.setSystemTime(releaseTime + 15000);
      return 0;
    });
    f.database.raw
      .exec(`CREATE TEMP TRIGGER at_commit AFTER DELETE ON font_preparation_dispatches
      WHEN EXISTS (SELECT 1 FROM font_preparation_commits)
      BEGIN
        ${fault === "scope" ? "UPDATE api_keys SET scopes_json='[]';" : ""}
        ${fault === "document" ? "UPDATE sources SET paths_json='[]';" : ""}
        SELECT at_commit();
      END`);
    const result = await c.confirm(view, request.signal);
    expect(finalWrites).toBe(fault === "worker mismatch" ? 0 : 1);
    expect(startReader).toHaveBeenCalledTimes(
      fault === "worker mismatch" ? 0 : 1,
    );
    const success = fault === "commit" || fault === "lost reply";
    if (fault === "commit") expect(result).toEqual(attempted);
    else expect(result.status).toBe("unknown");
    expect(commits()).toEqual(
      success ? [{ reference_hash: sha256Hex(view.reference) }] : [],
    );
    expect(rows()).toEqual([
      {
        state: success ? "ready" : "staging",
        scope: "private",
        owner_user_id: "alice",
      },
    ]);
    expect(
      f.reader.raw
        .prepare("SELECT state FROM font_preparation_approvals")
        .all(),
    ).toEqual(
      fault === "worker mismatch"
        ? []
        : [{ state: success ? "consumed" : "revoked" }],
    );
    expect(
      f.reader.raw.prepare("SELECT 1 FROM font_preparation_dispatches").all(),
    ).toEqual([]);
    expect(await c.confirm(view, signal())).toMatchObject({
      status: "stopped",
    });
    await expect(
      c.post({ ...proof, action: "confirm", view }),
    ).rejects.toThrow();
    await c.close();
    f.state.lose = "";
    const next = f.client();
    expect(await next.result(lookup(view))).toBe(
      success ? "committed" : "unknown",
    );
    expect(
      await next.result({ ...lookup(view), digest: sha256Hex("other") }),
    ).toBe("unknown");
    expect(await other.result(lookup(view))).toBe("unknown");
    if (success) {
      vi.setSystemTime(releaseTime + 60000);
      expect(await next.result(lookup(view))).toBe("committed");
      vi.setSystemTime(releaseTime + 120000);
      expect(await next.result(lookup(view))).toBe("unknown");
    }
    expect(commits()).toHaveLength(success ? 1 : 0);
  },
);

it("gates the Local tool on the live render key and a separate decision for each displayed view", async () => {
  const f = fixture();
  const c = f.client();
  const review = reviewFixture();
  const operations = createMcpOperations();
  operations.runAuthoringOperation = () =>
    Promise.resolve({
      capabilities: {
        rendererVersion: "test",
        serverVersion: "test",
        guideVersion: "test",
        contractVersion: 2,
        attachmentImport: false,
        runtimeDigest: null,
        engineVerification: "unknown",
        maxInlineArtifactBytes: 1024,
        texliveVersion: "2026",
        engines: ["lualatex"],
        outputs: ["pdf"],
        shellEscape: false,
        networkAccess: false,
        maxCompileSeconds: 300,
        maxPdfPages: 100,
        sourceLimits: {
          inlineBytes: 1,
          directBytes: 1,
          directFiles: 1,
          directFileBytes: 1,
          uploadBytes: 1,
          files: 1,
          fileBytes: 1,
          chunkBytes: 1,
        },
        connection: {
          operations: ["get_renderer_capabilities", toolName],
          deliveryModes: ["local_file"],
          previewLimits: { maxDpi: 300 },
        },
      },
    });
  const server = createLatexRendererMcpServer(operations, "test", {
    post: c.post,
    stdin: c.stdin,
    stdout: c.stdout,
    review,
    missingScopes: () =>
      missingLocalFontPreparationScopes(
        f.apiKeys.authenticate(f.key.token, undefined, { recordUsage: false }),
      ),
  });
  onTestFinished(() => server.close());
  const request = await connectLocalMcp(server);
  const call = (args: object) =>
    request("tools/call", { name: toolName, arguments: args });
  checkFontCatalogue(await request("tools/list", {}));
  const capabilities = () =>
    request("tools/call", { name: "get_renderer_capabilities", arguments: {} });
  expect(await capabilities()).toHaveProperty(
    "structuredContent.result.capabilities.connection.operations",
    ["get_authoring_guide", "get_renderer_capabilities", toolName],
  );
  const preview = async () =>
    fontPreparationViewSchema.parse(
      (
        (await call({ action: "preview", input })) as {
          structuredContent: { result: unknown };
        }
      ).structuredContent.result,
    );
  const a = await preview(),
    b = await preview();
  const confirm = { action: "confirm", ...lookup(a) };
  await call({ ...confirm, approved: true });
  await call(confirm);
  expect(f.claim).not.toHaveBeenCalled();
  review.approve(a);
  await call({ action: "cancel", ...lookup(b) });
  await call({ action: "confirm", ...lookup(b) });
  await Promise.all([call(confirm), call(confirm)]);
  expect(f.attempt).toHaveBeenCalledTimes(1);
  expect(await call({ action: "result", ...lookup(a) })).toMatchObject({
    structuredContent: { result: { status: "unknown" } },
  });
  f.commit(a);
  expect(await call({ action: "result", ...lookup(a) })).toMatchObject({
    structuredContent: { result: { status: "committed" } },
  });
  f.revoke();
  expect(JSON.stringify(await request("tools/list", {}))).not.toContain(
    toolName,
  );
  expect(await capabilities()).toHaveProperty(
    "structuredContent.result.capabilities.connection.operations",
    ["get_authoring_guide", "get_renderer_capabilities"],
  );
  expect(await call(confirm)).toMatchObject({
    isError: true,
    structuredContent: {
      error: {
        code: "INSUFFICIENT_SCOPE",
        message: expect.stringContaining("render:fonts:prepare") as unknown,
      },
    },
  });
});

it.each(displayLocales)(
  "checks the full injected Local catalogue in %s",
  async (locale) => {
    // The Local server reads the terminal language when its module loads.
    vi.resetModules();
    vi.stubEnv("LC_ALL", locale);
    vi.stubEnv("LANGUAGE", "");
    try {
      const { createLatexRendererMcpServer: createServer } =
        await import("../apps/mcp-server/src/server.js");
      const f = fixture();
      const { post, stdin, stdout } = f.client();
      const server = createServer(createMcpOperations(), "test", {
        post,
        stdin,
        stdout,
        review: reviewFixture(),
        missingScopes: () =>
          missingLocalFontPreparationScopes(
            f.apiKeys.authenticate(f.key.token, undefined, {
              recordUsage: false,
            }),
          ),
      });
      try {
        const request = await connectLocalMcp(server);
        checkFontCatalogue(await request("tools/list", {}), {
          locale,
          existing: [
            ...MCP_TOOL_NAMES,
            ...Object.keys(savedRevisionFileTools),
            ...Object.keys(rendererApiAuthoringRoutes),
            "get_authoring_guide",
          ],
        });
        expect(f.calls).toEqual([]);
      } finally {
        await server.close();
      }
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  },
);
