import { constants, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import {
  settleProgress,
  storedProgress,
} from "../deploy/scripts/update-manager-state.mjs";
import { expect, it } from "vitest";
import { parseEnv } from "node:util";
import * as policy from "../deploy/scripts/image-update-policy.mjs";
import { baseRepository } from "../deploy/scripts/ghcr-base-publication.mjs";
import {
  affectedImageWarning,
  decideReplacement,
} from "../deploy/scripts/security-advisories.mjs";
import { hasTrustedRuntimeBuildProof } from "../deploy/scripts/runtime-image-identity.mjs";
import {
  activationJournalRecord,
  restoreActivationJournalRecord,
  serializeManagerRecord,
} from "../deploy/scripts/manager-demand.mjs";
import {
  imageManagerSource as source,
  workerBuildDeclarations,
} from "./helpers/image-manager-vm.js";

const storage = readFileSync("deploy/scripts/durable-storage.mjs", "utf8");
const functions = [
  "emptyState",
  "loadState",
  "restoreImageUpdateState",
  "persistState",
  "writeAtomic",
  "syncPath",
  "syncDirectory",
  "syncParent",
  "clearActivationJournal",
  "serializeMutation",
  "operationView",
  "operationMetaPath",
  "saveOperation",
  "loadOperation",
  "requireImageReference",
  "rendererImageFromEnv",
  "rendererEnvWithImage",
  "readActivationJournal",
  "recoverPendingActivation",
  "recoverInterruptedOperation",
  "finishOperationFailed",
  "readInventorySnapshot",
  "writeInventory",
  "restoreInventory",
  "verifyRendererConsumers",
  "restoreInterruptedActivation",
  "stopInitialRuntimeConsumers",
  "restoreActivation",
  "activateAndPersistState",
  "recordedBase",
  "unresolvedAdvisoryApplicability",
  "nextSecurityRetry",
  "replacementCheckpoint",
  "retainRetiredBases",
  "recordSecurityDecision",
  "securityIdentity",
  "activateRuntimeState",
  "activationCommitted",
  "httpError",
  "setCountryOverride",
]
  .map((name) => {
    const declaration =
      name === "emptyState"
        ? /const emptyState = [\s\S]*?\n\}\);/.exec(source)?.[0]
        : new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`).exec(
            source + storage,
          )?.[0];
    if (!declaration) throw new Error(`Missing Manager declaration ${name}`);
    return declaration;
  })
  .join("\n");

const rendererEnv = "etc/renderer.env";
const statePath = "manager/state.json";
const activationJournalPath = "manager/activation-journal.json";
const operationsRoot = "manager/operations";
const environmentRoot = "inventory";
const previous = `sha256:${"1".repeat(64)}`;
const candidate = `sha256:${"2".repeat(64)}`;
const operationId = "imgop_recovery_test";
const operationPath = join(operationsRoot, `${operationId}.json`);
const op = { id: operationId, type: "apply", status: "running" };
const previousState = {
  current: { runtimeImageId: previous },
  desired: { languages: ["collection-langenglish"] },
  lastOperationId: operationId,
  lastApplyError: null,
};
const nextState = {
  ...previousState,
  current: { runtimeImageId: candidate },
  desired: { languages: ["collection-langjapanese"] },
};
const inventoryPath = join(environmentRoot, "packages.txt");
const enginesPath = join(environmentRoot, "engines.json");
const placeholder = `sha256:${"0".repeat(64)}`;
const env = (image: string, setting = "original") =>
  `RENDERER_IMAGE=${image}\nKEEP_SETTING=${setting}\n`;
const inventory = (image: string) => ({ packages: image, fonts: image });
const restored =
  "Image activation was interrupted; the previous Runtime was restored";
const restarted = "Image manager restarted while this operation was running";

type State = Omit<typeof previousState, "lastApplyError"> & {
  lastApplyError: string | null;
};
type InitialState = Omit<typeof previousState, "current"> & {
  current: State["current"] | null;
};
type Manager = {
  activate(confirm?: () => void): Promise<void>;
  recover(): Promise<void>;
  fail(error: unknown): Promise<void>;
  setCountryOverride(country: string): Promise<void>;
  readonly quiescing: boolean;
  readonly state: State;
};
type Fault = { at: string; mode: "cut" | "error" };

function fixture(
  initialState: InitialState = previousState,
  initialImage = previous,
) {
  // File sync makes bytes durable. Directory sync commits the names in that
  // directory. A process restart sees pending changes, while power loss can
  // discard them. Keep renderer.env and the journal in different directories.
  type File = { contents: string; synced?: string };
  const visible = new Map<string, File>();
  const durable = new Map<string, string>();
  const dirty = new Map<string, string>();
  const trace: string[] = [];
  function seed(path: string, contents: string) {
    visible.set(path, { contents, synced: contents });
    durable.set(path, contents);
  }
  seed(statePath, JSON.stringify(initialState));
  seed(operationPath, JSON.stringify(op));
  seed(rendererEnv, env(initialImage));
  seed(inventoryPath, initialImage);
  let live = initialImage;
  let restartBlocked = false;
  const contents = (path: string) => visible.get(path)?.contents;
  function read(path: string) {
    const value = contents(path);
    if (value === undefined)
      throw Object.assign(new Error(path), { code: "ENOENT" });
    return value;
  }

  function manager(...faults: Fault[]) {
    let interruption: Error | undefined;
    const alive = () => {
      if (interruption) throw interruption;
    };
    const boundary = (at: string, change: () => void) => {
      alive();
      const fault = faults[0];
      if (fault?.at === at && fault.mode === "error") {
        faults.shift();
        throw Object.assign(new Error(`Injected ${at} EIO`), { code: "EIO" });
      }
      change();
      trace.push(at);
      if (fault?.at === at) {
        interruption = new Error(`Power cut after ${at}`);
        throw interruption;
      }
    };
    return runInNewContext(
      `(async () => {
      ${workerBuildDeclarations}
      ${functions}
      const operations = new Map();
      let state = await loadState();
      let activeOperationId = null;
      let lastOperationCompleted;
      let mutationGate = Promise.resolve();
      const journal = await readActivationJournal();
      let quiescing = false;
      let activationRecoveryPending = journal !== null;
      return {
        activate: (confirm) => activateAndPersistState({ ...op },
          JSON.parse(JSON.stringify(previousState)), JSON.parse(JSON.stringify(nextState)),
          candidate, inventory(candidate), "Runtime apply", confirm),
        recover: () => journal ? restoreInterruptedActivation() : recoverInterruptedOperation(),
        fail: (error) => finishOperationFailed({ ...op }, error),
        setCountryOverride,
        get state() { return state; },
        get quiescing() { return quiescing || activationRecoveryPending; },
      };
    })()`,
      {
        startupRebuild: false,
        coldRestore: false,
        bootstrapInitialRuntime: false,
        imageRepository: baseRepository,
        baseRepository,
        decideReplacement,
        affectedImageWarning,
        createHash,
        hasTrustedRuntimeBuildProof,
        emptyRuntimeImage: placeholder,
        activationJournalRecord,
        restoreActivationJournalRecord,
        serializeManagerRecord,
        beginStep() {},
        settleProgress,
        storedProgress,
        progressFile: { load: () => undefined },
        readManagerRecord: (path: string) => JSON.parse(read(path)) as unknown,
        activationJournalPath,
        rendererEnv,
        statePath,
        operationsRoot,
        environmentRoot,
        previousState: initialState,
        nextState,
        op,
        candidate,
        inventory,
        dirname,
        join,
        Error,
        ...policy,
        parseEnv,
        constants,
        process: { pid: 123, env: {} },
        console: { log() {} },
        open(path: string, flags: string | number) {
          alive();
          if (typeof flags === "number" || flags === "r") {
            return {
              close() {},
              sync() {
                boundary(`${dirty.get(path) ?? path}:directory-sync`, () => {
                  for (const name of durable.keys())
                    if (dirname(name) === path) durable.delete(name);
                  for (const [name, file] of visible)
                    if (dirname(name) === path && file.synced !== undefined)
                      durable.set(name, file.synced);
                });
              },
            };
          }
          const target = path.split(".part-")[0];
          const file: File = { contents: "" };
          visible.set(path, file);
          return {
            chmod() {},
            close() {},
            writeFile(value: string) {
              boundary(`${target}:write`, () => {
                file.contents = value;
              });
            },
            sync() {
              boundary(`${target}:file-sync`, () => {
                file.synced = file.contents;
              });
            },
          };
        },
        rename(from: string, to: string) {
          boundary(`${to}:rename`, () => {
            const file = visible.get(from);
            if (!file) throw new Error(`Missing source for rename: ${from}`);
            visible.set(to, file);
            visible.delete(from);
            dirty.set(dirname(to), to);
          });
        },
        rm(path: string) {
          return Promise.resolve().then(() =>
            boundary(`${path}:unlink`, () => {
              if (visible.delete(path))
                dirty.set(dirname(path), `${path}:unlink`);
            }),
          );
        },
        readFile(path: string) {
          return Promise.resolve().then(() => {
            alive();
            if (path !== "/proc/1/environ") return read(path);
            trace.push(`verify ${live}`);
            return `RENDERER_IMAGE=${live}\0`;
          });
        },
        appendLog: () => Promise.resolve().then(alive),
        auditAffectedRuntime() {},
        dockerCapture(args: string[]) {
          trace.push(`inspect ${args[2]}`);
        },
        collectInventory: inventory,
        runtimeHttpConsumers: ["internal-api", "admin-api", "remote-mcp"],
        controlService(action: string, unit: string) {
          alive();
          trace.push(`${action} ${unit}`);
        },
        restartRendererConsumers() {
          alive();
          trace.push("restart consumers");
          if (!restartBlocked)
            live =
              read(rendererEnv)
                .split("\n")[0]
                ?.slice("RENDERER_IMAGE=".length) ?? "";
        },
        httpServiceStatus: () => ({ managed: true, state: "running" }),
        runCapture: () => "1",
        readWorkerHealth: () => ({ state: "available" }),
        acquireMutationLock: () => ({ release() {} }),
      },
    ) as Promise<Manager>;
  }

  return {
    manager,
    seed,
    contents,
    trace,
    operation: () => JSON.parse(read(operationPath)) as unknown,
    blockRestart(value: boolean) {
      restartBlocked = value;
    },
    powerLoss() {
      visible.clear();
      dirty.clear();
      for (const [path, value] of durable) seed(path, value);
    },
    expectConsistent(image: string, setting?: string) {
      expect(contents(rendererEnv)).toBe(env(image, setting));
      expect(contents(inventoryPath)).toBe(image);
      const { current, desired, lastOperationId } =
        image === previous ? previousState : nextState;
      expect(JSON.parse(read(statePath))).toMatchObject({
        current,
        desired,
        lastOperationId,
      });
      expect(live).toBe(image);
      expect(contents(activationJournalPath)).toBeUndefined();
    },
  };
}

const journalRemoval = `${activationJournalPath}:unlink`;
const removalSynced = `${journalRemoval}:directory-sync`;
const journalSynced = `${activationJournalPath}:directory-sync`;
const stateSynced = `${statePath}:directory-sync`;
const boundaries = [
  ...[activationJournalPath, rendererEnv, statePath].flatMap((path) =>
    ["write", "file-sync", "rename", "directory-sync"].map(
      (step) => `${path}:${step}`,
    ),
  ),
  journalRemoval,
  removalSynced,
];

it("clears prepared activation without renaming renderer.env when confirmation fails", async () => {
  const disk = fixture();
  const manager = await disk.manager();
  await expect(
    manager.activate(() => {
      expect(disk.trace).toContain(journalSynced);
      expect(disk.trace.at(-1)).toBe(`${rendererEnv}:file-sync`);
      throw new Error("Advisory publication head changed");
    }),
  ).rejects.toThrow("Advisory publication head changed");
  expect(disk.trace).not.toContain(`${rendererEnv}:rename`);
  expect(disk.trace).not.toContain("restart consumers");
  disk.powerLoss();
  disk.expectConsistent(previous);
});

it.each(boundaries)("recovers after a power cut at %s", async (at) => {
  const disk = fixture();
  await expect(
    (await disk.manager({ at, mode: "cut" })).activate(),
  ).rejects.toThrow();
  expect(disk.trace.at(-1)).toBe(at);
  disk.powerLoss();
  const pending = boundaries
    .slice(boundaries.indexOf(journalSynced), -1)
    .includes(at);
  const manager = await disk.manager();
  expect(manager.quiescing).toBe(pending);
  await manager.recover();
  expect(manager.quiescing).toBe(false);
  const committed = [stateSynced, journalRemoval, removalSynced].includes(at);
  const image = committed ? candidate : previous;
  disk.expectConsistent(image);
  const error = pending && !committed ? restored : restarted;
  expect(manager.state.lastApplyError).toBe(error);
  expect(disk.operation()).toMatchObject({ status: "failed", error });
  if (pending) {
    const remove = disk.trace.lastIndexOf(journalRemoval);
    const verify = disk.trace.lastIndexOf(`verify ${image}`);
    const persist = disk.trace.lastIndexOf(stateSynced);
    expect(verify).toBeGreaterThan(disk.trace.lastIndexOf("restart consumers"));
    expect(persist).toBeGreaterThan(verify);
    expect(remove).toBeGreaterThan(persist);
  }
});

it.each(boundaries)(
  "reports EIO at %s and leaves a recoverable Runtime",
  async (at) => {
    const disk = fixture();
    const manager = await disk.manager({ at, mode: "error" });
    const error = await manager.activate().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error).cause ?? error)).toContain(
      `Injected ${at} EIO`,
    );
    await manager.fail(error);
    expect(disk.operation()).toMatchObject({ status: "failed" });
    if (at.startsWith(journalRemoval)) {
      expect(manager.quiescing).toBe(true);
      await expect(manager.setCountryOverride("JP")).rejects.toMatchObject({
        code: "IMAGE_MANAGER_QUIESCING",
      });
      disk.powerLoss();
      await (await disk.manager()).recover();
      disk.expectConsistent(candidate);
    } else {
      expect(manager.quiescing).toBe(false);
      disk.powerLoss();
      disk.expectConsistent(previous);
    }
  },
);

it("keeps mutations blocked if a failed journal write cannot be cleaned up", async () => {
  const disk = fixture();
  const manager = await disk.manager(
    { at: journalSynced, mode: "error" },
    { at: journalRemoval, mode: "error" },
  );
  await expect(manager.activate()).rejects.toThrow("EIO");
  expect(disk.contents(activationJournalPath)).toBeDefined();
  expect(disk.contents(rendererEnv)).toBe(env(previous));
  await expect(manager.setCountryOverride("JP")).rejects.toMatchObject({
    code: "IMAGE_MANAGER_QUIESCING",
  });
});

it("makes an already-visible env rollback durable before clearing the journal", async () => {
  const disk = fixture();
  await expect(
    (await disk.manager({ at: `${statePath}:rename`, mode: "cut" })).activate(),
  ).rejects.toThrow("Power cut");
  disk.powerLoss();
  await expect(
    (
      await disk.manager({ at: `${rendererEnv}:rename`, mode: "cut" })
    ).recover(),
  ).rejects.toThrow("Power cut");
  expect(disk.contents(rendererEnv)).toBe(env(previous));
  await (await disk.manager()).recover();
  disk.powerLoss();
  disk.expectConsistent(previous);
});

it.each([previous, candidate])(
  "verifies live consumers before closing a replayed rollback (%s)",
  async (configured) => {
    const disk = fixture();
    await expect(
      (
        await disk.manager({ at: `${statePath}:directory-sync`, mode: "cut" })
      ).activate(),
    ).rejects.toThrow("Power cut");
    // A journal from before activation operation IDs has no commit marker.
    disk.seed(statePath, JSON.stringify(nextState));
    disk.seed(rendererEnv, env(configured, "updated"));
    disk.blockRestart(true);
    const manager = await disk.manager();
    await expect(manager.recover()).rejects.toThrow(
      "Runtime validation found different configuration",
    );
    expect(disk.trace).toContain(`inspect ${previous}`);
    expect(disk.contents(rendererEnv)).toBe(env(previous, "updated"));
    expect(disk.contents(activationJournalPath)).toBeDefined();
    expect(manager.state.current.runtimeImageId).toBe(candidate);
    expect(manager.quiescing).toBe(true);

    disk.blockRestart(false);
    await manager.recover();
    disk.expectConsistent(previous, "updated");
    expect(manager.state.lastApplyError).toBe(restored);
  },
);

it("keeps the journal and blocks changes when recovery cannot identify the configured image", async () => {
  const disk = fixture();
  await expect(
    (
      await disk.manager({ at: `${rendererEnv}:directory-sync`, mode: "cut" })
    ).activate(),
  ).rejects.toThrow("Power cut");
  const unexpected = `sha256:${"3".repeat(64)}`;
  disk.seed(rendererEnv, env(unexpected));
  const manager = await disk.manager();
  await expect(manager.recover()).rejects.toThrow(
    "unexpected Runtime configuration",
  );
  expect(disk.contents(rendererEnv)).toBe(env(unexpected));
  expect(disk.contents(activationJournalPath)).toBeDefined();
  expect(disk.trace).not.toContain("restart consumers");
  await expect(manager.setCountryOverride("JP")).rejects.toMatchObject({
    code: "IMAGE_MANAGER_QUIESCING",
  });
});

it("makes the first activation durable when recovery finds its env rename", async () => {
  const disk = fixture({ ...previousState, current: null }, placeholder);
  await expect(
    (
      await disk.manager({ at: `${rendererEnv}:rename`, mode: "cut" })
    ).activate(),
  ).rejects.toThrow("Power cut");
  // Only the process stopped, so the unsynced rename is still visible.
  expect(disk.contents(rendererEnv)).toBe(env(candidate));
  await (await disk.manager()).recover();
  disk.powerLoss();
  disk.expectConsistent(candidate);
});

it.each([`${statePath}:rename`, stateSynced])(
  "finishes first-install rollback after %s fails and the placeholder rename interrupts recovery",
  async (at) => {
    const disk = fixture({ ...previousState, current: null }, placeholder);
    await expect(
      (
        await disk.manager(
          { at, mode: "error" },
          { at: `${rendererEnv}:rename`, mode: "cut" },
        )
      ).activate(),
    ).rejects.toThrow();
    expect(disk.contents(rendererEnv)).toBe(env(placeholder));
    expect(disk.contents(inventoryPath)).toBe(candidate);
    const manager = await disk.manager();
    await manager.recover();
    expect(manager.quiescing).toBe(false);
    expect(disk.trace).toContain("stop latex-renderer-worker.service");
    disk.powerLoss();
    expect(disk.contents(rendererEnv)).toBe(env(placeholder));
    expect(disk.contents(inventoryPath)).toBeUndefined();
    expect(
      disk.contents(join(environmentRoot, "runtime-image.txt")),
    ).toBeUndefined();
    expect(disk.contents(activationJournalPath)).toBeUndefined();
    expect(JSON.parse(disk.contents(statePath) ?? "")).toMatchObject({
      current: null,
      desired: previousState.desired,
    });
  },
);

it("keeps the journal when the saved Runtime is outside both activation states", async () => {
  const disk = fixture();
  await expect(
    (await disk.manager({ at: journalSynced, mode: "cut" })).activate(),
  ).rejects.toThrow();
  const unrelated = JSON.stringify({
    ...previousState,
    current: { runtimeImageId: `sha256:${"3".repeat(64)}` },
  });
  disk.seed(statePath, unrelated);
  const manager = await disk.manager();
  await expect(manager.recover()).rejects.toThrow("unexpected Runtime state");
  expect(manager.quiescing).toBe(true);
  expect(disk.contents(activationJournalPath)).toBeDefined();
  expect(disk.contents(statePath)).toBe(unrelated);
});

it("persists a visible committed state before unlink even if the operation is already closed", async () => {
  const disk = fixture();
  await expect(
    (await disk.manager({ at: `${statePath}:rename`, mode: "cut" })).activate(),
  ).rejects.toThrow();
  disk.seed(operationPath, JSON.stringify({ ...op, status: "failed" }));
  await expect(
    (await disk.manager({ at: journalRemoval, mode: "cut" })).recover(),
  ).rejects.toThrow("Power cut");
  expect(disk.trace.at(-2)).toBe(stateSynced);
  disk.powerLoss();
  await (await disk.manager()).recover();
  disk.expectConsistent(candidate);
});

it("makes inventory removals durable before a rollback clears the journal", async () => {
  const disk = fixture();
  const manager = await disk.manager({
    at: `${statePath}:rename`,
    mode: "error",
  });
  await expect(manager.activate()).rejects.toThrow(
    "previous Runtime was restored",
  );
  expect(disk.trace).toContain(`${enginesPath}:unlink`);
  expect(manager.quiescing).toBe(false);
  disk.powerLoss();
  expect(disk.contents(enginesPath)).toBeUndefined();
  disk.expectConsistent(previous);
});
