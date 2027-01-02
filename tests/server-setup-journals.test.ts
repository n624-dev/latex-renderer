import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as auth from "../deploy/scripts/configure-authentication.mjs";
import * as locks from "../deploy/scripts/mutation-lock.mjs";
import {
  assertInstallationSettled,
  captureReleaseRetention,
} from "../deploy/scripts/release-retention.mjs";
import { installationJournal } from "../deploy/scripts/server-install-files.mjs";
import * as initial from "../deploy/scripts/server-setup-initial-host.mjs";
import {
  applySetupOperation,
  recoverSetupOperation,
  setupLocalRecovery,
} from "../deploy/scripts/server-setup-operations.mjs";
import { prepareServerApplication } from "../deploy/scripts/server-setup-prepare.mjs";
import { initialServerSetupDefaults } from "../packages/server-setup-core/src/index.mjs";

// No host filesystem or command fallbacks. Only lstat and canonical directory
// resolution should be needed to reject a conflicting transaction.
const io = vi.hoisted(() => ({
  inspect: vi.fn<(path: string) => unknown>(),
  mutate: vi.fn<() => never>(() => {
    throw new Error("Unexpected mutation");
  }),
}));
vi.mock("node:fs/promises", async (load) => ({
  ...(await load<typeof import("node:fs/promises")>()),
  lstat: (path: string) => Promise.resolve().then(() => io.inspect(path)),
  realpath: (path: string) => Promise.resolve(path),
  mkdir: io.mutate,
  mkdtemp: io.mutate,
  open: io.mutate,
  readFile: io.mutate,
  rename: io.mutate,
  unlink: io.mutate,
}));
vi.mock("node:child_process", async (load) => ({
  ...(await load<typeof import("node:child_process")>()),
  execFileSync: io.mutate,
  spawn: io.mutate,
}));

const root = "/etc/latex-renderer/installation-transaction";
const setup = root + "/journal.json";
const ingress = root + "/ingress-reload.json";
const staged = ".server-setup-tmp";
const refused = { code: "RECOVERY_REQUIRED" };
const entries = new Map<string, unknown>();
const directory = {
  dev: 1,
  ino: 2,
  ctimeMs: 3,
  uid: 0,
  gid: 0,
  mode: 0o755,
  isDirectory: () => true,
};
const file = {
  uid: 0,
  gid: 0,
  nlink: 1,
  size: 8,
  mode: 0o600,
  isFile: () => true,
};
function inspect(path: string) {
  if (entries.has(path)) return entries.get(path);
  throw Object.assign(new Error("absent"), {
    code: "ENOENT",
    syscall: "lstat",
    path,
  });
}

beforeEach(() => {
  for (const path of ["/", "/etc", "/etc/latex-renderer"])
    entries.set(path, directory);
  entries.set(root, { ...directory, mode: 0o700 });
  io.inspect.mockImplementation(inspect);
  if (!process.geteuid) throw new Error("Linux required");
  vi.spyOn(process, "geteuid").mockReturnValue(0);
  vi.spyOn(auth, "authenticationChangeStatus").mockResolvedValue(null);
  vi.spyOn(auth, "createAuthenticationChangeHost").mockImplementation(
    io.mutate,
  );
  vi.spyOn(initial, "controlledServerSetupRelease").mockResolvedValue(
    "/fixture",
  );
  vi.spyOn(locks, "applicationRuntimeGroup").mockReturnValue(901);
  vi.spyOn(locks, "prepareRuntimeMutationLockForPath").mockResolvedValue(
    undefined,
  );
});

afterEach(() => {
  entries.clear();
  vi.restoreAllMocks();
  expect(io.mutate).not.toHaveBeenCalled();
  vi.clearAllMocks();
});

it.each([setup, setup + staged, ingress, ingress + staged])(
  "refuses %s before accessing the retention ledger and permits a clean retry",
  async (path) => {
    await expect(assertInstallationSettled()).resolves.toBeUndefined();
    entries.set(path, file);
    await expect(
      captureReleaseRetention({
        releasesRoot: "/opt/latex-renderer/releases",
        currentLink: "/opt/latex-renderer/current",
        statePath: "/opt/latex-renderer/update-staging/release-retention.json",
      }),
    ).rejects.toThrow("Recover installation");
    expect(io.inspect).not.toHaveBeenCalledWith("/opt/latex-renderer/releases");
    expect(entries.get(path)).toBe(file);
    entries.delete(path);
    await expect(assertInstallationSettled()).resolves.toBeUndefined();
  },
);

it.each([setup, setup + staged, ingress, ingress + staged])(
  "blocks %s appearing during lock acquisition before application preparation",
  async (path) => {
    const release = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const acquire = vi
      .spyOn(locks, "acquireMutationLock")
      .mockImplementation(() => {
        entries.set(path, file);
        return Promise.resolve({ fd: 42, release });
      });
    await expect(prepareServerApplication()).rejects.toMatchObject(refused);
    expect(acquire).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(entries.get(path)).toBe(file);
    expect(io.inspect).not.toHaveBeenCalledWith(
      "/etc/latex-renderer/renderer.env",
    );
  },
);

it.each(["existing", "repair", "authentication recovery"])(
  "vetoes %s under its one existing lock",
  async (action) => {
    if (action === "authentication recovery")
      vi.mocked(auth.authenticationChangeStatus).mockResolvedValue({
        format: 2,
        phase: "pending",
      });
    const events: string[] = [];
    vi.spyOn(locks, "withHostMutationLock").mockImplementation(
      async <T>(operation: () => Promise<T>) => {
        events.push("lock");
        entries.set(ingress + staged, file);
        try {
          return await operation();
        } finally {
          events.push("release");
        }
      },
    );
    const result =
      action === "existing"
        ? applySetupOperation(
            "existing",
            initialServerSetupDefaults(),
            {},
            io.mutate,
            "/fixture",
          )
        : action === "repair"
          ? setupLocalRecovery("repair")
          : recoverSetupOperation();
    await expect(result).rejects.toMatchObject(refused);
    expect(events).toEqual(["lock", "release"]);
    expect(entries.get(ingress + staged)).toBe(file);
  },
);

it("preserves a simultaneous conflict before selecting a recovery provider or reading either file", async () => {
  entries.set(setup, file);
  entries.set(ingress, file);
  await expect(recoverSetupOperation()).rejects.toMatchObject(refused);
  await expect(prepareServerApplication()).rejects.toMatchObject(refused);
  expect(locks.prepareRuntimeMutationLockForPath).not.toHaveBeenCalled();
  expect(auth.authenticationChangeStatus).not.toHaveBeenCalled();
  expect(entries.get(setup)).toBe(file);
  expect(entries.get(ingress)).toBe(file);
});

it.each([
  "inaccessible",
  "ambiguous absence",
  "changed",
  "symlink",
  "unsafe mode",
  "wrong group",
])("fails closed on %s evidence", async (fault) => {
  if (fault === "symlink")
    entries.set(root, { ...directory, mode: 0o700, isDirectory: () => false });
  if (fault === "unsafe mode") entries.set(root, directory);
  if (fault === "wrong group")
    entries.set(root, { ...directory, mode: 0o700, gid: 901 });
  io.inspect.mockImplementation((path) => {
    if (path === ingress) {
      if (fault === "inaccessible")
        throw Object.assign(new Error("private"), { code: "EACCES" });
      if (fault === "ambiguous absence")
        throw Object.assign(new Error("private"), {
          code: "ENOENT",
          path: setup,
          syscall: "lstat",
        });
      if (fault === "changed")
        entries.set(root, { ...directory, mode: 0o700, ino: 4 });
    }
    return inspect(path);
  });
  await expect(installationJournal.checkSetupJournals()).rejects.toMatchObject({
    ...refused,
    message: "Recover the pending setup transaction first",
  });
  if (fault === "changed") entries.set(root, { ...directory, mode: 0o700 });
  await expect(assertInstallationSettled()).rejects.toThrow(
    "Recover installation",
  );
});

it("accepts controlled absence before first installation and an idle protected directory", async () => {
  await expect(recoverSetupOperation()).resolves.toEqual({ recovered: false });
  for (const path of [setup, setup + staged, ingress, ingress + staged])
    expect(io.inspect).toHaveBeenCalledWith(path);
  entries.delete(root);
  await expect(installationJournal.checkSetupJournals()).resolves.toBe(false);
  entries.delete("/etc/latex-renderer");
  await expect(installationJournal.checkSetupJournals()).resolves.toBe(false);
  entries.delete("/etc");
  await expect(installationJournal.checkSetupJournals()).rejects.toMatchObject(
    refused,
  );
  entries.set("/etc", directory);
  entries.set("/etc/latex-renderer", { ...directory, mode: 0o777 });
  await expect(installationJournal.checkSetupJournals()).rejects.toMatchObject(
    refused,
  );
});

it("reports only protected transaction presence without opening either journal", async () => {
  expect(await installationJournal.pendingTransaction()).toBe("none");
  for (const path of [setup, ingress]) {
    entries.set(path, file);
    expect(await installationJournal.pendingTransaction()).toBe(
      path === setup ? "setup-pending" : "reload-pending",
    );
    await expect(
      installationJournal.checkSetupJournals(),
    ).rejects.toMatchObject(refused);
    for (const bad of [
      { nlink: 2 },
      { mode: 0o644 },
      { size: 0 },
      { size: 4 * 1024 ** 2 },
      { uid: 901 },
      { isFile: () => false },
    ]) {
      entries.set(path, { ...file, ...bad });
      await expect(
        installationJournal.pendingTransaction(),
      ).rejects.toMatchObject(refused);
    }
    entries.delete(path);
    entries.set(path + staged, file);
    await expect(
      installationJournal.pendingTransaction(),
    ).rejects.toMatchObject(refused);
    entries.delete(path + staged);
  }
  entries.set(setup, file);
  entries.set(ingress, file);
  await expect(installationJournal.pendingTransaction()).rejects.toMatchObject(
    refused,
  );
});
