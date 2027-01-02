import {
  mkdtemp,
  mkdir,
  rm,
  readFile,
  rename,
  writeFile,
  stat,
  symlink,
  chmod,
  unlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { relayTransportsFromEnvironment } from "../apps/remote-mcp/src/relay-identity.js";
import * as instance from "../apps/public-mcp-agent/src/instance.js";
import {
  AuthenticationChangeStore,
  type AuthenticationJournal,
  recoverAuthenticationChange,
} from "../deploy/scripts/authentication-change.mjs";
import type {
  authenticationChangeStatus,
  createAuthenticationChangeHost,
} from "../deploy/scripts/configure-authentication.mjs";
import {
  relayOperation,
  type RelayHost,
  type RelayInput,
} from "../deploy/scripts/relay-https-change.mjs";
import {
  relayCommand,
  relayMenu,
} from "../deploy/scripts/relay-https-command.mjs";
import type { choose } from "../deploy/scripts/server-host-cui.mjs";
import type { recordSetupAudit } from "../deploy/scripts/server-setup-audit.mjs";
import { terminalSetupText } from "../deploy/scripts/setup-messages.mjs";

const origin = "https://renderer.example.test";
const metadata = "/.well-known/oauth-protected-resource/mcp";
const parameter = `resource_metadata="${origin}${metadata}"`;
const basicMetadata = `Bearer realm="mcp", Basic realm="other", ${parameter}`;
const unit = "latex-renderer-remote-mcp.service";
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function response(url: URL) {
  const body = JSON.stringify({
    resource: origin + "/mcp",
    authorization_servers: [origin],
  });
  return Promise.resolve(
    url.pathname === "/mcp"
      ? {
          status: 401,
          headers: {
            "www-authenticate":
              'Bearer resource_metadata="' +
              origin +
              metadata +
              '", scope="mcp:read mcp:render"',
          },
          body: "{}",
        }
      : { status: 200, headers: { "content-type": "application/json" }, body },
  );
}
async function fixture(value = origin) {
  const root = await mkdtemp(join(tmpdir(), "relay-https-"));
  roots.push(root);
  const env = join(root, "renderer.env");
  const privateDir = join(root, "chatgpt");
  const relayDirectory = join(root, unit + ".d");
  const dropIn = join(relayDirectory, "90-renderer-relay-https.conf");
  const key = join(privateDir, "instance.pem");
  const store = new AuthenticationChangeStore(
    env,
    join(root, "journal"),
    process.getuid?.(),
    process.getgid?.(),
  );
  await writeFile(env, "PUBLIC_ORIGIN=" + value + "\nSECRET=private-marker\n");
  await chmod(env, 0o640);
  const host = {
    instance,
    relayDirectory,
    readRelay: vi.fn(response),
    relayAudit: vi.fn(() => "recorded"),
    preflight: vi.fn(),
    active: () => true,
    run: vi.fn(),
    requireOwner: vi.fn(),
    health: vi.fn(),
    operational: vi.fn(() => true),
    ownerUnitStatus: vi.fn<NonNullable<RelayHost["ownerUnitStatus"]>>(
      () => null,
    ),
    reloadUnits: vi.fn(),
    runOwnerUnit: vi.fn(),
    verifyRelay: vi.fn(),
    queueRecoveryActivation: vi.fn(),
  };
  const run = (input: RelayInput, release = "release") =>
    relayOperation(store, host, input, release);
  const apply = async (action: string) => {
    const { approval } = await run({ action });
    if (!approval) throw new Error("Expected a preview");
    return run({ action, approval });
  };
  return { env, store, privateDir, key, dropIn, host, run, apply };
}

async function offlineFixture(failed = false) {
  const f = await fixture();
  await f.apply("enable");
  f.host.preflight.mockClear();
  f.host.reloadUnits.mockClear();
  f.host.runOwnerUnit.mockClear();
  f.host.verifyRelay.mockClear();
  f.host.relayAudit.mockClear();
  f.host.operational.mockReturnValue(false);
  f.host.ownerUnitStatus.mockReturnValue({
    active: false,
    stopped: true,
    failed,
    enabled: "enabled",
  });
  return f;
}

describe("agent enrollment identity", () => {
  it.each(["none", "key", "both"])(
    "completes an identity interrupted after publishing %s",
    async (published) => {
      const root = await mkdtemp(join(tmpdir(), "agent-identity-"));
      roots.push(root);
      const id = instance.newInstanceId();
      let key: Buffer | undefined;
      if (published !== "none") {
        await instance.createInstance(root, id);
        key = await readFile(join(root, "instance.pem"));
        if (published === "key") await unlink(join(root, "instance-id"));
      }
      const journal = join(root, ".instance-id.pending");
      await writeFile(journal, id + "\n", { mode: 0o600 });
      const identity = await instance.ensureInstance(root);
      expect(identity.instanceId).toBe(id);
      if (key) expect(await readFile(join(root, "instance.pem"))).toEqual(key);
      await expect(stat(journal)).rejects.toMatchObject({ code: "ENOENT" });
      expect((await instance.ensureInstance(root)).instanceId).toBe(id);
    },
  );
  it("ignores an incomplete or superseded record but refuses an unexplained key", async () => {
    const root = await mkdtemp(join(tmpdir(), "agent-identity-"));
    roots.push(root);
    const journal = join(root, ".instance-id.pending");
    await writeFile(journal, "instance_", { mode: 0o600 });
    const { instanceId } = await instance.ensureInstance(root);
    await writeFile(journal, instance.newInstanceId() + "\n", { mode: 0o600 });
    expect((await instance.ensureInstance(root)).instanceId).toBe(instanceId);
    await unlink(join(root, "instance-id"));
    await expect(instance.ensureInstance(root)).rejects.toThrow("identity");
  });
});

describe("public HTTPS relay setup", () => {
  it("accepts the production host, async overrides and terminal chooser", () => {
    type Host = ReturnType<typeof createAuthenticationChangeHost>["host"];
    type OperationHost = Parameters<typeof relayOperation>[1];
    expectTypeOf<Host>().toExtend<OperationHost>();
    expectTypeOf<
      Host & {
        readRelay: typeof response;
        verifyRelay(id: string, enabled: boolean): Promise<void>;
        relayAudit: typeof recordSetupAudit;
      }
    >().toExtend<OperationHost>();
    expectTypeOf<
      ReturnType<NonNullable<RelayHost["verifyRelay"]>>
    >().toEqualTypeOf<void | Promise<void>>();

    type Status = Awaited<ReturnType<typeof authenticationChangeStatus>>;
    expectTypeOf<Exclude<Status, { format: 6 }>>().toEqualTypeOf<Pick<
      AuthenticationJournal,
      "format" | "phase"
    > | null>();
    expectTypeOf<{ format: 5; phase: "pending" }>().toExtend<Status>();
    expectTypeOf<Extract<Status, { format: 6 }>>().toEqualTypeOf<{
      format: 6;
      phase: "committed";
    }>();

    type Menu = Parameters<typeof relayMenu>;
    expectTypeOf<Menu[0]>().toEqualTypeOf<Parameters<typeof choose>[0]>();
    expectTypeOf<typeof choose>().toExtend<Menu[1]>();
  });

  it.each([
    { failed: true, external: false },
    { failed: false, external: false },
    { failed: true, external: true },
    { failed: false, external: true },
  ])(
    "persists off without starting Remote MCP (failed=$failed, external=$external)",
    async ({ failed, external }) => {
      const f = await offlineFixture(failed);
      const manual = join(f.host.relayDirectory, "20-manual.conf");
      const config = await readFile(f.dropIn, "utf8");
      if (external) await rename(f.dropIn, manual);
      const key = await stat(f.key);
      f.host.readRelay.mockRejectedValue(new Error("unreachable"));
      const plan = await f.run({ action: "disable" });
      expect(plan).toMatchObject({
        offline: true,
        units: [],
        createIdentity: false,
        reachable: false,
      });
      expect(f.host.reloadUnits).not.toHaveBeenCalled();
      expect(
        await f.run({ action: "disable", approval: String(plan.approval) }),
      ).toMatchObject({
        enabled: false,
        offline: true,
        reachable: false,
      });
      expect(f.host.preflight).toHaveBeenCalledWith(
        await f.store.environment(),
        [unit],
        { relayOnly: true },
      );
      expect(f.host.ownerUnitStatus).toHaveBeenCalledWith(unit);
      expect(f.host.reloadUnits).toHaveBeenCalledOnce();
      expect(f.host.runOwnerUnit).not.toHaveBeenCalled();
      expect(f.host.verifyRelay).not.toHaveBeenCalled();
      expect(await readFile(f.dropIn, "utf8")).toBe(
        "[Service]\nEnvironment=RENDERER_RELAY_HTTPS_ENABLED=0\n",
      );
      if (external) expect(await readFile(manual, "utf8")).toBe(config);
      expect((await stat(f.key)).ino).toBe(key.ino);
      expect(f.host.relayAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          result: "success",
          metadata: {
            scope: "relay-https",
            operation: "disable",
            createdIdentity: false,
            offline: true,
          },
        }),
      );
      expect(await f.store.journal()).toBeNull();
      f.host.operational.mockReturnValue(true);
      f.host.readRelay.mockImplementation(response);
      expect(await f.run({ action: "status" })).toMatchObject({
        enabled: false,
      });
      await f.apply("enable");
      expect(f.host.verifyRelay).toHaveBeenCalledWith(expect.any(String), true);
      if (external)
        await expect(stat(f.dropIn)).rejects.toMatchObject({ code: "ENOENT" });
      else expect(await readFile(f.dropIn, "utf8")).toBe(config);
    },
  );

  it.each([
    null,
    { active: false, failed: false, enabled: "enabled" },
    { active: true, failed: false, enabled: "enabled", stopped: false },
    { active: false, failed: true, enabled: "enabled", stopped: false },
  ])(
    "rejects ambiguous or running service state %j even with an approved preview",
    async (state) => {
      const f = await offlineFixture();
      const previous = await readFile(f.dropIn);
      const plan = await f.run({ action: "disable" });
      f.host.ownerUnitStatus.mockReturnValue(state);
      await expect(
        f.run({ action: "disable", approval: String(plan.approval) }),
      ).rejects.toMatchObject({ code: "hostNotReady" });
      expect(await readFile(f.dropIn)).toEqual(previous);
      expect(await f.store.journal()).toBeNull();
      expect(f.host.reloadUnits).not.toHaveBeenCalled();
      expect(f.host.runOwnerUnit).not.toHaveBeenCalled();
    },
  );

  it("requires fresh approval if the restart plan changes and keeps owner preflight mandatory", async () => {
    const f = await offlineFixture();
    const plan = await f.run({ action: "disable" });
    f.host.operational.mockReturnValue(true);
    await expect(
      f.run({ action: "disable", approval: String(plan.approval) }),
    ).rejects.toMatchObject({ code: "restoreChanged" });
    f.host.operational.mockReturnValue(false);
    f.host.preflight.mockRejectedValueOnce(new Error("owner"));
    await expect(f.apply("disable")).rejects.toThrow("owner");
    f.host.preflight.mockImplementationOnce(() => {
      f.host.operational.mockReturnValue(true);
    });
    await expect(f.apply("disable")).rejects.toMatchObject({
      code: "restoreChanged",
    });
    expect(await f.store.journal()).toBeNull();
    expect(f.host.reloadUnits).not.toHaveBeenCalled();
  });

  it("keeps enable strict even with a reachable public address", async () => {
    const f = await fixture();
    f.host.operational.mockReturnValue(false);
    await expect(f.apply("enable")).rejects.toMatchObject({
      code: "hostNotReady",
    });
    expect(f.host.ownerUnitStatus).not.toHaveBeenCalled();
    await expect(stat(f.key)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await f.store.journal()).toBeNull();
  });

  it.each(["wake", "unknown", "audit", "reload"])(
    "rolls back an offline disable on %s without starting the unit",
    async (reason) => {
      const f = await offlineFixture();
      const previous = await readFile(f.dropIn);
      f.host.reloadUnits.mockImplementationOnce(() => {
        if (reason === "wake") f.host.operational.mockReturnValue(true);
        if (reason === "unknown") f.host.ownerUnitStatus.mockReturnValue(null);
        if (reason === "reload") throw new Error();
      });
      if (reason === "audit") f.host.relayAudit.mockReturnValueOnce("failed");
      await expect(f.apply("disable")).rejects.toMatchObject({
        code: "relayUndo",
      });
      expect(await readFile(f.dropIn)).toEqual(previous);
      expect(f.host.runOwnerUnit).not.toHaveBeenCalled();
      expect(f.host.relayAudit).toHaveBeenLastCalledWith(
        expect.objectContaining({ result: "failure" }),
      );
      expect(await f.store.journal()).toBeNull();
    },
  );

  it("recovers pending and committed offline changes at boot without queuing activation", async () => {
    const f = await offlineFixture(true);
    const previous = await readFile(f.dropIn);
    f.host.reloadUnits.mockRejectedValue(new Error());
    await expect(f.apply("disable")).rejects.toThrow();
    expect(await f.store.journal()).toMatchObject({
      phase: "pending",
      offline: true,
    });
    f.host.reloadUnits.mockReset();
    await recoverAuthenticationChange(f.store, f.host, true);
    expect(await readFile(f.dropIn)).toEqual(previous);
    expect(await f.store.journal()).toBeNull();
    vi.spyOn(f.store, "clear").mockRejectedValueOnce(new Error());
    await expect(f.apply("disable")).rejects.toThrow();
    expect(await f.store.journal()).toMatchObject({
      phase: "committed",
      offline: true,
    });
    await recoverAuthenticationChange(f.store, f.host, true);
    expect(await f.run({ action: "status" })).toMatchObject({ enabled: false });
    expect(f.host.queueRecoveryActivation).not.toHaveBeenCalled();
    expect(f.host.runOwnerUnit).not.toHaveBeenCalled();
  });

  it.each(["restart", "readiness", "verification"])(
    "restores a healthy relay after disable fails at %s",
    async (reason) => {
      const f = await fixture();
      await f.apply("enable");
      const previous = await readFile(f.dropIn);
      f.host.runOwnerUnit.mockClear().mockImplementationOnce(() => {
        if (reason === "restart") throw new Error();
        if (reason === "readiness")
          f.host.operational.mockReturnValueOnce(false);
        if (reason === "verification")
          f.host.verifyRelay.mockRejectedValueOnce(new Error());
      });
      await expect(f.apply("disable")).rejects.toMatchObject({
        code: "relayUndo",
      });
      expect(f.host.runOwnerUnit).toHaveBeenCalledTimes(2);
      expect(f.host.ownerUnitStatus).not.toHaveBeenCalled();
      expect(f.host.verifyRelay).toHaveBeenLastCalledWith(
        expect.any(String),
        true,
      );
      expect(await readFile(f.dropIn)).toEqual(previous);
      expect(await f.store.journal()).toBeNull();
    },
  );

  it("explains an offline disable in the terminal and JSON", async () => {
    const f = await offlineFixture();
    const lines: string[] = [];
    const print = (text: string) => {
      lines.push(text);
    };
    const approval = String((await f.run({ action: "disable" })).approval);
    const ask = vi.fn(() => Promise.resolve(""));
    await relayMenu({ print, ask }, () => Promise.resolve(0), f.run);
    expect(ask.mock.calls).toEqual([["[y/N] "]]);
    expect(f.host.runOwnerUnit).not.toHaveBeenCalled();
    const plan = lines.at(-1) ?? "";
    expect(plan).not.toMatch(/[ \t]+$/m);
    expect(plan).toContain(terminalSetupText("relayDisable") + "?");
    // Unwrap only indented continuations. Compare the entire action,
    // including the retained key and the next start.
    const terminal = plan.replace(/\n +/g, " ");
    expect(terminal).toContain(terminalSetupText("relayOffline"));
    expect(lines.join("\n").replace(/\n +/g, " ")).not.toContain(
      terminalSetupText("relayKeep"),
    );
    expect(
      await relayCommand(
        ["disable", "--approval", approval, "--json"],
        print,
        f.run,
      ),
    ).toBe(0);
    expect(JSON.parse(lines.at(-1) ?? "")).toMatchObject({
      offline: true,
      enabled: false,
      message: terminalSetupText("relayOffline"),
    });
  });

  function withChallenge(challenge: string) {
    return async (url: URL) => {
      const answer = await response(url);
      return url.pathname === "/mcp"
        ? { ...answer, headers: { "www-authenticate": challenge } }
        : answer;
    };
  }

  it.each([
    `Bearer realm="mcp", ${parameter}, scope="read, write"`,
    String.raw`Basic realm="a, \"Bearer\"", bEaReR realm="one, \"two\"", ReSoUrCe_MeTaDaTa = "${origin}${metadata}", scope=read, Basic realm="other"`,
    `Negotiate abc==, Bearer ${parameter}, Negotiate`,
  ])("accepts Bearer metadata in %s", async (challenge) => {
    const f = await fixture();
    f.host.readRelay.mockImplementation(withChallenge(challenge));
    const plan = await f.run({ action: "enable" });
    expect(plan).toMatchObject({
      reachable: true,
      issue: null,
    });
    expect(plan.approval).toMatch(/\S/);
  });

  it.each([
    'Bearer resource_metadata="https://other.example.test' + metadata + '"',
    'Basic resource_metadata="' + origin + metadata + '"',
    'Bearer scope="mcp:read"',
    basicMetadata,
    String.raw`Bearer realm="mcp, resource_metadata=\"${origin}${metadata}\""`,
    `Bearer realm="mcp, ${parameter}, scope="read"`,
    `Basic realm="other, Bearer realm=mcp", ${parameter}`,
    `Bearer ${parameter}, RESOURCE_METADATA="wrong"`,
    `Bearer resource_metadata="wrong", ${parameter}`,
    `Bearer ${parameter}, Bearer ${parameter}`,
    `Bearer ${parameter}, scope="unfinished`,
    `Bearer ${parameter}suffix`,
    `Bearer resource_metadata="${origin}${metadata}?extra"`,
    `Bearer resource_metadata=${origin}${metadata}`,
    `Bearer abc==, ${parameter}`,
  ])("refuses the challenge %s", async (challenge) => {
    const f = await fixture();
    f.host.readRelay.mockImplementation(withChallenge(challenge));
    const plan = await f.run({ action: "enable" });
    expect(plan).toMatchObject({
      reachable: false,
      issue: "relayMcp",
      error: "relayMcp",
    });
    expect(plan).not.toHaveProperty("approval");
    expect(f.host.readRelay.mock.calls.map(([url]) => url.href)).toEqual([
      origin + "/mcp",
      origin + metadata,
    ]);
  });

  it("blocks an approved enable if metadata moved to Basic", async () => {
    const f = await fixture();
    const { approval } = await f.run({ action: "enable" });
    if (!approval) throw new Error("Expected a preview");
    f.host.readRelay.mockImplementation(withChallenge(basicMetadata));
    expect(await f.run({ action: "enable", approval })).toMatchObject({
      enabled: false,
      reachable: false,
      error: "relayMcp",
    });
    expect(f.host.preflight).not.toHaveBeenCalled();
    expect(f.host.runOwnerUnit).not.toHaveBeenCalled();
    await expect(stat(f.key)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(f.dropIn)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await f.store.journal()).toBeNull();
  });
  it("binds preview to the installed release and checks exactly two paths without changing files", async () => {
    const f = await fixture();
    const plan = await f.run({ action: "enable" });
    expect(plan).toMatchObject({
      reachable: true,
      enabled: false,
      createIdentity: true,
      units: [unit],
    });
    expect(f.host.readRelay.mock.calls.map(([url]) => url.href)).toEqual([
      origin + "/mcp",
      origin + metadata,
    ]);
    expect(JSON.stringify(plan)).not.toContain("private-marker");
    await expect(stat(f.privateDir)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(f.dropIn)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await f.store.journal()).toBeNull();
    const approval = String(plan.approval);
    await expect(
      f.run({ action: "enable", approval }, "other"),
    ).rejects.toMatchObject({ code: "restoreChanged" });
    await instance.createInstance(f.privateDir);
    await expect(f.run({ action: "enable", approval })).rejects.toMatchObject({
      code: "restoreChanged",
    });
    expect(f.host.reloadUnits).not.toHaveBeenCalled();
  });
  it("shares one key with subsequent agent enrollment and preserves the switch across host settings changes", async () => {
    const f = await fixture();
    const original = await f.store.environment();
    const result = await f.apply("enable");
    expect(result.enabled).toBe(true);
    const active = await instance.readInstance(f.privateDir);
    if (!active) throw new Error();
    expect((await stat(f.key)).mode & 0o777).toBe(0o600);
    const inode = (await stat(f.key)).ino;
    const text = await readFile(f.dropIn, "utf8");
    expect(text).toContain("LoadCredential=");
    expect(text).toContain("RENDERER_RELAY_INSTANCE_ID=" + active.instanceId);
    expect(f.host.runOwnerUnit).toHaveBeenCalledWith("restart", unit);
    expect(f.host.verifyRelay).toHaveBeenCalledWith(active.instanceId, true);
    expect(await f.store.environment()).toBe(original);
    expect(await f.store.journal()).toBeNull();
    await f.store.replaceEnvironment(original + "PORT=3104\n");
    expect(await f.run({ action: "status" })).toMatchObject({ enabled: true });
    await writeFile(
      join(f.privateDir, "agent.env"),
      "RENDERER_RELAY_INSTANCE_ID=" + active.instanceId + "\n",
      { mode: 0o600 },
    );
    const agent = await readFile(
      new URL(
        "../deploy/public-mcp/remote-mcp-agent.conf.example",
        import.meta.url,
      ),
      "utf8",
    );
    await writeFile(join(f.host.relayDirectory, "10-agent.conf"), agent, {
      mode: 0o644,
    });
    await f.apply("disable");
    expect(await readFile(f.dropIn, "utf8")).toContain(
      "RENDERER_RELAY_HTTPS_ENABLED=0",
    );
    expect(await f.run({ action: "status" })).toMatchObject({ enabled: false });
    await f.apply("enable");
    expect(
      await readFile(join(f.host.relayDirectory, "10-agent.conf"), "utf8"),
    ).toBe(agent);
    expect((await stat(f.key)).ino).toBe(inode);
    expect(f.host.relayAudit).toHaveBeenCalledTimes(3);
    expect(
      JSON.stringify([text, result, f.host.relayAudit.mock.calls]),
    ).not.toContain("PRIVATE KEY");
  });
  it("uses the agent identity first and switches off only public relay routes", async () => {
    const f = await fixture();
    const { instanceId } = await instance.createInstance(f.privateDir);
    const env = {
      RENDERER_RELAY_INSTANCE_ID: instanceId,
      RENDERER_RELAY_INSTANCE_KEY_FILE: f.key,
    };
    await writeFile(
      join(f.privateDir, "agent.env"),
      "RENDERER_RELAY_INSTANCE_ID=" + instanceId + "\n",
      { mode: 0o600 },
    );
    expect(await f.run({ action: "enable" })).toMatchObject({
      createIdentity: false,
    });
    await f.apply("enable");
    expect(await readFile(f.dropIn, "utf8")).toContain(instanceId);
    expect(relayTransportsFromEnvironment(origin, env)).toMatchObject({
      instanceId,
      https: { instance: { id: instanceId } },
    });
    expect(
      relayTransportsFromEnvironment(origin, {
        ...env,
        RENDERER_RELAY_HTTPS_ENABLED: "0",
      }),
    ).toEqual({ instanceId, https: undefined });
  });
  it("completes an interrupted key publication without replacing the key", async () => {
    const f = await fixture();
    const { instanceId } = await instance.createInstance(f.privateDir);
    await unlink(join(f.privateDir, "instance-id"));
    const ino = (await stat(f.key)).ino;
    await f.store.initialize();
    const journal = {
      format: 5 as const,
      action: "enable",
      before: "absent",
      after: "enabled",
      created: true,
      id: instanceId,
      phase: "pending" as const,
      external: false,
    };
    await f.store.saveJournal(journal);
    await recoverAuthenticationChange(f.store, f.host);
    expect((await instance.readInstance(f.privateDir))?.instanceId).toBe(
      instanceId,
    );
    expect((await stat(f.key)).ino).toBe(ino);
    expect(await f.run({ action: "status" })).toMatchObject({ enabled: false });
  });
  it("adopts a manual drop-in, including a custom credential name, and can switch off while unreachable", async () => {
    const f = await fixture();
    const { instanceId } = await instance.createInstance(f.privateDir);
    const ino = (await stat(f.key)).ino;
    await mkdir(f.host.relayDirectory, { mode: 0o755 });
    const manual = join(f.host.relayDirectory, "20-public-https-relay.conf");
    const config =
      '[Service]\nEnvironment="RENDERER_RELAY_INSTANCE_ID=' +
      instanceId +
      '"\nLoadCredential=relay-key:/etc/latex-renderer/chatgpt/instance.pem\nEnvironment=RENDERER_RELAY_INSTANCE_KEY_FILE=%d/relay-key\n';
    await writeFile(manual, config, { mode: 0o644 });
    expect(await f.run({ action: "enable" })).toMatchObject({
      enabled: true,
      unchanged: true,
    });
    f.host.readRelay.mockRejectedValue(new Error("private-marker"));
    expect(await f.apply("disable")).toMatchObject({
      enabled: false,
      reachable: false,
      issue: "relayUnavailable",
    });
    expect(await f.run({ action: "enable" })).toMatchObject({
      error: "relayUnavailable",
    });
    f.host.readRelay.mockImplementation(response);
    await f.apply("enable");
    expect((await stat(f.key)).ino).toBe(ino);
    expect(await readFile(manual, "utf8")).toBe(config);
  });
  it.each([
    "http://host.example",
    origin + ":8443",
    origin + "/other",
    "https://127.0.0.1",
    "https://localhost",
    "https://user@host.example",
  ])("skips requests for %s", async (value) => {
    const f = await fixture(value);
    expect(await f.run({ action: "enable" })).toMatchObject({
      error: "relayOrigin",
    });
    expect(f.host.readRelay).not.toHaveBeenCalled();
  });
  it.each(["/mcp", metadata])(
    "rejects redirects and wrong metadata at %s",
    async (path) => {
      const f = await fixture();
      f.host.readRelay.mockImplementation(async (url) => {
        const result = await response(url);
        if (url.pathname === path) {
          if (path === metadata)
            result.body = JSON.stringify({
              resource: "https://other.example/mcp",
            });
          else result.status = 302;
        }
        return result;
      });
      expect(await f.run({ action: "status" })).toMatchObject({
        reachable: false,
        issue: path === metadata ? "relayMetadata" : "relayMcp",
      });
      expect(f.host.readRelay).toHaveBeenCalledTimes(2);
    },
  );
  it.each(["missing", "symlink", "readable", "mismatch"])(
    "refuses an unsafe or inconsistent identity (%s)",
    async (problem) => {
      const f = await fixture();
      await instance.createInstance(f.privateDir);
      if (problem === "missing")
        await unlink(join(f.privateDir, "instance-id"));
      if (problem === "symlink") {
        await unlink(f.key);
        await symlink(f.env, f.key);
      }
      if (problem === "readable") await chmod(f.key, 0o644);
      if (problem === "mismatch")
        await writeFile(
          join(f.privateDir, "agent.env"),
          "RENDERER_RELAY_INSTANCE_ID=" + instance.newInstanceId(),
          { mode: 0o600 },
        );
      await expect(f.run({ action: "enable" })).rejects.toMatchObject({
        code: "relayIdentity",
      });
      expect(f.host.runOwnerUnit).not.toHaveBeenCalled();
    },
  );
  it("rolls back on a failed restart, retains the new identity and records the failure", async () => {
    const f = await fixture();
    f.host.runOwnerUnit.mockRejectedValueOnce(new Error());
    await expect(f.apply("enable")).rejects.toMatchObject({
      code: "relayUndo",
    });
    expect(f.host.runOwnerUnit).toHaveBeenCalledTimes(2);
    expect(f.host.relayAudit).toHaveBeenCalledWith(
      expect.objectContaining({ result: "failure" }),
    );
    expect(await f.store.journal()).toBeNull();
    expect(await f.run({ action: "enable" })).toMatchObject({
      enabled: false,
      createIdentity: false,
    });
  });
  it("restores the previous setting when the audit write fails", async () => {
    const f = await fixture();
    await f.apply("enable");
    const previous = await readFile(f.dropIn, "utf8");
    f.host.relayAudit.mockReturnValueOnce("failed");
    await expect(f.apply("disable")).rejects.toMatchObject({
      code: "relayUndo",
    });
    expect(await readFile(f.dropIn, "utf8")).toBe(previous);
    expect(await f.store.journal()).toBeNull();
  });
  it("resumes a pending rollback after boot and leaves a committed switch alone", async () => {
    const f = await fixture();
    await f.apply("enable");
    f.host.runOwnerUnit.mockRejectedValue(new Error());
    await expect(f.apply("disable")).rejects.toThrow();
    expect(await f.store.journal()).toMatchObject({
      format: 5,
      phase: "pending",
    });
    expect(JSON.stringify(await f.store.journal())).not.toContain(
      "PRIVATE KEY",
    );
    await recoverAuthenticationChange(f.store, f.host, true);
    expect(f.host.queueRecoveryActivation).toHaveBeenCalledOnce();
    expect(await f.store.journal()).toMatchObject({
      phase: "restoring-activation",
    });
    f.host.runOwnerUnit.mockReset();
    await recoverAuthenticationChange(f.store, f.host, false, true);
    expect(await f.run({ action: "status" })).toMatchObject({ enabled: true });
    vi.spyOn(f.store, "clear").mockRejectedValueOnce(new Error());
    await expect(f.apply("disable")).rejects.toThrow();
    expect(await f.store.journal()).toMatchObject({ phase: "committed" });
    await recoverAuthenticationChange(f.store, f.host);
    expect(await f.run({ action: "status" })).toMatchObject({ enabled: false });
  });
  it("uses the same preview in JSON and the terminal and rejects custom targets", async () => {
    const f = await fixture();
    const lines: string[] = [];
    const print = (s: string) => {
      lines.push(s);
    };
    expect(await relayCommand(["enable", "--json"], print, f.run)).toBe(0);
    const { approval } = JSON.parse(lines.join("")) as { approval: string };
    expect(approval).toMatch(/^[a-f0-9]{64}$/);
    expect(
      await relayCommand(
        ["status", "--origin", "https://other.example", "--json"],
        print,
        f.run,
      ),
    ).toBe(2);
    lines.length = 0;
    await relayMenu(
      { print, ask: () => Promise.resolve("wrong") },
      () => Promise.resolve(0),
      f.run,
    );
    expect(f.host.runOwnerUnit).not.toHaveBeenCalled();
    await relayMenu(
      { print, ask: () => Promise.resolve("y") },
      () => Promise.resolve(0),
      f.run,
    );
    expect(f.host.runOwnerUnit).toHaveBeenCalledOnce();
    expect(lines.join(" ")).not.toContain(approval);
    expect(lines.join(" ")).not.toMatch(/PRIVATE KEY|private-marker/);
  });
});
