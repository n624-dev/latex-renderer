import { managedStable } from "./fixtures/managed-version.js";
import {
  readExpectedUpdater,
  requireTargetUpdater,
  updateOutcome,
  type UpdaterStatus,
} from "../deploy/scripts/updater-status.mjs";
import { managedRelease } from "../deploy/scripts/release-build-policy.mjs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { EventEmitter } from "node:events";
import { backupReaderArgs } from "../deploy/scripts/updater-slot-entry.mjs";
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { chmodSync, existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { applyPreparationExitCode } from "../deploy/scripts/privileged-process-output.mjs";
import * as progressState from "../deploy/scripts/update-manager-state.mjs";
import {
  compareReleaseVersions,
  validReleaseVersion,
} from "../deploy/scripts/release-version.mjs";

const helper = readFileSync("deploy/scripts/update-manager-helper.mjs", "utf8");
const controller = readFileSync("deploy/scripts/update-manager.mjs", "utf8");
const applyHelper = helper.slice(
  helper.indexOf("class ApplyPreparationError"),
  helper.indexOf("async function initializePublishedHostImagePolicy"),
);
const deploymentStages = [
  helper.slice(
    helper.indexOf("async function prepareDeploymentTrees"),
    helper.indexOf("async function createRootStage"),
  ),
  helper
    .slice(
      helper.indexOf("export async function deploySealedAssembly"),
      helper.indexOf("async function installedRelease"),
    )
    .replace("export ", ""),
].join("\n");
const rollbackEntry = helper.slice(
  helper.indexOf("async function rollback(request)"),
  helper.indexOf("async function rollbackPublishedRelease"),
);
const rollbackHelper = helper.slice(
  helper.indexOf("async function rollback(request)"),
  helper.indexOf("async function scheduleManagerRestart"),
);
const helperEntry = helper.slice(
  helper.indexOf("if (\n  isMainModule(import.meta.url)"),
);
const applyController = controller.slice(
  controller.indexOf("const fullRecoveryRequired"),
  controller.indexOf("async function setPolicy"),
);
const privilegedController = controller.slice(
  controller.indexOf("async function runPrivileged"),
  controller.indexOf("function operationView"),
);
const operationController = [
  controller.slice(
    controller.indexOf("async function restorePolicy("),
    controller.indexOf("async function refreshPolicy("),
  ),
  controller.slice(
    controller.indexOf("function operationView"),
    controller.indexOf("function persistenceError"),
  ),
  controller.slice(
    controller.indexOf("async function startOperation"),
    controller.indexOf("function httpError"),
  ),
].join("\n");

// Each helper step up to the staging copy runs before the host is changed.
const preparationFailures = [
  ["lock-protocol", "Update helper requires lock protocol 2"],
  ["lock", "Host mutation lock is busy"],
  ["installation", "Recover installation before changing releases"],
  ["installed-release", "Installed release changed before helper acquired"],
  ["expected-release", "Invalid release identifier"],
  ["version", "Apply version is required"],
  ["root-stage", "ENOSPC creating root stage"],
  ["source", "Release verification failed"],
  ["update-path", "Update path is not supported"],
  ["build", "Build failed"],
  ["sealed-assembly", "Assembly is not sealed"],
  ["trusted-build", "Assembly lacks a build receipt"],
  ["deployment-identity", "Deployment account is unavailable"],
  ["staging-copy", "ENOSPC copying deployment tree"],
] as const;
type FailurePoint =
  | (typeof preparationFailures)[number][0]
  | "backup-restart"
  | "manager-restart"
  | "deployment"
  | "rollback-backup"
  | "rollback-deployment"
  | "recovery-check"
  | "recovery-review"
  | "rollback-schema"
  | "late-installation"
  | "rollback-installation"
  | "automatic-rollback";

function fixture({
  lockBusyMs = 0,
  controllerEnvironment = {},
  guarded = undefined as
    | { source: string; status: UpdaterStatus; pendingAtHelper: boolean }
    | undefined,
  failAt = undefined as FailurePoint | undefined,
  failTimes = Infinity,
  restricted = undefined as
    { mode: string; database: string; backup: () => void } | undefined,
  previousHasReceipt = true,
  rollbackCompatible = true,
  recording = true,
  reviewPending = false,
} = {}) {
  // The helper's step file, shared by both processes on a real host.
  let stepFile: string | undefined;
  const stepFiles = {
    writeFileSync: (_path: string, contents: string) => {
      if (!recording) throw new Error("Step file is unavailable");
      stepFile = contents;
    },
    appendFileSync: (_path: string, contents: string) => {
      stepFile = (stepFile ?? "") + contents;
    },
    rmSync: () => {
      stepFile = undefined;
    },
  };
  // Stands in for progress_step in the deployment driver.
  const driverSteps = (...ids: string[]) => {
    if (stepFile !== undefined)
      for (const id of ids)
        stepFile += `${id} ${new Date().toISOString().replace(/\.\d+Z$/, "Z")}\n`;
  };
  let remainingFailures = failTimes;
  const fails = (point: FailurePoint) =>
    failAt === point && remainingFailures-- > 0;
  const failIf = (point: FailurePoint, message: string) => {
    if (fails(point)) throw new Error(message);
  };
  const releaseRoot = "/releases";
  const version = guarded ? "1.7.4" : "1.7.3";
  const before = { version, releaseId: `v${version}-aaaaaaaaaaaa` };
  const release = { version: guarded ? managedStable : "1.7.4" };
  const after = {
    version: release.version,
    releaseId: `v${release.version}-bbbbbbbbbbbb`,
  };
  const checkTarget = (from: string, target: string, source?: string) =>
    requireTargetUpdater(
      from,
      target,
      source,
      guarded && (() => Promise.resolve(guarded.status)),
    );
  const verifier = vi.fn();
  const manifest = {
    commit: "b".repeat(40),
    packageManager: "pnpm@11.24.0",
    rollbackCompatible,
  };
  const prepared = {
    release,
    manifest,
    stage: `/staging/v${release.version}-abc123`,
    source: guarded?.source ?? "/source",
  };
  type StateChange =
    | Record<string, unknown>
    | ((state: {
        policy: { mode: string };
      }) => Promise<Record<string, unknown>>);
  const managerState = {
    current: {} as Record<string, unknown>,
    update: vi.fn(async (change: StateChange) => {
      Object.assign(
        managerState.current,
        typeof change === "function"
          ? await change({
              policy: { mode: "notify" },
              ...managerState.current,
            })
          : change,
      );
    }),
  };
  const operation = { mutationLock: { release: vi.fn() } };
  const helperLock = { fd: 17, release: vi.fn() };
  const createRootStage = vi.fn(() => {
    failIf("root-stage", "ENOSPC creating root stage");
    return "/root-stage";
  });
  const journal = new Map<string, string>();
  let background: Promise<void> = Promise.resolve();
  let installed = before;
  type HelperRequest = {
    verb: string;
    expectedReleaseId: string;
    lockProtocol?: number;
    version?: string | undefined;
  };
  let request: HelperRequest;
  const readRequest = vi.fn((): HelperRequest => {
    if (fails("lock-protocol")) return { ...request, lockProtocol: 1 };
    if (fails("version")) return { ...request, version: undefined };
    return request;
  });
  const withHostRecovery = vi.fn((action: () => void) => {
    failIf(
      "recovery-check",
      "Recovery waits for active backup/cleanup/export to finish",
    );
    failIf(
      "recovery-review",
      "RECOVERY_REVIEW_REQUIRED: Recovery could not restore units: latex-renderer-api.service",
    );
    return action();
  });
  const prepareHttpActivation = vi.fn();
  const readers: ReturnType<typeof spawn>[] = [];
  let simulatedReader: EventEmitter | undefined;
  const deployFromAssembly = vi.fn(() => {
    installed = after;
    driverSteps("preflight", "switch", "health");
    failIf("deployment", "Deployment check failed");
    if (failAt === "automatic-rollback" || failAt === "rollback-installation")
      throw new Error("Deployment check failed");
    driverSteps("finalize");
    return after.releaseId;
  });
  const backupRestart = vi.fn(() =>
    failIf("backup-restart", "Backup service did not restart"),
  );
  const runLogged = vi.fn((command: string, args: string[]) => {
    if (command === "/bin/sh") return deployFromAssembly();
    if (command === "/usr/bin/rsync" && fails("staging-copy"))
      throw Object.assign(new Error("ENOSPC copying deployment tree"), {
        code: "ENOSPC",
      });
    if (command === "/usr/bin/systemctl") {
      expect(args).toEqual(["restart", "latex-renderer-backup.service"]);
      if (restricted) {
        restricted.backup();
        expect(readers.at(-1)?.exitCode).toBeNull();
        for (const suffix of ["", "-wal", "-shm"]) {
          const info = statSync(restricted.database + suffix);
          expect([info.uid, info.gid, info.mode & 0o777]).toEqual([
            processUid,
            processGid,
            0o660,
          ]);
        }
      } else expect(simulatedReader).toBeDefined();
      backupRestart();
    }
  });
  const rollback = vi.fn((_request: unknown, onDeploymentStart: () => void) => {
    failIf(
      "rollback-schema",
      "Application schema does not permit rollback. Recover from the verified pre-upgrade database and storage point (docs/update-recovery.md).",
    );
    driverSteps("backup");
    failIf("automatic-rollback", "Backup service did not restart");
    failIf("rollback-backup", "Backup service did not restart");
    onDeploymentStart();
    driverSteps("preflight", "switch");
    failIf("rollback-deployment", "Rollback deployment failed");
    driverSteps("health", "finalize");
    installed = before;
  });
  const processUid = process.getuid?.(),
    processGid = process.getgid?.();
  const waitPrivilegedProcess = async () => {
    let stderr = "";
    const process = {
      argv: ["node", "helper"],
      stderr: {
        write: (chunk: string) => {
          stderr += chunk;
        },
      },
      exitCode: 0,
    };
    try {
      await runInNewContext(
        `(async () => { let helperMutationLock, recordStep = () => {}; ${applyHelper}\n${deploymentStages}\n${rollbackEntry}\n${helperEntry.replaceAll("import.meta.url", '"/helper"')} })()`,
        {
          ...progressState,
          ...stepFiles,
          applyPreparationExitCode,
          process,
          readRequest,
          lstat: (path: string) => {
            expect(path).toBe(
              "/var/lib/latex-renderer-update-recovery/operation.json",
            );
            if (reviewPending) return {};
            throw Object.assign(new Error("No journal"), { code: "ENOENT" });
          },
          rollbackPublishedRelease: rollback,
          withHostRecovery,
          withInheritedMutationLock: (_lock: unknown, action: () => void) =>
            action(),
          prepareHttpActivation,
          backupReaderArgs,
          setTimeout,
          clearTimeout,
          applicationDatabaseIdentity: () => ({
            uid: processUid,
            gid: processGid,
          }),
          spawn: (
            file: string,
            args: string[],
            options: Parameters<typeof spawn>[2],
          ) => {
            expect(options).toMatchObject({ uid: processUid, gid: processGid });
            if (!restricted) {
              simulatedReader = new EventEmitter();
              const stdout = new EventEmitter();
              queueMicrotask(() => stdout.emit("data", "1"));
              return Object.assign(simulatedReader, {
                stdout,
                kill: () => {
                  simulatedReader?.emit("close");
                  simulatedReader = undefined;
                },
              });
            }
            const child = spawn(
              file,
              [...args.slice(0, -1), restricted.database],
              options,
            );
            readers.push(child);
            return child;
          },
          runLogged,
          scheduleManagerRestart: () => {
            if (fails("manager-restart")) {
              process.exitCode = 75;
              stderr = "Host operation in progress.";
            }
          },
          mkdir: () => {},
          chmod: () => {},
          sealControlTree: () => {},
          assertSealedControlTree: () => {
            failIf("sealed-assembly", "Assembly is not sealed");
          },
          assertTrustedBuild: () => {
            failIf("trusted-build", "Assembly lacks a build receipt");
          },
          isMainModule: () => true,
          acquireInheritedMutationLock: () => {
            if (fails("lock"))
              throw Object.assign(new Error("Host mutation lock is busy"), {
                code: "MUTATION_LOCK_BUSY",
              });
            if (guarded?.pendingAtHelper) guarded.status.pending = true;
            return helperLock;
          },
          assertInstallationSettled: (
            _journal: undefined,
            { primaryFd }: { primaryFd: number },
          ) => {
            expect(primaryFd).toBe(helperLock.fd);
            const message = "Recover installation before changing releases";
            failIf("installation", message);
            if (createRootStage.mock.calls.length)
              failIf("late-installation", message);
            if (request.verb === "rollback-locked")
              failIf("rollback-installation", message);
          },
          validReleaseId: (id: string) => {
            failIf("expected-release", "Invalid release identifier");
            return id;
          },
          // Another change may replace the release between the controller's
          // request and the helper's check under the lock.
          requireTargetUpdater: checkTarget,
          hasPendingUpdaterActivation: () =>
            Boolean(guarded?.status.pending || guarded?.status.bootstrap),
          installedRelease: () =>
            fails("installed-release")
              ? { version: before.version, releaseId: "v1.7.3-cccccccccccc" }
              : installed,
          compareVersions: compareReleaseVersions,
          validReleaseVersion,
          readFile: (path: string) =>
            path === "/etc/latex-renderer/renderer.env"
              ? restricted
                ? `RENDERER_RUNTIME_MODE=${restricted.mode}\nHTTP_IDLE_ENABLED=true\nWORKER_IDLE_ENABLED=true`
                : ""
              : JSON.stringify({
                  version: guarded ? release.version : before.version,
                }),
          join,
          helperRoot: "/updater",
          createRootStage,
          prepareTrustedSource: () => {
            failIf("source", "Release verification failed");
            return prepared;
          },
          assertApplicationUpdatePath: () => {
            failIf("update-path", "Update path is not supported");
          },
          deploymentIdentity: ({ required = false } = {}) => {
            // The build asks for a required account first; the staging copy
            // reads the same account again after the build.
            if (!required)
              failIf(
                "deployment-identity",
                "Deployment account is unavailable",
              );
            return { uid: "101", gid: "102" };
          },
          buildBootstrapRelease: () => {
            failIf("build", "Build failed");
            return "/assembly";
          },
          writeOutput: () => {},
          rm: () => Promise.resolve(),
          redact: (text: string) => text,
        },
      );
      return { code: process.exitCode, stderr };
    } catch (error) {
      return { code: 1, stderr: String(error) };
    }
  };
  let elapsed = 0;
  const { deployPrepared, rollbackRelease, startOperation } = runInNewContext(
    `let activeOperation = null, recoveringOperation = null, lastOperationCompleted = 0;
${privilegedController}\n${applyController}\n${operationController}
({ deployPrepared, rollbackRelease, startOperation })`,
    {
      ...progressState,
      randomUUID: () => "a".repeat(32),
      progressFile: { save: () => Promise.resolve() },
      readFile: () =>
        stepFile === undefined
          ? Promise.reject(new Error("Missing step file"))
          : Promise.resolve(stepFile),
      applyPreparationExitCode,
      waitPrivilegedProcess,
      releaseRoot,
      requireRollbackVerifier: verifier,
      updaterStatus: () => guarded?.status,
      hasPendingUpdaterActivation: () => guarded?.status.pending,
      persistenceError: () => null,
      preflightPolicy: () => ({ id: "fixture" }),
      readOperation: (id: string) =>
        JSON.parse(journal.get(`/operations/${id}.json`) ?? "null") as unknown,
      updateOutcome,
      managerState,
      operationsRoot: "/operations",
      requireWritableState: () => {},
      requireActivationComplete: () => {},
      performance: { now: () => elapsed },
      delay: (ms: number) => {
        elapsed += ms;
      },
      acquireMutationLock: () => {
        if (elapsed < lockBusyMs)
          throw Object.assign(
            new Error(
              "Another application or TeX environment mutation is already running",
            ),
            {
              code: "MUTATION_LOCK_BUSY",
            },
          );
        return { release: () => Promise.resolve() };
      },
      cleanupOperationLogs: () => Promise.resolve(),
      markOperationUnconfirmed: (_operation: object, error: unknown) => {
        throw error;
      },
      UpdateManagerWriteError: class extends Error {},
      // Keep the operation journal as the bytes the controller would write.
      writeAtomic: (path: string, value: object) => {
        journal.set(path, JSON.stringify(value));
        return Promise.resolve();
      },
      activity: {
        track: (task: () => Promise<void>) => () => {
          background = task();
        },
      },
      rm: () => Promise.resolve(),
      join,
      resolve,
      process: { env: controllerEnvironment },
      privilegedHelper: "/helper",
      spawn: () => ({
        stdin: {
          on: () => {},
          end: (data: string) => {
            request = JSON.parse(data) as HelperRequest;
          },
        },
      }),
      installedRelease: () => installed,
      stagingRoot: "/staging",
      managedRelease,
      requireTargetUpdater: checkTarget,
      readExpectedUpdater: guarded ? readExpectedUpdater : () => ({}),
      appendLog: () => Promise.resolve(),
      redact: (text: string) => text,
      assertRollbackPublication: () => {
        if (!previousHasReceipt) throw new Error("Missing build receipt");
      },
    },
  ) as {
    deployPrepared: (
      operation: object,
      release: object,
      prepared: object,
    ) => Promise<object>;
    rollbackRelease: (operation: object) => Promise<void>;
    startOperation: (
      type: string,
      requestedVersion: string | null,
      task: (operation: object) => Promise<unknown>,
    ) => Promise<{ id: string }>;
  };
  return {
    stepFile: () => stepFile,
    deploy: () => deployPrepared(operation, release, prepared),
    // Runs the update as a recorded operation and returns its journal entry.
    operate: async (type: "apply" | "rollback" = "apply") => {
      const { id } = await startOperation(
        type,
        type === "apply" ? release.version : null,
        type === "apply"
          ? (started) => deployPrepared(started, release, prepared)
          : rollbackRelease,
      );
      await background;
      return JSON.parse(
        journal.get(join("/operations", `${id}.json`)) ?? "null",
      ) as {
        id: string;
        status: string;
        error: string | null;
        finishedAt?: string;
        progress: progressState.OperationProgress;
      };
    },
    installed: () => installed,
    rollbackRelease: () => rollbackRelease(operation),
    verifier,
    managerState,
    backupRestart,
    deployFromAssembly,
    withHostRecovery,
    prepareHttpActivation,
    helperLock,
    createRootStage,
    readers,
    runLogged,
    readRequest,
    rollback,
    before,
  };
}

it.each([0, 15_000, 60_000])(
  "passes only the remaining lock wait after %i ms to one deployment",
  async (lockBusyMs) => {
    const f = fixture({ lockBusyMs });
    const entry = await f.operate();
    expect(entry.status).toBe("succeeded");
    expect(f.backupRestart).toHaveBeenCalledOnce();
    expect(f.backupRestart).toHaveBeenCalledBefore(f.withHostRecovery);
    expect(f.withHostRecovery).toHaveBeenCalledOnce();
    expect(f.withHostRecovery).toHaveBeenCalledBefore(f.deployFromAssembly);
    expect(f.deployFromAssembly).toHaveBeenCalledOnce();
    expect(entry).not.toHaveProperty("lockWaitMs");
    expect(f.readRequest).toHaveBeenCalledTimes(2);
    expect(f.readRequest).toHaveReturnedWith(
      expect.objectContaining({
        verb: "apply-locked",
        lockWaitMs: 60_000 - lockBusyMs,
      }),
    );
    expect(f.readRequest).toHaveLastReturnedWith({
      verb: "schedule-manager-restart",
    });
  },
);

it("keeps the successful update and never repeats a restart helper that exits 75", async () => {
  const f = fixture({ failAt: "manager-restart" });
  expect(await f.operate()).toMatchObject({ status: "succeeded", error: null });
  expect(f.readRequest).toHaveBeenCalledTimes(2);
  expect(f.readRequest).toHaveLastReturnedWith({
    verb: "schedule-manager-restart",
  });
});

it.each([
  [{ UPDATE_REQUIRE_MCPB_SIGNER: "1" }, true],
  [{ MCPB_SIGNING_KEY_FILE: "/private/key" }, true],
  [{ MCPB_SIGNING_CERT_FILE: "/private/cert" }, true],
  [{}, false],
] as const)(
  "passes the signing requirement to the helper for %j",
  async (controllerEnvironment, required) => {
    const f = fixture({ controllerEnvironment });
    await f.deploy();
    expect(f.readRequest).toHaveReturnedWith(
      expect.objectContaining({
        requiresMcpbSigner: required,
      }),
    );
  },
);

it.each([
  [
    undefined,
    "succeeded",
    "check+ build+ backup+ preflight+ switch+ health+ finalize+",
  ],
  [
    "build",
    "failed",
    "check+ build! backup- preflight- switch- health- finalize-",
  ],
  [
    "backup-restart",
    "failed",
    "check+ build+ backup! preflight- switch- health- finalize-",
  ],
  [
    "deployment",
    "failed",
    "check+ build+ backup+ preflight+ switch+ health! finalize- restore+",
  ],
  [
    "automatic-rollback",
    "failed",
    "check+ build+ backup+ preflight+ switch+ health! finalize- restore!",
  ],
] as const)(
  "records the helper and deployment steps when %s fails",
  async (failAt, status, expected) => {
    const f = fixture({ failAt });
    const entry = await f.operate();
    expect(entry.status).toBe(status);
    const marks: Partial<Record<string, string>> = {
      succeeded: "+",
      failed: "!",
      "not-run": "-",
    };
    // Download and verification run before the code covered here.
    const steps = entry.progress.steps.filter(
      ({ id }) => !["download", "verify"].includes(id),
    );
    expect(
      steps
        .map((step) => step.id + (marks[step.status] ?? `(${step.status})`))
        .join(" "),
    ).toBe(expected);
    for (const step of steps.filter(({ startedAt }) => startedAt))
      expect(Date.parse(step.finishedAt ?? "")).toBeGreaterThanOrEqual(
        Date.parse(step.startedAt ?? ""),
      );
  },
);

it("reports only the last recorded step when the helper's steps cannot be written", async () => {
  const failed = await fixture({
    failAt: "deployment",
    recording: false,
  }).operate();
  expect(failed.status).toBe("failed");
  expect(
    failed.progress.steps.map(({ id, status }) => `${id}:${status}`),
  ).toEqual([
    "check:unconfirmed",
    ...[
      "download",
      "verify",
      "build",
      "backup",
      "preflight",
      "switch",
      "health",
      "finalize",
    ].map((id) => `${id}:not-run`),
    "restore:succeeded",
  ]);
  const applied = await fixture({ recording: false }).operate();
  expect(applied.status).toBe("succeeded");
  expect(
    applied.progress.steps.map(({ id, status }) => `${id}:${status}`),
  ).toEqual(["check:succeeded"]);
});

it("reports a build failure before deployment without requesting rollback", async () => {
  const f = fixture({ failAt: "build" });
  const result = f.deploy();
  await expect(result).rejects.toMatchObject({
    code: "UPDATE_PREPARATION_FAILED",
  });
  await expect(result).rejects.toThrow("Application update preparation failed");
  expect(f.readRequest).toHaveBeenCalledTimes(1);
  expect(f.deployFromAssembly).not.toHaveBeenCalled();
  expect(f.managerState.update).not.toHaveBeenCalled();
});

it("reports a failed staging copy before deployment without recovery guidance", async () => {
  const f = fixture({ failAt: "staging-copy", rollbackCompatible: false });
  const result = f.deploy();
  await expect(result).rejects.toMatchObject({
    code: "UPDATE_PREPARATION_FAILED",
  });
  await expect(result).rejects.toThrow(
    /Application update preparation failed: .*ENOSPC copying deployment tree/,
  );
  await expect(result).rejects.not.toThrow("Use the full recovery procedure");
  expect(f.runLogged.mock.calls.map(([command]) => command)).toEqual([
    "/usr/bin/rsync",
  ]);
  expect(f.deployFromAssembly).not.toHaveBeenCalled();
  expect(f.rollback).not.toHaveBeenCalled();
});

it.each([
  [true, true, true],
  [true, false, false],
  [false, true, false],
])(
  "records rollback availability for compatible schema %s and build receipt %s",
  async (rollbackCompatible, previousHasReceipt, available) => {
    const f = fixture({ rollbackCompatible, previousHasReceipt });
    await f.deploy();
    expect(f.managerState.update).toHaveBeenCalledWith(
      expect.objectContaining({
        previousReleaseId: f.before.releaseId,
        previousRollbackCompatible: available,
      }),
    );
  },
);

it("routes rollback to full recovery when saved state names a publication without a receipt", async () => {
  const f = fixture({ previousHasReceipt: false });
  f.managerState.current = {
    previousReleaseId: f.before.releaseId,
    previousRollbackCompatible: true,
  };
  await expect(f.rollbackRelease()).rejects.toThrow(
    "Use the full recovery procedure",
  );
  expect(f.readRequest).not.toHaveBeenCalled();
});

it.each([true, false])(
  "only requests rollback after deployment failure when the previous publication qualifies (receipt %s)",
  async (previousHasReceipt) => {
    const f = fixture({ failAt: "deployment", previousHasReceipt });
    await expect(f.deploy()).rejects.toThrow(
      previousHasReceipt
        ? "previous release was restored"
        : "Use the full recovery procedure",
    );
    expect(f.rollback).toHaveBeenCalledTimes(previousHasReceipt ? 1 : 0);
  },
);

it.each(preparationFailures)(
  "leaves the running release in place when the helper stops at %s before changing the host",
  async (failAt, detail) => {
    const f = fixture({ failAt });
    const result = f.deploy();
    await expect(result).rejects.toMatchObject({
      code: "UPDATE_PREPARATION_FAILED",
    });
    await expect(result).rejects.toThrow(
      new RegExp(
        `exited with code ${applyPreparationExitCode}: Application update preparation failed: .*${detail}`,
      ),
    );
    await expect(result).rejects.not.toThrow(/restored|recovery procedure/);
    // The apply request is the only helper request: no rollback follows it.
    expect(f.readRequest).toHaveBeenCalledTimes(1);
    expect(f.rollback).not.toHaveBeenCalled();
    expect(f.deployFromAssembly).not.toHaveBeenCalled();
    expect(f.runLogged).not.toHaveBeenCalledWith(
      "/usr/bin/systemctl",
      expect.anything(),
    );
    expect(f.managerState.update).not.toHaveBeenCalled();
    expect(f.installed()).toEqual(f.before);
  },
);

it.each([
  "lock",
  "installation",
  "late-installation",
  "installed-release",
  "backup-restart",
] as const)(
  "records an apply refused at %s as a failed preparation that a later attempt completes",
  async (failAt) => {
    const f = fixture({ failAt, failTimes: 1 });
    const refused = await f.operate();
    expect(refused).toMatchObject({
      status: "failed",
      error: expect.stringContaining(
        `exited with code ${applyPreparationExitCode}: Application update preparation failed: `,
      ) as string,
    });
    expect(refused).toHaveProperty("expectedUpdater", null);
    expect(refused.error).not.toMatch(/restored|recovery procedure/);
    expect(f.rollback).not.toHaveBeenCalled();
    expect(f.deployFromAssembly).not.toHaveBeenCalled();
    expect(refused.finishedAt).toBeTruthy();
    expect(f.withHostRecovery).not.toHaveBeenCalled();
    expect(f.prepareHttpActivation).not.toHaveBeenCalled();
    if (failAt === "installation") {
      expect(f.createRootStage).not.toHaveBeenCalled();
      expect(f.stepFile()).toBeUndefined();
    }
    if (failAt === "late-installation") {
      expect(f.createRootStage).toHaveBeenCalledTimes(1);
      expect(f.runLogged).not.toHaveBeenCalled();
    }
    expect(f.managerState.current).toMatchObject({ lastError: refused.error });
    expect(f.managerState.current).not.toHaveProperty("previousReleaseId");
    expect(f.installed()).toEqual(f.before);

    expect(await f.operate()).toMatchObject({
      status: "succeeded",
      error: null,
    });
    expect(f.deployFromAssembly).toHaveBeenCalledTimes(1);
    expect(f.rollback).not.toHaveBeenCalled();
    expect(f.managerState.current).toMatchObject({
      previousReleaseId: f.before.releaseId,
      lastError: null,
    });
  },
);

it.skipIf(process.platform !== "linux")(
  "admits persisted preparation failures to preflight and bootstrap after a release check",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "preparation-journal-"));
    try {
      await mkdir(join(root, "operations"));
      const reader = readFileSync(
        "deploy/scripts/prepare-legacy-upgrade.py",
        "utf8",
      ).replace("/var/lib/latex-renderer/update-manager", root);
      const check = async (
        entry: { id: string; error: string | null },
        expected: number,
      ) => {
        await writeFile(
          join(root, "operations", entry.id + ".json"),
          JSON.stringify(entry),
        );
        await writeFile(
          join(root, "state.json"),
          JSON.stringify({
            version: 1,
            policy: { channel: "stable", mode: "notify" },
            lastOperationId: entry.id,
            lastError: null,
          }),
        );
        // Preflight commits notify mode, then bootstrap reads the stopped controller's policy.
        for (const action of ["notify", "read"]) {
          const result = spawnSync(
            "/usr/bin/python3",
            ["-I", "-B", "-S", "-c", reader + "\nexec(STATE_PROGRAM)", action],
            { encoding: "utf8" },
          );
          expect(result.status, result.stderr).toBe(expected);
        }
      };
      const failed = await fixture({ failAt: "backup-restart" }).operate();
      expect(failed).toMatchObject({ status: "failed", expectedUpdater: null });
      if (!failed.error) throw new Error("Missing preparation error");
      await check(failed, 0);
      const legacy = {
        ...failed,
        expectedUpdater: {
          version: managedStable,
          commit: "b".repeat(40),
          slotId: "a".repeat(64),
        },
      };
      await check(legacy, 0);
      await check(
        { ...legacy, error: "Deployment failed. " + failed.error },
        75,
      );
      await check(
        { ...legacy, error: failed.error.replace("code 75", "code 1") },
        75,
      );
      // Releases through 1.8.0-rc.2 recorded a failed backup as a failed deployment.
      const earlier = (command: string, frames: string[], code = "1") => ({
        ...legacy,
        error:
          "Deployment failed and this release declares its migration non-rollback-compatible. " +
          "Application-only rollback is unavailable. Use the full recovery procedure. " +
          "Privileged Update Manager helper exited with code 1: file:///updater/deploy/scripts/update-manager-helper.mjs:336\n" +
          "    if (code !== 0) throw new Error(`${command} exited with code ${code}`);\n                          ^\n\n" +
          [`Error: ${command} exited with code ${code}`, ...frames].join(
            "\n    at ",
          ) +
          "\n\nNode.js v24.15.0",
      });
      const at =
        "(file:///updater/deploy/scripts/update-manager-helper.mjs:336:27)";
      const [run, tick, sealed, deploying, apply] = [
        `runLogged ${at}`,
        "process.processTicksAndRejections (node:internal/process/task_queues:104:5)",
        `async deploySealedAssembly ${at}`,
        `async deployFromAssembly ${at}`,
        `async apply ${at}`,
      ];
      for (const command of ["systemctl", "/usr/bin/systemctl"])
        for (const ticks of [[], [tick]]) {
          await check(earlier(command, [run, ...ticks, sealed, apply]), 0);
          await check(
            earlier(command, [run, ...ticks, deploying, sealed, apply]),
            75,
          );
        }
      await check(earlier("systemctl", [run, sealed, apply], "null"), 0);
      // They recorded the checks before deployment in the same way.
      const refused = (detail: string) => ({
        ...legacy,
        error: earlier("x", []).error.replace(
          /\nError: .*/,
          `\nError: ${detail}\n    at ${deploying}`,
        ),
      });
      for (const detail of [
        "Recovery waits for active backup/cleanup/export to finish",
        "RECOVERY_CAPACITY_BLOCKED: verified recovery point cannot fit its working peak",
        "Application update requires normal maintenance mode for its production render smoke; disable maintenance and drain active jobs first",
      ]) {
        await check(refused(detail), 0);
        await check(
          refused(
            "RECOVERY_REVIEW_REQUIRED: deployment failed\n    Error: " + detail,
          ),
          75,
        );
        await check(
          refused(detail + "\n    [cause]: RECOVERY_REVIEW_REQUIRED"),
          75,
        );
      }
      await check(refused("Recovery writers did not quiesce"), 75);
      await check(earlier("/bin/sh", [run, tick, sealed, apply]), 75);
      await check(
        {
          ...earlier("systemctl", [run, sealed, apply]),
          type: "rollback",
        } as typeof legacy,
        75,
      );
      // A refused rollback may name the recovery guide without needing recovery.
      for (const options of [
        { failAt: "rollback-schema" as const, compatible: true },
        { failAt: "rollback-backup" as const, compatible: true },
        { failAt: undefined, compatible: false },
        { failAt: undefined, compatible: true, previousHasReceipt: false },
        { failAt: undefined, compatible: undefined },
      ]) {
        const running = {
          version: managedStable,
          commit: "b".repeat(40),
          slotId: "a".repeat(64),
        };
        const f = fixture({
          failAt: options.failAt,
          previousHasReceipt: options.previousHasReceipt ?? true,
          guarded: {
            source: "/source",
            pendingAtHelper: false,
            status: {
              status: "ready",
              running,
              selectedSlotId: running.slotId,
              pending: false,
              candidateSlotId: null,
            },
          },
        });
        if (options.compatible !== undefined)
          f.managerState.current = {
            previousReleaseId: f.before.releaseId,
            previousRollbackCompatible: options.compatible,
          };
        const refused = await f.operate("rollback");
        expect(refused).toMatchObject({
          status: "failed",
          expectedUpdater: null,
        });
        await check({ ...refused, type: "rollback" } as typeof refused, 0);
        await check(
          {
            ...refused,
            error: "Deployment failed. Use the full recovery procedure.",
          },
          75,
        );
      }
      await check(
        await fixture({ failAt: "automatic-rollback" }).operate(),
        75,
      );
      const deployed = await fixture({ failAt: "deployment" }).operate();
      expect(deployed).toMatchObject({ status: "failed", expectedUpdater: {} });
      await check(deployed, 75);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform !== "linux").each(["compact", "classic"])(
  "keeps WAL access through backup failure and retry with %s HTTP and Worker activation",
  checkIdleBackup,
);

async function checkIdleBackup(mode: string) {
  const root = await mkdtemp(join(tmpdir(), "idle-backup-"));
  const database = join(root, "renderer.sqlite3");
  const mount = ["--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev"];
  const bind = spawnSync("bwrap", [...mount, "true"]).status === 0;
  const backup = () => {
    // Model the installed unit before it has a reader dependency.
    const probe = [
      process.execPath,
      "-e",
      `
      const db = new (require("node:sqlite").DatabaseSync)(process.argv[1], { readOnly: true });
      db.prepare("SELECT * FROM projects").all();
      db.close();
    `,
      database,
    ];
    if (bind) probe.unshift("bwrap", ...mount);
    else if (process.getuid?.() === 0)
      probe.unshift("setpriv", "--bounding-set=-dac_override,-dac_read_search");
    if (!bind) chmodSync(root, 0o550);
    try {
      const result = spawnSync(probe[0] ?? process.execPath, probe.slice(1), {
        encoding: "utf8",
        timeout: 5000,
      });
      if (result.status !== 0) throw new Error(result.stderr);
    } finally {
      if (!bind) chmodSync(root, 0o700);
    }
  };
  try {
    const db = new DatabaseSync(database);
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE projects(id INTEGER)");
    db.close();
    chmodSync(database, 0o660);
    expect(backup).toThrow(bind ? /errcode: 14,/ : /errcode: (14|1544),/);
    const f = fixture({
      restricted: { mode, database, backup },
      failAt: "backup-restart",
      failTimes: 1,
    });
    for (const status of ["failed", "succeeded"]) {
      for (const suffix of ["-wal", "-shm"])
        expect(existsSync(database + suffix)).toBe(false);
      const result = await f.operate();
      if (status === "failed") {
        expect(result.error).toContain("Backup service did not restart");
        expect(f.withHostRecovery).not.toHaveBeenCalled();
        expect(f.prepareHttpActivation).not.toHaveBeenCalled();
        expect(f.installed()).toEqual(f.before);
        expect(f.managerState.current).toMatchObject({
          lastError: result.error,
        });
      }
      expect(result.status).toBe(status);
      expect(f.rollback).not.toHaveBeenCalled();
      expect(f.readers.at(-1)?.signalCode).toBe("SIGKILL");
      const writer = new DatabaseSync(database);
      writer.exec("INSERT INTO projects VALUES (1)");
      writer.close();
    }
    expect(f.withHostRecovery).toHaveBeenCalledTimes(1);
    expect(f.prepareHttpActivation).toHaveBeenCalledTimes(1);
    expect(f.helperLock.release).toHaveBeenCalledTimes(2);
    expect(f.managerState.current).toMatchObject({
      lastError: null,
      previousReleaseId: f.before.releaseId,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("reports a refusing recovery check as a failed preparation that a later attempt completes", async () => {
  const f = fixture({
    failAt: "recovery-check",
    failTimes: 1,
    rollbackCompatible: false,
  });
  const refused = await f.operate();
  expect(refused).toMatchObject({ status: "failed", expectedUpdater: null });
  expect(refused.error).toMatch(
    /exited with code 75: Application update preparation failed: .*Recovery waits/,
  );
  expect(refused.error).not.toMatch(/recovery procedure/);
  expect(f.deployFromAssembly).not.toHaveBeenCalled();
  expect(f.installed()).toEqual(f.before);
  expect(await f.operate()).toMatchObject({ status: "succeeded" });
});

it("keeps asking for a review when recovery cannot restore services before deployment", async () => {
  const f = fixture({ failAt: "recovery-review" });
  const failed = await f.operate();
  expect(failed.error).toContain("requires operator review");
  expect(f.deployFromAssembly).not.toHaveBeenCalled();
  expect(f.rollback).not.toHaveBeenCalled();
});

it("still requests rollback when deployment fails after host changes began", async () => {
  const f = fixture({ failAt: "deployment" });
  const failed = await f.operate();
  expect(failed).toMatchObject({
    status: "failed",
    error: expect.stringContaining(
      "Deployment failed and the previous release was restored",
    ) as string,
  });
  expect(f.readRequest).toHaveBeenCalledTimes(2);
  expect(f.readRequest).toHaveLastReturnedWith(
    expect.objectContaining({
      verb: "rollback-locked",
      releaseId: f.before.releaseId,
    }),
  );
  expect(f.rollback).toHaveBeenCalledTimes(1);
  expect(f.installed()).toEqual(f.before);
  expect(f.managerState.current).not.toHaveProperty("previousReleaseId");
});

it.each([
  [
    "rollback-backup",
    null,
    /exited with code 75: Application rollback preparation failed: .*Backup service did not restart/,
  ],
  [
    "rollback-deployment",
    "running",
    /exited with code 1: .*Rollback deployment failed/,
  ],
] as const)(
  "keeps the Updater of a manual rollback failing at %s only once deployment began",
  async (failAt, expected, detail) => {
    const running = {
      version: managedStable,
      commit: "b".repeat(40),
      slotId: "a".repeat(64),
    };
    const status = {
      status: "ready",
      running,
      selectedSlotId: running.slotId,
      pending: false,
      candidateSlotId: null,
    } as UpdaterStatus;
    const f = fixture({
      failAt,
      failTimes: 1,
      guarded: { source: "/source", status, pendingAtHelper: false },
    });
    f.managerState.current = {
      previousReleaseId: f.before.releaseId,
      previousRollbackCompatible: true,
    };
    await expect(f.operate("rollback")).resolves.toMatchObject({
      status: "failed",
      error: expect.stringMatching(detail) as string,
      expectedUpdater: expected && running,
      progress: {
        steps: expect.arrayContaining([
          expect.objectContaining({
            id: expected ? "switch" : "backup",
            status: "failed",
          }),
          expect.objectContaining({ id: "health", status: "not-run" }),
        ]) as unknown,
      },
    });
    const steps = (marks: string[]) =>
      ["check", "backup", "preflight", "switch", "health", "finalize"].map(
        (id, index) =>
          expect.objectContaining({ id, status: marks[index] }) as unknown,
      );
    await expect(f.operate("rollback")).resolves.toMatchObject({
      status: "succeeded",
      expectedUpdater: running,
      progress: {
        fromVersion: f.before.version,
        toVersion: f.before.version,
        steps: steps(Array.from({ length: 6 }, () => "succeeded")),
      },
    });
  },
);

it("refuses a new journal at automatic rollback admission before touching the fallback", async () => {
  const f = fixture({ failAt: "rollback-installation" });
  const failed = await f.operate();
  expect(failed).toMatchObject({ status: "failed", expectedUpdater: {} });
  expect(failed.error).toMatch(
    /automatic rollback also failed: .*Application rollback preparation failed: .*Recover installation/,
  );
  expect(f.readRequest).toHaveBeenCalledTimes(2);
  expect(f.helperLock.release).toHaveBeenCalledTimes(2);
  expect(f.rollback).not.toHaveBeenCalled();
  expect(f.createRootStage).toHaveBeenCalledTimes(1);
  expect(f.installed()).not.toEqual(f.before);
});

it("retries explicit rollback after journal review without preparing the refused target", async () => {
  const running = {
    version: managedStable,
    commit: "b".repeat(40),
    slotId: "a".repeat(64),
  };
  const f = fixture({
    failAt: "rollback-installation",
    failTimes: 1,
    guarded: {
      source: "/source",
      status: {
        status: "ready",
        running,
        selectedSlotId: running.slotId,
        pending: false,
        candidateSlotId: null,
      },
      pendingAtHelper: false,
    },
  });
  f.managerState.current = {
    previousReleaseId: f.before.releaseId,
    previousRollbackCompatible: true,
  };
  const failed = await f.operate("rollback");
  expect(failed).toMatchObject({ status: "failed", expectedUpdater: null });
  expect(failed.error).toContain("Recover installation");
  expect(f.rollback).not.toHaveBeenCalled();
  expect(f.helperLock.release).toHaveBeenCalledTimes(1);
  expect(f.stepFile()).toBeUndefined();
  expect(await f.operate("rollback")).toMatchObject({ status: "succeeded" });
  expect(f.rollback).toHaveBeenCalledTimes(1);
});

function bootstrapFixture() {
  const entry = helper.slice(
    helper.indexOf("async function acquireRootControllerMutationLock()"),
    helper.indexOf("async function rollback(request)"),
  );
  const events: string[] = [];
  let conflict = "";
  let installed = { version: "1.7.3", releaseId: "legacy" };
  const noop = () => {};
  const run = runInNewContext(
    `let helperMutationLock; ${entry}; bootstrapPrivilegeSeparatedUpdater`,
    {
      process: { env: { LATEX_RENDERER_LEGACY_BOOTSTRAP: "1" } },
      helperRoot: "/source",
      join,
      validReleaseVersion,
      compareVersions: compareReleaseVersions,
      readFile: () => JSON.stringify({ version: "1.7.4" }),
      runCapture: () =>
        installed.releaseId === "legacy" ? "root" : "latex-renderer-update",
      installedRelease: () => installed,
      lockRootController: () => {
        events.push("lock");
        return { fd: 20, release: () => events.push("release") };
      },
      assertInstallationSettled: (
        _journal: undefined,
        held?: { primaryFd: number },
      ) => {
        if (conflict === "before") throw new Error("pending");
        if (!held) return;
        expect(held.primaryFd).toBe(20);
        events.push("inspect");
        if (conflict === "locked") throw new Error("pending");
      },
      acquireInheritedMutationLockForPath: () => {
        events.push("serial");
        return { release: () => events.push("close") };
      },
      createRootStage: () => {
        events.push("stage");
        if (conflict === "stage") throw new Error("interrupted");
        return "/stage";
      },
      fetchRelease: () => ({ version: "1.7.4", name: "fixture" }),
      downloadReleaseBundle: noop,
      verifyAndExtractTrustedBundle: () => ({
        source: "/verified",
        manifest: { minimumSourceVersion: "1.7.3", commit: "a".repeat(40) },
      }),
      bootstrapControlFiles: ["package.json"],
      fileDigest: () => "same",
      deploymentIdentity: noop,
      buildBootstrapRelease: () => "/assembly",
      prepareDeploymentTrees: noop,
      createUpdaterAccount: noop,
      installHostMutationPolicy: noop,
      runLogged: (file: string, args: string[]) => {
        expect(file).toBe("/usr/bin/systemctl");
        expect(args[1]).toBe("latex-renderer-update-manager.service");
        events.push(args[0] ?? "");
      },
      restartBackup: () => {
        events.push("backup");
        if (conflict === "backup") throw new Error("backup failed");
      },
      deployFromAssembly: (
        _assembly: string,
        _trees: unknown,
        releaseId: string,
        options: { ownsParentMutationLock: boolean },
      ) => {
        expect(options.ownsParentMutationLock).toBe(true);
        events.push("deploy");
        installed = { version: "1.7.4", releaseId };
      },
      writeOutput: noop,
      removeRootStage: () => events.push("remove"),
    },
  ) as (request: { version: string }) => Promise<void>;
  return {
    events,
    attempt: (failAt = "") => {
      conflict = failAt;
      return run({ version: "1.7.4" });
    },
  };
}

it("checks the root controller lock before creating the helper lock or bootstrap stage", async () => {
  const { events, attempt } = bootstrapFixture();
  await expect(attempt("before")).rejects.toThrow("pending");
  expect(events).toEqual([]);
  await expect(attempt("locked")).rejects.toThrow("pending");
  expect(events.splice(0)).toEqual(["lock", "inspect", "release"]);
  await expect(attempt("stage")).rejects.toThrow("interrupted");
  expect(events).toEqual([
    "lock",
    "inspect",
    "serial",
    "stage",
    "close",
    "release",
  ]);
});

it("backs up once under the legacy updater locks and restarts the old manager on backup failure", async () => {
  const { events, attempt } = bootstrapFixture();
  const before = ["lock", "inspect", "serial", "stage", "stop", "backup"];
  const after = ["remove", "close", "release"];
  await expect(attempt("backup")).rejects.toThrow("backup failed");
  expect(events.splice(0)).toEqual([...before, "start", ...after]);
  await attempt();
  expect(events).toEqual([...before, "deploy", ...after]);
});

it("leaves active helper stages for periodic collection on a late conflict", async () => {
  const rm = vi.fn();
  let pending = true;
  const inspect = vi.fn(() => {
    if (pending) throw new Error("pending reload");
  });
  const remove = runInNewContext(`${applyHelper}; removeRootStage`, {
    helperMutationLock: { fd: 17 },
    assertInstallationSettled: inspect,
    rm,
  }) as (path: string, lock?: { fd: number }) => Promise<void>;
  await remove("/stage");
  await remove("/bootstrap", { fd: 21 });
  expect(inspect).toHaveBeenNthCalledWith(1, undefined, { primaryFd: 17 });
  expect(inspect).toHaveBeenNthCalledWith(2, undefined, { primaryFd: 21 });
  expect(rm).not.toHaveBeenCalled();
  pending = false;
  await remove("/stage");
  expect(rm).toHaveBeenCalledWith("/stage", { recursive: true, force: true });
});

it("keeps the target and recovery guidance when an automatic rollback cannot begin", async () => {
  const f = fixture({ failAt: "automatic-rollback" });
  const result = await f.operate();
  expect(result).toMatchObject({ status: "failed", expectedUpdater: {} });
  expect(result.error).toMatch(
    /automatic rollback also failed: .*Application rollback preparation failed: .*Use the full recovery procedure\. Original failure: .*Deployment check failed/,
  );
  expect(f.rollback).toHaveBeenCalledTimes(1);
});

it.each([
  [
    "schema",
    "preparation failed: Application schema does not permit rollback",
    [],
  ],
  ["backup", /preparation failed: .*backup$/, ["backup"]],
  ["check", /preparation failed: .*check$/, ["backup", "check"]],
  ["deploy", /^deploy$/, ["backup", "check", "deploy"]],
  ["success", null, ["backup", "check", "deploy"]],
] as const)(
  "orders rollback backup, recovery checks and deployment for %s",
  async (failAt, message, expected) => {
    const events: string[] = [];
    let installed = "current";
    const step = (name: string) => () => {
      events.push(name);
      if (failAt === name) throw new Error(name);
    };
    const noop = () => {};
    const run = runInNewContext(`${applyHelper}\n${rollbackHelper}; rollback`, {
      installedRelease: () => ({ path: "/current", releaseId: installed }),
      readFile: () =>
        JSON.stringify({ rollbackCompatible: failAt !== "schema" }),
      join,
      releaseRoot: "/releases",
      deploymentDriver: "/driver",
      privilegedStagingRoot: "/staging",
      validReleaseId: (id: string) => id,
      directChild: join,
      assertSealedControlTree: noop,
      assertRollbackPublication: noop,
      assertTrustedBuild: noop,
      verifyPublishedRelease: noop,
      requireRollbackVerifier: noop,
      createRootStage: () => "/stage",
      helperMutationLock: { fd: 17 },
      assertInstallationSettled: noop,
      mkdir: noop,
      runLogged: noop,
      assertContainedSymlinks: noop,
      copyFile: noop,
      sealControlTree: noop,
      assembleBuildArtifacts: noop,
      recordTrustedBuild: noop,
      prepareDeploymentTrees: noop,
      writeOutput: noop,
      recordStep: noop,
      // A failed cleanup must not replace the original error.
      rm: (path: string) =>
        path === "/stage" && failAt !== "success"
          ? Promise.reject(new Error("cleanup"))
          : Promise.resolve(),
      restartBackup: step("backup"),
      deployFromAssembly: (
        _assembly: string,
        _trees: unknown,
        id: string,
        options: {
          applicationRollback: boolean;
          onDeploymentStart: () => void;
        },
      ) => {
        expect(options.applicationRollback).toBe(true);
        step("check")();
        options.onDeploymentStart();
        step("deploy")();
        installed = id;
      },
    }) as (request: { releaseId: string }) => Promise<void>;
    const result = run({ releaseId: "previous" });
    if (message === null) await expect(result).resolves.toBeUndefined();
    else await expect(result).rejects.toThrow(message);
    expect(events).toEqual(expected);
  },
);

it("rechecks first Apply under the helper lock and keeps the guarded Updater across compatible rollback", async () => {
  const source = await mkdtemp(join(tmpdir(), "guarded-apply-"));
  try {
    await writeFile(
      join(source, ".latex-renderer-updater.json"),
      JSON.stringify({
        schemaVersion: 1,
        version: managedStable,
        commit: "b".repeat(40),
      }),
    );
    const running = await readExpectedUpdater(source);
    const status = {
      status: "ready",
      running,
      selectedSlotId: running.slotId,
      pending: false,
      candidateSlotId: null,
    };
    const paused = fixture({
      guarded: { source, status: { ...status }, pendingAtHelper: true },
    });
    await expect(paused.deploy()).rejects.toThrow(
      "Finish Updater activation first",
    );
    expect(paused.deployFromAssembly).not.toHaveBeenCalled();
    expect(paused.installed()).toEqual(paused.before);

    const review = fixture({
      guarded: { source, status, pendingAtHelper: false },
      reviewPending: true,
    });
    Object.assign(review.managerState.current, {
      policy: { mode: "notify" },
      policyReason: "preflight",
      policyPreflightId: "fixture",
    });
    const success = await review.operate();
    expect(review.managerState.current).toMatchObject({
      policy: { mode: "notify" },
      policyReason: "preflight",
      policyRestoreOperationId: success.id,
    });
    await review.rollbackRelease();
    expect(review.managerState.current).toMatchObject({
      policy: { mode: "notify" },
      policyReason: "rollback",
      policyRestoreOperationId: null,
    });

    const f = fixture({ guarded: { source, status, pendingAtHelper: false } });
    Object.assign(f.managerState.current, {
      policy: { mode: "notify" },
      policyReason: "preflight",
      policyPreflightId: "fixture",
    });
    await expect(f.operate()).resolves.toMatchObject({
      status: "succeeded",
      expectedUpdater: running,
    });
    expect(f.managerState.current).toMatchObject({
      policy: { mode: "automatic" },
      policyReason: null,
      policyRestoreOperationId: null,
      policyEvents: [
        { cause: "restore", oldMode: "notify", newMode: "automatic" },
      ],
    });
    expect(f.installed().version).toBe(managedStable);
    f.verifier.mockRejectedValueOnce(new Error("Restore the legacy verifier"));
    await expect(f.operate("rollback")).resolves.toMatchObject({
      status: "failed",
      error: expect.stringContaining("Restore the legacy verifier") as string,
      expectedUpdater: null,
    });
    expect(f.verifier).toHaveBeenCalledWith(
      join("/releases", f.before.releaseId),
      "/staging",
    );
    expect(f.rollback).not.toHaveBeenCalled();
    expect(f.installed().version).toBe(managedStable);
    await f.rollbackRelease();
    expect(f.managerState.current).toMatchObject({
      policyReason: "rollback",
      policyRestoreOperationId: null,
      policyEvents: [
        { cause: "restore" },
        { oldMode: "automatic", newMode: "notify", cause: "rollback" },
      ],
    });
    expect(f.installed()).toEqual(f.before);
    expect(f.managerState.current.policy).toMatchObject({ mode: "notify" });
    expect(f.readRequest).toHaveLastReturnedWith(
      expect.objectContaining({ verb: "rollback-locked", lockProtocol: 2 }),
    );
  } finally {
    await rm(source, { recursive: true, force: true });
  }
});
