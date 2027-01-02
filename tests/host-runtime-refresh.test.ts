import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Run the selected release entry with the real lock proof and installation
// store. No fallback to host files, services, SQLite or subprocesses.
const root = "/opt/latex-renderer/host-runtime";
const active = root + "/active";
const confirmed = root + "/confirmed";
const prior = "node-24.0.0-corepack-0.34.6";
const trial = "node-24.0.1-corepack-0.34.6";
const mutation = "/run/latex-renderer-mutation";
const transaction = "/etc/latex-renderer/installation-transaction";
const setup = transaction + "/journal.json";
const ingress = transaction + "/ingress-reload.json";
const staging = ".server-setup-tmp";
const manager = "latex-renderer-image-manager.service";
const directory = {
  isDirectory: () => true,
  uid: 0,
  gid: 0,
  mode: 0o755,
  dev: 1,
  ino: 2,
  ctimeMs: 3,
};
const file = {
  isFile: () => true,
  uid: 0n,
  gid: 7n,
  nlink: 1n,
  mode: 0o440n,
  dev: 1n,
  ino: 42n,
};
const node = { ...file, mode: 0o755n, ino: 43n };
const entries = new Map<string, unknown>();
const links = new Map<string, string>();
const effects: string[] = [];
const event = vi.fn<(step: string) => void>();
const unexpected = vi.fn<() => never>(() => {
  throw new Error("Unexpected host access");
});
let held = false;
let descriptor = "";
let executable = node;

vi.mock("node:fs/promises", () => ({
  lstat(path: string) {
    if (path.startsWith(transaction)) {
      expect(held).toBe(true);
      event(path);
    }
    if (links.has(path))
      return Promise.resolve({ uid: 0, isSymbolicLink: () => true });
    if (entries.has(path)) return Promise.resolve(entries.get(path));
    return Promise.reject(
      Object.assign(new Error("absent"), {
        code: "ENOENT",
        syscall: "lstat",
        path,
      }),
    );
  },
  realpath: (path: string) => path,
  readlink: (path: string) => Promise.resolve(links.get(path)),
  readdir(path: string) {
    expect(path).toBe(root);
    return [prior, ".runtime-stage-ABC123"].filter((name) =>
      entries.has(root + "/" + name),
    );
  },
  stat(path: string) {
    if (path === "/proc/self/exe") return executable;
    if (path !== "/proc/self/fd/17") return unexpected();
    return file;
  },
  readFile(path: string) {
    if (path !== "/proc/self/fdinfo/17") return unexpected();
    expect(held).toBe(true);
    return descriptor;
  },
  open(path: string) {
    if (path !== mutation + "/mutation.lock") return unexpected();
    return { stat: () => file, close: () => event("close proof") };
  },
  rm(path: string) {
    effects.push("remove " + path);
    entries.delete(path);
  },
  mkdir: unexpected,
  rename: unexpected,
  unlink: unexpected,
}));
vi.mock("../deploy/scripts/inherited-mutation-lock.mjs", () => ({
  acquireInheritedMutationLock() {
    expect(held).toBe(false);
    held = true;
    event("acquire");
    return {
      fd: 17,
      release() {
        held = false;
        event("release");
      },
    };
  },
  acquireInheritedMutationLockForPath(path: string) {
    expect(path).toBe(root);
    expect(held).toBe(true);
    event("activation");
    return { release: () => event("release activation") };
  },
}));
vi.mock("../deploy/scripts/updater-slot-entry.mjs", () => ({
  tryCollectionLock() {
    event("collection");
    return { close: () => event("release collection") };
  },
}));
vi.mock("../deploy/scripts/host-runtime-generation.mjs", async (load) => ({
  ...(await load<
    typeof import("../deploy/scripts/host-runtime-generation.mjs")
  >()),
  stageHostRuntime() {
    effects.push("stage");
    return trial;
  },
  replaceHostRuntimeLink(path: string, target: string) {
    expect(held).toBe(true);
    effects.push(path + " -> " + target);
    links.set(path, target);
    event("published " + path);
  },
  recordHostRuntimeResult(_: string, value: { status: string }) {
    effects.push(value.status);
  },
}));
vi.mock("../deploy/scripts/server-toolchain-status.mjs", () => ({
  serverToolchainStatus: () => ({ apt: { status: "available" } }),
}));
vi.mock("../deploy/scripts/http-services.mjs", () => ({
  HTTP_SERVICE_PORTS: {},
}));
vi.mock("node:sqlite", () => ({
  DatabaseSync: class {
    prepare() {
      return { get: () => undefined };
    }
    close() {}
  },
}));
vi.mock("node:child_process", () => ({
  spawn: unexpected,
  spawnSync: unexpected,
  execFileSync(command: string, args: string[]) {
    event(command);
    if (command === "/usr/bin/dpkg-query") return "installed";
    if (command === "/usr/local/bin/node") return "v24.0.0";
    if (command === "/usr/bin/systemctl") {
      if (args[0] === "show" && args.includes("--value")) return "123";
      if (args[0] === "show")
        return links.has("/proc/123/exe")
          ? "Id=" + manager + "\nMainPID=123"
          : "";
      if (args[0] === "restart" && args[1] === manager) {
        effects.push("restart");
        event("restart");
        return "";
      }
      if (args[0] === "is-active" && args[1] === manager) return "active";
    }
    return unexpected();
  },
}));
vi.mock("../deploy/scripts/is-main-module.mjs", () => ({
  isMainModule: () => true,
}));

async function launch(...args: string[]) {
  vi.resetModules();
  const argv = process.argv;
  try {
    process.argv = [process.execPath, "refresh-host-runtime.mjs", ...args];
    await import("../deploy/scripts/refresh-host-runtime.mjs");
  } finally {
    process.argv = argv;
    expect(held).toBe(false);
    expect(event).toHaveBeenLastCalledWith("release");
  }
}
beforeEach(() => {
  vi.spyOn(process, "getuid").mockReturnValue(0);
  vi.spyOn(console, "log").mockImplementation(() => {});
  descriptor = "lock: 1: FLOCK ADVISORY WRITE 100 00:01:42 0 EOF";
  executable = node;
  for (const path of [
    "/",
    "/etc",
    "/etc/latex-renderer",
    "/run",
    root,
    root + "/" + prior,
    root + "/" + trial,
    root + "/.runtime-stage-ABC123",
  ])
    entries.set(path, directory);
  entries.set(transaction, { ...directory, mode: 0o700 });
  entries.set(mutation, { ...directory, uid: 0n, gid: 7n, mode: 0o750n });
  entries.set(mutation + "/mutation.lock", file);
  entries.set(root + "/" + prior + "/bin/node", node);
  links.set("/usr/local/bin/node", active + "/bin/node");
  links.set("/usr/local/bin/corepack", active + "/corepack/dist/corepack.js");
  links.set(confirmed, prior);
  links.set(active, prior);
});
afterEach(() => {
  expect(unexpected).not.toHaveBeenCalled();
  event.mockReset();
  entries.clear();
  links.clear();
  effects.length = 0;
  vi.restoreAllMocks();
});

it.each([setup, setup + staging, ingress, ingress + staging])(
  "defers even interrupted refresh on %s, then allows only active repair at boot",
  async (path) => {
    links.set(active, trial);
    const pending = { opaque: true };
    event.mockImplementation((step) => {
      if (step === "acquire") entries.set(path, pending);
    });
    await launch();
    expect(event).toHaveBeenCalledWith(path);
    expect(event).not.toHaveBeenCalledWith("activation");
    expect(effects).toEqual([]);
    expect(links.get(active)).toBe(trial);
    await launch("--recover");
    expect(event).toHaveBeenCalledWith("release activation");
    await launch("--recover");
    expect(effects).toEqual([active + " -> " + prior]);
    expect(links.get(confirmed)).toBe(prior);
    expect(entries.get(path)).toBe(pending);
    expect(event).not.toHaveBeenCalledWith("/usr/bin/dpkg-query");
    expect(event).not.toHaveBeenCalledWith("/usr/bin/systemctl");
  },
);

it("leaves clean boot available and retries normally once the interruption is cleared", async () => {
  entries.set(ingress, file);
  await launch("--recover");
  await launch();
  expect(effects).toEqual([]);
  expect(event).not.toHaveBeenCalledWith("collection");
  expect(event).not.toHaveBeenCalledWith("/usr/bin/dpkg-query");
  entries.delete(ingress);
  await launch();
  expect(effects).toEqual([
    "remove " + root + "/.runtime-stage-ABC123",
    "stage",
    active + " -> " + trial,
    confirmed + " -> " + trial,
    "applied",
  ]);
});

it("refuses unsafe parents, uncertain absence and a substituted lock before changes", async () => {
  entries.set(transaction, { ...directory, mode: 0o750 });
  await launch();
  entries.set(transaction, { ...directory, mode: 0o700 });
  event.mockImplementation((step) => {
    if (step === ingress) throw Object.assign(new Error(), { code: "ENOENT" });
  });
  await launch();
  event.mockReset();
  entries.set(mutation + "/mutation.lock", { ...file, ino: 88n });
  await expect(launch()).rejects.toThrow(/identity/);
  expect(effects).toEqual([]);
});

it("closes a collection pin on late conflict and never stages a generation", async () => {
  event.mockImplementation((step) => {
    if (step === "collection") entries.set(ingress + staging, file);
  });
  await launch();
  expect(event).toHaveBeenCalledWith("release collection");
  expect(effects).toEqual([]);
});

it("retains a trial interrupted before confirmation and never rewrites confirmed on boot", async () => {
  event.mockImplementation((step) => {
    if (step === "published " + active) entries.set(ingress, file);
  });
  await launch();
  expect(links.get(active)).toBe(trial);
  expect(links.get(confirmed)).toBe(prior);
  expect(effects.at(-1)).toBe(active + " -> " + trial);
  effects.length = 0;
  await launch("--recover");
  expect(effects).toEqual([active + " -> " + prior]);
  expect(entries.get(ingress)).toBe(file);
});

it("does not enter rollback when proof is lost during service checks", async () => {
  links.set("/proc/123/exe", "/usr/local/bin/node");
  event.mockImplementation((step) => {
    if (step === "restart") descriptor = "";
  });
  await expect(launch()).rejects.toThrow(/exclusive/);
  expect(effects.slice(-2)).toEqual([active + " -> " + trial, "restart"]);
  expect(links.get(confirmed)).toBe(prior);
  expect(event).toHaveBeenCalledWith("release activation");
});

it("records a clean boot rollback without restarting services or preparing a new generation", async () => {
  links.set(active, trial);
  await launch("--recover");
  expect(effects).toEqual([active + " -> " + prior, "rolled-back"]);
  expect(event).not.toHaveBeenCalledWith("/usr/bin/systemctl");
});

it("does not migrate direct launchers when setup appears during the final busy check", async () => {
  links.delete(confirmed);
  links.delete(active);
  links.set("/usr/local/bin/node", root + "/bin/node");
  links.set("/usr/local/bin/corepack", root + "/corepack/dist/corepack.js");
  const original = new Map(links);
  event.mockImplementation((step) => {
    if (step === "activation") entries.set(setup, file);
  });
  await launch();
  expect(event).toHaveBeenCalledWith("release activation");
  expect(links).toEqual(original);
  expect(effects.at(-1)).toBe("stage");
});

it("refuses a shared lock or changed confirmed executable even for boot repair", async () => {
  links.set(active, trial);
  descriptor = descriptor.replace("WRITE", "READ");
  await expect(launch("--recover")).rejects.toThrow(/exclusive/);
  descriptor = descriptor.replace("READ", "WRITE");
  executable = { ...node, ino: 88n };
  await expect(launch("--recover")).rejects.toThrow(/confirmed boot runtime/);
  expect(event).toHaveBeenCalledWith("release activation");
  expect(effects).toEqual([]);
});
