import { OIDC_STATE_COOKIE, oidcStateCookieName } from "@latex-renderer/auth";
import { oauthLoginCookieName } from "../packages/remote-mcp-core/src/login-continuations.js";
import { requestIdOptions } from "../packages/contracts/src/request-id.js";
import { RendererDatabase } from "@latex-renderer/database";
import { AppError } from "@latex-renderer/shared";
import {
  errorLogFields,
  isWellFormedRequestId,
  unexpectedErrorDiagnostic,
} from "@latex-renderer/shared/request-diagnostics";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createInternalApp } from "../apps/internal-api/src/app.js";
import type { InternalApiDependencies } from "../apps/internal-api/src/types.js";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import { AdminSystemService } from "../apps/admin-api/src/services/system.js";
import { createAppApiFixture } from "./helpers/app-api.js";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const privateContent = "private-document-body";

afterEach(() => vi.restoreAllMocks());

function sensitiveError(): Error {
  const error = new TypeError(
    `Failed\u0000 on "${privateContent}" at /srv/latex/storage/users/u1/main.tex ` +
      `from https://renderer.example.com/x?token=abc reading 'shape' ` +
      `with ${"k".repeat(40)}\n${"x".repeat(400)}`,
  );
  error.stack = [
    `TypeError: ${error.message}`,
    "    at renderJob (/srv/latex/app/dist/render.js:10:5)",
    "    at async /srv/latex/app/dist/routes.js:20:7",
    "    at file:///srv/latex/app/dist/index.js:3:1",
    "    at a (/a.js:1:1)",
    "    at b (/b.js:1:1)",
    "    at c (/c.js:1:1)",
  ].join("\n");
  return error;
}

function errorLog(spy: { mock: { calls: unknown[][] } }, event: string) {
  for (const [line] of spy.mock.calls) {
    if (typeof line !== "string") continue;
    const parsed = JSON.parse(line) as Record<string, unknown>;
    if (parsed.event === event) return parsed;
  }
  throw new Error(`No ${event} log`);
}

describe("request diagnostics", () => {
  it("accepts bounded request IDs only", () => {
    expect(isWellFormedRequestId("abc_DEF-123=")).toBe(true);
    expect(isWellFormedRequestId("a".repeat(128))).toBe(true);
    for (const value of [
      "",
      "a".repeat(129),
      "a b",
      "a\nb",
      "a/b",
      "a\r\nb",
      "a\u2028b",
      "a\u2029b",
      "a\u202eb",
      1,
      null,
    ])
      expect(isWellFormedRequestId(value)).toBe(false);
  });

  it("preserves ordinary IDs at credential format boundaries", () => {
    for (const id of [
      "lrref_12345",
      `lrref_${"a".repeat(38)}`,
      "a".repeat(43),
      `ordinary=${"a".repeat(43)}`,
      "x".repeat(128),
    ]) {
      expect(requestIdOptions.generator({ req: { header: () => id } })).toBe(
        id,
      );
    }
  });

  it("keeps only repository callers for filesystem errors", () => {
    const error = Object.assign(new Error("private.tex"), { syscall: "open" });
    error.stack = [
      "Error: private.tex",
      "    at open (node:internal/fs/promises:1:1)",
      "    at async extract (file:///srv/app/packages/zip-validation/src/index.ts:42:9)",
      "    at run (/private/other.js:1:1)",
    ].join("\n");
    expect(unexpectedErrorDiagnostic(error)).toEqual({
      errorName: "Error",
      syscall: "open",
      stack: ["async extract (packages/zip-validation/src/index.ts:42:9)"],
    });
  });

  it("logs a bounded cause for unexpected exceptions without request content", () => {
    const fields = unexpectedErrorDiagnostic(sensitiveError());
    expect(fields).toBeDefined();
    expect(fields?.errorName).toBe("TypeError");
    expect(fields?.errorMessage?.length).toBeLessThanOrEqual(200);
    expect(fields?.errorMessage).toContain("Failed");
    expect(fields?.errorMessage).not.toContain("shape");
    expect(fields?.stack).toEqual([
      "renderJob (render.js:10:5)",
      "async (routes.js:20:7)",
      "index.js:3:1",
      "a (a.js:1:1)",
      "b (b.js:1:1)",
    ]);
    const text = JSON.stringify(fields);
    for (const value of [
      privateContent,
      "/srv/",
      "token=",
      "k".repeat(32),
      "\\u0000",
    ])
      expect(text).not.toContain(value);
  });

  it("removes invisible controls, credentials and forged stack lines", () => {
    const error = new Error(
      "Failed\u2028a\u2029b\u202ec\u2066d at /private 'secret' Bearer hidden\n    at injected (/private.js:1:1)",
    );
    const fields = unexpectedErrorDiagnostic(error);
    expect(fields?.errorMessage).toBe("Failed a b c d at [path] [quoted]");
    expect(JSON.stringify(fields)).not.toMatch(
      /private|secret|hidden|injected/,
    );
  });

  it.each(["'", '"', "\x60", "“", "「", "«", "❝"])(
    "omits quoted values containing embedded delimiters %s",
    (quote) => {
      const error = new Error(
        `Failed ${quote}O${quote}Brien\nNotes.tex${quote}`,
      );
      expect(unexpectedErrorDiagnostic(error)?.errorMessage).toBe(
        "Failed [quoted]",
      );
    },
  );

  it("keeps expected application errors to their code", () => {
    expect(
      unexpectedErrorDiagnostic(new AppError("X", "x", 400)),
    ).toBeUndefined();
    expect(errorLogFields(new AppError("X", "x", 400), "bad id")).toEqual({
      requestId: "unavailable",
    });
    expect(errorLogFields("text", "id-1")).toEqual({
      requestId: "id-1",
      errorName: "NonError",
      errorMessage: "",
      stack: [],
    });
  });
});

it("returns the ID on raw preflight responses and exposes it to allowed browsers", async () => {
  const origin = "https://app.example.test";
  const { app } = createAppApiFixture({}, origin);
  const headers = { Origin: origin, "X-Request-Id": "preflight" };
  const response = await app.request("/health", { method: "OPTIONS", headers });
  expect(response.status).toBe(204);
  expect(response.headers.get("X-Request-Id")).toBe("preflight");
  expect(response.headers.get("Access-Control-Allow-Headers")).toContain(
    "X-Request-Id",
  );
  const success = await app.request("/health", { headers });
  expect(success.headers.get("Access-Control-Expose-Headers")).toContain(
    "X-Request-Id",
  );
});

describe.each([
  {
    name: "admin-api",
    event: "admin_api.error",
    path: "/health/rendering",
    create: () => {
      vi.spyOn(
        AdminSystemService.prototype,
        "renderingHealth",
      ).mockRejectedValue(sensitiveError());
      return createAppApiFixture().app;
    },
  },
  {
    name: "renderer-api",
    event: "renderer_api.error",
    path: "/ready",
    create: () => {
      const database = new RendererDatabase(":memory:");
      database.migrate();
      const prepare = database.raw.prepare.bind(database.raw);
      vi.spyOn(database.raw, "prepare").mockImplementation((sql) => {
        if (sql === "SELECT 1") throw sensitiveError();
        return prepare(sql);
      });
      return createRendererApp({
        database,
        tickets: {} as never,
        storageRoot: "/nonexistent",
        minFreeStorageBytes: 1,
        maxUploadBytes: 1,
        artifactRetentionHours: 1,
      });
    },
  },
  {
    name: "internal-api",
    event: "internal_api.error",
    path: "/internal/v1/projects",
    create: () => {
      const database = new RendererDatabase(":memory:");
      database.migrate();
      return createInternalApp({
        database,
        apiKeys: {
          authenticate: () => {
            throw sensitiveError();
          },
        },
        tickets: {},
        rendererPublicUrl: "https://latex.example.com",
        rendererVersion: "test",
        maxOutputBytes: 1,
        maxQueueLength: 1,
        maxUserStorageBytes: 1,
        minFreeStorageBytes: 1,
      } as unknown as InternalApiDependencies);
    },
  },
])("$name request IDs", ({ event, path, create }) => {
  const headers = { Authorization: "Bearer test-key" };

  it("accepts the full alphabet at the length limit on success", async () => {
    const id = "Ab0_-=".padEnd(128, "x");
    const response = await create().request("/health", {
      headers: { "X-Request-Id": id },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("X-Request-Id")).toBe(id);
  });

  it("returns and logs an accepted upstream request ID on unexpected errors", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = create();
    const response = await app.request(path, {
      headers: { ...headers, "X-Request-Id": "upstream-id_1" },
    });
    expect(response.status).toBe(500);
    expect(response.headers.get("X-Request-Id")).toBe("upstream-id_1");
    const body = (await response.json()) as { error: Record<string, unknown> };
    expect(body.error).toMatchObject({
      code: "INTERNAL_ERROR",
      requestId: "upstream-id_1",
    });
    expect(JSON.stringify(body)).not.toContain(privateContent);
    const log = errorLog(error, event);
    expect(log).toMatchObject({
      code: "INTERNAL_ERROR",
      requestId: "upstream-id_1",
      errorName: "TypeError",
    });
    expect(log.stack).toContain("renderJob (render.js:10:5)");
    expect(JSON.stringify(error.mock.calls)).not.toContain(privateContent);
  });

  it("replaces a missing or malformed request ID with a generated one", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = create();
    for (const supplied of [
      undefined,
      `lrref_${"a".repeat(39)}`,
      `${OIDC_STATE_COOKIE}=${"a".repeat(43)}`,
      `${oidcStateCookieName("a".repeat(43))}=${"a".repeat(43)}`,
      `${oauthLoginCookieName("b".repeat(43))}=${"a".repeat(43)}`,
      `oauth_csrf=${"a".repeat(32)}`,
      `oauth_csrf_${"a".repeat(32)}=${"a".repeat(32)}`,
      `relay_consent_${"a".repeat(32)}=${"b".repeat(43)}`,
      `relay_csrf=${"a".repeat(43)}`,
      ...["lrk", "lra"].map(
        (prefix) => `${prefix}_${"a".repeat(32)}_${"b".repeat(43)}`,
      ),
      ...[
        "mcp_at",
        "mcp_rt",
        "mcp_code",
        "gateway_access",
        "gateway_refresh",
        "gateway_code",
      ].map((prefix) => `${prefix}_${"a".repeat(43)}`),
      "has space",
      "a,b",
      "a\tb",
      "a/b",
      "x".repeat(129),
    ]) {
      log.mockClear();
      const response = await app.request(path, {
        headers: {
          ...headers,
          ...(supplied === undefined ? {} : { "X-Request-Id": supplied }),
        },
      });
      const id = response.headers.get("X-Request-Id");
      expect(id).toMatch(uuidPattern);
      expect(errorLog(log, event).requestId).toBe(id);
      expect(
        ((await response.json()) as { error: { requestId?: string } }).error
          .requestId,
      ).toBe(id);
    }
  });

  it("includes the request ID in not-found responses", async () => {
    const response = await create().request("/no-such-route", {
      headers: { "X-Request-Id": "missing-route" },
    });
    expect(response.status).toBe(404);
    expect(response.headers.get("X-Request-Id")).toBe("missing-route");
    expect(
      ((await response.json()) as { error: { requestId?: string } }).error
        .requestId,
    ).toBe("missing-route");
  });
});
