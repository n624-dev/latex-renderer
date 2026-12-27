import {
  mkdtemp,
  mkdir,
  rm,
  readFile,
  writeFile,
  stat,
  symlink,
  chmod,
  unlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { relayTransportsFromEnvironment } from "../apps/remote-mcp/src/relay-identity.js";
import * as instance from "../apps/public-mcp-agent/src/instance.js";
import {
  AuthenticationChangeStore,
  recoverAuthenticationChange,
} from "../deploy/scripts/authentication-change.mjs";
import {
  relayOperation,
  type RelayInput,
} from "../deploy/scripts/relay-https-change.mjs";
import {
  relayCommand,
  relayMenu,
} from "../deploy/scripts/relay-https-command.mjs";

const origin = "https://renderer.example.test";
const metadata = "/.well-known/oauth-protected-resource/mcp";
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
    operational: () => true,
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
  it.each([
    'Bearer resource_metadata="https://other.example.test' + metadata + '"',
    'Basic resource_metadata="' + origin + metadata + '"',
    'Bearer scope="mcp:read"',
  ])("refuses the challenge %s", async (challenge) => {
    const f = await fixture();
    f.host.readRelay.mockImplementation(async (url) => {
      const answer = await response(url);
      return url.pathname === "/mcp"
        ? { ...answer, headers: { "www-authenticate": challenge } }
        : answer;
    });
    expect(await f.run({ action: "enable" })).toMatchObject({
      reachable: false,
      issue: "relayMcp",
    });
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
    await writeFile(join(f.host.relayDirectory, "10-agent.conf"), agent);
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
    await mkdir(f.host.relayDirectory);
    const manual = join(f.host.relayDirectory, "20-public-https-relay.conf");
    const config =
      '[Service]\nEnvironment="RENDERER_RELAY_INSTANCE_ID=' +
      instanceId +
      '"\nLoadCredential=relay-key:/etc/latex-renderer/chatgpt/instance.pem\nEnvironment=RENDERER_RELAY_INSTANCE_KEY_FILE=%d/relay-key\n';
    await writeFile(manual, config);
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
    await relayMenu(
      { print, ask: () => Promise.resolve("wrong") },
      () => Promise.resolve(0),
      f.run,
    );
    expect(f.host.runOwnerUnit).not.toHaveBeenCalled();
    await relayMenu(
      { print, ask: () => Promise.resolve(approval) },
      () => Promise.resolve(0),
      f.run,
    );
    expect(f.host.runOwnerUnit).toHaveBeenCalledOnce();
    expect(lines.join(" ")).not.toMatch(/PRIVATE KEY|private-marker/);
  });
});
