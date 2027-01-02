#!/usr/bin/env node
import { controlService, httpServiceStatus } from "./http-services.mjs";
import { withContainerEngine } from "./on-demand-engine.mjs";
import {
  collectDocumentRequirementsInventory,
  recoveryInventory,
  recoveryDistributions,
} from "./document-requirements-inventory.mjs";
import { startHttpService, createHttpActivity } from "./http-idle-server.mjs";
import {
  activationJournalRecord,
  readManagerRecord,
  requireInitialRuntimeInventory,
  restoreActivationJournalRecord,
  serializeManagerRecord,
} from "./manager-demand.mjs";
import {
  createProgress,
  createProgressFile,
  settleProgress,
  startStep,
  storedProgress,
} from "./update-manager-state.mjs";
import { managerIdleConfiguration } from "./runtime-mode.mjs";
import {
  baseDigestIdentities,
  baseRepository,
  isBaseRevisionTag,
  periodPinStore,
  registryClient,
  revisionPinStore,
} from "./ghcr-base-publication.mjs";
import {
  readLocalBaseMetadata,
  resolveBaseIdentity,
} from "./base-native-identity.mjs";
import {
  deploymentScript,
  shellArgs,
  stageRenderer,
} from "./image-manager-recovery.mjs";
import { runCapture, runGitHubCli } from "./command-output.mjs";
import { currentPeriodTags } from "./ghcr-period-tags.mjs";
import {
  admitAdvisoryEntries,
  affectedImageWarning,
  advisoryIsFresh,
  advisoryPolicy,
  bindAdvisoryPlatforms,
  confirmAdvisoryHead,
  effectiveAdvisories,
  decideReplacement,
  fetchAdvisoryCatalog,
  hasFreshAdvisoryCheckpoint,
  needsNativeBaseIdentity,
  selectAndPrepareCandidate,
} from "./security-advisories.mjs";
import {
  effectiveNormalUpdateMode,
  freshImageUpdatePolicy,
  imageUpdatePolicyNeedsInitialization,
  installedImageUpdatePolicy,
  normalizeImageSelectors,
  normalUpdateModes,
  recordImageUpdatePolicyCheckpoint,
  restoreLegacyImageUpdatePolicy,
} from "./image-update-policy.mjs";
import { syncDirectory, writeAtomic } from "./durable-storage.mjs";
import { githubCliEnvironment } from "./github-cli.mjs";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import {
  chmod,
  chown,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";
import { parseEnv } from "node:util";
import {
  rendererRuntimeFingerprint,
  runtimeIdentity,
  snapshotDateFromRepository,
  hasTrustedRuntimeBuildProof as matchesBuildProof,
} from "./runtime-image-identity.mjs";
import {
  verifyBuilderImage,
  activeRuntimeBuilder,
} from "./runtime-builder-image.mjs";
import {
  builderEndpoint,
  preflightBuilder,
  verifyBuilderBase,
  handOverRuntime,
} from "./runtime-builder.mjs";
import { retryImagePull } from "./image-pull.mjs";
import {
  backupIsRunning,
  createStartCheck,
  verificationIsRunning,
  decideStart,
  imageRecords,
  readWorkRecords,
  saveWorkRecord,
} from "./management-work.mjs";
import { acquireMutationLock } from "./mutation-lock.mjs";
import { readWorkerHealth } from "./worker-health.mjs";
import {
  eligibleManagedImage,
  imageCleanupPolicy,
  imageCleanupProbeInterval,
  retainedPreviewRuntimeIds,
  tryPreviewRuntimeLock,
} from "./image-cleanup-policy.mjs";
import {
  boundedIntegerEnvironment,
  loadRestoreSettings,
  validPortEnvironment,
} from "./environment.mjs";

const guardedRecovery = Boolean(
  globalThis[Symbol.for("latex-renderer.runRecovery")],
);
if (
  ["--restore-runtime", "--confirm-initial-runtime"].includes(process.argv[2])
)
  await loadRestoreSettings();

const host = process.env.IMAGE_MANAGER_HOST ?? "127.0.0.1";
const idleConfiguration = managerIdleConfiguration();
const activity = createHttpActivity();
let lastOperationCompleted = Date.now();
const command = process.argv[2];
const emptyRuntimeImage = `sha256:${"0".repeat(64)}`;
const startupRebuild = command === "--restore-runtime";
const coldRestore = startupRebuild && process.argv.includes("--cold");
const bootstrapInitialRuntime =
  coldRestore && process.argv.includes("--bootstrap-initial-runtime");
const confirmingInitialRuntime = command === "--confirm-initial-runtime";
const preparingInitialRuntime = command === "--prepare-initial-runtime";
if (
  (startupRebuild || confirmingInitialRuntime || preparingInitialRuntime) &&
  process.geteuid?.() !== 0
)
  throw new Error("Offline Runtime operations require root");
const deferRebuild = startupRebuild && process.argv.includes("--defer-rebuild");
const overrideSecurityUpdate =
  startupRebuild && process.argv.includes("--override-security-update");
const reconcileLegacy =
  startupRebuild && process.argv.includes("--reconcile-legacy");
const restoreLockHeld = process.env.LATEX_RENDERER_RESTORE_LOCK_HELD === "1";
const deferredStartup = coldRestore && deferRebuild && !reconcileLegacy;
if (startupRebuild) {
  const flags = process.argv.slice(3);
  if (
    flags.some(
      (flag) =>
        ![
          "--cold",
          "--override-security-update",
          "--defer-rebuild",
          "--reconcile-legacy",
          "--bootstrap-initial-runtime",
        ].includes(flag),
    ) ||
    new Set(flags).size !== flags.length ||
    (deferRebuild && (!coldRestore || overrideSecurityUpdate)) ||
    (reconcileLegacy && !deferRebuild) ||
    (flags.includes("--bootstrap-initial-runtime") &&
      (!coldRestore || deferRebuild || overrideSecurityUpdate))
  )
    throw new Error(
      "Usage as root: image-manager.mjs --restore-runtime [--cold] [--override-security-update] or --restore-runtime --cold [--defer-rebuild [--reconcile-legacy] | --bootstrap-initial-runtime]",
    );
}
const cleanupPolicy = imageCleanupPolicy(process.env);
const port = validPortEnvironment(process.env, "IMAGE_MANAGER_PORT", 3110);
const tokenFile =
  process.env.IMAGE_MANAGER_TOKEN_FILE ??
  "/etc/latex-renderer/secrets/image-manager-token";
const rendererEnv =
  process.env.RENDERER_ENV_FILE ?? "/etc/latex-renderer/renderer.env";
const repoRoot =
  process.env.IMAGE_MANAGER_REPO_ROOT ?? "/opt/latex-renderer/current";
const stateRoot =
  process.env.IMAGE_MANAGER_STATE_ROOT ??
  "/var/lib/latex-renderer-image-manager";
const workerDockerConfig =
  process.env.DOCKER_CONFIG ?? join(stateRoot, "docker-config");
const dockerBuildProxyPath = "/etc/latex-renderer/docker-build-proxies.json";
const dockerBuildProxyKeys = {
  httpProxy: "HTTP_PROXY",
  httpsProxy: "HTTPS_PROXY",
  noProxy: "NO_PROXY",
  ftpProxy: "FTP_PROXY",
  allProxy: "ALL_PROXY",
};
const maxDockerConfigBytes = 64 * 1024;
const environmentRoot =
  process.env.RENDERER_ENVIRONMENT_ROOT ??
  "/var/lib/latex-renderer/environment";
const workerUser = process.env.RENDERER_WORKER_USER ?? "latex-render-worker";
const imageRepository =
  process.env.TEXLIVE_IMAGE_REPOSITORY ??
  "ghcr.io/n624-dev/latex-renderer-texlive";
const fetchTimeoutMs = boundedIntegerEnvironment(
  process.env,
  "IMAGE_MANAGER_FETCH_TIMEOUT_MS",
  30_000,
  1_000,
  120_000,
);
const baseMetadataTimeoutMs = 10_000;
const baseExportTimeoutMs = boundedIntegerEnvironment(
  process.env,
  "IMAGE_MANAGER_BASE_EXPORT_TIMEOUT_MS",
  300_000,
  1_000,
  600_000,
);
const advisoryMaxAgeMs =
  boundedIntegerEnvironment(
    process.env,
    "IMAGE_MANAGER_ADVISORY_MAX_AGE_SECONDS",
    259_200,
    60,
    604_800,
  ) * 1000;
const maxOperationLogBytes = boundedIntegerEnvironment(
  process.env,
  "IMAGE_MANAGER_MAX_OPERATION_LOG_BYTES",
  4 * 1024 * 1024,
  64 * 1024,
  64 * 1024 * 1024,
);
const ghcrPath = imageRepository.replace(/^ghcr\.io\//, "");
const [ghcrOwner, ...ghcrNameParts] = ghcrPath.split("/");
const ghcrName = ghcrNameParts.join("/");
if (!["127.0.0.1", "::1"].includes(host))
  throw new Error("IMAGE_MANAGER_HOST must be a loopback address");
if (
  !/^ghcr\.io\/[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:[._/-]+[a-z0-9]+)*$/.test(
    imageRepository,
  )
)
  throw new Error("TEXLIVE_IMAGE_REPOSITORY must point to ghcr.io/owner/name");

if (!/^[a-z_][a-z0-9_-]{0,30}\$?$/i.test(workerUser))
  throw new Error("Invalid renderer worker account name");
requireAbsolutePath(stateRoot);
requireAbsolutePath(workerDockerConfig);
const workerUid = Number(
  (await runCapture("/usr/bin/id", ["-u", "--", workerUser])).trim(),
);
if (
  !Number.isSafeInteger(workerUid) ||
  workerUid < 1 ||
  workerUid >= 2 ** 32 - 1
)
  throw new Error("Could not resolve renderer worker uid");
const workerGid = Number(
  (await runCapture("/usr/bin/id", ["-g", "--", workerUser])).trim(),
);
if (
  !Number.isSafeInteger(workerGid) ||
  workerGid < 1 ||
  workerGid >= 2 ** 32 - 1
)
  throw new Error("Could not resolve renderer worker gid");
const workerPasswd = (
  await runCapture("/usr/bin/getent", ["--", "passwd", workerUser])
)
  .trim()
  .split(":");
const workerHome = workerPasswd[5];
requireAbsolutePath(workerHome);
const runtimeDir = `/run/user/${workerUid}`;
const dockerHost = `unix://${runtimeDir}/docker.sock`;
async function managerBuildEnabled() {
  const contents = await readFile(rendererEnv, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  const setting = parseEnv(contents).RENDERER_MANAGER_BUILDER;
  if (setting !== undefined && !["true", "false"].includes(setting))
    throw new Error("Invalid Runtime builder setting");
  return setting === "true";
}
// Each operation snapshots the setting under the same host lock as setup.
let managerBuild = await managerBuildEnabled();
function hasTrustedRuntimeBuildProof(runtime, base, required = managerBuild) {
  return (
    matchesBuildProof(runtime, base) &&
    (!required || activeRuntimeBuilder(runtime) === "manager")
  );
}

const activationJournalPath = join(stateRoot, "activation-journal.json");

// Acquire before reading or initializing state. Deployment and initial setup
// already hold the lock while publishing the inventory.
async function offlineMutationLock() {
  if (
    restoreLockHeld ||
    !(startupRebuild || confirmingInitialRuntime || preparingInitialRuntime)
  )
    return null;
  // ExecStartPre can be waiting on the very operation that started the unit.
  const waitSeconds = deferredStartup ? 1 : 30;
  try {
    return await acquireMutationLock(
      startupRebuild ? { waitSeconds } : undefined,
    );
  } catch (error) {
    if (!startupRebuild || error.code !== "MUTATION_LOCK_BUSY") throw error;
  }

  const finishBusy = (reason, status = 75) => {
    console.error(
      `Host mutation lock still busy after ${waitSeconds}s. ${reason}`,
    );
    process.exit(status);
  };
  if (await readActivationJournal()) {
    // Only the live manager can finish recovery after its consumers start.
    if (deferredStartup)
      finishBusy(
        "The Image Manager will handle pending activation recovery.",
        0,
      );
    finishBusy("Runtime activation recovery is pending");
  }
  if (bootstrapInitialRuntime)
    finishBusy("Initial Runtime publication is pending");
  const configured = rendererImageFromEnv(await readFile(rendererEnv, "utf8"));
  if (deferredStartup && !/^sha256:[a-f0-9]{64}$/.test(configured))
    throw new Error("Configured Runtime must be one immutable image ID");
  if (deferredStartup && configured === emptyRuntimeImage)
    finishBusy(
      "No Runtime image is configured yet. Skipping inventory restoration.",
      0,
    );
  let reason =
    "Verified the existing Runtime inventory for the configured image.";
  try {
    await requireInitialRuntimeInventory(environmentRoot, configured, {
      uid: process.getuid(),
      gid: workerGid,
    });
  } catch (error) {
    if (!deferredStartup)
      finishBusy(
        `Runtime inventory is unavailable for the configured image. ${error.message}`,
      );
    reason =
      "Runtime inventory is unavailable. Starting Image Manager with the configured image.";
  }
  await inspectRuntimeImage(configured, undefined, { timeoutMs: 10_000 });
  finishBusy(reason, 0);
}
const offlineLock = await offlineMutationLock();
// Only fresh setup owns this lock here. A replacement requested during
// installation recovery runs inside the parent's guarded transaction.
if (preparingInitialRuntime && offlineLock) {
  try {
    const { installationJournal } = await import("./server-install-files.mjs");
    await installationJournal.checkSetupJournals();
  } catch (error) {
    await offlineLock.release();
    throw error;
  }
}
await mkdir(stateRoot, { recursive: true, mode: 0o750 });
const token = (await readFile(tokenFile, "utf8")).trim();
if (token.length < 32) throw new Error("Image manager token is too short");
await mkdir(workerDockerConfig, { recursive: true, mode: 0o700 });
await chown(workerDockerConfig, workerUid, workerGid);
await chmod(workerDockerConfig, 0o700);
// Deployment invokes cold restore from a root shell. Match the
// service group when atomically replacing renderer.env and the inventory.
if (startupRebuild && process.geteuid?.() === 0) process.setgid(workerGid);
await mkdir(environmentRoot, { recursive: true, mode: 0o750 });
if (startupRebuild) {
  if (!(await lstat(environmentRoot)).isDirectory())
    throw new Error("Runtime inventory must use a real directory");
  await chmod(environmentRoot, 0o750);
  await chown(environmentRoot, 0, workerGid);
}
if (process.geteuid?.() === 0) await migrateDockerBuildProxies();
const statePath =
  process.env.IMAGE_MANAGER_STATE_FILE ?? join(stateRoot, "state.json");
const operationsRoot = join(stateRoot, "operations");
const progressFile = createProgressFile(join(stateRoot, "progress.json"), {
  readFile,
  writeFile,
});
const legacyMigrationMarker = join(stateRoot, "migrate-legacy-languages");
await mkdir(operationsRoot, { recursive: true, mode: 0o750 });

const emptyState = () => ({
  version: 1,
  desired: {
    selector: { mode: "latest", value: null },
    languages: [],
    autoUpdate: false,
    normalAutoUpdateMode: null,
    securityAutoUpdateEnabled: null,
    countryOverride: null,
  },
  current: null,
  previous: null,
  lastOperationId: null,
  lastApplyError: null,
  updatedAt: new Date().toISOString(),
});

const startupLock = command
  ? null
  : await acquireMutationLock().catch((error) => {
      if (error.code !== "MUTATION_LOCK_BUSY") throw error;
      return null;
    });
let state = await loadState(Boolean(command || startupLock));
const operations = new Map();
let activeOperationId = null;
let languageCache = null;
const interruptedActivation = await readActivationJournal();
let activationRecoveryPending = interruptedActivation !== null;
let quiescing = false;
let mutationGate = Promise.resolve();
if (!interruptedActivation && (command || startupLock)) {
  await restoreImageUpdateState();
  await recoverInterruptedOperation();
  await seedCurrentRuntimeIfNeeded();
}
await startupLock?.release();

async function loadState(writable = true) {
  let stored = null;
  try {
    stored = JSON.parse(await readFile(statePath, "utf8"));
    if (!stored || typeof stored !== "object" || Array.isArray(stored))
      throw new Error("Invalid Image Manager state");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const initial = emptyState();
  const desired = { ...initial.desired, ...stored?.desired };
  // v1.2.x stored this opt-in fallback. Derived Runtimes are always local now.
  delete desired.runtimeBuildIfMissing;
  const loaded = { ...initial, ...stored, desired };
  let setupPolicy = null;
  if (imageUpdatePolicyNeedsInitialization(stored, bootstrapInitialRuntime)) {
    const environment = await readFile(rendererEnv, "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    });
    const values = parseEnv(environment);
    const placeholder =
      bootstrapInitialRuntime && values.RENDERER_IMAGE === emptyRuntimeImage;
    if (imageUpdatePolicyNeedsInitialization(stored, placeholder))
      setupPolicy =
        installedImageUpdatePolicy(values) ??
        (placeholder ? freshImageUpdatePolicy : null);
    if (setupPolicy) Object.assign(desired, setupPolicy);
  }
  const checkpoint = loaded.securityCatalog;
  const migrateAdmissions = checkpoint && !checkpoint.admittedAdvisoryIds;
  if (migrateAdmissions)
    checkpoint.admittedAdvisoryIds = await recoverAdvisoryAdmissions(loaded);
  if (writable && (!stored || setupPolicy || migrateAdmissions))
    await persistState(loaded);
  return loaded;
}

async function recoverAdvisoryAdmissions({
  securityCatalog: checkpoint,
  securityCheck,
}) {
  const checkedAt =
    securityCheck?.checkpointDigest === checkpoint.digest
      ? Date.parse(securityCheck.checkedAt)
      : NaN;
  const admitted = new Set(
    admitAdvisoryEntries(
      checkpoint.catalog,
      undefined,
      Number.isFinite(checkedAt) ? checkedAt : Date.now(),
    ),
  );
  const pending = new Map(
    checkpoint.catalog.advisories
      .filter((entry) => !admitted.has(entry.id))
      .map((entry) => [entry.id, entry]),
  );
  if (!pending.size) return [...admitted];
  // The last check may have revisited the same checkpoint after expiry.
  // Recover warnings from operation records created while the entry was valid.
  for (const file of await readdir(operationsRoot)) {
    if (!/^imgop_\d{13}_[a-z0-9]{1,16}\.json$/.test(file)) continue;
    const op = await readManagerRecord(join(operationsRoot, file)).catch(
      () => null,
    );
    if (
      op?.id !== file.slice(0, -5) ||
      !Array.isArray(op.runningAffectedImage?.advisoryIds)
    )
      continue;
    for (const id of op.runningAffectedImage.advisoryIds) {
      const entry = pending.get(id);
      if (entry && advisoryIsFresh(entry, Date.parse(op.startedAt))) {
        admitted.add(id);
        pending.delete(id);
      }
    }
    if (!pending.size) break;
  }
  return [...admitted];
}

async function restoreImageUpdateState(interruptedOperationId) {
  const next = await restoreLegacyImageUpdatePolicy(
    normalizeImageSelectors(state),
    operationsRoot,
    interruptedOperationId,
  );
  if (next === state) return;
  await persistState(next);
  state = next;
}

function cloneState(value = state) {
  // State holds only JSON values. A structured clone copies each field
  // separately, so diagnostic text never becomes part of another field.
  return globalThis.structuredClone(value);
}

async function persistState(value = state, onRename) {
  recordImageUpdatePolicyCheckpoint(value);
  value.updatedAt = new Date().toISOString();
  await writeAtomic(statePath, serializeManagerRecord(value), 0o640, onRename);
}

function syncParent(path) {
  return syncDirectory(dirname(path));
}

async function clearActivationJournal() {
  await rm(activationJournalPath, { force: true });
  await syncParent(activationJournalPath);
}

async function serializeMutation(task) {
  const previous = mutationGate;
  let release;
  mutationGate = new Promise((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await task();
  } finally {
    release();
  }
}

function requireAbsolutePath(path) {
  if (
    typeof path !== "string" ||
    !/^\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/.test(path) ||
    normalize(path) !== path
  )
    throw new Error("Invalid absolute deployment path");
  return path;
}

function requireImageReference(reference) {
  // One anchored allowlist test guards the returned value. A value starting
  // with "sha256:" must be a complete image ID, never a repository name.
  if (
    typeof reference === "string" &&
    reference.length <= 512 &&
    /^(?:sha256:[a-f0-9]{64}|(?!sha256:)(?:(?:[a-z0-9.-]+(?::[0-9]{1,5})?)\/)?[a-z0-9]+(?:[._/-]+[a-z0-9]+)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@sha256:[a-f0-9]{64})?)$/.test(
      reference,
    )
  )
    return reference;
  throw new Error("Invalid Docker image reference");
}

function requireSnapshotRepository(value) {
  const repositoryUrl = URL.canParse(value) && new URL(value);
  if (
    !repositoryUrl ||
    !["http:", "https:"].includes(repositoryUrl.protocol) ||
    repositoryUrl.username ||
    repositoryUrl.password ||
    repositoryUrl.search ||
    repositoryUrl.hash ||
    !/^https?:\/\/[A-Za-z0-9._:[\]%-]+(?:\/[A-Za-z0-9._~%-]+)*\/?$/.test(value)
  )
    throw new Error("Invalid TeX Live snapshot repository");
  return value;
}

function safeToken(received) {
  const a = Buffer.from(received ?? "");
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function withPrivilegedDocker(task) {
  // The daemon belongs to the worker. The root client's configuration and
  // Buildx state must be private, so Docker discovers only system CLI plugins.
  const stage = await mkdtemp(join(operationsRoot, "docker-client-"));
  try {
    return await task({
      ...process.env,
      PATH: "/usr/local/bin:/usr/bin:/bin",
      HOME: stage,
      XDG_CONFIG_HOME: stage,
      XDG_RUNTIME_DIR: runtimeDir,
      DOCKER_HOST: dockerHost,
      DOCKER_CONFIG: stage,
      DOCKER_CONTEXT: "",
      DOCKER_DEFAULT_PLATFORM: "",
      DOCKER_BUILDKIT: "1",
      BUILDX_CONFIG: join(stage, "buildx"),
      BUILDX_BUILDER: "",
      BUILDKIT_HOST: "",
      RUNTIME_BUILDX_BUILDER: "",
    });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

function migratedBuildProxyValue(key, value) {
  if (typeof value !== "string" || !value || value.length > 4096) return null;
  if (key === "noProxy") {
    // Host patterns, IPv4/IPv6, optional ports, and CIDR ranges.
    const entries = value
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    return entries.every((entry) =>
      /^(?:[\w.*-]+|\[[\da-f:.]+\]|[\da-f:.]+)(?::\d{1,5}|\/\d{1,3})?$/i.test(
        entry,
      ),
    )
      ? entries.join(",")
      : null;
  }
  // Copy proxy endpoints only. User info, paths, queries and fragments can carry credentials.
  if (/[^ -~]/.test(value)) return null;
  const endpoint =
    /^(?:(?:https?|ftp|socks(?:4a?|5h?)?):\/\/)?([\w.-]+|\[[\da-f:.]+\])(?::(\d{1,5}))?\/?$/i.exec(
      value,
    );
  if (!endpoint) return null;
  const [, hostname, port] = endpoint;
  return URL.canParse(`http://${hostname}${port ? `:${port}` : ""}`)
    ? value
    : null;
}

async function readWorkerDockerProxies(path, source) {
  try {
    requireAbsolutePath(path);
    const info = await stat(path).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!info) return;
    if (!info.isFile() || info.size > maxDockerConfigBytes)
      throw new Error("Docker client config must be a bounded regular file");
    // Read as the worker even if its config path changes after the stat.
    const contents = await runCapture(
      "/usr/bin/head",
      ["-c", String(maxDockerConfigBytes + 1), "--", path],
      {
        uid: workerUid,
        gid: workerGid,
        env: {},
        timeoutMs: 3_000,
        maxOutputBytes: maxDockerConfigBytes,
      },
    );
    return JSON.parse(contents).proxies;
  } catch {
    console.warn(
      `Docker build proxy migration skipped unreadable or invalid ${source}`,
    );
  }
}

async function migrateDockerBuildProxies() {
  const existing = await lstat(dockerBuildProxyPath).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (existing) return;

  const managerConfig = join(workerDockerConfig, "config.json");
  const homeConfig = join(workerHome, ".docker", "config.json");
  const paths = [["Image Manager Docker config", managerConfig]];
  if (managerConfig !== homeConfig)
    paths.push(["worker home Docker config", homeConfig]);
  const sources = [];
  for (const [source, path] of paths) {
    const config = await readWorkerDockerProxies(path, source);
    // Docker selects an exact daemon scope in place of that file's default.
    const scope =
      config && Object.hasOwn(config, dockerHost) ? dockerHost : "default";
    const settings = config?.[scope];
    if (settings && typeof settings === "object" && !Array.isArray(settings))
      sources.push([`${scope}, ${source}`, settings]);
  }
  const deployment = parseEnv(
    await readFile(rendererEnv, "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    }),
  );
  const settings = {};
  const migrated = [];
  for (const [key, variable] of Object.entries(dockerBuildProxyKeys)) {
    const candidates = [
      ...sources.map(([source, config]) => [source, config[key]]),
      [
        "renderer.env",
        deployment[variable] ?? deployment[variable.toLowerCase()],
      ],
      [
        "process environment",
        process.env[variable] ?? process.env[variable.toLowerCase()],
      ],
    ];
    for (const [source, value] of candidates) {
      if (value === undefined || value === "") continue;
      const validated = migratedBuildProxyValue(key, value);
      if (validated === null) {
        console.warn(
          `Docker build proxy migration skipped invalid or credentialed ${key} (${source})`,
        );
        continue;
      }
      if (!validated) continue;
      settings[key] = validated;
      migrated.push(`${key} (${source})`);
      break;
    }
  }
  const proxies = Object.keys(settings).length ? { default: settings } : {};

  const parent = dirname(dockerBuildProxyPath);
  const directory = await lstat(parent);
  if (!directory.isDirectory() || directory.uid !== 0 || directory.mode & 0o022)
    throw new Error(
      "Docker build proxy migration requires a root-owned configuration directory",
    );
  const stage = await mkdtemp(join(parent, "docker-build-proxies-"));
  try {
    const path = join(stage, "config.json");
    await writeFile(path, `${JSON.stringify({ proxies }, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
      flush: true,
    });
    try {
      await link(path, dockerBuildProxyPath);
    } catch (error) {
      if (error.code === "EEXIST") return;
      throw error;
    }
    await syncDirectory(parent);
    console.error(
      `Initialized ${dockerBuildProxyPath}: ${migrated.join(", ") || "no eligible proxy settings"}`,
    );
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function configureDockerBuildProxies(directory) {
  const file = await open(
    dockerBuildProxyPath,
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
  ).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!file) return;
  let config;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== 0 || info.size > maxDockerConfigBytes)
      throw new Error(
        "Docker build proxy configuration must be a root-owned regular file within the size limit",
      );
    if (info.mode & 0o077)
      throw new Error(
        `Docker build proxy configuration must be private to root. Set permissions to 0600 on ${dockerBuildProxyPath}`,
      );
    const contents = await file.readFile("utf8");
    try {
      config = JSON.parse(contents);
    } catch {
      throw new Error("Invalid Docker build proxy configuration JSON");
    }
  } finally {
    await file.close();
  }
  const proxies = {};
  for (const scope of ["default", dockerHost]) {
    const settings = config?.proxies?.[scope];
    if (settings === undefined) continue;
    if (!settings || typeof settings !== "object" || Array.isArray(settings))
      throw new Error(
        `Docker build proxy settings for ${scope} must be an object`,
      );
    proxies[scope] = {};
    for (const key of Object.keys(dockerBuildProxyKeys)) {
      if (!Object.hasOwn(settings, key)) continue;
      const value = settings[key];
      if (typeof value !== "string")
        throw new Error(`Docker build proxy setting ${key} must be a string`);
      proxies[scope][key] = value;
    }
  }
  if (Object.keys(proxies).length)
    await writeFile(
      join(directory, "config.json"),
      JSON.stringify({ proxies }),
      { mode: 0o600, flag: "wx" },
    );
}

function fetchWithTimeout(url, init = {}) {
  return globalThis.fetch(url, {
    ...init,
    signal: init.signal ?? globalThis.AbortSignal.timeout(fetchTimeoutMs),
  });
}

async function runLogged(op, command, args, options = {}) {
  await appendLog(op, `$ ${command} ${args.join(" ")}\n`);
  const child = spawn(command, command === "/bin/sh" ? shellArgs(args) : args, {
    env: options.env ?? {
      ...process.env,
      PATH: "/usr/local/bin:/usr/bin:/bin",
    },
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const consume = async (stream, onData) => {
    for await (const chunk of stream) {
      onData?.(String(chunk));
      await appendLog(op, String(chunk));
    }
  };
  const closed = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  try {
    const [code] = await Promise.all([
      closed,
      consume(child.stdout),
      consume(child.stderr, options.onStderr),
    ]);
    if (code !== 0) throw new Error(`${command} exited with code ${code}`);
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  }
}

function dockerRunuserArgs(args) {
  return [
    "-u",
    workerUser,
    "--",
    "/usr/bin/env",
    `HOME=${workerHome}`,
    `XDG_RUNTIME_DIR=${runtimeDir}`,
    `DOCKER_HOST=${dockerHost}`,
    `DOCKER_CONFIG=${process.env.DOCKER_CONFIG ?? join(workerHome, ".docker")}`,
    // Older root-run builds may have left private metadata in buildx/.
    `BUILDX_CONFIG=${join(workerHome, ".docker", "buildx-worker")}`,
    "/usr/bin/docker",
    ...args,
  ];
}

async function dockerCapture(args, trustedEnv, options = {}) {
  if (restoreLockHeld && deferredStartup)
    options = { timeoutMs: 120_000, ...options };
  return withContainerEngine(() =>
    trustedEnv
      ? runCapture("/usr/bin/docker", args, { ...options, env: trustedEnv })
      : runCapture("/usr/sbin/runuser", dockerRunuserArgs(args), options),
  );
}

async function dockerLogged(op, args) {
  return withContainerEngine(() =>
    runLogged(op, "/usr/sbin/runuser", dockerRunuserArgs(args)),
  );
}

async function dockerPull(op, ref) {
  beginStep(op, "pull");
  return withContainerEngine(() =>
    retryImagePull(
      (onStderr) =>
        runLogged(op, "/usr/sbin/runuser", dockerRunuserArgs(["pull", ref]), {
          onStderr,
        }),
      { report: (message) => appendLog(op, message) },
    ),
  );
}

function redactLog(text) {
  return String(text)
    .replace(
      /((?:authorization|password|secret|token|credential)[=:][ \t]*)[^\s]+/gi,
      "$1[REDACTED]",
    )
    .replace(/\b(?:gh[oprsu]_|github_pat_)[A-Za-z0-9_]+\b/g, "[REDACTED]");
}

function appendLog(op, text) {
  const write = (op.logWrite ?? Promise.resolve()).then(async () => {
    const marker = Buffer.from("\n[LOG_LIMIT_REACHED]\n");
    const bytes = Buffer.from(redactLog(text));
    const handle = await open(op.logPath, "a+", 0o640);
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
  op.logWrite = write.catch(() => {});
  return write;
}

// Steps for display. Image cleanup and offline work record none.
const runtimeSteps = ["check", "pull", "build", "verify", "switch", "health"];
const progressSteps = {
  apply: runtimeSteps,
  reconcile: runtimeSteps,
  refresh: runtimeSteps,
  rollback: runtimeSteps,
  revalidate: ["verify"],
};

function beginStep(op, id, previous) {
  if (!op?.progress) return;
  startStep(op.progress, id, { previous });
  void progressFile.save(op.id, op.progress);
}

function operationView(op) {
  return {
    id: op.id,
    type: op.type,
    status: op.status,
    startedAt: op.startedAt,
    finishedAt: op.finishedAt ?? null,
    error: op.error ?? null,
    ...(op.updateReason ? { updateReason: op.updateReason } : {}),
    ...(op.securityUpdate ? { securityUpdate: op.securityUpdate } : {}),
    ...(op.activeSecurityUpdate
      ? { activeSecurityUpdate: op.activeSecurityUpdate }
      : {}),
    ...(op.securityUpdateOutcomes
      ? { securityUpdateOutcomes: op.securityUpdateOutcomes }
      : {}),
    ...(op.securityActivationTarget
      ? { securityActivationTarget: op.securityActivationTarget }
      : {}),
    ...(op.securityActivationBlocked
      ? { securityActivationBlocked: true }
      : {}),
    ...(op.keptConfiguredRuntime ? { keptConfiguredRuntime: true } : {}),
    ...(op.securityOverride ? { securityOverride: op.securityOverride } : {}),
    ...(op.runningAffectedImage
      ? { runningAffectedImage: op.runningAffectedImage }
      : {}),
    ...(op.progress ? { progress: op.progress } : {}),
  };
}

function operationMetaPath(id) {
  return join(operationsRoot, `${id}.json`);
}

async function saveOperation(op) {
  await writeAtomic(
    operationMetaPath(op.id),
    serializeManagerRecord(operationView(op)),
    0o640,
  );
}

async function loadOperation(id) {
  const live = operations.get(id);
  if (live) return live;
  try {
    const saved = JSON.parse(await readFile(operationMetaPath(id), "utf8"));
    return { ...saved, logPath: join(operationsRoot, `${id}.log`) };
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

// Newest first. The operation ID starts with its creation time.
async function listOperations(limit = 50) {
  const ids = (await readdir(operationsRoot))
    .filter((file) => /^imgop_\d{13}_[a-z0-9]{1,16}\.json$/.test(file))
    .map((file) => file.slice(0, -5))
    .sort()
    .reverse()
    .slice(0, limit);
  const items = [];
  for (const id of ids) {
    // Retention can remove a record between the listing and this read.
    const op =
      operations.get(id) ??
      (await readManagerRecord(operationMetaPath(id)).catch(() => null));
    if (op?.id === id)
      items.push({
        ...operationView(op),
        progress: storedProgress(op.progress),
      });
  }
  return { items };
}

async function readLogTail(path, maxBytes = 100_000) {
  try {
    const info = await stat(path);
    if (info.size === 0) return "";
    const length = Math.min(info.size, maxBytes);
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(
        buffer,
        0,
        length,
        Math.max(0, info.size - length),
      );
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error?.code === "ENOENT") return "";
    throw error;
  }
}

async function operationWithLog(op) {
  const progress = storedProgress(op.progress);
  return {
    ...operationView(op),
    progress: progress && { ...progress, observedAt: new Date().toISOString() },
    log: await readLogTail(op.logPath),
  };
}

function rendererImageFromEnv(contents) {
  const assignments = contents.match(/^RENDERER_IMAGE=.*$/gm);
  if (assignments && assignments.length > 1)
    throw new Error("Runtime configuration has duplicate image assignments");
  const image = assignments?.[0].slice("RENDERER_IMAGE=".length).trim();
  return image ? requireImageReference(image) : "";
}

async function readActivationJournal() {
  let journal;
  try {
    journal = await readManagerRecord(activationJournalPath);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  if (
    ![1, 2].includes(journal?.version) ||
    !/^sha256:[a-f0-9]{64}$/.test(journal?.newImageId ?? "") ||
    !journal.previousState ||
    !journal.nextState ||
    !/^imgop_[A-Za-z0-9_-]+$/.test(journal.operationId ?? "") ||
    journal.previousState.lastOperationId !== journal.operationId ||
    journal.nextState.current?.runtimeImageId !== journal.newImageId ||
    typeof journal.oldEnv !== "string"
  )
    throw new Error("Image activation journal is invalid");
  return restoreActivationJournalRecord(journal);
}

async function recoverPendingActivation(journal) {
  const configured = rendererImageFromEnv(await readFile(rendererEnv, "utf8"));
  const oldImage = rendererImageFromEnv(journal.oldEnv);
  if (
    !oldImage ||
    (configured !== oldImage && configured !== journal.newImageId)
  )
    throw new Error(
      "Image activation recovery found unexpected Runtime configuration",
    );
  if (
    journal.previousState.current?.runtimeImageId &&
    journal.previousState.current.runtimeImageId !== oldImage
  )
    throw new Error(
      "Image activation journal does not identify the previous Runtime",
    );
  if (
    state.current &&
    state.current.runtimeImageId !== oldImage &&
    state.current.runtimeImageId !== journal.newImageId
  )
    throw new Error("Image activation recovery found unexpected Runtime state");
  // The process can stop after the env rename but before its directory sync.
  await syncParent(rendererEnv);

  const intended = journal.nextState.current;

  if (
    configured === journal.newImageId &&
    activationCommitted(journal.operationId, {
      baseDigest: intended.baseDigest ?? null,
      runtimeImageId: journal.newImageId,
    })
  ) {
    await verifyWorkerCopy(intended.runtimeBuildProof, configured);
    if (!coldRestore) {
      await restartRendererConsumers(oldImage === emptyRuntimeImage);
      await verifyRendererConsumers(configured);
    }
    await recoverInterruptedOperation();
    // A process restart can see a state rename whose parent was never synced.
    // A finished operation causes recoverInterruptedOperation to skip writing.
    await syncParent(statePath);
    await clearActivationJournal();
    return;
  }

  if (oldImage === emptyRuntimeImage) {
    // The placeholder cannot run. A visible candidate passed its gate before
    // the env rename. A visible placeholder may be a half-finished rollback.
    if (configured === journal.newImageId) {
      await verifyWorkerCopy(intended.runtimeBuildProof, configured);
      await dockerCapture([
        "image",
        "inspect",
        requireImageReference(configured),
      ]);
      await writeInventory(
        await collectInventory(configured, intended.engineCapabilities),
        configured,
      );
      state = { ...journal.nextState, securityCatalog: state.securityCatalog };
      recordSecurityDecision(state);
      await persistState();
      if (!coldRestore) {
        await restartRendererConsumers(true);
        await verifyRendererConsumers(configured);
      }
    } else {
      if (!coldRestore) stopInitialRuntimeConsumers();
      // There is no derived inventory for an unconfigured installation.
      await restoreInventory({});
      state = {
        ...journal.previousState,
        securityCatalog: state.securityCatalog,
      };
      await persistState();
    }
    await recoverInterruptedOperation();
    await clearActivationJournal();
    return;
  }

  await verifyWorkerCopy(
    journal.previousState.current?.runtimeBuildProof,
    oldImage,
  );
  await dockerCapture(["image", "inspect", requireImageReference(oldImage)]);
  const inventory = await collectInventory(
    oldImage,
    journal.previousState.current?.engineCapabilities,
  );
  const env = await readFile(rendererEnv, "utf8");
  if (rendererImageFromEnv(env) !== configured)
    throw new Error("Runtime configuration changed during activation recovery");
  // Preserve unrelated settings configured since the original operation.
  if (configured !== oldImage) {
    await writeAtomic(rendererEnv, rendererEnvWithImage(env, oldImage), 0o640);
  }
  await writeInventory(inventory, oldImage);
  // Even if renderer.env already contains the old image, a crash may have
  // interrupted the previous restore before live consumers were restarted.
  if (!coldRestore) {
    await restartRendererConsumers();
    await verifyRendererConsumers(oldImage);
  }
  // Head confirmation can revoke the checkpoint after the journal is written.
  // Roll back the Runtime without reviving an older checkpoint authorization.
  const retry = state.securityRetry;
  state = {
    ...journal.previousState,
    securityCatalog: state.securityCatalog,
    ...(retry && retry.baseDigest === journal.previousState.current?.baseDigest
      ? { securityRetry: retry }
      : {}),
  };
  if (state.securityCatalog) recordSecurityDecision(state);
  await restoreImageUpdateState(journal.operationId);
  await recoverInterruptedOperation(journal.operationId);
  await clearActivationJournal();
}

async function recoverInterruptedOperation(restoredOperationId = null) {
  if (!state.lastOperationId) return;
  const op = await loadOperation(state.lastOperationId);
  if (restoredOperationId !== null && !op) {
    state.lastApplyError =
      "Image activation was interrupted; the previous Runtime was restored";
    await persistState();
    return;
  }
  if (!op || (op.status !== "running" && restoredOperationId !== op.id)) return;
  const committed =
    restoredOperationId !== op.id &&
    activationCommitted(op.id, op.securityActivationTarget);
  op.status = "failed";
  op.error =
    restoredOperationId === op.id
      ? "Image activation was interrupted; the previous Runtime was restored"
      : "Image manager restarted while this operation was running";
  if (op.securityUpdateOutcomes) {
    for (const phase of Object.keys(op.securityUpdateOutcomes)) {
      const outcome = op.securityUpdateOutcomes[phase];
      if (
        outcome === "running" ||
        (phase === "activation" && outcome === "succeeded")
      ) {
        op.securityUpdateOutcomes[phase] =
          phase === "activation" && committed ? "succeeded" : "interrupted";
      }
    }
  }
  await auditAffectedRuntime(op);
  op.finishedAt = new Date().toISOString();
  op.progress = (await progressFile.load(op.id)) ?? storedProgress(op.progress);
  settleProgress(op.progress, "interrupted", op.finishedAt);
  await saveOperation(op);
  state.lastApplyError = op.error;
  await persistState();
  await appendLog(op, `\nERROR: ${op.error}\n`).catch(() => {});
}

async function finishOperationSucceeded(op) {
  await serializeMutation(async () => {
    op.status = "succeeded";
    op.finishedAt = new Date().toISOString();
    settleProgress(op.progress, "succeeded", op.finishedAt);
    state.lastApplyError = null;
    await saveOperation(op).catch(async (error) => {
      await appendLog(
        op,
        `\nWARNING: operation completed, but completion metadata could not be saved: ${error instanceof Error ? error.message : String(error)}\n`,
      ).catch(() => {});
    });
    await persistState().catch(async (error) => {
      await appendLog(
        op,
        `\nWARNING: operation completed, but housekeeping state could not be saved: ${error instanceof Error ? error.message : String(error)}\n`,
      ).catch(() => {});
    });
    activeOperationId = null;
  });
}

async function finishOperationFailed(op, error) {
  await serializeMutation(async () => {
    op.status = "failed";
    op.error = error instanceof Error ? error.message : String(error);
    op.finishedAt = new Date().toISOString();
    settleProgress(op.progress, "failed", op.finishedAt);
    state.lastApplyError = op.error;
    await appendLog(op, `\nERROR: ${op.error}\n`).catch(() => {});
    await saveOperation(op).catch(() => {});
    await persistState().catch(() => {});
    activeOperationId = null;
  });
}

async function acquireImageMutation() {
  let lock;
  try {
    lock = await acquireMutationLock();
    managerBuild = await managerBuildEnabled();
    // An offline restore can have changed the checkpoint or Runtime since
    // this listener started. Never write the listener's cached copy back.
    state = await loadState();
    if (await readActivationJournal()) {
      activationRecoveryPending = true;
      throw httpError(
        503,
        "IMAGE_MANAGER_QUIESCING",
        "An interrupted Runtime activation requires recovery",
      );
    }
    await recoverInterruptedOperation();
    await seedCurrentRuntimeIfNeeded();
    return lock;
  } catch (error) {
    await lock?.release();
    if (error?.code === "MUTATION_LOCK_BUSY")
      throw httpError(409, "MUTATION_LOCK_BUSY", error.message);
    throw error;
  }
}

async function withImageMutation(task) {
  const lock = await acquireImageMutation();
  try {
    return await task();
  } finally {
    await lock.release();
  }
}

async function startOperation(type, task) {
  return serializeMutation(async () => {
    if (quiescing || activationRecoveryPending) {
      throw httpError(
        503,
        "IMAGE_MANAGER_QUIESCING",
        "Image Manager is quiescing for deployment",
      );
    }
    if (activeOperationId) {
      throw httpError(
        409,
        "IMAGE_OPERATION_ACTIVE",
        "Another image operation is already running",
      );
    }
    const mutationLock = await acquireImageMutation();
    const id = `imgop_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const op = {
      id,
      type,
      status: "running",
      startedAt: new Date().toISOString(),
      logPath: join(operationsRoot, `${id}.log`),
    };
    if (progressSteps[type]) {
      op.progress = createProgress(progressSteps[type]);
      op.progress.fromVersion = state.current?.snapshotDate ?? undefined;
      startStep(op.progress, progressSteps[type][0], { at: op.startedAt });
    }
    const previousLastOperationId = state.lastOperationId;
    operations.set(id, op);
    activeOperationId = id;
    state.lastOperationId = id;
    try {
      await saveOperation(op);
      await persistState();
    } catch (error) {
      operations.delete(id);
      activeOperationId = null;
      state.lastOperationId = previousLastOperationId;
      await rm(operationMetaPath(id), { force: true }).catch(() => {});
      await persistState().catch(() => {});
      await mutationLock.release().catch(() => {});
      throw error;
    }

    void activity.track(() =>
      Promise.resolve()
        .then(() => task(op))
        .then(() => finishOperationSucceeded(op))
        .catch((error) => finishOperationFailed(op, error))
        .finally(async () => {
          operations.delete(id);
          await mutationLock.release().catch(() => {});
          lastOperationCompleted = Date.now();
        }),
    )();
    return operationView(op);
  });
}

function httpError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function validateLanguages(value) {
  if (!Array.isArray(value))
    throw httpError(400, "INVALID_LANGUAGES", "languages must be an array");
  const unique = [...new Set(value.map(String))];
  for (const language of unique) {
    if (!/^collection-lang[A-Za-z0-9._-]+$/.test(language)) {
      throw httpError(
        400,
        "INVALID_LANGUAGE",
        `Invalid language collection: ${language}`,
      );
    }
  }
  return unique.sort();
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? "")) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

function validIsoWeek(value) {
  const match = /^(\d{4})-W(\d{2})$/.exec(value ?? "");
  if (!match) return false;
  const week = Number(match[2]);
  return week >= 1 && week <= 53;
}

function validMonth(value) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value ?? "");
}

function validateSelector(value) {
  if (!value || typeof value !== "object")
    throw httpError(400, "INVALID_SELECTOR", "selector is required");
  const mode = value.mode;
  const raw = value.value == null ? null : String(value.value);
  if (mode === "latest") return { mode, value: null };
  if (mode === "date" && validDate(raw)) return { mode, value: raw };
  if (mode === "weekly" && validIsoWeek(raw)) return { mode, value: raw };
  if (mode === "monthly" && validMonth(raw)) return { mode, value: raw };
  if (mode === "revision" && isBaseRevisionTag(raw))
    return { mode, value: raw };
  if (mode === "digest" && /^sha256:[a-f0-9]{64}$/.test(raw ?? ""))
    return { mode, value: raw };
  throw httpError(400, "INVALID_SELECTOR", "Invalid image selector");
}

function selectorReference(selector) {
  selector = validateSelector(selector);
  if (selector.mode === "latest") return `${imageRepository}:latest`;
  if (selector.mode === "date" || selector.mode === "revision")
    return `${imageRepository}:${selector.value}`;
  if (selector.mode === "weekly" || selector.mode === "monthly")
    return `${imageRepository}:${selector.mode}-${selector.value}`;
  return `${imageRepository}@${selector.value}`;
}

async function resolveSnapshot(requested, op) {
  if (requested !== "latest" && !validDate(requested))
    throw new Error("Invalid TeX Live snapshot date");
  if (process.env.TEXLIVE_ARCHIVE_ROOT)
    requireSnapshotRepository(process.env.TEXLIVE_ARCHIVE_ROOT);
  const output = await runCapture(
    "/bin/sh",
    shellArgs([deploymentScript("resolve-texlive-snapshot.sh"), requested]),
    { env: { ...process.env, PATH: "/usr/local/bin:/usr/bin:/bin" } },
  );
  if (op) await appendLog(op, output);
  const snapshot = Object.fromEntries(
    output
      .trim()
      .split(/\r?\n/)
      .map((line) => line.split(/=(.*)/s).slice(0, 2)),
  );
  requireSnapshotRepository(snapshot.repository);
  if (!/^[a-f0-9]{128}$/.test(snapshot.installer_sha512 ?? ""))
    throw new Error("Invalid TeX Live snapshot installer checksum");
  return snapshot;
}

async function pullOrRebuildBase(op, selector, rebuildIfMissing) {
  let ref = selectorReference(selector);
  if (managerBuild && ["latest", "date"].includes(selector.mode)) {
    const tag = selector.mode === "latest" ? "latest" : selector.value;
    const manifest = await publicBaseRegistry().manifest(tag);
    if (!manifest) throw new Error("Manager builds require a published Base");
    ref = selectorReference({ mode: "digest", value: manifest.digest });
  }
  if (["weekly", "monthly", "revision"].includes(selector.mode)) {
    const tag =
      selector.mode === "revision"
        ? selector.value
        : `${selector.mode}-${selector.value}`;
    const pinned = await publishedUpdateCandidate(tag);
    if (!pinned) throw new Error(`No published Base is available for ${tag}`);
    ref = selectorReference({ mode: "digest", value: pinned.digest });
  }
  try {
    await dockerPull(op, ref);
    return inspectBase(ref);
  } catch (pullError) {
    if (!(selector.mode === "date" && rebuildIfMissing)) {
      try {
        await listImages();
      } catch (registryError) {
        await appendLog(
          op,
          `GHCR access check failed after pull error: ${registryError instanceof Error ? registryError.message : String(registryError)}\n`,
        );
        throw registryError;
      }
      throw pullError;
    }
    let images;
    try {
      images = await listImages();
    } catch (discoveryError) {
      await appendLog(
        op,
        `Registry discovery failed after pull error; refusing local rebuild: ${discoveryError instanceof Error ? discoveryError.message : String(discoveryError)}\n`,
      );
      throw discoveryError;
    }
    if (images.daily.includes(selector.value)) {
      await appendLog(
        op,
        `Registry still reports ${selector.value}; refusing local rebuild because the pull failure was not proven to be a missing tag.\n`,
      );
      throw pullError;
    }
    await appendLog(
      op,
      `GHCR confirms ${selector.value} is absent; rebuilding locally from the dated TeX Live archive.\n`,
    );
    return rebuildDatedBase(op, selector.value);
  }
}

function baseRepositoryLabel(info) {
  const labels = info.Config?.Labels ?? {};
  const repository = labels["jp.n624.latex-renderer.texlive.repository"];
  const profileKind = labels["jp.n624.latex-renderer.texlive.profile-kind"];
  const baseKind = labels["jp.n624.latex-renderer.base-kind"];
  if (
    labels["org.opencontainers.image.title"] !== "latex-renderer-texlive" ||
    !repository ||
    profileKind !== "language-neutral-maximal" ||
    baseKind !== "texlive-only-v1"
  ) {
    throw new Error(
      "Selected image is not a validated renderer-free language-neutral latex-renderer TeX Live base",
    );
  }
  return repository;
}

async function inspectBase(ref, { localConfig } = {}) {
  const info = await inspectRuntimeImage(ref);
  const requestedDigest = ref.startsWith(`${imageRepository}@`)
    ? ref.split("@")[1]
    : undefined;
  const localBuild = localConfig === info.Id;
  const base = await resolveManagedBase(
    info.Id,
    localBuild
      ? {
          imageId: info.Id,
          ref: info.Id,
          digest: info.Id,
          localBuild,
          nativeDigests: [localConfig],
        }
      : undefined,
    { requestedDigest },
  );
  if (base.localMissing)
    throw new Error("Selected Base is unavailable by immutable image ID");
  return base;
}

async function rebuildDatedBase(op, date) {
  // The registry has no image for this date.
  beginStep(op, "build", "skipped");
  if (managerBuild) throw new Error("Manager builds require a published Base");
  const snapshot = await resolveSnapshot(date, op);
  const work = await mkdtemp(join(stateRoot, `base-${date}-`));
  const context = join(work, "renderer");
  try {
    await stageRenderer(repoRoot, context, true);
    await runLogged(op, "/bin/sh", [
      deploymentScript("generate-texlive-profile.sh"),
      snapshot.repository,
      join(context, "texlive.profile"),
    ]);
    await runLogged(op, "/usr/bin/chmod", ["-R", "a+rX", work]);
    const tag = `latex-renderer:base-${date}-local`;
    const metadata = join(work, "metadata.json");
    await withPrivilegedDocker(async (env) => {
      await configureDockerBuildProxies(env.DOCKER_CONFIG);
      await withContainerEngine(() =>
        runLogged(
          op,
          "/usr/bin/docker",
          [
            "build",
            "--metadata-file",
            metadata,
            "--no-cache",
            "--pull",
            "--file",
            join(context, "Dockerfile.base"),
            "--build-arg",
            `TEXLIVE_REPOSITORY=${snapshot.repository}`,
            "--build-arg",
            `TEXLIVE_INSTALLER_SHA512=${snapshot.installer_sha512}`,
            "--build-arg",
            "TEXLIVE_PROFILE_KIND=language-neutral-maximal",
            "--tag",
            tag,
            context,
          ],
          { env },
        ),
      );
    });
    const built = JSON.parse(await readFile(metadata, "utf8"));
    return inspectBase(tag, {
      localConfig: built["containerimage.config.digest"],
    });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function installedLanguageCollections(ref, builderEnv) {
  if (guardedRecovery || builderEnv)
    return (
      await recoveryDistributions(
        requireImageReference(ref),
        builderEnv ? (args) => dockerCapture(args, builderEnv) : dockerCapture,
      )
    )
      .filter((name) => name.startsWith("collection-lang"))
      .sort();
  const installed = await dockerCapture([
    "run",
    "--rm",
    "--entrypoint",
    "/bin/sh",
    requireImageReference(ref),
    "-c",
    "tlmgr info --only-installed --data name 2>/dev/null | sed 's/^name: //' | grep '^collection-lang' || true",
  ]);
  return installed.split(/\r?\n/).filter(Boolean).sort();
}

async function legacyLanguageMigrationRequested() {
  try {
    await readFile(legacyMigrationMarker, "utf8");
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

function verifiedBaseFields(base) {
  return {
    baseRef: base.ref,
    baseDigest: base.digest,
    baseRepoDigests: base.digests,
    baseNativeDigests: base.nativeDigests,
    baseNativePlatform: base.nativePlatform,
    baseLocalBuild: base.localBuild,
    baseImageId: base.imageId,
    snapshotDate: base.snapshotDate,
    debianSnapshot: base.debianSnapshot,
    debianImageDigest: base.debianImageDigest,
  };
}

async function inspectDockerImage(reference, trustedEnv, options) {
  return JSON.parse(
    await dockerCapture(
      [
        "image",
        "inspect",
        requireImageReference(reference),
        "--format",
        "{{json .}}",
      ],
      trustedEnv,
      options,
    ),
  );
}

async function inspectRuntimeImage(reference, trustedEnv, options) {
  const info = await inspectDockerImage(reference, trustedEnv, options);
  if (
    !/^sha256:[a-f0-9]{64}$/.test(info.Id ?? "") ||
    (reference.startsWith("sha256:") && info.Id !== reference)
  )
    throw new Error("Could not verify the immutable Runtime image ID");
  return info;
}

async function inspectInstalledRuntime(reference, saved) {
  const info = await inspectRuntimeImage(reference);
  const labels = info.Config?.Labels ?? {};
  const baseId = labels["jp.n624.latex-renderer.base-image-id"];
  const repository = labels["jp.n624.latex-renderer.texlive.repository"];
  const managed =
    labels["jp.n624.latex-renderer.runtime-kind"] === "managed-local-v1" &&
    /^sha256:[a-f0-9]{64}$/.test(baseId ?? "");
  const snapshotDate = snapshotDateFromRepository(repository);
  if (
    (saved?.imageId && saved.imageId !== baseId) ||
    (saved?.snapshotDate && saved.snapshotDate !== snapshotDate)
  )
    throw new Error("Runtime labels do not match the saved Base");
  const identity = managed
    ? await resolveManagedBase(baseId, { ...saved, snapshotDate })
    : null;
  const base = identity && !identity.localMissing ? identity : null;
  if (base && base.repository !== repository)
    throw new Error("Runtime labels do not match the local Base");
  return {
    info,
    labels,
    base,
    identity,
    baseId: managed ? baseId : null,
    snapshotDate,
  };
}

async function seedCurrentRuntimeIfNeeded() {
  const seeded = state.current;
  if (seeded && !seeded.legacy && !state.pendingInitialRuntime) return;
  const contents = await readFile(rendererEnv, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return "";
  });
  const configured = rendererImageFromEnv(contents);
  if (!configured || configured === emptyRuntimeImage) return;

  try {
    const pending = initialPreparationFor(configured);
    const inspected = await inspectInstalledRuntime(
      configured,
      recordedBase(pending ?? seeded),
    );
    const { info, labels, base, snapshotDate } = inspected;
    const prepared = matchingInitialPreparation(configured, inspected);
    if (
      !prepared &&
      seeded &&
      (!seeded.legacy || seeded.runtimeImageId !== info.Id || !base)
    )
      return;
    const installed =
      prepared?.runtime.effectiveLanguageCollections ??
      (await installedLanguageCollections(info.Id));
    const migrateLanguages = await legacyLanguageMigrationRequested();
    const languages =
      prepared?.runtime.languages ??
      (base
        ? validateLanguages(
            (labels["jp.n624.latex-renderer.languages"] ?? "")
              .split(",")
              .filter(Boolean),
          )
        : installed);
    const next = cloneState();
    next.current = {
      ...seeded,
      selector:
        seeded?.selector ??
        (snapshotDate ? { mode: "date", value: snapshotDate } : null),
      ...(base
        ? verifiedBaseFields(base)
        : {
            baseRef: null,
            baseDigest: null,
            baseImageId: inspected.baseId,
            snapshotDate,
          }),
      runtimeRef: info.Id,
      runtimeImageId: info.Id,
      languages,
      effectiveLanguageCollections: installed,
      appliedAt: null,
      legacy: !prepared && !base,
      ...(base
        ? {
            rendererRuntimeFingerprint:
              labels["jp.n624.latex-renderer.renderer-runtime-fingerprint"],
            runtimeIdentity: labels["jp.n624.latex-renderer.runtime-identity"],
            runtimeSource: "local-build",
            runtimePackageRef: null,
          }
        : {}),
      ...prepared?.runtime,
    };
    const adopted =
      prepared?.base ?? inspected.identity ?? recordedBase(next.current);
    const source = prepared && (await refreshInitialSource(prepared));
    if (prepared) Object.assign(next.current, verifiedBaseFields(adopted));
    const observation = decideReplacement(
      adopted,
      null,
      replacementCheckpoint(),
    );
    const verdict =
      prepared && initialPublicationDecision(source, adopted, prepared.runtime);
    recordSecurityDecision(next, observation);
    if (verdict?.reason) {
      next.securityReplacementWarning = {
        runtimeImageId: info.Id,
        checkpointDigest: replacementCheckpoint()?.digest,
        message: verdict.reason,
      };
    }
    if (
      verdict?.reason ||
      observation.unresolved.length ||
      observation.warnings.source.affected.length
    )
      next.securityRetry = nextSecurityRetry(next);
    delete next.pendingInitialRuntime;
    delete next.initialRuntimeRecovery;
    const initialPolicy = installedImageUpdatePolicy(parseEnv(contents));
    if (
      (migrateLanguages || initialPolicy) &&
      (next.desired.languages?.length ?? 0) === 0
    ) {
      next.desired.languages = [...languages];
    }
    await persistState(next, () => {
      state = next;
    });
    if (migrateLanguages) await rm(legacyMigrationMarker, { force: true });
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: "image_manager.seed_skipped",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

async function verifyWorkerCopy(proof, id, exportConfig = false) {
  if (proof?.builder !== "manager") return;
  verifyBuilderImage(await inspectRuntimeImage(id), proof, id);
  if (exportConfig) {
    const blobs = await withPrivilegedDocker((env) =>
      withContainerEngine(() =>
        readLocalBaseMetadata(proof.runtimeImageId, [proof.configDigest], {
          env,
          timeoutMs: baseExportTimeoutMs,
        }),
      ),
    );
    if (!blobs.has(proof.configDigest))
      throw new Error("Worker did not return the verified Runtime config");
  }
}

async function builderBase(op, base, env) {
  Object.assign(env, await preflightBuilder(workerUser));
  const nativeDigests = await verifyBuilderBase(
    base,
    publicBaseRegistry(),
    process.arch === "x64" ? "amd64" : process.arch,
  );
  const ref = imageRepository + "@" + base.digest;
  await runLogged(op, "/usr/bin/docker", ["pull", ref], { env });
  const info = await inspectRuntimeImage(ref, env);
  if (
    info.Id !== base.imageId ||
    info.Os !== "linux" ||
    info.Architecture !== (process.arch === "x64" ? "amd64" : process.arch) ||
    baseRepositoryLabel(info) !== base.repository
  )
    throw new Error("Manager pulled a different Base");
  base.nativeDigests = nativeDigests;
  base.nativePlatform = { os: "linux", architecture: info.Architecture };
  return ref;
}

async function buildRuntime(op, base, languages, expected, requireBuildProof) {
  beginStep(op, "build");
  const tag = `latex-renderer:${expected.tag}`;
  return withPrivilegedDocker(async (trustedEnv) => {
    const metadataFile = join(trustedEnv.DOCKER_CONFIG, "build-metadata.json");
    if (globalThis[Symbol.for("latex-renderer.runRecovery")]) {
      trustedEnv.RENDERER_RUNTIME_SOURCE = join(
        trustedEnv.DOCKER_CONFIG,
        "renderer",
      );
      await stageRenderer(repoRoot, trustedEnv.RENDERER_RUNTIME_SOURCE, false);
    }
    const buildRef = managerBuild
      ? await builderBase(op, base, trustedEnv)
      : requireBuildProof
        ? await verifyFixBase(op, base, trustedEnv)
        : base.buildRef;
    const originalBase = await inspectRuntimeImage(base.imageId, trustedEnv);
    if (!managerBuild)
      await configureDockerBuildProxies(trustedEnv.DOCKER_CONFIG);
    await runLogged(
      op,
      "/bin/sh",
      [
        deploymentScript("build-language-runtime.sh"),
        requireImageReference(buildRef),
        requireSnapshotRepository(base.repository),
        tag,
        ...validateLanguages(languages),
      ],
      {
        env: {
          ...trustedEnv,
          ...(requireBuildProof || managerBuild
            ? { RUNTIME_NO_CACHE: "true" }
            : {}),
          RUNTIME_BUILD_METADATA_FILE: metadataFile,
          RUNTIME_EXPECTED_BASE_ID: base.imageId,
        },
      },
    );
    const metadata = JSON.parse(await readFile(metadataFile, "utf8"));
    // BuildKit records both content identities. The image store determines
    // which one can address the loaded Runtime.
    const ids = [
      metadata["containerimage.digest"],
      metadata["containerimage.config.digest"],
    ].filter((id) => /^sha256:[a-f0-9]{64}$/.test(id ?? ""));
    if (!ids.length)
      throw new Error("Build did not return an immutable Runtime ID");
    const built = await inspectRuntimeImage(ids[0], trustedEnv).catch(
      (error) => {
        if (ids.length < 2 || ids[0] === ids[1]) throw error;
        return inspectRuntimeImage(ids[1], trustedEnv);
      },
    );
    const baseLayers = originalBase.RootFS?.Layers;
    const runtimeLayers = built.RootFS?.Layers;
    if (
      !baseLayers?.length ||
      !runtimeLayers ||
      runtimeLayers.length <= baseLayers.length ||
      !baseLayers.every((layer, i) => runtimeLayers[i] === layer)
    )
      throw new Error("Built Runtime layers do not extend the selected Base");
    const runtime = await inspectRuntimeCandidate(
      built.Id,
      expected,
      trustedEnv,
    );
    if (requireBuildProof || managerBuild)
      runtime.runtimeBuildProof = {
        version: 1,
        runtimeImageId: built.Id,
        baseImageId: base.imageId,
        baseDigest: base.digest,
      };
    if (managerBuild) {
      const proof = Object.assign(runtime.runtimeBuildProof, {
        builder: "manager",
        configDigest: metadata["containerimage.config.digest"],
        identity: expected.digest,
        layers: runtimeLayers,
      });
      if (!ids.includes(built.Id)) throw new Error("Unexpected builder result");
      verifyBuilderImage(built, proof, built.Id);
      await withContainerEngine(() =>
        handOverRuntime(
          built.Id,
          trustedEnv,
          dockerRunuserArgs(["image", "load"]),
        ),
      );
      await verifyWorkerCopy(proof, built.Id, true);
    }
    return runtime;
  });
}

async function inspectRuntimeCandidate(ref, expected, trustedEnv) {
  const info = await inspectRuntimeImage(ref, trustedEnv);
  const labels = info.Config?.Labels ?? {};
  const languages = validateLanguages(
    String(labels["jp.n624.latex-renderer.languages"] ?? "")
      .split(",")
      .filter(Boolean),
  );
  if (
    labels["jp.n624.latex-renderer.runtime-kind"] !== "managed-local-v1" ||
    labels["jp.n624.latex-renderer.runtime-identity"] !== expected.digest ||
    labels["jp.n624.latex-renderer.base-image-id"] !== expected.baseImageId ||
    labels["jp.n624.latex-renderer.renderer-runtime-fingerprint"] !==
      expected.rendererFingerprint ||
    !sameLanguages(languages, expected.languages)
  ) {
    throw new Error(
      `Runtime image identity metadata does not match the requested environment: ${ref}`,
    );
  }
  const installed = await installedLanguageCollections(
    ref,
    managerBuild ? trustedEnv : undefined,
  );
  const missing = expected.languages.filter(
    (language) => !installed.includes(language),
  );
  if (missing.length > 0) {
    throw new Error(
      `Local Runtime is missing selected language collections: ${missing.join(",")}`,
    );
  }
  return {
    ref: info.Id,
    imageId: info.Id,
    rendererFingerprint: expected.rendererFingerprint,
    effectiveLanguages: installed,
    identity: expected.digest,
    source: "local-build",
    packageRef: null,
  };
}

async function acquireRuntime(op, base, languages, requireBuildProof = false) {
  const expected = runtimeIdentity({
    baseImageId: base.imageId,
    rendererFingerprint: await rendererRuntimeFingerprint(
      join(repoRoot, "renderer"),
    ),
    languages,
    snapshotDate: base.snapshotDate,
  });
  if (managerBuild) {
    await appendLog(
      op,
      "Building and verifying Runtime with the Image Manager.\n",
    );
    return buildRuntime(op, base, languages, expected, requireBuildProof);
  }
  const localRef = `latex-renderer:${expected.tag}`;
  try {
    const runtime = await inspectRuntimeCandidate(localRef, expected);
    const record = [
      state.current,
      state.previous,
      state.pendingInitialRuntime,
    ].find(
      (entry) =>
        entry?.runtimeImageId === runtime.imageId &&
        hasTrustedRuntimeBuildProof(entry, base),
    );
    if (requireBuildProof && !record)
      throw new Error("Runtime has no protected build record");
    if (record) runtime.runtimeBuildProof = record.runtimeBuildProof;
    await appendLog(
      op,
      `Reusing the verified local TeX Runtime for ${base.snapshotDate ?? "the selected Base"} with ${expected.languages.length} optional language collection(s).\n`,
    );
    return runtime;
  } catch {
    // A missing or stale local cache entry is not authoritative. Rebuild the
    // derived Runtime from the already verified, immutable Base below.
  }
  await appendLog(
    op,
    `Building a local TeX Runtime from the verified ${base.snapshotDate ?? "selected"} Base with ${expected.languages.length} optional language collection(s).\n`,
  );
  return buildRuntime(op, base, languages, expected, requireBuildProof);
}

async function validateRuntime(op, runtimeRef) {
  beginStep(op, "verify");
  await withPrivilegedDocker((env) =>
    runLogged(
      op,
      "/bin/sh",
      [
        deploymentScript("smoke-test-renderer-basic.sh"),
        requireImageReference(runtimeRef),
      ],
      { env },
    ),
  );
  const info = JSON.parse(
    await dockerCapture([
      "image",
      "inspect",
      requireImageReference(runtimeRef),
    ]),
  )[0];
  const labels = info?.Config?.Labels ?? {};
  if (labels["jp.n624.latex-renderer.engine-entrypoint"] !== "1") return null;
  if (!/^sha256:[0-9a-f]{64}$/.test(info?.Id ?? ""))
    throw new Error("Engine validation requires an immutable Runtime identity");
  const japanese = (labels["jp.n624.latex-renderer.languages"] ?? "")
    .split(",")
    .includes("collection-langjapanese");
  await withPrivilegedDocker((env) =>
    runLogged(
      op,
      "/bin/sh",
      [
        deploymentScript("smoke-test-renderer-engines.sh"),
        info.Id,
        japanese ? "japanese" : "standard",
      ],
      { env },
    ),
  );
  const engines = ["lualatex", "pdflatex", "xelatex"];
  if (japanese) engines.push("uplatex", "platex");
  return {
    schemaVersion: 1,
    runtimeImage: info.Id,
    engines: engines.map((engine) => ({
      engine,
      pdf: true,
      svg: true,
      placement: true,
    })),
  };
}

async function legacyInventory(runtimeRef) {
  const packages = await dockerCapture([
    "run",
    "--rm",
    "--network",
    "none",
    "--read-only",
    "--entrypoint",
    "/bin/sh",
    requireImageReference(runtimeRef),
    "-c",
    "{ tlmgr info --only-installed --data name 2>/dev/null | sed 's/^name: //' | sed '/^$/d'; find /opt/texlive/2026/texmf-dist/tex -type f \\( -name '*.sty' -o -name '*.cls' -o -name '*.tex' -o -name '*.lua' -o -name '*.bst' \\) -printf '%f\\n' | sed 's/\\.[^.]*$//'; } | LC_ALL=C sort -u",
  ]);
  const fonts = await dockerCapture([
    "run",
    "--rm",
    "--network",
    "none",
    "--read-only",
    "--entrypoint",
    "/bin/sh",
    requireImageReference(runtimeRef),
    "-c",
    "{ fc-list --format '%{family}\\n'; find /opt/texlive/2026/texmf-dist/fonts -type f \\( -name '*.otf' -o -name '*.ttf' \\) -print0 | xargs -0 -r fc-scan --format '%{family}\\n'; } | tr ',' '\\n' | sed '/^[[:space:]]*$/d' | LC_ALL=C sort -u",
  ]);
  return { packages, fonts };
}

async function collectInventory(runtimeRef, engineCapabilities = null) {
  const { packages, fonts } = guardedRecovery
    ? await recoveryInventory(requireImageReference(runtimeRef), dockerCapture)
    : await legacyInventory(runtimeRef);
  if (!packages.trim() || !fonts.trim())
    throw new Error("Renderer environment inventory generation failed");
  const documentRequirements = await collectDocumentRequirementsInventory(
    requireImageReference(engineCapabilities?.runtimeImage ?? runtimeRef),
    dockerCapture,
  ).catch((error) => {
    console.warn(
      JSON.stringify({
        event: "image_manager.document_requirements_inventory_unavailable",
        message: redactLog(
          error instanceof Error ? error.message : String(error),
        ),
      }),
    );
    return null;
  });
  return { packages, fonts, engineCapabilities, documentRequirements };
}

async function readInventorySnapshot() {
  const result = {};
  for (const name of ["packages", "fonts", "runtime-image"]) {
    try {
      result[name] = await readFile(
        join(environmentRoot, `${name}.txt`),
        "utf8",
      );
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      result[name] = null;
    }
  }
  result.engineCapabilities = await readFile(
    join(environmentRoot, "engines.json"),
    "utf8",
  ).catch((error) => {
    if (error?.code !== "ENOENT") throw error;
    return null;
  });
  result.documentRequirements = await readFile(
    join(environmentRoot, "document-requirements.json"),
    "utf8",
  ).catch((error) => {
    if (error?.code !== "ENOENT") throw error;
    return null;
  });
  return result;
}

async function writeInventory(inventory, imageId) {
  await writeAtomic(
    join(environmentRoot, "packages.txt"),
    inventory.packages,
    0o640,
  );
  await writeAtomic(join(environmentRoot, "fonts.txt"), inventory.fonts, 0o640);
  const requirementsPath = join(environmentRoot, "document-requirements.json");
  if (inventory.documentRequirements == null)
    await rm(requirementsPath, { force: true });
  else
    await writeAtomic(requirementsPath, inventory.documentRequirements, 0o640);
  const enginePath = join(environmentRoot, "engines.json");
  if (inventory.engineCapabilities === null)
    await rm(enginePath, { force: true });
  else
    await writeAtomic(
      enginePath,
      JSON.stringify(inventory.engineCapabilities) + "\n",
      0o640,
    );
  if (imageId)
    await writeAtomic(
      join(environmentRoot, "runtime-image.txt"),
      `${imageId}\n`,
      0o640,
    );
}

async function restoreInventory(snapshot) {
  for (const name of ["packages", "fonts", "runtime-image"]) {
    const path = join(environmentRoot, `${name}.txt`);
    if (snapshot[name] == null) await rm(path, { force: true });
    else await writeAtomic(path, snapshot[name], 0o640);
  }
  const requirementsPath = join(environmentRoot, "document-requirements.json");
  if (snapshot.documentRequirements == null)
    await rm(requirementsPath, { force: true });
  else
    await writeAtomic(requirementsPath, snapshot.documentRequirements, 0o640);
  const enginePath = join(environmentRoot, "engines.json");
  if (snapshot.engineCapabilities == null)
    await rm(enginePath, { force: true });
  else await writeAtomic(enginePath, snapshot.engineCapabilities, 0o640);
  // Removals need their own barrier before the activation journal is cleared.
  await syncDirectory(environmentRoot);
}

function rendererEnvWithImage(contents, imageId) {
  const line = `RENDERER_IMAGE=${imageId}`;
  return /^RENDERER_IMAGE=.*$/m.test(contents)
    ? contents.replace(/^RENDERER_IMAGE=.*$/m, line)
    : `${contents.replace(/\s*$/, "")}\n${line}\n`;
}

const runtimeHttpConsumers = ["internal-api", "admin-api", "remote-mcp"].map(
  (name) => `latex-renderer-${name}.service`,
);

async function restartRendererConsumers(firstActivation = false) {
  const gateway = "latex-renderer-standalone-gateway.service";
  const restoreGateway = await runCapture("/usr/bin/systemctl", [
    "is-enabled",
    "--quiet",
    gateway,
  ]).then(
    () => true,
    () => false,
  );
  await runCapture("/usr/bin/systemctl", [
    "restart",
    "latex-renderer-worker.service",
  ]);
  for (const unit of runtimeHttpConsumers)
    controlService(firstActivation ? "restart" : "try-restart", unit);
  // Requires=Internal API stops this dependent during a restart; try-restart
  // cannot bring back a unit already stopped by that dependency transition.
  if (restoreGateway) {
    await runCapture("/usr/bin/systemctl", ["start", gateway]);
    await runCapture("/usr/bin/systemctl", ["is-active", "--quiet", gateway]);
  }
}

async function verifyRendererConsumers(expectedImage) {
  const unitNames = ["worker", "internal-api", "admin-api", "remote-mcp"];
  const units = unitNames.map((name) => `latex-renderer-${name}.service`);
  const deadline = Date.now() + 60_000;
  for (;;) {
    let ready = true;
    for (const unit of units) {
      const status = httpServiceStatus(unit);
      if (!status.managed || status.state === "idle") continue;
      if (status.state !== "running") {
        ready = false;
        continue;
      }
      const pid = (
        await runCapture("/usr/bin/systemctl", [
          "show",
          "--property=MainPID",
          "--value",
          unit,
        ])
      ).trim();
      if (!/^[1-9][0-9]*$/.test(pid)) {
        ready = false;
        continue;
      }
      // systemd has finished activation. Confirm the live process inherited
      // the pinned image, rather than checking only the on-disk environment.
      let env;
      try {
        env = await readFile(`/proc/${pid}/environ`, "utf8");
      } catch (error) {
        if (!["ENOENT", "ESRCH"].includes(error.code)) throw error;
        ready = false;
        continue;
      }
      if (!env.split("\0").includes(`RENDERER_IMAGE=${expectedImage}`))
        throw new Error(
          `Runtime validation found different configuration in ${unit}`,
        );
      if (
        unit === "latex-renderer-worker.service" &&
        readWorkerHealth().state === "unavailable"
      )
        ready = false;
    }
    if (ready) return;
    if (Date.now() >= deadline)
      throw new Error(
        "Runtime consumers did not become ready after activation",
      );
    await delay(1_000);
  }
}

async function restoreInterruptedActivation() {
  // Consumers are ordered after this unit in classic installations. The
  // HTTP listener is available during ExecStartPost, so wait for systemd to
  // finish that phase before requesting a blocking consumer restart.
  if (process.env.NOTIFY_SOCKET !== undefined) {
    const deadline = Date.now() + 60_000;
    for (;;) {
      const active = (
        await runCapture("/usr/bin/systemctl", [
          "show",
          "--property=ActiveState",
          "--value",
          "latex-renderer-image-manager.service",
        ])
      ).trim();
      if (active === "active") break;
      if (Date.now() >= deadline)
        throw new Error("Image Manager did not finish starting");
      await delay(250);
    }
  }
  const lock = await acquireMutationLock();
  try {
    state = await loadState();
    const pending = await readActivationJournal();
    if (pending) {
      await recoverPendingActivation(pending);
      console.log(
        JSON.stringify({
          event: "image_manager.activation_restored",
          operationId: pending.operationId,
        }),
      );
    } else {
      await syncParent(activationJournalPath);
    }
    activationRecoveryPending = false;
  } finally {
    await lock.release();
  }
  lastOperationCompleted = Date.now();
}

async function retryActivationRecovery() {
  if (quiescing || activeOperationId) return;
  if (!activationRecoveryPending) {
    const pending = await lstat(activationJournalPath).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!pending) return;
    activationRecoveryPending = true;
  }
  await serializeMutation(async () => {
    if (!activationRecoveryPending || quiescing || activeOperationId) return;
    await restoreInterruptedActivation();
  });
}

async function monitorRuntimeRecovery() {
  try {
    await retryActivationRecovery();
  } catch (error) {
    if (error.code !== "MUTATION_LOCK_BUSY")
      console.error(
        JSON.stringify({
          event: "image_manager.activation_recovery_required",
          message: error instanceof Error ? error.message : String(error),
        }),
      );
  }
  if (
    state.securityDowngradePause &&
    !activeOperationId &&
    !quiescing &&
    !activationRecoveryPending
  ) {
    // Deployment enables the timer after starting the Runtime consumers.
    // A deployment preserving its Runtime holds the mutation lock until it ends.
    const refreshEnabled = await runCapture("/usr/bin/systemctl", [
      "is-active",
      "--quiet",
      "latex-renderer-image-refresh.timer",
    ]).then(
      () => true,
      () => false,
    );
    if (refreshEnabled) {
      try {
        await startOperation("refresh", resumeSecurityAfterDowngrade);
      } catch (error) {
        if (
          ![
            "MUTATION_LOCK_BUSY",
            "IMAGE_OPERATION_ACTIVE",
            "IMAGE_MANAGER_QUIESCING",
          ].includes(error.code)
        )
          console.error(
            `Unable to start the TeX security recheck after application recovery: ${error.message}`,
          );
      }
    }
  }
  globalThis
    .setTimeout(() => {
      void monitorRuntimeRecovery();
    }, 5_000)
    .unref();
}

function stopInitialRuntimeConsumers() {
  for (const unit of [...runtimeHttpConsumers, "latex-renderer-worker.service"])
    controlService("stop", unit);
}

async function restoreActivation(snapshot) {
  const failures = [];
  let envRestored = true;
  try {
    await writeAtomic(rendererEnv, snapshot.oldEnv, 0o640);
  } catch (error) {
    envRestored = false;
    failures.push(
      `renderer.env: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!coldRestore && snapshot.envChanged && envRestored) {
    try {
      const oldImage = rendererImageFromEnv(snapshot.oldEnv);
      if (oldImage === emptyRuntimeImage) {
        stopInitialRuntimeConsumers();
      } else {
        await restartRendererConsumers();
        await verifyRendererConsumers(oldImage);
      }
    } catch (error) {
      failures.push(
        `service restart: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  try {
    await restoreInventory(snapshot.oldInventory);
  } catch (error) {
    failures.push(
      `inventory: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (failures.length > 0) throw new Error(failures.join("; "));
}

async function activateAndPersistState(
  op,
  previousState,
  nextState,
  imageId,
  inventory,
  context,
  confirmActivation,
) {
  if (
    managerBuild &&
    nextState.current.securityUpdate &&
    !hasTrustedRuntimeBuildProof(
      nextState.current,
      recordedBase(nextState.current),
    )
  )
    throw new Error("Missing manager verification for signed fix");
  nextState.current.activationOperationId = op.id;
  retainRetiredBases(previousState, nextState);
  const decision = decideReplacement(
    recordedBase(nextState.current),
    null,
    replacementCheckpoint(nextState),
  );
  recordSecurityDecision(nextState, decision);
  delete nextState.securityReplacementWarning;
  delete nextState.olderSnapshotWithheld;
  if (decision.warnings.source.affected.length || decision.unresolved.length) {
    if (
      !nextState.securityRetry ||
      nextState.securityRetry.baseDigest !== nextState.current.baseDigest
    )
      nextState.securityRetry = nextSecurityRetry(nextState);
  } else {
    delete nextState.securityRetry;
  }
  if (op.securityUpdate) {
    op.securityActivationTarget = {
      baseDigest: nextState.current.baseDigest ?? null,
      runtimeImageId: imageId,
    };
    op.securityUpdateOutcomes ??= {};
    op.securityUpdateOutcomes.activation = "running";
    await saveOperation(op);
  }
  try {
    await activateRuntimeState(
      op,
      previousState,
      nextState,
      imageId,
      inventory,
      context,
      confirmActivation,
    );
    await auditAffectedRuntime(op);
  } finally {
    if (op.securityActivationTarget) {
      op.securityUpdateOutcomes.activation = activationCommitted(
        op.id,
        op.securityActivationTarget,
      )
        ? "succeeded"
        : "failed";
      await saveOperation(op);
    }
    await auditAffectedRuntime(op);
  }
}

function activationCommitted(operationId, target) {
  return Boolean(
    target &&
    state.current?.activationOperationId === operationId &&
    (state.current.baseDigest ?? null) === target.baseDigest &&
    state.current.runtimeImageId === target.runtimeImageId,
  );
}

async function activateRuntimeState(
  op,
  previousState,
  nextState,
  imageId,
  inventory,
  context,
  confirmActivation,
) {
  await verifyWorkerCopy(nextState.current.runtimeBuildProof, imageId);
  await dockerCapture(["image", "inspect", requireImageReference(imageId)]);
  const oldEnv = await readFile(rendererEnv, "utf8");
  if (
    previousState.current &&
    rendererImageFromEnv(oldEnv) !== previousState.current.runtimeImageId
  )
    throw new Error("Configured Runtime changed before activation");
  const oldInventory = await readInventorySnapshot();
  const newEnv = rendererEnvWithImage(oldEnv, imageId);
  const snapshot = { oldEnv, oldInventory, envChanged: newEnv !== oldEnv };
  const journal = activationJournalRecord({
    operationId: op.id,
    context,
    oldEnv,
    newImageId: imageId,
    previousState,
    nextState,
    preparedAt: new Date().toISOString(),
  });
  try {
    await writeAtomic(
      activationJournalPath,
      serializeManagerRecord(journal),
      0o640,
    );
  } catch (error) {
    // The rename may have succeeded before the directory sync failed.
    // Discard the journal durably before allowing another mutation.
    await clearActivationJournal().catch(() => {
      activationRecoveryPending = true;
    });
    throw error;
  }

  let confirmed = !confirmActivation;
  const confirm =
    confirmActivation &&
    (async () => {
      await confirmActivation();
      // The final check above can still keep the current Runtime.
      beginStep(op, "switch");
      confirmed = true;
    });
  try {
    if (newEnv !== oldEnv) {
      await writeAtomic(
        rendererEnv,
        newEnv,
        0o640,
        undefined,
        undefined,
        confirm,
      );
      if (!coldRestore) {
        await restartRendererConsumers(
          rendererImageFromEnv(oldEnv) === emptyRuntimeImage,
        );
        beginStep(op, "health");
        await verifyRendererConsumers(imageId);
      }
    } else {
      await confirm?.();
    }
    await writeInventory(inventory, imageId);
    if (state.securityCatalog)
      nextState.securityCatalog = state.securityCatalog;
    if (state.advisoryPublicationAbsentAt !== undefined)
      nextState.advisoryPublicationAbsentAt = state.advisoryPublicationAbsentAt;
    await persistState(nextState, () => {
      state = nextState;
    });
  } catch (error) {
    if (!confirmed) {
      await clearActivationJournal().catch(() => {
        activationRecoveryPending = true;
      });
      throw error;
    }
    if (state.securityCatalog)
      previousState.securityCatalog = state.securityCatalog;
    if (state.advisoryPublicationAbsentAt !== undefined)
      previousState.advisoryPublicationAbsentAt =
        state.advisoryPublicationAbsentAt;
    state = previousState;
    settleProgress(op.progress, "failed");
    beginStep(op, "restore");
    let restoreError;
    try {
      await restoreActivation(snapshot);
    } catch (inner) {
      restoreError = inner;
    }
    try {
      await persistState(previousState);
      if (restoreError === undefined) await clearActivationJournal();
    } catch (inner) {
      restoreError ??= inner;
    }
    if (restoreError !== undefined) {
      activationRecoveryPending = true;
      const restoreMessage =
        restoreError instanceof Error
          ? restoreError.message
          : String(restoreError);
      await appendLog(
        op,
        `${context} failed; previous Runtime restoration was incomplete: ${restoreMessage}\n`,
      ).catch(() => {});
      throw new Error(
        `${context} failed and previous Runtime restoration was incomplete: ${restoreMessage}; original error: ${error instanceof Error ? error.message : String(error)}`,
        {
          cause: error,
        },
      );
    }
    settleProgress(op.progress, "succeeded");
    await appendLog(
      op,
      `${context} failed; previous Runtime was restored\n`,
    ).catch(() => {});
    throw new Error(
      `${context} failed and the previous Runtime was restored: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  try {
    await clearActivationJournal();
  } catch (error) {
    // The selected image and consumers are already verified and persisted.
    // A failed directory sync may have unlinked the journal in this boot.
    // Do not begin a second mutation without its recovery record.
    activationRecoveryPending = true;
    throw new Error(
      "Runtime activation was persisted but journal cleanup could not be confirmed",
      { cause: error },
    );
  }
}

async function applyRuntime(
  op,
  {
    selector,
    periodSelector,
    languages,
    desired = state.desired,
    updateReason = "manual",
    rebuildIfMissing = false,
    preservePrevious = startupRebuild,
    overrideSecurityUpdate,
    source,
    reconcileLegacy,
  },
  resolvedBase = null,
  preparedRuntime = null,
) {
  await appendLog(
    op,
    `Applying ${JSON.stringify({ selector, languages, updateReason })}\n`,
  );
  const base =
    resolvedBase ?? (await pullOrRebuildBase(op, selector, rebuildIfMissing));
  if (op.progress) op.progress.toVersion = base.snapshotDate ?? undefined;
  op.updateReason = updateReason;
  source ??= await prepareReplacementSource(op);
  const mode = replacementMode({
    overrideSecurityUpdate,
    reconcileLegacy,
    rebuildActiveBase: Boolean(state.current),
  });
  const decision = await gateReplacement(op, source, base, mode);
  const securityUpdate = securityEvidence(
    op,
    base,
    source?.digest,
    decision.warnings.candidate.fixes,
    decision.sameBase ? source.securityUpdate : undefined,
  );
  const { runtime, engineCapabilities, inventory } =
    preparedRuntime ??
    (await prepareRuntimeCandidate(
      op,
      base,
      languages,
      Boolean(securityUpdate),
    ));
  await auditTargetFix(op, securityUpdate, decision);
  const previousState = cloneState();
  const nextState = {
    ...previousState,
    previous: preservePrevious ? previousState.previous : previousState.current,
    desired,
    current: {
      selector,
      ...(periodSelector ? { periodSelector } : {}),
      updateReason,
      ...(securityUpdate ? { securityUpdate } : {}),
      ...verifiedBaseFields(base),
      runtimeRef: runtime.ref,
      runtimeImageId: runtime.imageId,
      rendererRuntimeFingerprint: runtime.rendererFingerprint,
      runtimeIdentity: runtime.identity,
      runtimeBuildProof: runtime.runtimeBuildProof,
      runtimeSource: runtime.source,
      runtimePackageRef: runtime.packageRef,
      engineCapabilities,
      snapshotDate: base.snapshotDate,
      languages,
      effectiveLanguageCollections: runtime.effectiveLanguages,
      appliedAt: new Date().toISOString(),
      legacy: false,
    },
  };
  delete nextState.pendingReconciliation;
  if (op.securityUpdateOutcomes?.validation === "running") {
    op.securityUpdateOutcomes.validation = "succeeded";
    await saveOperation(op);
  }
  await activateAndPersistState(
    op,
    previousState,
    normalizeImageSelectors(nextState),
    runtime.imageId,
    inventory,
    "Runtime apply",
    () =>
      confirmReplacement(
        op,
        source,
        { ...base, runtimeImageId: runtime.imageId },
        mode,
        decision,
      ),
  );
}

async function prepareRuntimeCandidate(op, base, languages, requireBuildProof) {
  const runtime = await acquireRuntime(op, base, languages, requireBuildProof);
  const engineCapabilities = await validateRuntime(op, runtime.ref);
  const inventory = await collectInventory(runtime.ref, engineCapabilities);
  return { runtime, engineCapabilities, inventory };
}

async function rollback(op, overrideSecurityUpdate) {
  const source = await prepareReplacementSource(op);
  const target = state.previous;
  if (!target?.runtimeImageId)
    throw new Error("No previous known-good runtime is available");
  if (op.progress) op.progress.toVersion = target.snapshotDate ?? undefined;
  op.updateReason = "rollback";
  const previousState = cloneState();
  const current = previousState.current;
  const seeded = target.legacy === true || !target.baseImageId;
  const inspected = seeded
    ? await inspectInstalledRuntime(target.runtimeImageId, recordedBase(target))
    : null;
  const base = inspected
    ? (inspected.identity ?? {
        imageId: inspected.baseId,
        snapshotDate: inspected.snapshotDate,
      })
    : await resolveManagedBase(target.baseImageId, recordedBase(target));
  const targetBase = { ...base, runtimeImageId: target.runtimeImageId };
  if (!seeded && targetBase.localMissing)
    throw new Error(
      "Previous Base is unavailable for a verified Runtime build",
    );
  const mode = {
    ...replacementMode({ overrideSecurityUpdate, rebuildActiveBase: !seeded }),
    candidateCanProveFix:
      !seeded || hasTrustedRuntimeBuildProof(target, targetBase),
  };
  const decision = await gateReplacement(op, source, targetBase, mode);
  const securityUpdate = securityEvidence(
    op,
    targetBase,
    source?.digest,
    decision.warnings.candidate.fixes,
    target.securityUpdate,
    decision.sameBase ? source.securityUpdate : undefined,
  );

  if (seeded && securityUpdate && mode.candidateCanProveFix)
    await withPrivilegedDocker((env) => verifyFixBase(op, targetBase, env));
  let nextCurrent;
  let imageId;
  let inventory;

  if (seeded) {
    await dockerLogged(op, [
      "image",
      "inspect",
      requireImageReference(target.runtimeImageId),
    ]);
    const engineCapabilities = await validateRuntime(op, target.runtimeImageId);
    imageId = target.runtimeImageId;
    inventory = await collectInventory(
      target.runtimeImageId,
      engineCapabilities,
    );
    nextCurrent = {
      ...cloneState(target),
      ...verifiedBaseFields(targetBase),
      baseDigest: targetBase.digest ?? null,
      baseImageId: targetBase.imageId,
      runtimeRef: imageId,
      engineCapabilities,
    };
  } else {
    const languages = validateLanguages(target.languages ?? []);
    const runtime = await acquireRuntime(
      op,
      targetBase,
      languages,
      Boolean(securityUpdate),
    );
    const engineCapabilities = await validateRuntime(op, runtime.ref);
    imageId = runtime.imageId;
    inventory = await collectInventory(runtime.ref, engineCapabilities);
    nextCurrent = {
      ...cloneState(target),
      ...verifiedBaseFields(targetBase),
      runtimeRef: runtime.ref,
      runtimeImageId: runtime.imageId,
      rendererRuntimeFingerprint: runtime.rendererFingerprint,
      runtimeIdentity: runtime.identity,
      runtimeBuildProof: runtime.runtimeBuildProof,
      runtimeSource: runtime.source,
      runtimePackageRef: runtime.packageRef,
      snapshotDate: targetBase.snapshotDate,
      languages,
      effectiveLanguageCollections: runtime.effectiveLanguages,
      engineCapabilities,
      rendererUpdatedAt: new Date().toISOString(),
      legacy: false,
    };
  }

  if (
    managerBuild &&
    securityUpdate &&
    !hasTrustedRuntimeBuildProof(nextCurrent, targetBase)
  )
    throw new Error("Rollback lacks manager build evidence");
  await auditTargetFix(op, securityUpdate, decision);
  delete nextCurrent.securityUpdate;
  const nextState = {
    ...previousState,
    current: {
      ...nextCurrent,
      updateReason: "rollback",
      ...(securityUpdate ? { securityUpdate } : {}),
    },
    previous: current,
    desired: {
      ...previousState.desired,
      periodSelector: nextCurrent.periodSelector,
      ...(nextCurrent.selector ? { selector: nextCurrent.selector } : {}),
      languages: nextCurrent.languages ?? [],
      autoUpdate: false,
      normalAutoUpdateMode:
        previousState.desired.normalAutoUpdateMode == null ? null : "manual",
    },
  };
  await activateAndPersistState(
    op,
    previousState,
    normalizeImageSelectors(nextState),
    imageId,
    inventory,
    "Runtime rollback",
    () =>
      confirmReplacement(
        op,
        source,
        { ...targetBase, runtimeImageId: imageId },
        mode,
        decision,
      ),
  );
}

async function revalidate(op) {
  if (!state.current?.runtimeImageId)
    throw new Error("No managed runtime is active");
  const engineCapabilities = await validateRuntime(
    op,
    state.current.runtimeImageId,
  );
  await writeInventory(
    await collectInventory(state.current.runtimeImageId, engineCapabilities),
  );
  state.current.engineCapabilities = engineCapabilities;
  await persistState();
}

async function cleanup(op, automatic = false) {
  const protectedIds = new Set();
  for (const target of [state.current, state.previous]) {
    if (target == null) continue;
    // Legacy images can lack a separate Base. Never skip a malformed ID.
    for (const id of [
      target.runtimeImageId,
      ...(target.baseImageId == null ? [] : [target.baseImageId]),
    ]) {
      if (typeof id !== "string" || !/^sha256:[a-f0-9]{64}$/.test(id))
        throw new Error("Invalid protected image identity");
      protectedIds.add(id);
    }
  }
  // Protect the actually configured renderer as well as persisted rollback state.
  const configured = rendererImageFromEnv(await readFile(rendererEnv, "utf8"));
  if (!configured)
    throw new Error("Cannot clean images without the configured renderer");
  const configuredId = (
    await dockerCapture(["image", "inspect", configured, "--format", "{{.Id}}"])
  ).trim();
  if (
    !/^sha256:[a-f0-9]{64}$/.test(configuredId) ||
    (configured.startsWith("sha256:") && configuredId !== configured)
  )
    throw new Error("Cannot verify the configured renderer image ID");
  protectedIds.add(configuredId);
  const previewDatabase =
    process.env.DATABASE_PATH ?? "/var/lib/latex-renderer/renderer.sqlite3";
  const previewPins = () =>
    retainedPreviewRuntimeIds(
      previewDatabase,
      cleanupPolicy.keepPreviewRuntimes,
    );
  for (const id of previewPins()) protectedIds.add(id);
  async function removeIfUnused(id, remove) {
    // A claim committed before this lock is visible to the final query.
    // A later claim must wait for image removal before selecting a Runtime.
    const guard = cleanupPolicy.keepPreviewRuntimes
      ? undefined
      : await tryPreviewRuntimeLock(previewDatabase, "remove");
    if (!cleanupPolicy.keepPreviewRuntimes && !guard) return;
    try {
      if (!previewPins().has(id)) await remove();
    } finally {
      await guard?.release();
    }
  }
  const ids = [
    ...new Set(
      (await dockerCapture(["image", "ls", "--all", "--no-trunc", "--quiet"]))
        .split(/\r?\n/)
        .filter((id) => /^sha256:[a-f0-9]{64}$/.test(id)),
    ),
  ];
  let removed = 0;
  for (const id of ids) {
    if (protectedIds.has(id)) continue;
    let info;
    try {
      info = JSON.parse(
        await dockerCapture(["image", "inspect", id, "--format", "{{json .}}"]),
      );
    } catch (error) {
      await appendLog(
        op,
        `cleanup warning: could not inspect ${id}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      continue;
    }
    if (
      info?.Id !== id ||
      !eligibleManagedImage(
        info,
        protectedIds,
        automatic ? cleanupPolicy.retentionHours : 0,
      )
    )
      continue;
    await removeIfUnused(id, async () => {
      try {
        await dockerLogged(op, ["image", "rm", "--force", id]);
        removed += 1;
      } catch (error) {
        await appendLog(
          op,
          `cleanup warning: ${error instanceof Error ? error.message : String(error)}\n`,
        );
      }
    });
  }
  await dockerLogged(op, [
    "builder",
    "prune",
    "--force",
    "--filter",
    "until=168h",
  ]).catch(async (error) => {
    await appendLog(
      op,
      `builder cache cleanup warning: ${error instanceof Error ? error.message : String(error)}\n`,
    );
  });
  // Age-only pruning leaves recently touched or shared cache records behind.
  // Bound unused cache independently of age; Docker preserves image layers.
  await dockerLogged(op, [
    "builder",
    "prune",
    "--all",
    "--force",
    "--keep-storage",
    String(cleanupPolicy.cacheMaxGiB * 1024 ** 3),
  ]);
  if (managerBuild) {
    await withPrivilegedDocker(async (env) => {
      Object.assign(env, await builderEndpoint(workerUser));
      const ids = await dockerCapture(
        ["image", "ls", "--all", "--no-trunc", "--quiet"],
        env,
      );
      for (const id of new Set(ids.trim().split(/\s+/))) {
        if (!/^sha256:[a-f0-9]{64}$/.test(id) || protectedIds.has(id)) continue;
        const info = await inspectRuntimeImage(id, env);
        if (
          info?.Id === id &&
          eligibleManagedImage(
            info,
            protectedIds,
            automatic ? cleanupPolicy.retentionHours : 0,
          )
        )
          await removeIfUnused(id, () =>
            runLogged(op, "/usr/bin/docker", ["image", "rm", "--force", id], {
              env,
            }),
          );
      }
      await runLogged(
        op,
        "/usr/bin/docker",
        [
          "builder",
          "prune",
          "--all",
          "--force",
          "--keep-storage",
          String(cleanupPolicy.cacheMaxGiB * 1024 ** 3),
        ],
        { env },
      );
    });
  }
  state.lastCleanupAt = new Date().toISOString();
  await persistState();
  await appendLog(
    op,
    `Removed ${removed} unused managed image(s); protected ${protectedIds.size} current/rollback/configured/preview image ID(s). Unused build cache was pruned with a ${cleanupPolicy.cacheMaxGiB} GiB retention target.\n`,
  );
}

function sameLanguages(a, b) {
  const left = validateLanguages(a ?? []);
  const right = validateLanguages(b ?? []);
  return (
    left.length === right.length &&
    left.every((item, index) => item === right[index])
  );
}

function sameSelector(a, b) {
  return a?.mode === b?.mode && (a?.value ?? null) === (b?.value ?? null);
}

async function currentRuntimeMatches(languages) {
  return (
    Boolean(state.current?.runtimeImageId) &&
    state.current?.legacy !== true &&
    sameLanguages(languages, state.current?.languages) &&
    state.current?.rendererRuntimeFingerprint ===
      (await rendererRuntimeFingerprint(join(repoRoot, "renderer")))
  );
}

async function selectInitialBase(
  op,
  languages,
  { pendingBase, pendingRuntime, recoverySource } = {},
) {
  const source =
    pendingBase && recoverySource
      ? { ...pendingBase, securityUpdate: recoverySource.securityUpdate }
      : await pullOrRebuildBase(op, { mode: "latest", value: null }, false);
  const mode = replacementMode({ initial: true });
  const sourceForCandidate = (base) =>
    initialSourceWithRequirements(recoverySource ?? source, source, base);
  const replacementSource = sourceForCandidate(source);
  const decision = decideReplacement(
    replacementSource,
    source,
    replacementCheckpoint(),
    mode,
  );
  if (
    decision.allowed &&
    (!decision.warnings.candidate.fixes.length ||
      hasTrustedRuntimeBuildProof(pendingRuntime, source))
  )
    return { base: source, source, replacementSource, decision };
  const fixed = await selectSignedReplacement(op, source, mode, languages, {
    preferSource: decision.allowed,
    sourceForCandidate,
  });
  if (fixed) return { ...fixed, source };
  return {
    base: source,
    source,
    replacementSource,
    decision: await gateReplacement(op, replacementSource, source, mode),
  };
}

function initialPreparationFor(image) {
  return state.pendingInitialRuntime?.runtimeImageId === image
    ? state.pendingInitialRuntime
    : state.initialRuntimeRecovery?.[image];
}

function matchingInitialPreparation(
  image,
  { info, identity, baseId, labels, snapshotDate },
) {
  const pending = initialPreparationFor(image);
  if (!pending) return null;
  if (
    pending.runtimeImageId !== info.Id ||
    pending.baseImageId !== baseId ||
    !pending.runtimeIdentity ||
    pending.runtimeIdentity !==
      labels["jp.n624.latex-renderer.runtime-identity"] ||
    pending.snapshotDate !== snapshotDate
  )
    throw new Error("Prepared Runtime identity changed before setup");
  const { initialReplacementSource, ...runtime } = pending;
  return {
    pending,
    runtime,
    base: identity,
    source: initialReplacementSource ?? identity,
  };
}

async function inspectInitialRuntime(image) {
  const inspected = await inspectInstalledRuntime(
    image,
    recordedBase(initialPreparationFor(image)),
  );
  const prepared = matchingInitialPreparation(image, inspected);
  if (prepared) return prepared;
  const { identity, baseId, snapshotDate } = inspected;
  const base = {
    ...(identity ?? { imageId: baseId, snapshotDate }),
    runtimeImageId: image,
  };
  return { base, source: base };
}

function initialSourceWithRequirements(source, ...bases) {
  const verified = bases.find(
    (base) =>
      base.imageId &&
      base.imageId === source.imageId &&
      base.digest &&
      base.digest === source.digest &&
      base.nativeDigests?.length === 2 &&
      !needsNativeBaseIdentity(base),
  );
  if (verified)
    source = {
      ...source,
      nativeDigests: verified.nativeDigests,
      nativePlatform: verified.nativePlatform,
      localBuild: verified.localBuild,
    };
  // An unresolved match still gates this decision. Only positive matches and
  // previously established CVEs carry forward as durable requirements.
  const cves = [
    ...new Set(
      [source, ...bases].flatMap(
        (base) =>
          decideReplacement(base, null, replacementCheckpoint())
            .establishedCoverage,
      ),
    ),
  ];
  return { ...source, ...(cves.length ? { securityUpdate: { cves } } : {}) };
}

async function refreshInitialSource(prepared) {
  const { base, source } = prepared;
  Object.assign(base, await resolveManagedBase(base.imageId, base));
  const original =
    source === base ? base : await resolveManagedBase(source.imageId, source);
  return initialSourceWithRequirements(original, base);
}

function initialPublicationMode(runtime, base) {
  return {
    ...replacementMode({ initial: true }),
    candidateCanProveFix: hasTrustedRuntimeBuildProof(runtime, base),
  };
}

function initialPublicationDecision(source, base, runtime) {
  return decideReplacement(
    initialSourceWithRequirements(source, base),
    base,
    replacementCheckpoint(),
    initialPublicationMode(runtime, base),
  );
}

async function rememberInitialSource(prepared, source) {
  if (!prepared.pending) return;
  const updated = {
    ...prepared.pending,
    ...verifiedBaseFields(prepared.base),
    initialReplacementSource: source,
  };
  if (state.pendingInitialRuntime === prepared.pending)
    state.pendingInitialRuntime = updated;
  else state.initialRuntimeRecovery[updated.runtimeImageId] = updated;
  await persistState();
}

async function reconcileDesired(
  op,
  overrideSecurityUpdate,
  rebuild = startupRebuild,
  source,
) {
  const selector = validateSelector(state.desired.selector);
  const current = state.current;
  const languages = validateLanguages(
    (rebuild && current ? current.languages : state.desired.languages) ?? [],
  );
  const runtimeMatches =
    !startupRebuild && (await currentRuntimeMatches(languages));

  let initialCheckpoint;
  if (
    !current &&
    (bootstrapInitialRuntime ||
      state.desired.securityAutoUpdateEnabled === true)
  ) {
    try {
      initialCheckpoint = await refreshAdvisoryCheckpoint();
    } catch (error) {
      if (!overrideSecurityUpdate) throw error;
      await revokeCheckpoint();
      await appendLog(
        op,
        `Initial advisory verification failed: ${error.message}\n`,
      );
    }
  }

  source ??= await prepareReplacementSource(op);
  const reconcileLegacy = current?.legacy === true;
  if (reconcileLegacy && !overrideSecurityUpdate) {
    const fixed = await selectSignedReplacement(
      op,
      source,
      replacementMode({ reconcileLegacy }),
      languages,
    );
    if (fixed)
      return applyRuntime(
        op,
        {
          selector,
          languages,
          updateReason: "reconcile",
          source,
          reconcileLegacy,
        },
        fixed.base,
        fixed.preparedRuntime,
      );
  }

  // Application deployment can rebuild the local Runtime without selecting
  // a new Base or undoing a prior automatic selection.
  if (
    current?.baseImageId &&
    (rebuild ||
      state.desired.normalAutoUpdateMode != null ||
      state.securityCatalog ||
      current.securityUpdate)
  ) {
    if (runtimeMatches) {
      await appendLog(
        op,
        "The active TeX Runtime already matches the renderer and languages.\n",
      );
      return;
    }
    let base = await resolveManagedBase(
      current.baseImageId,
      recordedBase(current),
    );
    if (base.localMissing) {
      if (!rebuild)
        throw new Error(
          "Active Base is unavailable for a verified Runtime build",
        );
      await gateReplacement(
        op,
        source,
        base,
        replacementMode({ overrideSecurityUpdate, rebuildActiveBase: true }),
      );
      if (current.baseRef !== `${baseRepository}@${current.baseDigest}`)
        throw new Error(
          "Active Base is unavailable for a verified Runtime build",
        );
      await dockerPull(op, requireImageReference(current.baseRef));
      base = await resolveManagedBase(
        current.baseImageId,
        recordedBase(current),
      );
      if (base.localMissing)
        throw new Error(
          "Managed Base does not match the reconciliation target",
        );
    }
    await applyRuntime(
      op,
      {
        selector: current.selector,
        periodSelector: current.periodSelector,
        languages,
        updateReason: current.updateReason ?? "reconcile",
        preservePrevious: rebuild,
        overrideSecurityUpdate,
        source,
        reconcileLegacy,
      },
      base,
    );
    return;
  }

  const currentMatches =
    runtimeMatches && sameSelector(selector, current?.selector);
  if (selector.mode === "latest") {
    const {
      base: latest,
      replacementSource,
      preparedRuntime,
    } = initialCheckpoint && !overrideSecurityUpdate
      ? await selectInitialBase(op, languages)
      : { base: await pullOrRebuildBase(op, selector, false) };
    if (currentMatches && state.current?.baseImageId === latest.imageId) {
      await appendLog(op, "Desired latest TeX Runtime is already active.\n");
      return;
    }
    await applyRuntime(
      op,
      {
        selector,
        languages,
        updateReason: "reconcile",
        overrideSecurityUpdate,
        source: replacementSource ?? source,
        reconcileLegacy,
      },
      latest,
      preparedRuntime,
    );
    return;
  }

  if (currentMatches) {
    await appendLog(op, "Desired pinned TeX Runtime is already active.\n");
    return;
  }
  await applyRuntime(op, {
    selector,
    languages,
    updateReason: "reconcile",
    overrideSecurityUpdate,
    source,
    reconcileLegacy,
    rebuildIfMissing: selector.mode === "date",
  });
}

async function reconcileConfiguredRuntime(
  op,
  overrideSecurityUpdate,
  rebuild = startupRebuild,
  source,
) {
  const expected = rendererImageFromEnv(await readFile(rendererEnv, "utf8"));
  const hasRuntime =
    /^sha256:[a-f0-9]{64}$/.test(expected) && expected !== emptyRuntimeImage;
  if (hasRuntime) {
    state.pendingReconciliation = {
      message: "A TeX Runtime rebuild is pending",
    };
    await persistState();
  }
  try {
    await reconcileDesired(op, overrideSecurityUpdate, rebuild, source);
    if (state.pendingReconciliation) {
      delete state.pendingReconciliation;
      await persistState();
    }
  } catch (error) {
    const configured = rendererImageFromEnv(
      await readFile(rendererEnv, "utf8"),
    );
    if (!hasRuntime || configured !== expected) throw error;
    await inspectRuntimeImage(configured);
    const warning = `Keeping the configured Runtime. Rebuild will be retried. ${error.message}`;
    state.pendingReconciliation = { message: warning };
    op.keptConfiguredRuntime = true;
    if (
      state.current &&
      state.desired.securityAutoUpdateEnabled === true &&
      !state.securityRetry
    )
      await scheduleAffectedRuntimeRetry(op);
    else await persistState();
    await auditAffectedRuntime(op);
    await appendLog(op, `WARNING: ${warning}\n`);
    throw error;
  }
}

function securityAutoUpdateStatus(desired, check, current, checkpoint) {
  if (desired.securityAutoUpdateEnabled === true)
    return check &&
      check.runtimeImageId === current?.runtimeImageId &&
      check.identity === securityIdentity(current) &&
      (check.status.endsWith("-failed") ||
        (hasFreshAdvisoryCheckpoint(checkpoint) &&
          check.checkpointDigest === checkpoint.digest))
      ? check.status
      : "awaiting-trusted-evidence";
  if (desired.securityAutoUpdateEnabled === false) return "disabled";
  return "unconfigured";
}

function normalUpdateTarget(mode, date) {
  if (mode === "daily")
    return { tag: "latest", selector: { mode: "latest", value: null } };
  if (mode === "manual") return null;
  const [weekly, monthly] = currentPeriodTags(date);
  const tag = mode === "weekly" ? weekly : monthly;
  return { tag, selector: { mode, value: tag.slice(mode.length + 1) } };
}

async function verifyCurrentSecurityBase(current) {
  if (!current?.runtimeImageId)
    throw new Error("Cannot identify the Base of the configured Runtime");
  const configured = rendererImageFromEnv(await readFile(rendererEnv, "utf8"));
  if (configured !== current.runtimeImageId)
    throw new Error("Managed Base does not match the configured Runtime");
  await verifyWorkerCopy(current.runtimeBuildProof, configured);
  const { identity, baseId, snapshotDate } = await inspectInstalledRuntime(
    configured,
    recordedBase(current),
  );
  if (
    (current.baseImageId && current.baseImageId !== baseId) ||
    (current.securityUpdate &&
      current.securityUpdate.fixedDigest !== current.baseDigest) ||
    (current.snapshotDate && current.snapshotDate !== snapshotDate)
  )
    throw new Error("Managed Base does not match the configured Runtime");
  await verifyRendererConsumers(current.runtimeImageId);
  // Keep the verified alias set. The worker cannot add an advisory match.
  if (
    managerBuild &&
    hasTrustedRuntimeBuildProof(current, recordedBase(current))
  )
    return { ...identity, ...recordedBase(current) };
  return identity ?? { imageId: baseId, snapshotDate };
}

function recordedBase(runtime) {
  return (
    runtime && {
      ref: runtime.baseRef,
      digest: runtime.baseDigest,
      imageId: runtime.baseImageId,
      digests: runtime.baseRepoDigests,
      nativeDigests: runtime.baseNativeDigests,
      nativePlatform: runtime.baseNativePlatform,
      localBuild: runtime.baseLocalBuild,
      snapshotDate: runtime.snapshotDate,
      legacy: runtime.legacy,
      securityUpdate: runtime.securityUpdate,
      runtimeImageId: runtime.runtimeImageId,
    }
  );
}

function retainRetiredBases(previousState, nextState) {
  for (const runtime of [previousState.current, previousState.previous]) {
    if (
      !runtime?.baseImageId ||
      !runtime.baseDigest ||
      [nextState.current, nextState.previous].some(
        (row) =>
          row?.baseImageId === runtime.baseImageId &&
          row.baseDigest === runtime.baseDigest,
      )
    )
      continue;
    nextState.retiredBases ??= {};
    const {
      baseImageId,
      baseDigest,
      baseRef,
      baseRepoDigests,
      baseNativeDigests,
      baseNativePlatform,
      baseLocalBuild,
      snapshotDate,
      securityUpdate,
    } = runtime;
    const identities = (nextState.retiredBases[baseImageId] ??= {});
    const retained = identities[baseDigest];
    const cves = [
      ...new Set([
        ...(retained?.securityUpdate?.cves ?? []),
        ...(securityUpdate?.cves ?? []),
      ]),
    ];
    identities[baseDigest] = {
      baseImageId,
      baseDigest,
      baseRef,
      baseRepoDigests,
      snapshotDate,
      baseNativeDigests:
        baseNativeDigests?.length === 2
          ? baseNativeDigests
          : (retained?.baseNativeDigests ?? baseNativeDigests),
      baseNativePlatform: baseNativePlatform ?? retained?.baseNativePlatform,
      ...(baseLocalBuild || retained?.baseLocalBuild
        ? { baseLocalBuild: true }
        : {}),
      ...(cves.length ? { securityUpdate: { cves } } : {}),
    };
  }
}

function replacementCheckpoint(value = state) {
  return imageRepository === baseRepository ? value.securityCatalog : undefined;
}

function replacementMode({
  overrideSecurityUpdate,
  reconcileLegacy,
  initial,
  rebuildActiveBase,
} = {}) {
  const checkpointPolicy =
    initial ||
    bootstrapInitialRuntime ||
    state.desired.securityAutoUpdateEnabled === true;
  return {
    override: overrideSecurityUpdate === true,
    reconcileLegacy,
    rebuildActiveBase,
    checkpointPolicy,
    requireCheckpoint: checkpointPolicy && !advisoryPublicationAbsent(),
  };
}

// Before the project publishes its first signed catalog there is nothing to
// verify. Accept that only while GitHub confirmed the absence moments ago and
// no checkpoint was ever held; once one exists, a missing head blocks as before.
// Activation re-checks the publication (recheckAdvisoryPublication), so this
// short window only spans one decision, not a stale observation.
const advisoryAbsenceWindowMs = 5 * 60_000;
function advisoryPublicationAbsent(value = state, now = Date.now()) {
  const observed = value.advisoryPublicationAbsentAt;
  return (
    !value.securityCatalog &&
    typeof observed === "number" &&
    observed <= now &&
    now - observed < advisoryAbsenceWindowMs
  );
}

function runningAffectedImage(value = state) {
  const decision = decideReplacement(
    recordedBase(value.current),
    null,
    replacementCheckpoint(value),
  );
  return affectedImageWarning(decision.warnings.source.affected);
}

function unresolvedAdvisoryApplicability(value = state) {
  const warning = value.unresolvedAdvisoryApplicability;
  return warning?.runtimeImageId === value.current?.runtimeImageId
    ? warning
    : undefined;
}

function securityIdentity(current) {
  const base = recordedBase(current);
  return createHash("sha256")
    .update(
      JSON.stringify([
        base?.runtimeImageId,
        base?.ref,
        base?.digest,
        base?.imageId,
        base?.digests,
        base?.nativeDigests,
        base?.snapshotDate,
        current?.runtimeBuildProof,
        base?.securityUpdate?.cves,
      ]),
    )
    .digest("hex");
}

function recordSecurityDecision(
  value,
  decision = decideReplacement(
    recordedBase(value.current),
    null,
    replacementCheckpoint(value),
  ),
  failure,
) {
  const { affected, unresolved, identified } = decision.warnings.source;
  const warning = affectedImageWarning(unresolved);
  const current = value.current;
  if (warning && current) {
    value.unresolvedAdvisoryApplicability = {
      ...warning,
      message:
        "Cannot verify advisory applicability for the configured Runtime",
      runtimeImageId: current.runtimeImageId,
    };
  } else {
    delete value.unresolvedAdvisoryApplicability;
  }
  const status =
    failure ??
    (unresolved.length
      ? "base-unidentified"
      : affected.length
        ? "affected"
        : !identified
          ? "base-unidentified"
          : current?.securityUpdate &&
              hasTrustedRuntimeBuildProof(current, recordedBase(current))
            ? "security-update-applied"
            : // Earlier releases can also display this status after a downgrade.
              !value.securityCatalog &&
                value.advisoryPublicationAbsentAt !== undefined
              ? "awaiting-trusted-evidence"
              : "no-applicable-advisory");
  value.securityCheck = {
    status,
    checkedAt: new Date().toISOString(),
    baseDigest: current?.baseDigest ?? null,
    runtimeImageId: current?.runtimeImageId,
    identity: securityIdentity(current),
    checkpointDigest: replacementCheckpoint(value)?.digest,
  };
  return status;
}

async function auditAffectedRuntime(op) {
  const warning = runningAffectedImage();
  if (
    !warning ||
    op.runningAffectedImage?.runtimeImageId === state.current.runtimeImageId
  )
    return;
  op.runningAffectedImage = {
    ...warning,
    runtimeImageId: state.current.runtimeImageId,
  };
  await saveOperation(op);
  await appendLog(
    op,
    `WARNING: ${warning.message} (${[...warning.advisoryIds, ...warning.cves].join(", ")}).\n`,
  );
}

async function keepCurrentRuntime(op, reason) {
  if (state.current) {
    state.securityReplacementWarning = {
      runtimeImageId: state.current.runtimeImageId,
      checkpointDigest: replacementCheckpoint()?.digest,
      message: reason,
    };
    recordSecurityDecision(state);
    if (
      !state.securityRetry ||
      Date.now() >= Date.parse(state.securityRetry.retryAt)
    )
      await scheduleAffectedRuntimeRetry(op);
    else await persistState();
  }
  await appendLog(op, `WARNING: Keeping the configured Runtime. ${reason}.\n`);
}

// A host that never held a checkpoint asks GitHub again right before a
// replacement decision, so a catalog published since the last check applies.
// Deployment restores stay offline and defer the rebuild to a later refresh.
async function recheckAdvisoryPublication(mode) {
  if (!mode?.checkpointPolicy || state.securityCatalog || startupRebuild)
    return mode;
  try {
    await refreshAdvisoryCheckpoint();
  } catch {
    // Without a confirmed absence or a checkpoint, the policy still applies.
  }
  return { ...mode, requireCheckpoint: !advisoryPublicationAbsent() };
}

async function gateReplacement(op, source, base, mode) {
  mode = await recheckAdvisoryPublication(mode);
  const decision = decideReplacement(
    source,
    base,
    replacementCheckpoint(),
    mode,
  );
  if (!decision.reason) return decision;
  const { affected, unresolved } = decision.warnings.candidate;
  if (!decision.allowed) {
    if (op?.id) {
      op.securityActivationBlocked = true;
      await keepCurrentRuntime(op, decision.reason);
    }
    throw Object.assign(
      new Error(
        `${decision.reason}. This activation requires an explicit security override`,
      ),
      {
        code: affected.length ? "AFFECTED_BASE" : "SECURITY_ACTIVATION_BLOCKED",
      },
    );
  }
  await recordSecurityOverride(
    op,
    base.digest,
    [
      ...decision.requiredCoverage,
      ...[...affected, ...unresolved].flatMap((entry) => entry.cves),
    ],
    [...affected, ...decision.warnings.source.affected].map(
      (entry) => entry.id,
    ),
    {
      ...(base.runtimeImageId
        ? { targetRuntimeImageId: base.runtimeImageId }
        : {}),
      ...(decision.unresolved.length
        ? {
            unresolvedAdvisoryIds: decision.unresolved.map((entry) => entry.id),
          }
        : {}),
      ...(decision.warnings.checkpointUnavailable
        ? { checkpointUnavailable: true }
        : {}),
    },
  );
  return decision;
}

async function confirmReplacement(op, source, base, mode, decision) {
  if (
    hasFreshAdvisoryCheckpoint(replacementCheckpoint()) &&
    (mode.requireCheckpoint ||
      (!(decision.sameBase && mode.rebuildActiveBase) &&
        decision.requiredCoverage.length))
  ) {
    try {
      await confirmCheckpoint(replacementCheckpoint(), {
        allowUnavailable: mode.override,
      });
    } catch (error) {
      if (op.id) await keepCurrentRuntime(op, error.message);
      throw error;
    }
  }
  await gateReplacement(op, source, base, mode);
}

function securityEvidence(op, base, fromDigest, fixes, previous, inherited) {
  if (inherited && previous) {
    previous = {
      ...previous,
      advisoryIds: [
        ...new Set([...previous.advisoryIds, ...inherited.advisoryIds]),
      ],
      cves: [...new Set([...previous.cves, ...inherited.cves])],
    };
  } else {
    previous ??= inherited;
  }
  if (
    !fixes.length ||
    fixes.every((entry) => previous?.advisoryIds?.includes(entry.id))
  )
    return previous;
  // Expiry ends an offer to install a fix. Historical matches still establish
  // signed requirements for the next Base.
  return {
    operationId: op.id,
    advisoryIds: [
      ...new Set([
        ...(previous?.advisoryIds ?? []),
        ...fixes.map((entry) => entry.id),
      ]),
    ],
    cves: [
      ...new Set([
        ...(previous?.cves ?? []),
        ...fixes.flatMap((entry) => entry.cves),
      ]),
    ],
    fromDigest: fromDigest ?? base.digest,
    fixedDigest: base.digest,
    catalogDigest: state.securityCatalog.digest,
    catalogCommit: state.securityCatalog.commit,
  };
}

async function inspectBaseIndex(imageId) {
  if (!/^sha256:[a-f0-9]{64}$/.test(imageId))
    throw new Error("Invalid immutable Base image ID");
  const output = await withContainerEngine(() =>
    runCapture(
      "/usr/bin/curl",
      [
        "--disable",
        "--silent",
        "--show-error",
        "--fail",
        "--noproxy",
        "*",
        "--unix-socket",
        join(runtimeDir, "docker.sock"),
        `http://localhost/v1.48/images/${encodeURIComponent(imageId)}/json?manifests=true`,
      ],
      { timeoutMs: baseMetadataTimeoutMs, maxOutputBytes: 2 * 1024 * 1024 },
    ),
  );
  return JSON.parse(output);
}

async function resolveManagedBase(
  imageId,
  saved,
  { requestedDigest, env } = {},
) {
  const catalog = advisoryPolicy(replacementCheckpoint());
  const retained = state.retiredBases?.[imageId]?.[saved?.digest];
  const record =
    saved && saved.nativeDigests?.length !== 2 && !saved.localBuild && retained
      ? {
          ...saved,
          nativeDigests: retained.baseNativeDigests,
          nativePlatform: retained.baseNativePlatform,
          localBuild: retained.baseLocalBuild,
        }
      : saved;
  const { local, identity, ...base } = await resolveBaseIdentity(
    imageId,
    record,
    {
      os: "linux",
      architecture: process.arch === "x64" ? "amd64" : process.arch,
    },
    {
      inspect: (id) =>
        inspectDockerImage(id, env, { timeoutMs: baseMetadataTimeoutMs }),
      validateLocal: baseRepositoryLabel,
      inspectIndex: inspectBaseIndex,
      repository: imageRepository,
      requestedDigest,
      bindings: catalog?.platformDigests,
      resolveMetadata: Boolean(catalog?.advisories.length),
      registry: publicBaseRegistry(),
      metadataTimeoutMs: baseExportTimeoutMs,
      readMetadata: (id, digests, timeoutMs) =>
        withPrivilegedDocker((dockerEnv) =>
          withContainerEngine(() =>
            readLocalBaseMetadata(id, digests, { env: dockerEnv, timeoutMs }),
          ),
        ),
    },
  );
  if (
    requestedDigest &&
    !local?.RepoDigests?.includes(`${imageRepository}@${requestedDigest}`) &&
    ![identity?.index, identity?.manifest, identity?.config].includes(
      requestedDigest,
    )
  )
    throw new Error("Pulled Base does not match the requested registry digest");
  const repository = local && baseRepositoryLabel(local);
  const snapshotDate = local
    ? snapshotDateFromRepository(repository)
    : saved?.snapshotDate;
  if (saved?.snapshotDate && snapshotDate !== saved.snapshotDate)
    throw new Error("Local Base snapshot does not match the saved Base");
  return {
    ...base,
    repository,
    snapshotDate,
    ...debianPins(local?.Config?.Labels),
  };
}

function debianPins(labels) {
  const snapshot = labels?.["jp.n624.latex-renderer.debian.snapshot"];
  const digest = labels?.["jp.n624.latex-renderer.debian.image-digest"];
  return {
    ...(/^\d{8}T\d{6}Z$/.test(snapshot ?? "")
      ? { debianSnapshot: snapshot }
      : {}),
    ...(/^sha256:[a-f0-9]{64}$/.test(digest ?? "")
      ? { debianImageDigest: digest }
      : {}),
  };
}

// Revisions share the TeX Live date, so their Debian snapshots decide.
function isOlderBase(base, current) {
  if (!validDate(current?.snapshotDate) || !validDate(base.snapshotDate))
    return false;
  if (base.snapshotDate !== current.snapshotDate)
    return base.snapshotDate < current.snapshotDate;
  return Boolean(
    base.debianSnapshot &&
    current.debianSnapshot &&
    base.debianSnapshot < current.debianSnapshot,
  );
}

async function keepNewerBase(op, tag, withheld) {
  state.olderSnapshotWithheld = withheld;
  await appendLog(
    op,
    `Keeping the active Base (${state.current.snapshotDate}) because ${tag} has an older snapshot (${withheld.snapshotDate}).\n`,
  );
}

async function verifyFixBase(op, base, env) {
  const verified = await resolveManagedBase(base.imageId, base, { env });
  if (
    !verified.localMissing &&
    !needsNativeBaseIdentity(verified) &&
    JSON.stringify(verified.nativeDigests) ===
      JSON.stringify(base.nativeDigests)
  )
    return verified.buildRef;
  await appendLog(
    op,
    "Local native Base identities do not match the verified fix.\n",
  );
  throw new Error("Local Base image does not match signed fix evidence");
}

async function prepareReplacementSource(op) {
  const current = state.current;
  if (!current) return null;
  if (!replacementCheckpoint() && !current.securityUpdate)
    return recordedBase(current);

  const base = await verifyCurrentSecurityBase(current);
  const source = {
    ...base,
    legacy: current.legacy,
    securityUpdate: current.securityUpdate,
  };
  const decision = decideReplacement(source, null, replacementCheckpoint());
  const securityUpdate = securityEvidence(
    op,
    base,
    current.baseDigest,
    decision.warnings.source.fixes,
    current.securityUpdate,
  );
  if (managerBuild && !hasTrustedRuntimeBuildProof(current, base)) {
    // Preserve coverage requirements for replacement without certifying a legacy build.
    recordSecurityDecision(state, decision);
    await persistState();
    return { ...source, securityUpdate };
  }
  if (securityUpdate !== current.securityUpdate) {
    op.activeSecurityUpdate = securityUpdate;
    await saveOperation(op);
  }
  const next = {
    ...state,
    current: { ...current, ...verifiedBaseFields(base), securityUpdate },
  };
  recordSecurityDecision(next, decision);
  await persistState(next, () => {
    state = next;
  });
  return { ...source, securityUpdate };
}

async function auditTargetFix(op, evidence, decision) {
  if (!evidence) return;
  if (managerBuild) {
    // Historical worker claims still constrain replacement, but cannot supply
    // new evidence without a signed match on the independently checked Base.
    const fixes = decision.warnings.candidate.fixes;
    const ids = new Set(fixes.map((entry) => entry.id));
    const cves = new Set(fixes.flatMap((entry) => entry.cves));
    if (
      !evidence.advisoryIds.every((id) => ids.has(id)) ||
      !evidence.cves.every((cve) => cves.has(cve))
    )
      throw new Error("Signed fix does not cover the verified manager build");
  }
  op.securityUpdate = evidence;
  await saveOperation(op);
}

async function revokeCheckpoint() {
  if (!state.securityCatalog?.confirmedUntil) return;
  const next = {
    ...state,
    securityCatalog: { ...state.securityCatalog, confirmedUntil: null },
  };
  await persistState(next, () => {
    state = next;
  });
}

async function confirmCheckpoint(verified, { allowUnavailable = false } = {}) {
  try {
    await confirmAdvisoryHead(verified, fetchWithTimeout, advisoryMaxAgeMs);
    return true;
  } catch (error) {
    await revokeCheckpoint();
    if (!allowUnavailable) throw error;
    return false;
  }
}

async function selectSignedReplacement(
  op,
  source,
  mode,
  languages,
  options = {},
) {
  const { preferSource = false, sourceForCandidate = () => source } = options;
  const checkpoint = replacementCheckpoint();
  const observation = decideReplacement(source, null, checkpoint);
  if (
    !hasFreshAdvisoryCheckpoint(checkpoint) ||
    !observation.requiredCoverage.length ||
    (observation.unresolved.length &&
      !(mode.reconcileLegacy && source.legacy)) ||
    observation.warnings.affectedOnly.length
  )
    return null;
  const required = new Set(observation.requiredCoverage);
  const digests = effectiveAdvisories(advisoryPolicy(checkpoint))
    .filter(
      (entry) =>
        advisoryIsFresh(entry) && entry.cves.some((cve) => required.has(cve)),
    )
    .map((entry) => entry.fixedDigest)
    .filter((digest) => digest && digest !== source.digest);
  if (preferSource) digests.push(source.digest);
  return selectAndPrepareCandidate(
    digests,
    async (digest) => {
      if (op.id) {
        const offered = decideReplacement({ digest }, null, checkpoint).warnings
          .source.fixes;
        if (managerBuild)
          await appendLog(op, `Preparing authorized signed Base ${digest}.\n`);
        else
          op.securityUpdate = securityEvidence(
            op,
            { digest },
            source.digest,
            offered,
          );
        op.securityUpdateOutcomes = {
          pull: "running",
          validation: "pending",
          activation: "pending",
        };
        await saveOperation(op);
      }
      let base = source;
      if (digest !== source.digest || source.localMissing) {
        const ref = selectorReference({ mode: "digest", value: digest });
        await dockerPull(op, ref);
        base = await inspectBase(ref);
      }
      if (op.id) {
        op.securityUpdateOutcomes.pull = "succeeded";
        op.securityUpdateOutcomes.validation = "running";
      }
      const replacementSource = sourceForCandidate(base);
      const decision = decideReplacement(
        replacementSource,
        base,
        checkpoint,
        mode,
      );
      if (!decision.allowed) throw new Error(decision.reason);
      const preparedRuntime = await prepareRuntimeCandidate(
        op,
        base,
        languages,
        true,
      );
      return { base, decision, preparedRuntime, replacementSource };
    },
    async (digest, error) => {
      if (op.id) {
        const outcomes = op.securityUpdateOutcomes;
        if (outcomes.pull === "running") outcomes.pull = "failed";
        else outcomes.validation = "failed";
        await saveOperation(op);
      }
      await appendLog(
        op,
        `Signed fix ${digest} could not be prepared: ${error.message}\n`,
      );
    },
    preferSource ? source.digest : undefined,
    { date: source.snapshotDate, registry: publicBaseRegistry },
  );
}

async function refreshAdvisoryCheckpoint() {
  if (imageRepository !== baseRepository)
    throw new Error("Signed advisories require the project Base repository");
  let verified;
  try {
    verified = await fetchSignedAdvisoryCatalog();
  } catch (error) {
    if (error?.code !== "ADVISORY_UNPUBLISHED" || state.securityCatalog)
      throw error;
    const next = { ...state, advisoryPublicationAbsentAt: Date.now() };
    await persistState(next, () => {
      state = next;
    });
    console.error(
      "WARNING: No signed advisory catalog has been published yet; Runtime builds continue without a checkpoint.",
    );
    return null;
  }
  return storeAdvisoryCheckpoint(verified);
}

function fetchSignedAdvisoryCatalog() {
  return fetchAdvisoryCatalog({
    fetchImpl: fetchWithTimeout,
    directory: tmpdir(),
    previous: state.securityCatalog,
    maxAgeMs: advisoryMaxAgeMs,
    onHead: async (head) => {
      // A visible publication ends the absence, even if it fails verification.
      if (head && state.advisoryPublicationAbsentAt !== undefined) {
        const next = { ...state };
        delete next.advisoryPublicationAbsentAt;
        await persistState(next, () => {
          state = next;
        });
      }
      const saved = state.securityCatalog;
      if (head?.commit !== saved?.commit || head?.tree !== saved?.tree)
        await revokeCheckpoint();
    },
    verify: async (args, stage) =>
      runGitHubCli(args, {
        cwd: stage,
        env: await githubCliEnvironment(stage),
        signal: globalThis.AbortSignal.timeout(fetchTimeoutMs),
        maxOutputBytes: 128 * 1024,
      }),
  });
}

async function storeAdvisoryCheckpoint(verified) {
  const previous = state.securityCatalog;
  const priorBindings = advisoryPolicy(previous)?.platformDigests;
  let platformDigests;
  let bindingError;
  try {
    platformDigests = await bindAdvisoryPlatforms(
      advisoryPolicy({
        ...verified,
        admittedAdvisoryIds: previous?.admittedAdvisoryIds,
      }),
      priorBindings,
      publicBaseRegistry(),
      false,
    );
  } catch (error) {
    // Legacy checkpoints did not sign platform bindings. Retain confirmed
    // affected scope even if an old registry version cannot be resolved.
    platformDigests = { ...priorBindings, ...verified.catalog.platformDigests };
    bindingError = error;
  }
  await confirmCheckpoint(verified);
  const additionalBindings = Object.fromEntries(
    Object.entries(platformDigests).filter(
      ([digest]) =>
        !Object.hasOwn(verified.catalog.platformDigests ?? {}, digest),
    ),
  );
  const checkpoint = {
    ...verified,
    admittedAdvisoryIds: admitAdvisoryEntries(
      verified.catalog,
      previous?.admittedAdvisoryIds,
    ),
    ...(Object.keys(additionalBindings).length
      ? { platformDigests: additionalBindings }
      : {}),
    confirmedUntil: bindingError
      ? null
      : Date.parse(verified.catalog.publishedAt) + advisoryMaxAgeMs,
  };
  const next = { ...state, securityCatalog: checkpoint };
  delete next.advisoryPublicationAbsentAt;
  await persistState(next, () => {
    state = next;
  });
  if (bindingError) throw bindingError;
  return checkpoint;
}

function nextSecurityRetry(value) {
  const baseDigest = value.current.baseDigest;
  const previous = value.securityRetry;
  const attempts =
    previous && previous.baseDigest === baseDigest
      ? Math.min(previous.attempts + 1, 3)
      : 1;
  const retryAt = new Date(
    Date.now() + 3_600_000 * 2 ** (attempts - 1),
  ).toISOString();
  return { baseDigest, attempts, retryAt };
}

async function scheduleAffectedRuntimeRetry(op) {
  state.securityRetry = nextSecurityRetry(state);
  await persistState();
  await auditAffectedRuntime(op);
  await appendLog(
    op,
    `Next scheduled security retry is due at ${state.securityRetry.retryAt}.\n`,
  );
}

async function refreshSecurityUpdate(op, { applyFixes = true } = {}) {
  let failure = "advisory-check-failed";
  try {
    await refreshAdvisoryCheckpoint();
    const source = await prepareReplacementSource(op);
    const decision = decideReplacement(source, null, replacementCheckpoint());
    // Source preparation can return without recording a check.
    if (!source || !state.securityCatalog)
      recordSecurityDecision(state, decision);
    const { affected, unresolved, identified } = decision.warnings.source;
    await auditAffectedRuntime(op);
    await appendLog(
      op,
      `Security automatic update: ${state.securityCheck?.status ?? "base-unidentified"}.\n`,
    );
    if (unresolved.length || !identified) {
      await appendLog(
        op,
        "WARNING: Cannot verify advisory applicability for the configured Runtime.\n",
      );
      if (applyFixes && !state.pendingReconciliation && affected.length === 0)
        await scheduleAffectedRuntimeRetry(op);
    }
    if (!applyFixes || (state.pendingReconciliation && state.current?.legacy))
      return source;
    if (decision.warnings.affectedOnly.length) {
      await keepCurrentRuntime(
        op,
        "A signed advisory for the configured Runtime has no verified fixed Base yet",
      );
      return null;
    }
    if (!affected.length) {
      if (!unresolved.length && identified) {
        if (
          state.securityReplacementWarning?.checkpointDigest !==
          replacementCheckpoint()?.digest
        )
          delete state.securityReplacementWarning;
        if (!state.securityReplacementWarning) delete state.securityRetry;
      }
      return unresolved.length && identified && !state.pendingReconciliation
        ? null
        : source;
    }
    failure = "security-update-failed";
    const languages = validateLanguages(state.desired.languages ?? []);
    const fixed = await selectSignedReplacement(
      op,
      source,
      replacementMode(),
      languages,
    );
    if (!fixed)
      throw new Error(
        "Applicable signed advisory has expired or has no qualifying fixed Base",
      );
    await applyRuntime(
      op,
      {
        selector: { mode: "digest", value: fixed.base.digest },
        languages,
        updateReason: "security",
        source,
      },
      fixed.base,
      fixed.preparedRuntime,
    );
    await appendLog(
      op,
      "Security automatic update: security-update-applied.\n",
    );
    return null;
  } catch (error) {
    if (op.securityUpdateOutcomes?.validation === "running") {
      op.securityUpdateOutcomes.validation = "failed";
      await saveOperation(op);
    }
    if (!activationCommitted(op.id, op.securityActivationTarget)) {
      recordSecurityDecision(state, undefined, failure);
      await appendLog(op, `Security automatic update: ${failure}.\n`);
      if (
        state.current &&
        (runningAffectedImage() || unresolvedAdvisoryApplicability())
      )
        await scheduleAffectedRuntimeRetry(op);
    }
    throw error;
  }
}

async function resumeSecurityAfterDowngrade(op) {
  const pause = state.securityDowngradePause;
  if (!pause) return;
  await appendLog(
    op,
    `${pause.reason} Recovery release ${pause.releaseId}, recorded at ${pause.pausedAt}.\n`,
  );
  try {
    await refreshSecurityUpdate(op, {
      applyFixes: state.desired.securityAutoUpdateEnabled === true,
    });
  } finally {
    // A failed check is also a completed attempt. Leave retries to the normal
    // refresh schedule instead of the recovery monitor.
    const { status, checkedAt } = state.securityCheck;
    const next = {
      ...state,
      lastSecurityDowngradeCheck: {
        ...pause,
        status,
        checkedAt,
        operationId: op.id,
      },
    };
    delete next.securityDowngradePause;
    await persistState(next, () => {
      state = next;
    });
    console.log(
      `TeX security recheck after application recovery completed at ${checkedAt} with result ${status} (${op.id}).`,
    );
  }
}

function publicBaseRegistry() {
  return registryClient({
    repository: imageRepository,
    fetchImpl: async (url, init) => {
      const response = await fetchWithTimeout(url, {
        ...init,
        signal: undefined,
      });
      assertPublicRegistryResponse(response);
      return response;
    },
  });
}

async function publishedUpdateCandidate(tag) {
  const candidate = await publicBaseRegistry().manifest(tag);
  if (!candidate || tag === "latest") return candidate;
  const pins = isBaseRevisionTag(tag) ? revisionPinStore : periodPinStore;
  const pinned = await pins({ fetchImpl: fetchWithTimeout }).read(tag);
  if (candidate.digest !== pinned)
    throw new Error(
      `${tag} does not match its recorded ${isBaseRevisionTag(tag) ? "revision" : "period"} pin`,
    );
  return candidate;
}

// Scheduled work that is not urgent checks the host load before it starts. It
// ends its turn instead of waiting here, so it holds no lock in the meantime.
async function checkScheduledStart(work, dueAt) {
  const path = imageRecords(stateRoot);
  const previous = readWorkRecords(path)[work];
  // The service environment does not contain every setting of renderer.env.
  const environment = parseEnv(await readFile(rendererEnv, "utf8"));
  const result = createStartCheck({
    environment,
    databasePath:
      environment.DATABASE_PATH ?? "/var/lib/latex-renderer/renderer.sqlite3",
    storagePath: join(workerHome, ".local/share/docker"),
    previous,
    otherWork: () =>
      backupIsRunning(process.env.BACKUP_SOURCE_COORDINATION_DIR) ||
      verificationIsRunning(),
  })(work);
  const { outcome, since, until } = decideStart(
    work,
    result,
    dueAt ?? previous?.since,
  );
  if (
    outcome === "wait" &&
    saveWorkRecord(path, work, {
      ...result,
      state: "waiting",
      since,
      until,
      checkedAt: new Date().toISOString(),
    })
  )
    return { wait: true, until, reasons: result.reasons };
  saveWorkRecord(path, work, null);
  return { wait: false, reasons: result.reasons };
}

function clearNormalUpdateWait() {
  saveWorkRecord(imageRecords(stateRoot), "tex_update", null);
}

async function postponeNormalUpdate(op) {
  const { wait, until, reasons } = await checkScheduledStart("tex_update");
  if (wait) {
    await appendLog(
      op,
      `The update waits for the next scheduled check (${reasons.join(", ")}). It starts at the first check after ${until} at the latest.\n`,
    );
    return true;
  }
  if (reasons.includes("storage_low"))
    throw new Error(
      "The scheduled TeX update did not start because free storage stayed below MIN_FREE_STORAGE_BYTES",
    );
  if (reasons.length)
    await appendLog(
      op,
      `The update starts after the longest wait (${reasons.join(", ")}).\n`,
    );
  return false;
}

async function refreshAutomaticUpdates(op, scheduled = false) {
  if (state.securityDowngradePause) return resumeSecurityAfterDowngrade(op);
  const { desired } = state;
  let source;
  if (desired.securityAutoUpdateEnabled === true) {
    if (
      !state.current &&
      rendererImageFromEnv(await readFile(rendererEnv, "utf8")) ===
        emptyRuntimeImage
    )
      return reconcileDesired(op);
    const retry = state.securityRetry;
    if (
      scheduled &&
      retry?.baseDigest === state.current?.baseDigest &&
      Date.now() < Date.parse(retry?.retryAt)
    ) {
      await auditAffectedRuntime(op);
      await appendLog(op, `Security retry deferred until ${retry.retryAt}.\n`);
      return;
    }
    source = await refreshSecurityUpdate(op);
    if (!source) return;
  } else {
    await appendLog(
      op,
      `Security automatic update: ${securityAutoUpdateStatus(desired)}.\n`,
    );
    source = await prepareReplacementSource(op);
  }
  if (state.pendingReconciliation) {
    await reconcileConfiguredRuntime(
      op,
      false,
      Boolean(state.current && !state.current.legacy),
      source,
    );
    return;
  }
  const { current } = state;
  const target = normalUpdateTarget(
    effectiveNormalUpdateMode(desired),
    new Date(),
  );
  if (!target) {
    delete state.olderSnapshotWithheld;
    clearNormalUpdateWait();
    await appendLog(op, "Normal automatic updates are disabled.\n");
    return;
  }
  const candidate = await publishedUpdateCandidate(target.tag);
  const withheld = state.olderSnapshotWithheld;
  delete state.olderSnapshotWithheld;
  if (!candidate) {
    clearNormalUpdateWait();
    await appendLog(op, `No published Base is available for ${target.tag}.\n`);
    return;
  }
  const languages = validateLanguages(desired.languages ?? []);
  if (
    current?.baseDigest === candidate.digest &&
    (await currentRuntimeMatches(languages))
  ) {
    clearNormalUpdateWait();
    await appendLog(
      op,
      `Already using the Base for ${target.tag} with the desired Runtime.\n`,
    );
    return;
  }
  // Avoid pulling a normal update when none of its published platforms
  // can provide the required CVEs. Activation still verifies local identity.
  const checkpoint = replacementCheckpoint();
  if (
    source &&
    source.digest !== candidate.digest &&
    decideReplacement(source, null, checkpoint).requiredCoverage.length
  ) {
    const digests = await baseDigestIdentities(candidate.digest, {
      manifest(digest) {
        return digest === candidate.digest
          ? candidate
          : publicBaseRegistry().manifest(digest);
      },
    }).catch(() => null);
    if (
      digests &&
      decideReplacement(
        source,
        {
          digest: candidate.digest,
          digests,
        },
        checkpoint,
      ).missingCoverage.length
    ) {
      clearNormalUpdateWait();
      await keepCurrentRuntime(
        op,
        "Candidate lacks signed evidence for the required CVEs",
      );
      await appendLog(
        op,
        `Keeping the active Base because ${target.tag} lacks signed evidence for the installed CVEs.\n`,
      );
      return;
    }
  }
  // Cleanup can remove a withheld Base. Compare its saved dates with the
  // active Base again instead of pulling the same digest on every check.
  if (
    target.selector.mode !== "latest" &&
    withheld?.digest === candidate.digest &&
    isOlderBase(withheld, current)
  ) {
    clearNormalUpdateWait();
    await keepNewerBase(op, target.tag, withheld);
    return;
  }
  // The first Runtime does not wait, because nothing can render without it.
  if (scheduled && current) {
    if (await postponeNormalUpdate(op)) return;
  } else clearNormalUpdateWait();
  const ref = selectorReference({ mode: "digest", value: candidate.digest });
  await dockerPull(op, ref);
  const base = await inspectBase(ref);
  if (target.selector.mode !== "latest" && isOlderBase(base, current)) {
    await keepNewerBase(op, target.tag, {
      digest: candidate.digest,
      snapshotDate: base.snapshotDate,
      debianSnapshot: base.debianSnapshot,
    });
    return;
  }
  try {
    await applyRuntime(
      op,
      { selector: target.selector, languages, updateReason: "normal", source },
      base,
    );
  } catch (error) {
    if (!["AFFECTED_BASE", "SECURITY_ACTIVATION_BLOCKED"].includes(error.code))
      throw error;
    if (error.message.includes("Candidate lacks signed evidence"))
      await appendLog(
        op,
        `Keeping the active Base because ${target.tag} lacks signed evidence for the installed CVEs.\n`,
      );
  }
}

function legacyAutoUpdateFlag(mode, selector) {
  return mode === "daily" && selector?.mode === "latest";
}

async function recordSecurityOverride(
  op,
  targetDigest,
  cves,
  advisoryIds,
  details,
) {
  const current = state.current;
  const ids = [
    ...new Set([
      ...(op.securityOverride?.advisoryIds ?? []),
      ...(advisoryIds ?? []),
    ]),
  ];
  op.securityOverride = {
    ...op.securityOverride,
    ...details,
    fromDigest: current?.baseDigest ?? null,
    targetDigest: targetDigest ?? null,
    cves: [...new Set([...(op.securityOverride?.cves ?? []), ...cves])],
    ...(ids.length ? { advisoryIds: ids } : {}),
    ...(current?.securityUpdate
      ? { securityUpdateOperationId: current.securityUpdate.operationId }
      : {}),
  };
  await saveOperation(op);
}

async function startApply(body) {
  const selector = validateSelector(body?.selector);
  const languages = validateLanguages(body.languages ?? []);
  const { autoUpdate, overrideSecurityUpdate } = body;
  if (autoUpdate !== undefined && typeof autoUpdate !== "boolean")
    throw httpError(400, "INVALID_AUTO_UPDATE", "autoUpdate must be a boolean");
  if (
    overrideSecurityUpdate !== undefined &&
    typeof overrideSecurityUpdate !== "boolean"
  )
    throw httpError(
      400,
      "INVALID_SECURITY_OVERRIDE",
      "overrideSecurityUpdate must be a boolean",
    );
  if (autoUpdate === true && selector.mode !== "latest")
    throw httpError(
      400,
      "INVALID_AUTO_UPDATE",
      "autoUpdate is only available with the latest selector",
    );

  return startOperation("apply", async (op) => {
    const source = await prepareReplacementSource(op);
    const previous = state.desired;
    const current = state.current;
    const activeSelector = current?.periodSelector ?? current?.selector;
    // Keep the active Monthly or revision Base even after its tag moves or expires.
    const activeFixedRef =
      ["monthly", "revision"].includes(selector.mode) &&
      sameSelector(selector, activeSelector)
        ? current?.baseRef
        : null;
    const signedFixRef =
      source?.securityUpdate &&
      !overrideSecurityUpdate &&
      sameSelector(selector, previous.selector)
        ? source.ref
        : null;
    const retainedRef = activeFixedRef ?? signedFixRef;
    const base = retainedRef
      ? await resolveManagedBase(current.baseImageId, recordedBase(current))
      : null;
    if (base?.localMissing)
      throw new Error(
        "Active Base is unavailable for a verified Runtime build",
      );
    let normalAutoUpdateMode = previous.normalAutoUpdateMode;
    const followsLatest =
      selector.mode === "latest" &&
      (autoUpdate ?? effectiveNormalUpdateMode(previous) === "daily");
    // Keep legacy installations on the boolean representation until the
    // owner explicitly configures a mode.
    if (normalAutoUpdateMode != null) {
      if (selector.mode !== "latest" || autoUpdate === false)
        normalAutoUpdateMode = "manual";
      if (autoUpdate === true) normalAutoUpdateMode = "daily";
    }
    await applyRuntime(
      op,
      {
        source,
        overrideSecurityUpdate,
        selector,
        languages,
        rebuildIfMissing: body.rebuildIfMissing !== false,
        desired: {
          ...previous,
          periodSelector: undefined,
          selector,
          languages,
          normalAutoUpdateMode,
          autoUpdate:
            normalAutoUpdateMode == null
              ? followsLatest
              : legacyAutoUpdateFlag(normalAutoUpdateMode, selector),
        },
      },
      base,
    );
  });
}

async function setUpdatePolicy(input) {
  const keys = Object.keys(input ?? {});
  if (
    !keys.length ||
    keys.some(
      (key) =>
        !["normalAutoUpdateMode", "securityAutoUpdateEnabled"].includes(key),
    )
  ) {
    throw httpError(
      400,
      "INVALID_UPDATE_POLICY",
      "Specify normalAutoUpdateMode, securityAutoUpdateEnabled, or both",
    );
  }
  const { normalAutoUpdateMode, securityAutoUpdateEnabled } = input;
  if (
    Object.hasOwn(input, "normalAutoUpdateMode") &&
    !normalUpdateModes.includes(normalAutoUpdateMode)
  ) {
    throw httpError(
      400,
      "INVALID_NORMAL_UPDATE_MODE",
      "normalAutoUpdateMode must be daily, weekly, monthly or manual",
    );
  }
  if (
    Object.hasOwn(input, "securityAutoUpdateEnabled") &&
    typeof securityAutoUpdateEnabled !== "boolean"
  ) {
    throw httpError(
      400,
      "INVALID_SECURITY_UPDATE_SETTING",
      "securityAutoUpdateEnabled must be a boolean",
    );
  }

  return serializeMutation(async () => {
    if (quiescing || activationRecoveryPending)
      throw httpError(
        503,
        "IMAGE_MANAGER_QUIESCING",
        "Image Manager is quiescing for deployment",
      );
    if (activeOperationId)
      throw httpError(
        409,
        "IMAGE_OPERATION_ACTIVE",
        "Update policy cannot change while an image operation is running",
      );
    return withImageMutation(async () => {
      const next = {
        ...state,
        desired: {
          ...state.desired,
          ...input,
          autoUpdate:
            normalAutoUpdateMode === undefined
              ? state.desired.autoUpdate
              : legacyAutoUpdateFlag(
                  normalAutoUpdateMode,
                  state.desired.selector,
                ),
        },
      };
      let renamed = false;
      try {
        await persistState(next, () => {
          renamed = true;
        });
      } catch (error) {
        if (renamed) {
          state = next;
          quiescing = true;
        }
        const failure = renamed
          ? httpError(
              503,
              "IMAGE_UPDATE_POLICY_RECOVERY_REQUIRED",
              "Update policy durability is unconfirmed. Restart the Image Manager and verify the policy before retrying",
            )
          : httpError(
              503,
              "IMAGE_UPDATE_POLICY_WRITE_FAILED",
              "Image Manager could not save the update policy",
            );
        failure.cause = error;
        throw failure;
      }
      state = next;
      return updatePolicyView();
    });
  });
}

function updatePolicyView(value = state, enabled = managerBuild) {
  const { desired, current, securityCatalog } = value;
  const securityCheck =
    !(
      enabled &&
      current?.securityUpdate &&
      !hasTrustedRuntimeBuildProof(current, recordedBase(current), enabled)
    ) && value.securityCheck?.identity === securityIdentity(current)
      ? value.securityCheck
      : null;
  return {
    normalAutoUpdateMode: desired.normalAutoUpdateMode ?? null,
    effectiveNormalAutoUpdateMode: effectiveNormalUpdateMode(desired),
    securityAutoUpdateEnabled: desired.securityAutoUpdateEnabled ?? null,
    securityAutoUpdateStatus: value.securityDowngradePause
      ? "paused-for-downgrade"
      : securityAutoUpdateStatus(
          desired,
          securityCheck,
          current,
          securityCatalog,
        ),
    ...(securityCheck
      ? {
          securityCheckedAt: securityCheck.checkedAt,
          lastSecurityCheckStatus: securityCheck.status,
          lastSecurityCheckBaseDigest: securityCheck.baseDigest,
        }
      : {}),
  };
}

async function setCountryOverride(country) {
  return serializeMutation(async () => {
    if (quiescing || activationRecoveryPending) {
      throw httpError(
        503,
        "IMAGE_MANAGER_QUIESCING",
        "Image Manager is quiescing for deployment",
      );
    }
    if (activeOperationId) {
      throw httpError(
        409,
        "IMAGE_OPERATION_ACTIVE",
        "Country override cannot change while an image operation is running",
      );
    }
    if (country !== null && !/^[A-Z]{2}$/.test(country)) {
      throw httpError(
        400,
        "INVALID_COUNTRY",
        "country must be a two-letter ISO code or null",
      );
    }
    await withImageMutation(async () => {
      state.desired.countryOverride = country;
      await persistState();
    });
  });
}

async function quiesceManager() {
  return serializeMutation(async () => {
    if (activeOperationId) {
      throw httpError(
        409,
        "IMAGE_OPERATION_ACTIVE",
        "Cannot quiesce while an image operation is running",
      );
    }
    quiescing = true;
    return { quiescing: true };
  });
}

async function listRegistryTags() {
  const registryToken = await registryPullToken();
  const response = await fetchWithTimeout(
    `https://ghcr.io/v2/${ghcrOwner}/${ghcrName}/tags/list?n=1000`,
    { headers: { Authorization: `Bearer ${registryToken}` } },
  );
  assertPublicRegistryResponse(response);
  if (!response.ok) throw new Error(`GHCR tag list failed: ${response.status}`);
  const tags = (await response.json()).tags ?? [];
  if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== "string")) {
    throw new Error("GHCR tag list response is invalid");
  }
  return tags;
}

async function registryPullToken() {
  const tokenResponse = await fetchWithTimeout(
    `https://ghcr.io/token?service=ghcr.io&scope=${encodeURIComponent(`repository:${ghcrOwner}/${ghcrName}:pull`)}`,
  );
  assertPublicRegistryResponse(tokenResponse);
  if (!tokenResponse.ok)
    throw new Error(`GHCR token request failed: ${tokenResponse.status}`);
  const tokenBody = await tokenResponse.json();
  const registryToken =
    typeof tokenBody?.token === "string" ? tokenBody.token : "";
  if (!registryToken)
    throw new Error("GHCR token response did not include a registry token");
  return registryToken;
}

function assertPublicRegistryResponse(response) {
  if (response.status === 401 || response.status === 403) {
    throw new Error(
      "GHCR Base is not publicly readable. Set the container package visibility to Public before applying it.",
    );
  }
}

async function listImages() {
  const tags = await listRegistryTags();
  return {
    repository: imageRepository,
    latest: tags.includes("latest"),
    digests: [
      ...new Set(
        [state.current?.baseDigest, state.previous?.baseDigest].filter(
          (digest) => /^sha256:[a-f0-9]{64}$/.test(digest ?? ""),
        ),
      ),
    ],
    revisions: tags
      .filter((tag) => isBaseRevisionTag(tag))
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true })),
    daily: tags
      .filter((tag) => validDate(tag))
      .sort()
      .reverse(),
    weekly: tags
      .filter((tag) => /^weekly-/.test(tag) && validIsoWeek(tag.slice(7)))
      .map((tag) => tag.slice(7))
      .sort()
      .reverse(),
    monthly: tags
      .filter((tag) => tag.startsWith("monthly-") && validMonth(tag.slice(8)))
      .map((tag) => tag.slice(8))
      .sort()
      .reverse(),
  };
}

async function languageCatalog() {
  if (languageCache && Date.now() - languageCache.createdAt < 15 * 60_000)
    return languageCache.items;
  const snapshot = await resolveSnapshot("latest");
  const work = await mkdtemp(
    join(requireAbsolutePath(tmpdir()), "texlive-languages-"),
  );
  const compressed = join(work, "tlpdb.xz");
  try {
    const catalogUrl = `${snapshot.repository}/tlpkg/texlive.tlpdb.xz`;
    const curlMaxTimeSeconds = Math.max(5, Math.ceil(fetchTimeoutMs / 1000));
    await runCapture("/usr/bin/curl", [
      "--disable",
      "--proto",
      "=http,https",
      "--proto-redir",
      "=http,https",
      "--globoff",
      "--fail",
      "--location",
      "--retry",
      "3",
      "--retry-delay",
      "1",
      "--connect-timeout",
      "10",
      "--max-time",
      String(curlMaxTimeSeconds),
      "--silent",
      "--show-error",
      "--output",
      compressed,
      "--",
      catalogUrl,
    ]);
    const handle = await open(compressed, "r");
    const magic = Buffer.alloc(6);
    try {
      const { bytesRead } = await handle.read(magic, 0, magic.length, 0);
      if (
        bytesRead !== magic.length ||
        magic.toString("hex") !== "fd377a585a00"
      ) {
        throw new Error(
          "TeX Live package database response is not an XZ archive",
        );
      }
    } finally {
      await handle.close();
    }
    const text = await runCapture("/usr/bin/xz", ["-dc", "--", compressed]);
    const items = [];
    let current = null;
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith("name ")) {
        if (current) items.push(current);
        const name = line.slice(5).trim();
        current = name.startsWith("collection-lang")
          ? { id: name, name: name.replace(/^collection-lang/, "") }
          : null;
      } else if (current && line.startsWith("shortdesc ")) {
        current.description = line.slice(10).trim();
      }
    }
    if (current) items.push(current);
    items.sort((a, b) => a.name.localeCompare(b.name, "en"));
    languageCache = { createdAt: Date.now(), items };
    return items;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function inventory(name, query) {
  const file = name === "packages" ? "packages.txt" : "fonts.txt";
  let text = "";
  try {
    text = await readFile(join(environmentRoot, file), "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const q = (query ?? "").trim().normalize("NFC").toLocaleLowerCase("en");
  const all = text.split(/\r?\n/).filter(Boolean);
  const items = q
    ? all.filter((item) =>
        item.normalize("NFC").toLocaleLowerCase("en").includes(q),
      )
    : all;
  return {
    ...(name === "packages" && { kind: "legacy_distribution_or_file" }),
    items: items.slice(0, 500),
    total: items.length,
    truncated: items.length > 500,
  };
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > 64 * 1024)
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

function send(res, status, value) {
  const body = `${JSON.stringify(value)}\n`;
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

if (startupRebuild) {
  async function finishRestore() {
    await offlineLock?.release();
    process.exit(0);
  }
  if (interruptedActivation) {
    if (coldRestore && !bootstrapInitialRuntime) await finishRestore();
    await recoverPendingActivation(interruptedActivation);
    if (!bootstrapInitialRuntime) await finishRestore();
  }
  const current = state.current;
  const configured = rendererImageFromEnv(await readFile(rendererEnv, "utf8"));
  if (bootstrapInitialRuntime) {
    if (configured !== emptyRuntimeImage || current || state.previous)
      throw new Error(
        "Runtime bootstrap requires an unconfigured first installation",
      );
  } else if (configured === emptyRuntimeImage) {
    await finishRestore();
  }
  if (!/^sha256:[a-f0-9]{64}$/.test(configured))
    throw new Error("Configured Runtime must be one immutable image ID");
  const managed = current && !current.legacy;
  if (managed && configured !== current.runtimeImageId)
    throw new Error("Saved Runtime does not match renderer.env");
  await verifyWorkerCopy(current?.runtimeBuildProof, configured, managerBuild);
  const labels = bootstrapInitialRuntime
    ? {}
    : ((await inspectRuntimeImage(configured)).Config?.Labels ?? {});
  async function refreshInventory() {
    await writeInventory(
      await collectInventory(configured, current?.engineCapabilities ?? null),
      configured,
    );
    console.log(configured);
  }
  if (
    (!managed && !reconcileLegacy && !bootstrapInitialRuntime) ||
    (labels["jp.n624.latex-renderer.runtime-kind"] === "managed-local-v1" &&
      labels["jp.n624.latex-renderer.renderer-runtime-fingerprint"] ===
        (await rendererRuntimeFingerprint(join(repoRoot, "renderer"))))
  ) {
    await refreshInventory();
    await finishRestore();
  }
  if (deferRebuild) {
    // Boot and deployment order consumers after this preflight. Leave any rebuild
    // to the scheduled refresh, which runs after the consumers have started.
    if (!state.pendingReconciliation) {
      state.pendingReconciliation = {
        message: "A TeX Runtime rebuild is pending",
      };
      await persistState();
    }
    await refreshInventory();
    await finishRestore();
  }

  // Offline deployment runs with the regular mutation callers stopped.
  // Application Update can hold the shared lock across this service start.
  const id = `imgop_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const op = {
    id,
    type: "reconcile",
    status: "running",
    startedAt: new Date().toISOString(),
    logPath: join(operationsRoot, `${id}.log`),
  };
  state.lastOperationId = id;
  await saveOperation(op);
  await persistState();
  try {
    await reconcileConfiguredRuntime(op, overrideSecurityUpdate);
    await finishOperationSucceeded(op);
    console.log(state.current.runtimeImageId);
  } catch (error) {
    await finishOperationFailed(op, error);
    if (!op.keptConfiguredRuntime) throw error;
    console.error(`WARNING: ${state.pendingReconciliation.message}`);
    if (!activationRecoveryPending) await refreshInventory();
  }
  await finishRestore();
}

if (confirmingInitialRuntime) {
  const image = process.argv[3];
  if (
    process.geteuid?.() !== 0 ||
    process.argv.length !== 4 ||
    !/^sha256:[a-f0-9]{64}$/.test(image ?? "")
  )
    throw new Error(
      "Initial Runtime confirmation requires root and an immutable image ID",
    );
  const prepared = await inspectInitialRuntime(image);
  const { base, runtime } = prepared;
  const checkpoint = await refreshAdvisoryCheckpoint();
  const source = await refreshInitialSource(prepared);
  await rememberInitialSource(prepared, source);
  if (checkpoint) await confirmCheckpoint(checkpoint);
  try {
    await gateReplacement(
      null,
      source,
      base,
      initialPublicationMode(runtime, base),
    );
  } catch (error) {
    if (!["AFFECTED_BASE", "SECURITY_ACTIVATION_BLOCKED"].includes(error.code))
      throw error;
    console.error(error.message);
    await offlineLock?.release();
    process.exit(79);
  }
  await offlineLock?.release();
  process.exit(0);
}

// Initial installation needs a verified Runtime before the first owner and
// renderer.env are committed. Build it through the same Base and Runtime path
// as the manager without starting its listener or activating that Runtime.
if (preparingInitialRuntime) {
  const pendingImage = process.argv[3];
  if (
    process.argv.length > 4 ||
    (pendingImage !== undefined && !/^sha256:[a-f0-9]{64}$/.test(pendingImage))
  )
    throw new Error(
      "Initial Runtime recovery requires an immutable Runtime image ID",
    );
  const existing = await stat(rendererEnv).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing)
    throw new Error("Use TeX Environment to change an installed Runtime");
  let work;
  try {
    work = await mkdtemp(join(operationsRoot, "initial-runtime-"));
    const op = { logPath: join(work, "operations.log") };
    await refreshAdvisoryCheckpoint();
    const prepared = pendingImage
      ? await inspectInitialRuntime(pendingImage)
      : null;
    const pendingBase = prepared?.base;
    const recoverySource = prepared && (await refreshInitialSource(prepared));
    if (prepared) await rememberInitialSource(prepared, recoverySource);
    // Derive applicability from the unpublished Runtime and the current signed
    // checkpoint. Latest may have moved, disappeared, or need a different fix.
    const languages = prepared?.runtime?.languages ?? [
      "collection-langenglish",
      "collection-langjapanese",
    ];
    const { base, source, decision, preparedRuntime, replacementSource } =
      await selectInitialBase(op, languages, {
        pendingBase,
        recoverySource,
        pendingRuntime: prepared?.runtime,
      });
    const fix = securityEvidence(
      op,
      base,
      source.digest,
      decision.warnings.candidate.fixes,
      base.imageId === source.imageId && base.digest === source.digest
        ? prepared?.runtime?.securityUpdate
        : undefined,
    );
    const reuse =
      prepared?.runtime &&
      base === source &&
      (!fix || hasTrustedRuntimeBuildProof(prepared.runtime, base));
    let pendingInitialRuntime;
    if (reuse) {
      pendingInitialRuntime = {
        ...prepared.runtime,
        ...verifiedBaseFields(base),
        securityUpdate: fix,
      };
    } else {
      if (base.localMissing)
        throw new Error(
          "Prepared Base is unavailable for a verified Runtime build",
        );
      const { runtime, engineCapabilities } =
        preparedRuntime ??
        (await prepareRuntimeCandidate(op, base, languages, Boolean(fix)));
      pendingInitialRuntime = {
        ...verifiedBaseFields(base),
        ...(fix ? { securityUpdate: fix } : {}),
        runtimeRef: runtime.ref,
        runtimeImageId: runtime.imageId,
        rendererRuntimeFingerprint: runtime.rendererFingerprint,
        runtimeIdentity: runtime.identity,
        runtimeBuildProof: runtime.runtimeBuildProof,
        runtimeSource: runtime.source,
        runtimePackageRef: runtime.packageRef,
        effectiveLanguageCollections: runtime.effectiveLanguages,
        languages,
        engineCapabilities,
      };
    }
    await confirmReplacement(
      op,
      replacementSource,
      base,
      initialPublicationMode(pendingInitialRuntime, base),
      decision,
    );
    pendingInitialRuntime.initialReplacementSource = replacementSource;
    // Keep the journal's Runtime evidence if setup stops before saving the
    // new Runtime ID in the installation journal.
    if (
      state.pendingInitialRuntime &&
      state.pendingInitialRuntime.runtimeImageId !==
        pendingInitialRuntime.runtimeImageId
    ) {
      state.initialRuntimeRecovery ??= {};
      state.initialRuntimeRecovery[state.pendingInitialRuntime.runtimeImageId] =
        state.pendingInitialRuntime;
    }
    await persistState({ ...state, pendingInitialRuntime });
    console.log(pendingInitialRuntime.runtimeImageId);
  } finally {
    try {
      if (work) await rm(work, { recursive: true, force: true });
    } finally {
      await offlineLock?.release();
    }
  }
  process.exit(0);
}

const server = createServer(
  activity.track(async (req, res) => {
    try {
      const auth = req.headers.authorization;
      if (!auth?.startsWith("Bearer ") || !safeToken(auth.slice(7))) {
        throw httpError(
          401,
          "UNAUTHORIZED",
          "Invalid image manager credential",
        );
      }
      const url = new globalThis.URL(
        req.url ?? "/",
        `http://${host === "::1" ? "[::1]" : host}:${port}`,
      );

      if (req.method === "GET" && url.pathname === "/v1/state") {
        const stored = await loadState(false);
        const enabled = await managerBuildEnabled();
        const publicState = {
          ...stored,
          runtimeBuilder: enabled ? "manager" : "worker",
          activeRuntimeBuilder: activeRuntimeBuilder(stored.current),
        };
        delete publicState.normalUpdatePolicyCheckpoint;
        delete publicState.pendingInitialRuntime;
        delete publicState.initialRuntimeRecovery;
        delete publicState.retiredBases;
        delete publicState.securityReplacementWarning;
        delete publicState.olderSnapshotWithheld;
        delete publicState.securityCatalog;
        delete publicState.securityCheck;
        delete publicState.securityRetry;
        delete publicState.unresolvedAdvisoryApplicability;
        delete publicState.pendingReconciliation;
        if (
          stored.current?.securityUpdate &&
          !hasTrustedRuntimeBuildProof(
            stored.current,
            recordedBase(stored.current),
            enabled,
          )
        ) {
          publicState.current = { ...stored.current };
          delete publicState.current.securityUpdate;
        }
        const warning = runningAffectedImage(stored);
        const rollbackWarning =
          stored.previous &&
          runningAffectedImage({ ...stored, current: stored.previous });
        // Only expose evidence about the running Base. A historical fix
        // must not appear as an installable candidate after expiry.
        const checkpoint = replacementCheckpoint(stored);
        const advisories =
          warning &&
          effectiveAdvisories(advisoryPolicy(checkpoint))
            .filter((entry) => warning.advisoryIds.includes(entry.id))
            .map((entry) => ({
              id: entry.id,
              severity: entry.severity ?? "UNKNOWN",
              cves: entry.cves,
              expiresAt: entry.expiresAt,
              fixedDigest:
                hasFreshAdvisoryCheckpoint(checkpoint) && advisoryIsFresh(entry)
                  ? (entry.fixedDigest ?? null)
                  : null,
            }));
        const unresolved = unresolvedAdvisoryApplicability(stored);
        const retryAt =
          stored.desired.securityAutoUpdateEnabled === true &&
          stored.securityRetry?.baseDigest === stored.current?.baseDigest
            ? (stored.securityRetry?.retryAt ?? null)
            : null;
        return send(res, 200, {
          ...publicState,
          replacementWithheld: Boolean(
            stored.olderSnapshotWithheld ||
            stored.securityDowngradePause ||
            (stored.securityReplacementWarning &&
              stored.securityReplacementWarning.runtimeImageId ===
                stored.current?.runtimeImageId),
          ),
          operationFailed: Boolean(
            activationRecoveryPending ||
            stored.pendingReconciliation ||
            stored.lastApplyError,
          ),
          lastApplyError: activationRecoveryPending
            ? "Interrupted Runtime activation requires recovery"
            : (stored.pendingReconciliation?.message ??
              (stored.securityReplacementWarning?.runtimeImageId ===
              stored.current?.runtimeImageId
                ? stored.securityReplacementWarning?.message
                : undefined) ??
              stored.lastApplyError),
          ...(warning
            ? { runningAffectedImage: { ...warning, retryAt, advisories } }
            : {}),
          ...(rollbackWarning
            ? {
                rollbackAffectedImage: {
                  ...rollbackWarning,
                  message: "Rollback target is affected",
                },
              }
            : {}),
          ...(unresolved
            ? { unresolvedAdvisoryApplicability: { ...unresolved, retryAt } }
            : {}),
          updatePolicy: updatePolicyView(stored, enabled),
          auditOperations: await listOperations()
            .then(({ items }) =>
              items.map(
                ({ id, type, status, startedAt, finishedAt, progress }) => ({
                  id,
                  type,
                  status,
                  startedAt,
                  finishedAt,
                  progress: {
                    fromVersion: progress?.fromVersion,
                    toVersion: progress?.toVersion,
                  },
                }),
              ),
            )
            .catch(() => []),
          activeOperationId,
          quiescing: quiescing || activationRecoveryPending,
        });
      }
      if (req.method === "GET" && url.pathname === "/v1/images") {
        return send(res, 200, await listImages());
      }
      if (req.method === "GET" && url.pathname === "/v1/languages") {
        return send(res, 200, { items: await languageCatalog() });
      }
      if (req.method === "GET" && url.pathname === "/v1/inventory/packages") {
        return send(
          res,
          200,
          await inventory("packages", url.searchParams.get("q")),
        );
      }
      if (req.method === "GET" && url.pathname === "/v1/inventory/fonts") {
        return send(
          res,
          200,
          await inventory("fonts", url.searchParams.get("q")),
        );
      }

      if (req.method === "GET" && url.pathname === "/v1/operations") {
        return send(res, 200, await listOperations());
      }
      const operationMatch = /^\/v1\/operations\/([A-Za-z0-9_-]+)$/.exec(
        url.pathname,
      );
      if (req.method === "GET" && operationMatch) {
        const op = await loadOperation(operationMatch[1]);
        if (!op)
          throw httpError(
            404,
            "OPERATION_NOT_FOUND",
            "Image operation was not found",
          );
        return send(res, 200, await operationWithLog(op));
      }

      if (req.method === "POST" && url.pathname === "/v1/quiesce") {
        return send(res, 200, await quiesceManager());
      }
      if (req.method === "POST" && url.pathname === "/v1/country") {
        const body = await readJson(req);
        await setCountryOverride(
          body.country == null || body.country === ""
            ? null
            : String(body.country).toUpperCase(),
        );
        return send(res, 200, {
          countryOverride: state.desired.countryOverride,
        });
      }

      if (req.method === "POST" && url.pathname === "/v1/update-policy") {
        return send(res, 200, await setUpdatePolicy(await readJson(req)));
      }

      if (req.method === "POST" && url.pathname === "/v1/apply") {
        return send(res, 202, await startApply(await readJson(req)));
      }

      if (req.method === "POST" && url.pathname === "/v1/reconcile") {
        const overrideSecurityUpdate = (await readJson(req))
          ?.overrideSecurityUpdate;
        if (
          overrideSecurityUpdate !== undefined &&
          typeof overrideSecurityUpdate !== "boolean"
        )
          throw httpError(
            400,
            "INVALID_SECURITY_OVERRIDE",
            "overrideSecurityUpdate must be a boolean",
          );
        return send(
          res,
          202,
          await startOperation("reconcile", (op) =>
            reconcileConfiguredRuntime(op, overrideSecurityUpdate),
          ),
        );
      }

      if (req.method === "POST" && url.pathname === "/v1/rollback") {
        const overrideSecurityUpdate = (await readJson(req))
          ?.overrideSecurityUpdate;
        if (
          overrideSecurityUpdate !== undefined &&
          typeof overrideSecurityUpdate !== "boolean"
        )
          throw httpError(
            400,
            "INVALID_SECURITY_OVERRIDE",
            "overrideSecurityUpdate must be a boolean",
          );
        return send(
          res,
          202,
          await startOperation("rollback", (op) =>
            rollback(op, overrideSecurityUpdate),
          ),
        );
      }
      if (req.method === "POST" && url.pathname === "/v1/revalidate") {
        return send(res, 202, await startOperation("revalidate", revalidate));
      }
      if (req.method === "POST" && url.pathname === "/v1/cleanup") {
        return send(res, 202, await startOperation("cleanup", cleanup));
      }
      if (req.method === "POST" && url.pathname === "/v1/refresh") {
        const scheduled = (await readJson(req))?.scheduled;
        return send(
          res,
          202,
          await startOperation("refresh", (op) =>
            refreshAutomaticUpdates(op, scheduled === true),
          ),
        );
      }

      throw httpError(404, "NOT_FOUND", "Route not found");
    } catch (error) {
      const status = Number(error?.status ?? 500);
      if (status >= 500) {
        console.error(
          JSON.stringify({
            event: "image_manager.error",
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      }
      send(res, status, {
        error: {
          code: error?.code ?? "IMAGE_MANAGER_ERROR",
          message:
            error instanceof Error ? error.message : "Image manager error",
        },
      });
    }
  }),
);

startHttpService(server, {
  port,
  host,
  name: "image-manager",
  activity,
  configuration: idleConfiguration,
  busyUntil: () =>
    activeOperationId ||
    quiescing ||
    activationRecoveryPending ||
    state.securityDowngradePause
      ? Date.now() + 1000
      : lastOperationCompleted + idleConfiguration.timeoutMs,
  onListening: () => {
    console.log(
      JSON.stringify({
        event: "image_manager.started",
        host,
        port,
        dockerHost,
      }),
    );
    void monitorRuntimeRecovery();
  },
});

if (cleanupPolicy.intervalHours > 0) {
  const timer = globalThis.setInterval(() => {
    const last = Date.parse(state.lastCleanupAt ?? "");
    if (
      Number.isFinite(last) &&
      Date.now() - last < cleanupPolicy.intervalHours * 3_600_000
    )
      return;
    if (activeOperationId || quiescing) return;
    const dueAt = Number.isFinite(last)
      ? new Date(last + cleanupPolicy.intervalHours * 3_600_000).toISOString()
      : undefined;
    void checkScheduledStart("image_cleanup", dueAt)
      .then(
        ({ wait }) =>
          wait || startOperation("cleanup", (op) => cleanup(op, true)),
      )
      .catch((error) => {
        // Shared mutation locking also excludes application deployments.
        if (
          [
            "MUTATION_LOCK_BUSY",
            "IMAGE_OPERATION_ACTIVE",
            "IMAGE_MANAGER_QUIESCING",
          ].includes(error?.code)
        )
          return;
        console.error(
          JSON.stringify({
            event: "image_cleanup.schedule_failed",
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      });
  }, imageCleanupProbeInterval(idleConfiguration));
  timer.unref();
}
