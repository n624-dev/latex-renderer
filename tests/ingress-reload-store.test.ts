import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { ingressReloadStore } from "../deploy/scripts/ingress-reload-store.mjs";
import { ingressReload } from "../deploy/scripts/ingress-reload.mjs";
import { installationStore } from "../deploy/scripts/server-install-files.mjs";
import { ServerInstallStore } from "../deploy/scripts/server-install-store.mjs";
import type { InstallationJournal } from "../deploy/scripts/server-install-transaction.mjs";
import {
  decodeIngressManagementRecord,
  generateManagedIngressFiles,
  matchingIngressRecord,
} from "../packages/server-setup-core/src/ingress-management.mjs";

const ingress = {
  format: 1,
  mode: "standalone",
  publicOrigin: "https://localhost:8443",
  accessScope: "local",
  tlsProvider: "custom",
  listenAddress: "127.0.0.1",
};
const uid = process.getuid?.() ?? 0;
const group = process.getgid?.() ?? 0;
const gid = group || 901;
const template = installationStore(gid);
const suffix = ".server-setup-tmp";

// The test owner's group need not share its numeric user ID.
class FixtureStore extends ServerInstallStore {
  override journalSlot() {
    return { ...super.journalSlot(), gid: group };
  }
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "ingress-reload-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "installation-transaction");
  await mkdir(directory, { mode: 0o700 });
  const journal = join(directory, "ingress-reload.json");
  const legacy = join(directory, "journal.json");
  const nginx = join(root, "ingress-nginx.conf");
  const record = join(root, "ingress-management.json");
  const old = await readFile(
    new URL("./fixtures/ingress-v1.11.0-rc.2-custom.conf", import.meta.url),
    "utf8",
  );
  const management = matchingIngressRecord(ingress, old);
  if (!management) throw new Error("Unrecognized fixture");
  const before = { nginx: old, ingressManagement: management };
  const after = generateManagedIngressFiles(ingress);
  const prepared = {
    format: 1,
    kind: "ingress-reload",
    phase: "prepared",
    rendererGid: gid,
    tlsSha256: "a".repeat(64),
    previousGeneration: "b".repeat(64),
    ingress,
    before,
    after,
  };
  const state = {
    serving: before,
    generation: prepared.previousGeneration,
    failProbe: false,
    reloads: 0,
  };
  function open(crashAt = 0) {
    const setup = new FixtureStore(
      directory,
      {
        nginx: { ...template.slot("nginx"), path: nginx },
        ingressManagement: {
          ...template.slot("ingressManagement"),
          path: record,
          gid: group,
        },
      },
      uid,
    );
    // As in the setup store fixtures the private root replaces system ancestors.
    let interrupted = false;
    vi.spyOn(setup, "parents").mockImplementation((path) => {
      if (interrupted) return Promise.reject(new Error("Interrupted"));
      if (![directory, root].includes(dirname(path)))
        return Promise.reject(new Error("Escaped fixture"));
      return Promise.resolve();
    });
    const sync = setup.sync.bind(setup);
    const syncs: string[] = [];
    vi.spyOn(setup, "sync").mockImplementation(async (path) => {
      await sync(path);
      syncs.push(path);
      if (syncs.length === crashAt) {
        interrupted = true;
        throw new Error("Interrupted");
      }
    });
    const store = ingressReloadStore(gid, setup);
    const files = () => setup.snapshotFiles(before);
    const reload = ingressReload(store, {
      lock: <T>(run: () => Promise<T>) => run(),
      async inspect() {
        const current = await files();
        const file = {
          uid: 0,
          type: "regular",
          nlink: 1,
          parentsVerified: true,
        };
        const config = {
          ...file,
          ...template.slot("nginx"),
          contents: current.nginx,
        };
        return {
          ingress,
          config,
          rendererGid: gid,
          manualOverride: false,
          record: {
            ...file,
            ...template.slot("ingressManagement"),
            contents: current.ingressManagement,
          },
          service: {
            unit: "latex-renderer-ingress.service",
            configPath: config.path,
            verified: true,
            active: true,
          },
          tlsSha256: prepared.tlsSha256,
          generationSha256: state.generation,
        };
      },
      async checkCandidate() {
        expect(await store.journal()).toEqual(prepared);
      },
      async reload(unit: string) {
        expect(unit).toBe("latex-renderer-ingress.service");
        state.reloads++;
        state.serving = (await files()).nginx === old ? before : after;
        state.generation = (state.serving === before ? "c" : "d").repeat(64);
      },
      probe(_review: unknown, challenge: string) {
        return {
          challenge,
          generationSha256: state.generation,
          configSha256: decodeIngressManagementRecord(
            state.serving.ingressManagement,
          ).configSha256,
          routesVerified: !state.failProbe || state.serving === before,
        };
      },
    });
    return { setup, store, files, reload, syncs };
  }
  await open().setup.replace(before);
  return {
    open,
    root,
    directory,
    journal,
    legacy,
    nginx,
    record,
    prepared,
    state,
    before,
    after,
  };
}

it.each([
  [1, "prepared", "unchanged"],
  [2, "publishing", "unchanged"],
  [3, "publishing", "restored"],
  [4, "reloading", "restored"],
  [5, "recording", "committed"],
  [6, "recording", "committed"],
  [7, "committed", "committed"],
  [8, null, "idle"],
] as const)("reopens after directory sync %i", async (step, phase, result) => {
  const f = await fixture();
  const first = f.open(step);
  await expect(first.reload.apply()).rejects.toThrow("Interrupted");
  expect(first.syncs).toEqual(
    [
      f.directory,
      f.directory,
      f.root,
      f.directory,
      f.directory,
      f.root,
      f.directory,
      f.directory,
    ].slice(0, step),
  );
  const restarted = f.open();
  if (phase) {
    expect(await restarted.store.journal()).toMatchObject({ phase });
    const info = await lstat(f.journal);
    expect(info.mode & 0o7777).toBe(0o600);
    expect(info).toMatchObject({ uid, gid: group, nlink: 1 });
  } else expect(await restarted.store.journal()).toBeNull();
  await expect(restarted.reload.recover()).resolves.toBe(result);
  const target =
    result === "committed" || result === "idle" ? f.after : f.before;
  expect(await restarted.files()).toEqual(target);
  expect(f.state.serving).toEqual(target);
  await expect(f.open().reload.recover()).resolves.toBe("idle");
  if (result === "unchanged") expect(f.state.reloads).toBe(0);
});

it.each([5, 6, 7])(
  "resumes a failed probe and interrupted rollback at sync %i",
  async (step) => {
    const f = await fixture();
    f.state.failProbe = true;
    await expect(f.open(step).reload.apply()).rejects.toThrow("Interrupted");
    const restarted = f.open();
    expect(await restarted.store.journal()).toMatchObject({
      phase: step === 7 ? "rollback-reloading" : "restoring",
    });
    if (step === 7) {
      const intent = await restarted.store.journal();
      expect(intent?.rollbackGeneration).toBe(f.state.generation);
      await expect(
        restarted.store.saveJournal({
          ...intent,
          rollbackGeneration: "f".repeat(64),
        }),
      ).rejects.toThrow("Conflicting");
      expect(await restarted.store.journal()).toEqual(intent);
    }
    await expect(restarted.reload.recover()).resolves.toBe("restored");
    expect(await restarted.files()).toEqual(f.before);
    expect(f.state.serving).toEqual(f.before);
  },
);

it("rebinds only the exact durable rollback intent before a fresh signal", async () => {
  const f = await fixture();
  f.state.failProbe = true;
  await expect(f.open(7).reload.apply()).rejects.toThrow("Interrupted");
  const { store } = f.open();
  const saved = await store.journal();
  f.state.generation = "e".repeat(64);
  const next = { ...saved, rollbackGeneration: f.state.generation };
  await expect(store.saveJournal(next, next)).rejects.toThrow("Conflicting");
  expect(await store.journal()).toEqual(saved);
  await expect(f.open(1).reload.recover()).rejects.toThrow("Interrupted");
  expect(f.state.reloads).toBe(1);
  const restarted = f.open();
  expect(await restarted.store.journal()).toEqual(next);
  await expect(restarted.reload.recover()).resolves.toBe("restored");
  expect(f.state.reloads).toBe(2);
});

it("recognizes its own completed rename when directory sync reports an error", async () => {
  const f = await fixture();
  const { setup, store } = f.open();
  await store.saveJournal(f.prepared);
  vi.spyOn(setup, "sync").mockRejectedValueOnce(new Error("sync failed"));
  const publishing = { ...f.prepared, phase: "publishing" };
  await expect(store.saveJournal(publishing)).rejects.toThrow("sync failed");
  expect(await store.journal()).toEqual(publishing);
  await expect(f.open().reload.recover()).resolves.toBe("unchanged");
  expect(f.state.reloads).toBe(0);
});

it("preserves a competing staging file created after fresh apply admission", async () => {
  const f = await fixture();
  const { setup, files } = f.open();
  const store = ingressReloadStore(gid, setup, { fresh: true });
  expect(await store.journal()).toBeNull();
  const write = setup.write.bind(setup);
  vi.spyOn(setup, "write").mockImplementationOnce(async (...args) => {
    await writeFile(f.journal + suffix, "other writer", {
      mode: 0o600,
      flag: "wx",
    });
    return write(...args);
  });
  await expect(store.saveJournal(f.prepared)).rejects.toMatchObject({
    code: "EEXIST",
  });
  expect(await readFile(f.journal + suffix, "utf8")).toBe("other writer");
  await expect(lstat(f.journal)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await files()).toEqual(f.before);
});

it("recovers partial private staging files without parsing them as journals", async () => {
  const f = await fixture();
  const { setup } = f.open();
  for (const file of [
    { ...setup.journalSlot(), path: f.journal },
    setup.slot("nginx"),
    setup.slot("ingressManagement"),
  ])
    await setup.write({ ...file, path: file.path + suffix }, "partial");
  await expect(f.open().reload.apply()).resolves.toBe("committed");
  for (const path of [f.journal, f.nginx, f.record])
    await expect(lstat(path + suffix)).rejects.toMatchObject({
      code: "ENOENT",
    });
  expect(await f.open().files()).toEqual(f.after);
});

it("leaves pending setup and its legacy parser alone", async () => {
  const f = await fixture();
  const { setup, store, reload } = f.open();
  const pending: InstallationJournal = {
    format: 1,
    kind: "ingress",
    phase: "pending",
    id: "1".repeat(48),
    before: { nginx: "legacy" },
    after: { nginx: "setup" },
    units: [],
  };
  await setup.saveJournal(pending);
  const saved = await readFile(f.legacy);
  await expect(reload.apply()).rejects.toThrow("Pending installation");
  await expect(store.saveJournal(f.prepared)).rejects.toThrow(
    "Pending installation",
  );
  expect(await f.open().setup.journal()).toEqual(pending);
  expect(await readFile(f.legacy)).toEqual(saved);
  await expect(lstat(f.journal)).rejects.toMatchObject({ code: "ENOENT" });
  await setup.clear();
  await store.saveJournal(f.prepared);
  expect(await setup.journal()).toBeNull();
  const bytes = await readFile(f.journal);
  await writeFile(f.legacy + suffix, "unfinished");
  await expect(store.clear()).rejects.toThrow("Pending installation");
  await expect(f.open().reload.recover()).rejects.toThrow(
    "Pending installation",
  );
  expect(await readFile(f.journal)).toEqual(bytes);
  expect(await readFile(f.legacy + suffix, "utf8")).toBe("unfinished");
});

it.each([
  "directory",
  "directory link",
  "mode",
  "hardlink",
  "symlink",
  "oversize",
  "truncated",
  "duplicate",
  "phase",
  "snapshot",
])(
  "refuses unsafe or altered reload evidence on reopening (%s)",
  async (fault) => {
    const f = await fixture();
    await f.open().store.saveJournal(f.prepared);
    const bytes = await readFile(f.journal, "utf8");
    if (fault === "directory") await chmod(f.directory, 0o750);
    if (fault === "directory link") {
      await rename(f.directory, f.directory + "-moved");
      await symlink(f.directory + "-moved", f.directory);
    }
    if (fault === "mode") await chmod(f.journal, 0o640);
    if (fault === "hardlink") await link(f.journal, join(f.root, "alias"));
    if (fault === "symlink") {
      await rename(f.journal, f.journal + "-moved");
      await symlink(f.journal + "-moved", f.journal);
    }
    if (fault === "oversize")
      await writeFile(f.journal, " ".repeat(192 * 1024 + 1));
    if (fault === "truncated") await writeFile(f.journal, bytes.slice(0, -4));
    if (fault === "duplicate")
      await writeFile(f.journal, '{"sha256":"bad",' + bytes.slice(1));
    if (fault === "phase")
      await writeFile(f.journal, bytes.replace('"prepared"', '"publishing"'));
    if (fault === "snapshot")
      await writeFile(
        f.journal,
        bytes.replace("worker_processes 1", "worker_processes 2"),
      );
    const changed = await readFile(f.journal);
    const restarted = f.open();
    await expect(restarted.reload.recover()).rejects.toThrow();
    await expect(restarted.store.saveJournal(f.prepared)).rejects.toThrow();
    expect(await readFile(f.journal)).toEqual(changed);
    expect(restarted.syncs).toEqual([]);
  },
);

it("accepts only validated snapshots and a single journal-authorized replacement", async () => {
  const f = await fixture();
  const { store, setup, files } = f.open();
  const prepared = f.prepared;
  for (const patch of [
    { rendererGid: gid + 1 },
    { before: { ...f.before, nginx: "# edit" } },
    { after: { ...f.after, ingressManagement: f.before.ingressManagement } },
    { after: { ...f.after, environment: "unrelated" } },
  ])
    await expect(
      store.saveJournal({ ...prepared, ...patch }),
    ).rejects.toThrow();
  expect(await store.journal()).toBeNull();
  await store.saveJournal(prepared);
  const guard = vi.fn();
  for (const entries of [
    { environment: "secret" },
    { nginx: null },
    { nginx: "arbitrary" },
    f.after,
  ])
    await expect(store.replace(entries, guard)).rejects.toThrow(
      "Invalid ingress replacement",
    );
  expect(guard).not.toHaveBeenCalled();
  await expect(store.replace({ nginx: f.after.nginx }, guard)).rejects.toThrow(
    "intent",
  );
  expect(guard).toHaveBeenCalledOnce();
  expect(await files()).toEqual(f.before);
  setup.slot("nginx").path = f.legacy;
  expect(() => ingressReloadStore(gid, setup)).toThrow("slots");
});

it.each(["save", "clear"])(
  "does not %s over a different valid journal at the final guard",
  async (operation) => {
    const f = await fixture();
    const { store, setup } = f.open();
    await store.saveJournal(f.prepared);
    const other = f.open().store;
    await other.journal();
    const write = setup.write.bind(setup);
    const changed = { ...f.prepared, phase: "publishing" };
    vi.spyOn(setup, "write").mockImplementationOnce(async (...args) => {
      // A second writer changes the journal after validation but before mutation.
      await other.saveJournal(changed);
      return write(...args);
    });
    await expect(
      operation === "save" ? store.saveJournal(f.prepared) : store.clear(),
    ).rejects.toThrow("journal changed");
    expect(await f.open().store.journal()).toEqual(changed);
  },
);

it.each(["staged", "record", "setup"])(
  "guards the final config rename against changes to %s",
  async (change) => {
    const f = await fixture();
    const { store } = f.open();
    await store.saveJournal(f.prepared);
    await expect(
      store.replace({ nginx: f.after.nginx }, async () => {
        await store.saveJournal({ ...f.prepared, phase: "publishing" });
        if (change === "staged")
          await writeFile(f.nginx + suffix, "# substituted");
        if (change === "record") await writeFile(f.record, "operator edit");
        if (change === "setup") await writeFile(f.legacy, "pending");
      }),
    ).rejects.toThrow();
    expect(await readFile(f.nginx, "utf8")).toBe(f.before.nginx);
    if (change === "setup")
      expect(await readFile(f.legacy, "utf8")).toBe("pending");
    if (change === "record")
      expect(await readFile(f.record, "utf8")).toBe("operator edit");
    expect((await lstat(f.journal)).isFile()).toBe(true);
  },
);

it("preserves a linked staging entry and the original file on retry", async () => {
  const f = await fixture();
  await symlink(f.record, f.journal + suffix);
  await expect(f.open().reload.apply()).rejects.toThrow(
    "Unsafe installation temporary",
  );
  expect((await lstat(f.journal + suffix)).isSymbolicLink()).toBe(true);
  expect(await f.open().files()).toEqual(f.before);
});
