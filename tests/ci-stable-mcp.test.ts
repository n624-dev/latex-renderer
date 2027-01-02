import { once } from "node:events";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";
import { createAgentEnrollmentClient } from "../apps/public-mcp-agent/src/enrollment-http.js";
import { createAgentEnrollmentHandler } from "../apps/public-mcp-gateway/src/agent-enrollment-http.js";
import { GatewayAgentEnrollment } from "../apps/public-mcp-gateway/src/agent-enrollment.js";
import { SqliteConnectionStore } from "../apps/public-mcp-gateway/src/sqlite-connections.js";
import {
  enrollmentFailure,
  enrollmentLog,
  gatewayOrigin,
  gatewayProxy,
  callback,
} from "../deploy/ci/test-hosts/stable-agent.mjs";
import {
  grant,
  withMcpDiagnostics,
} from "../deploy/ci/test-hosts/stable-mcp-client.mjs";
import { withRemote } from "../deploy/ci/test-hosts/stable-mcp-fonts.mjs";

afterEach(() => {
  vi.restoreAllMocks();
});

it.each(["inactive", "active"])(
  "restores the idle Remote service with socket %s after failure",
  async (listener) => {
    const unit = "latex-renderer-remote-mcp.service";
    let state = "inactive";
    const ctl = vi.fn((action: string, name: string) => {
      expect(name).toBe(unit);
      state = action === "start" ? "active" : "inactive";
    });
    const show = (name: string) => (name === unit ? state : listener);
    const progress = { step: "mcp-direct-disabled" };
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      expect(url.pathname).toBe("/.well-known/oauth-authorization-server");
      if (listener === "active") state = "active";
      expect(state).toBe("active");
      const issuer = url.origin;
      return Promise.resolve(
        Response.json({
          issuer,
          registration_endpoint: issuer + "/oauth/register",
          authorization_endpoint: issuer + "/oauth/authorize",
          token_endpoint: issuer + "/oauth/token",
        }),
      );
    });
    await expect(
      withRemote({ ctl, show, progress, route: "direct" }, () => {
        expect(progress.step).toBe("mcp-direct-disabled");
        return Promise.reject(new Error("probe"));
      }),
    ).rejects.toThrow("probe");
    expect(state).toBe("inactive");
    expect(ctl.mock.calls.map(([action]) => action)).toEqual(
      listener === "active" ? ["stop"] : ["start", "stop"],
    );
  },
);

it.each([false, true])(
  "checks successive direct consents with session rotation %s",
  async (rotate) => {
    const session = "__Host-latex_renderer_session=" + "a".repeat(43);
    const updated = "__Host-latex_renderer_session=" + "b".repeat(43);
    const browserCsrf = "__Host-latex_renderer_csrf=" + "c".repeat(43);
    const browser = rotate ? updated + "; " + browserCsrf : session;
    let csrf = "";
    let prepare = false;
    let first = true;
    const token = "mcp_at_" + "t".repeat(43);
    const base = "mcp:read mcp:render";
    const scope = base + " mcp:fonts:prepare";
    const progress = { step: "mcp-direct" };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      expect(request.redirect).toBe("manual");
      if (url.pathname === "/oauth/register")
        return Response.json(
          { client_id: "mcp_client_" + "a".repeat(32) },
          { status: 201 },
        );
      if (request.method === "GET") {
        expect(url.searchParams.get("scope")).toBe(scope);
        expect(request.headers.get("cookie")).toBe(first ? session : browser);
        const headers = new Headers();
        if (rotate && first) {
          headers.append("Set-Cookie", updated + "; HttpOnly; Secure");
          headers.append("Set-Cookie", browserCsrf + "; Secure");
        }
        headers.append(
          "Set-Cookie",
          "oauth_csrf_" + csrf + "=" + csrf + "; Secure",
        );
        headers.append("Set-Cookie", "oauth_csrf=" + csrf + "; Secure");
        return new Response(
          '<input name="csrf" value="' +
            csrf +
            '"><input type="checkbox" name="allow_fonts_prepare">',
          { headers },
        );
      }
      const form = new URLSearchParams(await request.text());
      if (url.pathname === "/oauth/authorize") {
        expect(request.headers.get("origin")).toBe(url.origin);
        expect(request.headers.get("cookie")).toBe(
          browser + "; oauth_csrf_" + csrf + "=" + csrf,
        );
        expect(form.get("decision")).toBe("approve");
        expect(form.get("csrf")).toBe(csrf);
        expect(form.get("allow_fonts_prepare")).toBe(prepare ? "1" : null);
        return new Response(null, {
          status: 303,
          headers: {
            Location:
              callback + "?code=private&state=" + String(form.get("state")),
          },
        });
      }
      expect(url.pathname).toBe("/oauth/token");
      expect(request.headers.has("cookie")).toBe(false);
      expect(form.get("code")).toBe("private");
      return Response.json({
        token_type: "Bearer",
        access_token: token,
        scope: prepare ? scope : base,
      });
    });
    for (const [step, allow, marker] of [
      ["disabled", true, "x"],
      ["ungranted", false, "y"],
      ["granted", true, "z"],
    ] as const) {
      progress.step = "mcp-direct-" + step;
      prepare = allow;
      csrf = marker.repeat(32);
      await expect(
        withMcpDiagnostics(progress, () => grant(session, prepare)),
      ).resolves.toBe(token);
      expect(progress).toEqual({ step: "mcp-direct-" + step });
      first = false;
    }
  },
);

it("reports only the OAuth operation and numeric statuses on an unexpected redirect", async () => {
  const progress = {
    step: "mcp-direct-ungranted",
    request: { secret: "private" },
  };
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      Response.json(
        { client_id: "mcp_client_" + "a".repeat(32) },
        { status: 201 },
      ),
    )
    .mockResolvedValueOnce(
      new Response("private", {
        status: 302,
        headers: { Location: "/login?code=private" },
      }),
    );
  await expect(
    withMcpDiagnostics(progress, () => grant("session=private", false)),
  ).rejects.toThrow();
  expect(progress).toEqual({
    step: "mcp-direct-ungranted",
    request: { operation: "authorize", expected: 200, status: 302 },
  });
});

it("restricts enrollment diagnostics to fixed labels and status codes", async () => {
  expect(enrollmentLog.match(/log_format.*/)?.[0]).toBe(
    "log_format enrollment_status '$enrollment $status';",
  );
  expect(await gatewayProxy()).toContain(
    "access_log enrollment.status enrollment_status if=$enrollment;",
  );
  expect(enrollmentFailure("challenge 201\nproof 400\n", 1)).toEqual({
    operation: "proof",
    exit: 1,
    status: 400,
  });
  expect(enrollmentFailure("challenge 400", 1)).toEqual({
    operation: "challenge",
    exit: 1,
    status: 400,
  });
  expect(enrollmentFailure("challenge 400?code=private", null)).toEqual({
    operation: "setup-connect",
  });
});

it("passes the bodyless setup challenge through the installed Gateway HTTP adapter", async () => {
  // The in-process enrollment test bypasses the conversion from HTTP to Request.
  const requireGateway = createRequire(
    new URL("../apps/public-mcp-gateway/package.json", import.meta.url),
  );
  const { createAdaptorServer } = requireGateway("@hono/node-server") as {
    createAdaptorServer: (options: {
      fetch: (request: Request) => Promise<Response>;
    }) => Server;
  };
  const store = new SqliteConnectionStore(":memory:");
  const handle = createAgentEnrollmentHandler({
    enrollment: new GatewayAgentEnrollment(gatewayOrigin, store, {
      lifetimeMs: 10000,
      pending: 2,
      registrations: 2,
    }),
    maximumProofBytes: 4096,
    allowEnrollment: () => true,
  });
  const server = createAdaptorServer({
    fetch: async (incoming) => {
      const canonical = new Request(
        gatewayOrigin + new URL(incoming.url).pathname,
        incoming,
      );
      return (await handle(canonical)) ?? new Response(null, { status: 404 });
    },
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing listener");
    const client = createAgentEnrollmentClient(
      gatewayOrigin,
      4096,
      async (request) => {
        expect(request.body).toBeNull();
        const response = await fetch(
          "http://127.0.0.1:" +
            String(address.port) +
            new URL(request.url).pathname,
          request,
        );
        expect(response.status).toBe(201);
        return response;
      },
    );
    await expect(client.getNonce(AbortSignal.timeout(5000))).resolves.toMatch(
      /^[A-Za-z0-9_-]{43}$/,
    );
  } finally {
    server.close();
    store.close();
  }
});
