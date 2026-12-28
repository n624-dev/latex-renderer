import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createInstance,
  ensureInstance,
  newInstanceId,
  newInstanceKey,
  readInstance,
  recoverInstance,
} from "../apps/public-mcp-agent/src/instance.js";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, lstat: vi.fn(fs.lstat), link: vi.fn(fs.link) };
});

const actual = await vi.importActual<typeof fs>("node:fs/promises");

const id = newInstanceId();
const gateway = vi.fn(() => Promise.reject(new Error("offline")));
let root: string;
const file = (name: string) => join(root, name);
const write = (name: string, value: string | Buffer) =>
  fs.writeFile(file(name), value, { flag: "wx", mode: 0o600 });
const legacy = () => write("instance-id", id + "\n");
const key = () => newInstanceKey().export({ type: "pkcs8", format: "pem" });

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "agent-identity-"));
  vi.stubGlobal("fetch", gateway);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

// Exercise the lock and cleanup in the CLI, stopping at the first HTTP call.
async function connect() {
  vi.resetModules();
  const argv = process.argv;
  try {
    process.argv = [
      process.execPath,
      "setup.js",
      "--connect",
      "https://gateway.example",
      root,
    ];
    await import("../apps/public-mcp-agent/src/setup.js");
  } finally {
    process.argv = argv;
  }
}

describe("interrupted rc.3 agent enrollment", () => {
  it("resumes only during enrollment and keeps both files across retries", async () => {
    await legacy();
    const original = await fs.lstat(file("instance-id"));
    await expect(readInstance(root)).rejects.toThrow("identity");
    await expect(createInstance(root, id)).rejects.toThrow("identity");
    await expect(recoverInstance(root, id)).rejects.toThrow("identity");
    await fs.mkdir(file(".enrollment"), { mode: 0o700 });
    await expect(connect()).rejects.toThrow("in progress");
    expect((await fs.readdir(root)).sort()).toEqual([
      ".enrollment",
      "instance-id",
    ]);
    await fs.rmdir(file(".enrollment"));

    await expect(connect()).rejects.toThrow("offline");
    const pem = await fs.readFile(file("instance.pem"));
    const info = await fs.lstat(file("instance.pem"));
    expect(info.mode & 0o7777).toBe(0o600);
    expect(info.uid).toBe(original.uid);
    expect(info.nlink).toBe(1);
    await expect(connect()).rejects.toThrow("offline");
    expect(gateway).toHaveBeenCalledTimes(2);
    expect(await readInstance(root)).toMatchObject({
      instanceId: id,
      instancePrivateKey: { asymmetricKeyType: "ed25519" },
    });
    expect(await fs.readFile(file("instance-id"), "utf8")).toBe(id + "\n");
    expect(await fs.lstat(file("instance-id"))).toMatchObject({
      ino: original.ino,
      uid: original.uid,
      mode: original.mode,
      nlink: 1,
    });
    expect((await fs.lstat(file("instance.pem"))).ino).toBe(info.ino);
    expect(await fs.readFile(file("instance.pem"))).toEqual(pem);
    expect(
      (await fs.readdir(root)).filter((name) => name.startsWith(".")),
    ).toEqual([]);
  });

  it.each(["before", "after"])(
    "can retry a second interruption %s linking the key",
    async (when) => {
      await legacy();
      const temp = ".legacy-" + id + ".instance.pem";
      const pem = key();
      await write(temp, when === "before" ? "partial" : pem);
      if (when === "after") await fs.link(file(temp), file("instance.pem"));
      await expect(connect()).rejects.toThrow("offline");
      expect((await readInstance(root))?.instanceId).toBe(id);
      if (when === "after")
        expect(await fs.readFile(file("instance.pem"), "utf8")).toBe(pem);
      await expect(fs.lstat(file(temp))).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it("does not replace a key published by a concurrent writer", async () => {
    await legacy();
    await fs.mkdir(file(".enrollment"), { mode: 0o700 });
    const winner = key();
    vi.mocked(fs.link).mockImplementationOnce(async (from, to) => {
      await write("instance.pem", winner);
      await actual.link(from, to);
    });
    await expect(ensureInstance(root)).rejects.toMatchObject({
      code: "EEXIST",
    });
    expect(await fs.readFile(file("instance.pem"), "utf8")).toBe(winner);
    expect((await ensureInstance(root)).instanceId).toBe(id);
  });

  it.each([
    "agent.env",
    "agent.env.pending",
    "agent.pem",
    "agent.pem.pending",
    "admin-secret",
    "local-secret",
    "agent-limits.env",
    ".instance-id.pending",
    "instance.pem.backup",
  ])("leaves %s intact and refuses on every attempt", async (name) => {
    await legacy();
    const content =
      name === ".instance-id.pending"
        ? newInstanceId() + "\n"
        : "RENDERER_RELAY_INSTANCE_ID=" + id + "\n";
    await write(name, content);
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(connect()).rejects.toThrow("identity");
      expect((await fs.readdir(root)).sort()).toEqual(
        ["instance-id", name].sort(),
      );
      expect(await fs.readFile(file(name), "utf8")).toBe(content);
    }
    expect(gateway).not.toHaveBeenCalled();
  });

  it("refuses a new identity when only staged registration remains", async () => {
    await write("agent.env.pending", "staged");
    await expect(connect()).rejects.toThrow("identity");
    expect(await fs.readdir(root)).toEqual(["agent.env.pending"]);
  });

  it("preserves even a matching journal with an unexplained ID and no key", async () => {
    await legacy();
    await write(".instance-id.pending", id + "\n");
    await expect(ensureInstance(root)).rejects.toThrow("identity");
    expect((await fs.readdir(root)).sort()).toEqual([
      ".instance-id.pending",
      "instance-id",
    ]);
  });

  it("rejects a private ID owned by a different user", async () => {
    await legacy();
    vi.mocked(fs.lstat).mockImplementation(async (path) => {
      const info = await actual.lstat(path);
      if (path === file("instance-id")) info.uid++;
      return info;
    });
    await expect(ensureInstance(root)).rejects.toThrow("identity");
    expect(await fs.readdir(root)).toEqual(["instance-id"]);
  });

  it("refuses a possible relay-only installation even without agent files", async () => {
    await legacy();
    const installed = "/etc/latex-renderer/chatgpt";
    const overrides = "/etc/systemd/system/latex-renderer-remote-mcp.service.d";
    const missing = Object.assign(new Error("missing"), { code: "ENOENT" });
    vi.resetModules();
    vi.doMock("node:fs/promises", () => ({
      realpath: () => Promise.resolve(installed),
      lstat: (path: string) => {
        if (path === installed || path === overrides) return actual.lstat(root);
        if (path === join(installed, "instance-id"))
          return actual.lstat(file("instance-id"));
        return Promise.reject(missing);
      },
      readFile: () => Promise.resolve(Buffer.from(id + "\n")),
      readdir: (path: string) =>
        Promise.resolve(
          path === overrides
            ? ["90-renderer-relay-https.conf"]
            : [".enrollment", "instance-id"],
        ),
    }));
    try {
      const instance = await import("../apps/public-mcp-agent/src/instance.js");
      await expect(instance.ensureInstance(installed)).rejects.toThrow(
        "identity",
      );
    } finally {
      vi.doUnmock("node:fs/promises");
      vi.resetModules();
    }
  });

  it.each(["", "invalid\n", id, id + "\r\n", id + "\n\n", " " + id + "\n"])(
    "refuses a noncanonical ID %j",
    async (value) => {
      await write("instance-id", value);
      await expect(connect()).rejects.toThrow("identity");
      expect(await fs.readdir(root)).toEqual(["instance-id"]);
      expect(await fs.readFile(file("instance-id"), "utf8")).toBe(value);
    },
  );

  it.each(["public", "read-only", "symlink", "hard link", "directory"])(
    "refuses an unsafe ID (%s)",
    async (kind) => {
      const path = file("instance-id");
      await legacy();
      if (kind === "public") await fs.chmod(path, 0o644);
      if (kind === "read-only") await fs.chmod(path, 0o400);
      if (kind === "symlink") {
        await fs.rename(path, file("target"));
        await fs.symlink(file("target"), path);
      }
      if (kind === "hard link") await fs.link(path, file("alias"));
      if (kind === "directory") await fs.chmod(root, 0o755);
      await expect(ensureInstance(root)).rejects.toThrow("identity");
      await expect(fs.lstat(file("instance.pem"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it("leaves a damaged key and staged environment untouched", async () => {
    await legacy();
    await write("instance.pem", "damaged");
    await write("agent.env.pending", "staged");
    await expect(connect()).rejects.toThrow();
    expect(await fs.readFile(file("instance.pem"), "utf8")).toBe("damaged");
    expect(await fs.readFile(file("agent.env.pending"), "utf8")).toBe("staged");
    expect(gateway).not.toHaveBeenCalled();
  });

  it("preserves a dangling key symlink and refuses to fill its target", async () => {
    await legacy();
    await fs.symlink("missing", file("instance.pem"));
    await expect(connect()).rejects.toThrow("identity");
    expect(await fs.readlink(file("instance.pem"))).toBe("missing");
    expect((await fs.readdir(root)).sort()).toEqual([
      "instance-id",
      "instance.pem",
    ]);
  });

  it("keeps a valid shared pair and permits stale staging cleanup", async () => {
    await createInstance(root, id);
    await fs.chmod(file("instance-id"), 0o644);
    const pem = await fs.readFile(file("instance.pem"));
    await write("agent.env", "RENDERER_RELAY_INSTANCE_ID=" + id + "\n");
    await write("agent.env.pending", "staged");
    await expect(connect()).rejects.toThrow("offline");
    expect((await readInstance(root))?.instanceId).toBe(id);
    expect(await fs.readFile(file("instance.pem"))).toEqual(pem);
    await expect(fs.lstat(file("agent.env.pending"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
