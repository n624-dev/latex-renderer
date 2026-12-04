#!/usr/bin/env node
import { controlService, httpServiceStatus } from "./http-services.mjs";
import { withContainerEngine } from "./on-demand-engine.mjs";
import { collectDocumentRequirementsInventory } from "./document-requirements-inventory.mjs";
import { startHttpService, createHttpActivity } from "./http-idle-server.mjs";
import {
  activationJournalRecord, readManagerRecord, restoreActivationJournalRecord, serializeManagerRecord,
} from "./manager-demand.mjs";
import { managerIdleConfiguration } from "./runtime-mode.mjs";
import { baseRepository, nativeBaseIdentities, periodPinStore, registryClient } from "./ghcr-base-publication.mjs";
import { currentPeriodTags } from "./ghcr-period-tags.mjs";
import {
  admitAdvisoryEntries,
  affectedImageWarning,
  advisoryIsFresh,
  advisoryPolicy,
  applicableAdvisories,
  bindAdvisoryPlatforms,
  confirmAdvisoryHead,
  effectiveAdvisories,
  evaluateAdvisories,
  fetchAdvisoryCatalog,
  hasFreshAdvisoryCheckpoint,
  matchesAdvisoryBase,
  needsNativeBaseIdentity,
} from "./security-advisories.mjs";
import {
  effectiveNormalUpdateMode,
  freshImageUpdatePolicy,
  imageUpdatePolicyNeedsInitialization,
  installedImageUpdatePolicy,
  normalizeMonthlyImageSelectors,
  normalUpdateModes,
  recordImageUpdatePolicyCheckpoint,
  restoreLegacyImageUpdatePolicy,
} from "./image-update-policy.mjs";
import { syncDirectory, writeAtomic } from "./durable-storage.mjs";
import { githubCliEnvironment } from "./github-cli-environment.mjs";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import {
  chmod,
  chown,
  cp,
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
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";
import { parseEnv } from "node:util";
import {
  rendererRuntimeFingerprint,
  runtimeIdentity,
  snapshotDateFromRepository,
  hasTrustedRuntimeBuildProof,
} from "./runtime-image-identity.mjs";
import { acquireMutationLock } from "./mutation-lock.mjs";
import { readWorkerHealth } from "./worker-health.mjs";
import {
  eligibleManagedImage,
  imageCleanupPolicy,
  imageCleanupProbeInterval,
  retainedPreviewRuntimeIds,
} from "./image-cleanup-policy.mjs";
import {
  boundedIntegerEnvironment,
  validPortEnvironment,
} from "./environment.mjs";

const host = process.env.IMAGE_MANAGER_HOST ?? "127.0.0.1";
const idleConfiguration = managerIdleConfiguration();
const activity = createHttpActivity();
let lastOperationCompleted = Date.now();
const command = process.argv[2];
const emptyRuntimeImage = `sha256:${"0".repeat(64)}`;
const startupRebuild = command === "--restore-runtime";
const coldRestore = startupRebuild && process.argv.includes("--cold");
const bootstrapInitialRuntime = coldRestore && process.argv.includes("--bootstrap-initial-runtime");
const confirmingInitialRuntime = command === "--confirm-initial-runtime";
const preparingInitialRuntime = command === "--prepare-initial-runtime";
// Acquire before reading or initializing state. Deployment and the initial
// setup transaction can call this process while they already hold the lock.
if ((startupRebuild || confirmingInitialRuntime || preparingInitialRuntime) && process.geteuid?.() !== 0)
  throw new Error("Offline Runtime operations require root");
const offlineLock = (startupRebuild || confirmingInitialRuntime || preparingInitialRuntime) &&
    process.env.LATEX_RENDERER_RESTORE_LOCK_HELD !== "1"
  ? await acquireMutationLock().catch((error) => {
      if (startupRebuild && error.code === "MUTATION_LOCK_BUSY") process.exit(75);
      throw error;
    })
  : null;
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
  process.env, "IMAGE_MANAGER_BASE_EXPORT_TIMEOUT_MS", 300_000, 1_000, 600_000,
);
const advisoryMaxAgeMs = boundedIntegerEnvironment(
  process.env, "IMAGE_MANAGER_ADVISORY_MAX_AGE_SECONDS", 259_200, 60, 604_800,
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
if (!imageRepository.startsWith("ghcr.io/") || !ghcrOwner || !ghcrName)
  throw new Error("TEXLIVE_IMAGE_REPOSITORY must point to ghcr.io/owner/name");

await mkdir(stateRoot, { recursive: true, mode: 0o750 });
const token = (await readFile(tokenFile, "utf8")).trim();
if (token.length < 32) throw new Error("Image manager token is too short");
const workerUid = Number((await runCapture("id", ["-u", workerUser])).trim());
if (!Number.isInteger(workerUid) || workerUid < 1)
  throw new Error("Could not resolve renderer worker uid");
const workerGid = Number((await runCapture("id", ["-g", workerUser])).trim());
if (!Number.isInteger(workerGid) || workerGid < 1)
  throw new Error("Could not resolve renderer worker gid");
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
const workerPasswd = (await runCapture("getent", ["passwd", workerUser]))
  .trim()
  .split(":");
const workerHome = workerPasswd[5];
if (!workerHome?.startsWith("/"))
  throw new Error("Could not resolve renderer worker home");
const runtimeDir = `/run/user/${workerUid}`;
const dockerHost = `unix://${runtimeDir}/docker.sock`;
if (process.geteuid?.() === 0) await migrateDockerBuildProxies();
const statePath = process.env.IMAGE_MANAGER_STATE_FILE ?? join(stateRoot, "state.json");
const operationsRoot = join(stateRoot, "operations");
const activationJournalPath = join(stateRoot, "activation-journal.json");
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

const startupLock = command ? null : await acquireMutationLock().catch((error) => {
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
    const placeholder = bootstrapInitialRuntime && values.RENDERER_IMAGE === emptyRuntimeImage;
    if (imageUpdatePolicyNeedsInitialization(stored, placeholder))
      setupPolicy = installedImageUpdatePolicy(values) ?? (placeholder ? freshImageUpdatePolicy : null);
    if (setupPolicy) Object.assign(desired, setupPolicy);
  }
  const checkpoint = loaded.securityCatalog;
  const migrateAdmissions = checkpoint && !checkpoint.admittedAdvisoryIds;
  if (migrateAdmissions)
    checkpoint.admittedAdvisoryIds = await recoverAdvisoryAdmissions(loaded);
  if (writable && (!stored || setupPolicy || migrateAdmissions)) await persistState(loaded);
  return loaded;
}

async function recoverAdvisoryAdmissions({ securityCatalog: checkpoint, securityCheck }) {
  const checkedAt = securityCheck?.checkpointDigest === checkpoint.digest
    ? Date.parse(securityCheck.checkedAt) : NaN;
  const admitted = new Set(admitAdvisoryEntries(
    checkpoint.catalog, undefined, Number.isFinite(checkedAt) ? checkedAt : Date.now(),
  ));
  const pending = new Map(checkpoint.catalog.advisories
    .filter((entry) => !admitted.has(entry.id)).map((entry) => [entry.id, entry]));
  if (!pending.size) return [...admitted];
  // The last check may have revisited the same checkpoint after expiry.
  // Recover warnings from operation records created while the entry was valid.
  for (const file of await readdir(operationsRoot)) {
    if (!/^imgop_\d{13}_[a-z0-9]{1,16}\.json$/.test(file)) continue;
    const op = await readManagerRecord(join(operationsRoot, file)).catch(() => null);
    if (op?.id !== file.slice(0, -5) || !Array.isArray(op.runningAffectedImage?.advisoryIds)) continue;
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
    normalizeMonthlyImageSelectors(state),
    operationsRoot,
    interruptedOperationId,
  );
  if (next === state) return;
  await persistState(next);
  state = next;
}

function cloneState(value = state) {
  return JSON.parse(JSON.stringify(value));
}

async function persistState(value = state, onRename) {
  recordImageUpdatePolicyCheckpoint(value);
  value.updatedAt = new Date().toISOString();
  await writeAtomic(
    statePath,
    serializeManagerRecord(value),
    0o640,
    onRename,
  );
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
  if (typeof value !== "string" || !value || value.length > 4096)
    return null;
  if (key === "noProxy") {
    // Host patterns, IPv4/IPv6, optional ports, and CIDR ranges.
    const entries = value.split(",").map((entry) => entry.trim()).filter(Boolean);
    return entries.every((entry) =>
      /^(?:[\w.*-]+|\[[\da-f:.]+\]|[\da-f:.]+)(?::\d{1,5}|\/\d{1,3})?$/i.test(entry))
      ? entries.join(",") : null;
  }
  // Copy proxy endpoints only. User info, paths, queries and fragments can carry credentials.
  if (/[^ -~]/.test(value)) return null;
  const endpoint = /^(?:(?:https?|ftp|socks(?:4a?|5h?)?):\/\/)?([\w.-]+|\[[\da-f:.]+\])(?::(\d{1,5}))?\/?$/i.exec(value);
  if (!endpoint) return null;
  const [, hostname, port] = endpoint;
  return URL.canParse(`http://${hostname}${port ? `:${port}` : ""}`) ? value : null;
}

async function readWorkerDockerProxies(path, source) {
  try {
    const info = await stat(path).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!info) return;
    if (!info.isFile() || info.size > maxDockerConfigBytes)
      throw new Error("Docker client config must be a bounded regular file");
    // Read as the worker even if its config path changes after the stat.
    const contents = await runCapture("/usr/bin/head", ["-c", String(maxDockerConfigBytes + 1), "--", path], {
      uid: workerUid, gid: workerGid, env: {}, timeoutMs: 3_000, maxOutputBytes: maxDockerConfigBytes,
    });
    return JSON.parse(contents).proxies;
  } catch {
    console.warn(`Docker build proxy migration skipped unreadable or invalid ${source}`);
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
    const scope = config && Object.hasOwn(config, dockerHost) ? dockerHost : "default";
    const settings = config?.[scope];
    if (settings && typeof settings === "object" && !Array.isArray(settings))
      sources.push([`${scope}, ${source}`, settings]);
  }
  const deployment = parseEnv(await readFile(rendererEnv, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return "";
  }));
  const settings = {};
  const migrated = [];
  for (const [key, variable] of Object.entries(dockerBuildProxyKeys)) {
    const candidates = [
      ...sources.map(([source, config]) => [source, config[key]]),
      ["renderer.env", deployment[variable] ?? deployment[variable.toLowerCase()]],
      ["process environment", process.env[variable] ?? process.env[variable.toLowerCase()]],
    ];
    for (const [source, value] of candidates) {
      if (value === undefined || value === "") continue;
      const validated = migratedBuildProxyValue(key, value);
      if (validated === null) {
        console.warn(`Docker build proxy migration skipped invalid or credentialed ${key} (${source})`);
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
  if (!directory.isDirectory() || directory.uid !== 0 || (directory.mode & 0o022))
    throw new Error("Docker build proxy migration requires a root-owned configuration directory");
  const stage = await mkdtemp(join(parent, "docker-build-proxies-"));
  try {
    const path = join(stage, "config.json");
    await writeFile(path, `${JSON.stringify({ proxies }, null, 2)}\n`, { mode: 0o600, flag: "wx", flush: true });
    try {
      await link(path, dockerBuildProxyPath);
    } catch (error) {
      if (error.code === "EEXIST") return;
      throw error;
    }
    await syncDirectory(parent);
    console.error(`Initialized ${dockerBuildProxyPath}: ${migrated.join(", ") || "no eligible proxy settings"}`);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function configureDockerBuildProxies(directory) {
  const file = await open(dockerBuildProxyPath,
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!file) return;
  let config;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== 0 || info.size > maxDockerConfigBytes)
      throw new Error("Docker build proxy configuration must be a root-owned regular file within the size limit");
    if (info.mode & 0o077)
      throw new Error(`Docker build proxy configuration must be private to root. Set permissions to 0600 on ${dockerBuildProxyPath}`);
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
      throw new Error(`Docker build proxy settings for ${scope} must be an object`);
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
    await writeFile(join(directory, "config.json"), JSON.stringify({ proxies }), { mode: 0o600, flag: "wx" });
}

function fetchWithTimeout(url, init = {}) {
  return globalThis.fetch(url, {
    ...init,
    signal: init.signal ?? globalThis.AbortSignal.timeout(fetchTimeoutMs),
  });
}

function runCapture(command, args, options = {}) {
  const { maxOutputBytes = 32 * 1024 * 1024, timeoutMs, killProcessGroup, ...spawnOptions } = options;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      ...spawnOptions,
      ...(killProcessGroup ? { detached: true } : {}),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let capturedBytes = 0;
    let captureError = null;
    const cancel = () => {
      if (killProcessGroup && child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      } else child.kill("SIGKILL");
    };
    const timer = timeoutMs && globalThis.setTimeout(() => {
      captureError ??= Object.assign(new Error(`${command} timed out after ${timeoutMs} ms`), {
        code: "COMMAND_TIMEOUT",
      });
      cancel();
    }, timeoutMs);
    const capture = (target, chunk) => {
      if (captureError) return target;
      capturedBytes += chunk.length;
      if (capturedBytes > maxOutputBytes) {
        captureError = new Error(
          `${command} output exceeds the configured capture limit`,
        );
        cancel();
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
      globalThis.clearTimeout(timer);
      if (captureError) return reject(captureError);
      if (code === 0) resolve(stdout);
      else reject(new Error(`${command} exited ${code}: ${stderr.trim()}`));
    });
  });
}

async function runLogged(op, command, args, options = {}) {
  await appendLog(op, `$ ${command} ${args.join(" ")}\n`);
  const child = spawn(command, args, {
    ...options,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const consume = async (stream) => {
    for await (const chunk of stream) await appendLog(op, String(chunk));
  };
  const closed = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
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

function dockerRunuserArgs(args) {
  return [
    "-u",
    workerUser,
    "--",
    "env",
    `HOME=${workerHome}`,
    `XDG_RUNTIME_DIR=${runtimeDir}`,
    `DOCKER_HOST=${dockerHost}`,
    `DOCKER_CONFIG=${process.env.DOCKER_CONFIG ?? join(workerHome, ".docker")}`,
    // Older root-run builds may have left private metadata in buildx/.
    `BUILDX_CONFIG=${join(workerHome, ".docker", "buildx-worker")}`,
    "docker",
    ...args,
  ];
}

async function dockerCapture(args, trustedEnv, options = {}) {
  return withContainerEngine(() =>
    trustedEnv ? runCapture("docker", args, { ...options, env: trustedEnv })
      : runCapture("runuser", dockerRunuserArgs(args), options),
  );
}

async function dockerLogged(op, args) {
  return withContainerEngine(() =>
    runLogged(op, "runuser", dockerRunuserArgs(args)),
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

function operationView(op) {
  return {
    id: op.id,
    type: op.type,
    status: op.status,
    startedAt: op.startedAt,
    finishedAt: op.finishedAt ?? null,
    error: op.error ?? null,
    ...(op.securityUpdate ? { securityUpdate: op.securityUpdate } : {}),
    ...(op.activeSecurityUpdate ? { activeSecurityUpdate: op.activeSecurityUpdate } : {}),
    ...(op.securityUpdateOutcomes ? { securityUpdateOutcomes: op.securityUpdateOutcomes } : {}),
    ...(op.securityActivationTarget ? { securityActivationTarget: op.securityActivationTarget } : {}),
    ...(op.securityActivationBlocked ? { securityActivationBlocked: true } : {}),
    ...(op.keptConfiguredRuntime ? { keptConfiguredRuntime: true } : {}),
    ...(op.securityOverride ? { securityOverride: op.securityOverride } : {}),
    ...(op.runningAffectedImage ? { runningAffectedImage: op.runningAffectedImage } : {}),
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
  return { ...operationView(op), log: await readLogTail(op.logPath) };
}

function rendererImageFromEnv(contents) {
  const assignments = contents.match(/^RENDERER_IMAGE=.*$/gm);
  if (assignments && assignments.length > 1)
    throw new Error("Runtime configuration has duplicate image assignments");
  return assignments?.[0].slice("RENDERER_IMAGE=".length).trim() ?? "";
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
  if (!oldImage || (configured !== oldImage && configured !== journal.newImageId))
    throw new Error("Image activation recovery found unexpected Runtime configuration");
  if (journal.previousState.current?.runtimeImageId &&
      journal.previousState.current.runtimeImageId !== oldImage)
    throw new Error("Image activation journal does not identify the previous Runtime");

  const intended = journal.nextState.current;
  if (configured === journal.newImageId && activationCommitted(journal.operationId, {
    baseDigest: intended.baseDigest ?? null, runtimeImageId: journal.newImageId,
  })) {
    if (!coldRestore) {
      await restartRendererConsumers(oldImage === emptyRuntimeImage);
      await verifyRendererConsumers(configured);
    }
    await recoverInterruptedOperation();
    await clearActivationJournal();
    return;
  }

  if (oldImage === emptyRuntimeImage) {
    // The placeholder cannot be restored as a Runtime. If publication already
    // happened, its gate ran before the env rename. Otherwise leave the
    // placeholder in place and let the next attempt verify again.
    if (configured === journal.newImageId) {
      await dockerCapture(["image", "inspect", configured]);
      await writeInventory(await collectInventory(configured, intended.engineCapabilities), configured);
      state = { ...journal.nextState, securityCatalog: state.securityCatalog };
      await persistState();
      if (!coldRestore) {
        await restartRendererConsumers(true);
        await verifyRendererConsumers(configured);
      }
    }
    await recoverInterruptedOperation();
    await clearActivationJournal();
    return;
  }

  await dockerCapture(["image", "inspect", oldImage]);
  const inventory = await collectInventory(
    oldImage, journal.previousState.current?.engineCapabilities,
  );
  const env = await readFile(rendererEnv, "utf8");
  if (rendererImageFromEnv(env) !== configured)
    throw new Error("Runtime configuration changed during activation recovery");
  // Preserve unrelated settings configured since the original operation.
  if (configured !== oldImage) {
    await writeAtomic(rendererEnv, rendererEnvWithImage(env, oldImage), 0o640);
  } else {
    // A prior recovery can stop after the env rename but before directory sync.
    await syncParent(rendererEnv);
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
      ? { securityRetry: retry } : {}),
  };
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
  const committed = restoredOperationId !== op.id &&
    activationCommitted(op.id, op.securityActivationTarget);
  op.status = "failed";
  op.error = restoredOperationId === op.id
    ? "Image activation was interrupted; the previous Runtime was restored"
    : "Image manager restarted while this operation was running";
  if (op.securityUpdateOutcomes) {
    for (const phase of Object.keys(op.securityUpdateOutcomes)) {
      const outcome = op.securityUpdateOutcomes[phase];
      if (outcome === "running" || (phase === "activation" && outcome === "succeeded")) {
        op.securityUpdateOutcomes[phase] =
          phase === "activation" && committed ? "succeeded" : "interrupted";
      }
    }
  }
  await auditAffectedRuntime(op);
  op.finishedAt = new Date().toISOString();
  await saveOperation(op);
  state.lastApplyError = op.error;
  await persistState();
  await appendLog(
    op,
    `\nERROR: ${op.error}\n`,
  ).catch(() => {});
}

async function finishOperationSucceeded(op) {
  await serializeMutation(async () => {
    op.status = "succeeded";
    op.finishedAt = new Date().toISOString();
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
    // An offline restore can have changed the checkpoint or Runtime since
    // this listener started. Never write the listener's cached copy back.
    state = await loadState();
    if (await readActivationJournal()) {
      activationRecoveryPending = true;
      throw httpError(503, "IMAGE_MANAGER_QUIESCING", "An interrupted Runtime activation requires recovery");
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
  if (mode === "digest" && /^sha256:[a-f0-9]{64}$/.test(raw ?? ""))
    return { mode, value: raw };
  throw httpError(400, "INVALID_SELECTOR", "Invalid image selector");
}

function selectorReference(selector) {
  if (selector.mode === "latest") return `${imageRepository}:latest`;
  if (selector.mode === "date") return `${imageRepository}:${selector.value}`;
  if (selector.mode === "weekly" || selector.mode === "monthly")
    return `${imageRepository}:${selector.mode}-${selector.value}`;
  return `${imageRepository}@${selector.value}`;
}

async function resolveSnapshot(requested, op) {
  const output = await runCapture(
    "sh",
    [join(repoRoot, "deploy/scripts/resolve-texlive-snapshot.sh"), requested],
    { env: process.env },
  );
  if (op) await appendLog(op, output);
  return Object.fromEntries(
    output
      .trim()
      .split(/\r?\n/)
      .map((line) => line.split(/=(.*)/s).slice(0, 2)),
  );
}

async function pullOrRebuildBase(op, selector, rebuildIfMissing) {
  let ref = selectorReference(selector);
  if (["weekly", "monthly"].includes(selector.mode)) {
    const tag = `${selector.mode}-${selector.value}`;
    const pinned = await publishedUpdateCandidate(tag);
    if (!pinned) throw new Error(`No published Base is available for ${tag}`);
    ref = selectorReference({ mode: "digest", value: pinned.digest });
  }
  try {
    await dockerLogged(op, ["pull", ref]);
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

async function inspectBase(ref) {
  const raw = await dockerCapture([
    "image",
    "inspect",
    ref,
    "--format",
    "{{json .}}",
  ]);
  const info = JSON.parse(raw);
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
  const digestReference = ref.startsWith(`${imageRepository}@`);
  const matchingDigest = Array.isArray(info.RepoDigests)
    ? info.RepoDigests.find((item) =>
        digestReference ? item === ref : item.startsWith(`${imageRepository}@`),
      )
    : undefined;
  if (digestReference && !matchingDigest)
    throw new Error("Pulled Base does not match the requested registry digest");
  const digest = matchingDigest?.split("@")[1] ?? info.Id;
  // A tag is only a discovery selector. Carry the registry's
  // digest-qualified reference into every subsequent build so a later tag
  // mutation cannot change the Base used by the derived Runtime. Locally
  // built Bases have no RepoDigest and are addressed by their image ID.
  const aliases = (Array.isArray(info.RepoDigests) ? info.RepoDigests : [])
    .filter((item) => item.startsWith(`${imageRepository}@`) && item !== matchingDigest)
    .map((item) => item.split("@")[1]);
  return {
    ref: matchingDigest ?? info.Id,
    imageId: info.Id,
    digest,
    digests: aliases.length ? aliases : undefined,
    ...(matchingDigest ? {} : { nativeDigests: [info.Id] }),
    os: info.Os,
    architecture: info.Architecture,
    repository,
    snapshotDate: snapshotDateFromRepository(repository),
  };
}

async function rebuildDatedBase(op, date) {
  const snapshot = await resolveSnapshot(date, op);
  const work = await mkdtemp(join(stateRoot, `base-${date}-`));
  const context = join(work, "renderer");
  try {
    await cp(join(repoRoot, "renderer"), context, { recursive: true });
    await runLogged(op, "sh", [
      join(repoRoot, "deploy/scripts/generate-texlive-profile.sh"),
      snapshot.repository,
      join(context, "texlive.profile"),
    ]);
    await runLogged(op, "chmod", ["-R", "a+rX", work]);
    const tag = `latex-renderer:base-${date}-local`;
    await dockerLogged(op, [
      "build",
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
    ]);
    return inspectBase(tag);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function installedLanguageCollections(ref) {
  const installed = await dockerCapture([
    "run",
    "--rm",
    "--entrypoint",
    "/bin/sh",
    ref,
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
    baseImageId: base.imageId,
    snapshotDate: base.snapshotDate,
  };
}

async function inspectRuntimeImage(reference, trustedEnv, options) {
  const info = JSON.parse(await dockerCapture([
    "image", "inspect", reference, "--format", "{{json .}}",
  ], trustedEnv, options));
  if (!/^sha256:[a-f0-9]{64}$/.test(info.Id ?? "") ||
      (reference.startsWith("sha256:") && info.Id !== reference))
    throw new Error("Could not verify the immutable Runtime image ID");
  return info;
}

async function inspectInstalledRuntime(reference) {
  const info = await inspectRuntimeImage(reference);
  const labels = info.Config?.Labels ?? {};
  const baseId = labels["jp.n624.latex-renderer.base-image-id"];
  const repository = labels["jp.n624.latex-renderer.texlive.repository"];
  const managed = labels["jp.n624.latex-renderer.runtime-kind"] === "managed-local-v1" &&
    /^sha256:[a-f0-9]{64}$/.test(baseId ?? "");
  const base = managed ? await inspectBase(baseId).catch(() => null) : null;
  if (base && (base.imageId !== baseId || base.repository !== repository))
    throw new Error("Runtime labels do not match the local Base");
  return { info, labels, base, baseId: managed ? baseId : null, snapshotDate: snapshotDateFromRepository(repository) };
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
    const { info, labels, base, snapshotDate } = await inspectInstalledRuntime(configured);
    const pending = state.pendingInitialRuntime;
    const prepared = base && pending?.runtimeImageId === configured &&
      pending.baseImageId === base.imageId &&
      pending.runtimeIdentity === labels["jp.n624.latex-renderer.runtime-identity"] &&
      pending.snapshotDate === snapshotDate &&
      [base.digest, ...(base.digests ?? [])].includes(pending.baseDigest)
      ? pending : null;
    if (!prepared && seeded && (!seeded.legacy || seeded.runtimeImageId !== info.Id || !base)) return;
    const installed = await installedLanguageCollections(info.Id);
    const migrateLanguages = await legacyLanguageMigrationRequested();
    const languages = base ? validateLanguages(
      (labels["jp.n624.latex-renderer.languages"] ?? "").split(",").filter(Boolean),
    ) : installed;
    const next = cloneState();
    next.current = {
      ...seeded,
      selector: seeded?.selector ?? (snapshotDate ? { mode: "date", value: snapshotDate } : null),
      ...(base ? verifiedBaseFields(base) : { baseRef: null, baseDigest: null, baseImageId: null, snapshotDate }),
      runtimeRef: info.Id,
      runtimeImageId: info.Id,
      languages,
      effectiveLanguageCollections: installed,
      appliedAt: null,
      legacy: !base,
      ...(base ? {
        rendererRuntimeFingerprint: labels["jp.n624.latex-renderer.renderer-runtime-fingerprint"],
        runtimeIdentity: labels["jp.n624.latex-renderer.runtime-identity"],
        runtimeSource: "local-build",
        runtimePackageRef: null,
      } : {}),
      ...prepared,
    };
    delete next.pendingInitialRuntime;
    const initialPolicy = installedImageUpdatePolicy(parseEnv(contents));
    if (
      (migrateLanguages || initialPolicy) &&
      (next.desired.languages?.length ?? 0) === 0
    ) {
      next.desired.languages = [...languages];
    }
    await persistState(next, () => { state = next; });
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

async function buildRuntime(op, base, languages, expected, requireBuildProof) {
  const tag = `latex-renderer:${expected.tag}`;
  return withPrivilegedDocker(async (trustedEnv) => {
    const metadataFile = join(trustedEnv.DOCKER_CONFIG, "build-metadata.json");
    if (requireBuildProof) await verifyFixBase(op, base, trustedEnv);
    const originalBase = await inspectRuntimeImage(base.imageId, trustedEnv);
    await configureDockerBuildProxies(trustedEnv.DOCKER_CONFIG);
    await runLogged(
      op,
      "sh",
      [
        join(repoRoot, "deploy/scripts/build-language-runtime.sh"),
        base.ref,
        base.repository,
        tag,
        ...languages,
      ],
      { env: {
        ...trustedEnv,
        ...(requireBuildProof ? { RUNTIME_NO_CACHE: "true" } : {}),
        RUNTIME_BUILD_METADATA_FILE: metadataFile,
        RUNTIME_EXPECTED_BASE_ID: base.imageId,
      } },
    );
    const metadata = JSON.parse(await readFile(metadataFile, "utf8"));
    // BuildKit records both content identities. The image store determines
    // which one can address the loaded Runtime.
    const ids = [metadata["containerimage.digest"], metadata["containerimage.config.digest"]]
      .filter((id) => /^sha256:[a-f0-9]{64}$/.test(id ?? ""));
    if (!ids.length)
      throw new Error("Build did not return an immutable Runtime ID");
    const built = await inspectRuntimeImage(ids[0], trustedEnv).catch((error) => {
      if (ids.length < 2 || ids[0] === ids[1]) throw error;
      return inspectRuntimeImage(ids[1], trustedEnv);
    });
    const baseLayers = originalBase.RootFS?.Layers;
    const runtimeLayers = built.RootFS?.Layers;
    if (!baseLayers?.length || !runtimeLayers ||
        runtimeLayers.length <= baseLayers.length ||
        !baseLayers.every((layer, i) => runtimeLayers[i] === layer))
      throw new Error("Built Runtime layers do not extend the selected Base");
    const runtime = await inspectRuntimeCandidate(built.Id, expected, trustedEnv);
    if (requireBuildProof) runtime.runtimeBuildProof = {
      version: 1, runtimeImageId: built.Id, baseImageId: base.imageId, baseDigest: base.digest,
    };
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
  const installed = await installedLanguageCollections(ref);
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
  const localRef = `latex-renderer:${expected.tag}`;
  try {
    const runtime = await inspectRuntimeCandidate(localRef, expected);
    const record = [state.current, state.previous, state.pendingInitialRuntime].find(
      (entry) => entry?.runtimeImageId === runtime.imageId && hasTrustedRuntimeBuildProof(entry, base),
    );
    if (requireBuildProof && !record) throw new Error("Runtime has no protected build record");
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
  await withPrivilegedDocker((env) => runLogged(
    op,
    "sh",
    [join(repoRoot, "deploy/scripts/smoke-test-renderer-basic.sh"), runtimeRef],
    { env },
  ));
  const info = JSON.parse(
    await dockerCapture(["image", "inspect", runtimeRef]),
  )[0];
  const labels = info?.Config?.Labels ?? {};
  if (labels["jp.n624.latex-renderer.engine-entrypoint"] !== "1") return null;
  if (!/^sha256:[0-9a-f]{64}$/.test(info?.Id ?? ""))
    throw new Error("Engine validation requires an immutable Runtime identity");
  const japanese = (labels["jp.n624.latex-renderer.languages"] ?? "")
    .split(",")
    .includes("collection-langjapanese");
  await withPrivilegedDocker((env) => runLogged(
    op,
    "sh",
    [
      join(repoRoot, "deploy/scripts/smoke-test-renderer-engines.sh"),
      info.Id,
      japanese ? "japanese" : "standard",
    ],
    { env },
  ));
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

async function collectInventory(runtimeRef, engineCapabilities = null) {
  const packages = await dockerCapture([
    "run",
    "--rm",
    "--network",
    "none",
    "--read-only",
    "--entrypoint",
    "/bin/sh",
    runtimeRef,
    "-c",
    "{ tlmgr info --only-installed --data name 2>/dev/null | sed 's/^name: //' | sed '/^$/d'; find /opt/texlive/2026/texmf-dist/tex -type f \\( -name '*.sty' -o -name '*.cls' -o -name '*.tex' -o -name '*.lua' -o -name '*.bst' \\) -printf '%f\\n' | sed 's/\\.[^.]*$//'; } | LC_ALL=C sort -fu",
  ]);
  const fonts = await dockerCapture([
    "run",
    "--rm",
    "--network",
    "none",
    "--read-only",
    "--entrypoint",
    "/bin/sh",
    runtimeRef,
    "-c",
    "{ fc-list --format '%{family}\\n'; find /opt/texlive/2026/texmf-dist/fonts -type f \\( -name '*.otf' -o -name '*.ttf' \\) -print0 | xargs -0 -r fc-scan --format '%{family}\\n'; } | tr ',' '\\n' | sed '/^[[:space:]]*$/d' | LC_ALL=C sort -fu",
  ]);
  if (!packages.trim() || !fonts.trim())
    throw new Error("Renderer environment inventory generation failed");
  const documentRequirements = await collectDocumentRequirementsInventory(
    engineCapabilities?.runtimeImage ?? runtimeRef,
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
  if (imageId) await writeAtomic(join(environmentRoot, "runtime-image.txt"), `${imageId}\n`, 0o640);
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
}

function rendererEnvWithImage(contents, imageId) {
  const line = `RENDERER_IMAGE=${imageId}`;
  return /^RENDERER_IMAGE=.*$/m.test(contents)
    ? contents.replace(/^RENDERER_IMAGE=.*$/m, line)
    : `${contents.replace(/\s*$/, "")}\n${line}\n`;
}

const runtimeHttpConsumers = ["internal-api", "admin-api", "remote-mcp"]
  .map((name) => `latex-renderer-${name}.service`);

async function restartRendererConsumers(firstActivation = false) {
  const gateway = "latex-renderer-standalone-gateway.service";
  const restoreGateway = await runCapture("systemctl", [
    "is-enabled",
    "--quiet",
    gateway,
  ]).then(
    () => true,
    () => false,
  );
  await runCapture("systemctl", ["restart", "latex-renderer-worker.service"]);
  for (const unit of runtimeHttpConsumers)
    controlService(firstActivation ? "restart" : "try-restart", unit);
  // Requires=Internal API stops this dependent during a restart; try-restart
  // cannot bring back a unit already stopped by that dependency transition.
  if (restoreGateway) {
    await runCapture("systemctl", ["start", gateway]);
    await runCapture("systemctl", ["is-active", "--quiet", gateway]);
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
      const pid = (await runCapture("systemctl", [
        "show", "--property=MainPID", "--value", unit,
      ])).trim();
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
        throw new Error(`Runtime validation found different configuration in ${unit}`);
      if (unit === "latex-renderer-worker.service" &&
          readWorkerHealth().state === "unavailable")
        ready = false;
    }
    if (ready) return;
    if (Date.now() >= deadline)
      throw new Error("Runtime consumers did not become ready after activation");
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
      const active = (await runCapture("systemctl", [
        "show", "--property=ActiveState", "--value",
        "latex-renderer-image-manager.service",
      ])).trim();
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
      console.log(JSON.stringify({
        event: "image_manager.activation_restored", operationId: pending.operationId,
      }));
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
    if (error.code !== "MUTATION_LOCK_BUSY") console.error(JSON.stringify({
      event: "image_manager.activation_recovery_required",
      message: error instanceof Error ? error.message : String(error),
    }));
  }
  if (state.securityDowngradePause && !activeOperationId && !quiescing && !activationRecoveryPending) {
    // Deployment enables the timer after starting the Runtime consumers.
    // A deployment preserving its Runtime holds the mutation lock until it ends.
    const refreshEnabled = await runCapture("systemctl", [
      "is-active", "--quiet", "latex-renderer-image-refresh.timer",
    ]).then(() => true, () => false);
    if (refreshEnabled) {
      try {
        await startOperation("refresh", resumeSecurityAfterDowngrade);
      } catch (error) {
        if (!["MUTATION_LOCK_BUSY", "IMAGE_OPERATION_ACTIVE", "IMAGE_MANAGER_QUIESCING"].includes(error.code))
          console.error(`Unable to start the TeX security check after application downgrade: ${error.message}`);
      }
    }
  }
  globalThis.setTimeout(() => { void monitorRuntimeRecovery(); }, 5_000).unref();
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
        for (const unit of [...runtimeHttpConsumers, "latex-renderer-worker.service"])
          controlService("stop", unit);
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
  nextState.current.activationOperationId = op.id;
  const hadUnresolved = Boolean(unresolvedAdvisoryApplicability(previousState));
  const catalog = imageRepository === baseRepository ? advisoryPolicy(state.securityCatalog) : undefined;
  const { unresolved } = evaluateAdvisories(catalog, recordedBase(nextState.current));
  setUnresolvedAdvisoryApplicability(nextState, unresolved);
  if (unresolved.length && nextState.desired.securityAutoUpdateEnabled === true) {
    if (!nextState.securityRetry || nextState.securityRetry.baseDigest !== nextState.current.baseDigest)
      nextState.securityRetry = nextSecurityRetry(nextState);
  } else if (hadUnresolved) {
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
    await activateRuntimeState(op, previousState, nextState, imageId, inventory, context, confirmActivation);
  } finally {
    if (op.securityActivationTarget) {
      op.securityUpdateOutcomes.activation = activationCommitted(op.id, op.securityActivationTarget)
        ? "succeeded" : "failed";
      await saveOperation(op);
    }
    await auditAffectedRuntime(op);
  }
}

function activationCommitted(operationId, target) {
  return Boolean(target && state.current?.activationOperationId === operationId &&
    (state.current.baseDigest ?? null) === target.baseDigest &&
    state.current.runtimeImageId === target.runtimeImageId);
}

async function activateRuntimeState(
  op, previousState, nextState, imageId, inventory, context, confirmActivation,
) {
  await dockerCapture(["image", "inspect", imageId]);
  const oldEnv = await readFile(rendererEnv, "utf8");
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
  const confirm = confirmActivation && (async () => {
    await confirmActivation();
    confirmed = true;
  });
  try {
    if (newEnv !== oldEnv) {
      await writeAtomic(rendererEnv, newEnv, 0o640, undefined, undefined, confirm);
      if (!coldRestore) {
        await restartRendererConsumers(rendererImageFromEnv(oldEnv) === emptyRuntimeImage);
        await verifyRendererConsumers(imageId);
      }
    } else {
      await confirm?.();
    }
    await writeInventory(inventory, imageId);
    if (state.securityCatalog) nextState.securityCatalog = state.securityCatalog;
    await persistState(nextState, () => { state = nextState; });
  } catch (error) {
    if (!confirmed) {
      await clearActivationJournal().catch(() => { activationRecoveryPending = true; });
      throw error;
    }
    if (state.securityCatalog) previousState.securityCatalog = state.securityCatalog;
    state = previousState;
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
    throw new Error("Runtime activation was persisted but journal cleanup could not be confirmed", { cause: error });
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
    securityUpdate,
    requiredCoverage,
    beforeActivation,
    confirmActivation,
  },
  resolvedBase = null,
) {
  await appendLog(
    op,
    `Applying ${JSON.stringify({ selector, languages, updateReason })}\n`,
  );
  const base =
    resolvedBase ?? (await pullOrRebuildBase(op, selector, rebuildIfMissing));
  await gateTarget(op, base, overrideSecurityUpdate);
  const coverage = requiredCoverage && signedFixEntries(
    advisoryPolicy(requiredCoverage.checkpoint), base, requiredCoverage.cves,
  );
  if (coverage && !coverage.length)
    throw new Error("Reconciliation candidate lacks signed evidence for the required CVEs");
  securityUpdate = securityEvidence(
    op, state.securityCatalog, base, state.current?.baseDigest, securityUpdate,
  );
  const runtime = await acquireRuntime(op, base, languages, Boolean(securityUpdate));
  if (!securityUpdate && base.ref.startsWith(`${baseRepository}@`))
    await resolveNativeBaseIdentity(base);
  const engineCapabilities = await validateRuntime(op, runtime.ref);
  const inventory = await collectInventory(runtime.ref, engineCapabilities);
  await auditTargetFix(op, securityUpdate);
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
  if (coverage) {
    nextState.securityCheck = {
      status: "security-update-applied",
      checkedAt: new Date().toISOString(),
      baseDigest: base.digest,
      checkpointDigest: requiredCoverage.checkpoint.digest,
    };
  }
  await beforeActivation?.(nextState);
  await activateAndPersistState(
    op,
    previousState,
    normalizeMonthlyImageSelectors(nextState),
    runtime.imageId,
    inventory,
    "Runtime apply",
    async () => {
      await confirmActivation?.();
      if (coverage) {
        await verifyCurrentSecurityBase(previousState.current);
        await confirmSecurityActivation(requiredCoverage.checkpoint, coverage);
      }
      await gateTarget(op, { ...base, runtimeImageId: runtime.imageId }, overrideSecurityUpdate, {
        reconfirm: !confirmActivation && !coverage,
        resolveIdentity: false,
      });
    },
  );
}

async function rollback(op, overrideSecurityUpdate) {
  await rememberCurrentFix(op);
  const target = state.previous;
  if (!target?.runtimeImageId)
    throw new Error("No previous known-good runtime is available");
  const previousState = cloneState();
  const current = previousState.current;
  const seeded = target.legacy === true || !target.baseImageId;
  const inspected = seeded ? await inspectInstalledRuntime(target.runtimeImageId) : null;
  const base = seeded ? inspected.base : await inspectBase(target.baseRef ?? target.baseImageId);
  if (!seeded && (base.imageId !== target.baseImageId ||
      (target.baseDigest && target.baseDigest !== base.digest)))
    throw new Error("Previous Base does not match the rollback target");
  if (base && base.imageId === target.baseImageId && base.digest === target.baseDigest)
    base.nativeDigests ??= target.baseNativeDigests;

  const verified = state.securityCatalog;
  const targetBase = base ?? { imageId: inspected.baseId, snapshotDate: inspected.snapshotDate };
  const targetIdentity = Object.assign(targetBase, { runtimeImageId: target.runtimeImageId });
  const affected = await gateTarget(op, targetIdentity, overrideSecurityUpdate);
  const installedFix = current?.securityUpdate;
  const sameBase = base && base.digest === current?.baseDigest && base.imageId === current?.baseImageId;
  let confirmActivation;
  if (!sameBase && installedFix) {
    const catalog = advisoryPolicy(verified);
    const coverage = base && !affected
      ? effectiveAdvisories(catalog).filter((entry) =>
        matchesAdvisoryBase(entry.fixedDigest, base, catalog.platformDigests) && advisoryIsFresh(entry)) : [];
    const dropped = installedFix.cves.filter((cve) =>
      !coverage.some((entry) => entry.cves.includes(cve)));
    if (dropped.length) {
      if (overrideSecurityUpdate !== true)
        throw new Error("Rollback would drop signed CVE coverage and requires an explicit security override");
      await recordSecurityOverride(op, base?.digest, dropped);
    }
    if (dropped.length < installedFix.cves.length) {
      confirmActivation = async () => {
        const confirmed = await confirmCheckpoint(verified, { allowUnavailable: overrideSecurityUpdate === true });
        if (confirmed && coverage.every((entry) => advisoryIsFresh(entry))) return;
        if (overrideSecurityUpdate !== true) throw new Error("Applicable signed advisory has expired");
        await recordSecurityOverride(op, base?.digest, installedFix.cves, undefined, {
          targetRuntimeImageId: target.runtimeImageId,
        });
      };
    }
  }
  const securityUpdate = base && (!seeded || hasTrustedRuntimeBuildProof(target, base))
    ? securityEvidence(op, verified, base, current?.baseDigest, target.securityUpdate ?? (sameBase ? installedFix : undefined))
    : null;
  if (seeded && installedFix && !securityUpdate) {
    if (overrideSecurityUpdate !== true)
      throw new Error("Rollback cannot establish signed CVE coverage for the previous Runtime");
    await recordSecurityOverride(op, base?.digest, installedFix.cves, undefined, {
      targetRuntimeImageId: target.runtimeImageId,
    });
  }

  if (seeded && securityUpdate)
    await withPrivilegedDocker((env) => verifyFixBase(op, base, env));
  let nextCurrent;
  let imageId;
  let inventory;

  if (seeded) {
    await dockerLogged(op, ["image", "inspect", target.runtimeImageId]);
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
    const runtime = await acquireRuntime(op, base, languages, Boolean(securityUpdate));
    const engineCapabilities = await validateRuntime(op, runtime.ref);
    imageId = runtime.imageId;
    inventory = await collectInventory(runtime.ref, engineCapabilities);
    nextCurrent = {
      ...cloneState(target),
      ...verifiedBaseFields(base),
      runtimeRef: runtime.ref,
      runtimeImageId: runtime.imageId,
      rendererRuntimeFingerprint: runtime.rendererFingerprint,
      runtimeIdentity: runtime.identity,
      runtimeBuildProof: runtime.runtimeBuildProof,
      runtimeSource: runtime.source,
      runtimePackageRef: runtime.packageRef,
      snapshotDate: base.snapshotDate,
      languages,
      effectiveLanguageCollections: runtime.effectiveLanguages,
      engineCapabilities,
      rendererUpdatedAt: new Date().toISOString(),
      legacy: false,
    };
  }

  await auditTargetFix(op, securityUpdate);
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
    normalizeMonthlyImageSelectors(nextState),
    imageId,
    inventory,
    "Runtime rollback",
    async () => {
      await confirmActivation?.();
      await gateTarget(op, { ...targetIdentity, runtimeImageId: imageId }, overrideSecurityUpdate, {
        reconfirm: !confirmActivation,
        resolveIdentity: false,
      });
    },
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
  const protectedIds = new Set(
    [
      state.current?.runtimeImageId,
      state.current?.baseImageId,
      state.previous?.runtimeImageId,
      state.previous?.baseImageId,
    ].filter(Boolean),
  );
  // Protect the actually configured renderer as well as persisted rollback state.
  const configured = rendererImageFromEnv(await readFile(rendererEnv, "utf8"));
  if (!configured)
    throw new Error("Cannot clean images without the configured renderer");
  protectedIds.add(
    (
      await dockerCapture([
        "image",
        "inspect",
        configured,
        "--format",
        "{{.Id}}",
      ])
    ).trim(),
  );
  const previewDatabase =
    process.env.DATABASE_PATH ?? "/var/lib/latex-renderer/renderer.sqlite3";
  for (const id of retainedPreviewRuntimeIds(previewDatabase))
    protectedIds.add(id);
  const ids = [
    ...new Set(
      (await dockerCapture(["image", "ls", "--all", "--no-trunc", "--quiet"]))
        .split(/\r?\n/)
        .filter(Boolean),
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
      !eligibleManagedImage(
        info,
        protectedIds,
        automatic ? cleanupPolicy.retentionHours : 0,
      )
    )
      continue;
    // Recheck directly before deletion; do not rely on an earlier list while
    // PDF publication/recovery may still be making progress.
    if (retainedPreviewRuntimeIds(previewDatabase).has(id)) continue;
    await dockerLogged(op, ["image", "rm", "--force", id])
      .then(() => {
        removed += 1;
      })
      .catch(async (error) => {
        await appendLog(
          op,
          `cleanup warning: ${error instanceof Error ? error.message : String(error)}\n`,
        );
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

async function selectInitialBase(op, pendingBase) {
  const base = pendingBase ?? await pullOrRebuildBase(op, { mode: "latest", value: null }, false);
  await resolveNativeBaseIdentity(base, advisoryPolicy(state.securityCatalog));
  const affected = targetAdvisories(base);
  if (!affected.length) return { base, fixes: [] };
  const digest = affected[0].fixedDigest;
  if (!digest || !affected.every((entry) => entry.fixedDigest === digest && advisoryIsFresh(entry)))
    throw new Error("Applicable signed advisories do not offer a common current fix");
  const fixed = await pullOrRebuildBase(op, { mode: "digest", value: digest }, false);
  await gateTarget(op, fixed);
  return { base: fixed, fixes: affected };
}

async function inspectInitialRuntimeBase(image) {
  const pending = state.pendingInitialRuntime;
  const { base, baseId, labels, snapshotDate } = await inspectInstalledRuntime(image);
  if (pending?.runtimeImageId === image) {
    if (pending.baseImageId !== baseId ||
        pending.runtimeIdentity !== labels["jp.n624.latex-renderer.runtime-identity"] ||
        pending.snapshotDate !== snapshotDate ||
        (base && ![base.digest, ...(base.digests ?? [])].includes(pending.baseDigest)))
      throw new Error("Prepared Runtime identity changed before setup");
    return { ...recordedBase(pending), runtimeImageId: image };
  }
  return { ...(base ?? { imageId: baseId, snapshotDate }), runtimeImageId: image };
}

async function reconcileDesired(op, overrideSecurityUpdate, rebuild = startupRebuild, requiredCoverage) {
  const selector = validateSelector(state.desired.selector);
  const current = state.current;
  const languages = validateLanguages((rebuild ? current?.languages : state.desired.languages) ?? []);
  const runtimeMatches = !startupRebuild && await currentRuntimeMatches(languages);

  let initialCheckpoint;
  if (!current && (bootstrapInitialRuntime || state.desired.securityAutoUpdateEnabled === true)) {
    try {
      initialCheckpoint = await refreshAdvisoryCheckpoint();
    } catch (error) {
      if (!overrideSecurityUpdate) throw error;
      await revokeCheckpoint();
      await appendLog(op, `Initial advisory verification failed: ${error.message}\n`);
    }
  }

  if (requiredCoverage && current?.legacy) {
    const catalog = advisoryPolicy(requiredCoverage.checkpoint);
    const digests = [...new Set(effectiveAdvisories(catalog).map((entry) => entry.fixedDigest))]
      .filter((digest) => digest && signedFixEntries(catalog, { digest }, requiredCoverage.cves).length);
    if (digests.length === 1) {
      const base = await pullOrRebuildBase(op, { mode: "digest", value: digests[0] }, false);
      return applyRuntime(op, {
        selector, languages, updateReason: "reconcile", requiredCoverage,
      }, base);
    }
  }

  // Application deployment can rebuild the local Runtime without selecting
  // a new Base or undoing a prior automatic selection.
  if (
    current?.baseImageId &&
    (rebuild || state.desired.normalAutoUpdateMode != null || state.securityCatalog || current.securityUpdate)
  ) {
    if (runtimeMatches && !requiredCoverage) {
      await appendLog(
        op,
        "The active TeX Runtime already matches the renderer and languages.\n",
      );
      return;
    }
    const base = await inspectBase(current.baseRef ?? current.baseImageId).catch(async (error) => {
      // A retained Runtime can outlive its Base. Use its recorded evidence to
      // report a security block and keep that Runtime available at startup.
      if (!rebuild) throw error;
      await gateTarget(op, recordedBase(current), overrideSecurityUpdate);
      if (current.baseRef !== `${baseRepository}@${current.baseDigest}`) throw error;
      await dockerLogged(op, ["pull", current.baseRef]);
      return inspectBase(current.baseRef);
    });
    if (base.imageId !== current.baseImageId)
      throw new Error("Managed Base does not match the reconciliation target");
    await applyRuntime(
      op,
      {
        selector: current.selector,
        periodSelector: current.periodSelector,
        languages,
        updateReason: current.updateReason ?? "reconcile",
        securityUpdate: current.securityUpdate,
        preservePrevious: rebuild,
        overrideSecurityUpdate,
        requiredCoverage,
      },
      {
        ...base,
        ref: current.baseRef ?? base.ref,
        digest: current.baseDigest ?? base.digest,
        nativeDigests: current.baseNativeDigests ?? base.nativeDigests,
      },
    );
    return;
  }

  const currentMatches =
    runtimeMatches && sameSelector(selector, current?.selector);
  if (selector.mode === "latest") {
    const { base: latest, fixes } = initialCheckpoint && !overrideSecurityUpdate
      ? await selectInitialBase(op)
      : { base: await pullOrRebuildBase(op, selector, false), fixes: [] };
    if (currentMatches && !requiredCoverage && state.current?.baseImageId === latest.imageId) {
      await appendLog(op, "Desired latest TeX Runtime is already active.\n");
      return;
    }
    await applyRuntime(
      op,
      {
        selector, languages, updateReason: "reconcile", overrideSecurityUpdate,
        requiredCoverage,
        confirmActivation: fixes.length ? () => confirmSecurityActivation(initialCheckpoint, fixes) : undefined,
      },
      latest,
    );
    return;
  }

  if (currentMatches && !requiredCoverage) {
    await appendLog(op, "Desired pinned TeX Runtime is already active.\n");
    return;
  }
  await applyRuntime(op, {
    selector,
    languages,
    updateReason: "reconcile",
    overrideSecurityUpdate,
    requiredCoverage,
    rebuildIfMissing: selector.mode === "date",
  });
}

async function reconcileConfiguredRuntime(op, overrideSecurityUpdate, rebuild = startupRebuild, requiredCoverage) {
  const expected = rendererImageFromEnv(await readFile(rendererEnv, "utf8"));
  const hasRuntime = /^sha256:[a-f0-9]{64}$/.test(expected) && expected !== emptyRuntimeImage;
  if (hasRuntime) {
    state.pendingReconciliation = { message: "A TeX Runtime rebuild is pending" };
    await persistState();
  }
  try {
    await reconcileDesired(op, overrideSecurityUpdate, rebuild, requiredCoverage);
    if (state.pendingReconciliation) {
      delete state.pendingReconciliation;
      await persistState();
    }
  } catch (error) {
    const configured = rendererImageFromEnv(await readFile(rendererEnv, "utf8"));
    if (!hasRuntime || configured !== expected) throw error;
    await inspectRuntimeImage(configured);
    const warning = `Keeping the configured Runtime. Rebuild will be retried. ${error.message}`;
    state.pendingReconciliation = { message: warning };
    op.keptConfiguredRuntime = true;
    await persistState();
    await auditAffectedRuntime(op);
    await appendLog(op, `WARNING: ${warning}\n`);
    throw error;
  }
}

function securityAutoUpdateStatus(desired, check, current, checkpoint) {
  if (desired.securityAutoUpdateEnabled === true)
    return check && check.baseDigest === (current?.baseDigest ?? null) &&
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
  const activeBase = current.baseRef ? await inspectBase(current.baseRef).catch(() => null) : null;
  if (!activeBase) {
    const { baseId, snapshotDate } = await inspectInstalledRuntime(configured);
    if ((current.baseImageId && current.baseImageId !== baseId) ||
        (current.securityUpdate && current.securityUpdate.fixedDigest !== current.baseDigest) ||
        (current.snapshotDate && current.snapshotDate !== snapshotDate))
      throw new Error("Managed Base does not match the configured Runtime");
    const bindings = advisoryPolicy(state.securityCatalog)?.platformDigests ?? {};
    const digests = baseId ? Object.keys(bindings).filter((digest) => bindings[digest].includes(baseId)) : [];
    const recordedDigest = current.baseRef === `${baseRepository}@${current.baseDigest}`
      ? current.baseDigest : null;
    const registryDigest = recordedDigest ?? (Object.hasOwn(bindings, baseId) ? baseId : digests[0]);
    await verifyRendererConsumers(current.runtimeImageId);
    return {
      localMissing: true,
      ref: registryDigest ? `${baseRepository}@${registryDigest}` : baseId,
      imageId: baseId,
      digest: registryDigest ?? current.baseDigest ?? null,
      digests: [...new Set([...(current.baseRepoDigests ?? []), ...digests])],
      nativeDigests: current.baseNativeDigests,
      snapshotDate,
    };
  }
  if (!current.baseImageId || !current.baseDigest ||
      ![current.baseImageId, `${baseRepository}@${current.baseDigest}`].includes(current.baseRef))
    throw new Error("Cannot identify the Base of the configured Runtime");
  const runningBase = (await dockerCapture([
    "image", "inspect", current.runtimeImageId, "--format",
    '{{index .Config.Labels "jp.n624.latex-renderer.base-image-id"}}',
  ])).trim();
  if (
    runningBase !== activeBase.imageId ||
    current.baseImageId !== activeBase.imageId ||
    current.baseDigest !== activeBase.digest ||
    (current.securityUpdate && current.securityUpdate.fixedDigest !== activeBase.digest) ||
    current.snapshotDate !== activeBase.snapshotDate
  )
    throw new Error("Managed Base does not match the configured Runtime");
  await verifyRendererConsumers(current.runtimeImageId);
  return { ...activeBase, nativeDigests: current.baseNativeDigests ?? activeBase.nativeDigests };
}

function recordedBase(runtime) {
  return runtime && {
    ref: runtime.baseRef,
    digest: runtime.baseDigest, imageId: runtime.baseImageId,
    digests: runtime.baseRepoDigests, nativeDigests: runtime.baseNativeDigests,
    snapshotDate: runtime.snapshotDate,
  };
}

function targetAdvisories(base, knownOnly = false, checkpoint = state.securityCatalog) {
  return imageRepository === baseRepository
    ? applicableAdvisories(advisoryPolicy(checkpoint), base, knownOnly) : [];
}

function runningAffectedImage(value = state) {
  return affectedImageWarning(targetAdvisories(recordedBase(value.current), true, value.securityCatalog));
}

function unresolvedAdvisoryApplicability(value = state) {
  const warning = value.unresolvedAdvisoryApplicability;
  return warning?.runtimeImageId === value.current?.runtimeImageId ? warning : undefined;
}

function setUnresolvedAdvisoryApplicability(value, entries) {
  const warning = affectedImageWarning(entries);
  if (warning) {
    value.unresolvedAdvisoryApplicability = {
      ...warning,
      message: "Cannot verify advisory applicability for the configured Runtime",
      runtimeImageId: value.current.runtimeImageId,
    };
  } else {
    delete value.unresolvedAdvisoryApplicability;
  }
}

async function auditAffectedRuntime(op) {
  const warning = runningAffectedImage();
  if (!warning || op.runningAffectedImage?.runtimeImageId === state.current.runtimeImageId) return;
  op.runningAffectedImage = { ...warning, runtimeImageId: state.current.runtimeImageId };
  await saveOperation(op);
  await appendLog(op, `WARNING: ${warning.message} (${[...warning.advisoryIds, ...warning.cves].join(", ")}).\n`);
}

async function gateTarget(op, base, overrideSecurityUpdate, { reconfirm = false, resolveIdentity = true } = {}) {
  const checkpoint = state.securityCatalog;
  const catalog = imageRepository === baseRepository ? advisoryPolicy(checkpoint) : undefined;
  if (catalog && resolveIdentity) await resolveNativeBaseIdentity(base, catalog);
  const securityEnabled = bootstrapInitialRuntime || state.desired.securityAutoUpdateEnabled === true;
  let checkpointRequired = securityEnabled &&
    (imageRepository !== baseRepository || !hasFreshAdvisoryCheckpoint(checkpoint));
  if (reconfirm && securityEnabled && !checkpointRequired)
    checkpointRequired = !await confirmCheckpoint(checkpoint, { allowUnavailable: true });
  const { affected, unresolved } = evaluateAdvisories(catalog, base);
  const reasons = [];
  if (affected.length)
    reasons.push(`Target Base is affected by signed advisories (${affected.map((entry) => entry.id).join(", ")})`);
  if (unresolved.length)
    reasons.push(`Cannot evaluate signed advisories for the target Base (${unresolved.map((entry) => entry.id).join(", ")})`);
  if (checkpointRequired) reasons.push("No current verified signed advisory checkpoint");
  if (reasons.length) {
    if (overrideSecurityUpdate !== true) {
      if (op?.id) {
        await auditAffectedRuntime(op);
        op.securityActivationBlocked = true;
      }
      throw Object.assign(new Error(`${reasons.join(". ")}. Activation requires an explicit security override`), {
        code: affected.length ? "AFFECTED_BASE" : "SECURITY_ACTIVATION_BLOCKED",
      });
    }
    await recordSecurityOverride(op, base.digest, [...affected, ...unresolved].flatMap((entry) => entry.cves),
      affected.map((entry) => entry.id), {
        ...(base.runtimeImageId ? { targetRuntimeImageId: base.runtimeImageId } : {}),
        ...(unresolved.length ? { unresolvedAdvisoryIds: unresolved.map((entry) => entry.id) } : {}),
        ...(checkpointRequired ? { checkpointUnavailable: true } : {}),
      });
  }
  return affected.length > 0 || unresolved.length > 0;
}

function signedFixEntries(catalog, base, cves) {
  const fixes = effectiveAdvisories(catalog).filter((entry) =>
    matchesAdvisoryBase(entry.fixedDigest, base, catalog.platformDigests) && advisoryIsFresh(entry));
  return cves.every((cve) => fixes.some((entry) => entry.cves.includes(cve))) ? fixes : [];
}

function securityEvidence(op, verified, base, fromDigest, previous) {
  const catalog = advisoryPolicy(verified);
  const fixes = catalog?.advisories.filter((entry) =>
    matchesAdvisoryBase(entry.fixedDigest, base, catalog.platformDigests)) ?? [];
  if (!fixes.length || (previous && fixes.every((entry) => previous.advisoryIds.includes(entry.id))))
    return previous;
  // Expiry ends an offer to install a fix. The signed evidence that an exact
  // digest fixed these CVEs still establishes requirements for its successor.
  return {
    operationId: op.id,
    advisoryIds: [...new Set([...(previous?.advisoryIds ?? []), ...fixes.map((entry) => entry.id)])],
    cves: [...new Set([...(previous?.cves ?? []), ...fixes.flatMap((entry) => entry.cves)])],
    fromDigest: fromDigest ?? base.digest,
    fixedDigest: base.digest,
    catalogDigest: verified.digest,
    catalogCommit: verified.commit,
  };
}

async function localNativeManifest(ref, indexDigest, arch, env) {
  // Docker API 1.48 exposes manifest summaries without streaming any layers.
  // The signed native manifest digest also binds its config by content.
  const output = await withContainerEngine(() => runCapture("/usr/bin/curl", [
    "--disable", "--silent", "--show-error", "--fail", "--noproxy", "*",
    "--unix-socket", join(runtimeDir, "docker.sock"),
    `http://localhost/v1.48/images/${encodeURIComponent(ref)}/json?manifests=true`,
  ], { env, timeoutMs: baseMetadataTimeoutMs, maxOutputBytes: 2 * 1024 * 1024 }));
  const info = JSON.parse(output);
  if (info.Id !== indexDigest || info.Descriptor?.digest !== indexDigest ||
      info.Os !== "linux" || info.Architecture !== arch || !info.RepoDigests?.includes(ref) ||
      !Array.isArray(info.Manifests)) return null;
  const native = info.Manifests.filter((item) =>
    item?.Kind === "image" && item.Available === true &&
    item.ImageData?.Platform?.os === "linux" && item.ImageData.Platform.architecture === arch);
  return native.length === 1 && /^sha256:[a-f0-9]{64}$/.test(native[0].ID ?? "") &&
    native[0].ID === native[0].Descriptor?.digest ? native[0].ID : null;
}

async function resolveNativeBaseIdentity(base, catalog = null) {
  if (!needsNativeBaseIdentity(base) ||
      (catalog && !evaluateAdvisories(catalog, base).unresolved.some((entry) => entry.affected.digests))) return;
  const parent = base.ref === `${baseRepository}@${base.digest}` ? base.digest : base.imageId;
  const arch = process.arch === "x64" ? "amd64" : process.arch;
  if (!["amd64", "arm64"].includes(arch)) return;
  const ref = `${baseRepository}@${parent}`;
  // The immutable parent and host platform select exactly one native manifest.
  // Registry metadata can still identify it after Docker has pruned the Base.
  const registry = publicBaseRegistry();
  const native = await nativeBaseIdentities(parent, arch, registry).catch(() => null);
  if (native && [parent, native.manifest, native.config].includes(base.imageId)) {
    base.nativeDigests = [native.manifest, native.config];
    if (!base.digest) {
      base.ref = ref;
      base.digest = parent;
    }
    return;
  }
  const hostImage = base.os === "linux" && base.architecture === arch;
  const manifest = base.nativeDigests?.[0] ??
    (base.imageId === parent
      ? await localNativeManifest(ref, parent, arch).catch(() => null)
      : hostImage ? base.imageId : null);
  if (!manifest) return;
  const bindings = (catalog ?? advisoryPolicy(state.securityCatalog))?.platformDigests?.[manifest];
  let config = bindings?.length === 1 ? bindings[0] : null;
  if (!config && !base.localMissing && catalog) {
    // Docker's manifest summary omits the config. Verify the original
    // manifest bytes before using the config digest they name.
    const metadata = await withPrivilegedDocker((env) => localBaseMetadata(ref, [manifest], env))
      .catch(() => null);
    const bytes = metadata?.get(manifest);
    if (bytes) {
      const verified = await nativeBaseIdentities(manifest, arch, {
        manifest: () => ({ digest: manifest, manifest: JSON.parse(bytes) }),
      }).catch(() => null);
      config = verified?.config;
    }
  }
  if (config) base.nativeDigests = [manifest, config];
  else if (base.imageId === parent) base.nativeDigests = [manifest];
  else return;
  if (!base.digest) {
    base.ref = ref;
    base.digest = parent;
  }
}

async function localBaseMetadata(ref, digests, env) {
  // Containerd-backed Docker exports the original OCI blobs, including on
  // engines without platform-specific inspect. Stream past layers and only
  // return the bounded metadata the checkpoint binds. Extract no files.
  const exported = await withContainerEngine(() => runCapture("/bin/bash", [
    "-o", "pipefail", "-c",
    `docker image save "$1" | tar --extract --file=- --wildcards --to-command '
      case " $BASE_METADATA_BLOBS " in
        *" $TAR_FILENAME "*)
          [ "$TAR_SIZE" -le 2097152 ] || exit 1
          printf "%s " "$TAR_FILENAME"
          base64 -w0 && printf "\\n"
          ;;
      esac
    ' -- "blobs/sha256/*"`,
    "verify-base", ref,
  ], {
    timeoutMs: baseExportTimeoutMs,
    // Killing Bash alone leaves both the producer and extractor running.
    killProcessGroup: true,
    env: {
      ...env,
      TAR_OPTIONS: "",
      BASE_METADATA_BLOBS: digests.map((digest) => `blobs/sha256/${digest.slice(7)}`).join(" "),
    },
  }));
  const metadata = new Map();
  for (const record of exported.trimEnd().split("\n")) {
    const [path, encoded] = record.split(" ");
    const bytes = Buffer.from(encoded ?? "", "base64");
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    if (digests.includes(digest) && path === `blobs/sha256/${digest.slice(7)}`)
      metadata.set(digest, bytes);
  }
  return metadata;
}

async function verifyFixBase(op, base, env) {
  const arch = process.arch === "x64" ? "amd64" : process.arch;
  const ref = `${imageRepository}@${base.digest}`;
  const catalog = state.securityCatalog?.catalog;
  const signed = catalog?.version === 2 ? catalog.platformDigests?.[base.digest] : undefined;
  let failure;
  try {
    const info = await inspectRuntimeImage(ref, env, { timeoutMs: baseMetadataTimeoutMs });
    if (info.Id === base.imageId && info.Os === "linux" && info.Architecture === arch &&
        info.RepoDigests?.includes(ref)) {
      // The classic store exposes the config digest. A store can also expose
      // the native manifest digest. Both are immutable identities.
      const legacy = signed ? null : await nativeBaseIdentities(base.digest, arch, publicBaseRegistry());
      const bound = signed ?? [legacy.manifest, legacy.config];
      if (info.Id !== base.digest && bound.includes(info.Id)) return;
      if (info.Id === base.digest) {
        const manifest = await localNativeManifest(ref, base.digest, arch, env).catch(() => null);
        if (bound.includes(manifest)) {
          const binding = catalog?.platformDigests?.[manifest];
          const config = legacy?.config ?? (binding?.length === 1 ? binding[0] : null);
          if (config) base.nativeDigests = [manifest, config];
          else base.nativeDigests ??= [manifest];
          return;
        }
        const metadata = await localBaseMetadata(ref, [base.digest, ...new Set(bound)], env);
        const native = await nativeBaseIdentities(base.digest, arch, {
          manifest(digest) {
            const bytes = metadata.get(digest);
            return bytes && { digest, size: bytes.length, manifest: JSON.parse(bytes) };
          },
        });
        const config = JSON.parse(metadata.get(native.config) ?? "null");
        if ((native.manifest === base.digest || bound.includes(native.manifest)) &&
            bound.includes(native.config) && config?.os === "linux" && config.architecture === arch) {
          base.nativeDigests = [native.manifest, native.config];
          return;
        }
      }
    }
  } catch (error) {
    failure = error;
  }
  if (failure?.code === "COMMAND_TIMEOUT")
    throw new Error("Local Base verification timed out", { cause: failure });
  await appendLog(op, "Local native Base identities do not match the verified fix.\n");
  throw new Error("Local Base image does not match signed fix evidence", { cause: failure });
}

async function rememberCurrentFix(op, activeBase) {
  const current = state.current;
  if (!current || !state.securityCatalog || imageRepository !== baseRepository) return;
  const base = activeBase ?? recordedBase(current);
  if (!base.digest || securityEvidence(op, state.securityCatalog, base,
      current.baseDigest, current.securityUpdate) === current.securityUpdate) return;
  const verifiedBase = activeBase ?? await verifyCurrentSecurityBase(current);
  const securityUpdate = securityEvidence(op, state.securityCatalog, verifiedBase,
    current.baseDigest, current.securityUpdate);
  if (securityUpdate === current.securityUpdate) return;
  // Retain the Base's signed CVE requirements even if the Runtime was built
  // before the fix was signed. Installed coverage still requires build proof.
  op.activeSecurityUpdate = securityUpdate;
  await saveOperation(op);
  const next = {
    ...state,
    current: {
      ...current, baseNativeDigests: verifiedBase.nativeDigests ?? current.baseNativeDigests, securityUpdate,
    },
  };
  await persistState(next, () => { state = next; });
}

async function auditTargetFix(op, evidence) {
  if (!evidence) return;
  op.securityUpdate = evidence;
  await saveOperation(op);
}

async function revokeCheckpoint() {
  if (!state.securityCatalog?.confirmedUntil) return;
  const next = { ...state, securityCatalog: { ...state.securityCatalog, confirmedUntil: null } };
  await persistState(next, () => { state = next; });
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

async function confirmSecurityActivation(verified, fixes) {
  await confirmCheckpoint(verified);
  if (!fixes.every((entry) => advisoryIsFresh(entry)))
    throw new Error("Applicable signed advisory has expired");
}

async function applySignedFix(op, { current, verified, fixes, digest, ...options }) {
  const { beforeActivation } = options;
  const securityUpdate = securityEvidence(op, verified, { digest }, current.baseDigest);
  // This records the offered Base before the pull. A Runtime ID is attached
  // only after build provenance and validation have succeeded.
  op.securityUpdate = securityUpdate;
  const outcomes = { pull: "running", validation: "pending", activation: "pending" };
  op.securityUpdateOutcomes = outcomes;
  await saveOperation(op);
  await appendLog(op, `Verified security update: ${JSON.stringify(securityUpdate)}\n`);

  let phase = "pull";
  try {
    const ref = selectorReference({ mode: "digest", value: digest });
    await dockerLogged(op, ["pull", ref]);
    outcomes.pull = "succeeded";
    phase = "validation";
    outcomes.validation = "running";
    await saveOperation(op);

    const base = await inspectBase(ref);
    if (base.digest !== digest || targetAdvisories(base).length)
      throw new Error("Pulled Base does not satisfy signed security advisories");
    await applyRuntime(op, {
      ...options,
      securityUpdate,
      beforeActivation: async (next) => {
        await verifyCurrentSecurityBase(current);
        await beforeActivation?.(next);
        outcomes.validation = "succeeded";
        phase = "activation";
        outcomes.activation = "running";
        await saveOperation(op);
      },
      confirmActivation: () => confirmSecurityActivation(verified, fixes),
    }, base);
  } catch (error) {
    outcomes[phase] = phase === "activation" &&
      activationCommitted(op.id, op.securityActivationTarget) ? "succeeded" : "failed";
    await saveOperation(op);
    throw error;
  }
  await saveOperation(op);
}

async function refreshAdvisoryCheckpoint() {
  if (imageRepository !== baseRepository)
    throw new Error("Signed advisories require the project Base repository");
  const verified = await fetchAdvisoryCatalog({
    fetchImpl: fetchWithTimeout,
    directory: tmpdir(),
    previous: state.securityCatalog,
    maxAgeMs: advisoryMaxAgeMs,
    onHead: async (head) => {
      const saved = state.securityCatalog;
      if (head?.commit !== saved?.commit || head?.tree !== saved?.tree)
        await revokeCheckpoint();
    },
    verify: async (args, stage) => runCapture("/usr/local/bin/gh", args, {
      cwd: stage,
      env: await githubCliEnvironment(stage),
      signal: globalThis.AbortSignal.timeout(fetchTimeoutMs),
      maxOutputBytes: 128 * 1024,
    }),
  });
  const previous = state.securityCatalog;
  const priorBindings = advisoryPolicy(previous)?.platformDigests;
  let platformDigests;
  let bindingError;
  try {
    platformDigests = await bindAdvisoryPlatforms(
      advisoryPolicy({ ...verified, admittedAdvisoryIds: previous?.admittedAdvisoryIds }),
      priorBindings, publicBaseRegistry(), false,
    );
  } catch (error) {
    // Legacy checkpoints did not sign platform bindings. Retain confirmed
    // affected scope even if an old registry version cannot be resolved.
    platformDigests = { ...priorBindings, ...verified.catalog.platformDigests };
    bindingError = error;
  }
  await confirmCheckpoint(verified);
  const additionalBindings = Object.fromEntries(Object.entries(platformDigests)
    .filter(([digest]) => !Object.hasOwn(verified.catalog.platformDigests ?? {}, digest)));
  const checkpoint = {
    ...verified,
    admittedAdvisoryIds: admitAdvisoryEntries(verified.catalog, previous?.admittedAdvisoryIds),
    ...(Object.keys(additionalBindings).length ? { platformDigests: additionalBindings } : {}),
    confirmedUntil: bindingError ? null : Date.parse(verified.catalog.publishedAt) + advisoryMaxAgeMs,
  };
  const next = { ...state, securityCatalog: checkpoint };
  await persistState(next, () => { state = next; });
  if (bindingError) throw bindingError;
  return checkpoint;
}

function nextSecurityRetry(value) {
  const baseDigest = value.current.baseDigest;
  const previous = value.securityRetry;
  const attempts = previous && previous.baseDigest === baseDigest ? Math.min(previous.attempts + 1, 3) : 1;
  const retryAt = new Date(Date.now() + 3_600_000 * 2 ** (attempts - 1)).toISOString();
  return { baseDigest, attempts, retryAt };
}

async function scheduleAffectedRuntimeRetry(op) {
  state.securityRetry = nextSecurityRetry(state);
  await persistState();
  await auditAffectedRuntime(op);
  await appendLog(op, `Next scheduled security retry is due at ${state.securityRetry.retryAt}.\n`);
}

async function refreshSecurityUpdate(op, { applyFixes = true } = {}) {
  const { desired } = state;
  let { current } = state;
  const checkedAt = new Date().toISOString();
  const check = (status, baseDigest = current?.baseDigest ?? null) => ({
    status, checkedAt, baseDigest, checkpointDigest: state.securityCatalog?.digest,
  });
  const report = async (status) => {
    state.securityCheck = check(status);
    await appendLog(op, `Security automatic update: ${status}.\n`);
  };
  let failure = "advisory-check-failed";
  try {
    const checkpoint = await refreshAdvisoryCheckpoint();
    const activeBase = await verifyCurrentSecurityBase(current);
    const catalog = advisoryPolicy(checkpoint);
    await resolveNativeBaseIdentity(activeBase, catalog);
    const fields = verifiedBaseFields(activeBase);
    if (Object.keys(fields).some((key) => JSON.stringify(fields[key]) !== JSON.stringify(current[key]))) {
      current = { ...current, ...fields };
      const identified = { ...state, current };
      await persistState(identified, () => { state = identified; });
    }
    await rememberCurrentFix(op, activeBase);
    const { affected: applicable, unresolved } = evaluateAdvisories(catalog, activeBase);
    await auditAffectedRuntime(op);
    setUnresolvedAdvisoryApplicability(state, unresolved);
    if (unresolved.length) {
      await report("base-unidentified");
      await appendLog(op, `WARNING: ${state.unresolvedAdvisoryApplicability.message} (${unresolved.map((entry) => entry.id).join(", ")}).\n`);
      if (applyFixes) await scheduleAffectedRuntimeRetry(op);
      return applyFixes && state.pendingReconciliation ? checkpoint : null;
    }
    if (!applicable.length) {
      delete state.securityRetry;
      if (!activeBase.imageId || !activeBase.digest) {
        await report("base-unidentified");
        await appendLog(op, "WARNING: Cannot verify advisory applicability for the configured Runtime.\n");
      } else {
        await report(state.current.securityUpdate && hasTrustedRuntimeBuildProof(state.current, activeBase)
          ? "security-update-applied" : "no-applicable-advisory");
      }
      return checkpoint;
    }
    if (!applyFixes) {
      await report("affected");
      return checkpoint;
    }
    if (applicable.some((entry) => !entry.fixedDigest)) {
      await report("affected");
      await appendLog(op, "WARNING: A signed advisory for the configured Runtime has no verified fixed Base yet.\n");
      await scheduleAffectedRuntimeRetry(op);
      return null;
    }
    const digest = applicable[0].fixedDigest;
    if (!applicable.every((entry) => advisoryIsFresh(entry)))
      throw new Error("Applicable signed advisory has expired");
    if (!applicable.every((entry) => entry.fixedDigest === digest))
      throw new Error("Applicable advisories do not identify a common fixed Base");
    const cves = [...(state.current.securityUpdate?.cves ?? []), ...applicable.flatMap((entry) => entry.cves)];
    const fixes = signedFixEntries(advisoryPolicy(checkpoint), { digest }, cves);
    if (!fixes.length)
      throw new Error("Signed fix does not cover all installed CVE requirements");

    failure = "security-update-failed";
    await applySignedFix(op, {
      current, verified: checkpoint, fixes, digest,
      selector: { mode: "digest", value: digest },
      languages: validateLanguages(desired.languages ?? []),
      updateReason: "security",
      beforeActivation(next) {
        next.securityCheck = check("security-update-applied", digest);
        delete next.securityRetry;
      },
    });
    await appendLog(op, "Security automatic update: security-update-applied.\n");
    return null;
  } catch (error) {
    if (!activationCommitted(op.id, op.securityActivationTarget)) {
      await report(failure);
      if (runningAffectedImage() || unresolvedAdvisoryApplicability())
        await scheduleAffectedRuntimeRetry(op);
    }
    throw error;
  }
}

async function resumeSecurityAfterDowngrade(op) {
  const pause = state.securityDowngradePause;
  if (!pause) return;
  await appendLog(op, `${pause.reason} Target release ${pause.releaseId}, recorded at ${pause.pausedAt}.\n`);
  try {
    await refreshSecurityUpdate(op, { applyFixes: state.desired.securityAutoUpdateEnabled === true });
  } finally {
    const { status, checkedAt } = state.securityCheck;
    const next = {
      ...state,
      lastSecurityDowngradeCheck: { ...pause, status, checkedAt, operationId: op.id },
    };
    delete next.securityDowngradePause;
    await persistState(next, () => { state = next; });
    console.log(`TeX security check after application downgrade completed at ${checkedAt} with result ${status} (${op.id}).`);
  }
}

function publicBaseRegistry() {
  return registryClient({
    repository: imageRepository,
    fetchImpl: async (url, init) => {
      const response = await fetchWithTimeout(url, { ...init, signal: undefined });
      assertPublicRegistryResponse(response);
      return response;
    },
  });
}

async function publishedUpdateCandidate(tag) {
  const candidate = await publicBaseRegistry().manifest(tag);
  if (!candidate || tag === "latest") return candidate;
  const pinned = await periodPinStore({ fetchImpl: fetchWithTimeout }).read(tag);
  if (candidate.digest !== pinned)
    throw new Error(`${tag} does not match its recorded period pin`);
  return candidate;
}

async function refreshAutomaticUpdates(op, scheduled = false) {
  if (state.securityDowngradePause) return resumeSecurityAfterDowngrade(op);
  const { desired } = state;
  let verified;
  if (desired.securityAutoUpdateEnabled === true) {
    if (!state.current &&
        rendererImageFromEnv(await readFile(rendererEnv, "utf8")) === emptyRuntimeImage)
      return reconcileDesired(op);
    const retry = state.securityRetry;
    if (scheduled && retry?.baseDigest === state.current?.baseDigest &&
        Date.now() < Date.parse(retry?.retryAt)) {
      await auditAffectedRuntime(op);
      await appendLog(op, `Security retry deferred until ${retry.retryAt}.\n`);
      return;
    }
    verified = await refreshSecurityUpdate(op);
    if (!verified) return;
  } else {
    await appendLog(op, `Security automatic update: ${securityAutoUpdateStatus(desired)}.\n`);
    await rememberCurrentFix(op);
  }
  if (state.pendingReconciliation) {
    const unresolved = verified && unresolvedAdvisoryApplicability();
    const requiredCoverage = unresolved && {
      checkpoint: verified,
      cves: [
        ...unresolved.cves, ...(runningAffectedImage()?.cves ?? []), ...(state.current?.securityUpdate?.cves ?? []),
      ],
    };
    await reconcileConfiguredRuntime(op, false, Boolean(state.current && !state.current.legacy), requiredCoverage);
    return;
  }
  const { current } = state;
  const target = normalUpdateTarget(
    effectiveNormalUpdateMode(desired),
    new Date(),
  );
  if (!target) {
    await appendLog(op, "Normal automatic updates are disabled.\n");
    return;
  }
  const installedFix = current?.securityUpdate;
  if (installedFix && !verified) await verifyCurrentSecurityBase(current);
  const candidate = await publishedUpdateCandidate(target.tag);
  if (!candidate) {
    await appendLog(op, `No published Base is available for ${target.tag}.\n`);
    return;
  }
  const languages = validateLanguages(desired.languages ?? []);
  if (
    current?.baseDigest === candidate.digest &&
    await currentRuntimeMatches(languages)
  ) {
    await appendLog(
      op,
      `Already using the Base for ${target.tag} with the desired Runtime.\n`,
    );
    return;
  }
  if (installedFix && current.baseDigest !== candidate.digest) {
    const fixes = signedFixEntries(verified && advisoryPolicy(verified), candidate, installedFix.cves);
    if (!fixes.length) {
      await appendLog(op, `Keeping the active Base because ${target.tag} lacks signed evidence for the installed CVEs.\n`);
      return;
    }
    await applySignedFix(op, {
      current, verified, fixes, digest: candidate.digest,
      selector: target.selector, languages, updateReason: "normal",
      beforeActivation(next) {
        if (target.selector.mode !== "latest" && validDate(current.snapshotDate) &&
            validDate(next.current.snapshotDate) && next.current.snapshotDate < current.snapshotDate)
          throw new Error(`Signed normal candidate for ${target.tag} has an older snapshot`);
        next.securityCheck = {
          status: "security-update-applied",
          baseDigest: candidate.digest,
          checkedAt: new Date().toISOString(),
          checkpointDigest: state.securityCatalog?.digest,
        };
      },
    });
    return;
  }
  const ref = selectorReference({ mode: "digest", value: candidate.digest });
  await dockerLogged(op, ["pull", ref]);
  const base = await inspectBase(ref);
  if (targetAdvisories(base).length) {
    await appendLog(op, `Keeping the active Base because ${target.tag} is affected by a signed advisory.\n`);
    return;
  }
  if (
    target.selector.mode !== "latest" &&
    validDate(current?.snapshotDate) &&
    validDate(base.snapshotDate) &&
    base.snapshotDate < current.snapshotDate
  ) {
    await appendLog(
      op,
      `Keeping the active Base (${current.snapshotDate}) because ${target.tag} has an older snapshot (${base.snapshotDate}).\n`,
    );
    return;
  }
  const freshFixes = signedFixEntries(verified && advisoryPolicy(verified), base, []);
  await applyRuntime(
    op,
    {
      selector: target.selector, languages, updateReason: "normal",
      securityUpdate: installedFix,
      beforeActivation: verified ? () => verifyCurrentSecurityBase(current) : undefined,
      confirmActivation: verified ? () => confirmSecurityActivation(verified, freshFixes) : undefined,
    },
    base,
  );
}

function legacyAutoUpdateFlag(mode, selector) {
  return mode === "daily" && selector?.mode === "latest";
}

async function recordSecurityOverride(op, targetDigest, cves, advisoryIds, details) {
  const current = state.current;
  const ids = [...new Set([...(op.securityOverride?.advisoryIds ?? []), ...(advisoryIds ?? [])])];
  op.securityOverride = {
    ...op.securityOverride,
    ...details,
    fromDigest: current?.baseDigest ?? null,
    targetDigest: targetDigest ?? null,
    cves: [...new Set([...(op.securityOverride?.cves ?? []), ...cves])],
    ...(ids.length ? { advisoryIds: ids } : {}),
    ...(current?.securityUpdate ? { securityUpdateOperationId: current.securityUpdate.operationId } : {}),
  };
  await saveOperation(op);
}

async function startApply(body) {
  const selector = validateSelector(body?.selector);
  const languages = validateLanguages(body.languages ?? []);
  const { autoUpdate, overrideSecurityUpdate } = body;
  if (autoUpdate !== undefined && typeof autoUpdate !== "boolean")
    throw httpError(400, "INVALID_AUTO_UPDATE", "autoUpdate must be a boolean");
  if (overrideSecurityUpdate !== undefined && typeof overrideSecurityUpdate !== "boolean")
    throw httpError(400, "INVALID_SECURITY_OVERRIDE", "overrideSecurityUpdate must be a boolean");
  if (autoUpdate === true && selector.mode !== "latest")
    throw httpError(
      400,
      "INVALID_AUTO_UPDATE",
      "autoUpdate is only available with the latest selector",
    );

  return startOperation("apply", async (op) => {
    await rememberCurrentFix(op);
    const previous = state.desired;
    const current = state.current;
    let base = null;
    let securityUpdate = current?.securityUpdate;
    if (securityUpdate) {
      base = !overrideSecurityUpdate && sameSelector(selector, previous.selector)
        ? await inspectBase(current.baseRef)
        : await pullOrRebuildBase(op, selector, body.rebuildIfMissing !== false);
      if (base.digest !== current.baseDigest) {
        if (overrideSecurityUpdate !== true)
          throw new Error("Replacing the signed fix requires an explicit security override");
        await recordSecurityOverride(op, base.digest, securityUpdate.cves);
        securityUpdate = undefined;
      }
    }
    let normalAutoUpdateMode = previous.normalAutoUpdateMode;
    const followsLatest = selector.mode === "latest" &&
      (autoUpdate ?? effectiveNormalUpdateMode(previous) === "daily");
    // Keep legacy installations on the boolean representation until the
    // owner explicitly configures a mode.
    if (normalAutoUpdateMode != null) {
      if (selector.mode !== "latest" || autoUpdate === false)
        normalAutoUpdateMode = "manual";
      if (autoUpdate === true) normalAutoUpdateMode = "daily";
    }
    await applyRuntime(op, {
      selector,
      languages,
      securityUpdate,
      overrideSecurityUpdate,
      rebuildIfMissing: body.rebuildIfMissing !== false,
      desired: {
        ...previous,
        selector,
        languages,
        normalAutoUpdateMode,
        autoUpdate: normalAutoUpdateMode == null
          ? followsLatest
          : legacyAutoUpdateFlag(normalAutoUpdateMode, selector),
      },
    }, base);
  });
}

async function setUpdatePolicy(input) {
  const keys = Object.keys(input ?? {});
  if (
    !keys.length ||
    keys.some((key) =>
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
              : legacyAutoUpdateFlag(normalAutoUpdateMode, state.desired.selector),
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

function updatePolicyView(value = state) {
  const { desired, securityCheck, current, securityCatalog } = value;
  return {
    normalAutoUpdateMode: desired.normalAutoUpdateMode ?? null,
    effectiveNormalAutoUpdateMode: effectiveNormalUpdateMode(desired),
    securityAutoUpdateEnabled: desired.securityAutoUpdateEnabled ?? null,
    securityAutoUpdateStatus: value.securityDowngradePause ? "paused-for-downgrade" :
      securityAutoUpdateStatus(desired, securityCheck, current, securityCatalog),
    ...(securityCheck ? {
      securityCheckedAt: securityCheck.checkedAt,
      lastSecurityCheckStatus: securityCheck.status,
      lastSecurityCheckBaseDigest: securityCheck.baseDigest,
    } : {}),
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
  const work = await mkdtemp(join(tmpdir(), "texlive-languages-"));
  const compressed = join(work, "tlpdb.xz");
  try {
    const catalogUrl = `${snapshot.repository}/tlpkg/texlive.tlpdb.xz`;
    const curlMaxTimeSeconds = Math.max(5, Math.ceil(fetchTimeoutMs / 1000));
    await runCapture("curl", [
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
    const text = await runCapture("xz", ["-dc", compressed]);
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
  const q = (query ?? "").trim().toLocaleLowerCase("en");
  const all = text.split(/\r?\n/).filter(Boolean);
  const items = q
    ? all.filter((item) => item.toLocaleLowerCase("en").includes(q))
    : all;
  return {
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
  const flags = process.argv.slice(3);
  const overrideSecurityUpdate = flags.includes("--override-security-update");
  const deferRebuild = flags.includes("--defer-rebuild");
  const reconcileLegacy = flags.includes("--reconcile-legacy");
  if (flags.some((flag) => !["--cold", "--override-security-update", "--defer-rebuild",
    "--reconcile-legacy", "--bootstrap-initial-runtime"].includes(flag)) ||
      new Set(flags).size !== flags.length || (deferRebuild && (!coldRestore || overrideSecurityUpdate)) ||
      (reconcileLegacy && !deferRebuild) ||
      (flags.includes("--bootstrap-initial-runtime") && (!coldRestore || deferRebuild || overrideSecurityUpdate)))
    throw new Error("Usage as root: image-manager.mjs --restore-runtime [--cold] [--override-security-update] or --restore-runtime --cold [--defer-rebuild [--reconcile-legacy] | --bootstrap-initial-runtime]");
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
      throw new Error("Runtime bootstrap requires an unconfigured first installation");
  } else if (configured === emptyRuntimeImage) {
    await finishRestore();
  }
  if (!/^sha256:[a-f0-9]{64}$/.test(configured))
    throw new Error("Configured Runtime must be one immutable image ID");
  const managed = current && !current.legacy;
  if (managed && configured !== current.runtimeImageId)
    throw new Error("Saved Runtime does not match renderer.env");
  const labels = bootstrapInitialRuntime ? {} : (await inspectRuntimeImage(configured)).Config?.Labels ?? {};
  async function refreshInventory() {
    await writeInventory(await collectInventory(configured, current?.engineCapabilities ?? null), configured);
    console.log(configured);
  }
  if ((!managed && !reconcileLegacy && !bootstrapInitialRuntime) ||
      (labels["jp.n624.latex-renderer.runtime-kind"] === "managed-local-v1" &&
      labels["jp.n624.latex-renderer.renderer-runtime-fingerprint"] ===
        await rendererRuntimeFingerprint(join(repoRoot, "renderer")))) {
    await refreshInventory();
    await finishRestore();
  }
  if (deferRebuild) {
    // Boot and deployment order consumers after this preflight. Leave any rebuild
    // to the scheduled refresh, which runs after the consumers have started.
    if (!state.pendingReconciliation) {
      state.pendingReconciliation = { message: "A TeX Runtime rebuild is pending" };
      await persistState();
    }
    await refreshInventory();
    await finishRestore();
  }

  // Offline deployment runs with the regular mutation callers stopped.
  // Application Update can hold the shared lock across this service start.
  const id = `imgop_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const op = {
    id, type: "reconcile", status: "running", startedAt: new Date().toISOString(),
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
  if (process.geteuid?.() !== 0 || process.argv.length !== 4 || !/^sha256:[a-f0-9]{64}$/.test(image ?? ""))
    throw new Error("Initial Runtime confirmation requires root and an immutable image ID");
  const base = await inspectInitialRuntimeBase(image);
  const checkpoint = await refreshAdvisoryCheckpoint();
  await confirmCheckpoint(checkpoint);
  try {
    await gateTarget(null, base);
  } catch (error) {
    if (error.code !== "AFFECTED_BASE") throw error;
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
  if (process.argv.length > 4 || (pendingImage !== undefined && !/^sha256:[a-f0-9]{64}$/.test(pendingImage)))
    throw new Error("Initial Runtime recovery requires an immutable Runtime image ID");
  const existing = await stat(rendererEnv).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing)
    throw new Error("Use TeX Environment to change an installed Runtime");
  let work;
  try {
    work = await mkdtemp(join(operationsRoot, "initial-runtime-"));
    const op = { logPath: join(work, "operations.log") };
    const checkpoint = await refreshAdvisoryCheckpoint();
    const pendingBase = pendingImage ? await inspectInitialRuntimeBase(pendingImage) : undefined;
    // Derive applicability from the unpublished Runtime and the current signed
    // checkpoint. Latest may have moved, disappeared, or need a different fix.
    const { base, fixes } = await selectInitialBase(op, pendingBase);
    await gateTarget(op, base);
    if (pendingImage && fixes.length === 0) {
      await confirmCheckpoint(checkpoint);
      console.log(pendingImage);
    } else {
      const languages = (pendingImage && state.pendingInitialRuntime?.runtimeImageId === pendingImage
        ? state.pendingInitialRuntime.languages : undefined) ?? [
        "collection-langenglish",
        "collection-langjapanese",
      ];
      const fix = securityEvidence(op, checkpoint, base);
      const runtime = await acquireRuntime(op, base, languages, Boolean(fix));
      if (!fix && base.ref?.startsWith(`${baseRepository}@`))
        await resolveNativeBaseIdentity(base);
      const engineCapabilities = await validateRuntime(op, runtime.ref);
      await confirmSecurityActivation(checkpoint, fixes);
      await gateTarget(op, base);
      const pendingInitialRuntime = {
        ...verifiedBaseFields(base),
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
      await persistState({ ...state, pendingInitialRuntime });
      console.log(runtime.imageId);
    }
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
        const publicState = { ...stored };
        delete publicState.normalUpdatePolicyCheckpoint;
        delete publicState.pendingInitialRuntime;
        delete publicState.securityCatalog;
        delete publicState.securityCheck;
        delete publicState.securityRetry;
        delete publicState.unresolvedAdvisoryApplicability;
        delete publicState.pendingReconciliation;
        if (stored.current?.securityUpdate && !hasTrustedRuntimeBuildProof(stored.current, recordedBase(stored.current))) {
          publicState.current = { ...stored.current };
          delete publicState.current.securityUpdate;
        }
        const warning = runningAffectedImage(stored);
        const unresolved = unresolvedAdvisoryApplicability(stored);
        const retryAt = stored.desired.securityAutoUpdateEnabled === true &&
          stored.securityRetry?.baseDigest === stored.current?.baseDigest
          ? stored.securityRetry?.retryAt ?? null : null;
        return send(res, 200, {
          ...publicState,
          lastApplyError: activationRecoveryPending
            ? "Interrupted Runtime activation requires recovery"
            : stored.pendingReconciliation?.message ?? stored.lastApplyError,
          ...(warning ? { runningAffectedImage: { ...warning, retryAt } } : {}),
          ...(unresolved ? { unresolvedAdvisoryApplicability: { ...unresolved, retryAt } } : {}),
          updatePolicy: updatePolicyView(stored),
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
        const overrideSecurityUpdate = (await readJson(req))?.overrideSecurityUpdate;
        if (overrideSecurityUpdate !== undefined && typeof overrideSecurityUpdate !== "boolean")
          throw httpError(400, "INVALID_SECURITY_OVERRIDE", "overrideSecurityUpdate must be a boolean");
        return send(
          res,
          202,
          await startOperation("reconcile", (op) => reconcileConfiguredRuntime(op, overrideSecurityUpdate)),
        );
      }

      if (req.method === "POST" && url.pathname === "/v1/rollback") {
        const overrideSecurityUpdate = (await readJson(req))?.overrideSecurityUpdate;
        if (overrideSecurityUpdate !== undefined && typeof overrideSecurityUpdate !== "boolean")
          throw httpError(400, "INVALID_SECURITY_OVERRIDE", "overrideSecurityUpdate must be a boolean");
        return send(res, 202, await startOperation("rollback", (op) => rollback(op, overrideSecurityUpdate)));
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
          await startOperation("refresh", (op) => refreshAutomaticUpdates(op, scheduled === true)),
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
    activeOperationId || quiescing || activationRecoveryPending || state.securityDowngradePause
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
    void startOperation("cleanup", (op) => cleanup(op, true)).catch((error) => {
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
