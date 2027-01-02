import {
  encodeIngressManagementRecord,
  disableIngressRecord,
  decodeIngressManagementRecord,
} from "../packages/server-setup-core/src/ingress-management.mjs";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  chmod,
  rm,
  writeFile,
  readFile,
  readdir,
  lstat,
  mkdir,
  symlink,
  link,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:https";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { Script } from "node:vm";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  refreshTimerGuard,
  resumeFailureReason,
} from "../deploy/scripts/http-services.mjs";
import { installationSetupUnits } from "../deploy/scripts/server-setup-units.mjs";
import { ServerInstallStore } from "../deploy/scripts/server-install-store.mjs";
import {
  applyInstallation,
  recoverInstallation,
  reviewInstallation,
  validateInstallationJournal,
  installationReadyForConsumerStart,
  installationUnitActive,
  type InstallationHost,
  type InstallationFiles,
} from "../deploy/scripts/server-install-transaction.mjs";
import {
  checkServerSetupOidc,
  importServerSetupReview,
  patchServerSetupReview,
  validateServerInitialInput,
  validateServerIngressInput,
  createServerSetupSession,
  productionAuthenticationPlan,
  parseEnvironmentFile,
  serverSetupDeploymentReviewEnvironment,
  type ServerSetupReview,
} from "../packages/server-setup-core/src/index.mjs";
import {
  runSetupRecoveryCommand,
  setupRuntimeEnvironment,
} from "../deploy/scripts/setup-runtime-recovery.mjs";
import { createSetupOwner } from "../deploy/scripts/server-setup-owner.mjs";
import { readSetupRuntimeOverrides } from "../deploy/scripts/server-setup-state.mjs";
import {
  inspectInitialSetupDatabase,
  installationSettingsUnchanged,
  installationIngressFiles,
  installationGeneratedConfigChanges,
  installationIngressNeedsRepair,
  preflightIngressRecovery,
  preflightStagedInstallationIngress,
  requireInitialRuntimeInventory,
  serverSetupEnvironmentFile,
} from "../deploy/scripts/server-setup-initial-host.mjs";
import {
  runtimeEnvironment,
  runtimeMode,
} from "../deploy/scripts/runtime-mode.mjs";
import {
  assertServerSetupSockets,
  ingressListenerChanged,
} from "../deploy/scripts/server-setup-network.mjs";
import { checkIngressHttpsHealth } from "../deploy/scripts/server-ingress.mjs";
import { runServerInitialCui } from "../deploy/scripts/server-setup-initial-cui.mjs";
import {
  ingressTlsFixture,
  signedIngressTlsFixture,
} from "./fixtures/server-ingress.js";

const roots: string[] = [];
function trustedIngressTlsFixture(options?: { intermediate?: boolean }) {
  const tls = signedIngressTlsFixture(options);
  const trust = getCACertificates("default");
  setDefaultCACertificates([...trust, tls.ca.toString()]);
  onTestFinished(() => {
    setDefaultCACertificates(trust);
    tls.cleanup();
  });
  return tls;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true });
});
function model(): ServerSetupReview {
  return importServerSetupReview(
    [
      "DEPLOYMENT_MODE=standalone",
      "AUTH_MODE=password",
      "PUBLIC_ORIGIN=https://localhost",
      "RENDERER_PUBLIC_URL=https://localhost",
      "INGRESS_ACCESS_SCOPE=local",
      "INGRESS_TLS_PROVIDER=custom",
      "INGRESS_LISTEN_ADDRESS=127.0.0.1",
      "DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3",
      "STORAGE_ROOT=/var/lib/latex-renderer/storage",
      `RENDERER_IMAGE=sha256:${"a".repeat(64)}`,
      "",
    ].join("\n"),
  );
}
async function initialOwnerState(
  store: ServerInstallStore,
  databasePath: string,
) {
  // Exercise the actual long-lived host closure without root preparation or
  // real service operations. Raw source avoids Vitest's rewritten import names.
  const source = await readFile(
      new URL(
        "../deploy/scripts/server-setup-initial-host.mjs",
        import.meta.url,
      ),
      "utf8",
    ),
    start = source.indexOf("  async function pendingOwner(id) {"),
    end = source.indexOf("  const adapter = {", start);
  if (start < 0 || end < start)
    throw new Error("Missing initial owner closure");
  return new Script(
    `(function () { ${source.slice(start, end)}; return pendingOwner; })()`,
  ).runInNewContext({
    store,
    databasePath,
    rendererUid: process.getuid?.() ?? 0,
    gid: process.getgid?.() ?? 0,
    existingJournal: await store.journal(),
    inspectInitialSetupDatabase,
  }) as (id: string) => Promise<"none" | "ours" | "foreign">;
}
function isolateStoreParents(store: ServerInstallStore, root: string) {
  vi.spyOn(store, "parents").mockImplementation((path) => {
    // The fixture's private directory stands in for the system trust root.
    // Worktree ancestors can be group-writable in shared checkouts.
    if (dirname(path) !== root)
      return Promise.reject(new Error("Path escaped test fixture"));
    return Promise.resolve();
  });
}
async function fixture(
  kind: "initial" | "ingress" = "initial",
  lan = false,
  management = false,
) {
  const root = await mkdtemp(join(tmpdir(), "server-install-fixture-"));
  roots.push(root);
  await chmod(root, 0o700);
  const uid = process.getuid?.() ?? 0,
    gid = process.getgid?.() ?? 0;
  const slots = Object.fromEntries(
    [
      "environment",
      "certificate",
      "privateKey",
      "nginx",
      "oidcSecret",
      ...(lan ? ["lanConfig", "lanInvitation"] : []),
      ...(management ? ["ingressManagement"] : []),
    ].map((name) => [
      name,
      { path: join(root, name), mode: 0o600, maximum: 600 * 1024, gid },
    ]),
  );
  const store = new ServerInstallStore(root, slots, uid);
  isolateStoreParents(store, root);
  let owner: "none" | "ours" | "foreign" = kind === "initial" ? "none" : "ours";
  const active = new Set<string>();
  const host: InstallationHost = {
    kind,
    preflight: vi.fn(),
    validateCredentials: vi.fn(),
    files: vi.fn(() => ({
      environment: "new-environment",
      certificate: "new-cert",
      privateKey: "new-key",
      nginx: "new-nginx",
      oidcSecret: null,
    })),
    units: () => [
      "latex-renderer-api.service",
      "latex-renderer-worker.service",
    ],
    active: (unit) => active.has(unit),
    stop: vi.fn((unit: string) => {
      active.delete(unit);
    }),
    start: vi.fn((unit: string) => {
      active.add(unit);
    }),
    ownerState: () => owner,
    ensureSecrets: vi.fn(),
    createOwner: vi.fn(() => {
      owner = "ours";
    }),
    validatePublished: vi.fn(),
    health: vi.fn(),
  };
  if (kind === "ingress")
    await store.replace({
      environment: "old-environment",
      certificate: "old-cert",
      privateKey: "old-key",
      nginx: "old-nginx",
      oidcSecret: null,
    });
  return {
    root,
    slots,
    uid,
    store,
    host,
    active,
    setOwner: (state: typeof owner) => {
      owner = state;
    },
  };
}

async function installationBytes(root: string) {
  return Promise.all(
    (await readdir(root)).sort().map(async (name) => {
      const path = join(root, name);
      const { ino, mode, nlink } = await lstat(path);
      return { name, ino, mode, nlink, bytes: await readFile(path) };
    }),
  );
}

const conflicts = [
  "ingress-reload.json",
  "ingress-reload.json.server-setup-tmp",
  "journal.json.server-setup-tmp",
];
it.each(conflicts)(
  "refuses %s before initial setup or ingress repair touches files or services",
  async (name) => {
    for (const kind of ["initial", "ingress"] as const) {
      const { store, host, root } = await fixture(kind);
      const review = await reviewInstallation(store, host, model(), {
        readOnly: true,
      });
      await writeFile(join(root, name), "interrupted writer", { mode: 0o600 });
      const before = await installationBytes(root);
      const read = vi.spyOn(store, "read");
      await expect(
        applyInstallation(store, host, review, {}),
      ).rejects.toMatchObject({ code: "RECOVERY_REQUIRED" });
      expect(read).not.toHaveBeenCalled();
      expect(host.preflight).not.toHaveBeenCalled();
      expect(host.stop).not.toHaveBeenCalled();
      expect(host.start).not.toHaveBeenCalled();
      expect(host.createOwner).not.toHaveBeenCalled();
      expect(await installationBytes(root)).toEqual(before);
    }
  },
);

it.each(conflicts)(
  "preserves both transactions across interrupted recovery with %s",
  async (name) => {
    const { store, host, root } = await fixture("ingress");
    const candidate = model();
    const before = await store.snapshot(candidate);
    const after = await host.files(candidate, {}, before);
    const pending = validateInstallationJournal({
      format: 1,
      id: "a".repeat(48),
      kind: "ingress",
      phase: "owner-ready",
      before,
      after,
      units: host.units(candidate, before, after),
    });
    await store.saveJournal(pending);
    await store.replace({ nginx: after.nginx ?? null });
    const competitor = join(root, name);
    await writeFile(competitor, "private incomplete evidence", { mode: 0o600 });
    const interrupted = await installationBytes(root);
    const read = vi.spyOn(store, "read");
    for (const boot of [true, false])
      await expect(
        recoverInstallation(store, host, boot),
      ).rejects.toMatchObject({ code: "RECOVERY_REQUIRED" });
    await expect(store.saveJournal(pending)).rejects.toMatchObject({
      code: "RECOVERY_REQUIRED",
    });
    await expect(store.clear()).rejects.toMatchObject({
      code: "RECOVERY_REQUIRED",
    });
    expect(read).not.toHaveBeenCalled();
    expect(host.stop).not.toHaveBeenCalled();
    expect(host.start).not.toHaveBeenCalled();
    expect(await installationBytes(root)).toEqual(interrupted);

    // Only the fixture owner resolves the conflict. Recovery can then roll back.
    await rm(competitor);
    await expect(recoverInstallation(store, host)).resolves.toMatchObject({
      rolledBack: true,
    });
    expect(await store.snapshot(candidate)).toEqual(before);
    expect(await store.journal()).toBeNull();
  },
);

it("leaves both durable entries untouched if a reload appears before services stop", async () => {
  const { store, host, root } = await fixture("ingress");
  const review = await reviewInstallation(store, host, model(), {
    readOnly: true,
  });
  const save = store.saveJournal.bind(store);
  let interrupted: Awaited<ReturnType<typeof installationBytes>> | undefined;
  vi.spyOn(store, "saveJournal").mockImplementationOnce(async (journal) => {
    await save(journal);
    await writeFile(join(root, "ingress-reload.json"), "reload", {
      mode: 0o600,
    });
    interrupted = await installationBytes(root);
  });
  await expect(
    applyInstallation(store, host, review, {}),
  ).rejects.toMatchObject({ code: "RECOVERY_REQUIRED" });
  expect(await installationBytes(root)).toEqual(interrupted);
  expect(host.stop).not.toHaveBeenCalled();
  expect(host.start).not.toHaveBeenCalled();
});

it("refuses a competing reload that appears while the first journal is staged", async () => {
  const { store, host, root } = await fixture("ingress");
  const review = await reviewInstallation(store, host, model(), {
    readOnly: true,
  });
  const before = await installationBytes(root);
  const write = store.write.bind(store);
  const path = join(root, "ingress-reload.json");
  vi.spyOn(store, "write").mockImplementationOnce(
    (slot, bytes, guard, unlink, options) =>
      write(
        slot,
        bytes,
        async () => {
          await writeFile(path, "other transaction", { mode: 0o600 });
          await guard?.();
        },
        unlink,
        options,
      ),
  );
  await expect(
    applyInstallation(store, host, review, {}),
  ).rejects.toMatchObject({ code: "RECOVERY_REQUIRED" });
  expect(host.stop).not.toHaveBeenCalled();
  expect(host.start).not.toHaveBeenCalled();
  expect(await readFile(path, "utf8")).toBe("other transaction");
  expect(
    (await installationBytes(root)).filter(
      (entry) => entry.name !== "ingress-reload.json",
    ),
  ).toEqual(before);
});

it("never follows dangling journal links or treats unsafe owner evidence as a setup retry", async () => {
  const { store, host, root } = await fixture();
  for (const name of [...conflicts, "journal.json"]) {
    const path = join(root, name);
    await symlink("missing", path);
    await expect(recoverInstallation(store, host)).rejects.toMatchObject({
      code: "RECOVERY_REQUIRED",
    });
    expect((await lstat(path)).isSymbolicLink()).toBe(true);
    await rm(path);
  }
  const path = store.journalSlot().path;
  await writeFile(path, "incomplete");
  await chmod(path, 0o640);
  await expect(recoverInstallation(store, host)).rejects.toMatchObject({
    code: "RECOVERY_REQUIRED",
  });
  await chmod(path, 0o600);
  await link(path, join(root, "alias"));
  await expect(recoverInstallation(store, host)).rejects.toMatchObject({
    code: "RECOVERY_REQUIRED",
  });
  expect(await readFile(path, "utf8")).toBe("incomplete");
  expect(host.stop).not.toHaveBeenCalled();
  expect(host.start).not.toHaveBeenCalled();
});

it.each([false, true])(
  "gates first publication again after owner-ready recovery (boot=%s)",
  async (beforeStart) => {
    const f = await fixture();
    const checkpoint = vi
      .fn<NonNullable<InstallationHost["confirmInitialRuntime"]>>()
      .mockRejectedValue(new Error("Signed advisory checkpoint unavailable"));
    f.host.confirmInitialRuntime = checkpoint;
    const review = await reviewInstallation(f.store, f.host, model());
    await expect(
      applyInstallation(f.store, f.host, review, {}),
    ).rejects.toThrow("RECOVERY_REQUIRED");
    expect(await f.store.journal()).toMatchObject({ phase: "owner-ready" });
    expect(await f.store.read(f.store.slot("environment"))).toBeNull();
    await expect(
      recoverInstallation(f.store, f.host, beforeStart),
    ).rejects.toThrow("checkpoint unavailable");
    expect(await f.store.read(f.store.slot("environment"))).toBeNull();
    checkpoint.mockImplementation(() => {});
    const recovered = await recoverInstallation(f.store, f.host, beforeStart);
    expect(recovered.recovered).toBe(true);
    expect(await f.store.read(f.store.slot("environment"))).not.toBeNull();
    expect(checkpoint).toHaveBeenCalledTimes(3);
    if (beforeStart) {
      const service = await readFile(
        "deploy/systemd/latex-renderer-authentication-recovery.service",
        "utf8",
      );
      expect(service).toContain(
        "ReadWritePaths=-/var/lib/latex-renderer-image-manager",
      );
      checkpoint.mockRejectedValue(new Error("Expired after publication"));
      await expect(recoverInstallation(f.store, f.host)).resolves.toMatchObject(
        { committed: true },
      );
      expect(checkpoint).toHaveBeenCalledTimes(3);
    }
  },
);

it.each([false, true])(
  "durably replaces an affected unpublished Runtime without recreating the owner (boot=%s)",
  async (beforeStart) => {
    const f = await fixture();
    const affected = Object.assign(
      new Error("Affected by a newly signed advisory"),
      { code: "AFFECTED_INITIAL_RUNTIME" },
    );
    const review = await reviewInstallation(f.store, f.host, model());
    const confirm = vi.fn<
      NonNullable<InstallationHost["confirmInitialRuntime"]>
    >((files) => {
      if (files.environment === "new-environment") throw affected;
    });
    f.host.confirmInitialRuntime = confirm;
    await expect(
      applyInstallation(f.store, f.host, review, {}),
    ).rejects.toThrow("RECOVERY_REQUIRED");
    expect(await f.store.read(f.store.slot("environment"))).toBeNull();
    const journal = await f.store.journal();
    const replaceRuntime = vi.fn((files: InstallationFiles) => ({
      ...files,
      environment: "fixed-environment",
    }));
    f.host.replaceAffectedInitialRuntime = replaceRuntime;
    confirm.mockImplementation(async (files) => {
      if (files.environment === "new-environment") throw affected;
      expect(await f.store.journal()).toMatchObject({
        id: journal?.id,
        phase: "owner-ready",
        after: { environment: "fixed-environment" },
      });
      throw new Error("Interrupted before publication");
    });
    await expect(
      recoverInstallation(f.store, f.host, beforeStart),
    ).rejects.toThrow("Interrupted");
    expect(await f.store.read(f.store.slot("environment"))).toBeNull();
    confirm.mockImplementation(() => {});
    await expect(
      recoverInstallation(f.store, f.host, beforeStart),
    ).resolves.toMatchObject({ recovered: true });
    expect(await f.store.read(f.store.slot("environment"))).toBe(
      "fixed-environment",
    );
    expect(replaceRuntime).toHaveBeenCalledExactlyOnceWith(journal?.after);
    expect(f.host.createOwner).toHaveBeenCalledOnce();
  },
);

async function initialRuntimePreflightFixture() {
  const f = await fixture();
  const candidate = model();
  const image = candidate.runtime.rendererImage;
  const fixedImage = `sha256:${"b".repeat(64)}`;
  const environment = serverSetupEnvironmentFile(
    "initial",
    "",
    candidate,
    1000,
  );
  vi.mocked(f.host.files).mockReturnValue({
    ...(await f.store.snapshot(candidate)),
    environment,
  });
  const envelope = await reviewInstallation(f.store, f.host, candidate, {
    readOnly: true,
  });

  const advisoryRejection = Object.assign(
    new Error("Target Base is affected by signed advisories"),
    { status: 79 },
  );
  const inspectImage = vi.fn<(image: string) => void>();
  const confirmImage = vi.fn((candidateImage: string) => {
    if (candidateImage === image) throw advisoryRejection;
  });
  const prepareImage = vi.fn<(image: string) => string>(
    () => `${fixedImage}\n`,
  );
  const socket = vi.fn(() => ({ isSocket: () => true, uid: 1980 }));
  const source = await readFile(
    new URL("../deploy/scripts/server-setup-initial-host.mjs", import.meta.url),
    "utf8",
  );
  const section = (start: string, end: string) => {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    assert(from >= 0 && to > from);
    return source.slice(from, to);
  };
  // Use the production preflight and publication hooks with unprivileged host commands.
  const hooks = new Script(`(() => {
    ${section("function preflightInitialRuntime(", "/** Fresh application setup")}
    const hooks = {
      ${section("    async preflight(review, before, after)", "    validateCredentials:")}
      ${section("    async confirmInitialRuntime(files)", "    async validatePublished(")}
    };
    const adapter = { ...hooks, active: activeUnit };
    return hooks;
  })()`).runInNewContext({
    kind: "initial",
    release: "/fixture-release",
    store: f.store,
    runtimeUnits: f.host.units(candidate),
    managers: [],
    maintenanceUnits: [],
    ingressUnit: "latex-renderer-ingress.service",
    activeUnit: (unit: string) =>
      unit === "latex-renderer-authentication-recovery.service",
    systemctl: (_action: string, property: string) =>
      property === "--property=LoadState"
        ? "loaded"
        : "latex-renderer-authentication-recovery.service",
    requireServerSetupRecoveryOrdering: vi.fn(),
    withScopedContainerEngine: (operation: () => unknown) => operation(),
    lstat: socket,
    workerUid: 1980,
    rendererUid: 1981,
    gid: 1981,
    bootRecovery: false,
    childEnvironment: {},
    setupRuntimeEnvironment,
    importServerSetupReview,
    runtimeEnvironment,
    command: (
      path: string,
      [script, option, image]: [string, string?, string?],
      _timeout: number,
      env: NodeJS.ProcessEnv,
    ) => {
      if (path === "/usr/bin/ss" || script.endsWith("/wait-rootless-docker.sh"))
        return "";
      if (image !== undefined) {
        expect(env.IMAGE_MANAGER_REPO_ROOT).toBe("/fixture-release");
        if (option === "--check-initial-image") return inspectImage(image);
        if (option === "--confirm-initial-image") return confirmImage(image);
        if (option === "--prepare-initial-runtime") return prepareImage(image);
      }
      throw new Error(
        `Unexpected preflight command ${path} ${script} ${option}`,
      );
    },
    verifyIngressInterface: vi.fn(),
    assertServerSetupSockets: vi.fn(),
    checkServerSetupOidc: vi.fn(),
    keys: { directory: vi.fn() },
    tickets: { directory: vi.fn() },
    prepareServerSetupDirectory: vi.fn(),
    preflightStagedInstallationIngress: vi.fn(),
  }) as Pick<
    InstallationHost,
    "preflight" | "confirmInitialRuntime" | "replaceAffectedInitialRuntime"
  >;
  Object.assign(f.host, hooks);
  return {
    ...f,
    envelope,
    image,
    fixedImage,
    advisoryRejection,
    inspectImage,
    confirmImage,
    prepareImage,
    socket,
  };
}

it("installs the verified signed fix when the selected first-install Runtime is affected during preflight", async () => {
  const f = await initialRuntimePreflightFixture();
  const saveJournal = vi.spyOn(f.store, "saveJournal");
  await expect(
    applyInstallation(f.store, f.host, f.envelope, {}),
  ).resolves.toEqual({ installed: true });
  expect(f.inspectImage).toHaveBeenCalledExactlyOnceWith(f.image);
  expect(f.prepareImage).toHaveBeenCalledExactlyOnceWith(f.image);
  expect(f.confirmImage.mock.calls).toEqual([
    [f.image],
    [f.fixedImage],
    [f.fixedImage],
  ]);
  const published = await f.store.read(f.store.slot("environment"));
  expect(published).toContain(`RENDERER_IMAGE=${f.fixedImage}\n`);
  const [firstSave] = saveJournal.mock.calls;
  expect(firstSave?.[0]).toMatchObject({
    phase: "pending",
    after: { environment: published },
  });
  expect(await f.store.journal()).toBeNull();
});

it("commits the signed fix when a pending first-install journal predates the advisory", async () => {
  const f = await initialRuntimePreflightFixture();
  const affected = f.confirmImage.getMockImplementation();
  assert(affected);
  f.confirmImage.mockImplementation(() => undefined);
  const save = f.store.saveJournal.bind(f.store);
  const crash = new Error("interrupted after journaling");
  vi.spyOn(f.store, "saveJournal").mockImplementationOnce(async (journal) => {
    await save(journal);
    throw crash;
  });
  await expect(applyInstallation(f.store, f.host, f.envelope, {})).rejects.toBe(
    crash,
  );
  const pending = await f.store.journal();
  expect(pending).toMatchObject({ phase: "pending" });
  expect(JSON.stringify(pending?.after)).toContain(f.image);

  f.confirmImage.mockImplementation(affected);
  await expect(
    applyInstallation(f.store, f.host, f.envelope, {}),
  ).resolves.toEqual({ installed: true });
  expect(await f.store.read(f.store.slot("environment"))).toContain(
    `RENDERER_IMAGE=${f.fixedImage}\n`,
  );
  expect(await f.store.journal()).toBeNull();
});

it.each(["no signed fix", "fix verification failed"])(
  "preserves status 79 and its error before journaling when %s",
  async (failure) => {
    const cause = new Error(failure);
    const f = await initialRuntimePreflightFixture();
    if (failure === "no signed fix") {
      f.prepareImage.mockImplementationOnce(() => {
        throw cause;
      });
    } else {
      f.confirmImage.mockImplementation((image) => {
        throw image === f.image ? f.advisoryRejection : cause;
      });
    }
    await expect(
      applyInstallation(f.store, f.host, f.envelope, {}),
    ).rejects.toBe(f.advisoryRejection);
    expect(f.advisoryRejection).toMatchObject({
      status: 79,
      message: "Target Base is affected by signed advisories",
      cause,
    });
    expect(f.prepareImage).toHaveBeenCalledExactlyOnceWith(f.image);
    expect(await f.store.journal()).toBeNull();
    expect(await f.store.read(f.store.slot("environment"))).toBeNull();
    expect(f.host.createOwner).not.toHaveBeenCalled();
  },
);

it.each(["invalid image", "unverified checkpoint", "missing Docker"])(
  "keeps %s fatal during first-install preflight",
  async (failure) => {
    const f = await initialRuntimePreflightFixture();
    const error = Object.assign(new Error(failure), {
      status: failure === "invalid image" ? 64 : 1,
    });
    const check =
      failure === "invalid image"
        ? f.inspectImage
        : failure === "unverified checkpoint"
          ? f.confirmImage
          : f.socket;
    check.mockImplementationOnce(() => {
      throw error;
    });
    await expect(
      applyInstallation(f.store, f.host, f.envelope, {}),
    ).rejects.toBe(error);
    expect(f.prepareImage).not.toHaveBeenCalled();
    expect(await f.store.journal()).toBeNull();
    expect(await f.store.read(f.store.slot("environment"))).toBeNull();
    expect(f.host.createOwner).not.toHaveBeenCalled();
  },
);

it.each(["classic", "compact"])(
  "rejects a local image without TeX before journaling, then restores %s inventory during initial apply and recovery",
  async (mode) => {
    const f = await fixture();
    const release = join(f.root, "release");
    const scripts = join(release, "deploy", "scripts");
    const inventory = join(f.root, "inventory");
    await mkdir(scripts, { recursive: true });
    await symlink(process.execPath, join(scripts, "node"));
    await writeFile(
      join(scripts, "runuser"),
      `#!/bin/sh
set -eu
[ "$PATH" = /usr/local/bin:/usr/bin:/bin ]
[ "$LANG" = C.UTF-8 ]
[ "$1 $2 $3 $4 $5 $6 $7 $8" = "-u latex-render-worker -- env HOME=/home/latex-render-worker XDG_RUNTIME_DIR=/run/user/1980 DOCKER_HOST=unix:///run/user/1980/docker.sock docker" ]
shift 8
case "$1:$2" in
  image:inspect) exit 0 ;;
  run:--rm)
    case "$*" in
      *"tlmgr info"*) if [ -f "$(dirname "$0")/no-tex" ]; then exit 0; fi ;;
    esac
    printf 'fixture-inventory\\n' ;;
  *) exit 1 ;;
esac
`,
      { mode: 0o700 },
    );
    const restore = await readFile(
      new URL("../deploy/scripts/restore-managed-runtime.sh", import.meta.url),
      "utf8",
    );
    // Relocate privileged paths and ownership changes on an unprivileged test host.
    // Leave the production PATH intact, with the runuser fixture outside it.
    await writeFile(
      join(scripts, "restore-managed-runtime.sh"),
      restore
        .replace(
          "set -eu",
          () => `set -eu
scripts=$(dirname "$0")
fixture_root="$scripts/../../.."
export RESTORE_PID=$$
IMAGE_MANAGER_STATE_ROOT="$fixture_root/image-manager"
[ "$IMAGE_MANAGER_REPO_ROOT" = "$(cd "$scripts/../.." && pwd)" ]
RENDERER_ENV_FILE="$fixture_root/environment"
RENDERER_ENVIRONMENT_ROOT="$fixture_root/inventory"
TMPDIR="$fixture_root/restore-tmp"
id() { if [ "$#" -eq 1 ]; then echo 0; else echo 1980; fi; }
chown() { :; }
runuser() { return 127; }
getent() { echo 'latex-render-worker:x:1980:1980::/home/latex-render-worker:/bin/sh'; }`,
        )
        .replaceAll("/usr/local/bin/node", '"$scripts/node"')
        .replaceAll("/usr/sbin/runuser", '"$scripts/runuser"')
        .replaceAll("-o root -g latex-renderer ", ""),
    );
    await writeFile(
      join(scripts, "image-manager.mjs"),
      `
import { mkdirSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { readFileSync } from "node:fs";
if (process.env.RENDERER_ENV_FILE && readFileSync(process.env.RENDERER_ENV_FILE, "utf8") === "fail") {
  console.error("initialization details ".repeat(20));
  console.error("Error: Docker refused inventory run password=private " + "x".repeat(64) + " detail".repeat(80));
  process.exit(1);
}
if (process.pid !== Number(process.env.RESTORE_PID))
  throw new Error("Setup timeout would kill only the shell");
if (process.env.LATEX_RENDERER_RESTORE_LOCK_HELD !== "1")
  throw new Error("Expected setup to own the mutation lock");
// A rebuild for an older renderer fingerprint would replace the approved image.
if (!process.argv.includes("--defer-rebuild"))
  writeFileSync(process.env.RENDERER_ENV_FILE, "RENDERER_IMAGE=sha256:" + "b".repeat(64));
else if (process.argv.slice(2).join(" ") !== "--restore-runtime --cold --defer-rebuild")
  throw new Error("Expected a deferred cold Image Manager restore");
const root = process.env.RENDERER_ENVIRONMENT_ROOT;
const { RENDERER_IMAGE } = parseEnv(readFileSync(process.env.RENDERER_ENV_FILE, "utf8"));
mkdirSync(root, { recursive: true, mode: 0o750 });
for (const [name, value] of [["packages", "amsmath"], ["fonts", "Noto"], ["runtime-image", RENDERER_IMAGE]])
  writeFileSync(root + "/" + name + ".txt", value + "\\n", { mode: 0o640 });
console.log(RENDERER_IMAGE);
`,
    );
    const source = await readFile(
      new URL(
        "../deploy/scripts/server-setup-initial-host.mjs",
        import.meta.url,
      ),
      "utf8",
    );
    const section = (start: string, end: string) => {
      const from = source.indexOf(start);
      const to = source.indexOf(end, from);
      assert(from >= 0 && to > from);
      return source.slice(from, to);
    };
    const runtime = new Script(
      `(() => {
      ${section("const childEnvironment =", "/** Private replacement")}
      ${section("function command(", "const systemctl =")}
      ${section("function preflightInitialRuntime(", "/** Fresh application setup")}
      return {
        ...({${section("    prepareServices:", "    finishServices:")}}),
        preflightInitialRuntime,
      };
    })()`,
    ).runInNewContext({
      runSetupRecoveryCommand,
      Error,
      resumeFailureReason,
      setupRuntimeEnvironment,
      kind: "initial",
      managers: [],
      prepareHttpActivation: vi.fn(),
      release,
      runtimeEnvironment,
      runtimeMode,
      verifyInitialRuntime: async (contents: string) => {
        await requireInitialRuntimeInventory(
          inventory,
          importServerSetupReview(contents).runtime.rendererImage,
          { uid: f.uid, gid: process.getgid?.() ?? 0 },
        );
      },
    }) as {
      prepareServices: NonNullable<InstallationHost["prepareServices"]>;
      activateEngine: NonNullable<InstallationHost["activateEngine"]>;
      preflightInitialRuntime: (release: string, image: string) => void;
    };
    f.host.prepareServices = runtime.prepareServices;
    f.host.activateEngine = runtime.activateEngine;
    f.host.preflight = (candidate, _before, after) => {
      if (after)
        runtime.preflightInitialRuntime(
          release,
          candidate.runtime.rendererImage,
        );
    };
    const candidate = importServerSetupReview(
      serverSetupEnvironmentFile("initial", "", model(), 1000) +
        `RENDERER_RUNTIME_MODE=${mode}\nHTTP_IDLE_ENABLED=true\nWORKER_IDLE_ENABLED=true\n`,
    );
    expect(candidate.idle?.runtimeMode).toBe(mode);
    const environment = serverSetupEnvironmentFile(
      "initial",
      "",
      candidate,
      1000,
    );
    vi.mocked(f.host.files).mockReturnValue({
      ...(await f.store.snapshot(candidate)),
      environment,
    });
    vi.mocked(f.host.health).mockRejectedValueOnce(
      new Error("interrupted health"),
    );
    const envelope = await reviewInstallation(f.store, f.host, candidate, {
      readOnly: true,
    });
    const noTeX = join(scripts, "no-tex");
    await writeFile(noTeX, "");
    await expect(
      applyInstallation(f.store, f.host, envelope, {}),
    ).rejects.toMatchObject({ status: 76 });
    expect(await f.store.journal()).toBeNull();
    expect(f.host.stop).not.toHaveBeenCalled();
    expect(f.host.ensureSecrets).not.toHaveBeenCalled();
    expect(f.host.createOwner).not.toHaveBeenCalled();
    await expect(lstat(inventory)).rejects.toMatchObject({ code: "ENOENT" });
    await rm(noTeX);
    await writeFile(join(f.root, "environment"), "fail");
    const failed = await Promise.resolve(
      runtime.activateEngine({ environment }, []),
    ).catch((error: unknown) => error);
    assert(failed instanceof Error);
    expect(failed.message).toMatch(
      /inventory restoration.*Docker refused inventory run/i,
    );
    expect(failed.message).not.toMatch(/private|x{32}|[\r\n]/);
    expect(failed.message.length).toBeLessThan(300);
    await rm(join(f.root, "environment"));
    await expect(
      applyInstallation(f.store, f.host, envelope, {}),
    ).rejects.toThrow("INSTALLATION_FAILED_RECOVERY_REQUIRED");
    expect(await readFile(join(f.root, "environment"), "utf8")).toBe(
      environment,
    );
    expect(f.host.health).toHaveBeenCalledOnce();
    expect(await readFile(join(inventory, "runtime-image.txt"), "utf8")).toBe(
      candidate.runtime.rendererImage + "\n",
    );
    await rm(inventory, { recursive: true });

    await expect(recoverInstallation(f.store, f.host)).resolves.toEqual({
      recovered: true,
      committed: true,
    });
    expect(await readFile(join(inventory, "runtime-image.txt"), "utf8")).toBe(
      candidate.runtime.rendererImage + "\n",
    );
    expect(f.host.createOwner).toHaveBeenCalledOnce();
    expect(await f.store.journal()).toBeNull();
  },
);

it.each(["full review", "apply"] as const)(
  "uses the installed EnvironmentFile for Ingress preflight during %s",
  async (phase) => {
    const f = await fixture("ingress");
    const env =
      serverSetupEnvironmentFile("initial", "", model(), 1001) +
      "JOB_HISTORY_RETENTION_DAYS=36501\n";
    await f.store.write(f.store.slot("environment"), env);
    const installed = importServerSetupReview(env);
    const nextEnv = env.replaceAll(
      "https://localhost",
      "https://localhost:8443",
    );
    const candidate = importServerSetupReview(nextEnv);
    const before = await f.store.snapshot(candidate);
    const after = { ...before, environment: nextEnv };
    vi.mocked(f.host.files).mockReturnValue(after);

    const source = await readFile(
      new URL(
        "../deploy/scripts/server-setup-initial-host.mjs",
        import.meta.url,
      ),
      "utf8",
    );
    const start = source.indexOf(
      "    async preflight(review, before, after) {",
    );
    const end = source.indexOf("    validateCredentials:", start);
    assert(start >= 0 && end > start);
    const oidc = vi.fn(checkServerSetupOidc);
    const recovery = vi.fn();
    const sockets = vi.fn<typeof assertServerSetupSockets>();
    const databasePath = join(f.root, "renderer.sqlite3");
    new DatabaseSync(databasePath).close();
    // Exercise the production method without running privileged host operations.
    const preflight = new Script(
      `({${source.slice(start, end)}}).preflight`,
    ).runInNewContext({
      kind: "ingress",
      store: f.store,
      importServerSetupReview,
      databasePath,
      DatabaseSync,
      requireAuthenticationOwner: vi.fn(),
      productionAuthenticationPlan,
      serverSetupDeploymentReviewEnvironment,
      parseEnvironmentFile,
      runtimeUnits: f.host.units(candidate),
      ingressUnit: "latex-renderer-ingress.service",
      adapter: { active: () => true },
      systemctl: (_action: string, property: string) =>
        property === "--property=LoadState"
          ? "loaded"
          : "latex-renderer-authentication-recovery.service",
      requireServerSetupRecoveryOrdering: vi.fn(),
      withScopedContainerEngine: vi.fn(),
      runtimeEnvironment,
      verifyIngressInterface: vi.fn(),
      installationIngressNeedsRepair,
      ingressListenerChanged,
      command: vi.fn(() => ""),
      serviceCgroup: vi.fn(),
      assertServerSetupSockets: sockets,
      checkServerSetupOidc: oidc,
      keys: { directory: vi.fn() },
      tickets: { directory: vi.fn() },
      prepareServerSetupDirectory: vi.fn(),
      gid: 1001,
      rendererUid: 1001,
      checkAuthenticationHealth: vi.fn(),
      checkIngressHttpsHealth: vi.fn(),
      preflightIngressRecovery: recovery,
    }) as InstallationHost["preflight"];
    const runPreflight = vi.fn(preflight);
    f.host.preflight = runPreflight;

    const envelope = await reviewInstallation(f.store, f.host, candidate, {
      readOnly: phase === "apply",
    });
    if (phase === "apply") {
      await expect(
        applyInstallation(f.store, f.host, envelope, {}),
      ).resolves.toEqual({ installed: true });
      expect(runPreflight).toHaveBeenCalledExactlyOnceWith(
        candidate,
        before,
        after,
      );
      expect(recovery).toHaveBeenCalledExactlyOnceWith(
        before,
        after,
        expect.any(Function),
        expect.any(Function),
        expect.any(Function),
      );
      expect(await f.store.read(f.store.slot("environment"))).toBe(nextEnv);
    } else {
      expect(runPreflight).toHaveBeenCalledExactlyOnceWith(candidate);
      expect(recovery).not.toHaveBeenCalled();
    }
    expect(oidc).toHaveBeenCalledExactlyOnceWith(candidate, {
      previous: installed,
    });
    expect(sockets).toHaveBeenCalledExactlyOnceWith(
      "",
      candidate.deployment.ingress,
      expect.objectContaining({ checkIngressPort: true }),
    );
  },
);

it("skips Ingress apply before preflight when only reviewed default bytes differ", async () => {
  const f = await fixture("ingress");
  const candidate = model();
  const tls = ingressTlsFixture();
  try {
    await f.store.write(
      f.store.slot("certificate"),
      tls.certificate.toString(),
    );
    await f.store.write(f.store.slot("privateKey"), tls.key.toString());
  } finally {
    tls.cleanup();
  }
  const previous = serverSetupEnvironmentFile("initial", "", candidate, 1001)
    .split("\n")
    .filter((line) => !line.startsWith("MAX_QUEUE_LENGTH="))
    .join("\n");
  await f.store.write(f.store.slot("environment"), previous);
  const files = await f.store.snapshot(candidate);
  vi.mocked(f.host.files).mockReturnValue({
    ...files,
    environment: serverSetupEnvironmentFile(
      "ingress",
      previous,
      candidate,
      1001,
    ),
  });
  f.host.unchanged = installationSettingsUnchanged;
  const envelope = await reviewInstallation(f.store, f.host, candidate, {
    readOnly: true,
  });
  await expect(
    applyInstallation(f.store, f.host, envelope, {}),
  ).resolves.toEqual({ installed: false, unchanged: true });
  expect(f.host.preflight).not.toHaveBeenCalled();
  expect(f.host.stop).not.toHaveBeenCalled();
  expect(f.host.start).not.toHaveBeenCalled();
  expect(await f.store.read(f.store.slot("environment"))).toBe(previous);
});

it.each([
  {
    label: "allows old preview Runtimes to be cleaned up",
    setting: "operator.keepPreviewRuntimes",
    previousLine: "IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true\n",
    value: false,
    expectedLine: "IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=false\n",
  },
  {
    label: "clears Draft retention",
    setting: "operator.draftPreviewRetentionHours",
    previousLine: "DRAFT_PREVIEW_RETENTION_HOURS=12\n",
    value: null,
    expectedLine: null,
  },
  {
    label: "opts in to loopback proxy trust",
    setting: "operator.trustLoopbackProxy",
    previousLine: "STANDALONE_TRUST_LOOPBACK_PROXY=false\n",
    value: true,
    expectedLine: "STANDALONE_TRUST_LOOPBACK_PROXY=true\n",
  },
  {
    label: "opts out of loopback proxy trust",
    setting: "operator.trustLoopbackProxy",
    previousLine: "STANDALONE_TRUST_LOOPBACK_PROXY=true\n",
    value: false,
    expectedLine: "STANDALONE_TRUST_LOOPBACK_PROXY=false\n",
  },
])(
  "publishes an Ingress apply whose only change $label",
  async ({ setting, previousLine, value, expectedLine }) => {
    const f = await fixture("ingress");
    const previous =
      serverSetupEnvironmentFile("initial", "", model(), 1001) + previousLine;
    await f.store.write(f.store.slot("environment"), previous);
    const current = importServerSetupReview(previous);
    const candidate = patchServerSetupReview(
      current,
      { [setting]: value },
      "ingress",
    );
    const files = await f.store.snapshot(candidate);
    const after = serverSetupEnvironmentFile(
      "ingress",
      previous,
      candidate,
      1001,
    );
    vi.mocked(f.host.files).mockReturnValue({ ...files, environment: after });
    f.host.unchanged = installationSettingsUnchanged;
    expect(
      installationSettingsUnchanged(files, { ...files, environment: after }),
    ).toBe(false);
    const envelope = await reviewInstallation(f.store, f.host, candidate, {
      readOnly: true,
    });
    await expect(
      applyInstallation(f.store, f.host, envelope, {}),
    ).resolves.toEqual({ installed: true });
    expect(await f.store.read(f.store.slot("environment"))).toBe(after);
    expect(after).not.toContain(previousLine);
    if (expectedLine !== null) expect(after).toContain(expectedLine);
    else expect(after).not.toContain("DRAFT_PREVIEW_RETENTION_HOURS=");
    expect(await f.store.journal()).toBeNull();
  },
);

it.each([
  { slot: "nginx", drift: null },
  { slot: "nginx", drift: "older nginx allowlist" },
  { slot: "lanConfig", drift: "older LAN allowlist" },
])(
  "reports and republishes drift in $slot ($drift)",
  async ({ slot, drift }) => {
    const f = await fixture("ingress", true);
    const candidate = model();
    const environment = serverSetupEnvironmentFile(
      "initial",
      "",
      candidate,
      1001,
    );
    await f.store.write(f.store.slot("environment"), environment);
    const after = await f.store.snapshot(candidate);
    if (slot === "lanConfig") after.lanConfig = "updated LAN allowlist";
    await f.store.write(f.store.slot(slot), drift);
    expect(
      installationGeneratedConfigChanges(
        await f.store.snapshot(candidate),
        after,
      ),
    ).toEqual([slot]);
    f.host.unchanged = installationSettingsUnchanged;
    vi.mocked(f.host.files).mockReturnValue(after);
    const envelope = await reviewInstallation(f.store, f.host, candidate, {
      readOnly: true,
    });
    await expect(
      applyInstallation(f.store, f.host, envelope, {}),
    ).resolves.toMatchObject({ installed: true });
    expect(f.host.validatePublished).toHaveBeenCalledWith(after);
    expect(await f.store.read(f.store.slot(slot))).toBe(after[slot] ?? null);
  },
);

it.each(["nginx", "lanConfig"])(
  "recovers forward after interruption while repairing malformed %s",
  async (slot) => {
    const f = await fixture("ingress", true);
    const candidate = model();
    const tls = signedIngressTlsFixture();
    const trust = getCACertificates("default");
    setDefaultCACertificates([...trust, tls.ca.toString()]);
    onTestFinished(() => {
      setDefaultCACertificates(trust);
      tls.cleanup();
    });
    await f.store.replace({
      environment: serverSetupEnvironmentFile("initial", "", candidate, 1000),
      certificate: tls.certificate.toString(),
      privateKey: tls.key.toString(),
    });
    const after = await f.store.snapshot(candidate);
    after.nginx = "events {}";
    await f.store.write(f.store.slot("nginx"), after.nginx);
    await f.store.write(f.store.slot(slot), "malformed {");
    vi.mocked(f.host.files).mockReturnValue(after);
    f.host.units = () => ["latex-renderer-ingress.service"];
    f.active.add("latex-renderer-ingress.service");
    const validate = vi.fn((_files: InstallationFiles, staged: boolean) => {
      if (!staged && slot === "nginx")
        throw new Error("nginx -t rejected baseline");
    });
    f.host.preflight = (_candidate, before, after) =>
      before && after
        ? preflightIngressRecovery(before, after, validate)
        : undefined;
    const envelope = await reviewInstallation(f.store, f.host, candidate, {
      readOnly: true,
    });

    // Interrupt after the journal is durable and before the process can stop
    // Ingress. Recovery reopens the journal just as a separate invocation does.
    const save = f.store.saveJournal.bind(f.store);
    vi.spyOn(f.store, "saveJournal").mockImplementationOnce(async (journal) => {
      await save(journal);
      throw new Error("interrupted after journal write");
    });
    await expect(
      applyInstallation(f.store, f.host, envelope, {}),
    ).rejects.toThrow("interrupted after journal write");
    expect(validate).toHaveBeenLastCalledWith(after, true);
    expect(f.host.stop).not.toHaveBeenCalled();
    expect(await f.store.journal()).toMatchObject({
      phase: "pending",
      recoverForward: true,
    });
    expect(await f.store.read(f.store.slot(slot))).toBe("malformed {");

    const reopened = new ServerInstallStore(f.root, f.slots, f.uid);
    isolateStoreParents(reopened, f.root);
    f.host.queueRecoveryActivation = vi.fn();
    f.active.clear(); // Restart reached the boot guard before its consumers.
    await expect(recoverInstallation(reopened, f.host, true)).resolves.toEqual({
      recovered: true,
      pendingHealth: true,
    });
    expect(await reopened.snapshot(candidate)).toEqual(after);
    expect(await reopened.journal()).toMatchObject({
      phase: "restoring-activation",
    });
    await expect(
      recoverInstallation(reopened, f.host, false, true),
    ).resolves.toEqual({
      recovered: true,
      committed: true,
    });
    expect(f.host.validatePublished).toHaveBeenCalledWith(after, true);
    expect(f.host.health).toHaveBeenCalledWith(after);
    expect(await reopened.journal()).toBeNull();
  },
);

it("leaves Ingress running when neither baseline nor repair validates", async () => {
  const f = await fixture("ingress", true);
  const candidate = model();
  await f.store.write(
    f.store.slot("environment"),
    serverSetupEnvironmentFile("initial", "", candidate, 1000),
  );
  const before = await f.store.snapshot(candidate);
  const after = { ...before, nginx: "candidate nginx" };
  vi.mocked(f.host.files).mockReturnValue(after);
  const validate = vi.fn(() => {
    throw new Error("nginx -t failed");
  });
  f.host.preflight = () => preflightIngressRecovery(before, after, validate);
  await expect(
    applyInstallation(
      f.store,
      f.host,
      await reviewInstallation(f.store, f.host, candidate, { readOnly: true }),
      {},
    ),
  ).rejects.toThrow("nginx -t failed");
  expect(validate.mock.calls).toHaveLength(2);
  expect(await f.store.journal()).toBeNull();
  expect(f.host.stop).not.toHaveBeenCalled();
  expect(await f.store.snapshot(candidate)).toEqual(before);
});

it.each([
  { change: "port", baseline: "malformed {", valid: false },
  { change: "address", baseline: "malformed {", valid: false },
  { change: "port", baseline: "valid config for port 9443", valid: true },
])(
  "keeps HTTPS on an occupied replacement $change and recovers from $baseline",
  async ({ change, baseline, valid }) => {
    const f = await fixture("ingress", true);
    const tls = trustedIngressTlsFixture();
    try {
      const oldEnvironment = serverSetupEnvironmentFile(
        "initial",
        "",
        model(),
        1000,
      );
      const newEnvironment =
        change === "port"
          ? oldEnvironment.replaceAll(
              "https://localhost",
              "https://localhost:8443",
            )
          : oldEnvironment.replace(
              "INGRESS_LISTEN_ADDRESS=127.0.0.1",
              "INGRESS_LISTEN_ADDRESS=127.0.0.2",
            );
      const candidate = importServerSetupReview(newEnvironment);
      const ingress = candidate.deployment.ingress;
      const previousIngress = model().deployment.ingress;
      assert(ingress && previousIngress);
      await f.store.replace({
        environment: oldEnvironment,
        nginx: baseline,
        certificate: tls.certificate.toString(),
        privateKey: tls.key.toString(),
      });
      const before = await f.store.snapshot(candidate);
      const after = {
        ...before,
        environment: newEnvironment,
        nginx: "replacement config",
      };
      vi.mocked(f.host.files).mockReturnValue(after);
      const unit = "latex-renderer-ingress.service";
      f.host.units = () => [unit];
      f.active.add(unit);
      const managed = "/system.slice/latex-renderer-ingress.service";
      const oldSocket = `LISTEN 0 512 127.0.0.1:443 *:* cgroup:${managed}`;
      const occupied = change === "port" ? "0.0.0.0:8443" : "127.0.0.2:443";
      let sockets = `${oldSocket}\nLISTEN 0 512 ${occupied} *:* cgroup:/system.slice/other.service`;
      const validate = vi.fn((_files: InstallationFiles, staged: boolean) => {
        if (!staged && !valid)
          throw new Error("invalid on-disk Ingress config");
      });
      f.host.preflight = (_candidate, oldFiles, newFiles) => {
        assert(oldFiles && newFiles);
        expect(ingressListenerChanged(previousIngress, ingress)).toBe(true);
        assertServerSetupSockets(sockets, ingress, {
          checkIngressPort: true,
          stoppingIngressCgroup: managed,
        });
        return preflightIngressRecovery(oldFiles, newFiles, validate);
      };
      const envelope = await reviewInstallation(f.store, f.host, candidate, {
        readOnly: true,
      });
      await expect(
        applyInstallation(f.store, f.host, envelope, {}),
      ).rejects.toThrow("Requested HTTPS listener is already occupied");
      expect(f.host.stop).not.toHaveBeenCalled();
      expect(f.active.has(unit)).toBe(true);
      expect(validate).not.toHaveBeenCalled();
      expect(await f.store.journal()).toBeNull();
      expect(await f.store.snapshot(candidate)).toEqual(before);

      sockets = oldSocket;
      f.host.health = vi.fn(async (files: InstallationFiles) => {
        const journal = await f.store.journal();
        expect(journal?.recoverForward).toBeUndefined();
        expect(journal?.rollback).toMatchObject({
          environment: oldEnvironment,
        });
        if (files.environment === newEnvironment)
          throw new Error("new listener unavailable");
        expect(files.nginx).toContain("listen 127.0.0.1:443 ssl");
      });
      await expect(
        applyInstallation(f.store, f.host, envelope, {}),
      ).rejects.toThrow("INGRESS_APPLY_FAILED_PREVIOUS_CONFIGURATION_RESTORED");
      expect(validate).toHaveBeenNthCalledWith(2, after, true);
      const [rollback, staged] = validate.mock.calls[2] ?? [];
      expect(staged).toBe(true);
      expect(rollback?.environment).toBe(oldEnvironment);
      expect(rollback?.nginx).toContain("listen 127.0.0.1:443 ssl");
      expect(f.host.health).toHaveBeenCalledTimes(2);
      expect(f.active.has(unit)).toBe(true);
      expect(await f.store.snapshot(candidate)).toEqual(rollback);
      expect(await f.store.journal()).toBeNull();
    } finally {
      tls.cleanup();
    }
  },
);

it("restores the reviewed listener after a same-endpoint repair is interrupted", async () => {
  const f = await fixture("ingress", true, true);
  const candidate = model();
  const tls = trustedIngressTlsFixture();
  await f.store.replace({
    environment: serverSetupEnvironmentFile("initial", "", candidate, 1000),
    nginx: "events {} http { server { listen 127.0.0.1:9443; } }",
    ingressManagement: encodeIngressManagementRecord(
      candidate.deployment.ingress,
    ),
    certificate: tls.certificate.toString(),
    privateKey: tls.key.toString(),
  });
  const before = await f.store.snapshot(candidate);
  const after = {
    ...before,
    nginx: "events {} http { server { listen 127.0.0.1:443 ssl; } }",
    ingressManagement: null,
  };
  vi.mocked(f.host.files).mockReturnValue(after);
  const validate = vi.fn();
  f.host.preflight = () => preflightIngressRecovery(before, after, validate);
  const save = f.store.saveJournal.bind(f.store);
  vi.spyOn(f.store, "saveJournal").mockImplementationOnce(async (journal) => {
    await save(journal);
    throw new Error("interrupted after journal write");
  });
  const envelope = await reviewInstallation(f.store, f.host, candidate, {
    readOnly: true,
  });
  await expect(
    applyInstallation(f.store, f.host, envelope, {}),
  ).rejects.toThrow("interrupted after journal write");
  const journal = await f.store.journal();
  expect(journal?.recoverForward).toBeUndefined();
  expect(journal?.rollback?.environment).toBe(before.environment);
  expect(journal?.rollback?.nginx).toContain("listen 127.0.0.1:443 ssl");
  expect(journal?.rollback?.ingressManagement).toBeNull();
  expect(validate.mock.calls).toEqual([
    [before, false],
    [after, true],
    [journal?.rollback, true],
  ]);
  expect(f.host.stop).not.toHaveBeenCalled();

  f.host.health = vi.fn((files: InstallationFiles) => {
    expect(files.nginx).toContain("listen 127.0.0.1:443 ssl");
    expect(files.nginx).not.toContain(":9443");
  });
  await expect(recoverInstallation(f.store, f.host)).resolves.toEqual({
    recovered: true,
    rolledBack: true,
  });
  expect(f.host.health).toHaveBeenCalledWith(journal?.rollback);
  expect(await f.store.snapshot(candidate)).toEqual(journal?.rollback);
  expect(await f.store.journal()).toBeNull();
});

it("recovers with the complete chain after journaling a same-endpoint leaf-only repair", async () => {
  const f = await fixture("ingress", true);
  const candidate = model();
  const tls = trustedIngressTlsFixture({ intermediate: true });
  const complete: InstallationFiles = {
    ...(await f.store.snapshot(candidate)),
    environment: serverSetupEnvironmentFile("initial", "", candidate, 1000),
    certificate: tls.certificate.toString(),
    privateKey: tls.key.toString(),
  };
  const leafOnly: InstallationFiles = {
    ...complete,
    certificate: tls.leaf.toString(),
  };
  // Generate the same Nginx configuration that the before and after snapshots
  // share. Its contents alone cannot distinguish these two chains.
  const rebuilt = await preflightIngressRecovery(complete, complete, () => {});
  assert(typeof rebuilt.rollback?.nginx === "string");
  complete.nginx = leafOnly.nginx = rebuilt.rollback.nginx;
  await f.store.replace(leafOnly);
  vi.mocked(f.host.files).mockReturnValue(complete);
  f.host.preflight = (_candidate, before, after) => {
    assert(before && after);
    return preflightIngressRecovery(before, after, () => {});
  };
  const envelope = await reviewInstallation(f.store, f.host, candidate, {
    readOnly: true,
  });
  const save = f.store.saveJournal.bind(f.store);
  vi.spyOn(f.store, "saveJournal").mockImplementationOnce(async (journal) => {
    await save(journal);
    throw new Error("interrupted after journal write");
  });
  await expect(
    applyInstallation(f.store, f.host, envelope, {}),
  ).rejects.toThrow("interrupted after journal write");
  expect(await f.store.journal()).toMatchObject({
    phase: "pending",
    recoverForward: true,
    before: leafOnly,
    after: complete,
  });
  expect(await f.store.snapshot(candidate)).toEqual(leafOnly);
  f.host.health = (files) =>
    preflightStagedInstallationIngress(files, () => {});
  await expect(recoverInstallation(f.store, f.host)).resolves.toEqual({
    recovered: true,
    committed: true,
  });
  expect(await f.store.snapshot(candidate)).toEqual(complete);
  expect(await f.store.journal()).toBeNull();
});

it.each(["initial", "ingress"] as const)(
  "rejects a leaf-only %s candidate before journaling and applies the corrected chain",
  async (kind) => {
    const f = await fixture(kind, true);
    const candidate = model();
    const tls = trustedIngressTlsFixture({ intermediate: true });
    const complete = {
      ...(await f.store.snapshot(candidate)),
      environment: serverSetupEnvironmentFile("initial", "", candidate, 1000),
      nginx: "events {}",
      certificate: tls.certificate.toString(),
      privateKey: tls.key.toString(),
    };
    if (kind === "ingress") await f.store.replace(complete);
    const before = await f.store.snapshot(candidate);
    const leafOnly = { ...complete, certificate: tls.leaf.toString() };
    const checkNginx = vi.fn();
    f.host.preflight = (_candidate, oldFiles, after) => {
      if (!after) return;
      assert(oldFiles);
      return kind === "initial"
        ? preflightStagedInstallationIngress(after, checkNginx)
        : preflightIngressRecovery(oldFiles, after, checkNginx);
    };
    const envelope = await reviewInstallation(f.store, f.host, candidate);
    vi.mocked(f.host.files).mockReturnValue(leafOnly);
    await expect(
      applyInstallation(f.store, f.host, envelope, {}),
    ).rejects.toThrow(
      "Staged TLS certificate chain or hostname is not trusted",
    );
    expect(await f.store.journal()).toBeNull();
    expect(await f.store.snapshot(candidate)).toEqual(before);
    expect(f.host.createOwner).not.toHaveBeenCalled();
    expect(f.host.ensureSecrets).not.toHaveBeenCalled();
    expect(f.host.stop).not.toHaveBeenCalled();

    vi.mocked(f.host.files).mockReturnValue(complete);
    if (kind === "initial") {
      checkNginx.mockImplementationOnce(() => {
        throw new Error("staged nginx rejected");
      });
      await expect(
        applyInstallation(f.store, f.host, envelope, {}),
      ).rejects.toThrow("staged nginx rejected");
      expect(await f.store.journal()).toBeNull();
      expect(f.host.createOwner).not.toHaveBeenCalled();
    }
    await expect(
      applyInstallation(f.store, f.host, envelope, {}),
    ).resolves.toEqual({
      installed: true,
    });
    expect(f.host.createOwner).toHaveBeenCalledTimes(
      kind === "initial" ? 1 : 0,
    );
    expect(await f.store.snapshot(candidate)).toEqual(complete);
  },
);

it.each([
  ["localhost:8443", true],
  ["old.example.test", false],
] as const)(
  "tests a renewed rollback chain against the previous endpoint %s",
  async (oldHost, safeRollback) => {
    const f = await fixture("ingress", true);
    const candidate = model();
    const tls = trustedIngressTlsFixture({ intermediate: true });
    const oldEnvironment = serverSetupEnvironmentFile(
      "initial",
      "",
      candidate,
      1000,
    ).replaceAll("https://localhost", `https://${oldHost}`);
    const before = {
      ...(await f.store.snapshot(candidate)),
      environment: oldEnvironment,
      nginx: "events {}",
      certificate: tls.leaf.toString(),
      privateKey: tls.key.toString(),
    };
    await f.store.replace(before);
    vi.mocked(f.host.files).mockReturnValue({
      ...before,
      environment: serverSetupEnvironmentFile("initial", "", candidate, 1000),
      certificate: tls.certificate.toString(),
    });
    f.host.preflight = (_candidate, oldFiles, after) => {
      assert(oldFiles && after);
      return preflightIngressRecovery(oldFiles, after, () => {});
    };
    const envelope = await reviewInstallation(f.store, f.host, candidate, {
      readOnly: true,
    });
    if (safeRollback) {
      const save = f.store.saveJournal.bind(f.store);
      vi.spyOn(f.store, "saveJournal").mockImplementationOnce(
        async (journal) => {
          await save(journal);
          throw new Error("interrupted after journal write");
        },
      );
      await expect(
        applyInstallation(f.store, f.host, envelope, {}),
      ).rejects.toThrow("interrupted after journal write");
      expect((await f.store.journal())?.rollback).toMatchObject({
        environment: oldEnvironment,
        certificate: tls.certificate.toString(),
        privateKey: tls.key.toString(),
      });
    } else {
      await expect(
        applyInstallation(f.store, f.host, envelope, {}),
      ).rejects.toThrow("Custom TLS certificate/key failed");
      expect(await f.store.journal()).toBeNull();
    }
    expect(f.host.stop).not.toHaveBeenCalled();
    expect(await f.store.snapshot(candidate)).toEqual(before);
  },
);

it("requires live HTTPS before retaining an automatic LAN rollback endpoint", async () => {
  const f = await fixture("ingress", true);
  const automatic = patchServerSetupReview(
    model(),
    {
      "ingress.accessScope": "lan",
      "ingress.tlsProvider": "automatic",
      "ingress.listenAddress": "192.168.5.4",
      "ingress.allowedNetworks": ["192.168.5.0/24"],
      "ingress.lanHttps.provider.provider": "akebi-keyless",
    },
    "initial",
  );
  const { ingress } = automatic.deployment;
  assert(ingress?.mode === "standalone" && ingress.lanHttps);
  const before = {
    ...(await f.store.snapshot(automatic)),
    environment: serverSetupEnvironmentFile("initial", "", automatic, 1000),
    nginx: "events {}",
    lanConfig:
      JSON.stringify({
        format: 1,
        role: "client",
        stateDirectory: "/var/lib/latex-renderer-lan",
        provider: ingress.lanHttps.provider,
        issuerId: ingress.lanHttps.issuerId,
        termsAccepted: ingress.lanHttps.termsAccepted,
        allowedNetworks: ingress.allowedNetworks,
        invitationFile: "/var/lib/latex-renderer-lan/invitation.json",
      }) + "\n",
  };
  const repaired = {
    ...before,
    lanInvitation: JSON.stringify({ invitationCode: "x".repeat(43) }) + "\n",
  };
  const checkLiveHttps = vi.fn(() => {
    throw new Error("LAN public HTTPS not healthy");
  });
  expect(installationIngressNeedsRepair(before, repaired)).toBe(true);
  await expect(
    preflightIngressRecovery(before, repaired, () => {}, checkLiveHttps),
  ).rejects.toThrow("LAN public HTTPS not healthy");
  expect(checkLiveHttps).toHaveBeenLastCalledWith(ingress.publicOrigin);

  const tls = trustedIngressTlsFixture();
  const newEndpoint = {
    ...repaired,
    environment: serverSetupEnvironmentFile("initial", "", model(), 1000),
    lanConfig: null,
    certificate: tls.certificate.toString(),
    privateKey: tls.key.toString(),
  };
  await expect(
    preflightIngressRecovery(before, newEndpoint, () => {}, checkLiveHttps),
  ).rejects.toThrow("LAN public HTTPS not healthy");
  expect(checkLiveHttps).toHaveBeenLastCalledWith(ingress.publicOrigin);
});

it("retains a validated previous authority when nginx is broken and a LAN repair changes authority", async () => {
  const f = await fixture("ingress", true);
  const original = patchServerSetupReview(
    model(),
    {
      "ingress.accessScope": "lan",
      "ingress.tlsProvider": "automatic",
      "ingress.listenAddress": "192.168.5.4",
      "ingress.allowedNetworks": ["192.168.5.0/24"],
      "ingress.lanHttps.provider.provider": "akebi-keyless",
    },
    "initial",
  );
  const candidate = patchServerSetupReview(
    original,
    {
      "ingress.lanHttps.provider.serverOrigin":
        "https://unreachable.example.test",
    },
    "ingress",
  );
  const { ingress } = original.deployment;
  assert(ingress?.mode === "standalone" && ingress.lanHttps);
  const candidateIngress = candidate.deployment.ingress;
  assert(candidateIngress?.mode === "standalone" && candidateIngress.lanHttps);
  expect(candidateIngress.publicOrigin).toBe(ingress.publicOrigin);
  const lanConfig = {
    format: 1,
    role: "client",
    stateDirectory: "/var/lib/latex-renderer-lan",
    provider: ingress.lanHttps.provider,
    issuerId: ingress.lanHttps.issuerId,
    termsAccepted: ingress.lanHttps.termsAccepted,
    allowedNetworks: ingress.allowedNetworks,
    invitationFile: "/var/lib/latex-renderer-lan/invitation.json",
  };
  const before = {
    ...(await f.store.snapshot(original)),
    environment: serverSetupEnvironmentFile("initial", "", original, 1000),
    nginx: "malformed nginx config",
    lanConfig: JSON.stringify(lanConfig) + "\n",
  };
  const after = {
    ...before,
    environment: serverSetupEnvironmentFile("initial", "", candidate, 1000),
    nginx: "staged candidate",
    lanConfig:
      JSON.stringify({
        ...lanConfig,
        provider: candidateIngress.lanHttps.provider,
      }) + "\n",
  };
  await f.store.replace(before);
  vi.mocked(f.host.files).mockReturnValue(after);
  const checkNginx = vi.fn((_files: InstallationFiles, staged: boolean) => {
    if (!staged) throw new Error("nginx on disk is invalid");
  });
  const checkLiveHttps = vi.fn();
  const checkAuthority = vi.fn<(files: InstallationFiles) => void>(() => {
    throw new Error("previous authority unreachable");
  });
  f.host.preflight = (_candidate, before, after) => {
    assert(before && after);
    return preflightIngressRecovery(
      before,
      after,
      checkNginx,
      checkLiveHttps,
      checkAuthority,
    );
  };
  const review = await reviewInstallation(f.store, f.host, candidate, {
    readOnly: true,
  });
  await expect(applyInstallation(f.store, f.host, review, {})).rejects.toThrow(
    "previous authority unreachable",
  );
  expect(await f.store.journal()).toBeNull();
  expect(f.host.stop).not.toHaveBeenCalled();

  checkAuthority.mockImplementation(() => {});
  vi.mocked(f.host.health).mockRejectedValueOnce(
    new Error("candidate authority unreachable"),
  );
  await expect(applyInstallation(f.store, f.host, review, {})).rejects.toThrow(
    /PREVIOUS_CONFIGURATION_RESTORED/,
  );
  const restored = await f.store.snapshot(original);
  expect(restored.environment).toBe(before.environment);
  expect(restored.lanConfig).toBe(before.lanConfig);
  expect(restored.nginx).toMatch(/^# Managed LaTeX Renderer HTTPS/);
  expect(checkNginx).toHaveBeenCalledWith(restored, true);
  expect(checkLiveHttps).toHaveBeenLastCalledWith(ingress.publicOrigin);
  expect(checkAuthority).toHaveBeenLastCalledWith(restored);
  expect(await f.store.journal()).toBeNull();
});

it("replaces an installed certificate with a truncated trailing PEM block", async () => {
  const f = await fixture("ingress");
  const tls = trustedIngressTlsFixture();
  const candidate = model();
  const after = {
    ...(await f.store.snapshot(candidate)),
    environment: serverSetupEnvironmentFile("initial", "", candidate, 1000),
    certificate: tls.certificate.toString(),
    privateKey: tls.key.toString(),
  };
  const before = {
    ...after,
    certificate: after.certificate + "\n-----BEGIN CERTIFICATE-----\nYWJj\n",
  };
  await f.store.replace(before);
  f.host.unchanged = installationSettingsUnchanged;
  vi.mocked(f.host.files).mockReturnValue(after);
  expect(installationIngressNeedsRepair(before, after)).toBe(true);
  expect(
    installationIngressNeedsRepair(
      { ...after, certificate: after.certificate + "\n\t " },
      after,
    ),
  ).toBe(false);
  const review = await reviewInstallation(f.store, f.host, candidate, {
    readOnly: true,
  });
  await expect(applyInstallation(f.store, f.host, review, {})).resolves.toEqual(
    { installed: true },
  );
  expect(await f.store.snapshot(candidate)).toEqual(after);
});

it("repairs a public-only key in the installed private-key slot", async () => {
  const f = await fixture("ingress");
  const tls = ingressTlsFixture();
  try {
    const candidate = model();
    const publicKey = createPublicKey(tls.key).export({
      type: "spki",
      format: "pem",
    });
    await f.store.replace({
      environment: serverSetupEnvironmentFile("initial", "", candidate, 1000),
      certificate: tls.certificate.toString(),
      privateKey: publicKey,
    });
    const before = await f.store.snapshot(candidate);
    const after = { ...before, privateKey: tls.key.toString() };
    f.host.unchanged = installationSettingsUnchanged;
    vi.mocked(f.host.files).mockReturnValue(after);
    const envelope = await reviewInstallation(f.store, f.host, candidate, {
      readOnly: true,
    });
    await expect(
      applyInstallation(f.store, f.host, envelope, {}),
    ).resolves.toEqual({ installed: true });
    expect(f.host.preflight).toHaveBeenCalledWith(candidate, before, after);
    expect(await f.store.read(f.store.slot("privateKey"))).toBe(
      after.privateKey,
    );
  } finally {
    tls.cleanup();
  }
});

it("requires private keys on both sides and accepts equivalent private key encodings", () => {
  const tls = ingressTlsFixture();
  try {
    const installed = {
      environment: serverSetupEnvironmentFile("initial", "", model(), 1000),
      privateKey: tls.key.toString(),
    };
    const encoded = createPrivateKey(tls.key).export({
      type: "sec1",
      format: "pem",
    });
    expect(
      installationSettingsUnchanged(installed, {
        ...installed,
        privateKey: encoded,
      }),
    ).toBe(true);
    const publicKey = {
      ...installed,
      privateKey: createPublicKey(tls.key).export({
        type: "spki",
        format: "pem",
      }),
    };
    expect(installationSettingsUnchanged(installed, publicKey)).toBe(false);
    expect(installationSettingsUnchanged(publicKey, publicKey)).toBe(false);
    const empty = { ...installed, privateKey: "" };
    expect(installationSettingsUnchanged(empty, empty)).toBe(false);
  } finally {
    tls.cleanup();
  }
});

it("rejects a certificate-only change that fails staged validation with a valid baseline", async () => {
  const f = await fixture("ingress", true);
  const candidate = model();
  await f.store.write(
    f.store.slot("environment"),
    serverSetupEnvironmentFile("initial", "", candidate, 1000),
  );
  const before = await f.store.snapshot(candidate);
  const after = { ...before, certificate: "replacement certificate" };
  vi.mocked(f.host.files).mockReturnValue(after);
  const validate = vi.fn((_files: InstallationFiles, staged: boolean) => {
    if (staged) throw new Error("nginx rejected the staged replacement");
  });
  f.host.preflight = () => preflightIngressRecovery(before, after, validate);
  const envelope = await reviewInstallation(f.store, f.host, candidate, {
    readOnly: true,
  });
  await expect(
    applyInstallation(f.store, f.host, envelope, {}),
  ).rejects.toThrow("nginx rejected the staged replacement");
  expect(validate.mock.calls).toEqual([
    [before, false],
    [after, true],
  ]);
  expect(f.host.stop).not.toHaveBeenCalled();
  expect(await f.store.journal()).toBeNull();
});

it("rejects a forward-only renewal missing its intermediate and commits with the full chain", async () => {
  const f = await fixture("ingress", true);
  const tls = signedIngressTlsFixture({ intermediate: true });
  const trust = getCACertificates("default");
  const server = createServer(
    { cert: tls.expiredCertificate, key: tls.key },
    (_request, response) => {
      response.end(JSON.stringify({ status: "ok" }));
    },
  );
  try {
    setDefaultCACertificates([...trust, tls.ca.toString()]);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing test HTTPS port");
    const origin = `https://127.0.0.1:${address.port}`;
    const environment = serverSetupEnvironmentFile(
      "initial",
      "",
      model(),
      1000,
    ).replaceAll("https://localhost", origin);
    const candidate = importServerSetupReview(environment);
    await f.store.replace({
      environment,
      certificate: tls.expiredCertificate.toString(),
      privateKey: tls.key.toString(),
    });
    const before = await f.store.snapshot(candidate);
    const replacement = {
      certificate: tls.certificate.toString(),
      privateKey: tls.key.toString(),
    };
    const after = { ...before, ...replacement };
    expect(installationGeneratedConfigChanges(before, after)).toEqual([]);
    expect(installationIngressNeedsRepair(before, after)).toBe(true);
    expect(installationSettingsUnchanged(before, after)).toBe(false);
    await expect(checkIngressHttpsHealth(origin)).rejects.toThrow(
      "Ingress HTTPS health failed",
    );

    f.host.unchanged = installationSettingsUnchanged;
    f.host.validateCredentials = validateServerIngressInput;
    vi.mocked(f.host.files).mockImplementation((_candidate, credentials) => {
      const { tls } = credentials as { tls: typeof replacement };
      return { ...before, ...tls };
    });
    const validate = vi.fn<(files: InstallationFiles, staged: boolean) => void>(
      (files) => {
        expect(f.host.stop).not.toHaveBeenCalled();
        validateServerIngressInput(candidate, {
          tls: { certificate: files.certificate, privateKey: files.privateKey },
        });
      },
    );
    f.host.preflight = (_candidate, oldFiles, newFiles) => {
      assert(oldFiles && newFiles);
      return preflightIngressRecovery(oldFiles, newFiles, validate);
    };
    f.host.validatePublished = async (files) => {
      expect(await f.store.snapshot(candidate)).toEqual(after);
      assert(files.certificate && files.privateKey);
      server.setSecureContext({
        cert: files.certificate,
        key: files.privateKey,
      });
    };
    f.host.health = vi.fn(async () => {
      expect(await f.store.journal()).toMatchObject({
        phase: "owner-ready",
        recoverForward: true,
      });
      await checkIngressHttpsHealth(origin);
    });
    const envelope = await reviewInstallation(f.store, f.host, candidate, {
      readOnly: true,
    });
    await expect(
      applyInstallation(f.store, f.host, envelope, {
        tls: { ...replacement, certificate: before.certificate },
      }),
    ).rejects.toThrow("Custom TLS certificate/key failed");
    const leafOnly = { ...replacement, certificate: tls.leaf.toString() };
    await expect(
      applyInstallation(f.store, f.host, envelope, { tls: leafOnly }),
    ).rejects.toThrow(
      "Staged TLS certificate chain or hostname is not trusted",
    );
    expect(validate.mock.calls).toEqual([
      [before, false],
      [{ ...before, ...leafOnly }, true],
    ]);
    expect(f.host.stop).not.toHaveBeenCalled();
    expect(await f.store.journal()).toBeNull();
    expect(await f.store.snapshot(candidate)).toEqual(before);
    validate.mockClear();
    await expect(
      applyInstallation(f.store, f.host, envelope, { tls: replacement }),
    ).resolves.toEqual({ installed: true });
    expect(validate.mock.calls).toEqual([
      [before, false],
      [after, true],
    ]);
    expect(f.host.health).toHaveBeenCalledWith(after);
    expect(await f.store.journal()).toBeNull();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    setDefaultCACertificates(trust);
    tls.cleanup();
  }
});

describe("committed ingress recovery", () => {
  async function committedIngress() {
    const f = await fixture("ingress");
    const candidate = model();
    const before = await f.store.snapshot(candidate);
    const after = await f.host.files(candidate, {}, before);
    const journal = validateInstallationJournal({
      format: 1,
      id: "c".repeat(48),
      kind: "ingress",
      phase: "committed",
      before,
      after,
      units: f.host.units(candidate, before, after),
    });
    await f.store.replace(after);
    await f.store.saveJournal(journal);
    f.host.finalize = vi.fn();
    f.host.queueRecoveryActivation = vi.fn();
    function reopen() {
      const store = new ServerInstallStore(f.root, f.slots, f.uid);
      isolateStoreParents(store, f.root);
      const replace = vi.spyOn(store, "replace");
      const save = vi.spyOn(store, "saveJournal");
      onTestFinished(() => {
        expect(replace).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
      });
      return store;
    }
    return { ...f, journal, reopen, store: reopen() };
  }

  it.each([
    ["start", "start failed"],
    ["inactive", "Consumer did not start"],
    ["health", "health failed"],
    ["stopped", "Consumer stopped during health checks"],
    ["finalize", "enable failed"],
  ] as const)(
    "keeps the exact commit through a %s failure and a fresh foreground retry",
    async (failure, message) => {
      const { store, host, active, journal, reopen } = await committedIngress();
      const { after, units } = journal;
      if (failure === "start")
        vi.mocked(host.start).mockRejectedValueOnce(new Error(message));
      if (failure === "inactive")
        vi.mocked(host.start).mockReturnValueOnce(undefined);
      if (failure === "health")
        vi.mocked(host.health).mockRejectedValueOnce(new Error(message));
      if (failure === "stopped")
        vi.mocked(host.health).mockImplementationOnce(() => active.clear());
      if (failure === "finalize")
        host.finalize = vi.fn().mockRejectedValueOnce(new Error(message));

      await expect(recoverInstallation(store, host)).rejects.toThrow(message);
      expect(host.finalize).toHaveBeenCalledTimes(
        failure === "finalize" ? 1 : 0,
      );
      const retry = reopen();
      expect(await retry.journal()).toEqual(journal);
      expect(await retry.snapshotFiles(after)).toEqual(after);
      vi.mocked(host.health).mockClear();
      host.finalize = vi.fn(async () => {
        expect(await retry.journal()).toEqual(journal);
        expect(host.health).toHaveBeenCalledExactlyOnceWith(after);
        expect(active).toEqual(new Set(units));
      });
      await expect(recoverInstallation(retry, host)).resolves.toEqual({
        recovered: true,
        committed: true,
      });
      expect(host.finalize).toHaveBeenCalledExactlyOnceWith(units);
      expect(await retry.snapshotFiles(after)).toEqual(after);
      expect(await retry.journal()).toBeNull();
    },
  );

  it("finishes at boot after interrupted foreground health without rollback or recursive activation", async () => {
    const { store, host, active, journal, reopen } = await committedIngress();
    vi.mocked(host.health).mockRejectedValueOnce(new Error("interrupted"));
    await expect(recoverInstallation(store, host)).rejects.toThrow(
      "interrupted",
    );
    active.clear();
    vi.mocked(host.stop).mockClear();
    vi.mocked(host.start).mockClear();
    vi.mocked(host.health).mockClear();
    const boot = reopen();
    expect(await installationReadyForConsumerStart(boot, host)).toBe(false);
    await expect(recoverInstallation(boot, host, false, true)).resolves.toEqual(
      {
        recovered: false,
      },
    );
    host.finalize = vi.fn().mockRejectedValueOnce(new Error("enable failed"));
    await expect(recoverInstallation(boot, host, true)).rejects.toThrow(
      "enable failed",
    );
    expect(await boot.journal()).toEqual(journal);
    await expect(recoverInstallation(boot, host, true)).resolves.toEqual({
      recovered: true,
      committed: true,
    });
    expect(host.finalize).toHaveBeenCalledTimes(2);
    expect(host.stop).not.toHaveBeenCalled();
    expect(host.start).not.toHaveBeenCalled();
    expect(host.health).not.toHaveBeenCalled();
    expect(host.queueRecoveryActivation).not.toHaveBeenCalled();
    expect(await boot.snapshotFiles(journal.after)).toEqual(journal.after);
    expect(await boot.journal()).toBeNull();
  });

  it.each([false, true])(
    "requires the owner and every committed slot (boot=%s)",
    async (boot) => {
      const { store, host, journal, setOwner } = await committedIngress();
      setOwner("none");
      await expect(recoverInstallation(store, host, boot)).rejects.toThrow(
        "does not match",
      );
      setOwner("foreign");
      await expect(recoverInstallation(store, host, boot)).rejects.toThrow(
        "owner changed",
      );
      setOwner("ours");
      // The old bytes pass assertCompatible but cannot prove the commit.
      await store.write(store.slot("nginx"), journal.before.nginx ?? null);
      await expect(recoverInstallation(store, host, boot)).rejects.toThrow(
        "does not match",
      );
      expect(host.stop).not.toHaveBeenCalled();
      expect(host.finalize).not.toHaveBeenCalled();
      expect(await store.journal()).toEqual(journal);
    },
  );

  it.each([false, true])(
    "retains the commit if the owner disappears during finalization (boot=%s)",
    async (boot) => {
      const { store, host, journal, setOwner } = await committedIngress();
      host.finalize = () => setOwner("none");
      await expect(recoverInstallation(store, host, boot)).rejects.toThrow(
        "does not match",
      );
      expect(await store.journal()).toEqual(journal);
    },
  );

  it.each(["stop", "health", "finalize"])(
    "preserves file edits during %s and refuses subsequent boot recovery",
    async (boundary) => {
      const { store, host, journal, reopen } = await committedIngress();
      const edit = () => store.write(store.slot("nginx"), "operator edit");
      if (boundary === "stop")
        vi.mocked(host.stop).mockImplementationOnce(edit);
      if (boundary === "health")
        vi.mocked(host.health).mockImplementationOnce(edit);
      if (boundary === "finalize") host.finalize = edit;
      await expect(recoverInstallation(store, host)).rejects.toThrow(
        /changed|does not match/,
      );
      if (boundary === "stop") expect(host.start).not.toHaveBeenCalled();
      if (boundary !== "finalize") expect(host.finalize).not.toHaveBeenCalled();
      const boot = reopen();
      await expect(recoverInstallation(boot, host, true)).rejects.toThrow(
        "outside transaction",
      );
      expect(await boot.read(boot.slot("nginx"))).toBe("operator edit");
      expect(await boot.journal()).toEqual(journal);
    },
  );
});

it("holds Ingress boot rollback open until the queued activation is operational", async () => {
  const f = await fixture("ingress");
  const before = await f.store.snapshot(model());
  const after = { ...before, nginx: "uncommitted nginx configuration" };
  await f.store.saveJournal({
    format: 1,
    id: "a".repeat(48),
    kind: "ingress",
    phase: "pending",
    before,
    after,
    units: f.host.units(model(), before, after),
  });
  await f.store.replace(after);
  f.host.queueRecoveryActivation = vi.fn(async () => {
    expect(await f.store.journal()).toMatchObject({
      phase: "restoring-activation",
    });
  });
  await expect(recoverInstallation(f.store, f.host, true)).resolves.toEqual({
    recovered: true,
    pendingHealth: true,
  });
  expect(f.host.queueRecoveryActivation).toHaveBeenCalledOnce();
  expect(f.host.start).not.toHaveBeenCalled();
  expect(await f.store.snapshot(model())).toEqual(before);
  // Renewal cannot run inside the boot guard and must also be retried for a
  // rollback when the restored LAN credentials need provisioning.
  expect(f.host.validatePublished).toHaveBeenCalledExactlyOnceWith(
    before,
    true,
  );
  f.host.validatePublished = vi.fn(() => {
    throw new Error("LAN renewal could not complete");
  });
  await expect(
    recoverInstallation(f.store, f.host, false, true),
  ).rejects.toThrow("LAN renewal could not complete");
  expect(f.host.validatePublished).toHaveBeenCalledExactlyOnceWith(before);
  expect(f.host.start).not.toHaveBeenCalled();
  expect(await f.store.journal()).toMatchObject({
    phase: "restoring-activation",
  });
  f.host.validatePublished = vi.fn();
  f.host.operational = () => false;
  await expect(
    recoverInstallation(f.store, f.host, false, true),
  ).rejects.toThrow(/not operational/);
  expect(await f.store.journal()).toMatchObject({
    phase: "restoring-activation",
  });
  f.host.operational = f.host.active;
  await expect(
    recoverInstallation(f.store, f.host, false, true),
  ).resolves.toMatchObject({ rolledBack: true });
  expect(await f.store.journal()).toBeNull();
});

it("leaves no journal when inspecting a refresh timer fails before any change", async () => {
  const f = await fixture("ingress");
  f.host.units = () => ["latex-renderer-image-manager.service"];
  f.host.refreshTimers = refreshTimerGuard(() => {
    throw new Error("state query failed");
  }, f.root);
  const envelope = await reviewInstallation(f.store, f.host, model());
  await expect(
    applyInstallation(f.store, f.host, envelope, {}),
  ).rejects.toThrow("state query failed");
  expect(await f.store.journal()).toBeNull();
  expect(f.host.stop).not.toHaveBeenCalled();
});

it("keeps the journal of an earlier attempt when inspecting a refresh timer fails", async () => {
  const f = await fixture();
  f.host.units = () => ["latex-renderer-image-manager.service"];
  const envelope = await reviewInstallation(f.store, f.host, model());
  const save = f.store.saveJournal.bind(f.store);
  const interrupted = vi
    .spyOn(f.store, "saveJournal")
    .mockImplementationOnce(async (journal) => {
      await save(journal);
      throw new Error("interrupted");
    });
  await expect(
    applyInstallation(f.store, f.host, envelope, {}),
  ).rejects.toThrow("interrupted");
  interrupted.mockRestore();
  const earlier = await f.store.journal();
  expect(earlier).not.toBeNull();
  f.host.refreshTimers = refreshTimerGuard((action) => {
    if (action === "show") throw new Error("state query failed");
    return "";
  }, f.root);
  const retry = await reviewInstallation(f.store, f.host, model());
  await expect(applyInstallation(f.store, f.host, retry, {})).rejects.toThrow(
    "state query failed",
  );
  expect(await f.store.journal()).toEqual(earlier);
});

it("reports a committed Ingress repair when recovery finishes timer restoration", async () => {
  const f = await fixture("ingress");
  const publish = vi.spyOn(f.store, "replace");
  const timer = "latex-renderer-image-refresh.timer";
  f.host.units = () => ["latex-renderer-image-manager.service"];
  let running = true;
  const start = vi.fn().mockImplementationOnce(() => {
    throw new Error("timer failed");
  });
  f.host.refreshTimers = refreshTimerGuard((action, ...args) => {
    if (args.at(-1) !== timer) return "LoadState=not-found\n";
    if (action === "show")
      return `LoadState=loaded\nActiveState=${running ? "active" : "inactive"}\n`;
    if (action === "start") start();
    running = action === "start";
    return "";
  }, f.root);
  const envelope = await reviewInstallation(f.store, f.host, model());
  await expect(
    applyInstallation(f.store, f.host, envelope, {}),
  ).resolves.toEqual({ installed: true });
  expect(start).toHaveBeenCalledTimes(2);
  expect(publish).toHaveBeenCalledOnce();
  expect(running).toBe(true);
  expect(await f.store.read(f.store.slot("environment"))).toBe(
    "new-environment",
  );
  expect(await f.store.journal()).toBeNull();
});

it("restores Ingress idle policy and runtime settings together on rollback", async () => {
  const f = await fixture("ingress");
  const previous = model();
  const candidate = {
    ...previous,
    idle: {
      httpEnabled: true,
      httpTimeoutSeconds: 600,
      workerEnabled: false,
      workerTimeoutSeconds: 900,
      managerTimeoutSeconds: 900,
      runtimeMode: "classic" as const,
    },
    runtime: {
      ...previous.runtime,
      limits: { ...previous.runtime.limits, maxQueueLength: 50 },
    },
  };
  const before = serverSetupEnvironmentFile("initial", "", previous, 1001);
  await f.store.write(f.store.slot("environment"), before);
  const files = await f.store.snapshot(candidate);
  const after = serverSetupEnvironmentFile("ingress", before, candidate, 1001);
  vi.mocked(f.host.files).mockReturnValue({ ...files, environment: after });
  f.host.unchanged = installationSettingsUnchanged;
  const timer = "latex-renderer-image-refresh.timer";
  f.host.units = () => installationSetupUnits("ingress", candidate, true);
  const timerActions: string[] = [];
  let running = true;
  f.host.refreshTimers = refreshTimerGuard((action, ...args) => {
    if (args.at(-1) !== timer) return "LoadState=not-found\n";
    if (action === "show")
      return `LoadState=loaded\nActiveState=${running ? "active" : "inactive"}\n`;
    timerActions.push(action);
    running = action === "start";
    return "";
  }, f.root);
  const stop = f.host.stop;
  f.host.stop = (unit) => {
    if (running) throw new Error("Refresh could restart the manager");
    return stop(unit);
  };
  const activation = vi.fn<(files: InstallationFiles) => void>();
  f.host.prepareServices = activation;
  vi.mocked(f.host.health).mockImplementationOnce(() => {
    throw new Error("injected HTTPS failure");
  });
  const envelope = await reviewInstallation(f.store, f.host, candidate, {
    readOnly: true,
  });
  await expect(
    applyInstallation(f.store, f.host, envelope, {}),
  ).rejects.toThrow(/PREVIOUS_CONFIGURATION_RESTORED/);
  expect(timerActions).toEqual(["stop", "start"]);
  expect(running).toBe(true);
  expect(activation.mock.calls.map(([files]) => files.environment)).toEqual([
    after,
    before,
  ]);
  expect(await f.store.read(f.store.slot("environment"))).toBe(before);
  expect(await f.store.journal()).toBeNull();
});

describe("durable prepared-host installation", () => {
  it("includes the backup control socket in the initial installation transaction", async () => {
    const f = await fixture();
    const socket = "latex-renderer-backup-control.socket";
    const initialUnits = f.host.units(model());
    f.host.units = () => [...initialUnits, socket];
    const review = await reviewInstallation(f.store, f.host, model());
    await applyInstallation(f.store, f.host, review, {});
    expect(f.active.has(socket)).toBe(true);
    expect(await f.store.journal()).toBeNull();
  });

  it("recovers and resubmits an empty owner DB in the same frontend after ENOSPC", async () => {
    const f = await fixture(),
      databasePath = join(f.root, "empty-owner.sqlite3"),
      owner = await initialOwnerState(f.store, databasePath);
    f.host.ownerState = owner;
    f.host.createOwner = vi
      .fn()
      .mockImplementationOnce(async () => {
        await writeFile(databasePath, "");
        await chmod(databasePath, 0o640);
        throw Object.assign(new Error("full before owner marker"), {
          code: "ENOSPC",
        });
      })
      .mockImplementation((id: string) => {
        // Only durable owner proof is needed here; no live credentials or
        // services. Real owner provisioning has separate integration coverage.
        const db = new DatabaseSync(databasePath);
        try {
          db.exec(
            "CREATE TABLE server_setup_bootstrap(id TEXT); CREATE TABLE users(id TEXT, role TEXT); CREATE TABLE audit_logs(actor_id TEXT, action TEXT, result TEXT, target_id TEXT);",
          );
          db.prepare("INSERT INTO server_setup_bootstrap VALUES (?)").run(id);
          db.exec("INSERT INTO users VALUES ('owner', 'owner');");
          db.prepare(
            "INSERT INTO audit_logs VALUES (?, 'user.created', 'success', 'owner')",
          ).run(`server-setup:${id}`);
        } finally {
          db.close();
        }
      });
    await expect(
      applyInstallation(
        f.store,
        f.host,
        await reviewInstallation(f.store, f.host, model()),
        {},
      ),
    ).rejects.toThrow("RECOVERY_REQUIRED");
    const journal = await f.store.journal(),
      before = await lstat(databasePath);
    expect(journal?.phase).toBe("pending");
    expect(await recoverInstallation(f.store, f.host)).toEqual({
      recovered: true,
      rolledBack: true,
      awaitingCredentials: true,
    });
    expect(await f.store.journal()).toEqual(journal);
    expect(await lstat(databasePath)).toMatchObject({
      ino: before.ino,
      size: 0,
      mode: before.mode,
      mtimeMs: before.mtimeMs,
    });
    await expect(
      applyInstallation(
        f.store,
        f.host,
        await reviewInstallation(f.store, f.host, model()),
        {},
      ),
    ).resolves.toEqual({ installed: true });
    expect(f.host.createOwner).toHaveBeenCalledTimes(2);
    expect(await f.store.journal()).toBeNull();
    expect(f.active.size).toBe(2);
  });
  it("does not reuse a former pending journal after it is removed or replaced", async () => {
    const f = await fixture(),
      databasePath = join(f.root, "empty-owner.sqlite3"),
      id = "a".repeat(48),
      pending = validateInstallationJournal({
        format: 1,
        kind: "initial",
        phase: "pending",
        id,
        before: {},
        after: {},
        units: [],
      });
    await writeFile(databasePath, "");
    await chmod(databasePath, 0o640);
    await f.store.saveJournal(pending);
    const owner = await initialOwnerState(f.store, databasePath);
    expect(await owner(id)).toBe("none");
    for (const journal of [
      null,
      { ...pending, id: "b".repeat(48) },
      { ...pending, phase: "owner-ready" as const },
      { ...pending, kind: "ingress" as const },
    ]) {
      if (journal) await f.store.saveJournal(journal);
      else await f.store.clear();
      await expect(owner(id)).rejects.toThrow("matching pending transaction");
      expect((await lstat(databasePath)).size).toBe(0);
    }
    await f.store.saveJournal(pending);
    expect(await owner(id)).toBe("none");
    await f.store.write(
      {
        path: join(f.root, "journal.json"),
        mode: 0o600,
        gid: process.getuid?.() ?? 0,
        maximum: 3 * 1024 ** 2,
      },
      "{",
    );
    await expect(owner(id)).rejects.toThrow();
    expect((await lstat(databasePath)).size).toBe(0);
  });
  it("fails closed on unknown/missing unit state and treats transitions as active", () => {
    for (const state of ["active", "activating", "deactivating", "reloading"])
      expect(installationUnitActive("loaded", state)).toBe(true);
    for (const state of ["inactive", "failed"])
      expect(installationUnitActive("loaded", state)).toBe(false);
    expect(() => installationUnitActive("not-found", "inactive")).toThrow();
    expect(() => installationUnitActive("loaded", "unknown")).toThrow();
  });
  it.each([0o600, 0o000])(
    "recovers an empty pre-chmod temporary file with mode %i",
    async (mode) => {
      const f = await fixture(),
        slot = { ...f.store.slot("environment"), mode: 0o640 },
        temporary = `${slot.path}.server-setup-tmp`;
      await writeFile(temporary, "");
      await chmod(temporary, mode);
      await f.store.write(slot, "recovered");
      expect(await f.store.read(slot)).toBe("recovered");
      await expect(lstat(temporary)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );
  it("does not discard a partial temporary file with unprepared permissions", async () => {
    const f = await fixture(),
      slot = { ...f.store.slot("environment"), mode: 0o640 },
      temporary = `${slot.path}.server-setup-tmp`;
    await writeFile(temporary, "partial");
    await chmod(temporary, 0o600);
    await expect(f.store.write(slot, "replacement")).rejects.toThrow(
      "Unsafe installation temporary entry",
    );
    expect(await readFile(temporary, "utf8")).toBe("partial");
    expect(await f.store.read(slot)).toBeNull();
  });
  it("recovers real SIGKILL after actual SQLite owner commit without creating a second owner", async () => {
    const f = await fixture();
    const databasePath = join(f.root, "killed-owner.sqlite3");
    const transaction = new URL(
      "../deploy/scripts/server-install-transaction.mjs",
      import.meta.url,
    ).href;
    const fileStore = new URL(
      "../deploy/scripts/server-install-store.mjs",
      import.meta.url,
    ).href;
    const ownerModule = new URL(
      "../deploy/scripts/server-setup-owner.mjs",
      import.meta.url,
    ).href;
    const script = `
      const {dirname} = await import("node:path");
      const {ServerInstallStore} = await import(${JSON.stringify(fileStore)});
      const {applyInstallation,reviewInstallation} = await import(${JSON.stringify(transaction)});
      const {createSetupOwner} = await import(${JSON.stringify(ownerModule)});
      const root = process.argv[1];
      const slots = Object.fromEntries(["environment","certificate","privateKey","nginx","oidcSecret"].map(name=>[name,{path:root+"/"+name,mode:0o600,maximum:600*1024,gid:process.getgid()}]));
      const store = new ServerInstallStore(root,slots,process.getuid());
      store.parents = async (path) => {
        if (dirname(path) !== root) throw new Error("Path escaped test fixture");
      };
      const review = ${JSON.stringify(model())};
      const host = { kind:"initial", preflight(){},validateCredentials(){},
        files:()=>({environment:"new-environment",certificate:"new-cert",privateKey:"new-key",nginx:"new-nginx",oidcSecret:null}),
        units:()=>["latex-renderer-api.service","latex-renderer-worker.service"],
        active:()=>false,stop(){},start(){},ownerState:()=>"none",ensureSecrets(){},validatePublished(){},health(){},
        async createOwner(id){
          const databasePath = root+"/killed-owner.sqlite3";
          await createSetupOwner({id,databasePath,review:{...review,runtime:{...review.runtime,databasePath}},owner:{displayName:"Fixture",loginName:"owner",password:"long-not-common-passphrase"},pepper:Buffer.alloc(32,1).toString("base64")},{databasePath});
          process.kill(process.pid,"SIGKILL");
        }
      };
      await applyInstallation(store,host,await reviewInstallation(store,host,review),{});
    `;
    const signal = await new Promise<NodeJS.Signals | null>(
      (resolve, reject) => {
        const child = spawn(
          process.execPath,
          ["--input-type=module", "--eval", script, f.root],
          { stdio: "ignore" },
        );
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error("Fixture timed out"));
        }, 10_000);
        child.on("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.on("exit", (_code, signal) => {
          clearTimeout(timer);
          resolve(signal);
        });
      },
    );
    expect(signal).toBe("SIGKILL");
    const journal = await f.store.journal();
    expect(journal?.phase).toBe("pending");
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(db.prepare("SELECT id FROM server_setup_bootstrap").get()).toEqual(
        { id: journal?.id },
      );
      expect(
        db.prepare("SELECT count(*) AS n FROM users WHERE role='owner'").get(),
      ).toEqual({ n: 1 });
      expect(
        db
          .prepare(
            "SELECT count(*) AS n FROM audit_logs WHERE actor_id=? AND action='user.created'",
          )
          .get(`server-setup:${journal?.id ?? ""}`),
      ).toEqual({ n: 1 });
    } finally {
      db.close();
    }
    f.setOwner("ours");
    expect(await recoverInstallation(f.store, f.host)).toMatchObject({
      committed: true,
    });
    expect(f.host.createOwner).not.toHaveBeenCalled();
    expect(await f.store.journal()).toBeNull();
  });
  it("permits only an exact stopped owner-ready read-only boot handoff under a foreground lock", async () => {
    const f = await fixture();
    expect(await installationReadyForConsumerStart(f.store, f.host)).toBe(
      false,
    );
    f.host.validatePublished = () => {
      throw new Error("interrupt before consumers start");
    };
    await expect(
      applyInstallation(
        f.store,
        f.host,
        await reviewInstallation(f.store, f.host, model()),
        {},
      ),
    ).rejects.toThrow();
    expect(await installationReadyForConsumerStart(f.store, f.host)).toBe(true);
    expect((await f.store.journal())?.phase).toBe("owner-ready");
    expect(f.host.start).not.toHaveBeenCalled();
    const ready = await f.store.journal();
    assert(ready);
    await f.store.saveJournal({ ...ready, kind: "ingress" });
    expect(await installationReadyForConsumerStart(f.store, f.host)).toBe(
      false,
    );
    await f.store.saveJournal(ready);
    f.active.add("latex-renderer-api.service");
    expect(await installationReadyForConsumerStart(f.store, f.host)).toBe(
      false,
    );
    f.active.clear();
    f.setOwner("none");
    expect(await installationReadyForConsumerStart(f.store, f.host)).toBe(
      false,
    );
    f.setOwner("ours");
    await f.store.write(f.store.slot("privateKey"), null);
    expect(await installationReadyForConsumerStart(f.store, f.host)).toBe(
      false,
    );
  });
  it("enables persistent services only after durable commit and retries finalization without owner reset", async () => {
    const f = await fixture();
    f.host.finalize = vi.fn(async () => {
      expect((await f.store.journal())?.phase).toBe("committed");
      throw new Error("enable interrupted");
    });
    await expect(
      applyInstallation(
        f.store,
        f.host,
        await reviewInstallation(f.store, f.host, model()),
        {},
      ),
    ).rejects.toThrow("RECOVERY_REQUIRED");
    expect((await f.store.journal())?.phase).toBe("committed");
    f.host.finalize = vi.fn();
    // A reboot after commit but before persistent enable stops consumers.
    for (const unit of f.host.units(model())) await f.host.stop(unit);
    expect(await installationReadyForConsumerStart(f.store, f.host)).toBe(
      false,
    );
    f.host.validatePublished = vi.fn(async () => {
      expect(await installationReadyForConsumerStart(f.store, f.host)).toBe(
        true,
      );
    });
    vi.mocked(f.host.health).mockClear();
    expect(await recoverInstallation(f.store, f.host)).toMatchObject({
      committed: true,
    });
    for (const unit of f.host.units(model()))
      expect(await f.host.active(unit)).toBe(true);
    expect(f.host.validatePublished).toHaveBeenCalledOnce();
    expect(f.host.health).toHaveBeenCalledOnce();
    expect(f.host.createOwner).toHaveBeenCalledOnce();
    expect(f.host.finalize).toHaveBeenCalledOnce();
  });
  it.each(["start", "health", "finalize"])(
    "retains a committed recovery journal after %s failure and permits a verified retry",
    async (boundary) => {
      const f = await fixture();
      f.host.finalize = vi.fn(() => {
        throw new Error("enable interrupted");
      });
      await expect(
        applyInstallation(
          f.store,
          f.host,
          await reviewInstallation(f.store, f.host, model()),
          {},
        ),
      ).rejects.toThrow("RECOVERY_REQUIRED");
      f.active.clear();
      f.host.finalize = vi.fn();
      const start = f.host.start,
        health = f.host.health;
      if (boundary === "start")
        f.host.start = vi.fn(() => {
          throw new Error("start failed");
        });
      if (boundary === "health")
        f.host.health = vi.fn(() => {
          throw new Error("health failed");
        });
      if (boundary === "finalize")
        f.host.finalize = vi.fn(() => {
          throw new Error("enable failed");
        });
      await expect(recoverInstallation(f.store, f.host)).rejects.toThrow(
        "failed",
      );
      expect(await f.store.journal()).not.toBeNull();
      expect(f.host.createOwner).toHaveBeenCalledOnce();
      f.host.start = start;
      f.host.health = health;
      f.host.finalize = vi.fn();
      expect(await recoverInstallation(f.store, f.host)).toMatchObject({
        committed: true,
      });
      expect(await f.store.journal()).toBeNull();
      expect(f.host.createOwner).toHaveBeenCalledOnce();
      for (const unit of f.host.units(model()))
        expect(await f.host.active(unit)).toBe(true);
    },
  );
  it("finalizes a durable commit at boot without recursively starting its dependent consumers", async () => {
    const f = await fixture();
    f.host.finalize = vi.fn(() => {
      throw new Error("enable interrupted");
    });
    await expect(
      applyInstallation(
        f.store,
        f.host,
        await reviewInstallation(f.store, f.host, model()),
        {},
      ),
    ).rejects.toThrow("RECOVERY_REQUIRED");
    f.active.clear();
    vi.mocked(f.host.start).mockClear();
    vi.mocked(f.host.health).mockClear();
    f.host.finalize = vi.fn();
    expect(await recoverInstallation(f.store, f.host, true)).toMatchObject({
      committed: true,
    });
    expect(f.host.start).not.toHaveBeenCalled();
    expect(f.host.health).not.toHaveBeenCalled();
    expect(f.host.finalize).toHaveBeenCalledOnce();
    expect(f.host.createOwner).toHaveBeenCalledOnce();
  });
  it("recovers an owner commit before its file-journal phase was saved", async () => {
    const f = await fixture();
    f.host.createOwner = vi.fn(() => {
      f.setOwner("ours");
      throw new Error("killed after SQLite commit");
    });
    await expect(
      applyInstallation(
        f.store,
        f.host,
        await reviewInstallation(f.store, f.host, model()),
        {},
      ),
    ).rejects.toThrow();
    expect((await f.store.journal())?.phase).toBe("pending");
    expect(await recoverInstallation(f.store, f.host)).toMatchObject({
      committed: true,
    });
    expect(f.host.createOwner).toHaveBeenCalledOnce();
  });
  it("retains recoverable state on ENOSPC in the middle of file publication", async () => {
    const f = await fixture(),
      write = f.store.write.bind(f.store);
    f.store.write = async (slot, contents) => {
      if (slot.path === f.store.slot("privateKey").path)
        throw Object.assign(new Error("full"), { code: "ENOSPC" });
      await write(slot, contents);
    };
    await expect(
      applyInstallation(
        f.store,
        f.host,
        await reviewInstallation(f.store, f.host, model()),
        {},
      ),
    ).rejects.toThrow("RECOVERY_REQUIRED");
    expect((await f.store.journal())?.phase).toBe("owner-ready");
    expect(f.host.health).not.toHaveBeenCalled();
    expect(f.active.size).toBe(0);
    f.store.write = write;
    expect(await recoverInstallation(f.store, f.host)).toMatchObject({
      committed: true,
    });
    expect(f.host.createOwner).toHaveBeenCalledOnce();
  });
  it("does not clear rollback recovery state if restored consumers cannot start", async () => {
    const f = await fixture("ingress");
    f.host.start = vi.fn();
    await expect(
      applyInstallation(
        f.store,
        f.host,
        await reviewInstallation(f.store, f.host, model()),
        {},
      ),
    ).rejects.toThrow("RECOVERY_REQUIRED");
    expect(await f.store.journal()).not.toBeNull();
    expect(f.host.createOwner).not.toHaveBeenCalled();
    expect(f.host.ensureSecrets).not.toHaveBeenCalled();
    f.host.start = (unit) => {
      f.active.add(unit);
    };
    expect(await recoverInstallation(f.store, f.host)).toMatchObject({
      rolledBack: true,
    });
  });
  it.each([false, true])(
    "rejects a DB override written during ingress preflight (forward repair: %s)",
    async (recoverForward) => {
      const f = await fixture("ingress");
      const writer = "latex-renderer-admin-api.service";
      f.host.units = () => [writer, "latex-renderer-worker.service"];
      f.active.add(writer);
      const path = join(f.root, "overrides.sqlite3");
      const db = new DatabaseSync(path);
      onTestFinished(() => db.close());
      db.exec(
        "CREATE TABLE system_settings (key TEXT PRIMARY KEY, value_json TEXT)",
      );
      const current = model();
      const overrides = () => readSetupRuntimeOverrides(current, path);
      const envelope = await reviewInstallation(f.store, f.host, current, {
        readOnly: true,
      });
      const reviewedOverrides = await overrides();
      f.host.preflight = () => {
        expect(f.active.has(writer)).toBe(true);
        db.prepare("INSERT INTO system_settings VALUES (?, ?)").run(
          "max_queue_length",
          "5",
        );
        return { recoverForward };
      };
      const publish = vi.spyOn(f.store, "replace");
      await expect(
        applyInstallation(f.store, f.host, envelope, {}, async () => {
          expect(f.active.size).toBe(0);
          expect((await f.store.journal())?.recoverForward).toBeUndefined();
          if (
            JSON.stringify(await overrides()) !==
            JSON.stringify(reviewedOverrides)
          )
            throw Object.assign(
              new Error("Reviewed database overrides changed"),
              { code: "SETTINGS_CHANGED" },
            );
        }),
      ).rejects.toMatchObject({ code: "SETTINGS_CHANGED" });
      expect(f.active).toEqual(new Set([writer]));
      expect(publish).not.toHaveBeenCalled();
      publish.mockRestore();
      expect(await f.store.journal()).toBeNull();
      expect(await readFile(join(f.root, "environment"), "utf8")).toBe(
        "old-environment",
      );
    },
  );
  it("restricts maintenance activation to known fixed timers and managers", () => {
    const journal = {
      format: 1,
      kind: "initial",
      id: "c".repeat(48),
      phase: "pending",
      before: {},
      after: {},
      units: [
        "latex-renderer-backup.timer",
        "latex-renderer-update-manager.service",
      ],
    };
    expect(validateInstallationJournal(journal).units).toEqual(journal.units);
    expect(() =>
      validateInstallationJournal({ ...journal, units: ["nginx.service"] }),
    ).toThrow();
    expect(() =>
      validateInstallationJournal({
        ...journal,
        units: ["texlive-ci-gc.timer"],
      }),
    ).toThrow();
  });
  it("reviews without keys, owner, configuration or services mutation", async () => {
    const f = await fixture();
    const review = await reviewInstallation(f.store, f.host, model());
    expect(review.baseSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(await f.store.journal()).toBeNull();
    expect(f.host.createOwner).not.toHaveBeenCalled();
    expect(f.host.ensureSecrets).not.toHaveBeenCalled();
    expect(f.host.stop).not.toHaveBeenCalled();
  });
  it("journals before irreversible provisioning, publishes files and commits only after health", async () => {
    const f = await fixture();
    f.host.ensureSecrets = vi.fn(async () => {
      expect((await f.store.journal())?.phase).toBe("pending");
    });
    f.host.health = vi.fn(async () => {
      expect((await f.store.journal())?.phase).toBe("owner-ready");
    });
    await applyInstallation(
      f.store,
      f.host,
      await reviewInstallation(f.store, f.host, model()),
      { password: "not-in-journal" },
    );
    expect(await f.store.journal()).toBeNull();
    expect(await readFile(join(f.root, "environment"), "utf8")).toBe(
      "new-environment",
    );
    expect(f.active.size).toBe(2);
    expect(f.host.createOwner).toHaveBeenCalledOnce();
  });
  it("rejects stale review and bad credentials before provisioning", async () => {
    const f = await fixture(),
      envelope = await reviewInstallation(f.store, f.host, model());
    await f.store.write(f.store.slot("environment"), "concurrent change");
    await expect(
      applyInstallation(f.store, f.host, envelope, {}),
    ).rejects.toThrow("stale");
    expect(f.host.ensureSecrets).not.toHaveBeenCalled();
    const next = await reviewInstallation(f.store, f.host, model());
    f.host.validateCredentials = () => {
      throw new Error("bad credential");
    };
    await expect(applyInstallation(f.store, f.host, next, {})).rejects.toThrow(
      "bad credential",
    );
    expect(await f.store.journal()).toBeNull();
  });
  it.each(["ensureSecrets", "createOwner"] as const)(
    "recovers interruption before owner at %s without deleting a migrated DB or keys",
    async (step) => {
      const f = await fixture();
      f.host[step] = () => {
        throw new Error("interrupted");
      };
      await expect(
        applyInstallation(
          f.store,
          f.host,
          await reviewInstallation(f.store, f.host, model()),
          {},
        ),
      ).rejects.toThrow("RECOVERY_REQUIRED");
      const before = await f.store.journal();
      expect(JSON.stringify(before)).not.toContain("password");
      expect(await recoverInstallation(f.store, f.host)).toMatchObject({
        rolledBack: true,
        awaitingCredentials: true,
      });
      expect(await f.store.read(f.store.slot("environment"))).toBeNull();
      expect((await f.store.journal())?.id).toBe(before?.id);
      f.host.ensureSecrets = () => {};
      f.host.createOwner = () => {
        f.setOwner("ours");
      };
      await applyInstallation(
        f.store,
        f.host,
        await reviewInstallation(f.store, f.host, model()),
        {},
      );
      expect(await f.store.journal()).toBeNull();
    },
  );
  it.each(["validatePublished", "start", "health"] as const)(
    "recovers forward after owner interruption at %s, never creates/reset owner again",
    async (step) => {
      const f = await fixture();
      f.host[step] = () => {
        throw new Error("interrupted");
      };
      await expect(
        applyInstallation(
          f.store,
          f.host,
          await reviewInstallation(f.store, f.host, model()),
          {},
        ),
      ).rejects.toThrow("RECOVERY_REQUIRED");
      const restarted = new ServerInstallStore(
        f.root,
        Object.fromEntries(
          [
            "environment",
            "certificate",
            "privateKey",
            "nginx",
            "oidcSecret",
          ].map((name) => [name, f.store.slot(name)]),
        ),
        process.getuid?.() ?? 0,
      );
      isolateStoreParents(restarted, f.root);
      f.host[step] = () => {};
      // start must report genuinely active state, not only a successful command.
      if (step === "start")
        f.host.start = (unit) => {
          f.active.add(unit);
        };
      expect(await recoverInstallation(restarted, f.host)).toMatchObject({
        committed: true,
      });
      expect(f.host.createOwner).toHaveBeenCalledOnce();
      expect(await restarted.journal()).toBeNull();
    },
  );
  it("boot recovery publishes owner-ready files but keeps journal until foreground health is verified", async () => {
    const f = await fixture();
    f.host.health = () => {
      throw new Error("unhealthy");
    };
    await expect(
      applyInstallation(
        f.store,
        f.host,
        await reviewInstallation(f.store, f.host, model()),
        {},
      ),
    ).rejects.toThrow();
    f.active.clear();
    expect(await recoverInstallation(f.store, f.host, true)).toMatchObject({
      pendingHealth: true,
    });
    expect(await f.store.journal()).not.toBeNull();
    f.host.health = () => {};
    await recoverInstallation(f.store, f.host);
    expect(await f.store.journal()).toBeNull();
  });
  it("fails closed on a foreign owner or file edits; retains recovery state", async () => {
    const f = await fixture();
    f.host.health = () => {
      throw new Error();
    };
    await expect(
      applyInstallation(
        f.store,
        f.host,
        await reviewInstallation(f.store, f.host, model()),
        {},
      ),
    ).rejects.toThrow();
    f.setOwner("foreign");
    await expect(recoverInstallation(f.store, f.host)).rejects.toThrow("owner");
    f.setOwner("ours");
    await f.store.write(f.store.slot("nginx"), "operator edits");
    await expect(recoverInstallation(f.store, f.host)).rejects.toThrow(
      "outside transaction",
    );
    expect(await f.store.journal()).not.toBeNull();
  });
  it("does not restore an already committed old environment if journal cleanup was interrupted", async () => {
    const f = await fixture(),
      clear = f.store.clear.bind(f.store);
    f.store.clear = () => Promise.reject(new Error("crash"));
    await expect(
      applyInstallation(
        f.store,
        f.host,
        await reviewInstallation(f.store, f.host, model()),
        {},
      ),
    ).rejects.toThrow();
    expect((await f.store.journal())?.phase).toBe("committed");
    f.store.clear = clear;
    await recoverInstallation(f.store, f.host);
    expect(await f.store.read(f.store.slot("environment"))).toBe(
      "new-environment",
    );
  });
  it("rolls back all existing ingress files on health failure without touching owner or generated keys", async () => {
    const f = await fixture("ingress");
    f.host.health = vi
      .fn()
      .mockRejectedValueOnce(new Error("unhealthy"))
      .mockResolvedValue(undefined);
    await expect(
      applyInstallation(
        f.store,
        f.host,
        await reviewInstallation(f.store, f.host, model()),
        {},
      ),
    ).rejects.toThrow("PREVIOUS_CONFIGURATION_RESTORED");
    expect(await f.store.read(f.store.slot("environment"))).toBe(
      "old-environment",
    );
    expect(await f.store.read(f.store.slot("privateKey"))).toBe("old-key");
    expect(await f.store.journal()).toBeNull();
  });
  it("rejects malformed/corrupt state, unknown slots and arbitrary systemd units", async () => {
    const f = await fixture();
    await writeFile(join(f.root, "journal.json"), "{broken", { mode: 0o600 });
    await expect(f.store.journal()).rejects.toThrow();
    expect(() =>
      validateInstallationJournal({
        format: 1,
        kind: "initial",
        phase: "pending",
        id: "a".repeat(48),
        before: {},
        after: {},
        units: ["sshd.service"],
      }),
    ).toThrow();
    await expect(f.store.snapshotFiles({ outside: "value" })).rejects.toThrow(
      "Unsupported",
    );
  });
  it("refuses symlinks and hardlinks without deleting outside targets", async () => {
    const f = await fixture(),
      other = join(f.root, "operator-file");
    await writeFile(other, "keep");
    await symlink(other, join(f.root, "environment"));
    await expect(
      f.store.write(f.store.slot("environment"), "new"),
    ).rejects.toThrow();
    await rm(join(f.root, "environment"));
    await chmod(other, 0o600);
    await link(other, join(f.root, "environment"));
    await expect(
      f.store.write(f.store.slot("environment"), null),
    ).rejects.toThrow();
    expect(await readFile(other, "utf8")).toBe("keep");
  });
});

describe("initial input and shared frontends", () => {
  it("validates TLS/owner without putting credentials in the non-secret review", () => {
    const tls = ingressTlsFixture();
    try {
      const review = model(),
        credentials = {
          owner: {
            displayName: "Owner",
            loginName: "owner",
            password: "long-not-common-passphrase",
          },
          tls: {
            certificate: tls.certificate.toString(),
            privateKey: tls.key.toString(),
          },
        };
      expect(
        validateServerInitialInput(review, credentials).owner.password,
      ).toBe(credentials.owner.password);
      expect(JSON.stringify(review)).not.toContain(credentials.owner.password);
      expect(() =>
        validateServerInitialInput(review, {
          ...credentials,
          oidcClientSecret: "wrong-stale-secret",
        }),
      ).toThrow("not enabled");
      expect(() =>
        validateServerInitialInput(review, {
          ...credentials,
          owner: { ...credentials.owner, subject: "do-not-link" },
        }),
      ).toThrow("implicitly");
      expect(() =>
        validateServerIngressInput(review, {
          tls: credentials.tls,
          owner: credentials.owner,
        }),
      ).toThrow();
    } finally {
      tls.cleanup();
    }
  });
  it("never evaluates a credentials getter and rejects oversized PEM and incomplete automatic HTTPS", () => {
    let accessed = false;
    const input = {
      get owner() {
        accessed = true;
        return {};
      },
    };
    expect(() => validateServerInitialInput(model(), input)).toThrow();
    expect(accessed).toBe(false);
    expect(() =>
      validateServerIngressInput(model(), {
        tls: { certificate: "a".repeat(512 * 1024 + 1), privateKey: "k" },
      }),
    ).toThrow("size");
    const review = model();
    expect(() =>
      validateServerIngressInput(
        {
          ...review,
          deployment: {
            ...review.deployment,
            ingress: { ...review.deployment.ingress, tlsProvider: "automatic" },
          },
        },
        { tls: { certificate: "x", privateKey: "y" } },
      ),
    ).toThrow(/automatic LAN HTTPS/);
  });
  it("supports explicit recovery in the same session and never leaks host errors", async () => {
    const session = createServerSetupSession({
      current: model,
      preview: (review) => ({ review }),
      apply: () => {
        throw new Error("secret-owner-password");
      },
      recover: () => ({ committed: true }),
    });
    const checked = await session.preview(model());
    await expect(session.apply(checked.confirmation)).rejects.toThrow(
      "RECOVERY_MAY_BE_REQUIRED",
    );
    expect(await session.recover()).toEqual({
      phase: "complete",
      awaitingCredentials: false,
    });
  });
  it("CUI initial setup collects secrets through hidden IO only and can cancel before mutation", async () => {
    const tls = ingressTlsFixture();
    try {
      const ask = vi
        .fn()
        .mockResolvedValueOnce("5")
        .mockResolvedValueOnce("Owner")
        .mockResolvedValueOnce("")
        .mockResolvedValueOnce("owner")
        .mockResolvedValueOnce("ubuntu")
        .mockResolvedValueOnce("cert.pem")
        .mockResolvedValueOnce("key.pem")
        .mockResolvedValueOnce("CANCEL");
      const askSecret = vi.fn().mockResolvedValue("long-not-common-passphrase"),
        print = vi.fn(),
        apply = vi.fn();
      expect(
        await runServerInitialCui(
          {
            scope: "initial-prepared-host",
            current: model,
            preview: (candidate) => ({ candidate }),
            apply,
          },
          {
            ask,
            askSecret,
            print,
            readFile: vi
              .fn()
              .mockResolvedValueOnce(tls.certificate.toString())
              .mockResolvedValueOnce(tls.key.toString()),
          },
        ),
      ).toEqual({ applied: false });
      expect(askSecret).toHaveBeenCalledTimes(2);
      expect(apply).not.toHaveBeenCalled();
      expect(JSON.stringify(print.mock.calls)).not.toContain(
        "long-not-common-passphrase",
      );
    } finally {
      tls.cleanup();
    }
  });
  it("actual owner provisioning records recoverable identity, migrates and refuses an owner reset", async () => {
    const f = await fixture(),
      databasePath = join(f.root, "owner.sqlite3"),
      review = model(),
      id = "b".repeat(48);
    const candidate = {
      ...review,
      runtime: { ...review.runtime, databasePath },
    };
    const request = () => ({
      databasePath,
      id,
      review: candidate,
      owner: {
        displayName: "Initial Owner",
        loginName: "owner",
        password: "long-not-common-passphrase",
      },
      pepper: Buffer.alloc(32, 1).toString("base64"),
    });
    await createSetupOwner(request(), { databasePath });
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(db.prepare("SELECT id FROM server_setup_bootstrap").get()).toEqual(
        { id },
      );
      expect(
        db
          .prepare(
            "SELECT actor_id FROM audit_logs WHERE action='user.created'",
          )
          .get(),
      ).toEqual({ actor_id: `server-setup:${id}` });
      const credential = db
        .prepare("SELECT password_hash FROM local_credentials")
        .get();
      expect(JSON.stringify(credential)).not.toContain(
        "long-not-common-passphrase",
      );
    } finally {
      db.close();
    }
    await expect(createSetupOwner(request(), { databasePath })).rejects.toThrow(
      "owner already exists",
    );
    expect((await lstat(databasePath)).isFile()).toBe(true);
  });
});

it("CUI selects a LAN interface and keeps automatic credentials out of its review", async () => {
  const answers = [
    "1", // network category
    "5",
    "lan",
    "7",
    "1", // listener and interface
    "6",
    "automatic",
    "9",
    "true", // accept the local ACME authority's terms
    "",
    "5", // return and review
    "Owner",
    "",
    "owner",
    "ubuntu",
    "CANCEL",
  ];
  const readFile = vi.fn(),
    apply = vi.fn(),
    print = vi.fn();
  const ask = vi.fn(() => Promise.resolve(answers.shift() ?? ""));
  expect(
    await runServerInitialCui(
      {
        scope: "initial-prepared-host",
        current: model,
        preview: (candidate) => ({ candidate }),
        apply,
      },
      {
        interfaces: {
          eth0: [
            {
              address: "192.168.1.50",
              netmask: "255.255.255.0",
              family: "IPv4",
              mac: "00:00:00:00:00:00",
              internal: false,
              cidr: "192.168.1.50/24",
            },
          ],
        },
        ask,
        askSecret: () => Promise.resolve("long-not-common-passphrase"),
        print,
        readFile,
      },
    ),
  ).toEqual({ applied: false });
  expect(apply).not.toHaveBeenCalled();
  expect(readFile).not.toHaveBeenCalled();
  expect(JSON.stringify(print.mock.calls)).toContain("https://192-168-1-50.");
  expect(JSON.stringify(print.mock.calls)).not.toContain(
    "long-not-common-passphrase",
  );
});

describe("installation ingress management records", () => {
  it.each(["custom", "automatic"])(
    "recovers the exact %s pair after partial initial publication",
    async (provider) => {
      const f = await fixture("initial", true, true);
      const candidate =
        provider === "custom"
          ? model()
          : patchServerSetupReview(
              model(),
              {
                "ingress.accessScope": "lan",
                "ingress.tlsProvider": "automatic",
                "ingress.listenAddress": "192.168.5.4",
                "ingress.allowedNetworks": ["192.168.5.0/24"],
                "ingress.lanHttps.provider.provider": "akebi-keyless",
              },
              "initial",
            );
      const { ingress } = candidate.deployment;
      const before = await f.store.snapshot(candidate);
      const pair = installationIngressFiles("initial", ingress, before);
      assert(pair.ingressManagement);
      expect(
        decodeIngressManagementRecord(pair.ingressManagement).configSha256,
      ).toBe(createHash("sha256").update(pair.nginx).digest("hex"));
      expect(pair.ingressManagement).toBe(
        encodeIngressManagementRecord(ingress),
      );
      const after = {
        ...before,
        environment: serverSetupEnvironmentFile("initial", "", candidate, 1000),
        ...pair,
      };
      assert(ingress?.mode === "standalone");
      const published: InstallationFiles = {
        ...after,
        lanConfig: ingress.lanHttps
          ? JSON.stringify({
              ...ingress.lanHttps,
              role: "client",
              stateDirectory: "/var/lib/latex-renderer-lan",
              invitationFile: "/var/lib/latex-renderer-lan/invitation.json",
              allowedNetworks: ingress.allowedNetworks,
            }) + "\n"
          : null,
      };
      vi.mocked(f.host.files).mockReturnValue(published);
      const envelope = await reviewInstallation(f.store, f.host, candidate);
      const write = f.store.write.bind(f.store);
      const interrupted = vi
        .spyOn(f.store, "write")
        .mockImplementation(async (slot, value, check) => {
          if (slot.path === f.store.slot("ingressManagement").path)
            throw new Error("interrupted");
          await write(slot, value, check);
        });
      await expect(
        applyInstallation(f.store, f.host, envelope, {}),
      ).rejects.toThrow("RECOVERY_REQUIRED");
      interrupted.mockRestore();
      expect(await f.store.snapshot(candidate)).toMatchObject({
        nginx: pair.nginx,
        ingressManagement: null,
      });
      expect((await f.store.journal())?.after).toEqual(published);
      await recoverInstallation(f.store, f.host);
      expect(await f.store.snapshot(candidate)).toEqual(published);
      expect(installationIngressFiles("ingress", ingress, published)).toEqual(
        pair,
      );
    },
  );

  it("refreshes only a proven baseline and restores the prior pair on interrupted reconfiguration", async () => {
    const f = await fixture("initial", true, true);
    const candidate = model();
    const empty = await f.store.snapshot(candidate);
    const initial = installationIngressFiles(
      "initial",
      candidate.deployment.ingress,
      empty,
    );
    const before = {
      ...empty,
      ...initial,
      environment: serverSetupEnvironmentFile("initial", "", candidate, 1000),
    };
    const nextEnv = before.environment.replaceAll(
      "https://localhost",
      "https://localhost:8443",
    );
    const next = importServerSetupReview(nextEnv).deployment.ingress;
    const refreshed = installationIngressFiles("ingress", next, before);
    expect(refreshed.ingressManagement).toBe(
      encodeIngressManagementRecord(next),
    );
    expect(refreshed.ingressManagement).not.toBe(initial.ingressManagement);
    assert(initial.ingressManagement);
    const disabledId = "a".repeat(64);
    const disabled = disableIngressRecord(
      initial.ingressManagement,
      disabledId,
    );
    for (const nginx of [initial.nginx, "# manually edited"]) {
      const repaired = installationIngressFiles("ingress", next, {
        ...before,
        nginx,
        ingressManagement: disabled,
      });
      expect(repaired.ingressManagement).toBe(
        disableIngressRecord(encodeIngressManagementRecord(next), disabledId),
      );
    }
    for (const change of [
      { ingressManagement: null },
      { ingressManagement: "{}" },
      { nginx: before.nginx + "# manual\n" },
      { environment: nextEnv },
    ])
      expect(
        installationIngressFiles("ingress", next, { ...before, ...change })
          .ingressManagement,
      ).toBeNull();
    expect(
      installationIngressFiles("initial", next, {
        ...empty,
        nginx: before.nginx,
      }).ingressManagement,
    ).toBeNull();
    const after = { ...before, ...refreshed, environment: nextEnv };
    await f.store.replace(before);
    f.setOwner("ours");
    await f.store.saveJournal({
      format: 1,
      kind: "ingress",
      id: "a".repeat(48),
      phase: "owner-ready",
      units: [],
      before,
      after,
    });
    await f.store.replace({ nginx: after.nginx, environment: nextEnv });
    await expect(recoverInstallation(f.store, f.host)).resolves.toMatchObject({
      rolledBack: true,
    });
    expect(await f.store.snapshot(candidate)).toEqual(before);
  });

  it("resumes an older pending journal without adding a record and excludes non-standalone snapshots", async () => {
    const f = await fixture("initial", true, true);
    const candidate = model();
    const before = await f.store.snapshot(candidate);
    delete before.ingressManagement;
    const after = {
      ...before,
      environment: serverSetupEnvironmentFile("initial", "", candidate, 1000),
      ...installationIngressFiles(
        "initial",
        candidate.deployment.ingress,
        before,
      ),
    };
    expect(after).not.toHaveProperty("ingressManagement");
    await f.store.saveJournal({
      format: 1,
      kind: "initial",
      id: "a".repeat(48),
      phase: "pending",
      units: [],
      before,
      after,
    });
    f.host.files = (review, _credentials, snapshot) => ({
      ...snapshot,
      environment: after.environment,
      ...installationIngressFiles(
        "initial",
        review.deployment.ingress,
        snapshot,
      ),
    });
    const envelope = await reviewInstallation(f.store, f.host, candidate);
    await applyInstallation(f.store, f.host, envelope, {});
    expect(await f.store.snapshot(candidate)).toEqual({
      ...after,
      ingressManagement: null,
    });
    const external = await f.store.snapshot({
      ...candidate,
      deployment: {
        ...candidate.deployment,
        ingress: {
          format: 1,
          mode: "cloudflare",
          accessScope: "internet",
          publicOrigin: "https://example.test",
          tlsProvider: "cloudflare",
        },
      },
    });
    expect(external).not.toHaveProperty("nginx");
    expect(external).not.toHaveProperty("ingressManagement");
  });
});
