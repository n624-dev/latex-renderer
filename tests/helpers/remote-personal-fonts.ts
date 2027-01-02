import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished } from "vitest";
import {
  rendererRelayAgentOperationPath,
  rendererRelayAgentRevokePath,
  rendererRelayOperationPath,
  rendererRelayRevokePath,
  rendererRelayVersion,
} from "../../packages/contracts/src/renderer-relay.js";
import { personalFontToolResult } from "../../packages/contracts/src/personal-font-tool.js";
import { RemoteOAuthService } from "../../packages/remote-mcp-core/src/index.js";
import { parseMcpEventStream } from "../../apps/public-mcp-gateway/src/https-json.js";
import { createRemoteMcpApp } from "../../apps/remote-mcp/src/app.js";
import { createRemoteMcpRuntime } from "../../apps/remote-mcp/src/runtime.js";
import { createLocalRelay } from "../../apps/remote-mcp/src/relay-agent.js";
import { LocalRelayGrants } from "../../apps/remote-mcp/src/relay-grants.js";
import { defined } from "./assert-defined.js";
import { transferFixture } from "./font-transfer.js";
import { fontRpc, toolName } from "./font-mcp.js";
import {
  issueToken,
  scopes,
  publicOrigin,
  userId,
} from "./remote-font-grant.js";

export const remoteFontRoutes = ["direct", "https", "agent"] as const;
type Route = (typeof remoteFontRoutes)[number];
export const fontSearch = {
  action: "search",
  source: "github-releases",
  query: "Example/Demo",
};

export async function remoteFontFixture(route: Route) {
  const f = await transferFixture();
  const { db, deps } = f;
  const oauth = new RemoteOAuthService(db, publicOrigin, publicOrigin + "/mcp");
  const path = join(f.config.storageRoot, "grants.sqlite");
  const grants = new LocalRelayGrants(path);
  const other = new DatabaseSync(path);
  const agent = route === "agent";
  const instanceId = "instance_" + "a".repeat(32);
  const secret = "test";
  const start = () => {
    const runtime = createRemoteMcpRuntime({
      ...deps,
      publicOrigin,
      storageRoot: f.config.storageRoot,
      rendererVersion: f.config.image,
      artifactRetentionHours: 24,
      maxOutputBytes: 1024 * 1024,
    });
    const dependencies = { ...runtime, browserAuth: deps.browserAuth };
    const local = createLocalRelay(dependencies, {
      instanceId,
      grants,
      secret,
      agentOrigin: "http://127.0.0.1:3105",
    });
    const app = createRemoteMcpApp({
      ...dependencies,
      oauth,
      localRelay: local.handle,
      relayIdentity: {
        instance: { id: instanceId, publicKey: "key" },
        proof() {
          throw new Error("Unexpected identity proof");
        },
      },
    });
    return { app, fonts: runtime.personalFonts };
  };
  let server = start();
  onTestFinished(() => {
    server.fonts.dispose();
    grants.close();
    other.close();
  });
  function connect(granted: Parameters<typeof issueToken>[1] = scopes) {
    const access = issueToken(db, granted);
    const grant = agent
      ? grants.create(
          userId,
          defined(db.users.get(userId)).security_version,
          granted,
          Date.now(),
        )
      : access.grantId;
    return { grant, token: access.token };
  }
  const connection = connect();
  const abort = new AbortController();
  const host = new URL(publicOrigin).host;
  const wire: { lose: boolean; lost?: unknown } = { lose: false };
  async function receive(response: Response) {
    // Direct MCP can deliver SSE headers before the Worker finishes. Drop
    // the completed reply at the same boundary as a relayed JSON reply.
    const body = await response.arrayBuffer();
    if (wire.lose) {
      wire.lose = false;
      const text = new TextDecoder().decode(body);
      wire.lost = response.headers
        .get("Content-Type")
        ?.startsWith("text/event-stream")
        ? parseMcpEventStream(text)
        : (JSON.parse(text) as unknown);
      throw new Error("Reply lost");
    }
    return new Response(body, response);
  }
  const relay = async (
    args: object,
    name = toolName,
    changes: object = {},
    caller = connection,
    revoke = false,
  ) => {
    const path = agent
      ? revoke
        ? rendererRelayAgentRevokePath
        : rendererRelayAgentOperationPath
      : revoke
        ? rendererRelayRevokePath
        : rendererRelayOperationPath;
    return receive(
      await server.app.request(path, {
        method: "POST",
        headers: {
          Host: agent ? "127.0.0.1:3104" : host,
          Authorization: "Bearer " + (agent ? secret : caller.token),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          revoke
            ? { grant: caller.grant }
            : {
                version: rendererRelayVersion,
                instanceId,
                grant: caller.grant,
                scopes,
                operation: { method: "tools/call", name, arguments: args },
                ...(name === toolName && {
                  fontRpcId: randomUUID(),
                  fontDeadline: Date.now() + 30_000,
                }),
                ...changes,
              },
        ),
        signal: abort.signal,
      }),
    );
  };
  function direct(args?: object, name = toolName, caller = connection) {
    return fontRpc(
      async (req) => {
        req.headers.set("Host", host);
        return receive(
          await server.app.fetch(new Request(req, { signal: abort.signal })),
        );
      },
      publicOrigin,
      caller.token,
      args,
      name,
    );
  }
  async function call(args: object, caller = connection, name = toolName) {
    if (route === "direct")
      return (await direct(args, name, caller)).structuredContent?.result;
    const response = await relay(args, name, {}, caller);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result: { value?: unknown; structuredContent?: { result?: unknown } };
    };
    return name === toolName
      ? body.result.value
      : body.result.structuredContent?.result;
  }
  async function run(args: object, caller = connection) {
    const value = await call(args, caller);
    expect(JSON.stringify(value)).not.toMatch(
      /connectionId|grantId|mcp_at_|ownerUserId/,
    );
    return personalFontToolResult.parse(value);
  }
  async function prepare() {
    f.policy();
    const page = await run(fontSearch);
    if (page.status !== "candidates") throw new Error(page.status);
    expect(page.candidates).toHaveLength(2);
    const select = {
      action: "select",
      reference: page.reference,
      digest: page.digest,
      index: 0,
    };
    expect(await run(select, connect())).toEqual({ status: "stopped" });
    const selecting = run(select);
    await f.processNext();
    const ready = await selecting;
    if (ready.status !== "confirmation_required") throw new Error(ready.status);
    expect(ready.names).toEqual(["Test"]);
    expect(ready.digest).not.toBe(page.digest);
    expect(f.fetched).toHaveBeenCalledOnce();
    expect(db.fonts.list(userId)).toEqual([]);
    return {
      confirm: {
        action: "confirm",
        reference: ready.reference,
        digest: ready.digest,
      },
      previous: page.digest,
    };
  }
  function revoke() {
    if (agent) return grants.revoke(connection.grant);
    oauth.revokeAccessGrant(connection.token);
  }
  function removeScope() {
    const sql = agent
      ? other.prepare("UPDATE local_relay_grants SET scopes_json=? WHERE id=?")
      : db.raw.prepare(
          "UPDATE remote_mcp_token_families SET scopes_json=? WHERE id=?",
        );
    expect(
      sql.run(JSON.stringify(scopes.slice(0, 2)), connection.grant).changes,
    ).toBe(1);
  }
  return {
    ...f,
    run,
    call,
    direct,
    relay,
    prepare,
    wire,
    revoke,
    removeScope,
    connect,
    abort,
    connection,
    other,
    grants,
    restart() {
      server.fonts.dispose();
      server = start();
    },
    idleUntil: () => server.fonts.idleBlockedUntil(),
  };
}
