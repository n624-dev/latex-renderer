import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  createIngressReload,
  ingressCommandRunner,
} from "../deploy/scripts/ingress-reload-production.mjs";
import { withInheritedMutationLock } from "../deploy/scripts/inherited-mutation-lock.mjs";
import { installationStore } from "../deploy/scripts/server-install-files.mjs";
import { validateServerIngressReview } from "../packages/server-setup-core/src/ingress-review.mjs";
import {
  disableIngressRecord,
  generateManagedIngressFiles,
  matchingIngressRecord,
} from "../packages/server-setup-core/src/ingress-management.mjs";
import {
  handoff,
  historical,
  old,
  previous,
  reloadFixture,
} from "./fixtures/ingress-reload-host.js";
import { custom, lan, snapshot, unit } from "./fixtures/online-ingress.js";
import { ingressTlsFixture } from "./fixtures/server-ingress.js";

// Keep the real store's legacy journal checks off the host filesystem.
const legacy = "/etc/latex-renderer/installation-transaction/journal.json";
const journal = legacy.replace("journal.json", "ingress-reload.json");
const suffix = ".server-setup-tmp";
let conflict: string | undefined;
vi.mock("node:fs/promises", async (load) => ({
  ...(await load<typeof import("node:fs/promises")>()),
  lstat(path: string) {
    if (path !== legacy && path !== legacy + suffix)
      throw new Error("Unexpected stat");
    if (path === conflict) return Promise.resolve({});
    return Promise.reject(
      Object.assign(new Error("Absent"), { code: "ENOENT" }),
    );
  },
}));

let tls: ReturnType<typeof ingressTlsFixture>;
beforeAll(() => {
  tls = ingressTlsFixture();
  return tls.cleanup;
});
beforeEach(() => {
  conflict = undefined;
});

const { config, record } = snapshot(custom);
const inode = { dev: 7n, ino: 9n };
type Adapter = NonNullable<Parameters<typeof createIngressReload>[1]>;
function fixture(automatic = false, fault = "") {
  const f = reloadFixture(tls, automatic, fault);
  const { files, source, state } = f;
  const review = automatic ? lan : custom;
  const original = historical(automatic);
  files.set(config.path, original);
  files.set(record.path, matchingIngressRecord(review, original));
  files.set(journal, null);
  const setup = installationStore(901);
  vi.spyOn(setup, "privateRoot").mockResolvedValue();
  vi.spyOn(setup, "read").mockImplementation(source.read.bind(source));
  const writes = vi
    .spyOn(setup, "write")
    .mockImplementation(async (slot, bytes, rename, unlink) => {
      if (bytes === null) await unlink?.();
      else {
        files.set(slot.path + suffix, bytes);
        await rename?.();
        files.delete(slot.path + suffix);
      }
      files.set(slot.path, bytes);
    });
  const release = vi.fn(() => Promise.resolve());
  const close = vi.fn(() => Promise.resolve());
  const override = vi.fn<() => boolean | undefined>(source.manualOverride);
  const exec = vi.fn<NonNullable<Parameters<typeof ingressCommandRunner>[0]>>(
    (path, args, options) => {
      if (path === "/usr/bin/id") return "900\n";
      return source.run(path, args, { timeout: Number(options.timeout) });
    },
  );
  f.request.mockImplementation(() => {
    state.worker = "125";
    return "";
  });
  const io = {
    euid: () => 0,
    acquireMutationLock: vi.fn(() => Promise.resolve({ fd: 17, release })),
    guardHostMutation: vi.fn((lock: unknown) => Promise.resolve(lock)),
    heldMutationIdentity: vi.fn<() => Promise<typeof inode | null>>(() =>
      Promise.resolve(inode),
    ),
    openHostMutationLockForPath: vi.fn(() =>
      Promise.resolve({ stat: () => Promise.resolve(inode), close }),
    ),
    authenticationChangeStatus: vi.fn<() => Promise<unknown>>(() =>
      Promise.resolve(null),
    ),
    installationStore: vi.fn(() => setup),
    run: ingressCommandRunner(exec),
    checkIngressCandidate: vi.fn<() => Promise<unknown>>(() =>
      Promise.resolve(),
    ),
    checkLanBridge: vi.fn(() => Promise.resolve({ coverage: "verified" })),
    transport: {
      proc: source.proc,
      interfaces: source.interfaces,
      connect: source.connect,
      tlsConnect: source.tlsConnect,
      request: source.request.bind(source),
      pause: source.pause,
      now: source.now,
    },
  };
  const factory = createIngressReload(override, io as unknown as Adapter);
  return { ...f, factory, io, writes, exec, release, close, override };
}

it.each([false, true])(
  "commits under one lock and discards evidence across calls (automatic %s)",
  async (automatic) => {
    const {
      io,
      factory,
      files,
      request,
      transport,
      state,
      release,
      properties,
    } = fixture(automatic);
    const review = automatic ? lan : custom;
    const target = generateManagedIngressFiles(review);
    io.checkIngressCandidate.mockImplementationOnce(() => {
      expect(files.get(journal)).toContain('"phase":"prepared"');
      expect(files.get(config.path)).toBe(historical(automatic));
      expect(release).not.toHaveBeenCalled();
      return Promise.resolve();
    });
    await expect(factory.apply()).resolves.toBe("committed");
    expect(io.checkIngressCandidate).toHaveBeenCalledExactlyOnceWith(
      validateServerIngressReview(review),
    );
    expect(io.checkLanBridge).toHaveBeenCalledTimes(automatic ? 2 : 0);
    expect(request).toHaveBeenCalledExactlyOnceWith(["reload", unit]);
    expect(transport.requests).toHaveLength(4);
    expect(files.get(config.path)).toBe(target.nginx);
    expect(files.get(record.path)).toBe(target.ingressManagement);
    expect(files.get(journal)).toBeNull();
    expect(release).toHaveBeenCalledTimes(1);
    properties.InvocationID = Array<number>(16).fill(8);
    state.workerStart = "9007199254740999";
    await expect(factory.apply()).resolves.toBe("unchanged");
    await expect(factory.recover()).resolves.toBe("idle");
    expect(io.acquireMutationLock).toHaveBeenCalledTimes(3);
    expect(io.installationStore).toHaveBeenCalledTimes(3);
    expect(release).toHaveBeenCalledTimes(3);
    expect(io.checkIngressCandidate).toHaveBeenCalledTimes(1);
  },
);

it("checks the updater's held description and restore guard without releasing or reacquiring it", async () => {
  const { io, factory, close } = fixture();
  const lock = { fd: 25, release: vi.fn(() => Promise.resolve()) };
  await withInheritedMutationLock(lock, async () => {
    await expect(factory.recover()).resolves.toBe("idle");
    expect(io.heldMutationIdentity).toHaveBeenCalledExactlyOnceWith("self", 25);
    expect(io.openHostMutationLockForPath).toHaveBeenCalledExactlyOnceWith(
      "/run/latex-renderer-mutation",
      0,
    );
    io.heldMutationIdentity
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...inode, ino: 11n });
    await expect(factory.apply()).rejects.toThrow("exclusive");
    await expect(factory.recover(true)).rejects.toThrow("exclusive");
    io.guardHostMutation.mockRejectedValueOnce(new Error("restore"));
    await expect(factory.apply()).rejects.toThrow("restore");
  });
  expect(close).toHaveBeenCalledTimes(3);
  expect(io.installationStore).toHaveBeenCalledTimes(1);
  expect(io.acquireMutationLock).not.toHaveBeenCalled();
  expect(lock.release).not.toHaveBeenCalled();
});

it("rejects an unproven admission descriptor and a pending authentication change", async () => {
  const { factory, io, exec, release } = fixture();
  io.heldMutationIdentity.mockResolvedValueOnce(null);
  await expect(factory.apply()).rejects.toThrow("exclusive");
  io.authenticationChangeStatus.mockResolvedValueOnce({ phase: "pending" });
  await expect(factory.recover()).rejects.toThrow("authentication");
  expect(exec).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledTimes(2);
});

it("gives account lookup the remaining inspection budget and rejects a late result", async () => {
  const { factory, exec, state, source, writes } = fixture();
  exec.mockImplementation((path, args, options) => {
    if (path === "/usr/bin/id") {
      state.now += 37;
      return "900\n";
    }
    if (args.at(-1) === "ExecReloadEx") state.now += 11963;
    return source.run(path, args, { timeout: Number(options.timeout) });
  });
  await expect(factory.apply()).rejects.toThrow(
    "Cannot verify ingress installation",
  );
  expect(exec).toHaveBeenLastCalledWith(
    "/usr/bin/id",
    ["-u", "latex-renderer"],
    expect.objectContaining({ timeout: 37 }),
  );
  expect(writes).not.toHaveBeenCalled();
});

it("requires root before looking up locks or installation state", async () => {
  const { io, factory } = fixture();
  io.euid = () => 901;
  await expect(factory.apply()).rejects.toThrow("Root required");
  await expect(factory.recover(true)).rejects.toThrow("Root required");
  expect(io.acquireMutationLock).not.toHaveBeenCalled();
});

it.each([legacy, legacy + suffix])(
  "preserves both transactions on conflict with %s",
  async (path) => {
    const { factory, files, writes, io } = fixture();
    files.set(journal, "preserve");
    conflict = path;
    await expect(factory.apply()).rejects.toThrow("Pending installation");
    await expect(factory.recover(true)).rejects.toThrow("Pending installation");
    expect(files.get(journal)).toBe("preserve");
    expect(writes).not.toHaveBeenCalled();
    expect(io.checkIngressCandidate).not.toHaveBeenCalled();
  },
);

it("requires trusted permission and an enabled, exact protected record", async () => {
  const { factory, override, files, writes, io } = fixture();
  override.mockReturnValueOnce(undefined).mockReturnValueOnce(true);
  await expect(factory.apply()).rejects.toThrow();
  await expect(factory.apply()).rejects.toThrow();
  for (const policy of [null, disableIngressRecord(previous, "b".repeat(64))]) {
    files.set(record.path, policy);
    await expect(factory.apply()).rejects.toThrow();
  }
  expect(writes).not.toHaveBeenCalled();
  expect(io.checkIngressCandidate).not.toHaveBeenCalled();
});

it.each(["candidate", "bridge", "veto"])(
  "keeps live files on a failed %s guard",
  async (fault) => {
    const { factory, io, request, files, state } = fixture(true);
    if (fault === "bridge")
      io.checkLanBridge.mockResolvedValueOnce({ coverage: "unverified" });
    else
      io.checkIngressCandidate.mockImplementationOnce(() => {
        state.override = fault === "veto";
        return Promise.resolve(fault === "candidate" ? false : undefined);
      });
    await expect(factory.apply()).rejects.toThrow();
    expect(files.get(config.path)).toBe(historical(true));
    expect(request).not.toHaveBeenCalled();
    if (fault === "veto")
      expect(files.get(journal)).toContain('"phase":"prepared"');
  },
);

it("restores offline, then verifies a fresh guarded handoff only after startup", async () => {
  const {
    factory,
    io,
    request,
    files,
    state,
    properties,
    source,
    exec,
    transport,
  } = fixture();
  request.mockImplementationOnce(() => {
    state.listener = "777";
    return "";
  });
  await expect(factory.apply()).rejects.toThrow();
  expect(files.get(journal)).toContain('"phase":"reloading"');
  await expect(factory.apply()).rejects.toThrow("Recover");
  Object.assign(properties, {
    ActiveState: "inactive",
    SubState: "dead",
    MainPID: 0,
  });
  source.proc.readFileSync.mockClear();
  exec.mockClear();
  await expect(factory.recover(true)).resolves.toBe("pending-health");
  expect(files.get(config.path)).toBe(old);
  expect(files.get(record.path)).toBe(previous);
  expect(source.proc.readFileSync).not.toHaveBeenCalled();
  expect(new Set(exec.mock.calls.map(([path]) => path))).toEqual(
    new Set(["/usr/bin/getent", "/usr/bin/busctl"]),
  );
  expect(transport.connect).not.toHaveBeenCalled();
  expect(io.checkLanBridge).not.toHaveBeenCalled();
  Object.assign(properties, {
    ActiveState: "active",
    SubState: "running",
    MainPID: 123,
  });
  state.listener = "888";
  request.mockImplementationOnce(() => handoff({ state }));
  await expect(factory.recover()).resolves.toBe("restored");
  expect(files.get(journal)).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
  expect(transport.requests).toHaveLength(4);
});

it("cannot commit a new worker without its loaded template proof", async () => {
  const { factory, files, request } = fixture(false, "missing echo");
  await expect(factory.apply()).rejects.toThrow();
  expect(files.get(record.path)).toBe(previous);
  expect(files.get(config.path)).toBe(old);
  expect(files.get(journal)).toContain('"phase":"rollback-reloading"');
  expect(request).toHaveBeenCalledTimes(2);
});

it("limits exact argv, environment, output and kill deadline, including partial budgets", () => {
  const exec = vi.fn<NonNullable<Parameters<typeof ingressCommandRunner>[0]>>(
    () => "",
  );
  const run = ingressCommandRunner(exec);
  const path = "/usr/bin/systemctl";
  const args = ["reload", unit];
  expect(run(path, args, { timeout: 37 })).toBe("");
  expect(exec).toHaveBeenCalledExactlyOnceWith(path, args, {
    timeout: 37,
    killSignal: "SIGKILL",
    maxBuffer: 65536,
    cwd: "/",
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", LANG: "C" },
    stdio: ["ignore", "pipe", "ignore"],
  });
  for (const timeout of [0, -1, 1.5, NaN, 5001])
    expect(() => run(path, args, { timeout })).toThrow();
  const property = [
    "--system",
    "--json=short",
    "get-property",
    "org.freedesktop.systemd1",
    "/org/freedesktop/systemd1/unit/latex_2drenderer_2dingress_2eservice",
    "org.freedesktop.systemd1.Unit",
  ];
  for (const [file, argv] of [
    ["/bin/systemctl", args],
    [path, ["restart", unit]],
    [path, ["reload", "nginx.service"]],
    [path, [...args, "--no-block"]],
    ["/usr/bin/id", ["-u", "root"]],
    ["/usr/bin/busctl", [...property, "MainPID"]],
    ["/usr/bin/busctl", [...property, "Environment"]],
  ] as [string, string[]][])
    expect(() => run(file, argv, { timeout: 1 })).toThrow();
  expect(exec).toHaveBeenCalledTimes(1);
  exec.mockImplementationOnce(() => {
    throw new Error("sensitive output");
  });
  expect(() => run(path, args, { timeout: 5000 })).toThrow(
    /^Ingress command failed$/,
  );
});
