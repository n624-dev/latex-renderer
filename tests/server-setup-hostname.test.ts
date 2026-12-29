import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Script } from "node:vm";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import * as initial from "../deploy/scripts/server-setup-initial-host.mjs";
import * as prepare from "../deploy/scripts/server-setup-prepare.mjs";
import { createExistingSetupWizardHost } from "../deploy/scripts/server-setup-operations.mjs";
import type { createPreparedServerSetupHost } from "../deploy/scripts/server-setup.mjs";
import {
  recoverInstallation,
  type InstallationJournal,
} from "../deploy/scripts/server-install-transaction.mjs";
import {
  importServerSetupReview,
  setupAuditWarning,
} from "../packages/server-setup-core/src/index.mjs";
import { encodePublicAddressReturn } from "../deploy/scripts/public-address-return.mjs";
import { hostnameMethodsProven } from "../deploy/scripts/public-address-return-host.mjs";
import { ServerInstallStore } from "../deploy/scripts/server-install-store.mjs";
import {
  requireWebRecovery,
  setupHostname,
} from "../deploy/scripts/server-setup-hostname.mjs";
import {
  installation,
  pendingReturn,
  publish,
} from "./fixtures/installation-return.js";

const host = vi.hoisted(() => ({
  journal: vi.fn(),
  auth: vi.fn(),
  machine: vi.fn(),
  store: vi.fn(),
}));

vi.mock("../deploy/scripts/server-install-files.mjs", async (load) => ({
  ...(await load<
    typeof import("../deploy/scripts/server-install-files.mjs")
  >()),
  installationJournal: { journal: host.journal },
  readSetupMachineId: host.machine,
  installationStore: host.store,
}));
vi.mock("../deploy/scripts/configure-authentication.mjs", () => ({
  authenticationChangeStatus: host.auth,
  createAuthenticationChangeHost: () => ({ gid: 901 }),
}));

const review = importServerSetupReview(publish.after);
const saved = encodePublicAddressReturn(
  publish.machineId,
  publish.generation,
  publish.before,
  publish.after,
);
const record = vi.fn<() => Promise<string | null>>();
let environment: string;
beforeEach(() => {
  environment = publish.after;
  record.mockReset().mockResolvedValue(null);
  host.machine.mockReset().mockResolvedValue(publish.machineId);
  host.journal.mockReset().mockResolvedValue(null);
  host.auth.mockReset().mockResolvedValue(null);
  const store = new ServerInstallStore("/fixture/installation-transaction", {
    environment: {
      path: "environment",
      gid: 901,
      mode: 0o640,
      maximum: 131072,
    },
  });
  store.privateRoot = async () => {};
  store.read = async ({ path }) => {
    if (path === "environment") return environment;
    if (path.endsWith("/public-address-return.json")) return record();
    if (path.endsWith(".server-setup-tmp")) return null;
    throw new Error("Unexpected read");
  };
  host.store.mockReset().mockReturnValue(store);
});

it("excludes legacy ingress before opening protected hostname evidence", async () => {
  const legacy = importServerSetupReview(
    environment.replace(/^INGRESS_.*\n/gm, ""),
  );
  expect(await setupHostname(legacy, false)).toEqual({ status: "unsupported" });
  expect(host.store).not.toHaveBeenCalled();
});

it.each(["password", "oidc", "both"])(
  "withholds hostname operations for %s",
  async (method) => {
    if (method !== "password")
      environment = environment.replace(
        "AUTH_MODE=password",
        [
          "AUTH_BACKEND=native",
          "AUTH_PASSWORD_ENABLED=" + String(method === "both"),
          "AUTH_OIDC_ENABLED=true",
          "OIDC_ISSUER=https://issuer.example.test",
          "OIDC_CLIENT_ID=private-client",
          "OIDC_DISPLAY_NAME=School",
        ].join("\n"),
      );
    const current = importServerSetupReview(environment);
    expect(
      hostnameMethodsProven(current.deployment.authentication.authentication),
    ).toBe(false);
    expect(await setupHostname(current, false)).toEqual({
      status: "unproven",
      record: false,
    });
    record.mockResolvedValue(
      encodePublicAddressReturn(
        publish.machineId,
        publish.generation,
        environment.replaceAll("new.", "old."),
        environment,
      ),
    );
    expect(await setupHostname(current, false)).toEqual({
      status: "unproven",
      record: true,
    });
  },
);

it("rejects changed or inaccessible evidence without forwarding diagnostics", async () => {
  const unavailable = { status: "unavailable", unproven: true };
  host.machine.mockRejectedValueOnce(new Error("private path"));
  expect(await setupHostname(review, false)).toEqual({
    ...unavailable,
    evidence: "hostnameMachine",
  });
  record.mockRejectedValueOnce(new Error("private canary"));
  expect(await setupHostname(review, false)).toEqual({
    ...unavailable,
    evidence: "hostnameRecord",
  });
  record.mockResolvedValueOnce(saved);
  expect(await setupHostname(review, false)).toEqual({
    ...unavailable,
    evidence: "hostnameRecord",
  });
  record.mockResolvedValue(saved);
  host.machine.mockResolvedValueOnce("d".repeat(32));
  expect(await setupHostname(review, false)).toEqual({
    ...unavailable,
    evidence: "hostnameRecord",
  });
  host.journal
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(installation());
  expect(await setupHostname(review, false)).toEqual({
    ...unavailable,
    evidence: "localRecovery",
  });
  environment = publish.before;
  expect(await setupHostname(review, false)).toEqual({
    ...unavailable,
    evidence: "hostSource",
  });
});

it("keeps authentication and ordinary ingress recovery separate", async () => {
  host.auth.mockResolvedValueOnce({ format: 2, phase: "pending" });
  expect(await setupHostname(review, "existing")).toMatchObject({
    status: "unavailable",
  });
  host.journal.mockResolvedValue(installation());
  expect(await setupHostname(review, "ingress")).toEqual({ status: "other" });
  await requireWebRecovery();
  expect(record).not.toHaveBeenCalled();
});

it("only guides recovery for a matching intent and slot, including committed retries", async () => {
  const journal = await pendingReturn();
  host.journal.mockResolvedValue(journal);
  expect(await setupHostname(review, "ingress")).toEqual({ status: "recover" });
  await expect(requireWebRecovery()).rejects.toThrow();
  record.mockResolvedValue(saved);
  expect(await setupHostname(review, "ingress")).toMatchObject({
    status: "unavailable",
  });
  host.journal.mockResolvedValue({ ...journal, phase: "committed" });
  expect(await setupHostname(review, "ingress")).toEqual({ status: "recover" });
  environment = publish.before;
  expect(
    await setupHostname(importServerSetupReview(environment), "ingress"),
  ).toMatchObject({ status: "unavailable", evidence: "hostSource" });
  record.mockResolvedValue(null);
  host.journal.mockResolvedValue({ ...journal, phase: "restoring-activation" });
  expect(
    await setupHostname(importServerSetupReview(environment), "ingress"),
  ).toEqual({ status: "recover" });
  environment = publish.after;
  expect(await setupHostname(review, "ingress")).toMatchObject({
    status: "unavailable",
    evidence: "hostSource",
  });
  host.journal.mockRejectedValue(new Error("invalid journal"));
  expect(await setupHostname(review, "ingress")).toMatchObject({
    status: "unavailable",
  });
  await expect(requireWebRecovery()).rejects.toThrow();
});

// Run both ends of the private prepared-host pipe in memory. The production
// entry verifies its own installed path before reading the request.
async function preparedRecovery(wire?: string) {
  const source = await readFile(
    new URL("../deploy/scripts/server-setup.mjs", import.meta.url),
    "utf8",
  );
  const entry = source
    .slice(
      source.indexOf("const setupEntry ="),
      source.indexOf("async function main()"),
    )
    .replaceAll("export async function", "async function")
    .replace("import.meta.filename", "installedEntry");
  const release = "/fixture";
  const sent = vi.fn<(input: string) => void>();
  const create = new Script(`(() => {
    ${entry}
    function command(file, args) {
      if (file !== "/usr/bin/python3" || args.at(-1) !== "--recover")
        throw new Error("Unexpected command");
      const stdin = {
        on() { return stdin; },
        end(input) {
          sent(input);
          process.stdin = [Buffer.from(wire ?? input)];
        },
      };
      const reply = Promise.resolve().then(async () => {
        let stdout = "";
        process.stdout = {write(text) { stdout += text; }};
        await runPreparedHostOperation(args.at(-1));
        return {stdout};
      });
      return Object.assign(reply, {child: {stdin}});
    }
    return createPreparedServerSetupHost;
  })()`).runInNewContext({
    process: { geteuid: () => 0, env: {} },
    Buffer,
    dirname,
    join,
    setupAuditWarning,
    createExistingSetupWizardHost,
    sent,
    wire,
    installedEntry: join(release, "deploy/scripts/server-setup.mjs"),
    controlledServerSetupRelease: () => Promise.resolve(release),
    realpath: (path: string) => Promise.resolve(path),
    lstat: () =>
      Promise.resolve({
        uid: 0,
        mode: 0o700,
        isDirectory: () => true,
        isFile: () => true,
      }),
  }) as typeof createPreparedServerSetupHost;
  return { adapter: await create({ deferReview: true }), sent };
}

async function recoveryRace(
  start: InstallationJournal | null,
  replaceAt: "lock" | "transaction" | "never",
) {
  const intent = await pendingReturn();
  const original = JSON.stringify(intent);
  let current: InstallationJournal | null = start;
  let held = false;
  const events: string[] = [];
  const mutate = vi.fn(() => {
    throw new Error("Unexpected mutation or service command");
  });
  const prepareLock = vi
    .spyOn(prepare, "prepareServerSetupMutationLock")
    .mockResolvedValue(undefined);
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const transaction = vi.fn(recoverInstallation);
  const release = vi.fn(() => {
    held = false;
    events.push("release");
  });
  const journal = () => {
    if (held) {
      events.push("read");
      if (replaceAt === "transaction" && transaction.mock.calls.length)
        current = intent;
    }
    return current;
  };
  host.journal.mockImplementation(journal);
  const store = {
    journal,
    replace: mutate,
    saveJournal: mutate,
    clear: mutate,
    assertCompatible: mutate,
  };
  // Use the installed factory and its lock closure with no host I/O.
  const source = await readFile(
    new URL("../deploy/scripts/server-setup-initial-host.mjs", import.meta.url),
    "utf8",
  );
  const factory = source.slice(
    source.indexOf("async function createInitialServerSetupHost("),
  );
  const create = new Script(`(${factory})`).runInNewContext({
    process: { geteuid: () => 0, env: {} },
    command: (path: string) =>
      path === "/usr/bin/getent" ? "group:x:42:" : mutate(),
    account: () => 42,
    controlledServerSetupRelease: () => "/fixture",
    secretRoot: "/fixture",
    databasePath: "/fixture/renderer.sqlite3",
    ServerSetupSecrets: vi.fn(),
    installationStore: () => store,
    installationSettingsUnchanged: vi.fn(),
    refreshTimerGuard: () => ({ pause: mutate, resume: mutate }),
    systemctl: mutate,
    installationConfirmation: initial.installationConfirmation,
    createIngressSetupWizard: initial.createIngressSetupWizard,
    lockedInstallationHost: initial.lockedInstallationHost,
    acquireMutationLock: () => {
      events.push("lock");
      held = true;
      if (replaceAt === "lock") current = intent;
      return { release };
    },
    auditSetupRecovery: (_kind: string, operation: () => Promise<unknown>) =>
      operation(),
    recoverInstallation: transaction,
  }) as typeof initial.createInitialServerSetupHost;
  vi.spyOn(initial, "createInitialServerSetupHost").mockImplementation(create);
  return {
    create,
    transaction,
    prepareLock,
    events,
    mutate,
    unchanged() {
      expect(held).toBe(false);
      expect(release).toHaveBeenCalledOnce();
      expect(mutate).not.toHaveBeenCalled();
      expect(prepareLock).not.toHaveBeenCalled();
      expect(current).toBe(intent);
      expect(JSON.stringify(intent)).toBe(original);
    },
  };
}

it.each(["network", "prepared"] as const)(
  "rejects a hostname intent replacing ordinary ingress at lock acquisition via %s",
  async (path) => {
    const race = await recoveryRace(installation(), "lock");
    const prepared = await preparedRecovery();
    const adapter =
      path === "network" ? await race.create("ingress") : prepared.adapter;
    await requireWebRecovery();
    await expect(adapter.recoverWeb?.()).rejects.toMatchObject({
      code: "RECOVERY_REQUIRED",
    });
    if (path === "prepared")
      expect(prepared.sent).toHaveBeenCalledExactlyOnceWith(
        JSON.stringify("web"),
      );
    expect(race.events).toEqual(["lock", "read", "release"]);
    expect(race.transaction).not.toHaveBeenCalled();
    race.unchanged();
  },
);

it.each(["lock", "transaction"] as const)(
  "protects an absent network journal when an intent appears at %s",
  async (point) => {
    const race = await recoveryRace(null, point);
    const adapter = await race.create("ingress");
    await requireWebRecovery();
    await expect(adapter.recoverWeb?.()).rejects.toMatchObject({
      code: "RECOVERY_REQUIRED",
    });
    expect(race.events).toEqual(
      point === "lock"
        ? ["lock", "read", "release"]
        : ["lock", "read", "read", "release"],
    );
    race.unchanged();
  },
);

it("preserves terminal preparation and ordinary Web recovery on the private pipe", async () => {
  const race = await recoveryRace(installation(), "never");
  race.transaction.mockResolvedValue({ recovered: true });
  const { adapter, sent } = await preparedRecovery();
  await expect(adapter.recoverWeb?.()).resolves.toMatchObject({
    recovered: true,
  });
  expect(race.prepareLock).not.toHaveBeenCalled();
  await expect(adapter.recover?.()).resolves.toMatchObject({ recovered: true });
  expect(race.prepareLock).toHaveBeenCalledOnce();
  expect(sent.mock.calls).toEqual([
    [JSON.stringify("web")],
    [JSON.stringify("terminal")],
  ]);
  expect(race.transaction).toHaveBeenCalledTimes(2);
  expect(race.mutate).not.toHaveBeenCalled();
});

it.each(["", "null", JSON.stringify({ source: "terminal" })])(
  "rejects malformed prepared recovery source %j before dispatch",
  async (wire) => {
    const race = await recoveryRace(installation(), "never");
    const { adapter } = await preparedRecovery(wire);
    await expect(adapter.recoverWeb?.()).rejects.toThrow(
      "Prepared host operation failed",
    );
    expect(host.journal).not.toHaveBeenCalled();
    expect(race.events).toEqual([]);
    expect(race.prepareLock).not.toHaveBeenCalled();
    expect(race.transaction).not.toHaveBeenCalled();
    expect(race.mutate).not.toHaveBeenCalled();
  },
);
