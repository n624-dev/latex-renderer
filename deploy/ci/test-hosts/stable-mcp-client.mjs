import { AsyncLocalStorage } from "node:async_hooks";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { chown, copyFile, mkdtemp, rm, mkdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import { URL, URLSearchParams } from "node:url";
import { ciHostname } from "../standalone-fixture.mjs";
import { callback, gatewayOrigin } from "./stable-agent.mjs";

const origin = "https://" + ciHostname;
const version = "2025-11-25";
const nonce = () => randomBytes(32).toString("base64url");

// Keep the reporting context across RPC callbacks without retaining request data.
const diagnostics = new AsyncLocalStorage();
export function withMcpDiagnostics(progress, run) {
  delete progress.request;
  return diagnostics.run(progress, run);
}

async function http(operation, path, options, status = 200, base = origin) {
  const progress = diagnostics.getStore();
  const request = { operation, expected: status };
  if (progress) progress.request = request;
  const response = await globalThis.fetch(base + path, {
    ...options,
    redirect: "manual",
    signal: globalThis.AbortSignal.timeout(210000),
  });
  if (
    Number.isInteger(response.status) &&
    response.status >= 100 &&
    response.status <= 599
  )
    request.status = response.status;
  assert.equal(response.status, status);
  if (progress?.request === request) delete progress.request;
  return response;
}

export async function remoteMetadata() {
  const metadata = await (
    await http("discovery", "/.well-known/oauth-authorization-server", {})
  ).json();
  assert(
    metadata.issuer === origin &&
      metadata.registration_endpoint === origin + "/oauth/register" &&
      metadata.authorization_endpoint === origin + "/oauth/authorize" &&
      metadata.token_endpoint === origin + "/oauth/token",
  );
}

// Same PKCE and loopback callback as the hostname guest. Do not follow the redirect.
// Separate route checks reuse the original login. Keep replacements out of diagnostics.
const directSessions = new WeakMap();

export async function grant(session, prepare, agent = false) {
  const redirect = callback;
  const issuer = agent ? gatewayOrigin : origin;
  const request = (operation, path, options, status) =>
    http(operation, path, options, status, issuer);
  const { client_id } = await (
    await request(
      "register",
      "/oauth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "CI font validation",
          redirect_uris: [redirect],
          token_endpoint_auth_method: "none",
          ...(agent && {
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
          }),
        }),
      },
      201,
    )
  ).json();
  assert.match(
    client_id,
    agent ? /^gateway_client_[0-9a-f]{32}$/ : /^mcp_client_[0-9a-f]{32}$/,
  );
  const verifier = nonce(),
    state = nonce(),
    resource = issuer + "/mcp";
  const base = "mcp:read mcp:render",
    scope = base + " mcp:fonts:prepare";
  const query = {
    client_id,
    response_type: "code",
    redirect_uri: redirect,
    resource,
    scope,
    state,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
  const progress = diagnostics.getStore();
  const sessions =
    !agent && progress
      ? (directSessions.get(progress) ?? new Map())
      : undefined;
  let browser = sessions?.get(session) ?? session;
  const consent = await request(
    "authorize",
    "/oauth/authorize?" + new URLSearchParams(query),
    {
      headers: agent ? {} : { Cookie: browser },
    },
  );
  if (!agent) {
    // Without the browser CSRF cookie, authorize revokes the old session.
    const replacements = consent.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";", 1)[0])
      .filter((cookie) =>
        /^__Host-latex_renderer_(session|csrf)=/.test(cookie),
      );
    if (replacements.length) {
      assert(
        replacements.length === 2 &&
          replacements.some((cookie) =>
            /^__Host-latex_renderer_session=[A-Za-z0-9_-]{43}$/.test(cookie),
          ) &&
          replacements.some((cookie) =>
            /^__Host-latex_renderer_csrf=[A-Za-z0-9_-]{43}$/.test(cookie),
          ),
      );
      browser = replacements.join("; ");
      if (sessions) {
        sessions.set(session, browser);
        directSessions.set(progress, sessions);
      }
    }
  }
  const approved = agent
    ? await pair(consent, session, prepare)
    : await approve(consent, browser, prepare, query);
  const location = new URL(approved.headers.get("location"));
  if (agent) assert(location.searchParams.get("iss") === gatewayOrigin);
  const code = location.searchParams.get("code");
  assert(
    location.origin + location.pathname === redirect &&
      code &&
      location.searchParams.get("state") === state,
  );
  const token = await (
    await request("token", "/oauth/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id,
        redirect_uri: redirect,
        resource,
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
      }),
    })
  ).json();
  assert(
    token.token_type === "Bearer" &&
      (agent ? /^gateway_access_[\w-]{43}$/ : /^mcp_at_[\w-]{43}$/).test(
        token.access_token,
      ),
  );
  assert.deepEqual(
    token.scope.split(" ").sort(),
    (prepare ? scope : base).split(" ").sort(),
  );
  return token.access_token;
}

function unchecked(page) {
  const choice = page.match(/<input [^>]*name="allow_fonts_prepare"[^>]*>/g);
  assert(
    choice?.length === 1 &&
      choice[0].includes('type="checkbox"') &&
      !choice[0].includes("checked"),
  );
}

async function approve(consent, session, prepare, query) {
  const page = await consent.text();
  unchecked(page);
  const cookies = consent.headers
    .getSetCookie()
    .map((c) => /^oauth_csrf_([A-Za-z0-9_-]{32})=\1;/.exec(c))
    .filter(Boolean);
  assert(cookies.length === 1);
  const csrf = cookies[0][1];
  assert(page.includes('name="csrf" value="' + csrf + '"'));
  return http(
    "consent",
    "/oauth/authorize",
    {
      method: "POST",
      headers: {
        Cookie: session + "; oauth_csrf_" + csrf + "=" + csrf,
        Origin: origin,
      },
      body: new URLSearchParams({
        ...query,
        decision: "approve",
        csrf,
        ...(prepare && { allow_fonts_prepare: "1" }),
      }),
    },
    303,
  );
}

async function relay(session) {
  const path = "/oauth/relay";
  const response = await http("relay", path, { headers: { Cookie: session } });
  const page = await response.text();
  const csrf = response.headers
    .getSetCookie()
    .map((c) => /^relay_csrf=([\w-]{43});/.exec(c))
    .find(Boolean)?.[1];
  assert(csrf && page.includes('name="csrf" value="' + csrf + '"'));
  return {
    page,
    post: (fields, status) =>
      http(
        fields.action === "claim"
          ? "claim"
          : fields.action === "approve"
            ? "relay-approve"
            : "revoke",
        path,
        {
          method: "POST",
          headers: { Origin: origin, Cookie: session + "; relay_csrf=" + csrf },
          body: new URLSearchParams({ csrf, ...fields }),
        },
        status,
      ),
  };
}

async function pair(consent, session, prepare) {
  const flow = /name="flow" value="([^"]+)"/.exec(await consent.text())?.[1];
  const cookie = consent.headers.getSetCookie()[0]?.split(";")[0];
  assert(flow && cookie);
  // The two origins share a test hostname. Keep the two cookie jars separate.
  const submit = (action, status) =>
    http(
      action === "pair" ? "pair" : "gateway-approve",
      "/oauth/authorize",
      {
        method: "POST",
        headers: { Origin: gatewayOrigin, Cookie: cookie },
        body: new URLSearchParams({ flow, action }),
      },
      status,
      gatewayOrigin,
    );
  const match = /class="code">(\d{4})<span>(\d{4})<\/span><\/p>/.exec(
    await (await submit("pair")).text(),
  );
  assert(match);
  const { post } = await relay(session);
  const page = await (
    await post({ action: "claim", code: match[1] + match[2] })
  ).text();
  unchecked(page);
  const claim = /name="claim" value="([^"]+)"/.exec(page)?.[1];
  assert(claim);
  await post({
    action: "approve",
    claim,
    ...(prepare && { allow_fonts_prepare: "1" }),
  });
  return submit("approve", 303);
}

export async function revokeAgent(session) {
  const { page, post } = await relay(session);
  const grants = [...page.matchAll(/name="grant" value="([^"]+)"/g)];
  assert(grants.length === 1);
  await post({ action: "revoke", grant: grants[0][1] }, 303);
}

async function initialize(send, kind, target) {
  let id = 0;
  const rpc = async (method, params) => {
    const message = {
      jsonrpc: "2.0",
      method,
      params,
      ...(method !== "notifications/initialized" && { id: ++id }),
    };
    const reply = await send(message);
    if (message.id === undefined) return;
    assert(
      reply.jsonrpc === "2.0" &&
        reply.id === message.id &&
        !reply.error &&
        reply.result,
    );
    return reply.result;
  };
  const hello = await rpc("initialize", {
    protocolVersion: version,
    capabilities: {},
    clientInfo: { name: "font-validation", version: "1" },
  });
  assert.equal(hello.protocolVersion, version);
  assert.equal(hello.serverInfo.name, kind);
  assert.equal(hello.serverInfo.version, target.version);
  await rpc("notifications/initialized", {});
  return rpc;
}

export async function direct(token, target, agent = false) {
  const headers = {
    Authorization: "Bearer " + token,
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
  };
  const send = async (
    message,
    status = message.id === undefined ? 202 : 200,
  ) => {
    const response = await http(
      status === 401
        ? "revoked"
        : message.method === "initialize"
          ? "initialize"
          : status === 202
            ? "initialized"
            : "rpc",
      "/mcp",
      { method: "POST", headers, body: JSON.stringify(message) },
      status,
      agent ? gatewayOrigin : origin,
    );
    const text = await response.text();
    if (status === 202) {
      assert(!text);
      return;
    }
    if (response.headers.get("content-type")?.startsWith("text/event-stream")) {
      const data = text
        .split(/\r?\n/)
        .filter((line) => /^data:\s*\S/.test(line));
      assert.equal(data.length, 1);
      return JSON.parse(data[0].slice(5));
    }
    return JSON.parse(text);
  };
  const rpc = await initialize(
    async (message) => {
      const result = await send(message);
      headers["MCP-Protocol-Version"] = version;
      return result;
    },
    agent ? "latex-renderer-gateway" : "latex-renderer-remote",
    target,
  );
  return {
    rpc,
    async revoked() {
      const denied = await send(
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        401,
      );
      assert.equal(denied.error, "invalid_token");
    },
  };
}

// Execute the published client bundle, without server credentials or a shell.
// Only the child receives its short-lived key. Never forward stderr or argv.
export async function local(key, target, action) {
  const uid = Number(
    execFileSync("/usr/bin/id", ["-u", "nobody"], {
      encoding: "utf8",
      timeout: 3000,
    }),
  );
  const gid = Number(
    execFileSync("/usr/bin/id", ["-g", "nobody"], {
      encoding: "utf8",
      timeout: 3000,
    }),
  );
  assert(uid > 0 && gid > 0);
  const root = await mkdtemp("/run/ci-font-local-");
  try {
    await copyFile(
      "/opt/latex-renderer/current/client-dist/latex-renderer-client/app/latex-renderer-mcp.cjs",
      root + "/client.cjs",
    );
    await mkdir(root + "/project");
    await chown(root + "/project", uid, gid);
    await chown(root + "/client.cjs", uid, gid);
    await chown(root, uid, gid);
    const asClient = [
      "--clear-groups",
      "--reuid",
      String(uid),
      "--regid",
      String(gid),
    ];
    const child = spawn(
      "/usr/bin/setpriv",
      [...asClient, "/usr/local/bin/node", "client.cjs"],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: "/usr/local/bin:/usr/bin:/bin",
          NODE_USE_SYSTEM_CA: "1",
          LATEX_RENDER_API_KEY: key,
          LATEX_RENDER_BASE_URL: origin,
          LATEX_RENDER_ALLOWED_ROOTS: root + "/project",
        },
        stdio: ["pipe", "pipe", "ignore"],
        timeout: 480000,
        killSignal: "SIGKILL",
      },
    );
    const closed = once(child, "close").catch(() => []);
    child.stdin.on("error", () => child.kill("SIGKILL"));
    const lines = createInterface({ input: child.stdout })[
      Symbol.asyncIterator
    ]();
    try {
      const rpc = await initialize(
        async (message) => {
          const timer = globalThis.setTimeout(
            () => child.kill("SIGKILL"),
            240000,
          );
          try {
            child.stdin.write(JSON.stringify(message) + "\n");
            if (message.id === undefined) return;
            for (;;) {
              const line = await lines.next();
              assert(!line.done);
              const value = JSON.parse(line.value);
              if (value.id !== undefined) return value;
              assert(value.method?.startsWith("notifications/"));
            }
          } finally {
            globalThis.clearTimeout(timer);
          }
        },
        "latex-renderer",
        target,
      );
      return await action(rpc, {
        root,
        io: (cmd, path, input) =>
          execFileSync("/usr/bin/setpriv", [...asClient, cmd, path], {
            input,
            env: {},
            timeout: 5000,
            maxBuffer: 8 * 1024 * 1024,
            stdio: "pipe",
          }),
      });
    } finally {
      child.stdin.end();
      const stop = globalThis.setTimeout(() => child.kill("SIGKILL"), 3000);
      await closed;
      globalThis.clearTimeout(stop);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
