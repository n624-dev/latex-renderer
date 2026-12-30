import { displayLocales } from "@latex-renderer/shared/locale";
import {
  rendererMcpScopes,
  rendererMcpToolPolicies,
} from "../packages/contracts/src/index.js";
import { createRemoteMcpHandler } from "../apps/remote-mcp/src/mcp.js";
import { RemoteRenderService } from "../packages/remote-mcp-core/src/index.js";
import {
  fontRpc,
  reviewFixture,
  checkFontCatalogue,
  toolName,
} from "./helpers/font-mcp.js";
import { randomUUID } from "node:crypto";
import { remoteSupply } from "./helpers/local-font-registration.js";
import { ledgerTime } from "./fixtures/font-review-ledger.js";
import { previewRemoteRegistration } from "../apps/remote-mcp/src/font-registration.js";
import { createFontPreparationViews } from "../packages/renderer-core/src/font-preparation-view.js";
import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";
import { readRemotePreparationCommit } from "@latex-renderer/database/font-handoff";
import {
  issueToken,
  scopes,
  userId,
  publicOrigin,
} from "./helpers/remote-font-grant.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import {
  beginRemoteFontPreparation,
  type RemoteFontOperation,
} from "../apps/remote-mcp/src/font-preparation-grant.js";
import { LocalRelayGrants } from "../apps/remote-mcp/src/relay-grants.js";

type Options = Parameters<typeof beginRemoteFontPreparation>[0];
type Route = Options["endpoint"]["kind"];
const sourceId = "source_" + "a".repeat(32);
const instanceId = "renderer";
function fixture(route: Route) {
  const root = mkdtempSync(join(tmpdir(), "remote-font-grant-"));
  const file = join(root, "renderer.db");
  const path = join(root, "grants.db");
  const db = new RendererDatabase(file);
  const peer = new RendererDatabase(file);
  const grants = new LocalRelayGrants(path);
  const otherGrants = new LocalRelayGrants(path);
  const grantWriter = new DatabaseSync(path);
  onTestFinished(() => {
    vi.restoreAllMocks();
    for (const connection of [db, peer, grants, otherGrants, grantWriter])
      connection.close();
    rmSync(root, { recursive: true, force: true });
  });

  db.migrate();
  db.raw.exec(
    "PRAGMA busy_timeout=0; CREATE TABLE test_commits(id INTEGER PRIMARY KEY)",
  );
  peer.raw.exec("PRAGMA busy_timeout=0");
  const now = Date.now();
  const timestamp = new Date(now).toISOString();
  for (const id of [userId, "bob"])
    db.users.insertInvitation({
      id,
      displayName: id,
      role: "user",
      createdBy: "test",
      timestamp,
    });
  db.sources.insertReserved({
    id: sourceId,
    ownerUserId: userId,
    size: 1,
    sha256: "a".repeat(64),
    storageKey: "input.zip",
    timestamp,
    expiresAt: new Date(now + 3600000).toISOString(),
  });
  db.sources.transition(sourceId, ["reserved"], "ready", timestamp, {
    paths_json: JSON.stringify(["main.tex"]),
  });
  const access = issueToken(db);
  const grantId =
    route === "agent" ? grants.create(userId, 1, scopes, now) : access.grantId;
  const relay = { instanceId, forwardedScopes: scopes };
  const oauth = { accessToken: access.token, clientId: access.clientId };
  const op: RemoteFontOperation = {
    userId,
    securityVersion: 1,
    connectionId: "connection",
    deadline: now + 60000,
    grantId,
    credential:
      route === "agent"
        ? { kind: route, approved: true, ...relay }
        : route === "https"
          ? { kind: route, ...relay, ...oauth }
          : { kind: route, ...oauth },
    target: { ownerUserId: userId, scope: "private", thirdParty: false },
    document: { kind: "source", sourceId },
  };
  const controller = new AbortController();
  const options: Options = {
    database: db,
    endpoint:
      route === "agent"
        ? { kind: route, grants, instanceId }
        : route === "https"
          ? { kind: route, publicOrigin, instanceId }
          : { kind: route, publicOrigin },
    signal: controller.signal,
    current: () => op,
    recordForTest: (database) =>
      database.raw.prepare("INSERT INTO test_commits DEFAULT VALUES").run()
        .changes === 1,
  };
  const begin = () => beginRemoteFontPreparation(options);
  const commits = () => peer.raw.prepare("SELECT id FROM test_commits").all();
  const revoke = () => {
    if (route === "agent")
      expect(otherGrants.revoke(grantId, userId)).toBe(true);
    else peer.remoteMcp.revokeFamily(grantId, timestamp);
  };
  function setScopes(value: string) {
    const update =
      route === "agent"
        ? grantWriter.prepare(
            "UPDATE local_relay_grants SET scopes_json=? WHERE id=?",
          )
        : peer.raw.prepare(
            "UPDATE remote_mcp_token_families SET scopes_json=? WHERE id=?",
          );
    expect(update.run(value, grantId).changes).toBe(1);
  }
  const denied = (commit: () => void, code: string) => {
    expect(commit).toThrow(expect.objectContaining({ code }));
    expect(begin).toThrow(expect.objectContaining({ code }));
    expect(commits()).toEqual([]);
  };
  return {
    root,
    db,
    peer,
    grants,
    grantWriter,
    otherGrants,
    timestamp,
    controller,
    op,
    access,
    options,
    begin,
    commits,
    revoke,
    setScopes,
    denied,
  };
}

for (const route of ["direct", "https", "agent"] as const) {
  describe("offline font preparation via " + route, () => {
    it("leaves both stores writable between checks and serializes the final check through COMMIT", () => {
      const f = fixture(route);
      const commit = f.begin();
      expect(f.commits()).toEqual([]);
      expect(f.db.raw.isTransaction).toBe(false);
      f.peer.raw.exec("BEGIN IMMEDIATE; ROLLBACK");
      f.grantWriter.exec("BEGIN IMMEDIATE; ROLLBACK");

      const exec = f.db.raw.exec.bind(f.db.raw);
      let raced = false;
      vi.spyOn(f.db.raw, "exec").mockImplementation((sql) => {
        if (sql === "COMMIT") {
          expect(f.db.raw.prepare("SELECT id FROM test_commits").get()).toEqual(
            { id: 1 },
          );
          expect(f.commits()).toEqual([]);
          expect(() =>
            f.peer.users.incrementSecurityVersion(userId, f.timestamp),
          ).toThrow(/locked/);
          expect(f.revoke).toThrow(/locked/);
          if (route === "agent")
            expect(() => f.grants.revoke(f.op.grantId)).toThrow(/busy/);
          raced = true;
        }
        exec(sql);
      });
      commit();
      expect(raced).toBe(true);
      expect(commit).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
      expect(f.commits()).toEqual([{ id: 1 }]);
      f.revoke();
    });

    it("rejects a user revocation committed by another connection during acquisition", () => {
      const f = fixture(route);
      const commit = f.begin();
      f.revoke();
      f.denied(
        commit,
        route === "agent" ? "INVALID_RELAY_GRANT" : "INVALID_TOKEN",
      );
    });

    it("rejects a disabled user independently of the security version", () => {
      const f = fixture(route);
      const commit = f.begin();
      f.peer.raw.exec("UPDATE users SET status='disabled' WHERE id='alice'");
      f.denied(commit, "INVALID_TOKEN");
    });

    it("rejects security version rotation with the user still active", () => {
      const f = fixture(route);
      const commit = f.begin();
      f.peer.users.incrementSecurityVersion(userId, f.timestamp);
      f.denied(commit, "INVALID_TOKEN");
    });

    it("reopens the source for its owner under the write lock", () => {
      const f = fixture(route);
      const record = vi.fn(f.options.recordForTest);
      f.options.recordForTest = record;
      const commit = f.begin();
      // Catch a check performed just before acquiring the Renderer writer.
      const exec = f.db.raw.exec.bind(f.db.raw);
      vi.spyOn(f.db.raw, "exec").mockImplementationOnce((sql) => {
        expect(sql).toBe("BEGIN IMMEDIATE");
        f.peer.raw.exec("UPDATE sources SET owner_user_id='bob'");
        exec(sql);
      });
      f.denied(commit, "FORBIDDEN");
      expect(record).not.toHaveBeenCalled();
    });

    it("denies changes to the private target", () => {
      const f = fixture(route);
      for (const change of [
        { ownerUserId: "bob" },
        { scope: "shared" as const },
        { thirdParty: true },
      ]) {
        const target = f.op.target;
        const commit = f.begin();
        f.op.target = { ...target, ...change };
        f.denied(commit, "FORBIDDEN");
        f.op.target = target;
      }
    });

    it("does not transfer the operation to another connection or accept an unknown owner", () => {
      const f = fixture(route);
      const commit = f.begin();
      f.op.connectionId = "reconnected";
      expect(commit).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
      let connected = true;
      f.options.current = () => (connected ? f.op : undefined);
      const next = f.begin();
      connected = false;
      f.denied(next, "FORBIDDEN");
    });

    it("requires the dedicated grant and both document operations at each check", () => {
      const f = fixture(route);
      for (const missing of scopes) {
        const commit = f.begin();
        f.setScopes(
          JSON.stringify(scopes.filter((scope) => scope !== missing)),
        );
        expect(commit).toThrow(new RegExp(missing));
        expect(f.begin).toThrow(
          expect.objectContaining({ code: "INSUFFICIENT_SCOPE" }),
        );
        f.setScopes(JSON.stringify(scopes));
      }
      const commit = f.begin();
      f.setScopes('["unknown"]');
      f.denied(commit, "FONT_UNAVAILABLE");
    });

    it("rejects elapsed credentials even when the operation deadline is live", () => {
      const f = fixture(route);
      const commit = f.begin();
      if (route === "agent")
        f.grantWriter
          .prepare("UPDATE local_relay_grants SET expires_at=?")
          .run(Date.now());
      else
        f.peer.raw
          .prepare(
            "UPDATE remote_mcp_tokens SET expires_at=? WHERE token_type='access'",
          )
          .run(f.timestamp);
      f.denied(
        commit,
        route === "agent" ? "INVALID_RELAY_GRANT" : "INVALID_TOKEN",
      );
    });

    it("rolls back the test record when the operation expires and consumes the attempt", () => {
      const f = fixture(route);
      const record = f.options.recordForTest;
      f.options.recordForTest = (db) => {
        const written = record(db);
        vi.spyOn(Date, "now").mockReturnValue(f.op.deadline);
        return written;
      };
      const commit = f.begin();
      f.denied(commit, "FORBIDDEN");
      vi.restoreAllMocks();
      expect(commit).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
      expect(f.commits()).toEqual([]);
    });

    it("fails closed when a writer already holds the Renderer lock", () => {
      const f = fixture(route);
      const commit = f.begin();
      f.peer.raw.exec("BEGIN IMMEDIATE");
      try {
        expect(commit).toThrow(
          expect.objectContaining({ code: "FONT_UNAVAILABLE" }),
        );
        f.grantWriter.exec("BEGIN IMMEDIATE; ROLLBACK");
      } finally {
        f.peer.raw.exec("ROLLBACK");
      }
      expect(f.commits()).toEqual([]);
    });
  });
}

for (const route of ["agent", "https"] as const) {
  it(route + " requires a live forwarded scope and matching instance", () => {
    const f = fixture(route);
    const credential = f.op.credential;
    if (credential.kind === "direct") throw new Error("Expected a relay");
    const commit = f.begin();
    credential.forwardedScopes = ["mcp:read", "mcp:render"];
    f.denied(commit, "INSUFFICIENT_SCOPE");
    credential.forwardedScopes = scopes;
    const next = f.begin();
    credential.instanceId = "another";
    f.denied(next, "INVALID_RELAY_GRANT");
  });
}

it("denies a pending Agent approval and a busy grant store even after a successful lookup", () => {
  const f = fixture("agent");
  const credential = f.op.credential;
  if (credential.kind !== "agent") throw new Error("Expected Agent");
  const commit = f.begin();
  credential.approved = false;
  f.denied(commit, "INVALID_RELAY_GRANT");
  credential.approved = true;
  const next = f.begin();
  expect(f.grants.lookup(f.op.grantId, Date.now())).toBeDefined();
  f.grantWriter.exec("BEGIN IMMEDIATE; DELETE FROM local_relay_grants");
  try {
    f.denied(next, "FONT_UNAVAILABLE");
  } finally {
    f.grantWriter.exec("ROLLBACK");
  }
});

it("requires the original OAuth token, client and family including the family deadline", () => {
  const f = fixture("https");
  const credential = f.op.credential;
  if (credential.kind !== "https") throw new Error("Expected HTTPS");
  const commit = f.begin();
  const replacement = issueToken(f.peer);
  credential.accessToken = replacement.token;
  credential.clientId = replacement.clientId;
  f.op.grantId = replacement.grantId;
  expect(commit).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
  const next = f.begin();
  f.peer.raw
    .prepare("UPDATE remote_mcp_token_families SET expires_at=? WHERE id=?")
    .run(f.timestamp, f.op.grantId);
  f.denied(next, "INVALID_TOKEN");
});

it("rejects a revoked access token even with a live family, and refuses legacy scope substitution", () => {
  const f = fixture("direct");
  const pending = f.begin();
  f.setScopes('["mcp"]');
  f.denied(pending, "INSUFFICIENT_SCOPE");
  f.setScopes(JSON.stringify(scopes));
  const commit = f.begin();
  f.peer.raw
    .prepare(
      "UPDATE remote_mcp_tokens SET revoked_at=? WHERE token_type='access'",
    )
    .run(f.timestamp);
  f.denied(commit, "INVALID_TOKEN");
});

it("denies an unreadable OAuth deadline even if it sorts after the current date", () => {
  const f = fixture("https");
  const commit = f.begin();
  f.peer.raw.exec("UPDATE remote_mcp_token_families SET expires_at='unknown'");
  f.denied(commit, "INVALID_TOKEN");
});

it("checks the grant owner and security version independently of the live user", () => {
  const f = fixture("agent");
  const commit = f.begin();
  f.grantWriter.exec("UPDATE local_relay_grants SET user_id='bob'");
  f.denied(commit, "INVALID_RELAY_GRANT");
  f.grantWriter.exec("UPDATE local_relay_grants SET user_id='alice'");
  const next = f.begin();
  f.grantWriter.exec("UPDATE local_relay_grants SET security_version=2");
  f.denied(next, "INVALID_RELAY_GRANT");
});

it("rechecks ownership of the saved project as well as its source", () => {
  const f = fixture("direct");
  const { timestamp } = f;
  f.db.projects.insert({
    id: "project",
    ownerUserId: userId,
    displayName: "Paper",
    timestamp,
  });
  f.db.projects.insertRevision({
    id: "revision",
    projectId: "project",
    sourceId,
    displayName: "Paper",
    originalFilename: "paper.zip",
    entrypoint: "main.tex",
    timestamp,
  });
  f.op.document = {
    kind: "revision",
    projectId: "project",
    revisionId: "revision",
  };
  const commit = f.begin();
  f.peer.raw.exec("UPDATE projects SET owner_user_id='bob'");
  f.denied(commit, "FORBIDDEN");
});

it("rolls back a receipt on late cancellation and suppresses unknown observation errors", () => {
  const f = fixture("agent");
  const record = f.options.recordForTest;
  f.options.recordForTest = (db) => {
    const written = record(db);
    f.controller.abort();
    return written;
  };
  expect(f.begin()).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
  f.options.current = () => {
    throw new Error("secret");
  };
  expect(f.begin).toThrow(/^Font preparation unavailable$/);
  expect(f.commits()).toEqual([]);
});

it("rejects a failed Renderer COMMIT and releases the outer grant lock", () => {
  const f = fixture("agent");
  const commit = f.begin();
  const exec = f.db.raw.exec.bind(f.db.raw);
  vi.spyOn(f.db.raw, "exec").mockImplementation((sql) => {
    if (sql === "COMMIT") throw new Error("interrupted");
    exec(sql);
  });
  expect(commit).toThrow(expect.objectContaining({ code: "FONT_UNAVAILABLE" }));
  expect(f.commits()).toEqual([]);
  f.revoke();
});

async function registration(route: Route, mismatch = false) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(ledgerTime);
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const f = fixture(route);
  const views = createFontPreparationViews({ capacity: 2 });
  onTestFinished(() => views.dispose());
  const operation = { operationId: "original" };
  const input = {
    sourceId,
    entrypoint: "main.tex",
    engine: "lualatex" as const,
    fontIds: [] as string[],
  };
  const settings = {
    ...f.options,
    views,
    storageRoot: f.root,
    sourceLimits: DEFAULT_RESOURCE_LIMITS,
    maxUserStorageBytes: 1024 ** 2,
    input,
  };
  const hooks: { inspected?: () => void } = {};
  const supply = remoteSupply(settings, mismatch, () => hooks.inspected?.());
  const session = await previewRemoteRegistration({
    ...settings,
    ...supply,
    ...operation,
    current: () => ({ ...f.op, ...operation }),
  });
  const rows = () =>
    f.peer.raw
      .prepare("SELECT state,scope,owner_user_id FROM font_versions")
      .all();
  const confirm = () => session.confirm(session.view);
  return { ...f, session, rows, confirm, hooks, input, operation };
}

describe.each(["direct", "https", "agent"] as const)(
  "offline %s confirmation",
  (route) => {
    it("keeps the grant locked through publication, recovers only the original result and spends the view once", async () => {
      const f = await registration(route);
      const { session, db, peer } = f;
      expect(f.rows()).toEqual([]);
      expect(session.read(session.binding)).toBeUndefined();
      const exec = db.raw.exec.bind(db.raw);
      let locked = false;
      vi.spyOn(db.raw, "exec").mockImplementation((sql) => {
        if (
          sql === "COMMIT" &&
          db.inWriteTransaction &&
          db.raw.prepare("SELECT 1 FROM font_preparation_commits").get()
        ) {
          expect(
            readRemotePreparationCommit(peer, session.binding),
          ).toBeUndefined();
          expect(f.revoke).toThrow(/locked/);
          locked = true;
        }
        exec(sql);
      });
      let dispatch: Record<string, unknown> | undefined;
      f.hooks.inspected = () => {
        dispatch = peer.raw
          .prepare("SELECT * FROM font_preparation_dispatches")
          .get();
      };
      const lost = f.confirm();
      expect(await f.confirm()).toBeUndefined();
      await lost;
      expect(locked).toBe(true);
      expect(dispatch?.session_binding).toMatch(/^[a-f0-9]{64}$/);
      expect(dispatch?.result_id).toBeTypeOf("string");
      expect(JSON.stringify(dispatch)).not.toContain(f.op.grantId);
      expect(peer.raw.prepare("SELECT * FROM web_sessions").all()).toEqual([]);
      expect(f.rows()).toEqual([
        { state: "ready", scope: "private", owner_user_id: userId },
      ]);
      session.cancel();
      expect(session.read(session.binding)?.state).toBe("committed");
      expect(
        session.read({ ...session.binding, operationId: "other" }),
      ).toBeUndefined();
      expect(
        readRemotePreparationCommit(peer, {
          ...session.binding,
          requestId: randomUUID(),
        }),
      ).toBeUndefined();
      vi.setSystemTime(session.binding.receiptExpiresAt);
      expect(session.read(session.binding)).toBeUndefined();
    });
    it.each([
      "cancel",
      "revoke",
      "operation",
      "selection",
      "scope",
      "expiry",
      "worker",
      "proof",
      "document",
    ])("blocks %s before commit", async (fault) => {
      const f = await registration(route, fault === "worker");
      let inspected = false;
      f.hooks.inspected = () => {
        inspected = true;
        if (fault === "document")
          f.peer.raw.prepare("UPDATE sources SET owner_user_id=?").run("bob");
        if (fault === "proof")
          f.peer.raw
            .prepare("UPDATE font_preparation_dispatches SET session_binding=?")
            .run("a".repeat(64));
        if (fault === "cancel") f.session.cancel();
        if (fault === "revoke") f.revoke();
        if (fault === "operation") f.operation.operationId = "other";
        if (fault === "selection")
          f.input.fontIds.push("font_" + "b".repeat(32));
        if (fault === "scope")
          f.setScopes(JSON.stringify(["mcp:read", "mcp:render"]));
        if (fault === "expiry") vi.setSystemTime(f.op.deadline);
      };
      const result = await f.confirm();
      expect(inspected).toBe(fault !== "worker");
      expect(result?.state).toBe(
        fault === "cancel" ? "cancelled-before-commit" : undefined,
      );
      expect(f.rows()).toEqual([
        { state: "staging", scope: "private", owner_user_id: userId },
      ]);
      expect(
        readRemotePreparationCommit(f.peer, f.session.binding),
      ).toBeUndefined();
      expect(await f.confirm()).toBeUndefined();
    });
    it("rejects a changed view before spending storage", async () => {
      const f = await registration(route);
      const { view } = f.session;
      expect(
        await f.session.confirm({
          ...view,
          details: { ...view.details, thirdPartyRender: true },
        }),
      ).toBeUndefined();
      expect(await f.confirm()).toBeUndefined();
      expect(f.rows()).toEqual([]);
    });
    it("rolls back a cancellation after provisional publication", async () => {
      const f = await registration(route);
      let raced = false;
      // The last live observation sees the provisional row on this writer.
      const get = f.db.users.get.bind(f.db.users);
      vi.spyOn(f.db.users, "get").mockImplementation((id) => {
        if (
          !raced &&
          f.db.inWriteTransaction &&
          f.db.raw.prepare("SELECT 1 FROM font_preparation_commits").get()
        ) {
          raced = true;
          f.session.cancel();
        }
        return get(id);
      });
      expect((await f.confirm())?.state).toBe("cancelled-before-commit");
      expect(raced).toBe(true);
      expect(f.rows()[0]?.state).toBe("staging");
      expect(
        readRemotePreparationCommit(f.peer, f.session.binding),
      ).toBeUndefined();
    });
  },
);

it("binds direct tools to the authenticated owner and spends only the separate decision", async () => {
  const f = await registration("direct");
  const review = reviewFixture();
  const mcp = createRemoteMcpHandler(
    new RemoteRenderService(f.db, f.root, "renderer:test", publicOrigin),
    "test",
    () => "ja",
    {
      review,
      preview: () => Promise.resolve(f.session),
      resolve: () => f.session,
    },
  );
  const authInfo = {
    token: f.access.token,
    clientId: f.access.clientId,
    resource: new URL("/mcp", publicOrigin),
    extra: { userId },
    scopes: [...scopes] as string[],
  };
  const call = (args?: object, name?: string) =>
    fontRpc(
      (req) => mcp.fetch(req, { authInfo }),
      publicOrigin,
      authInfo.token,
      args,
      name,
    );
  checkFontCatalogue(await call());
  expect(JSON.stringify(await call({}, "get_renderer_capabilities"))).toContain(
    toolName,
  );
  const { reference, digest } = f.session.view;
  const confirm = { action: "confirm", reference, digest };
  const result = { action: "result", reference, digest };
  expect(
    (await call({ action: "preview", input: f.input })).structuredContent
      ?.result,
  ).toEqual(f.session.view);
  await call(confirm);
  expect(f.rows()).toEqual([]);
  review.approve(f.session.view);
  await call({ ...confirm, digest: "0".repeat(64) });
  expect(f.rows()).toEqual([]);
  await call(confirm);
  await call(confirm);
  expect(f.rows()).toHaveLength(1);
  expect((await call(result)).structuredContent?.result).toEqual({
    status: "committed",
  });
  authInfo.extra.userId = "bob";
  expect((await call(result)).structuredContent?.result).toEqual({
    status: "unknown",
  });
  authInfo.extra.userId = userId;
  authInfo.scopes = ["mcp"];
  expect(JSON.stringify(await call())).not.toContain(toolName);
  expect(
    JSON.stringify(await call({}, "get_renderer_capabilities")),
  ).not.toContain(toolName);
  expect(await call(result)).toMatchObject({
    isError: true,
    _meta: {
      "mcp/www_authenticate": [expect.stringContaining("mcp:fonts:prepare")],
    },
  });
});

it.each(displayLocales)(
  "checks the full injected direct Remote catalogue in %s",
  async (locale) => {
    vi.stubEnv("REMOTE_MCP_FILE_ORIGINS", "https://files.example.test");
    vi.stubEnv("REMOTE_MCP_ATTACHMENT_VERIFICATION_USER", userId);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const f = fixture("direct");
    const access = issueToken(f.db, rendererMcpScopes);
    expect(f.db.users.setDisplayLocale(userId, locale)).toBe(true);
    const handler = createRemoteMcpHandler(
      new RemoteRenderService(f.db, f.root, "renderer:test", publicOrigin),
      "test",
      (id) => f.db.users.displayLocale(id) ?? "en",
      {
        review: reviewFixture(),
        preview: () =>
          Promise.reject(new Error("Unexpected preview during listing")),
        resolve: () => undefined,
      },
    );
    const authInfo = {
      token: access.token,
      clientId: access.clientId,
      resource: new URL("/mcp", publicOrigin),
      extra: { userId: access.userId },
      scopes: [...access.scopes],
    };
    const listing = await fontRpc(
      (request) => handler.fetch(request, { authInfo }),
      publicOrigin,
      access.token,
    );
    checkFontCatalogue(listing, {
      locale,
      existing: Object.keys(rendererMcpToolPolicies),
    });
  },
);
