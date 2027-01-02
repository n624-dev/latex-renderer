import { createHash } from "node:crypto";
import { RendererDatabase } from "@latex-renderer/database";
import { DatabaseSync } from "node:sqlite";
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  type ConfirmDestination,
  type InstallationReturnRequest,
  type InstallationReturnReview,
  installationReturnContext,
  publicAddressReturnStore,
} from "../deploy/scripts/public-address-return-store.mjs";
import { readSetupMachineId } from "../deploy/scripts/server-install-files.mjs";
import {
  type HostnameReview,
  installationConfirmation,
  installationIngressFiles,
  installationSettingsUnchanged,
  lockedInstallationHost,
  serverSetupEnvironmentFile,
} from "../deploy/scripts/server-setup-initial-host.mjs";
import { installationDestinationObserver } from "../deploy/scripts/public-address-return-observer.mjs";
import {
  account,
  installationTransport,
} from "./fixtures/installation-destination.js";
import {
  openHostMutationLockForPath,
  readMutationIdentity,
} from "../deploy/scripts/mutation-lock.mjs";
import {
  readSetupRuntimeOverrides,
  setupDatabasePath,
} from "../deploy/scripts/server-setup-state.mjs";
import { runServerSetupChild } from "../deploy/scripts/server-setup-child.mjs";
import { encodePasswordHash } from "../packages/auth/src/password-kdf.mjs";
import {
  type InstallationJournal,
  type InstallationHost,
  applyInstallation,
  installationSnapshotDigest,
  recoverInstallation,
  validateInstallationJournal,
  validateStoredInstallationJournal,
} from "../deploy/scripts/server-install-transaction.mjs";
import { pendingSetupScope } from "../deploy/scripts/n624-latex-server.mjs";
import {
  encodePublicAddressReturn,
  planPublicAddressReturn,
} from "../deploy/scripts/public-address-return.mjs";
import {
  ServerInstallStore,
  type InstallationSlot,
} from "../deploy/scripts/server-install-store.mjs";
import { importServerSetupReview } from "../packages/server-setup-core/src/index.mjs";
import { generateManagedIngressFiles } from "../packages/server-setup-core/src/ingress-management.mjs";
import {
  certificate,
  destinationFixture,
} from "./fixtures/return-destination.js";
import {
  installation,
  pendingReturn,
  publish,
} from "./fixtures/installation-return.js";

vi.mock("../deploy/scripts/server-install-files.mjs", async (load) => ({
  ...(await load<
    typeof import("../deploy/scripts/server-install-files.mjs")
  >()),
  readSetupMachineId: vi.fn(() => Promise.resolve(machineId)),
}));

vi.mock("../deploy/scripts/server-setup-state.mjs", async (load) => ({
  ...(await load<typeof import("../deploy/scripts/server-setup-state.mjs")>()),
  readSetupRuntimeOverrides: vi.fn(() => Promise.resolve({})),
}));

// Capture the existing audit write without launching the application user.
vi.mock("../deploy/scripts/server-setup-child.mjs", () => ({
  runServerSetupChild: vi.fn(() => Promise.resolve("")),
}));

vi.mock("../deploy/scripts/mutation-lock.mjs", async (load) => ({
  ...(await load<typeof import("../deploy/scripts/mutation-lock.mjs")>()),
  openHostMutationLockForPath: vi.fn(),
  readMutationIdentity: vi.fn(),
}));

// Stand in for system directories above the fixture only. Exercise the real
// ancestor walk, descriptor checks, writes and syncs inside each private tree.
vi.mock("node:fs/promises", async (load) => {
  const fs = await load<typeof import("node:fs/promises")>();
  const base = await fs.realpath((await import("node:os")).tmpdir());
  return {
    ...fs,
    lstat(path: string) {
      return fs.lstat(
        path === base || base.startsWith(path + "/") ? "/" : path,
      );
    },
  };
});

const { machineId, generation, before, after } = publish;
const third = after.replaceAll("new.", "third.");
const replace = {
  ...publish,
  generation: "c".repeat(48),
  before: after,
  after: third,
};
const consume = { ...replace, after: before };
const bytes = encodePublicAddressReturn(machineId, generation, before, after);
const other = encodePublicAddressReturn(
  machineId,
  "d".repeat(48),
  before,
  after,
);
const { recordSha256, reviewSha256 } = planPublicAddressReturn(
  bytes,
  machineId,
  after,
);
const invalid = /^Invalid public address return state$/;
const uid = process.getuid?.() ?? 0;
const gid = process.getgid?.() ?? 0;

class FixtureStore extends ServerInstallStore {
  override journalSlot() {
    return { ...super.journalSlot(), gid };
  }
}

async function fixture() {
  const base = await mkdtemp(join(await realpath(tmpdir()), "address-return-"));
  onTestFinished(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "installation-transaction");
  await mkdir(root, { mode: 0o700 });
  const path = join(root, "public-address-return.json");
  const staged = path + ".server-setup-tmp";
  function reopen() {
    const slots = Object.fromEntries(
      [
        "environment",
        "certificate",
        "ingressManagement",
        "privateKey",
        "nginx",
        "oidcSecret",
      ].map((name) => [
        name,
        { path: join(base, name), gid, mode: 0o600, maximum: 128 * 1024 },
      ]),
    );
    const setup = new FixtureStore(root, slots, uid);
    return { setup, store: publicAddressReturnStore(setup) };
  }
  const { store } = reopen();
  const first = await store.preparePublication(publish, null);
  async function seed() {
    await store.complete(publish, first);
    return {
      replacement: await store.preparePublication(replace, recordSha256),
      deletion: await store.prepareConsumption(consume, reviewSha256),
    };
  }
  async function prepared(operation: string) {
    if (operation === "publish") return { context: publish, change: first };
    const { replacement, deletion } = await seed();
    return operation === "replace"
      ? { context: replace, change: replacement }
      : { context: consume, change: deletion };
  }
  return { base, root, path, staged, reopen, first, seed, prepared };
}

it("publishes one private canonical generation independently of installation snapshots", async () => {
  const f = await fixture();
  const { setup, store } = f.reopen();
  expect(await store.read(machineId, before)).toBeNull();
  expect(await readdir(f.root)).toEqual([]);
  expect(f.first.transitionSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(f.first).toEqual({
    replacesSha256: null,
    consumedGeneration: null,
    contents: bytes,
    transitionSha256: f.first.transitionSha256,
  });
  const { replacement, deletion } = await f.seed();
  expect(await store.read(machineId, after)).toBe(bytes);
  const info = await lstat(f.path);
  expect(info.mode & 0o7777).toBe(0o600);
  expect(info).toMatchObject({
    uid,
    gid,
    nlink: 1,
    size: Buffer.byteLength(bytes),
  });
  expect(await setup.journal()).toBeNull();
  expect(() => setup.slot("publicAddressReturn")).toThrow();
  expect(replacement.replacesSha256).toBe(
    createHash("sha256").update(bytes).digest("hex"),
  );
  expect(JSON.stringify([f.first, replacement, deletion])).not.toMatch(
    /canary|PASSWORD|PRIVATE_KEY|renderer\.sqlite|RENDERER_IMAGE|DEPLOYMENT_MODE/,
  );
  await store.complete(replace, JSON.parse(JSON.stringify(replacement)));
  expect(await readdir(f.root)).toEqual(["public-address-return.json"]);
  expect(await f.reopen().store.read(machineId, third)).toBe(
    encodePublicAddressReturn(machineId, replace.generation, after, third),
  );
  await expect(store.complete(publish, f.first)).rejects.toThrow(invalid);
  await expect(store.complete(consume, deletion)).rejects.toThrow(invalid);
  expect(await readFile(f.path, "utf8")).toBe(replacement.contents);
});

it("pins preparation to the reviewed bytes, deployment and destination", async () => {
  const f = await fixture();
  const { store } = f.reopen();
  await expect(store.prepareConsumption(consume, reviewSha256)).rejects.toThrow(
    invalid,
  );
  await f.seed();
  await expect(store.preparePublication(replace, null)).rejects.toThrow(
    invalid,
  );
  await expect(
    store.preparePublication({ ...replace, generation }, recordSha256),
  ).rejects.toThrow(invalid);
  await expect(store.prepareConsumption(replace, reviewSha256)).rejects.toThrow(
    invalid,
  );
  await expect(
    store.prepareConsumption({ ...consume, generation }, reviewSha256),
  ).rejects.toThrow(invalid);
  await expect(store.prepareConsumption(consume, recordSha256)).rejects.toThrow(
    invalid,
  );
  await expect(store.read("f".repeat(32), after)).rejects.toThrow(invalid);
  await expect(store.read(machineId, third)).rejects.toThrow(invalid);
  await writeFile(f.path, other);
  await expect(store.prepareConsumption(consume, reviewSha256)).rejects.toThrow(
    invalid,
  );
  await expect(store.preparePublication(replace, recordSha256)).rejects.toThrow(
    invalid,
  );
  expect(await readFile(f.path, "utf8")).toBe(other);
});

it.each(["replace", "consume"])(
  "revalidates saved intent before and after %s",
  async (operation) => {
    const f = await fixture();
    const { context, change } = await f.prepared(operation);
    for (const completed of [false, true]) {
      const { store } = f.reopen();
      if (completed) await store.complete(context, change);
      for (const patch of [
        { machineId: "f".repeat(32) },
        { generation: "e".repeat(48) },
        { before: context.before + "# edited\n" },
        { after: context.after.replace("canary", "edited") },
        { before: context.before.replaceAll("new.", "another.") },
        { after: context.after.replace("renderer.sqlite3", "changed.sqlite3") },
        { after: context.after.replaceAll(":8443", ":9443") },
      ])
        await expect(
          store.complete({ ...context, ...patch }, change),
        ).rejects.toThrow(invalid);
      for (const patch of [
        { contents: "canary" },
        { contents: bytes },
        { replacesSha256: null },
        { replacesSha256: "a".repeat(64) },
        { consumedGeneration: "e".repeat(48) },
        { transitionSha256: "f".repeat(64) },
        { raw: "canary" },
      ])
        await expect(
          store.complete(context, { ...change, ...patch }),
        ).rejects.toThrow(invalid);
      expect(
        await store.read(machineId, completed ? context.after : after),
      ).toBe(completed ? change.contents : bytes);
    }
  },
);

it.each(["publish", "replace", "consume"])(
  "retries directory sync after interrupted %s without a second mutation",
  async (operation) => {
    const f = await fixture();
    const { setup, store } = f.reopen();
    const { context, change } = await f.prepared(operation);
    await writeFile(f.staged, "partial", { mode: 0o600 });
    vi.spyOn(setup, "sync").mockRejectedValueOnce(new Error("canary"));
    await expect(store.complete(context, change)).rejects.toThrow(invalid);
    const retry = f.reopen();
    const sync = vi.spyOn(retry.setup, "sync");
    const write = vi.spyOn(retry.setup, "write");
    expect(await retry.store.read(machineId, context.after)).toBe(
      change.contents,
    );
    await retry.store.complete(context, JSON.parse(JSON.stringify(change)));
    expect(sync).toHaveBeenCalledExactlyOnceWith(f.root);
    expect(write).not.toHaveBeenCalled();
    expect(await readdir(f.root)).toEqual(
      operation === "consume" ? [] : ["public-address-return.json"],
    );
  },
);

it("rejects missing or substituted prior bytes, including an unexpected first record", async () => {
  const f = await fixture();
  const { replacement, deletion } = await f.seed();
  const { store } = f.reopen();
  await unlink(f.path);
  await expect(store.complete(replace, replacement)).rejects.toThrow(invalid);
  await writeFile(f.path, other, { mode: 0o600 });
  await expect(store.complete(publish, f.first)).rejects.toThrow(invalid);
  await expect(store.complete(replace, replacement)).rejects.toThrow(invalid);
  await expect(store.complete(consume, deletion)).rejects.toThrow(invalid);
  expect(await readFile(f.path, "utf8")).toBe(other);
});

it.each(["rename", "unlink", "stage", "root", "interrupt"])(
  "guards the last step before mutation (%s)",
  async (fault) => {
    const f = await fixture();
    const { replacement, deletion } = await f.seed();
    const { setup, store } = f.reopen();
    const write = setup.write.bind(setup);
    const edit = fault === "rename" || fault === "unlink";
    vi.spyOn(setup, "write").mockImplementationOnce(
      (slot, contents, beforeRename, beforeUnlink) => {
        async function interrupt() {
          if (edit) await writeFile(f.path, other);
          if (fault === "stage") await writeFile(f.staged, "canary");
          if (fault === "root") await chmod(f.root, 0o750);
          if (fault === "interrupt") throw new Error("canary");
          if (contents === null) await beforeUnlink?.();
          else await beforeRename?.();
        }
        return write(slot, contents, interrupt, interrupt);
      },
    );
    await expect(
      fault === "unlink"
        ? store.complete(consume, deletion)
        : store.complete(replace, replacement),
    ).rejects.toThrow(invalid);
    expect(await readFile(f.path, "utf8")).toBe(edit ? other : bytes);
    if (fault === "interrupt") {
      await f.reopen().store.complete(replace, replacement);
      expect(await readFile(f.path, "utf8")).toBe(replacement.contents);
    }
  },
);

it("detects edits between publication and final verification", async () => {
  const f = await fixture();
  const { setup, store } = f.reopen();
  vi.spyOn(setup, "sync").mockImplementationOnce(() =>
    writeFile(f.path, other),
  );
  await expect(store.complete(publish, f.first)).rejects.toThrow(invalid);
  await expect(f.reopen().store.complete(publish, f.first)).rejects.toThrow(
    invalid,
  );
  expect(await readFile(f.path, "utf8")).toBe(other);
});

it.each([
  "ancestor mode",
  "root mode",
  "root link",
  "file mode",
  "hardlink",
  "symlink",
  "oversized",
  "malformed",
  "invalid UTF-8",
])(
  "rejects unsafe records on restart without changing them (%s)",
  async (fault) => {
    const f = await fixture();
    const { replacement, deletion } = await f.seed();
    if (fault === "ancestor mode") await chmod(f.base, 0o770);
    if (fault === "root mode") await chmod(f.root, 0o750);
    if (fault === "root link") {
      await rename(f.root, f.root + "-moved");
      await symlink(f.root + "-moved", f.root);
    }
    if (fault === "file mode") await chmod(f.path, 0o640);
    if (fault === "hardlink") await link(f.path, f.path + "-alias");
    if (fault === "symlink") {
      await rename(f.path, f.path + "-moved");
      await symlink(f.path + "-moved", f.path);
    }
    if (fault === "oversized") await writeFile(f.path, "x".repeat(1025));
    if (fault === "malformed")
      await writeFile(f.path, '{"secret":"canary",' + bytes.slice(1));
    if (fault === "invalid UTF-8") await writeFile(f.path, Buffer.from([0xff]));
    const observed = await readFile(f.path);
    const { store, setup } = f.reopen();
    const write = vi.spyOn(setup, "write");
    await expect(store.read(machineId, after)).rejects.toThrow(invalid);
    await expect(store.complete(publish, f.first)).rejects.toThrow(invalid);
    await expect(store.complete(replace, replacement)).rejects.toThrow(invalid);
    await expect(store.complete(consume, deletion)).rejects.toThrow(invalid);
    expect(write).not.toHaveBeenCalled();
    expect(await readFile(f.path)).toEqual(observed);
  },
);

it.each(["symlink", "hardlink", "mode", "oversized"])(
  "leaves unsafe staging entries alone (%s)",
  async (fault) => {
    const f = await fixture();
    const { replacement, deletion } = await f.seed();
    const target = join(f.base, "target");
    await writeFile(target, "canary", { mode: 0o600 });
    if (fault === "symlink") await symlink(target, f.staged);
    if (fault === "hardlink") await link(target, f.staged);
    if (fault === "mode") {
      await writeFile(f.staged, "partial");
      await chmod(f.staged, 0o640);
    }
    if (fault === "oversized")
      await writeFile(f.staged, "x".repeat(1025), { mode: 0o600 });
    const original = await lstat(f.staged);
    await expect(f.reopen().store.complete(publish, f.first)).rejects.toThrow(
      invalid,
    );
    await expect(
      f.reopen().store.complete(replace, replacement),
    ).rejects.toThrow(invalid);
    await expect(f.reopen().store.complete(consume, deletion)).rejects.toThrow(
      invalid,
    );
    expect((await lstat(f.staged)).ino).toBe(original.ino);
    expect(await readFile(target, "utf8")).toBe("canary");
    expect(await readFile(f.path, "utf8")).toBe(bytes);
  },
);

it("refuses a record outside the installation owner's group", async () => {
  const f = await fixture();
  await f.seed();
  const { setup } = f.reopen();
  vi.spyOn(setup, "journalSlot").mockReturnValue({
    ...setup.journalSlot(),
    gid: gid + 1,
  });
  await expect(
    publicAddressReturnStore(setup).read(machineId, after),
  ).rejects.toThrow(invalid);
  expect(await readFile(f.path, "utf8")).toBe(bytes);
});

it("requires a private transaction root even for absence", async () => {
  const f = await fixture();
  expect(() =>
    publicAddressReturnStore(new FixtureStore(f.base, {}, uid)),
  ).toThrow(invalid);
  await rename(f.root, f.root + "-moved");
  await expect(f.reopen().store.read(machineId, before)).rejects.toThrow(
    invalid,
  );
  await symlink(f.root + "-moved", f.root);
  await expect(f.reopen().store.complete(publish, f.first)).rejects.toThrow(
    invalid,
  );
  expect(await readdir(f.root + "-moved")).toEqual([]);
});

function managedInstallation(context: typeof publish) {
  const journal = installation(context);
  const managed = (files: typeof journal.after) => ({
    ...files,
    ...generateManagedIngressFiles(
      importServerSetupReview(files.environment).deployment.ingress,
    ),
    certificate,
  });
  return {
    ...journal,
    before: managed(journal.before),
    after: managed(journal.after),
  };
}

async function journalFixture(operation = "publish") {
  const f = await fixture();
  const { setup, store } = f.reopen();
  if (operation !== "publish") await f.seed();
  const base = managedInstallation(
    operation === "publish"
      ? publish
      : operation === "consume"
        ? consume
        : replace,
  );
  const transaction = {
    ...base,
    ...(operation === "replace"
      ? { rollback: { ...base.before, nginx: "regenerated" } }
      : {}),
  };
  const context = installationReturnContext(machineId, transaction);
  const publicAddressReturn =
    operation === "consume"
      ? await store.prepareConsumption(context, reviewSha256)
      : await store.preparePublication(
          context,
          operation === "publish" ? null : recordSha256,
        );
  const journal = { ...transaction, publicAddressReturn };
  return {
    ...f,
    setup,
    store,
    context,
    journal,
    pathToJournal: setup.journalSlot().path,
  };
}

it("accepts the APT refusal fixture with the full release verifier", async () => {
  const f = await fixture();
  const journal = await pendingReturn();
  await f.reopen().setup.saveJournal(journal);
  expect(await f.reopen().setup.journal()).toEqual(journal);
});

it.each(["publish", "replace", "consume"])(
  "reopens every durable phase and retries an interrupted %s from journal evidence alone",
  async (operation) => {
    const f = await journalFixture(operation);
    const intent = f.journal.publicAddressReturn;
    expect(Object.keys(intent).sort()).toEqual([
      "consumedGeneration",
      "contents",
      "replacesSha256",
      "transitionSha256",
    ]);
    expect(JSON.stringify(intent)).not.toMatch(
      /canary|PASSWORD|PRIVATE_KEY|renderer\.sqlite|managed|nginx/,
    );
    expect(JSON.stringify(intent)).not.toContain(machineId);
    expect(() => validateInstallationJournal(f.journal)).toThrow(
      "host verification",
    );
    for (const phase of ["pending", "owner-ready", "committed"] as const) {
      const journal = { ...f.journal, phase };
      await f.setup.saveJournal(journal);
      expect(await f.reopen().setup.journal()).toEqual(journal);
      expect(await f.store.read(machineId, f.context.before)).toBe(
        operation === "publish" ? null : bytes,
      );
    }
    const saved = await readFile(f.pathToJournal, "utf8");
    // Only the isolated fixture performs completion. Simulate process loss
    // after the slot mutation and before a successful directory sync.
    vi.spyOn(f.setup, "sync").mockRejectedValueOnce(new Error("interrupted"));
    await expect(f.store.complete(f.context, intent)).rejects.toThrow(invalid);
    const retry = f.reopen();
    const committed = await retry.setup.journal();
    if (!committed?.publicAddressReturn) throw new Error("Missing intent");
    const write = vi.spyOn(retry.setup, "write");
    await retry.store.complete(
      installationReturnContext(machineId, committed),
      committed.publicAddressReturn,
    );
    expect(write).not.toHaveBeenCalled();
    expect(await retry.store.read(machineId, f.context.after)).toBe(
      intent.contents,
    );
    expect(await readFile(f.pathToJournal, "utf8")).toBe(saved);
  },
);

it("saves the exact cross-realm snapshot captured before machine verification", async () => {
  const f = await journalFixture("replace");
  const bytes = JSON.stringify(f.journal);
  const submitted = new Script("JSON.parse(bytes)").runInNewContext({
    bytes,
  }) as typeof f.journal;
  expect(Object.getPrototypeOf(submitted.after)).not.toBe(Object.prototype);
  vi.mocked(readSetupMachineId).mockImplementationOnce(() => {
    submitted.after.environment = "changed during validation";
    submitted.publicAddressReturn = f.first;
    return Promise.resolve(machineId);
  });
  await f.setup.saveJournal(submitted);
  expect(submitted.publicAddressReturn).toBe(f.first);
  expect(await readFile(f.pathToJournal, "utf8")).toBe(bytes);
  expect(await f.reopen().setup.journal()).toEqual(f.journal);
});

it("rejects fields lost or converted by journal serialization before writing", async () => {
  const f = await journalFixture();
  const j = f.journal;
  const write = vi.spyOn(f.setup, "write");
  for (const value of [
    { ...j, publicAddressReturn: undefined },
    Object.defineProperty(installation(), "publicAddressReturn", {
      value: j.publicAddressReturn,
    }),
    { ...j, after: { ...j.after, extra: undefined } },
    { ...j, after: { ...j.after, oidcSecret: NaN } },
    { ...j, after: Object.assign(new Map<string, string>(), j.after) },
    { ...j, units: Object.assign([...j.units], { extra: true }) },
    {
      ...j,
      publicAddressReturn: { ...j.publicAddressReturn, extra: undefined },
    },
    {
      ...j,
      publicAddressReturn: { ...j.publicAddressReturn, [Symbol()]: true },
    },
    { ...j, publicAddressReturn: { toJSON: () => j.publicAddressReturn } },
  ])
    await expect(
      f.setup.saveJournal(value as InstallationJournal),
    ).rejects.toThrow(/^Invalid installation recovery journal$/);
  expect(write).not.toHaveBeenCalled();
  expect(await readdir(f.root)).toEqual([]);
});

it("rejects ambiguous intent, mismatched snapshots and conflicting recovery directions on save and read", async () => {
  const f = await journalFixture("replace");
  const j = f.journal;
  const intent = j.publicAddressReturn;
  await f.setup.saveJournal(j);
  const saved = await readFile(f.pathToJournal, "utf8");
  const write = vi.spyOn(f.setup, "write");
  const badIntent = [
    null,
    [],
    false,
    {},
    { ...intent, secret: "canary" },
    { ...intent, contents: null },
    { ...intent, contents: intent.contents?.trim() },
    { ...intent, contents: "canary".repeat(200) },
    { ...intent, consumedGeneration: generation },
    { ...intent, replacesSha256: null },
    { ...intent, replacesSha256: [recordSha256] },
    { ...intent, transitionSha256: "d".repeat(64) },
    f.first,
  ];
  for (const patch of [
    ...badIntent.map((publicAddressReturn) => ({ publicAddressReturn })),
    { kind: "initial" },
    { format: 2 },
    { extra: "canary" },
    { recoverForward: true },
    { recoverForward: false },
    { id: [j.id] },
    { id: "d".repeat(48) },
    { units: [] },
    { before: { ...j.before, environment: null } },
    {
      before: { ...j.before, environment: j.before.environment + "# edited\n" },
    },
    {
      after: {
        ...j.after,
        environment: j.after.environment.replace("canary", "edited"),
      },
    },
    { after: { ...j.after, environment: j.before.environment } },
    {
      after: {
        ...j.after,
        environment: j.after.environment + "ADMIN_API_WRITE_ENABLED=false\n",
      },
    },
    { after: { ...j.after, privateKey: "substituted" } },
    { rollback: { ...j.before, environment: j.after.environment } },
    { rollback: j.before },
    { rollback: null },
    { before: { ...j.before, publicAddressReturn: null } },
  ]) {
    const altered = { ...j, ...patch } as InstallationJournal;
    await expect(f.setup.saveJournal(altered)).rejects.toThrow(
      /^Invalid installation/,
    );
    await writeFile(f.pathToJournal, JSON.stringify(altered));
    await expect(f.reopen().setup.journal()).rejects.toThrow(
      /^Invalid installation/,
    );
  }
  for (const raw of [
    saved.replace("{", '{"publicAddressReturn":null,'),
    saved.replace('"contents":', '"contents":null,"contents":'),
    saved.replace('"environment":', '"environment":"canary","environment":'),
    '{"canary":',
  ]) {
    await writeFile(f.pathToJournal, raw);
    await expect(f.reopen().setup.journal()).rejects.toThrow(
      /^Invalid installation recovery journal$/,
    );
    expect(await readFile(f.pathToJournal, "utf8")).toBe(raw);
  }
  expect(write).not.toHaveBeenCalled();
  expect(await readFile(f.path, "utf8")).toBe(bytes);
});

it("requires independent host identity and reconstructs the consumed generation even after deletion", async () => {
  const f = await journalFixture("consume");
  const j = f.journal;
  await f.setup.saveJournal(j);
  await f.store.complete(f.context, j.publicAddressReturn);
  const machine = vi.mocked(readSetupMachineId);
  machine.mockRejectedValueOnce(new Error("canary"));
  await expect(f.setup.journal()).rejects.toThrow(
    /^Invalid installation recovery journal$/,
  );
  machine.mockResolvedValueOnce("e".repeat(32));
  await expect(f.setup.saveJournal(j)).rejects.toThrow(
    /^Invalid installation recovery journal$/,
  );
  machine.mockResolvedValueOnce("0".repeat(32));
  await expect(f.setup.journal()).rejects.toThrow(
    /^Invalid installation recovery journal$/,
  );
  for (const patch of [
    { consumedGeneration: j.id },
    { consumedGeneration: null },
    { consumedGeneration: "d".repeat(48) },
    { replacesSha256: null },
    { contents: bytes },
  ])
    await expect(
      validateStoredInstallationJournal({
        ...j,
        publicAddressReturn: { ...j.publicAddressReturn, ...patch },
      }),
    ).rejects.toThrow(/^Invalid installation recovery journal$/);
  expect(await f.reopen().setup.journal()).toEqual(j);
  expect(await readdir(f.root)).toEqual(["journal.json"]);
});

it("does not admit unbound preparation, initial setup, forward repair or combined changes", async () => {
  const f = await journalFixture();
  const j = f.journal;
  for (const altered of [
    { ...j, publicAddressReturn: f.first },
    { ...j, kind: "initial" },
    { ...j, recoverForward: true },
    { ...j, recoverForward: null },
    { ...j, rollback: j.before, recoverForward: true },
    { ...j, rollback: j.after },
  ])
    await expect(validateStoredInstallationJournal(altered)).rejects.toThrow(
      "Invalid installation",
    );
  for (const after of [
    j.before,
    {
      ...j.after,
      environment: j.after.environment.replaceAll(":8443", ":9443"),
    },
    {
      ...j.after,
      environment: j.after.environment + "ADMIN_API_WRITE_ENABLED=false\n",
    },
    { ...j.after, oidcSecret: "canary" },
  ]) {
    await expect(
      (async () => {
        const context = installationReturnContext(machineId, { ...j, after });
        return f.store.preparePublication(context, null);
      })(),
    ).rejects.toThrow(invalid);
  }
  expect(await readdir(f.root)).toEqual([]);
});

it("keeps a committed intent visible after an interrupted journal sync", async () => {
  const f = await journalFixture("consume");
  await f.setup.saveJournal({ ...f.journal, phase: "owner-ready" });
  vi.spyOn(f.setup, "sync").mockRejectedValueOnce(new Error("interrupted"));
  const committed = { ...f.journal, phase: "committed" as const };
  await expect(f.setup.saveJournal(committed)).rejects.toThrow("interrupted");
  expect(await f.reopen().setup.journal()).toEqual(committed);
  expect(await readFile(f.path, "utf8")).toBe(bytes);
});

it("leaves interrupted journals and conflicting return records untouched on all recovery paths", async () => {
  const f = await journalFixture("replace");
  await writeFile(f.path, other);
  const host = {} as InstallationHost;
  for (const phase of [
    "pending",
    "owner-ready",
    "restoring-activation",
    "committed",
  ] as const) {
    const journal = { ...f.journal, phase };
    await f.setup.saveJournal(journal);
    const retry = f.reopen();
    const compatible = vi.spyOn(retry.setup, "assertCompatible");
    const write = vi.spyOn(retry.setup, "write");
    for (const boot of [true, false])
      await expect(
        recoverInstallation(retry.setup, host, boot),
      ).rejects.toThrow("requires recovery");
    if (phase === "restoring-activation")
      await expect(
        recoverInstallation(retry.setup, host, false, true),
      ).rejects.toThrow("requires recovery");
    expect(compatible).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(await retry.setup.journal()).toEqual(journal);
  }
  await expect(
    f.store.complete(f.context, f.journal.publicAddressReturn),
  ).rejects.toThrow(invalid);
  expect(await readFile(f.path, "utf8")).toBe(other);
});

it("reads the new metadata through both launcher slot inventories without widening the legacy writer", async () => {
  const f = await journalFixture();
  let raw = JSON.stringify(f.journal);
  const write = vi.fn(async () => {});
  const readers: ServerInstallStore[] = [];
  class Reader extends ServerInstallStore {
    override write = write;
    override privateRoot() {
      return Promise.resolve();
    }
    override read(slot: InstallationSlot) {
      readers.push(this);
      expect(slot.path).toBe(this.journalSlot().path);
      return Promise.resolve(raw);
    }
  }
  class Older extends Reader {
    constructor(root: string, slots: Record<string, InstallationSlot>) {
      const old = { ...slots };
      delete old.ingressManagement;
      expect(Object.keys(old)).toHaveLength(8);
      super(root, old);
    }
  }
  for (const Store of [Reader, Older]) {
    raw = JSON.stringify(f.journal);
    await expect(pendingSetupScope(Store, "--existing", false)).resolves.toBe(
      "--ingress",
    );
    const reader = readers.at(-1);
    if (!reader) throw new Error("Missing reader");
    await expect(reader.saveJournal(f.journal)).rejects.toThrow("Read-only");
    expect(write).not.toHaveBeenCalled();
    raw = raw.replace(f.journal.id, "d".repeat(48));
    await expect(pendingSetupScope(Store, "--existing", false)).rejects.toThrow(
      "Invalid installation",
    );
  }
  const machine = vi.mocked(readSetupMachineId);
  machine.mockClear();
  for (const legacy of [
    installation(),
    { ...installation(), kind: "initial" },
    { ...installation(), rollback: installation().before },
    { ...installation(), recoverForward: true },
  ]) {
    raw = JSON.stringify(legacy, null, 2);
    await expect(pendingSetupScope(Older, "--existing", false)).resolves.toBe(
      legacy.kind === "initial" ? "--initial" : "--ingress",
    );
  }
  expect(machine).not.toHaveBeenCalled();
});

function recoveryHost() {
  const active = new Set<string>();
  const events: string[] = [];
  const pause = vi.fn();
  const host: InstallationHost = {
    kind: "ingress",
    assertReturnLock: vi.fn(),
    returnDestination: destinationFixture().observer,
    confirmReturnDestination: vi.fn<ConfirmDestination>((review) =>
      Promise.resolve(review.confirmationSha256),
    ),
    returnOwnerEvidence: () => Promise.resolve("f".repeat(64)),
    refreshTimers: {
      pause,
      resume: vi.fn(() => {
        events.push("resume");
      }),
      [Symbol.dispose]() {},
    },
    ownerState: vi.fn(() => "ours" as const),
    active: (unit) => active.has(unit),
    start: vi.fn((unit: string) => {
      active.add(unit);
    }),
    stop: vi.fn((unit: string) => {
      active.delete(unit);
    }),
    validatePublished: vi.fn(),
    health: vi.fn(() => {
      events.push("health");
    }),
    finalize: vi.fn(() => {
      events.push("finalize");
    }),
    queueRecoveryActivation: vi.fn(),
    preflight: vi.fn(),
    validateCredentials: vi.fn(),
    ensureSecrets: vi.fn(),
    createOwner: vi.fn(),
    files: vi.fn(),
    units: vi.fn(),
  };
  return { host, events, pause };
}

async function reviewedApply(operation = "publish") {
  const f = await fixture();
  const { setup, store } = f.reopen();
  const { host, events, pause } = recoveryHost();
  const context =
    operation === "publish"
      ? publish
      : operation === "consume"
        ? consume
        : replace;
  if (operation !== "publish") await f.seed();
  const { before, after, units } = managedInstallation(context);
  const rollback =
    operation === "replace" ? { ...before, nginx: "regenerated" } : undefined;
  await setup.replace(before);
  const snapshot = vi
    .spyOn(setup, "snapshot")
    .mockImplementation(() => setup.snapshotFiles(before));
  host.files = () => after;
  host.units = () => units;
  host.preflight = () => {
    events.push("preflight");
    return { recoverForward: false, rollback };
  };
  const envelope = {
    candidate: importServerSetupReview(after.environment),
    baseSha256: installationSnapshotDigest(before),
  };
  const support = {
    boot: true,
    foreground: true,
    fallback: true,
    destinationHealth: true,
  };
  const readers = () =>
    support.boot && support.foreground && support.fallback
      ? Promise.resolve("e".repeat(64))
      : Promise.reject(new Error("Missing installed reader"));
  host.returnReaderEvidence = readers;
  const compatibility = vi.fn((review: InstallationReturnReview) => {
    expect(Object.isFrozen(review)).toBe(true);
    return { destinationHealth: support.destinationHealth };
  });
  const approve = vi.fn((review: InstallationReturnReview) => {
    expect(events).toEqual(["preflight"]);
    expect(snapshot).toHaveBeenCalledTimes(2);
    expect(compatibility).toHaveBeenCalledWith(review);
    events.push("approved");
    return Promise.resolve(review.reviewSha256);
  });
  const request: InstallationReturnRequest = {
    operation: operation === "consume" ? "consume" : "publish",
    approve,
    compatibility,
  };
  const apply = (override?: () => void | Promise<void>) =>
    applyInstallation(setup, host, envelope, {}, override, request);
  return {
    ...f,
    setup,
    store,
    host,
    events,
    pause,
    before,
    after,
    rollback,
    units,
    envelope,
    request,
    approve,
    support,
    readers,
    apply,
    pathToJournal: setup.journalSlot().path,
  };
}

// Compose the real locked adapter and SQLite reader. Only the host lock
// descriptor and its protected system path are supplied by the fixture.
async function ownerApply(
  operation = "publish",
  oidc: boolean | "both" = false,
) {
  const f = await reviewedApply(operation);
  if (oidc) f.host.returnDestination = destinationFixture("", oidc).observer;
  const databasePath = join(f.base, "renderer.sqlite3");
  const lockPath = join(f.base, "mutation.lock");
  await writeFile(lockPath, "");
  const held = await stat(lockPath, { bigint: true });
  vi.mocked(openHostMutationLockForPath).mockImplementation(() =>
    open(lockPath, "r"),
  );
  vi.mocked(readMutationIdentity).mockImplementation((pid, fd) =>
    Promise.resolve(pid === "self" && fd === 42 ? held : null),
  );
  const timestamp = "2026-01-01T00:00:00.000Z";
  const issuer = "https://identity.example.test/tenant";
  const db = new RendererDatabase(databasePath);
  try {
    db.migrate();
    db.users.insertInvitation({
      id: "user_owner",
      displayName: "Owner",
      role: "owner",
      createdBy: "fixture",
      timestamp,
    });
    if (oidc)
      db.browserAuth.insertIdentity({
        id: "identity_owner",
        user_id: "user_owner",
        provider: "oidc",
        issuer,
        subject: "private-subject",
        preferred_username: null,
        email_at_provider: null,
        linked_at: timestamp,
        last_seen_at: timestamp,
      });
    if (oidc !== true)
      db.browserAuth.upsertCredential({
        user_id: "user_owner",
        login_name: "owner-login",
        password_hash: encodePasswordHash(
          17,
          Buffer.alloc(16),
          Buffer.alloc(32),
        ),
        password_updated_at: timestamp,
      });
  } finally {
    db.close();
  }
  await chmod(databasePath, 0o660);
  for (const files of [f.before, f.after]) {
    files.environment = files.environment.replace(
      setupDatabasePath,
      databasePath,
    );
    if (oidc) {
      Object.assign(files, { oidcSecret: "canary" });
      files.environment = files.environment.replace(
        "AUTH_MODE=password",
        (oidc === "both"
          ? "AUTH_BACKEND=native\nAUTH_PASSWORD_ENABLED=true\nAUTH_OIDC_ENABLED=true"
          : "AUTH_MODE=oidc") +
          "\nOIDC_ISSUER=" +
          issuer +
          "\nOIDC_CLIENT_ID=fixture",
      );
    }
  }
  await f.setup.replace(f.before);
  const prior =
    operation === "consume"
      ? encodePublicAddressReturn(
          machineId,
          generation,
          f.after.environment,
          f.before.environment,
        )
      : null;
  if (prior) await writeFile(f.path, prior);
  f.envelope.candidate = importServerSetupReview(f.after.environment);
  f.envelope.baseSha256 = installationSnapshotDigest(f.before);
  const durableOwner = vi.fn(async (id: string) => {
    if ((await f.setup.journal())?.id !== id)
      throw new Error("No durable owner context");
    return "ours" as const;
  });
  const identity = { databasePath, uid, gid };
  Object.assign(
    f.host,
    lockedInstallationHost(
      { ...f.host, ownerState: durableOwner },
      f.setup,
      { fd: 42 },
      identity,
    ),
    { returnReaderEvidence: f.readers },
  );
  function edit(sql: string) {
    const writer = new DatabaseSync(databasePath);
    try {
      writer.exec(sql);
    } finally {
      writer.close();
    }
  }
  return { ...f, databasePath, lockPath, prior, durableOwner, edit };
}

it.each(["publish", "consume"])(
  "checks the locked %s owner independently until a journal exists",
  async (operation) => {
    const f = await ownerApply(operation, operation === "consume");
    const save = vi.spyOn(f.setup, "saveJournal");
    f.approve.mockImplementationOnce((review) => {
      expect(f.durableOwner).not.toHaveBeenCalled();
      expect(JSON.stringify(review)).not.toMatch(
        /user_owner|private-subject|owner-login|sqlite|password_hash/,
      );
      f.edit("UPDATE users SET last_login_at='2026-01-02T00:00:00.000Z'");
      return Promise.resolve(review.reviewSha256);
    });
    await expect(f.apply(vi.fn())).resolves.toEqual({ installed: true });
    expect(f.durableOwner).toHaveBeenCalled();
    const pending = save.mock.calls[0]?.[0];
    expect(pending?.publicAddressReturn).toBeDefined();
    expect(JSON.stringify(pending)).not.toMatch(
      /ownerSha256|user_owner|private-subject|owner-login|password_hash/,
    );
    expect(await f.store.read(machineId, f.after.environment)).toBe(
      pending?.publicAddressReturn?.contents,
    );
  },
);

it("requires both snapshots to match the protected database and authentication policy", async () => {
  const f = await ownerApply("publish", true);
  const inspect = f.host.returnOwnerEvidence?.bind(f.host);
  if (!inspect) throw new Error("Missing owner check");
  const current = f.before.environment;
  const destination = f.after.environment;
  await expect(inspect(f.setup, current, destination)).resolves.toMatch(
    /^[a-f0-9]{64}$/,
  );
  for (const [from, to] of [
    [current.replace(f.databasePath, setupDatabasePath), destination],
    [current, destination.replace(f.databasePath, setupDatabasePath)],
    [
      current,
      destination.replace("OIDC_CLIENT_ID=fixture", "OIDC_CLIENT_ID=changed"),
    ],
  ] as const)
    await expect(inspect(f.setup, from, to)).rejects.toThrow();
  await expect(inspect(f.reopen().setup, current, destination)).rejects.toThrow(
    "adapter",
  );
  expect(f.durableOwner).not.toHaveBeenCalled();
});

it.each([
  "missing",
  "hardlink",
  "unsafe mode",
  "unknown database",
  "disabled",
  "demoted",
  "malformed password",
  "wrong issuer",
  "lost lock",
  "replaced lock",
])(
  "requires protected database and owner evidence before approval with %s",
  async (fault) => {
    const f = await ownerApply("consume", fault === "wrong issuer");
    if (fault === "missing") await unlink(f.databasePath);
    if (fault === "hardlink")
      await link(f.databasePath, f.databasePath + ".link");
    if (fault === "unsafe mode") await chmod(f.databasePath, 0o666);
    if (fault === "unknown database") f.edit("DELETE FROM audit_export_state");
    if (fault === "disabled") f.edit("UPDATE users SET status='disabled'");
    if (fault === "demoted") f.edit("UPDATE users SET role='admin'");
    if (fault === "malformed password")
      f.edit(
        "UPDATE local_credentials SET password_hash=lower(hex(zeroblob(64)))",
      );
    if (fault === "wrong issuer")
      f.edit("UPDATE user_identities SET issuer=issuer||'/'");
    if (fault === "lost lock")
      vi.mocked(readMutationIdentity).mockResolvedValue(null);
    if (fault === "replaced lock") {
      await rename(f.lockPath, f.lockPath + ".old");
      await writeFile(f.lockPath, "");
    }
    const save = vi.spyOn(f.setup, "saveJournal");
    await expect(f.apply()).rejects.toThrow(invalid);
    expect(f.approve).not.toHaveBeenCalled();
    expect(f.durableOwner).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(await readFile(f.path, "utf8")).toBe(f.prior);
    if (fault === "missing")
      await expect(stat(f.databasePath)).rejects.toMatchObject({
        code: "ENOENT",
      });
  },
);

it.each([
  "revocation",
  "version",
  "replacement owner",
  "replacement database",
  "database ID",
  "registration",
  "identity",
  "lock",
])(
  "rejects %s drift during approval and again at the first rename",
  async (fault) => {
    for (const atRename of [false, true]) {
      const f = await ownerApply(
        atRename ? "consume" : "publish",
        fault === "identity",
      );
      async function drift() {
        if (fault === "revocation")
          f.edit("UPDATE users SET status='disabled'");
        if (fault === "version")
          f.edit("UPDATE users SET security_version=security_version+1");
        if (fault === "replacement owner")
          f.edit(`
          BEGIN;
          PRAGMA defer_foreign_keys=ON;
          UPDATE users SET id='user_other';
          UPDATE local_credentials SET user_id='user_other';
          COMMIT;
        `);
        if (fault === "replacement database") {
          await copyFile(f.databasePath, f.databasePath + ".copy");
          await chmod(f.databasePath + ".copy", 0o660);
          await rename(f.databasePath + ".copy", f.databasePath);
        }
        if (fault === "database ID")
          f.edit(
            "UPDATE audit_export_state SET database_id=lower(hex(zeroblob(32)))",
          );
        if (fault === "registration")
          f.edit("UPDATE local_credentials SET login_name='other-login'");
        if (fault === "identity")
          f.edit("UPDATE user_identities SET subject='another-subject'");
        if (fault === "lock")
          vi.mocked(readMutationIdentity).mockResolvedValue(null);
      }
      const save = vi.spyOn(f.setup, "saveJournal");
      if (atRename) {
        const write = f.setup.write.bind(f.setup);
        vi.spyOn(f.setup, "write").mockImplementationOnce(
          (slot, contents, guard) =>
            write(slot, contents, async () => {
              await drift();
              await guard?.();
            }),
        );
      } else
        f.approve.mockImplementationOnce(async (review) => {
          await drift();
          return review.reviewSha256;
        });
      await expect(f.apply()).rejects.toThrow(invalid);
      expect(f.approve).toHaveBeenCalledOnce();
      expect(save).toHaveBeenCalledTimes(atRename ? 1 : 0);
      expect(f.durableOwner).not.toHaveBeenCalled();
      expect(f.pause).not.toHaveBeenCalled();
      expect(await f.setup.journal()).toBeNull();
      expect(await f.store.read(machineId, f.before.environment)).toBe(f.prior);
    }
  },
);

it("does not infer an intent from an ordinary ingress apply or credentials", async () => {
  const f = await reviewedApply("replace");
  const save = vi.spyOn(f.setup, "saveJournal");
  await writeFile(f.path, "stale");
  await expect(
    applyInstallation(
      f.setup,
      f.host,
      f.envelope,
      { publicAddressReturn: f.request },
      vi.fn(),
    ),
  ).resolves.toEqual({ installed: true });
  expect(save).toHaveBeenCalled();
  for (const [journal] of save.mock.calls)
    expect(journal).not.toHaveProperty("publicAddressReturn");
  expect(f.approve).not.toHaveBeenCalled();
  expect(f.host.returnDestination?.serving).not.toHaveBeenCalled();
  expect(await readFile(f.path, "utf8")).toBe("stale");
});

it("preserves an incompatible generation on a proposed publication for local review", async () => {
  const f = await reviewedApply("replace");
  const stale = encodePublicAddressReturn(machineId, generation, before, third);
  await writeFile(f.path, stale);
  const write = vi.spyOn(f.setup, "write");
  await expect(f.apply()).rejects.toThrow(invalid);
  expect(f.approve).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(await readFile(f.path, "utf8")).toBe(stale);
});

it.each(["publish", "replace", "consume"])(
  "binds reviewed %s to the first save, overrides and every later phase",
  async (operation) => {
    const f = await reviewedApply(operation);
    const save = vi.spyOn(f.setup, "saveJournal");
    await expect(
      f.apply(async () => {
        const pending = await f.reopen().setup.journal();
        expect(pending?.phase).toBe("pending");
        expect(pending?.publicAddressReturn).toBeDefined();
        expect(await f.store.read(machineId, f.before.environment)).toBe(
          operation === "publish" ? null : bytes,
        );
        f.events.push("override");
      }),
    ).resolves.toEqual({ installed: true });
    expect(f.events).toEqual([
      "preflight",
      "approved",
      "override",
      "health",
      "finalize",
      "resume",
    ]);
    expect(f.approve).toHaveBeenCalledOnce();
    const review = f.approve.mock.calls[0]?.[0];
    if (!review) throw new Error("Missing review");
    const { generation: id, reviewSha256: approval, ...evidence } = review;
    expect(id).toMatch(/^[a-f0-9]{48}$/);
    expect(approval).toMatch(/^[a-f0-9]{64}$/);
    expect(evidence).toEqual({
      operation: f.request.operation,
      currentOrigin:
        operation === "publish"
          ? "https://old.example.test:8443"
          : "https://new.example.test:8443",
      destinationOrigin: f.envelope.candidate.deployment.ingress?.publicOrigin,
      recordSha256: operation === "publish" ? null : recordSha256,
    });
    expect(JSON.stringify(review)).not.toMatch(/canary|PASSWORD|sqlite/);
    const journals = save.mock.calls.map(([value]) => value);
    const pending = journals[0];
    const result =
      operation === "consume"
        ? null
        : encodePublicAddressReturn(
            machineId,
            review.generation,
            f.before.environment,
            f.after.environment,
          );
    expect(pending).toMatchObject({
      id: review.generation,
      phase: "pending",
      before: f.before,
      after: f.after,
      units: f.units,
      publicAddressReturn: {
        contents: result,
        replacesSha256: review.recordSha256,
        consumedGeneration: operation === "consume" ? generation : null,
      },
    });
    expect(journals).toEqual(
      ["pending", "owner-ready", "committed"].map((phase) => ({
        ...pending,
        phase,
      })),
    );
    expect(await f.store.read(machineId, f.after.environment)).toBe(result);
    expect(await f.setup.journal()).toBeNull();
  },
);

it("rejects replay of an approved digest in another transaction on the same deployment", async () => {
  const f = await reviewedApply("replace");
  const save = vi
    .spyOn(f.setup, "saveJournal")
    .mockRejectedValueOnce(new Error("interrupted"));
  await expect(f.apply()).rejects.toThrow("interrupted");
  const approved = f.approve.mock.calls[0]?.[0];
  if (!approved) throw new Error("Missing review");
  f.approve.mockResolvedValueOnce(approved.reviewSha256);
  await expect(f.apply()).rejects.toThrow(invalid);
  const retry = f.approve.mock.calls[1]?.[0];
  expect(retry?.generation).not.toBe(approved.generation);
  expect(retry?.reviewSha256).not.toBe(approved.reviewSha256);
  expect(save).toHaveBeenCalledOnce();
  expect(f.pause).not.toHaveBeenCalled();
  expect(await readFile(f.path, "utf8")).toBe(bytes);
});

it.each(["record", "machine", "after", "rollback", "candidate", "readers"])(
  "rejects %s drift during asynchronous approval before calling saveJournal",
  async (fault) => {
    const f = await reviewedApply("replace");
    const save = vi.spyOn(f.setup, "saveJournal");
    f.approve.mockImplementationOnce(async (review) => {
      if (fault === "record") await writeFile(f.path, other);
      if (fault === "machine")
        vi.mocked(readSetupMachineId).mockResolvedValueOnce("e".repeat(32));
      if (fault === "after") f.after.privateKey = "changed";
      if (fault === "readers")
        f.host.returnReaderEvidence = () => Promise.resolve("d".repeat(64));
      if (fault === "rollback" && f.rollback) f.rollback.nginx = "changed";
      if (fault === "candidate")
        f.envelope.candidate = importServerSetupReview(before);
      return review.reviewSha256;
    });
    await expect(f.apply()).rejects.toThrow(invalid);
    expect(save).not.toHaveBeenCalled();
    expect(await readFile(f.path, "utf8")).toBe(
      fault === "record" ? other : bytes,
    );
  },
);

it.each(["publish", "replace", "consume"])(
  "recovers %s from the first pending rename without approval or a slot mutation",
  async (operation) => {
    const f = await reviewedApply(operation);
    vi.spyOn(f.setup, "sync").mockRejectedValueOnce(new Error("interrupted"));
    await expect(f.apply(vi.fn())).rejects.toThrow("interrupted");
    expect(f.pause).not.toHaveBeenCalled();
    expect(f.host.stop).not.toHaveBeenCalled();
    const retry = f.reopen();
    const pending = await retry.setup.journal();
    expect(pending?.phase).toBe("pending");
    expect(pending?.publicAddressReturn).toBeDefined();
    await expect(
      recoverInstallation(retry.setup, recoveryHost().host),
    ).resolves.toEqual({ recovered: true, rolledBack: true });
    expect(await retry.setup.snapshotFiles(f.before)).toEqual(
      f.rollback ?? f.before,
    );
    expect(await retry.store.read(machineId, f.before.environment)).toBe(
      operation === "publish" ? null : bytes,
    );
    expect(await retry.setup.journal()).toBeNull();
  },
);

it.each([
  "initial",
  "forward",
  "preflight",
  "stale base",
  "endpoint",
  "destination",
  "lock",
  "owner",
  "missing owner check",
  "missing destination observer",
  "missing local confirmation",
  "missing reader check",
  "caller reader flags",
  "unverified readers",
  "invalid owner evidence",
  "adapter",
  "boot",
  "foreground",
  "fallback",
  "destinationHealth",
  "approval",
  "approve",
  "compatibility",
  "missing record",
  "incompatible record",
  "wrong direction",
])("refuses %s evidence before the first pending write", async (fault) => {
  const f = await reviewedApply("consume");
  const write = vi.spyOn(f.setup, "write");
  const save = vi.spyOn(f.setup, "saveJournal");
  if (fault === "initial") f.host.kind = "initial";
  if (fault === "forward") f.host.preflight = () => ({ recoverForward: true });
  if (fault === "preflight") f.host.preflight = () => undefined;
  if (fault === "stale base")
    f.host.preflight = async () => {
      await writeFile(f.setup.slot("nginx").path, "edit");
      return { recoverForward: false };
    };
  if (fault === "endpoint") {
    f.host.files = () => f.before;
    f.envelope.candidate = importServerSetupReview(f.before.environment);
  }
  if (fault === "destination")
    f.envelope.candidate = importServerSetupReview(third);
  if (fault === "lock") delete f.host.assertReturnLock;
  if (fault === "owner")
    f.host.returnOwnerEvidence = () => Promise.reject(new Error("foreign"));
  if (fault === "missing owner check") delete f.host.returnOwnerEvidence;
  if (fault === "missing destination observer") delete f.host.returnDestination;
  if (fault === "missing local confirmation")
    delete f.host.confirmReturnDestination;
  if (fault === "missing reader check") delete f.host.returnReaderEvidence;
  if (fault === "caller reader flags")
    f.request.compatibility = () => ({ ...f.support });
  if (fault === "unverified readers")
    f.host.returnReaderEvidence = () => Promise.resolve("compatible");
  if (fault === "invalid owner evidence")
    f.host.returnOwnerEvidence = () => Promise.resolve("ours");
  if (fault === "adapter") delete f.host.queueRecoveryActivation;
  if (
    fault === "boot" ||
    fault === "foreground" ||
    fault === "fallback" ||
    fault === "destinationHealth"
  )
    f.support[fault] = false;
  if (fault === "approval") f.approve.mockResolvedValueOnce(reviewSha256);
  if (fault === "approve" || fault === "compatibility")
    Reflect.deleteProperty(f.request, fault);
  if (fault === "missing record") await unlink(f.path);
  if (fault === "incompatible record")
    await writeFile(
      f.path,
      encodePublicAddressReturn(machineId, generation, before, third),
    );
  if (fault === "wrong direction") f.request.operation = "publish";
  const prior = await readFile(f.path, "utf8").catch(() => null);
  await expect(f.apply()).rejects.toThrow();
  if (fault !== "approval") expect(f.approve).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(f.pause).not.toHaveBeenCalled();
  expect(f.host.stop).not.toHaveBeenCalled();
  expect(await readFile(f.path, "utf8").catch(() => null)).toBe(prior);
  expect(await f.setup.journal()).toBeNull();
});

it.each([
  "absence",
  "generation",
  "machine",
  "files",
  "lock",
  "support",
  "readers",
  "journal",
])(
  "rechecks %s at the first pending rename and preserves conflicting evidence",
  async (fault) => {
    const f = await reviewedApply(fault === "absence" ? "publish" : "consume");
    const write = f.setup.write.bind(f.setup);
    const appeared = encodePublicAddressReturn(
      machineId,
      generation,
      third,
      before,
    );
    const conflict = JSON.stringify(installation());
    let attempted = false;
    vi.spyOn(f.setup, "write").mockImplementationOnce((slot, contents, guard) =>
      write(slot, contents, async () => {
        attempted = true;
        if (fault === "absence")
          await writeFile(f.path, appeared, { mode: 0o600 });
        if (fault === "generation") await writeFile(f.path, other);
        if (fault === "machine")
          vi.mocked(readSetupMachineId).mockResolvedValueOnce("e".repeat(32));
        if (fault === "files")
          await writeFile(f.setup.slot("nginx").path, "edited");
        if (fault === "lock")
          f.host.assertReturnLock = () => {
            throw new Error("lost");
          };
        if (fault === "support") f.support.fallback = false;
        if (fault === "readers")
          f.host.returnReaderEvidence = () => Promise.resolve("d".repeat(64));
        if (fault === "journal")
          await writeFile(f.pathToJournal, conflict, { mode: 0o600 });
        await guard?.();
      }),
    );
    await expect(f.apply()).rejects.toThrow();
    expect(attempted).toBe(true);
    expect(f.pause).not.toHaveBeenCalled();
    expect(await readFile(f.path, "utf8")).toBe(
      fault === "absence" ? appeared : fault === "generation" ? other : bytes,
    );
    if (fault === "journal")
      expect(await readFile(f.pathToJournal, "utf8")).toBe(conflict);
    else expect(await f.setup.journal()).toBeNull();
  },
);

it.each(["override", "health", "prior", "journal"])(
  "preserves the prior record and guards rollback after %s failure",
  async (fault) => {
    const f = await reviewedApply("replace");
    const replaceFiles = vi.spyOn(f.setup, "replace");
    if (fault === "health")
      f.host.health = (files) => {
        if (files.environment === third) throw new Error("unhealthy");
      };
    const conflict = JSON.stringify(installation(replace));
    await expect(
      f.apply(async () => {
        if (fault === "override") throw new Error("stale settings");
        if (fault === "prior") await writeFile(f.path, other);
        if (fault === "journal") await writeFile(f.pathToJournal, conflict);
      }),
    ).rejects.toThrow(
      fault === "health"
        ? "PREVIOUS_CONFIGURATION_RESTORED"
        : fault === "override"
          ? "stale settings"
          : "RECOVERY_REQUIRED",
    );
    if (fault !== "health") expect(replaceFiles).not.toHaveBeenCalled();
    expect(await f.setup.snapshotFiles(f.before)).toEqual(
      fault === "health" ? f.rollback : f.before,
    );
    expect(await readFile(f.path, "utf8")).toBe(
      fault === "prior" ? other : bytes,
    );
    if (fault === "journal")
      expect(await readFile(f.pathToJournal, "utf8")).toBe(conflict);
    else if (fault === "prior")
      expect((await f.setup.journal())?.phase).toBe("pending");
    else expect(await f.setup.journal()).toBeNull();
  },
);

async function restart(
  operation: string,
  phase: "pending" | "owner-ready" | "committed" = "committed",
) {
  const f = await journalFixture(operation);
  const journal = { ...f.journal, phase };
  await f.setup.replace(journal.after);
  await f.setup.saveJournal(journal);
  const { setup } = f.reopen();
  return { ...f, ...recoveryHost(), setup, journal };
}

it("composes the locked installation observer only with an owner evidence reader", async () => {
  const { host } = recoveryHost();
  delete host.returnDestination;
  const { setup } = (await fixture()).reopen();
  const bind = () =>
    lockedInstallationHost(
      host,
      setup,
      { fd: 42 },
      {
        ...account,
        databasePath: setupDatabasePath,
      },
    );
  expect(bind().returnDestination).toBeUndefined();
  const { observer } = destinationFixture();
  host.attestReturnDestination = observer.attest;
  const destination = bind().returnDestination;
  expect(destination?.attest).toBe(observer.attest);
  expect(destination).toHaveProperty("open", expect.any(Function));
  host.returnDestination = observer;
  expect(bind).toThrow("Ambiguous");
  expect(observer.attest).not.toHaveBeenCalled();
});

function attachTransport(
  { setup, host }: { setup: ServerInstallStore; host: InstallationHost },
  origin: string | undefined,
) {
  if (!origin || !host.assertReturnLock) throw new Error("Missing fixture");
  const t = installationTransport(origin, setup.slot("nginx").path);
  host.returnDestination = installationDestinationObserver(
    setup,
    host.assertReturnLock.bind(host),
    account,
    t.attest,
    t.io,
  );
  return t;
}

async function confirmedHostname(operation: "publish" | "consume") {
  const f = await ownerApply(operation);
  const retired = "2026-01-02T00:00:00.000Z";
  const database = new RendererDatabase(f.databasePath);
  try {
    database.browserAuth.insertSession({
      token_hash: "a".repeat(64),
      user_id: "user_owner",
      auth_mode: "password",
      identity_id: null,
      user_security_version: 1,
      csrf_hash: "b".repeat(64),
      created_at: "2026-01-01T00:00:00.000Z",
      last_seen_at: retired,
      idle_expires_at: "2026-01-03T00:00:00.000Z",
      absolute_expires_at: "2026-01-04T00:00:00.000Z",
      revoked_at: retired,
    });
  } finally {
    database.close();
  }
  function checkRetired() {
    const db = new DatabaseSync(f.databasePath, { readOnly: true });
    try {
      expect(
        db.prepare("SELECT token_hash, revoked_at FROM web_sessions").all(),
      ).toEqual([{ token_hash: "a".repeat(64), revoked_at: retired }]);
    } finally {
      db.close();
    }
  }
  const origin = f.envelope.candidate.deployment.ingress?.publicOrigin;
  if (!origin) throw new Error("Missing destination");
  const t = attachTransport(f, origin);
  const provider = {
    attest: t.attest,
    available: vi.fn(() => Promise.resolve(true)),
  };
  const credentials = { tls: { certificate, privateKey: f.before.privateKey } };
  f.host.unchanged = installationSettingsUnchanged;
  f.host.validateCredentials = () => credentials;
  f.host.files = (candidate, _, installed) => ({
    ...installed,
    ...credentials.tls,
    environment: serverSetupEnvironmentFile(
      "ingress",
      f.before.environment,
      candidate,
      1001,
    ),
    ...installationIngressFiles(
      "ingress",
      candidate.deployment.ingress,
      installed,
    ),
  });
  let held = false;
  const { applyConfirmed } = installationConfirmation(
    f.setup,
    f.host,
    async (operation) => {
      held = true;
      try {
        return await operation(f.host);
      } finally {
        held = false;
      }
    },
    provider,
  );
  const change: Parameters<typeof applyConfirmed>[0] =
    operation === "publish"
      ? { operation, publicOrigin: origin }
      : { operation };
  const confirm = vi.fn((review: HostnameReview) => {
    expect(held).toBe(true);
    expect(f.events).toEqual(["preflight"]);
    expect(Object.isFrozen(review)).toBe(true);
    expect(Object.isFrozen(review.units)).toBe(true);
    expect(JSON.stringify(review)).not.toMatch(
      /canary|BEGIN CERTIFICATE|sqlite|user_owner|owner-login/,
    );
    return Promise.resolve(review.reviewSha256);
  });
  const save = vi.spyOn(f.setup, "saveJournal");
  vi.mocked(runServerSetupChild).mockClear();
  const apply = () => applyConfirmed(change, credentials, confirm);
  return {
    ...f,
    t,
    provider,
    change,
    origin,
    credentials,
    confirm,
    save,
    apply,
    applyConfirmed,
    checkRetired,
    held: () => held,
  };
}

it("leaves ordinary confirmation independent of a stale hostname record", async () => {
  const f = await reviewedApply();
  await writeFile(f.path, "conflict", { mode: 0o600 });
  f.host.files = () => f.before;
  f.host.unchanged = () => true;
  const { applyConfirmed } = installationConfirmation(
    f.setup,
    f.host,
    (operation) => operation(f.host),
  );
  const confirm = vi.fn<() => void>();
  await expect(
    applyConfirmed(importServerSetupReview(f.before.environment), {}, confirm),
  ).resolves.toEqual({ installed: false, unchanged: true });
  expect(confirm).toHaveBeenCalledOnce();
  expect(f.host.stop).not.toHaveBeenCalled();
  expect(await readFile(f.path, "utf8")).toBe("conflict");
});

it.each(["publish", "consume"] as const)(
  "confirms a locked %s plan once and carries it through destination proof and audit",
  async (operation) => {
    const f = await confirmedHostname(operation);
    await expect(f.apply()).resolves.toEqual({
      installed: true,
      audit: "recorded",
    });
    expect(f.held()).toBe(false);
    f.checkRetired();
    expect(f.confirm).toHaveBeenCalledOnce();
    const pending = f.save.mock.calls[0]?.[0];
    const review = f.confirm.mock.calls[0]?.[0];
    expect(review).toMatchObject({
      operation,
      generation: pending?.id,
      destinationOrigin: f.origin,
      recordSha256:
        f.prior === null
          ? null
          : createHash("sha256").update(f.prior).digest("hex"),
    });
    expect(pending?.publicAddressReturn?.replacesSha256).toBe(
      review?.recordSha256,
    );
    expect(f.save.mock.calls.map(([journal]) => journal.phase)).toEqual([
      "pending",
      "owner-ready",
      "committed",
    ]);
    expect(f.provider.available).toHaveBeenCalledTimes(3);
    expect(f.t.attest.mock.calls.map((call) => call[2])).toEqual([
      "collect",
      "recheck",
      "recheck",
      "recheck",
    ]);
    expect(f.host.confirmReturnDestination).toHaveBeenCalledOnce();
    expect(f.t.wire).toHaveBeenCalledTimes(7);
    expect(await f.setup.journal()).toBeNull();
    const installed = await f.setup.read(f.setup.slot("environment"));
    if (!installed) throw new Error("Missing installed environment");
    expect(importServerSetupReview(installed)).toEqual(f.envelope.candidate);
    expect(await f.store.read(machineId, installed)).toBe(
      operation === "consume" ? null : pending?.publicAddressReturn?.contents,
    );
    expect(runServerSetupChild).toHaveBeenCalledOnce();
    expect(vi.mocked(runServerSetupChild).mock.calls[0]?.[2]).not.toMatch(
      /canary|BEGIN CERTIFICATE|reviewSha256|user_owner/,
    );
  },
);

it.each([
  "unavailable",
  "missing observer",
  "unmanaged",
  "wrong attester",
  "forward repair",
])("does not ask for hostname confirmation with %s", async (fault) => {
  const f = await confirmedHostname("consume");
  if (fault === "unavailable") f.provider.available.mockResolvedValue(false);
  if (fault === "missing observer") delete f.host.returnDestination;
  if (fault === "unmanaged")
    await writeFile(f.setup.slot("nginx").path, "edited");
  if (fault === "wrong attester")
    f.provider.attest = destinationFixture().observer.attest;
  if (fault === "forward repair")
    f.host.preflight = () => ({ recoverForward: true });
  await expect(f.apply()).rejects.toThrow();
  expect(f.confirm).not.toHaveBeenCalled();
  expect(f.t.attest).not.toHaveBeenCalled();
  expect(f.save).not.toHaveBeenCalled();
  expect(await readFile(f.path, "utf8")).toBe(f.prior);
});

it.each([
  "declined",
  "unavailable",
  "revoked",
  "machine",
  "reader",
  "record",
  "override",
  "credential",
  "provider",
])(
  "refuses %s during locked hostname approval before publishing anything",
  async (fault) => {
    const f = await confirmedHostname("consume");
    f.confirm.mockImplementationOnce(async (review) => {
      if (fault === "unavailable")
        f.provider.available.mockResolvedValue(false);
      if (fault === "revoked")
        f.edit("UPDATE users SET security_version=security_version+1");
      if (fault === "machine")
        vi.mocked(readSetupMachineId).mockResolvedValueOnce("e".repeat(32));
      if (fault === "reader") f.support.foreground = false;
      if (fault === "record") await writeFile(f.path, "conflict");
      if (fault === "override")
        vi.mocked(readSetupRuntimeOverrides).mockResolvedValueOnce({
          WORKER_COUNT: 2,
        });
      if (fault === "credential") f.credentials.tls.privateKey += "edited";
      if (fault === "provider")
        f.provider.attest = destinationFixture().observer.attest;
      return fault === "declined" ? "no" : review.reviewSha256;
    });
    await expect(f.apply()).rejects.toThrow(invalid);
    expect(f.held()).toBe(false);
    expect(f.save).not.toHaveBeenCalled();
    expect(f.host.stop).not.toHaveBeenCalled();
    expect(f.t.attest).not.toHaveBeenCalled();
    expect(await readFile(f.path, "utf8")).toBe(
      fault === "record" ? "conflict" : f.prior,
    );
    expect(await f.setup.snapshotFiles(f.before)).toEqual(f.before);
  },
);

it.each(["availability", "overrides", "credentials", "lock"])(
  "rechecks %s inside the first pending rename",
  async (fault) => {
    const f = await confirmedHostname("publish");
    const write = f.setup.write.bind(f.setup);
    vi.spyOn(f.setup, "write").mockImplementationOnce(
      (slot, contents, guard, ...rest) =>
        write(
          slot,
          contents,
          async () => {
            if (fault === "availability")
              f.provider.available.mockRejectedValueOnce(new Error("canary"));
            if (fault === "overrides")
              vi.mocked(readSetupRuntimeOverrides).mockResolvedValueOnce({
                WORKER_COUNT: 2,
              });
            if (fault === "credentials")
              f.credentials.tls.privateKey += "edited";
            if (fault === "lock")
              vi.mocked(readMutationIdentity).mockResolvedValueOnce(null);
            await guard?.();
          },
          ...rest,
        ),
    );
    await expect(f.apply()).rejects.toThrow(invalid);
    expect(f.confirm).toHaveBeenCalledOnce();
    expect(f.save).toHaveBeenCalledOnce();
    expect(await f.setup.journal()).toBeNull();
    expect(await f.store.read(machineId, f.before.environment)).toBeNull();
    expect(f.host.stop).not.toHaveBeenCalled();
  },
);

it("refuses a stale record and a caller-supplied return destination before confirmation", async () => {
  const f = await confirmedHostname("consume");
  const forged = {
    ...f.change,
    operation: "consume" as const,
    publicOrigin: f.origin,
  };
  await expect(
    f.applyConfirmed(forged, f.credentials, f.confirm),
  ).rejects.toThrow(invalid);
  await writeFile(f.path, other);
  await expect(f.apply()).rejects.toThrow(invalid);
  expect(f.confirm).not.toHaveBeenCalled();
  expect(f.save).not.toHaveBeenCalled();
  expect(await readFile(f.path, "utf8")).toBe(other);
});

it.each(["decline", "plan digest", "expired", "replaced", "failed recovery"])(
  "verifies the old configuration on local confirmation failure (%s)",
  async (fault) => {
    const f = await reviewedApply("consume");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 1, 1));
    const confirm = vi.fn<ConfirmDestination>((review) => {
      if (fault === "expired") clock.mockReturnValue(review.expiresAt);
      if (fault === "replaced") delete f.host.confirmReturnDestination;
      if (fault === "failed recovery")
        vi.mocked(f.host.health).mockImplementationOnce(() => {
          throw new Error("Old route unavailable");
        });
      return Promise.resolve(
        fault === "plan digest"
          ? (f.approve.mock.calls[0]?.[0].reviewSha256 ?? null)
          : fault === "expired" || fault === "replaced"
            ? review.confirmationSha256
            : null,
      );
    });
    f.host.confirmReturnDestination = confirm;
    try {
      await expect(f.apply()).rejects.toThrow(
        fault === "failed recovery"
          ? "RECOVERY_REQUIRED"
          : "PREVIOUS_CONFIGURATION_RESTORED",
      );
    } finally {
      clock.mockRestore();
    }
    expect(confirm).toHaveBeenCalledOnce();
    expect(f.host.health).toHaveBeenNthCalledWith(1, f.after);
    expect(f.host.health).toHaveBeenNthCalledWith(2, f.before);
    expect(f.host.finalize).not.toHaveBeenCalled();
    expect(await f.setup.snapshotFiles(f.before)).toEqual(f.before);
    expect(await readFile(f.path, "utf8")).toBe(bytes);
    if (fault === "failed recovery") {
      const journal = await f.setup.journal();
      expect(journal?.phase).toBe("owner-ready");
      expect(JSON.stringify(journal)).not.toMatch(
        /challengeSha256|confirmationSha256|sessionSha256/,
      );
      const { host } = recoveryHost();
      delete host.confirmReturnDestination;
      delete host.returnDestination;
      await expect(
        recoverInstallation(f.reopen().setup, host),
      ).resolves.toEqual({
        recovered: true,
        rolledBack: true,
      });
      expect(host.health).toHaveBeenCalledWith(f.before);
    }
    expect(await f.setup.journal()).toBeNull();
  },
);

it.each([
  "both",
  "missing password",
  "missing callback",
  "same session",
  "different owners",
  "unknown owner",
])(
  "requires both enabled methods for one protected owner (%s)",
  async (fault) => {
    const f = await ownerApply("consume", "both");
    const { observer, proof } = destinationFixture("", "both");
    f.host.returnDestination = observer;
    observer.attest.mockImplementation((challenge) => {
      const evidence = proof(challenge);
      const password = { ...evidence.password };
      const oidc = { ...evidence.oidc };
      const admin = { ...evidence.admin };
      if (fault === "same session")
        password.sessionSha256 = admin.sessionSha256;
      if (fault === "different owners") password.ownerIdSha256 = "b".repeat(64);
      if (fault === "unknown owner")
        password.ownerIdSha256 =
          oidc.ownerIdSha256 =
          admin.ownerIdSha256 =
            "b".repeat(64);
      return Promise.resolve({
        ...evidence,
        password: fault === "missing password" ? null : password,
        oidc: fault === "missing callback" ? null : oidc,
        admin,
      });
    });
    if (fault === "both") {
      await expect(f.apply()).resolves.toEqual({ installed: true });
      expect(f.host.confirmReturnDestination).toHaveBeenCalledWith(
        expect.objectContaining({ methods: ["password", "oidc"] }),
        expect.any(AbortSignal),
      );
    } else {
      await expect(f.apply()).rejects.toThrow(
        "PREVIOUS_CONFIGURATION_RESTORED",
      );
      expect(observer.attest).toHaveBeenCalled();
      expect(f.host.confirmReturnDestination).not.toHaveBeenCalled();
      expect(await f.setup.snapshotFiles(f.before)).toEqual(f.before);
      expect(await readFile(f.path, "utf8")).toBe(f.prior);
    }
    expect(await f.setup.journal()).toBeNull();
  },
);

it("rolls back if the final staged journal read reaches the original deadline", async () => {
  const f = await reviewedApply("consume");
  const start = Date.UTC(2026, 1, 1);
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  const read = f.setup.read.bind(f.setup);
  let delayed = false;
  vi.spyOn(f.setup, "read").mockImplementation(async (slot, options) => {
    const contents = await read(slot, options);
    if (
      slot.path === f.pathToJournal + ".server-setup-tmp" &&
      contents?.includes('"phase":"committed"')
    ) {
      delayed = true;
      clock.mockReturnValue(start + 300000);
    }
    return contents;
  });
  try {
    await expect(f.apply()).rejects.toThrow("PREVIOUS_CONFIGURATION_RESTORED");
  } finally {
    clock.mockRestore();
  }
  expect(delayed).toBe(true);
  expect(f.host.confirmReturnDestination).toHaveBeenCalledOnce();
  expect(f.host.health).toHaveBeenLastCalledWith(f.before);
  expect(await f.setup.snapshotFiles(f.before)).toEqual(f.before);
  expect(await f.setup.journal()).toBeNull();
  expect(await readFile(f.path, "utf8")).toBe(bytes);
});

it("restores the old address if the local terminal disconnects at the commit rename", async () => {
  const f = await confirmedHostname("consume");
  const check = vi.fn(() => {
    throw new Error("terminal closed");
  });
  Object.assign(f.host, { checkReturnConfirmation: check });
  await expect(f.apply()).rejects.toThrow("PREVIOUS_CONFIGURATION_RESTORED");
  expect(check).toHaveBeenCalledOnce();
  expect(f.host.confirmReturnDestination).toHaveBeenCalledOnce();
  expect(await f.setup.snapshotFiles(f.before)).toEqual(f.before);
  expect(await readFile(f.path, "utf8")).toBe(f.prior);
  expect(await f.setup.journal()).toBeNull();
  f.checkRetired();
});

it("requires independent evidence even after admission and rolls back without undoing revocations", async () => {
  const f = await confirmedHostname("consume");
  f.edit("UPDATE users SET security_version=77");
  f.t.attest.mockResolvedValueOnce(null);
  await expect(f.apply()).rejects.toThrow("PREVIOUS_CONFIGURATION_RESTORED");
  f.checkRetired();
  expect(await f.setup.snapshotFiles(f.before)).toEqual(f.before);
  expect(await readFile(f.path, "utf8")).toBe(f.prior);
  const db = new DatabaseSync(f.databasePath, { readOnly: true });
  try {
    expect(
      db
        .prepare("SELECT security_version FROM users WHERE id='user_owner'")
        .get(),
    ).toMatchObject({ security_version: 77 });
  } finally {
    db.close();
  }
});

it("recovers a confirmed return interrupted after commit without republishing or asking again", async () => {
  const f = await confirmedHostname("consume");
  const replace = vi.spyOn(f.setup, "replace");
  f.host.finalize = () => {
    delete f.host.returnDestination;
    throw new Error("interrupted");
  };
  await expect(f.apply()).rejects.toThrow("RECOVERY_REQUIRED");
  expect((await f.setup.journal())?.phase).toBe("committed");
  expect(await readFile(f.path, "utf8")).toBe(f.prior);
  f.host.finalize = vi.fn();
  const next = attachTransport(f, f.origin);
  await expect(recoverInstallation(f.setup, f.host)).resolves.toEqual({
    recovered: true,
    committed: true,
  });
  expect(next.attest.mock.calls.map((call) => call[2])).toEqual([
    "collect",
    "recheck",
  ]);
  expect(f.host.confirmReturnDestination).toHaveBeenCalledOnce();
  expect(f.confirm).toHaveBeenCalledOnce();
  f.checkRetired();
  expect(replace).toHaveBeenCalledOnce();
  expect(await f.setup.journal()).toBeNull();
  await expect(lstat(f.path)).rejects.toMatchObject({ code: "ENOENT" });
});

it("keeps the commit when owner proof is missing despite successful local probes", async () => {
  const f = await restart("consume");
  const origin = importServerSetupReview(f.context.after).deployment.ingress
    ?.publicOrigin;
  const replace = vi.spyOn(f.setup, "replace");
  const save = vi.spyOn(f.setup, "saveJournal");
  const first = attachTransport(f, origin);
  first.attest.mockResolvedValueOnce(null);
  await expect(recoverInstallation(f.setup, f.host)).rejects.toThrow(invalid);
  expect(first.wire).toHaveBeenCalledTimes(7);
  expect(first.attest).toHaveBeenCalledOnce();
  expect(await f.setup.journal()).toEqual(f.journal);
  expect(await readFile(f.path, "utf8")).toBe(bytes);
  const next = attachTransport(f, origin);
  next.state.workerStart = "9007199254740994";
  await expect(recoverInstallation(f.setup, f.host)).resolves.toEqual({
    recovered: true,
    committed: true,
  });
  expect(next.attest.mock.calls.map((call) => call[2])).toEqual([
    "collect",
    "recheck",
  ]);
  expect(f.host.confirmReturnDestination).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(await f.setup.journal()).toBeNull();
  expect(await f.store.read(machineId, f.context.after)).toBeNull();
});

it.each(["publish", "consume", "worker drift"])(
  "checks the installation worker and transport through commit for %s",
  async (operation) => {
    const f = await reviewedApply(
      operation === "publish" ? "publish" : "consume",
    );
    const origin = f.envelope.candidate.deployment.ingress?.publicOrigin;
    const t = attachTransport(f, origin);
    if (operation === "worker drift") {
      const write = f.setup.write.bind(f.setup);
      vi.spyOn(f.setup, "write").mockImplementation(
        (slot, contents, guard, ...rest) => {
          if (
            slot.path !== f.pathToJournal ||
            !contents?.includes('"phase":"committed"')
          )
            return write(slot, contents, guard, ...rest);
          return write(
            slot,
            contents,
            async () => {
              t.state.workerStart = "9007199254740994";
              await guard?.();
            },
            ...rest,
          );
        },
      );
      await expect(f.apply()).rejects.toThrow(
        "PREVIOUS_CONFIGURATION_RESTORED",
      );
      expect(await readFile(f.path, "utf8")).toBe(bytes);
      expect(await f.setup.snapshotFiles(f.before)).toEqual(f.before);
    } else {
      await expect(f.apply()).resolves.toEqual({ installed: true });
      expect(await f.setup.snapshotFiles(f.after)).toEqual(f.after);
    }
    expect(await f.setup.journal()).toBeNull();
    expect(t.attest).toHaveBeenCalledTimes(4);
    expect(t.wire).toHaveBeenCalledTimes(7);
    expect(t.io.connect).toHaveBeenCalledTimes(11);
    for (const socket of t.sockets) expect(socket.destroy).toHaveBeenCalled();
    expect(t.io.proc.closeSync).toHaveBeenCalledTimes(
      t.opened.mock.calls.length,
    );
  },
);

it.each(["publish", "consume"])(
  "observes the exact %s destination without credentials between generic health and commit",
  async (operation) => {
    const f = await reviewedApply(operation);
    const admin = operation === "publish";
    const { observer, proof } = destinationFixture("", false, admin);
    f.host.returnDestination = observer;
    if (admin) {
      for (const files of [f.before, f.after]) {
        const origin = importServerSetupReview(files.environment).deployment
          .ingress?.publicOrigin;
        if (!origin) throw new Error("Missing fixture origin");
        files.environment += "ADMIN_API_URL=" + origin + "\n";
      }
      await f.setup.replace(f.before);
      f.envelope.baseSha256 = installationSnapshotDigest(f.before);
      f.envelope.candidate = importServerSetupReview(f.after.environment);
    }
    observer.attest.mockImplementationOnce(async (challenge) => {
      expect(f.events.at(-1)).toBe("health");
      const journal = await f.setup.journal();
      expect(journal?.phase).toBe("owner-ready");
      expect(Object.isFrozen(challenge)).toBe(true);
      expect(challenge.challengeSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(challenge).toEqual({
        origin: f.envelope.candidate.deployment.ingress?.publicOrigin,
        accessScope: "local",
        generation: journal?.id,
        issuedAt: challenge.issuedAt,
        expiresAt: challenge.expiresAt,
        challengeSha256: challenge.challengeSha256,
      });
      return proof(challenge);
    });
    await expect(f.apply()).resolves.toEqual({ installed: true });
    expect(observer.attest.mock.calls.map((call) => call[2])).toEqual([
      "collect",
      "recheck",
      "recheck",
      "recheck",
    ]);
    const origin = f.envelope.candidate.deployment.ingress?.publicOrigin;
    if (!origin) throw new Error("Missing fixture origin");
    expect(observer.serving).toHaveBeenCalledWith(origin);
    expect(observer.request.mock.calls.map(([url]) => url)).toEqual(
      [
        "/auth/config",
        "/admin/api/v1/me",
        "/admin/v1/me",
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-authorization-server",
        "/mcp",
        "/health/rendering",
      ].map((path) => origin + path),
    );
    for (const [url, options] of observer.request.mock.calls) {
      expect(options).toMatchObject({
        credentials: "omit",
        redirect: "manual",
        cache: "no-store",
      });
      expect(options.method ?? "GET").toBe(
        url === origin + "/mcp" ? "POST" : "GET",
      );
      expect(JSON.stringify(options)).not.toMatch(
        /cookie|authorization|password|canary/i,
      );
    }
    expect(await f.setup.journal()).toBeNull();
  },
);

it.each([
  "tls",
  "leaf",
  "other template",
  "fallback",
  "denial",
  "origin",
  "methods",
  "login",
  "lockdown",
  "cookie",
  "redirected",
  "/admin/api/v1/me",
  "/admin/v1/me",
  "issuer",
  "passive",
  "worker",
])(
  "rolls back a return on %s despite healthy local services",
  async (fault) => {
    const f = await reviewedApply("consume");
    const { observer } = destinationFixture(fault);
    f.host.returnDestination = observer;
    await expect(f.apply()).rejects.toThrow("PREVIOUS_CONFIGURATION_RESTORED");
    expect(observer.serving).toHaveBeenCalledOnce();
    expect(observer.attest).not.toHaveBeenCalled();
    expect(f.host.finalize).not.toHaveBeenCalled();
    expect(await f.setup.snapshotFiles(f.before)).toEqual(f.before);
    expect(await f.setup.journal()).toBeNull();
    expect(await readFile(f.path, "utf8")).toBe(bytes);
  },
);

it.each([
  ["generation", generation],
  ["origin", "https://wrong.example"],
  ["accessScope", "public"],
  ["challengeSha256", "a".repeat(64)],
  ["trustedLeaf", "old"],
  ["password", null],
  ["password", true],
  ["oidc", { callback: "https://old.example/auth/oidc/callback" }],
  ["adminApiUrl", "https://old.example"],
  ["admin", false],
  ["expiresAt", Number.MAX_SAFE_INTEGER],
  ["issuedAt", 0],
  ["extra", true],
] as const)(
  "requires exact owner evidence for %s before publication",
  async (key, value) => {
    const f = await reviewedApply("replace");
    const { observer, proof } = destinationFixture();
    f.host.returnDestination = observer;
    observer.attest.mockImplementationOnce((challenge) =>
      Promise.resolve({
        ...proof(challenge),
        [key]: value,
      }),
    );
    await expect(f.apply()).rejects.toThrow("PREVIOUS_CONFIGURATION_RESTORED");
    expect(observer.attest).toHaveBeenCalledOnce();
    expect(await f.setup.snapshotFiles(f.before)).toEqual(f.rollback);
    expect(await readFile(f.path, "utf8")).toBe(bytes);
    expect(await f.setup.journal()).toBeNull();
  },
);

it.each(["provider", "client", "route", "callback", "outage", "timeout"])(
  "refuses an OIDC return on %s without exposing observer diagnostics",
  async (fault) => {
    const f = await ownerApply("consume", true);
    const { observer, proof } = destinationFixture("", true);
    f.host.returnDestination = observer;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    observer.attest.mockImplementationOnce((challenge) => {
      if (fault === "timeout") {
        vi.advanceTimersByTime(300000);
        return new Promise(() => {});
      }
      if (fault === "outage")
        return Promise.reject(new Error("private canary"));
      const evidence = proof(challenge);
      return Promise.resolve({
        ...evidence,
        oidc: {
          ...evidence.oidc,
          ...(fault === "provider"
            ? { event: "oidc-discovery" }
            : fault === "client"
              ? { clientSha256: "b".repeat(64) }
              : fault === "route"
                ? { callback: "https://old.example/auth/oidc/callback" }
                : { callback: null }),
        },
      });
    });
    try {
      await expect(f.apply()).rejects.toMatchObject({
        message: "INGRESS_APPLY_FAILED_PREVIOUS_CONFIGURATION_RESTORED",
        cause: new Error("Invalid public address return state"),
      });
    } finally {
      vi.useRealTimers();
    }
    expect(observer.attest).toHaveBeenCalledOnce();
    expect(await f.setup.journal()).toBeNull();
    expect(await readFile(f.path, "utf8")).toBe(f.prior);
  },
);

it.each([
  "worker",
  "owner",
  "adapter",
  "files",
  "record",
  "lock",
  "machine",
  "journal",
])(
  "rechecks %s at the commit rename after fresh destination proof",
  async (fault) => {
    const f = await reviewedApply("consume");
    const { observer, worker } = destinationFixture();
    f.host.returnDestination = observer;
    const write = f.setup.write.bind(f.setup);
    let attempted = false;
    vi.spyOn(f.setup, "write").mockImplementation(
      (slot, contents, guard, ...rest) => {
        if (
          slot.path !== f.pathToJournal ||
          !contents?.includes('"phase":"committed"')
        )
          return write(slot, contents, guard, ...rest);
        return write(
          slot,
          contents,
          async () => {
            attempted = true;
            if (fault === "worker") worker.worker++;
            if (fault === "owner")
              f.host.returnOwnerEvidence = () =>
                Promise.resolve("e".repeat(64));
            if (fault === "adapter")
              f.host.returnDestination = destinationFixture().observer;
            if (fault === "files")
              await writeFile(f.setup.slot("nginx").path, "edit");
            if (fault === "record") await writeFile(f.path, other);
            if (fault === "lock")
              f.host.assertReturnLock = () => {
                throw new Error("lost");
              };
            if (fault === "machine")
              vi.mocked(readSetupMachineId).mockResolvedValueOnce(
                "e".repeat(32),
              );
            if (fault === "journal")
              await writeFile(f.pathToJournal, "conflict");
            await guard?.();
          },
          ...rest,
        );
      },
    );
    await expect(f.apply()).rejects.toThrow();
    expect(observer.attest).toHaveBeenCalledTimes(4);
    expect(attempted).toBe(true);
    expect(f.host.finalize).not.toHaveBeenCalled();
    expect(await readFile(f.path, "utf8")).toBe(
      fault === "record" ? other : bytes,
    );
    if (fault === "journal")
      expect(await readFile(f.pathToJournal, "utf8")).toBe("conflict");
    else expect((await f.setup.journal())?.phase).not.toBe("committed");
    if (fault === "files")
      expect(await readFile(f.setup.slot("nginx").path, "utf8")).toBe("edit");
  },
);

it("rejects an owner security change while the actual destination is being checked", async () => {
  const f = await ownerApply();
  const { observer, proof } = destinationFixture();
  f.host.returnDestination = observer;
  observer.attest.mockImplementationOnce((challenge) => {
    f.edit("UPDATE users SET security_version=security_version+1");
    return Promise.resolve(proof(challenge));
  });
  await expect(f.apply()).rejects.toThrow("PREVIOUS_CONFIGURATION_RESTORED");
  expect(observer.attest).toHaveBeenCalledTimes(2);
  expect(await f.setup.journal()).toBeNull();
  expect(await f.store.read(machineId, f.before.environment)).toBeNull();
});

it("keeps a durable commit when the rename succeeds but fresh proof fails during retry", async () => {
  const f = await reviewedApply("consume");
  const { observer, proof } = destinationFixture();
  f.host.returnDestination = observer;
  const replace = vi.spyOn(f.setup, "replace");
  let interrupted = false;
  observer.attest
    .mockImplementationOnce((challenge) => {
      vi.spyOn(f.setup, "sync").mockRejectedValueOnce(new Error("lost sync"));
      return Promise.resolve(proof(challenge));
    })
    .mockImplementation((challenge, _signal, operation) => {
      if (operation === "collect" && !interrupted) {
        interrupted = true;
        return Promise.resolve(null);
      }
      return Promise.resolve(proof(challenge));
    });
  await expect(f.apply()).rejects.toThrow("RECOVERY_REQUIRED");
  expect(observer.attest).toHaveBeenCalledTimes(5);
  expect(replace).toHaveBeenCalledOnce();
  expect((await f.setup.journal())?.phase).toBe("committed");
  expect(await f.setup.snapshotFiles(f.after)).toEqual(f.after);
  expect(await readFile(f.path, "utf8")).toBe(bytes);
  await expect(recoverInstallation(f.setup, f.host)).resolves.toEqual({
    recovered: true,
    committed: true,
  });
  expect(replace).toHaveBeenCalledOnce();
  expect(await f.store.read(machineId, f.after.environment)).toBeNull();
});

it("requires a new challenge after committed interruption and never republishes or reverses", async () => {
  const f = await restart("consume");
  const { observer, proof } = destinationFixture();
  f.host.returnDestination = observer;
  const replace = vi.spyOn(f.setup, "replace");
  const save = vi.spyOn(f.setup, "saveJournal");
  if (!f.host.finalize) throw new Error("Missing finalize");
  vi.mocked(f.host.finalize).mockImplementationOnce(() => {
    throw new Error("interrupted");
  });
  await expect(recoverInstallation(f.setup, f.host)).rejects.toThrow(
    "interrupted",
  );
  const first = observer.attest.mock.calls[0]?.[0];
  if (!first) throw new Error("Missing challenge");
  observer.attest.mockResolvedValueOnce(proof(first));
  await expect(recoverInstallation(f.setup, f.host)).rejects.toThrow(invalid);
  expect(observer.attest.mock.calls[2]?.[0].challengeSha256).not.toBe(
    first.challengeSha256,
  );
  expect(await f.setup.journal()).toEqual(f.journal);
  expect(await readFile(f.path, "utf8")).toBe(bytes);
  delete f.host.returnDestination;
  const stops = vi.mocked(f.host.stop).mock.calls.length;
  await expect(recoverInstallation(f.setup, f.host)).rejects.toThrow(invalid);
  expect(f.host.stop).toHaveBeenCalledTimes(stops);
  await expect(recoverInstallation(f.setup, f.host, true)).resolves.toEqual({
    recovered: true,
    committed: true,
  });
  expect(replace).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(await f.setup.journal()).toBeNull();
  expect(await f.store.read(machineId, f.context.after)).toBeNull();
});

it("completes a fixture-injected intent in finish only after durable commit and timer restoration", async () => {
  const f = await journalFixture();
  const { host, events } = recoveryHost();
  const { before, after, units } = f.journal;
  await f.setup.replace(before);
  vi.spyOn(f.setup, "snapshot").mockResolvedValue(before);
  host.files = () => after;
  host.units = () => units;
  const save = f.setup.saveJournal.bind(f.setup);
  // Stand in for future approval only at the first save. Live apply has no
  // way to request or construct the intent.
  vi.spyOn(f.setup, "saveJournal").mockImplementationOnce((pending) => {
    expect(pending).not.toHaveProperty("publicAddressReturn");
    Object.assign(pending, {
      id: f.journal.id,
      publicAddressReturn: f.journal.publicAddressReturn,
    });
    return save(pending);
  });
  host.finalize = async () => {
    expect(await f.reopen().setup.journal()).toEqual({
      ...f.journal,
      phase: "committed",
    });
    expect(await f.store.read(machineId, before.environment)).toBeNull();
    events.push("finalize");
  };
  const write = f.setup.write.bind(f.setup);
  vi.spyOn(f.setup, "write").mockImplementation((slot, ...args) => {
    if (slot.path === f.path) events.push("publish");
    return write(slot, ...args);
  });
  await expect(
    applyInstallation(
      f.setup,
      host,
      {
        candidate: {},
        baseSha256: installationSnapshotDigest(before),
      },
      {},
    ),
  ).resolves.toEqual({ installed: true });
  expect(events).toEqual(["health", "finalize", "resume", "publish"]);
  expect(await f.setup.journal()).toBeNull();
  expect(await readFile(f.path, "utf8")).toBe(bytes);
});

it.each(["publish", "replace", "consume"])(
  "retries committed %s from exact result at boot after foreground sync failure",
  async (operation) => {
    const f = await restart(operation);
    const replaceFiles = vi.spyOn(f.setup, "replace");
    const save = vi.spyOn(f.setup, "saveJournal");
    vi.spyOn(f.setup, "sync").mockRejectedValueOnce(new Error("interrupted"));
    await expect(recoverInstallation(f.setup, f.host)).rejects.toThrow(invalid);
    expect(f.events).toEqual(["health", "finalize", "resume"]);
    expect(replaceFiles).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    const retry = f.reopen();
    expect(await retry.setup.journal()).toEqual(f.journal);
    expect(await retry.store.read(machineId, f.context.after)).toBe(
      f.journal.publicAddressReturn.contents,
    );
    const { host, events } = recoveryHost();
    const write = vi.spyOn(retry.setup, "write");
    const sync = vi.spyOn(retry.setup, "sync");
    await expect(recoverInstallation(retry.setup, host, true)).resolves.toEqual(
      {
        recovered: true,
        committed: true,
      },
    );
    expect(events).toEqual(["finalize", "resume"]);
    expect(host.start).not.toHaveBeenCalled();
    expect(host.stop).not.toHaveBeenCalled();
    expect(host.queueRecoveryActivation).not.toHaveBeenCalled();
    expect(write.mock.calls.map(([slot]) => slot.path)).toEqual([
      f.pathToJournal,
    ]);
    expect(sync).toHaveBeenCalledTimes(2);
    expect(await retry.setup.journal()).toBeNull();
    expect(await retry.setup.snapshotFiles(f.journal.after)).toEqual(
      f.journal.after,
    );
    expect(await retry.store.read(machineId, f.context.after)).toBe(
      f.journal.publicAddressReturn.contents,
    );
  },
);

it.each(["finalize", "timers", "cleanup"])(
  "keeps the commit through interrupted boot %s and resumes in the foreground",
  async (fault) => {
    const f = await restart("consume");
    const fail = () => {
      throw new Error("interrupted");
    };
    if (fault === "finalize") f.host.finalize = fail;
    if (fault === "timers" && f.host.refreshTimers)
      f.host.refreshTimers.resume = fail;
    if (fault === "cleanup")
      vi.spyOn(f.setup, "clear").mockImplementationOnce(fail);
    await expect(recoverInstallation(f.setup, f.host, true)).rejects.toThrow(
      "interrupted",
    );
    const retry = f.reopen();
    expect(await retry.setup.journal()).toEqual(f.journal);
    expect(await retry.store.read(machineId, f.context.before)).toBe(
      fault === "cleanup" ? null : bytes,
    );
    const replaceFiles = vi.spyOn(retry.setup, "replace");
    const { host, events } = recoveryHost();
    await expect(recoverInstallation(retry.setup, host)).resolves.toEqual({
      recovered: true,
      committed: true,
    });
    expect(events).toEqual(["health", "finalize", "resume"]);
    expect(replaceFiles).not.toHaveBeenCalled();
    expect(await readdir(f.root)).toEqual([]);
  },
);

it.each(["machine", "owner", "files", "journal", "lock", "record"])(
  "vetoes %s drift inside the protected record write and leaves evidence",
  async (fault) => {
    const f = await restart(
      fault === "machine" || fault === "owner" || fault === "record"
        ? "consume"
        : "replace",
    );
    const write = f.setup.write.bind(f.setup);
    const changed = JSON.stringify({ ...f.journal, phase: "owner-ready" });
    const before = await readFile(f.pathToJournal, "utf8");
    let attempted = false;
    vi.spyOn(f.setup, "write").mockImplementation(
      (slot, contents, renameGuard, unlinkGuard) => {
        if (slot.path !== f.path) throw new Error("Unexpected write");
        async function drift() {
          attempted = true;
          if (fault === "machine")
            vi.mocked(readSetupMachineId).mockResolvedValueOnce("e".repeat(32));
          if (fault === "owner") f.host.ownerState = () => "none";
          if (fault === "files")
            await writeFile(f.setup.slot("nginx").path, "operator edit");
          if (fault === "journal") await writeFile(f.pathToJournal, changed);
          if (fault === "lock")
            f.host.assertReturnLock = () => {
              throw new Error("lost lock");
            };
          if (fault === "record") await writeFile(f.path, other);
          if (contents === null) await unlinkGuard?.();
          else await renameGuard?.();
        }
        return write(slot, contents, drift, drift);
      },
    );
    await expect(recoverInstallation(f.setup, f.host, true)).rejects.toThrow(
      invalid,
    );
    expect(attempted).toBe(true);
    expect(await readFile(f.path, "utf8")).toBe(
      fault === "record" ? other : bytes,
    );
    expect(await readFile(f.pathToJournal, "utf8")).toBe(
      fault === "journal" ? changed : before,
    );
    if (fault === "files")
      expect(await readFile(f.setup.slot("nginx").path, "utf8")).toBe(
        "operator edit",
      );
  },
);

it.each(["journal", "owner", "files", "record", "machine"])(
  "guards the final journal unlink against %s drift after publication",
  async (fault) => {
    const f = await restart("replace");
    const write = f.setup.write.bind(f.setup);
    const changed = JSON.stringify({
      phase: "committed",
      ...Object.fromEntries(
        Object.entries(f.journal).filter(([key]) => key !== "phase"),
      ),
    });
    let attempted = false;
    vi.spyOn(f.setup, "write").mockImplementation(
      (slot, contents, renameGuard, unlinkGuard) => {
        if (slot.path !== f.pathToJournal)
          return write(slot, contents, renameGuard, unlinkGuard);
        return write(slot, contents, renameGuard, async () => {
          attempted = true;
          if (fault === "journal") await writeFile(f.pathToJournal, changed);
          if (fault === "owner") f.host.ownerState = () => "foreign";
          if (fault === "files")
            await writeFile(f.setup.slot("nginx").path, "operator edit");
          if (fault === "record") await writeFile(f.path, other);
          if (fault === "machine")
            vi.mocked(readSetupMachineId).mockResolvedValueOnce("e".repeat(32));
          await unlinkGuard?.();
        });
      },
    );
    await expect(recoverInstallation(f.setup, f.host)).rejects.toThrow();
    expect(attempted).toBe(true);
    expect(await readFile(f.pathToJournal, "utf8")).toBe(
      fault === "journal" ? changed : JSON.stringify(f.journal),
    );
    expect(await readFile(f.path, "utf8")).toBe(
      fault === "record" ? other : f.journal.publicAddressReturn.contents,
    );
  },
);

it.each(["publish", "replace", "consume"])(
  "retains the prior record during %s rollback through repeated boot and activation failure",
  async (operation) => {
    const f = await restart(
      operation,
      operation === "publish" ? "pending" : "owner-ready",
    );
    const restored = f.journal.rollback ?? f.journal.before;
    const prior = operation === "publish" ? null : bytes;
    await expect(recoverInstallation(f.setup, f.host, true)).resolves.toEqual({
      recovered: true,
      pendingHealth: true,
    });
    expect(f.host.start).not.toHaveBeenCalled();
    expect(f.host.health).not.toHaveBeenCalled();
    expect(await f.setup.snapshotFiles(restored)).toEqual(restored);
    const pending = { ...f.journal, phase: "restoring-activation" };
    expect(await f.setup.journal()).toEqual(pending);
    const retry = f.reopen();
    const replaceFiles = vi.spyOn(retry.setup, "replace");
    await recoverInstallation(retry.setup, f.host, true);
    expect(f.host.queueRecoveryActivation).toHaveBeenCalledTimes(2);
    f.host.health = () => {
      throw new Error("interrupted");
    };
    await expect(
      recoverInstallation(retry.setup, f.host, false, true),
    ).rejects.toThrow("interrupted");
    expect(await retry.setup.journal()).toEqual(pending);
    expect(replaceFiles).not.toHaveBeenCalled();
    expect(await retry.store.read(machineId, f.context.before)).toBe(prior);
    const final = f.reopen();
    const { host } = recoveryHost();
    const write = vi.spyOn(final.setup, "write");
    await expect(
      recoverInstallation(final.setup, host, false, true),
    ).resolves.toEqual({
      recovered: true,
      rolledBack: true,
    });
    expect(host.finalize).not.toHaveBeenCalled();
    expect(write.mock.calls.map(([slot]) => slot.path)).toEqual([
      f.pathToJournal,
    ]);
    expect(await final.store.read(machineId, f.context.before)).toBe(prior);
  },
);

it.each(["pending", "owner-ready", "committed"] as const)(
  "preserves a conflicting record and %s evidence before stopping consumers",
  async (phase) => {
    const f = await restart("replace", phase);
    await writeFile(f.path, other);
    const write = vi.spyOn(f.setup, "write");
    await expect(recoverInstallation(f.setup, f.host)).rejects.toThrow(invalid);
    expect(f.pause).not.toHaveBeenCalled();
    expect(f.host.stop).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(await f.setup.journal()).toEqual(f.journal);
    expect(await readFile(f.path, "utf8")).toBe(other);
  },
);

it.each(["finalize", "resume"])(
  "rechecks committed evidence after %s before attempting a record write",
  async (boundary) => {
    const f = await restart("publish");
    const write = vi.spyOn(f.setup, "write");
    const edit = () =>
      writeFile(f.setup.slot("environment").path, f.context.before);
    if (boundary === "finalize") f.host.finalize = edit;
    else if (f.host.refreshTimers) {
      // Keep the timer hook synchronous, like the host adapter.
      f.host.refreshTimers.resume = () => {
        f.host.ownerState = () => "none";
      };
    }
    await expect(recoverInstallation(f.setup, f.host, true)).rejects.toThrow(
      invalid,
    );
    expect(write).not.toHaveBeenCalled();
    expect(await f.setup.journal()).toEqual(f.journal);
    expect(await readdir(f.root)).toEqual(["journal.json"]);
  },
);

it("does not mistake a missing prior record for completed consumption during rollback activation", async () => {
  const f = await restart("consume", "owner-ready");
  await recoverInstallation(f.setup, f.host, true);
  await unlink(f.path);
  const retry = f.reopen();
  const { host, pause } = recoveryHost();
  await expect(
    recoverInstallation(retry.setup, host, false, true),
  ).rejects.toThrow(invalid);
  expect(host.start).not.toHaveBeenCalled();
  expect(pause).not.toHaveBeenCalled();
  expect(await retry.setup.journal()).toEqual({
    ...f.journal,
    phase: "restoring-activation",
  });
  expect(await readdir(f.root)).toEqual(["journal.json"]);
});

it("keeps rollback evidence if the prior record changes during foreground health", async () => {
  const f = await restart("replace", "pending");
  f.host.health = () => writeFile(f.path, other);
  await expect(recoverInstallation(f.setup, f.host)).rejects.toThrow(invalid);
  expect(await f.setup.snapshotFiles(f.journal.before)).toEqual(
    f.journal.rollback,
  );
  expect(await f.setup.journal()).toEqual(f.journal);
  expect(await readFile(f.path, "utf8")).toBe(other);
});

it("refuses an adapter without proof of the held lock before pausing timers or replacing files", async () => {
  const f = await restart("publish", "pending");
  delete f.host.assertReturnLock;
  const write = vi.spyOn(f.setup, "write");
  await expect(recoverInstallation(f.setup, f.host)).rejects.toThrow(
    "requires recovery",
  );
  expect(f.pause).not.toHaveBeenCalled();
  expect(f.host.stop).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(await f.setup.journal()).toEqual(f.journal);
});
