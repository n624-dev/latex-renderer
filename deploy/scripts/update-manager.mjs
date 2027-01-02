#!/usr/bin/env node
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { createServer } from "node:http";
import { startHttpService, createHttpActivity } from "./http-idle-server.mjs";
import { managerIdleConfiguration } from "./runtime-mode.mjs";
import { spawn } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setInterval } from "node:timers";
import { setTimeout as delay } from "node:timers/promises";
import { acquireMutationLock } from "./mutation-lock.mjs";
import { ensureHostMutationReady, optionalStat, policyRoot, readHostToolBundle } from "./host-mutation-boot.mjs";
import {
  applyPreparationExitCode,
  ingressStatusRelay,
  observeHelper,
  waitPrivilegedProcess,
} from "./privileged-process-output.mjs";
import { githubJson as readGitHubJson } from "./github-json.mjs";
import { collectUpdateLogs, updateLogPolicy } from "./update-log-retention.mjs";
import {
  createProgress,
  createProgressFile,
  createUpdateManagerState,
  dropUnreported,
  helperProgressPath,
  mergeHelperProgress,
  settleProgress,
  startStep,
  storedProgress,
  UpdateManagerWriteError,
} from "./update-manager-state.mjs";
import { syncDirectory } from "./durable-storage.mjs";
import { serverToolchainStatus } from "./server-toolchain-status.mjs";
import {
  applicationOutcome,
  hasPendingSlot,
  hasPendingUpdaterActivation,
  updaterStatus,
  updateOutcome,
  readExpectedUpdater,
  requireTargetUpdater,
} from "./updater-status.mjs";
import {
  boundedIntegerEnvironment,
  positiveBytesEnvironment,
} from "./environment.mjs";
import { validateReleaseArchive } from "./release-archive.mjs";
import { assertApplicationUpdatePath, managedRelease, serverArchive, serverAsset, serverDirectory, releaseBuildPolicy } from "./release-build-policy.mjs";
import {
  assertReleaseExtractor,
  prepareReleaseExtraction,
} from "./release-extraction.mjs";
import { releaseAttestationArgs } from "./release-attestation.mjs";
import { assertRollbackPublication } from "./release-publication.mjs";
import { githubCliEnvironment, requireRollbackVerifier, resolveGitHubCli } from "./github-cli.mjs";
import { validatedReleaseRendererFingerprint } from "./runtime-image-identity.mjs";
import {
  assertValidatedCandidateTag,
  compareReleaseVersions as compareVersions,
  isReleaseCandidate,
  validReleaseVersion,
  validStableVersion,
} from "./release-version.mjs";

if (process.getuid?.() === 0)
  throw new Error("Update Manager controller must not run as root");
const idleConfiguration = managerIdleConfiguration();
const activity = createHttpActivity();
let lastOperationCompleted = Date.now();

const repository = process.env.UPDATE_REPOSITORY ?? "n624-dev/latex-renderer";
if (repository !== "n624-dev/latex-renderer") {
  throw new Error(
    "UPDATE_REPOSITORY is fixed to the trusted public repository",
  );
}
const socketPath =
  process.env.UPDATE_MANAGER_SOCKET ??
  "/run/latex-renderer/update-manager.sock";
const tokenFile =
  process.env.UPDATE_MANAGER_TOKEN_FILE ??
  "/etc/latex-renderer/secrets/update-manager-token";
const stateRoot =
  process.env.UPDATE_MANAGER_STATE_ROOT ??
  "/var/lib/latex-renderer/update-manager";
const stagingRoot = "/var/lib/latex-renderer/update-manager/staging";
const releaseRoot =
  process.env.UPDATE_RELEASE_ROOT ?? "/opt/latex-renderer/releases";
const currentLink =
  process.env.UPDATE_CURRENT_LINK ?? "/opt/latex-renderer/current";
const privilegedHelper = "/usr/local/libexec/latex-renderer-update-helper";
const maxBundleBytes = boundedIntegerEnvironment(
  process.env,
  "UPDATE_MAX_BUNDLE_BYTES",
  1024 * 1024 * 1024,
  1024,
  2 * 1024 * 1024 * 1024,
);
const maxArchiveEntries = boundedIntegerEnvironment(
  process.env,
  "UPDATE_MAX_ARCHIVE_ENTRIES",
  50_000,
  1,
  100_000,
);
const maxExpandedBytes = boundedIntegerEnvironment(
  process.env,
  "UPDATE_MAX_EXPANDED_BYTES",
  2 * 1024 * 1024 * 1024,
  1024 * 1024,
  8 * 1024 * 1024 * 1024,
);
const maxExpandedFileBytes = positiveBytesEnvironment(
  process.env,
  "UPDATE_MAX_EXPANDED_FILE_BYTES",
  256 * 1024 * 1024,
  maxExpandedBytes,
);
const maxOperationLogBytes = boundedIntegerEnvironment(
  process.env,
  "UPDATE_MAX_OPERATION_LOG_BYTES",
  4 * 1024 * 1024,
  64 * 1024,
  64 * 1024 * 1024,
);
const logPolicy = updateLogPolicy(process.env, maxOperationLogBytes);
// Release SHA-256 values protect the transport, while the keyless Sigstore
// attestation binds the artifact to this repository's protected workflow.
if (
  !socketPath.startsWith("/run/latex-renderer/") ||
  !socketPath.endsWith(".sock")
) {
  throw new Error(
    "UPDATE_MANAGER_SOCKET must be a fixed path below /run/latex-renderer",
  );
}
if (stateRoot !== "/var/lib/latex-renderer/update-manager") {
  throw new Error(
    "UPDATE_MANAGER_STATE_ROOT is fixed to /var/lib/latex-renderer/update-manager",
  );
}
if (releaseRoot !== "/opt/latex-renderer/releases") {
  throw new Error(
    "UPDATE_RELEASE_ROOT is fixed to /opt/latex-renderer/releases",
  );
}
if (currentLink !== "/opt/latex-renderer/current") {
  throw new Error(
    "UPDATE_CURRENT_LINK is fixed to /opt/latex-renderer/current",
  );
}
const token = (await readFile(tokenFile, "utf8")).trim();
if (token.length < 32) throw new Error("Update Manager token is too short");

await mkdir(stateRoot, { recursive: true, mode: 0o750 });
await mkdir(join(stateRoot, "operations"), { recursive: true, mode: 0o750 });
await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
const stagingRootInfo = await lstat(stagingRoot);
if (
  !stagingRootInfo.isDirectory() ||
  stagingRootInfo.uid !== process.getuid()
) {
  throw new Error("Update staging root must be owned by the controller");
}
await chmod(stagingRoot, 0o700);
const statePath = join(stateRoot, "state.json");
const operationsRoot = join(stateRoot, "operations");
const progressFile = createProgressFile(join(stateRoot, "progress.json"), {
  readFile, writeFile,
});
let activationPending = await hasPendingUpdaterActivation();
if (activationPending && await hasPendingSlot()) {
  await checkDeploymentAccountForActivation();
  await ensureHostMutationReady(
    () => callPrivilegedHelper({ verb: "prepare-host-mutation" }, () => {}),
    {
      async checkVerifier() {
        const stage = await mkdtemp(join(stagingRoot, ".gh-check-"));
        try {
          const env = await githubCliEnvironment(stage);
          const candidate = await resolveGitHubCli(env).catch(() => null);
          if (!candidate) return false;
          await candidate.close();
          return true;
        } finally {
          await rm(stage, { recursive: true, force: true });
        }
      },
    },
  );
}
// A controller restart can see a rename that the old process could not sync.
// Confirm the visible state and journal before serving it or recovering work.
await syncDirectory(operationsRoot);
await syncDirectory(stateRoot);
const emptyState = () => ({
  version: 1,
  policy: { channel: "stable", mode: "notify" },
  available: null,
  previousReleaseId: null,
  previousRollbackCompatible: false,
  lastOperationId: null,
  lastError: null,
  updatedAt: new Date().toISOString(),
});
const persistedState = await loadState();
// Merge only after the legacy switch is visible. During bootstrap the
// controller can serve probes, but must not write the activation snapshot.
if (persistedState) await importPreflightPolicy(persistedState);
const managerState = createUpdateManagerState(persistedState ?? emptyState(), (next) =>
  writeAtomic(statePath, next),
);
if (!persistedState && !activationPending) await managerState.update({});
let activeOperation = null;
let recoveringOperation = null;
let unconfirmedOperation = null;
let logCollection = Promise.resolve();
let logCollectionFailed = false;
await recoverInterruptedOperation();
await restorePolicy();
await cleanupStagingRoot();
await cleanupOperationLogs();

function cleanupOperationLogs() {
  const collection = logCollection.then(() =>
    collectUpdateLogs({
      root: operationsRoot,
      policy: logPolicy,
      activeId: () => activeOperationId() ?? unconfirmedOperation?.id,
    }),
  );
  logCollection = collection.then(
    () => {
      if (logCollectionFailed) console.log("Update log collection recovered");
      logCollectionFailed = false;
    },
    () => {
      if (!logCollectionFailed)
        console.error(
          "Update log collection failed; inspect private controller state",
        );
      logCollectionFailed = true;
    },
  );
  return collection;
}

async function cleanupStagingRoot() {
  let lock;
  try {
    lock = await acquireMutationLock();
  } catch (error) {
    if (error.code === "MUTATION_LOCK_BUSY") return;
    throw error;
  }
  try {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const entry of await readdir(stagingRoot, { withFileTypes: true })) {
      if (
        !entry.isDirectory() ||
        !/^(?:v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-rc\.[1-9][0-9]*)?|rollback-[A-Za-z0-9._-]+)-[A-Za-z0-9]{6}$/.test(
          entry.name,
        )
      )
        continue;
      const candidate = join(stagingRoot, entry.name);
      const info = await lstat(candidate);
      if (info.isDirectory() && info.mtimeMs < cutoff) {
        await rm(candidate, { recursive: true, force: true });
      }
    }
  } finally {
    await lock.release();
  }
}

async function preflightPolicy() {
  const path = "/opt/latex-renderer/updater/preflight-policy.json";
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.uid !== 0 || info.nlink !== 1 ||
          (info.mode & 0o7777) !== 0o644 || info.size > 512)
        throw new Error("Unsafe record");
      const buffer = Buffer.alloc(513);
      const { bytesRead } = await file.read(buffer);
      const raw = buffer.toString("utf8", 0, bytesRead);
      const { at, id, mode, version } = JSON.parse(raw);
      // Require the canonical encoding written by preflight, including
      // field order. Reject duplicate keys and unknown versions or fields.
      if (version !== 1 || mode !== "automatic" || typeof id !== "string" ||
          !/^[a-f0-9]{32}$/.test(id) || new Date(at).toISOString() !== at ||
          raw !== JSON.stringify({ at, id, mode, version }) + "\n")
        throw new Error("Invalid record");
      return { at, id, mode };
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("Ignoring invalid preflight policy record");
    return null;
  }
}

async function importPreflightPolicy(state) {
  const receipt = await preflightPolicy();
  if (state.policyReason === "preflight" && (!receipt || receipt.id !== state.policyPreflightId))
    state.policyReason = null;
  if (!receipt || state.policyPreflightId === receipt.id || state.policy.mode !== "notify") return;
  const before = { ...state, policy: { ...state.policy, mode: receipt.mode } };
  Object.assign(state, policyChange(before, "notify", "preflight", receipt.id, receipt.at),
    { policyPreflightId: receipt.id });
}

async function loadState() {
  try {
    const parsed = JSON.parse(await readFile(statePath, "utf8"));
    if (parsed?.version !== 1)
      throw new Error("Unsupported Update Manager state schema");
    const defaults = emptyState();
    return {
      ...defaults,
      ...parsed,
      policy: { ...defaults.policy, ...(parsed.policy ?? {}) },
    };
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    return null;
  }
}

async function writeAtomic(path, value) {
  const temporary = `${path}.part-${randomUUID()}`;
  let created = false;
  let published = false;
  try {
    const handle = await open(temporary, "wx", 0o640);
    created = true;
    try {
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`);
      await handle.chmod(0o640);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
    published = true;
    await syncDirectory(dirname(path));
  } catch (error) {
    if (created && !published)
      await rm(temporary, { force: true }).catch(() => {});
    console.error("Update Manager storage write failed", error);
    throw new UpdateManagerWriteError(error, published);
  }
}

function safeToken(received) {
  const left = Buffer.from(received ?? "");
  const right = Buffer.from(token);
  return left.length === right.length && timingSafeEqual(left, right);
}

function runCapture(command, args, options = {}) {
  const { maxOutputBytes = 32 * 1024 * 1024, ...spawnOptions } = options;
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      ...spawnOptions,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "",
      stderr = "",
      capturedBytes = 0,
      captureError = null;
    const capture = (target, chunk) => {
      if (captureError) return target;
      capturedBytes += chunk.length;
      if (capturedBytes > maxOutputBytes) {
        captureError = new Error(
          `${command} output exceeds the configured capture limit`,
        );
        child.kill("SIGKILL");
        return target;
      }
      return target + String(chunk);
    };
    child.stdout.on("data", (chunk) => {
      stdout = capture(stdout, chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr = capture(stderr, chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (captureError) return reject(captureError);
      return code === 0
        ? resolvePromise(stdout)
        : reject(
            new Error(`${command} exited ${code}: ${redact(stderr.trim())}`),
          );
    });
  });
}

async function checkDeploymentAccountForActivation() {
  const user = process.env.UPDATE_DEPLOY_USER;
  const message =
    "Set UPDATE_DEPLOY_USER in /etc/latex-renderer/update-manager.env to an existing non-root account separate from the Update Manager and with the deployment credentials";
  if (!user || !/^[a-z_][a-z0-9_-]{0,31}$/.test(user)) throw new Error(message);
  const uid = await runCapture("/usr/bin/id", ["-u", user]).catch((cause) => {
    throw new Error(message, { cause });
  });
  if (!/^[1-9]\d*$/.test(uid.trim()) || Number(uid) === process.getuid())
    throw new Error(message);
}

function redact(value) {
  return String(value)
    .replace(
      /((?:authorization|password|secret|token|credential)[=:][ \t]*)[^\s]+/gi,
      "$1[REDACTED]",
    )
    .replace(/\b(?:gh[oprsu]_|github_pat_)[A-Za-z0-9_]+\b/g, "[REDACTED]");
}

function appendLog(operation, value) {
  const write = (operation.logWrite ?? Promise.resolve()).then(async () => {
    const marker = Buffer.from("\n[LOG_LIMIT_REACHED]\n");
    const bytes = Buffer.from(redact(value));
    const handle = await open(operation.logPath, "a+", 0o640);
    try {
      const current = (await handle.stat()).size;
      if (current >= maxOperationLogBytes) return;
      const remaining = maxOperationLogBytes - current;
      if (bytes.length <= remaining) {
        await handle.write(bytes);
        return;
      }
      const prefixLength = Math.max(0, remaining - marker.length);
      if (prefixLength > 0) await handle.write(bytes.subarray(0, prefixLength));
      await handle.write(marker.subarray(0, remaining - prefixLength));
    } finally {
      await handle.close();
    }
  });
  operation.logWrite = write.catch(() => {});
  return write;
}

async function runLogged(operation, command, args, options = {}) {
  await appendLog(operation, `$ ${command} ${args.join(" ")}\n`);
  const { executableFd, ...spawnOptions } = options;
  const child = spawn(executableFd === undefined ? command : "/proc/self/fd/3", args, {
    ...spawnOptions,
    stdio: ["ignore", "pipe", "pipe", ...(executableFd === undefined ? [] : [executableFd])],
  });
  const consume = async (stream) => {
    for await (const chunk of stream) await appendLog(operation, String(chunk));
  };
  const closed = new Promise((resolvePromise, reject) => {
    child.once("error", reject);
    child.once("close", resolvePromise);
  });
  try {
    const [code] = await Promise.all([
      closed,
      consume(child.stdout),
      consume(child.stderr),
    ]);
    if (code !== 0) throw new Error(`${command} exited with code ${code}`);
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  }
}

async function runPrivileged(operation, request, rollbackUpdater) {
  if (request.verb === "rollback") {
    await requireRollbackVerifier(join(releaseRoot, request.releaseId), stagingRoot);
    await managerState.update((state) =>
      !rollbackUpdater && state.policy.mode === "notify"
        ? null : policyChange(state, "notify", "rollback"),
    );
    // Automatic rollback retains the original deployment identity.
    if (rollbackUpdater) {
      operation.expectedUpdater = rollbackUpdater;
      await saveOperation(operation);
    }
  }
  await appendLog(
    operation,
    "$ sudo -n -- /usr/local/libexec/latex-renderer-update-helper\n",
  );
  if (["apply", "rollback"].includes(request.verb)) {
    // Preparation is controller-owned; host mutation is helper-owned. Never
    // hold an incompatible lock while asking the independent helper to take
    // it. The helper rechecks this immutable identity under its own lock.
    // A new verb is essential: legacy helpers must reject the request rather
    // than silently ignore an unfamiliar protocol field and mutate unlocked.
    request = { ...request, verb: `${request.verb}-locked`, lockProtocol: 2 };
    // Only the first handoff spends the remaining admission budget.
    request.lockWaitMs = operation.lockWaitMs;
    operation.lockWaitMs = 0;
    // Only the operation's own deployment reports steps. The helper removes
    // an earlier record when it restores the previous release after a failure.
    if (operation.helperProgress === undefined)
      request.operationId = operation.id;
    await operation.mutationLock.release();
  }
  try {
    await callPrivilegedHelper(request, (value) => appendLog(operation, value));
  } catch (error) {
    // A refused manual rollback leaves nothing for a later update to confirm.
    if (rollbackUpdater && error?.code === "UPDATE_PREPARATION_FAILED")
      operation.expectedUpdater = null;
    throw error;
  } finally {
    if (request.operationId) {
      operation.helperProgress = await readHelperProgress(operation);
      void progressFile.save(operation.id, operation.progress);
    }
  }
}

const updateSteps = [
  "check", "download", "verify", "build", "backup",
  "preflight", "switch", "health", "finalize",
];
const updaterSteps = ["updater-wait", "updater-switch", "updater-check"];
const progressSteps = {
  apply: updateSteps,
  "automatic-apply": updateSteps,
  rollback: ["check", "backup", "preflight", "switch", "health", "finalize"],
};

function beginStep(operation, id) {
  startStep(operation.progress, id);
  void progressFile.save(operation.id, operation.progress);
}

function recordVersions(operation, fromVersion, toVersion) {
  if (operation.progress) Object.assign(operation.progress, { fromVersion, toVersion });
}

// Read-only for the controller; a missing or foreign file adds nothing.
async function readHelperProgress(operation, progress = operation.progress) {
  try {
    return mergeHelperProgress(progress, operation.id, await readFile(helperProgressPath, "utf8"));
  } catch {
    return false;
  }
}

/** Progress for display. Updater steps follow the confirmed outcome only. */
async function progressView(operation, outcome, updater) {
  const progress = storedProgress(operation.progress);
  if (!progress) return undefined;
  if (operation.status === "running" && operation.helperProgress === undefined)
    await readHelperProgress(operation, progress);
  if (operation.status === "unconfirmed") settleProgress(progress, "unconfirmed");
  if (operation.type !== "rollback") {
    const states = updaterStepStates(operation, progress, outcome, updater);
    progress.steps.push(...states.map((status, index) => ({
      id: updaterSteps[index], status,
      ...(index === 0 && status === "running" ? { startedAt: operation.finishedAt } : {}),
    })));
  }
  return { ...progress, observedAt: new Date().toISOString() };
}

function updaterStepStates(operation, progress, outcome, updater) {
  if (operation.status === "running") return updaterSteps.map(() => "planned");
  if (operation.status !== "succeeded") {
    // The switch is scheduled at the end of the application update.
    const last = progress.steps.find((step) => step.id === "finalize")?.status;
    const scheduled = ["succeeded", "interrupted", "unconfirmed"].includes(last);
    return updaterSteps.map(() => (scheduled ? "unconfirmed" : "not-run"));
  }
  if (outcome?.updater === "succeeded") return updaterSteps.map(() => "succeeded");
  if (outcome?.updater === "needs-attention") return updaterSteps.map(() => "unconfirmed");
  if (outcome?.updater !== "activating") return [];
  const current = updater.pending
    ? 1
    : updater.candidateSlotId === operation.expectedUpdater.slotId ? 0 : 2;
  return updaterSteps.map((_, index) =>
    index < current ? "succeeded" : index === current ? "running" : "planned");
}

function policyChange(state, mode, cause, id = randomUUID().replaceAll("-", ""), at = new Date().toISOString()) {
  const oldMode = state.policy.mode;
  const policy = { ...state.policy, mode };
  const events = Array.isArray(state.policyEvents) ? state.policyEvents : [];
  return {
    policy,
    policyReason: mode === "notify" ? cause : null,
    policyRestoreOperationId: null,
    policyEvents: oldMode === mode ? events : [
      ...events.slice(-15), { id, at, oldMode, newMode: mode, cause },
    ],
  };
}

async function callPrivilegedHelper(request, onOutput) {
  const child = spawn("/usr/bin/sudo", ["-n", "--", privilegedHelper], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.on("error", () => {}); // A refused sudo/helper request is reported by close.
  child.stdin.end(`${JSON.stringify(request)}\n`);
  if (request.verb === "ingress-status") return observeHelper(child, onOutput);
  const { code, stderr, logError } = await waitPrivilegedProcess(child, onOutput);
  if (code !== 0) {
    const detail = redact(stderr.trim());
    const error = new Error(
      `Privileged Update Manager helper exited with code ${code}${detail ? `: ${detail}` : ""}`,
    );
    if (
      ["apply-locked", "rollback-locked"].includes(request.verb) &&
      code === applyPreparationExitCode
    )
      error.code = "UPDATE_PREPARATION_FAILED";
    throw error;
  }
  if (logError) throw logError;
}

function operationView(operation) {
  return {
    id: operation.id,
    type: operation.type,
    status: operation.status,
    requestedVersion: operation.requestedVersion ?? null,
    startedAt: operation.startedAt,
    finishedAt: operation.finishedAt ?? null,
    error: operation.error ?? null,
    expectedUpdater: operation.expectedUpdater ?? null,
    ...(operation.progress ? { progress: operation.progress } : {}),
  };
}

async function saveOperation(operation) {
  await writeAtomic(
    join(operationsRoot, `${operation.id}.json`),
    operationView(operation),
  );
}

function activeOperationId() {
  return activeOperation?.id ?? recoveringOperation?.id ?? null;
}

function persistenceError() {
  return managerState.recoveryError ?? unconfirmedOperation?.recoveryError ?? null;
}

function requireWritableState() {
  const error = persistenceError();
  if (error) throw error;
}

function pendingActivationError() {
  return httpError(
    409,
    "UPDATE_ACTIVATION_PENDING",
    "Updater activation is still in progress. Retry after it completes",
  );
}

async function requireActivationComplete() {
  if (await hasPendingUpdaterActivation()) throw pendingActivationError();
}

async function confirmStartupActivation() {
  if (!activationPending) return requireActivationComplete();
  let lock;
  try {
    lock = await acquireMutationLock();
  } catch (error) {
    if (error?.code === "MUTATION_LOCK_BUSY") throw pendingActivationError();
    throw error;
  }
  try {
    // Bootstrap serves health probes before committing the slot. Its mutation
    // lock also covers the journal sync and any restoration of state.json.
    await requireActivationComplete();
    activationPending = false;
  } finally {
    await lock.release();
  }
}

function markOperationUnconfirmed(operation, cause) {
  const message =
    "Update Manager could not durably record the operation. Restart the Update Manager and inspect the active release before retrying";
  const recoveryError = httpError(503, "UPDATE_STATE_RECOVERY_REQUIRED", message);
  unconfirmedOperation = {
    ...operation,
    status: "unconfirmed",
    error: message,
    recoveryError,
  };
  console.error(message, cause);
}

async function recoverInterruptedOperation() {
  const state = managerState.current;
  if (!state.lastOperationId) return;
  const path = join(operationsRoot, `${state.lastOperationId}.json`);
  let operation;
  try {
    operation = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  if (operation.status !== "running") return;
  operation.progress = (await progressFile.load(operation.id)) ?? storedProgress(operation.progress);
  recoveringOperation = operation;
  let lock;
  try {
    lock = await acquireMutationLock();
  } catch (error) {
    if (error.code !== "MUTATION_LOCK_BUSY") throw error;
    return; // An independent helper/descendant may still be mutating.
  }
  try {
    if (activationPending && await hasPendingUpdaterActivation()) return;
    activationPending = false;
    const message =
      "Update Manager restarted while this operation was running; inspect the active release before retrying";
    await managerState.update({ lastError: message });
    await readHelperProgress(operation);
    settleProgress(operation.progress, "interrupted");
    await writeAtomic(path, {
      ...operation,
      status: "failed",
      interrupted: true,
      error: message,
      finishedAt: new Date().toISOString(),
    });
  } catch (error) {
    markOperationUnconfirmed(operation, error);
    throw error;
  } finally {
    await lock.release();
    if (!activationPending || unconfirmedOperation) recoveringOperation = null;
  }
}

async function readOperation(id) {
  if (unconfirmedOperation?.id === id) return unconfirmedOperation;
  if (activeOperation?.id === id) return activeOperation;
  if (recoveringOperation?.id === id) return recoveringOperation;
  try {
    return JSON.parse(
      await readFile(join(operationsRoot, `${id}.json`), "utf8"),
    );
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

// Bounded replay for the Admin API, including updates which replaced it.
async function recentAuditOperations() {
  const files = (await readdir(operationsRoot))
    .filter(file => /^updop_\d{13}_[a-z0-9]+\.json$/.test(file))
    .sort().reverse().slice(0, 50);
  const items = [];
  for (const file of files) {
    const id = file.slice(0, -5);
    const op = await readOperation(id).catch(() => null);
    if (op?.id !== id) continue;
    const { type, status, startedAt, finishedAt, requestedVersion } = op;
    const { fromVersion, toVersion } = op.progress ?? {};
    items.push({ id, type, status, startedAt, finishedAt, requestedVersion,
      progress: { fromVersion, toVersion } });
  }
  return items;
}

async function operationWithLog(id, includeLog = true) {
  const operation = await readOperation(id);
  if (!operation) return null;
  let log = "";
  if (includeLog) {
    try {
      const path = join(operationsRoot, `${id}.log`);
      const info = await stat(path);
      const handle = await open(path, "r");
      try {
        const length = Math.min(info.size, 100_000);
        const buffer = Buffer.alloc(length);
        const result = await handle.read(
          buffer, 0, length, Math.max(0, info.size - length),
        );
        log = buffer.subarray(0, result.bytesRead).toString("utf8");
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  const latest = id === managerState.current.lastOperationId;
  const updater = latest && operation.status === "succeeded" ? await updaterStatus() : null;
  const outcome = latest
    ? updateOutcome(operation, updater)
    : {
        application: applicationOutcome(operation),
        updater: "historical",
        complete: false,
      };
  return {
    ...operationView(operation),
    progress: await progressView(operation, outcome, updater),
    log,
    outcome,
  };
}

async function installedRelease() {
  try {
    const current = await readlink(currentLink);
    const absolute = resolve(dirname(currentLink), current);
    if (dirname(absolute) !== releaseRoot) {
      throw new Error(
        "Current release link points outside the allowlisted release root",
      );
    }
    const packageJson = JSON.parse(
      await readFile(join(absolute, "package.json"), "utf8"),
    );
    const releaseId = absolute.slice(releaseRoot.length + 1);
    if (!/^[A-Za-z0-9._-]+$/.test(releaseId))
      throw new Error("Current release identifier is invalid");
    return {
      version: validReleaseVersion(packageJson.version),
      releaseId,
      path: absolute,
    };
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

async function fetchRelease(
  requestedVersion = null,
  requireInstallable = false,
) {
  const version =
    requestedVersion === null
      ? null
      : validReleaseVersion(requestedVersion.replace(/^v/, ""));
  const endpoint = version
    ? `https://api.github.com/repos/${repository}/releases/tags/v${version}`
    : `https://api.github.com/repos/${repository}/releases/latest`;
  const release = await githubJson(endpoint);
  if (release?.draft !== false)
    throw new Error("Draft releases cannot be installed");
  const tag = typeof release?.tag_name === "string" ? release.tag_name : "";
  const releaseVersion =
    version === null
      ? validStableVersion(tag.replace(/^v/, ""))
      : validReleaseVersion(tag.replace(/^v/, ""));
  if (tag !== `v${releaseVersion}` || (version && version !== releaseVersion)) {
    throw new Error(
      "GitHub release tag does not match the requested semantic version",
    );
  }
  const candidate = isReleaseCandidate(releaseVersion);
  if (release?.prerelease !== candidate) {
    throw new Error(
      candidate
        ? "Release candidate tag must be published as a prerelease"
        : "Stable release tag must not be published as a prerelease",
    );
  }
  const commit = await resolveTagCommit(tag);
  const assetName = serverArchive(releaseVersion);
  const asset = serverAsset(release.assets, assetName);
  const expectedUrl = `https://github.com/${repository}/releases/download/v${releaseVersion}/${assetName}`;
  let unavailableReason = null;
  if (release?.immutable !== true)
    unavailableReason = `Release v${releaseVersion} is mutable`;
  else if (!asset || typeof asset.browser_download_url !== "string")
    unavailableReason = `Release v${releaseVersion} has no ${assetName} asset`;
  else if (!/^sha256:[a-f0-9]{64}$/.test(asset.digest ?? ""))
    unavailableReason = "GitHub release asset has no valid SHA-256 digest";
  else if (asset.browser_download_url !== expectedUrl)
    unavailableReason = "Release asset URL is outside the trusted repository";
  else if (
    !Number.isSafeInteger(asset.size) ||
    asset.size < 1 ||
    asset.size > maxBundleBytes
  )
    unavailableReason =
      "Release bundle size is invalid or exceeds the configured limit";
  if (requireInstallable && unavailableReason) {
    throw new Error(`${unavailableReason}; refusing a privileged installation`);
  }
  return {
    version: releaseVersion,
    tag,
    name: assetName,
    url: unavailableReason ? null : expectedUrl,
    digest: unavailableReason ? null : asset.digest,
    size: unavailableReason ? null : asset.size,
    publishedAt: release.published_at ?? null,
    htmlUrl: release.html_url ?? null,
    commit,
    channel: candidate ? "candidate" : "stable",
    installable: unavailableReason === null,
    unavailableReason,
  };
}

async function githubJson(url) {
  return readGitHubJson(url, "latex-renderer-update-manager");
}

async function resolveTagCommit(tag) {
  let response = await githubJson(
    `https://api.github.com/repos/${repository}/git/ref/tags/${encodeURIComponent(tag)}`,
  );
  let object = response?.object;
  for (let depth = 0; object?.type === "tag" && depth < 4; depth += 1) {
    if (!/^[a-f0-9]{40}$/.test(object.sha ?? ""))
      throw new Error("GitHub annotated tag object is invalid");
    response = await githubJson(
      `https://api.github.com/repos/${repository}/git/tags/${object.sha}`,
    );
    object = response?.object;
  }
  if (object?.type !== "commit" || !/^[a-f0-9]{40}$/.test(object.sha ?? "")) {
    throw new Error("Immutable release tag does not resolve to a commit");
  }
  return object.sha;
}

async function checkRelease(
  requestedVersion = null,
  requireInstallable = false,
) {
  const observed = managerState.current;
  const release = await fetchRelease(requestedVersion, requireInstallable);
  await managerState.update(async (current) => {
    requireWritableState();
    await requireActivationComplete();
    // A check started before another operation's failure must preserve it.
    const clearError =
      !activeOperationId() &&
      current.lastOperationId === observed.lastOperationId &&
      current.lastError === observed.lastError;
    return { available: release, ...(clearError ? { lastError: null } : {}) };
  });
  return release;
}

async function publicAttestationBundle(release, stage) {
  const value = await githubJson(
    `https://api.github.com/repos/${repository}/attestations/${encodeURIComponent(release.digest)}`,
  );
  const bundles = Array.isArray(value?.attestations)
    ? value.attestations.map((entry) => entry?.bundle).filter(Boolean)
    : [];
  if (bundles.length < 1 || bundles.length > 30)
    throw new Error(
      "GitHub returned an invalid number of release attestations",
    );
  for (const bundle of bundles) {
    if (typeof bundle !== "object" || bundle === null || Array.isArray(bundle))
      throw new Error("GitHub returned an invalid release attestation bundle");
  }
  const contents = `${bundles.map((bundle) => JSON.stringify(bundle)).join("\n")}\n`;
  if (Buffer.byteLength(contents) > 8 * 1024 * 1024)
    throw new Error("GitHub release attestations exceed the size limit");
  const path = join(stage, "release-attestations.jsonl");
  await writeFile(path, contents, {
    encoding: "utf8",
    mode: 0o600,
    flag: "wx",
  });
  return path;
}

async function downloadBundle(operation, release, path) {
  beginStep(operation, "download");
  const step = operation.progress?.steps.find(({ id }) => id === "download") ?? {};
  Object.assign(step, { receivedBytes: 0, totalBytes: release.size });
  const response = await globalThis.fetch(release.url, {
    redirect: "follow",
    headers: { "User-Agent": "latex-renderer-update-manager" },
    signal: globalThis.AbortSignal.timeout(10 * 60_000),
  });
  if (!response.ok || !response.body)
    throw new Error(`Release bundle download failed: HTTP ${response.status}`);
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > maxBundleBytes)
    throw new Error("Release bundle exceeds the configured size limit");
  let bytes = 0;
  const hash = createHash("sha256");
  const limiter = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      step.receivedBytes = bytes;
      if (bytes > maxBundleBytes)
        return callback(
          new Error("Release bundle exceeds the configured size limit"),
        );
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  const handle = await open(path, "wx", 0o600);
  try {
    await pipeline(
      Readable.fromWeb(response.body),
      limiter,
      handle.createWriteStream(),
    );
  } finally {
    await handle.close().catch(() => {});
  }
  beginStep(operation, "verify");
  if (bytes !== release.size)
    throw new Error(
      `Release bundle size mismatch: expected ${release.size}, received ${bytes}`,
    );
  const actual = `sha256:${hash.digest("hex")}`;
  if (actual !== release.digest)
    throw new Error(
      "Release bundle SHA-256 does not match the immutable GitHub asset digest",
    );
  {
    await appendLog(operation, "Verifying the Sigstore release attestation.\n");
    const ghRoot = dirname(path);
    const attestationBundle = await publicAttestationBundle(release, ghRoot);
    const env = await githubCliEnvironment(ghRoot);
    const githubCli = await resolveGitHubCli(env);
    try {
      await runLogged(
        operation,
        githubCli.path,
        releaseAttestationArgs({
          artifact: path,
          bundle: attestationBundle,
          tag: release.tag,
          commit: release.commit,
        }),
        { env, cwd: env.HOME, executableFd: githubCli.fd },
      );
    } finally {
      await githubCli.close();
    }
  }
  await appendLog(operation, `Verified ${release.name}: ${actual}\n`);
}

async function validateArchive(bundle, topLevel) {
  await validateReleaseArchive({
    bundle,
    topLevel,
    maxEntries: maxArchiveEntries,
    maxExpandedBytes,
    maxExpandedFileBytes,
  });
}

async function prepareRelease(operation, release) {
  await assertReleaseExtractor();
  const stage = await mkdtemp(join(stagingRoot, `v${release.version}-`));
  const bundle = join(stage, release.name);
  const topLevel = serverDirectory(release.version);
  try {
    await chmod(stage, 0o700);
    await downloadBundle(operation, release, bundle);
    await validateArchive(bundle, topLevel);
    await chmod(bundle, 0o600);
    const verified = join(stage, "verified");
    await mkdir(verified, { mode: 0o700 });
    const extraction = await prepareReleaseExtraction(bundle, verified);
    await runLogged(operation, extraction.command, extraction.args);
    const verifiedSource = join(verified, topLevel);
    const manifest = JSON.parse(
      await readFile(
        join(verifiedSource, ".latex-renderer-release.json"),
        "utf8",
      ),
    );
    const packageJson = JSON.parse(
      await readFile(join(verifiedSource, "package.json"), "utf8"),
    );
    const stagedRendererFingerprint = await validatedReleaseRendererFingerprint(
      join(verifiedSource, "renderer"),
      manifest,
    );
    if (
      manifest?.version !== release.version ||
      manifest?.tag !== release.tag ||
      manifest?.commit !== release.commit ||
      manifest?.repository !== repository ||
      manifest?.schemaVersion !== 1 ||
      typeof manifest?.rollbackCompatible !== "boolean" ||
      manifest?.requiredNodeMajor !== 24 ||
      !(manifest.supportedNodeMajors === undefined
        ? Number(process.versions.node.split(".")[0]) === 24
        : JSON.stringify(manifest.supportedNodeMajors) === "[24,26]" &&
          manifest.supportedNodeMajors.includes(
            Number(process.versions.node.split(".")[0]),
          )) ||
      manifest?.packageManager !== packageJson?.packageManager ||
      !/^pnpm@\d+\.\d+\.\d+$/.test(manifest.packageManager ?? "") ||
      manifest?.rendererRuntimeFingerprint !== stagedRendererFingerprint ||
      packageJson?.version !== release.version
    )
      throw new Error(
        "Release bundle metadata does not match the immutable GitHub release",
      );
    assertValidatedCandidateTag(
      manifest.validatedCandidateTag,
      release.version,
    );
    releaseBuildPolicy(manifest);
    const symlinks = (
      await runCapture("/usr/bin/find", [verifiedSource, "-type", "l", "-print"])
    ).trim();
    if (symlinks)
      throw new Error("Release source bundle must not contain symbolic links");
    return { stage, source: verifiedSource, manifest };
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}

async function assertDiskSpace(path, requiredBytes, purpose) {
  const filesystem = await statfs(path, { bigint: true });
  const availableBytes = filesystem.bavail * filesystem.bsize;
  if (availableBytes < BigInt(requiredBytes)) {
    throw new Error(
      `${purpose} requires at least ${requiredBytes} free bytes; only ${availableBytes} are available`,
    );
  }
}

const fullRecoveryRequired =
  "Application-only rollback is unavailable. Use the full recovery procedure.";

async function rollbackTargetAvailable(releaseId) {
  if (
    typeof releaseId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(releaseId) ||
    releaseId.includes("..")
  )
    return false;
  try {
    await assertRollbackPublication(join(releaseRoot, releaseId), releaseId);
    return true;
  } catch {
    return false;
  }
}

async function deployPrepared(operation, release, prepared) {
  const before = await installedRelease();
  const rollbackAvailable =
    prepared.manifest.rollbackCompatible === true &&
    (await rollbackTargetAvailable(before?.releaseId));
  const releaseId = `v${release.version}-${prepared.manifest.commit.slice(0, 12)}`;
  const stage = prepared.stage.slice(stagingRoot.length + 1);
  await requireTargetUpdater(before?.version, release.version, prepared.source);
  operation.expectedUpdater = await readExpectedUpdater(prepared.source);
  await saveOperation(operation);
  try {
    await runPrivileged(operation, {
      verb: "apply",
      version: release.version,
      stage,
      requiresMcpbSigner:
        process.env.UPDATE_REQUIRE_MCPB_SIGNER === "1" ||
        process.env.MCPB_SIGNING_CERT_FILE !== undefined ||
        process.env.MCPB_SIGNING_KEY_FILE !== undefined,
      expectedReleaseId: before?.releaseId,
    });
  } catch (deploymentError) {
    if (deploymentError?.code === "UPDATE_PREPARATION_FAILED") {
      operation.expectedUpdater = null;
      throw deploymentError;
    }
    if (String(deploymentError).includes("RECOVERY_REVIEW_REQUIRED"))
      throw new Error(
        `Deployment recovery requires operator review; no automatic code rollback was attempted: ${deploymentError.message}`,
        { cause: deploymentError },
      );
    if (prepared.manifest.rollbackCompatible !== true) {
      throw new Error(
        `Deployment failed and this release declares its migration non-rollback-compatible. ${fullRecoveryRequired} ${deploymentError.message}`,
        { cause: deploymentError },
      );
    }
    if (!rollbackAvailable)
      throw new Error(
        `Deployment failed. ${fullRecoveryRequired} ${deploymentError.message}`,
        { cause: deploymentError },
      );
    await appendLog(
      operation,
      "Deployment failed; attempting to restore the previous known-good release.\n",
    );
    settleProgress(operation.progress, failedStepStatus(operation));
    beginStep(operation, "restore");
    try {
      await runPrivileged(operation, {
        verb: "rollback",
        releaseId: before.releaseId,
        expectedReleaseId: (await installedRelease())?.releaseId,
      });
    } catch (rollbackError) {
      settleProgress(operation.progress, "failed");
      throw new Error(
        `Deployment failed and automatic rollback also failed: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}. ${fullRecoveryRequired} Original failure: ${deploymentError.message}`,
        { cause: rollbackError },
      );
    }
    settleProgress(operation.progress, "succeeded");
    throw new Error(
      `Deployment failed and the previous release was restored: ${deploymentError instanceof Error ? deploymentError.message : String(deploymentError)}`,
      { cause: deploymentError },
    );
  }
  const after = await installedRelease();
  if (after?.version !== release.version || after.releaseId !== releaseId) {
    throw new Error(
      "Deployment completed without activating the requested release",
    );
  }
  await managerState.update({
    previousReleaseId: before?.releaseId ?? null,
    previousRollbackCompatible: rollbackAvailable,
    available: release,
  });
  return after;
}

async function applyRelease(operation, requestedVersion) {
  const release = await checkRelease(requestedVersion, true);
  const requiredBytes = Math.max(2 * 1024 * 1024 * 1024, release.size * 3);
  await assertDiskSpace(
    stagingRoot,
    requiredBytes,
    "Application update staging",
  );
  await assertDiskSpace(
    releaseRoot,
    requiredBytes,
    "Application release installation",
  );
  const installed = await installedRelease();
  recordVersions(operation, installed?.version, release.version);
  if (installed?.version === release.version)
    throw new Error(`v${release.version} is already installed`);
  if (installed && compareVersions(release.version, installed.version) < 0) {
    throw new Error(
      "Installing an older release requires a schema-compatible rollback or recovery from a verified pre-upgrade database and storage point",
    );
  }
  const prepared = await prepareRelease(operation, release);
  try {
    assertApplicationUpdatePath(prepared.manifest, installed?.version);
    await deployPrepared(operation, release, prepared);
  } finally {
    await rm(prepared.stage, { recursive: true, force: true });
  }
}

async function rollbackRelease(operation) {
  const state = managerState.current;
  const releaseId = state.previousReleaseId;
  if (typeof releaseId !== "string" || !/^[A-Za-z0-9._-]+$/.test(releaseId))
    throw new Error(
      `No previous known-good application release is available. ${fullRecoveryRequired}`,
    );
  if (state.previousRollbackCompatible !== true)
    throw new Error(
      "The active release does not declare its schema rollback-compatible. Recover from the verified pre-upgrade database and storage point (docs/update-recovery.md).",
    );
  const target = join(releaseRoot, releaseId);
  if (resolve(target) !== `${releaseRoot}/${releaseId}`)
    throw new Error(`Rollback release path is invalid. ${fullRecoveryRequired}`);
  if (!(await rollbackTargetAvailable(releaseId)))
    throw new Error(fullRecoveryRequired);
  const current = await installedRelease();
  const targetVersion = /^v(\d+\.\d+\.\d+(?:-rc\.\d+)?)-[a-f0-9]{12}$/.exec(releaseId)?.[1];
  recordVersions(operation, current?.version, targetVersion);
  const updater = await updaterStatus();
  if (
    !updater.running ||
    updater.pending ||
    updater.running.slotId !== updater.selectedSlotId
  )
    throw new Error("Application rollback requires a ready Updater");
  await runPrivileged(operation, {
    verb: "rollback",
    releaseId,
    expectedReleaseId: current?.releaseId,
  }, updater.running);
  const after = await installedRelease();
  if (after?.releaseId !== releaseId)
    throw new Error("Rollback did not activate the requested release");
  await managerState.update({
    previousReleaseId: current?.releaseId ?? null,
    previousRollbackCompatible: false,
  });
}

async function setPolicy(input) {
  const channel = input?.channel == null ? "stable" : String(input.channel);
  const mode = input?.mode == null ? "notify" : String(input.mode);
  if (channel !== "stable")
    throw httpError(
      400,
      "INVALID_UPDATE_CHANNEL",
      "Only the stable application channel is supported",
    );
  if (!["notify", "automatic"].includes(mode))
    throw httpError(
      400,
      "INVALID_UPDATE_MODE",
      "Update mode must be notify or automatic",
    );
  const applied = await managerState.update(async (state) => {
    requireWritableState();
    await requireActivationComplete();
    if (activeOperationId())
      throw httpError(
        409,
        "UPDATE_OPERATION_ACTIVE",
        "Update policy cannot change while an operation is running",
      );
    if (mode === "automatic") {
      const installed = await installedRelease();
      if (installed && !managedRelease(installed.version))
        throw httpError(409, "UPDATE_ACTIVATION_REQUIRED", "Finish the managed application update before enabling automatic updates");
    }
    if (input?.preflight === true && mode === "notify") {
      const next = { ...state, policy: { channel, mode } };
      await importPreflightPolicy(next);
      return next;
    }
    // An explicit save, even of notify again, consumes the same receipt.
    return { policy: { channel, mode }, policyReason: null, policyRestoreOperationId: null };
  });
  return applied.policy;
}

// Only an Apply admitted with this receipt can release the hold. The
// operation journal is durable before we change mode. Retry the same commit
// on restart or after activation, never as part of automatic admission.
async function restorePolicy(finishing = null) {
  const busy = () => activeOperation !== finishing || recoveringOperation || persistenceError();
  const observed = managerState.current;
  if (observed.policyReason !== "preflight" || observed.policy.mode !== "notify" ||
      !observed.policyRestoreOperationId || observed.policyRestoreOperationId !== observed.lastOperationId ||
      observed.lastError || busy()) return;
  let lock;
  try {
    const operation = await readOperation(observed.lastOperationId);
    if (operation?.id !== observed.lastOperationId || operation.type !== "apply" ||
        operation.status !== "succeeded" || operation.interrupted || operation.error ||
        !operation.expectedUpdater || await hasPendingUpdaterActivation()) return;
    // The recovery store is root-private. Its reader takes its own host
    // locks, so run it before acquiring the controller's mutation lock.
    await callPrivilegedHelper({ verb: "check-policy-recovery" }, () => {});
    lock = await acquireMutationLock();
    if (busy() || await hasPendingUpdaterActivation()) return;
    const installed = await installedRelease();
    if (!installed || !managedRelease(installed.version) ||
        installed.version !== operation.expectedUpdater.version ||
        installed.releaseId !== `v${installed.version}-${operation.expectedUpdater.commit.slice(0, 12)}` ||
        !updateOutcome(operation, await updaterStatus()).complete ||
        (await preflightPolicy())?.id !== observed.policyPreflightId) return;
    await managerState.update((state) => {
      if (state.policyReason !== "preflight" || state.policy.mode !== "notify" ||
          state.policyPreflightId !== observed.policyPreflightId ||
          state.lastOperationId !== operation.id || state.lastError || busy())
        return null;
      return policyChange(state, "automatic", "restore");
    });
  } catch (error) {
    if (error.code !== "MUTATION_LOCK_BUSY") console.warn("Update policy restore deferred", error);
  } finally {
    await lock?.release().catch(() => {});
  }
}

async function refreshPolicy() {
  const automatic = managerState.current.policy.mode === "automatic";
  if (!automatic) await restorePolicy();
  const release = await checkRelease();
  const installed = await installedRelease();
  if (!installed || compareVersions(release.version, installed.version) > 0) {
    if (!release.installable) {
      return {
        status: "unavailable",
        release,
        reason: release.unavailableReason,
      };
    }
    if (automatic && managerState.current.policy.mode === "automatic") {
      try {
        const operation = await startOperation(
          "automatic-apply",
          release.version,
          (value) => applyRelease(value, release.version),
        );
        return { status: "started", release, operation };
      } catch (error) {
        if (error?.code !== "UPDATE_POLICY_CHANGED") throw error;
      }
    }
    return { status: "available", release };
  }
  return { status: "up-to-date", release, installed };
}

async function startOperation(type, requestedVersion, task) {
  const deadline = globalThis.performance.now() + 60_000;
  let mutationLock;
  let operation;
  try {
    await managerState.update(async ({ policy, policyReason }) => {
      requireWritableState();
      if (activeOperationId())
        throw httpError(
          409,
          "UPDATE_OPERATION_ACTIVE",
          "Another application update operation is already running",
        );
      if (type === "automatic-apply" && policy.mode !== "automatic")
        throw httpError(
          409,
          "UPDATE_POLICY_CHANGED",
          "Automatic updates were disabled",
        );
      let lockWaitMs;
      try {
        mutationLock = await acquireStartLock(deadline);
        // Freeze the balance here. Download and verification are not lock waits.
        lockWaitMs = Math.max(0, Math.floor(deadline - globalThis.performance.now()));
      } catch (error) {
        if (error?.code === "MUTATION_LOCK_BUSY")
          throw httpError(409, "MUTATION_LOCK_BUSY", error.message);
        throw error;
      }
      await requireActivationComplete();
      // A stopped preflight releases the lock even if its timer has already restarted.
      if (type === "automatic-apply" &&
          (await optionalStat(join(policyRoot, "intent.json")) || await optionalStat(join(policyRoot, "completing"))))
        throw httpError(409, "UPDATE_POLICY_CHANGED", "Finish update preflight before automatic updates");
      if (type === "apply" || type === "automatic-apply") {
        const installed = await installedRelease();
        if (installed && !managedRelease(installed.version)) {
          if (type === "automatic-apply")
            throw httpError(409, "UPDATE_POLICY_CHANGED", "Finish the managed application update before enabling automatic updates");
          try {
            await requireTargetUpdater(installed.version, requestedVersion?.replace(/^v/, ""));
          } catch (error) {
            throw httpError(409, "UPDATE_ACTIVATION_REQUIRED", error.message);
          }
        }
      }
      operation = {
        id: `updop_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
        type,
        status: "running",
        requestedVersion,
        startedAt: new Date().toISOString(),
        mutationLock,
        lockWaitMs,
        progress: createProgress(progressSteps[type]),
      };
      startStep(operation.progress, "check", { at: operation.startedAt });
      operation.logPath = join(operationsRoot, `${operation.id}.log`);
      activeOperation = operation;
      // The journal and bounded diagnostic storage must be ready before
      // committing the operation ID or starting work.
      await saveOperation(operation);
      await cleanupOperationLogs();
      return {
        lastOperationId: operation.id, lastError: null,
        ...(policyReason === "preflight" && type === "apply"
          ? { policyRestoreOperationId: operation.id } : {}),
      };
    });
    // The admitted operation now owns the lock through task cleanup.
    mutationLock = undefined;
  } catch (error) {
    if (operation) {
      if (managerState.current.lastOperationId === operation.id) {
        // Following a visible rename, startup may need this running record.
        markOperationUnconfirmed(operation, error);
      } else {
        await rm(join(operationsRoot, `${operation.id}.json`), {
          force: true,
        }).catch(() => {});
        await rm(operation.logPath, { force: true }).catch(() => {});
      }
      activeOperation = null;
    }
    throw error;
  } finally {
    await mutationLock?.release().catch(() => {});
  }
  void activity.track(() =>
    task(operation)
      .then(() => finishOperation(operation, "succeeded", null))
      .catch(async (error) => {
        const message = error instanceof Error ? error.message : String(error);
        await appendLog(operation, `\nERROR: ${message}\n`).catch(() => {});
        if (error instanceof UpdateManagerWriteError) {
          markOperationUnconfirmed(operation, error);
          return;
        }
        try {
          await finishOperation(operation, "failed", message);
        } catch (writeError) {
          markOperationUnconfirmed(operation, writeError);
        }
      })
      .finally(async () => {
        const restartForNewCode =
          operation.status === "succeeded" &&
          ["apply", "automatic-apply", "rollback"].includes(operation.type);
        if (restartForNewCode) {
          // The locked helper has released admission. Keep the operation
          // active through reconciliation so an idle result includes policy.
          if (managerState.current.policyReason === "preflight") await restorePolicy(operation);
          try {
            await runPrivileged(operation, {
              verb: "schedule-manager-restart",
            });
          } catch (error) {
            await appendLog(
              operation,
              `Could not schedule Update Manager restart: ${error instanceof Error ? error.message : String(error)}\n`,
            ).catch(() => {});
          }
        }
        await operation.logWrite?.catch(() => {});
        await operation.mutationLock.release().catch(() => {});
        activeOperation = null;
        await cleanupOperationLogs().catch(() => {});
        lastOperationCompleted = Date.now();
      }),
  )();
  return { ...operationView(operation), progress: await progressView(operation) };
}

async function acquireStartLock(deadline) {
  // The slot permits only nonblocking flock requests.
  for (;;) {
    try {
      return await acquireMutationLock();
    } catch (error) {
      // Restore holds also use MUTATION_LOCK_BUSY. Only flock can be retried.
      if (error?.code !== "MUTATION_LOCK_BUSY" ||
          error.message !== "Another application or TeX environment mutation is already running")
        throw error;
      const remaining = deadline - globalThis.performance.now();
      if (remaining <= 0) throw error;
      await delay(Math.min(1000, remaining));
    }
  }
}

// Without the helper's record, only the last recorded step is known.
function failedStepStatus(operation) {
  return operation.helperProgress === false ? "unconfirmed" : "failed";
}

async function finishOperation(operation, status, error) {
  const finishedAt = new Date().toISOString();
  const progress = storedProgress(operation.progress);
  if (status === "succeeded") dropUnreported(progress);
  settleProgress(progress, status === "failed" ? failedStepStatus(operation) : status, finishedAt);
  await managerState.update({ lastError: error });
  await saveOperation({ ...operation, status, error, finishedAt, progress });
  Object.assign(operation, { status, error, finishedAt, progress });
}

function httpError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > 16 * 1024)
      throw httpError(413, "BODY_TOO_LARGE", "Request body is too large");
    chunks.push(bytes);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw httpError(400, "INVALID_JSON", "Request body must be JSON");
  }
}

function send(response, status, value) {
  const body = `${JSON.stringify(value)}\n`;
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  response.end(body);
}

const observeIngress = ingressStatusRelay(
  () => activationPending || activeOperationId() !== null || !!persistenceError(),
  async (signal) => {
    // An older guard could perform normal lock maintenance before its
    // legacy dispatcher rejects an unknown verb. Never send it a probe.
    const [installed, tools] = await Promise.all([
      readFile("/usr/local/libexec/privileged-runtime.py", {signal}),
      readHostToolBundle(new globalThis.URL("./host-tools.mjs", import.meta.url).pathname),
    ]);
    const slot = Buffer.from(tools["privileged-runtime.py"]);
    return installed.equals(slot) && slot.includes("def _observe_ingress_status(");
  },
  callPrivilegedHelper,
);

const server = createServer(
  activity.track(async (request, response) => {
    try {
      const authorization = request.headers.authorization;
      if (
        !authorization?.startsWith("Bearer ") ||
        !safeToken(authorization.slice(7))
      ) {
        throw httpError(
          401,
          "UNAUTHORIZED",
          "Invalid Update Manager credential",
        );
      }
      const url = new globalThis.URL(request.url ?? "/", "http://localhost");
      if (url.pathname === "/v1/ingress-status") {
        const result = await observeIngress(request);
        response.writeHead(result ? 200 : 503, {
          "Cache-Control": "no-store",
          "Content-Type": "application/json",
          "Content-Length": result?.length ?? 0,
        });
        return response.end(result ?? "");
      }
      // Cutover needs only the in-memory operation completion barrier. Avoid
      // repeatedly hashing complete slots on this latency-sensitive path.
      if (request.method === "GET" && url.pathname === "/v1/activation-state") {
        return send(response, 200, {
          activeOperationId: activeOperationId(),
          lastError:
            persistenceError()?.message ?? managerState.current.lastError,
        });
      }
      if (request.method === "GET" && url.pathname === "/v1/state") {
        const state = managerState.current;
        const operation = state.lastOperationId
          ? await readOperation(state.lastOperationId)
          : null;
        return send(response, 200, {
          ...state,
          previousRollbackCompatible:
            state.previousRollbackCompatible === true &&
            (await rollbackTargetAvailable(state.previousReleaseId)),
          persistenceError: persistenceError()?.message ?? null,
          auditOperations: await recentAuditOperations().catch(() => []),
          lastOperationOutcome: operation ? applicationOutcome(operation) : null,
          installed: await installedRelease(),
          updater: await updaterStatus(),
          toolchain: await serverToolchainStatus(),
          activeOperationId: activeOperationId(),
        });
      }
      const operationMatch = /^\/v1\/operations\/(updop_[A-Za-z0-9_-]+)$/.exec(
        url.pathname,
      );
      if (request.method === "GET" && operationMatch) {
        const operation = await operationWithLog(
          operationMatch[1],
          url.searchParams.get("includeLog") !== "0",
        );
        if (!operation)
          throw httpError(
            404,
            "UPDATE_OPERATION_NOT_FOUND",
            "Update operation was not found",
          );
        return send(response, 200, operation);
      }
      if (request.method === "POST") {
        requireWritableState();
        await confirmStartupActivation();
      }
      if (request.method === "POST" && url.pathname === "/v1/check") {
        const body = await readJson(request);
        const version =
          body.version == null || body.version === ""
            ? null
            : String(body.version);
        return send(response, 200, await checkRelease(version));
      }
      if (request.method === "POST" && url.pathname === "/v1/policy") {
        return send(response, 200, await setPolicy(await readJson(request)));
      }
      if (request.method === "POST" && url.pathname === "/v1/refresh") {
        const input = await readJson(request);
        if (input?.scheduled !== true) return send(response, 200, await refreshPolicy());
        // A list check finishes inline. Any automatic Apply has its own journal.
        const id = randomUUID().replaceAll("-", "");
        let result = "failure";
        try {
          const value = await refreshPolicy();
          result = "success";
          return send(response, 200, value);
        } finally {
          const event = { id, result, at: new Date().toISOString() };
          await managerState.update(state => ({
            refreshEvents: [...(state.refreshEvents ?? []), event].slice(-60),
          })).catch(() => console.warn("Could not save the scheduled update check"));
        }
      }
      if (request.method === "POST" && url.pathname === "/v1/apply") {
        const body = await readJson(request);
        let version =
          body.version == null || body.version === ""
            ? null
            : String(body.version);
        if (version !== null) validReleaseVersion(version.replace(/^v/, ""));
        else {
          const installed = await installedRelease();
          if (installed && !managedRelease(installed.version))
            version = (await fetchRelease(null, true)).version;
        }
        return send(
          response,
          202,
          await startOperation("apply", version, (operation) =>
            applyRelease(operation, version),
          ),
        );
      }
      if (request.method === "POST" && url.pathname === "/v1/rollback") {
        await readJson(request);
        return send(
          response,
          202,
          await startOperation("rollback", null, rollbackRelease),
        );
      }
      throw httpError(404, "NOT_FOUND", "Update Manager route not found");
    } catch (error) {
      send(response, Number.isInteger(error?.status) ? error.status : 500, {
        error: {
          code: error?.code ?? "UPDATE_MANAGER_ERROR",
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }),
);

const inheritedSocket = process.env.LISTEN_FDS !== undefined;
if (!inheritedSocket)
  try {
    const existing = await lstat(socketPath);
    if (!existing.isSocket())
      throw new Error("Refusing to replace a non-socket Update Manager path");
    await rm(socketPath);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
await mkdir(dirname(socketPath), { recursive: true, mode: 0o750 });
await new Promise((resolvePromise, reject) => {
  server.once("error", reject);
  startHttpService(server, {
    path: socketPath,
    name: "update-manager",
    activity,
    configuration: idleConfiguration,
    busyUntil: () =>
      activeOperationId() || persistenceError()
        ? Date.now() + 1000
        : lastOperationCompleted + idleConfiguration.timeoutMs,
    onListening: resolvePromise,
  });
});
if (!inheritedSocket) await chmod(socketPath, 0o660);
// A long-lived idle controller still expires diagnostics; no Actions callback
// or subsequent update is required. Startup also collects after interruption.
setInterval(() => {
  if (!activeOperation && recoveringOperation)
    void recoverInterruptedOperation().catch(() => {});
  if (!activeOperationId() && !persistenceError())
    void cleanupStagingRoot().catch(() => {});
  void cleanupOperationLogs().catch(() => {});
  void restorePolicy();
}, logPolicy.intervalMs).unref();
console.log(
  JSON.stringify({
    event: "update_manager.started",
    socketPath,
    repository,
    controllerUid: process.getuid?.(),
  }),
);
