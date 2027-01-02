import { expect, it, vi, onTestFinished } from "vitest";
import { localFontPreparationScopes } from "../packages/contracts/src/index.js";
import { localFontConnection } from "../packages/contracts/src/font-preparation.js";
import { fontToolName } from "../packages/contracts/src/personal-font-tool.js";
import { fontFetchPolicyKey } from "@latex-renderer/database";
import { nowIso } from "@latex-renderer/shared";
import { localFontTool } from "./helpers/local-font-tool.js";
import { defined } from "./helpers/assert-defined.js";
import { checkFontCatalogue } from "./helpers/font-mcp.js";

const lookup = {
  action: "result",
  reference: "a".repeat(43),
  digest: "1".repeat(64),
};

it("lists the production tool only with the live user policy and every explicit render grant", async () => {
  const f = await localFontTool();
  const listed = async () => JSON.stringify(await f.request("tools/list", {}));
  const report = () =>
    f.request("tools/call", {
      name: "get_renderer_capabilities",
      arguments: {},
    });
  const entry =
    "structuredContent.result.operationAvailability." + fontToolName;
  expect(await listed()).not.toContain(fontToolName);
  expect(await report()).toHaveProperty(
    "structuredContent.result.operationAvailability",
    {},
  );
  expect((await f.post({ action: "connect" })).status).toBe(403);
  f.policy(1, false);
  expect(await listed()).not.toContain(fontToolName);
  f.policy(2, true);
  expect(await listed()).toContain(fontToolName);
  checkFontCatalogue(await f.request("tools/list", {}));
  expect(await report()).toHaveProperty(entry, { status: "available" });
  expect(f.connections).toHaveLength(0);
  for (const missing of localFontPreparationScopes) {
    const key = f.issue(
      "alice",
      localFontPreparationScopes.filter((s) => s !== missing),
    );
    vi.stubEnv("LATEX_RENDER_API_KEY", key.token);
    expect(await listed()).not.toContain(fontToolName);
    expect(await f.call(lookup)).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: "INSUFFICIENT_SCOPE",
          message: expect.stringContaining(missing) as unknown,
        },
      },
    });
  }
  vi.stubEnv("LATEX_RENDER_API_KEY", f.key.token);
  f.db.settings.upsert(
    fontFetchPolicyKey,
    { enabled: true, allowUsers: true, providers: ["fontsource"], revision: 3 },
    "owner",
    nowIso(),
  );
  expect(await listed()).toContain(fontToolName);
  f.db.apiKeys.revoke(f.key.id, nowIso());
  expect(await listed()).not.toContain(fontToolName);
  expect(await report()).not.toHaveProperty(entry);
  expect(await f.call(lookup)).toMatchObject({ isError: true });
  expect(f.connections).toHaveLength(0);
});

it("drops the original connection when the configured key changes, even for the same owner", async () => {
  const f = await localFontTool();
  f.policy();
  await f.run(lookup);
  const first = defined(f.connections[0]);
  vi.stubEnv("LATEX_RENDER_API_KEY", f.issue().token);
  await f.run(lookup);
  await vi.waitFor(() => expect(f.actions).toContain("disconnect"));
  expect(defined(f.connections[1])).not.toBe(first);
  expect(
    (await f.post({ action: "call", connectionId: first, input: lookup }))
      .status,
  ).toBe(403);
});

it("binds renewals and calls to the original key, owner and service account generation", async () => {
  const f = await localFontTool();
  f.policy();
  const connect = async () =>
    localFontConnection.parse(
      await (await f.post({ action: "connect" })).json(),
    );
  const first = await connect();
  const renew = { ...first, action: "renew", sequence: 1 };
  for (const key of [f.issue(), f.issue("owner")]) {
    for (const body of [
      renew,
      { ...first, action: "call", input: lookup },
      { ...first, action: "disconnect" },
    ])
      expect((await f.post(body, key.token)).status).toBe(403);
  }
  expect((await f.post(renew)).status).toBe(200);
  expect((await f.post(renew)).status).toBe(403);
  f.db.raw
    .prepare(
      "UPDATE service_accounts SET security_version=security_version+1 WHERE id=?",
    )
    .run("alice");
  expect((await f.post({ ...renew, sequence: 2 })).status).toBe(403);
  expect(
    (await f.post({ ...first, action: "call", input: lookup })).status,
  ).toBe(403);
  const second = await connect();
  expect(second).not.toEqual(first);
  f.policy(2, false);
  expect(
    (await f.post({ ...second, action: "call", input: lookup })).status,
  ).toBe(403);
  f.policy(3, true);
  expect(
    (await f.post({ ...second, action: "renew", sequence: 1 })).status,
  ).toBe(403);
});

it("does not admit ownership, sharing, alternate locations or connection fields through either input", async () => {
  const f = await localFontTool();
  f.policy();
  const { connectionId } = localFontConnection.parse(
    await (await f.post({ action: "connect" })).json(),
  );
  const search = { action: "search", source: "google-fonts", query: "Test" };
  for (const extra of [
    { ownerUserId: "owner" },
    { userId: "owner" },
    { scope: "shared" },
    { thirdParty: true },
    { connectionId },
    { url: "https://example.test/a" },
    { source: "debian-main" },
    { query: "https://example.test/a" },
  ]) {
    const input = { ...search, ...extra };
    expect((await f.post({ action: "call", connectionId, input })).status).toBe(
      400,
    );
    expect(await f.call(input)).toMatchObject({ isError: true });
  }
  expect(f.fetched).not.toHaveBeenCalled();
  expect(f.db.fonts.list("alice")).toEqual([]);
});

it("expires a lost disconnect without reviving the connection on delayed renewal", async () => {
  const f = await localFontTool();
  f.policy();
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const session = localFontConnection.parse(
    await (await f.post({ action: "connect" })).json(),
  );
  vi.setSystemTime(Date.now() + 15000);
  expect(
    (await f.post({ ...session, action: "renew", sequence: 1 })).status,
  ).toBe(403);
  expect(
    (await f.post({ ...session, action: "call", input: lookup })).status,
  ).toBe(403);
});

it("renews each stdio instance, stops on revocation, and disconnects on close", async () => {
  const f = await localFontTool();
  f.policy();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  expect(await f.run(lookup)).toEqual({ status: "unknown" });
  const first = defined(f.connections[0]);
  await vi.advanceTimersByTimeAsync(5000);
  await vi.waitFor(() => expect(f.actions).toContain("renew"));
  await f.server.close();
  await vi.waitFor(() => expect(f.actions).toContain("disconnect"));
  expect(
    (await f.post({ action: "renew", connectionId: first, sequence: 2 }))
      .status,
  ).toBe(403);
  const next = await f.connect();
  await next.run(lookup);
  expect(defined(f.connections[1])).not.toEqual(first);
  f.db.apiKeys.revoke(f.key.id, nowIso());
  await vi.advanceTimersByTimeAsync(5000);
  await vi.waitFor(() =>
    expect(f.actions.filter((action) => action === "disconnect")).toHaveLength(
      2,
    ),
  );
  await vi.advanceTimersByTimeAsync(15000);
  expect(f.actions.filter((action) => action === "renew")).toHaveLength(2);
  f.shutdown.abort();
  expect((await f.post({ action: "connect" }, f.issue().token)).status).toBe(
    403,
  );
});
