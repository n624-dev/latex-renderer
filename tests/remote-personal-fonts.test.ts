import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { displayLocales } from "@latex-renderer/shared/locale";
import {
  rendererMcpScopes,
  rendererMcpToolPolicies,
} from "../packages/contracts/src/index.js";
import { personalFontToolDescriptions } from "../packages/contracts/src/renderer-mcp-messages.js";
import { fontRelayHeader } from "../packages/contracts/src/font-preparation.js";
import { checkFontCatalogue, toolName } from "./helpers/font-mcp.js";
import { scopes, userId } from "./helpers/remote-font-grant.js";
import {
  fontSearch,
  remoteFontFixture,
} from "./helpers/remote-personal-fonts.js";
import { defined } from "./helpers/assert-defined.js";

const result = {
  action: "result",
  reference: "a".repeat(43),
  digest: "0".repeat(64),
};
const malformed = [
  { ...fontSearch, source: "debian-main" },
  { ...fontSearch, query: "https://example.org" },
  { ...fontSearch, scope: "shared" },
  { ...result, userId: "owner" },
  { ...result, connectionId: "replaced" },
  { ...result, approved: true },
  { ...result, action: "confirm", index: 1 },
];

it.each(displayLocales)(
  "lists only the additive Remote font tool in %s",
  async (locale) => {
    vi.stubEnv("REMOTE_MCP_FILE_ORIGINS", "https://files.example.test");
    vi.stubEnv("REMOTE_MCP_ATTACHMENT_VERIFICATION_USER", userId);
    const f = await remoteFontFixture("direct");
    expect(f.db.users.setDisplayLocale(userId, locale)).toBe(true);
    const caller = f.connect(rendererMcpScopes);
    const catalogue: unknown = await f.direct(undefined, toolName, caller);
    checkFontCatalogue(catalogue);
    const { tools } = catalogue as { tools: { name: string }[] };
    expect(tools.map((t) => t.name).sort()).toEqual(
      [...Object.keys(rendererMcpToolPolicies), toolName].sort(),
    );
    expect(tools.find((t) => t.name === toolName)).toMatchObject({
      description: personalFontToolDescriptions[locale],
      _meta: { securitySchemes: [{ type: "oauth2", scopes }] },
      inputSchema: {
        properties: {
          action: {
            enum: [
              "preview",
              "confirm",
              "cancel",
              "result",
              "search",
              "select",
            ],
          },
          input: { type: "object" },
          reference: { type: "string" },
          digest: { type: "string" },
          query: { type: "string" },
          source: { enum: ["google-fonts", "github-releases", "fontsource"] },
        },
      },
    });
  },
);

it("requires all three permissions and rejects saved calls or extra authority fields before fetch", async () => {
  const f = await remoteFontFixture("direct");
  expect(
    JSON.stringify(await f.direct({}, "get_renderer_capabilities")),
  ).toContain(toolName);
  for (const scope of scopes) {
    const caller = f.connect(scopes.filter((s) => s !== scope));
    expect(
      JSON.stringify(await f.direct(undefined, toolName, caller)),
    ).not.toContain(toolName);
    expect(
      JSON.stringify(await f.direct({}, "get_renderer_capabilities", caller)),
    ).not.toContain(toolName);
    expect(await f.direct(fontSearch, toolName, caller)).toMatchObject({
      isError: true,
      structuredContent: { error: { code: "INSUFFICIENT_SCOPE" } },
      _meta: {
        "mcp/www_authenticate": [expect.stringContaining(`scope="${scope}"`)],
      },
    });
  }
  for (const input of malformed)
    expect(await f.direct(input)).toMatchObject({ isError: true });
  expect(await f.run(fontSearch)).toEqual({ status: "stopped" });
  f.policy(1, false);
  expect(await f.run(fontSearch)).toEqual({ status: "stopped" });
  expect(f.fetched).not.toHaveBeenCalled();
});

it.each(["agent", "https"] as const)(
  "checks the live %s grant, RPC and deadline before dispatch",
  async (route) => {
    const f = await remoteFontFixture(route);
    const probe = "check_renderer_availability";
    const response = await f.relay({}, probe);
    expect(await response.json()).toMatchObject({
      available: true,
      fontRpc: 1,
      fontTool: 1,
      scopes,
    });
    expect(response.headers.get(fontRelayHeader)).toBe(
      route === "agent" ? "1" : null,
    );
    for (const missing of scopes) {
      const subset = scopes.filter((s) => s !== missing);
      const caller = f.connect(subset);
      expect(
        await (await f.relay({}, probe, {}, caller)).json(),
      ).not.toHaveProperty("fontTool");
      expect((await f.relay(result, toolName, {}, caller)).status).toBe(403);
      expect((await f.relay(result, toolName, { scopes: subset })).status).toBe(
        403,
      );
    }
    for (const args of malformed)
      expect((await f.relay(args)).status).toBe(400);
    for (const change of [
      { fontRpcId: undefined },
      { fontRpcId: "bad" },
      { fontDeadline: undefined },
      { grantId: "wrong" },
    ])
      expect((await f.relay(result, toolName, change)).status).toBe(400);
    expect(
      (await f.relay(result, toolName, { fontDeadline: Date.now() - 1 }))
        .status,
    ).toBe(412);
    const id = randomUUID();
    const reply = await f.relay(result, toolName, { fontRpcId: id });
    expect(await reply.json()).toEqual({
      jsonrpc: "2.0",
      id,
      result: { value: { status: "unknown" } },
    });
    expect((await f.relay(result, toolName, { fontRpcId: id })).status).toBe(
      403,
    );
    const revoked = await f.relay({}, toolName, {}, f.connection, true);
    expect(await revoked.json()).toEqual({ revoked: true });
    expect((await f.relay(result)).status).toBe(401);
  },
);

it("does not persist the Agent font grant before approval reaches the Renderer", async () => {
  const f = await remoteFontFixture("agent");
  const version = defined(f.db.users.get(userId)).security_version;
  const begin = () =>
    f.grants.beginApproval(userId, version, scopes, Date.now());
  const pending = begin();
  expect(f.grants.lookup(pending.id, Date.now())?.scopes).toEqual(
    scopes.slice(0, 2),
  );
  expect(f.grants.revoke(pending.id)).toBe(true);
  expect(pending.acknowledge).toThrow();
  const accepted = begin();
  accepted.acknowledge();
  expect(f.grants.lookup(accepted.id, Date.now())?.scopes).toEqual(scopes);
  expect(accepted.acknowledge).toThrow();
});
