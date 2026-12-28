import {
  OPERATOR_SETTINGS,
  operatorSettingsEnvironment,
  operatorSettingValues,
} from "../../packages/server-setup-core/src/operator-settings.mjs";
import {
  checkTicketJournal,
  recoverTicketChange,
} from "./ticket-key-change.mjs";
import {
  checkRelayJournal,
  recoverRelayChange,
} from "./relay-https-change.mjs";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  unlink,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { ServerInstallStore } from "./server-install-store.mjs";
import { oidcSecretSlot } from "./server-install-files.mjs";
import { setupManagerUnits } from "./server-setup-units.mjs";
import { backupTimer } from "./backup-schedule.mjs";
import {
  backupPreflightEnvironment,
  DEFAULT_BACKUP_PREFLIGHT,
} from "../../packages/server-setup-core/src/backup-preflight.mjs";
import {
  BACKUP_SCHEDULE_KEY,
  DEFAULT_BACKUP_SCHEDULE,
  backupScheduleChanged,
} from "../../packages/server-setup-core/src/backup-schedule.mjs";
import {
  parseEnvironmentFile,
  productionAuthenticationPlan,
  serverSetupAuthenticationReviewEnvironment,
  importServerSetupDeploymentReview,
  validateServerSetupAuthenticationReview,
  importServerSetupReview,
  validateServerSetupReview,
  serverRuntimeReviewEnvironment,
  serverIdleReviewEnvironment,
  serverIdleChanged,
  importServerIdleReview,
  sameServerSetupReview,
  validateServerOidcClientSecret,
} from "../../packages/server-setup-core/src/index.mjs";

export const authenticationUnits = Object.freeze([
  "latex-renderer-admin-api.service",
  "latex-renderer-remote-mcp.service",
]);
// All long-lived consumers of the reviewed admission/output/worker limits.
// Manager units are added separately for idle and preview image policy changes.
export const serverSetupUnits = Object.freeze([
  "latex-renderer-api.service",
  "latex-renderer-web.service",
  ...authenticationUnits,
  "latex-renderer-standalone-gateway.service",
  "latex-renderer-internal-api.service",
  "latex-renderer-worker.service",
]);
const cloudflareServerSetupUnits = Object.freeze(
  serverSetupUnits.filter(
    (unit) => unit !== "latex-renderer-standalone-gateway.service",
  ),
);
// Restart the downstream dependent only for the existing standalone profile.
export function serverSetupConsumerUnits(contents) {
  return productionAuthenticationPlan(parseEnvironmentFile(contents))
    .deploymentMode === "standalone"
    ? serverSetupUnits
    : cloudflareServerSetupUnits;
}
export const serverSetupManagerUnits = setupManagerUnits;
const workerUnit = "latex-renderer-worker.service";
const renderAdmissionUnits = [
  "latex-renderer-admin-api.service",
  "latex-renderer-remote-mcp.service",
  "latex-renderer-api.service",
  "latex-renderer-internal-api.service",
  "latex-renderer-standalone-gateway.service",
];
const operatorConsumers = {
  managerBuilder: [workerUnit],
  memoryPsiLimitPercent: [workerUnit, "latex-renderer-admin-api.service"],
  ioPsiLimitPercent: [workerUnit, "latex-renderer-admin-api.service"],
  resourceShortageLimitMinutes: renderAdmissionUnits,
  sourceTreeMaxBytes: [workerUnit],
  sourceTreeUserMaxBytes: [workerUnit],
  sourceTreeTtlSeconds: [workerUnit],
  draftWorkCacheBytes: [workerUnit],
  draftPreviewSupersedeAfterSeconds: [workerUnit],
  artifactRetentionHours: [
    workerUnit,
    ...authenticationUnits,
    "latex-renderer-api.service",
    "latex-renderer-internal-api.service",
    "latex-renderer-standalone-gateway.service", // Requires the Internal API.
  ],
  renderArtifactRetentionHours: renderAdmissionUnits,
  projectArtifactRetentionHours: renderAdmissionUnits,
  sourceRetentionHours: renderAdmissionUnits,
  sourceOrphanRetentionMinutes: renderAdmissionUnits,
  previewRetentionHours: renderAdmissionUnits,
  // Stopping Image Manager also stops its PartOf services and the gateway
  // that requires the Internal API. Bring the whole chain back on rollback.
  keepPreviewRuntimes: [
    "latex-renderer-image-manager.service",
    "latex-renderer-remote-mcp.service",
    "latex-renderer-standalone-gateway.service",
    "latex-renderer-internal-api.service",
    workerUnit,
  ],
  logRetentionHours: renderAdmissionUnits,
  draftPreviewRetentionHours: renderAdmissionUnits,
  draftPreviewKeepGenerations: renderAdmissionUnits,
  draftPreviewMaxRetainedBytesPerProject: renderAdmissionUnits,
  sourceHistoryRetentionDays: renderAdmissionUnits,
  auditLogRetentionDays: renderAdmissionUnits,
  allowProjectArtifactPinning: [workerUnit, ...renderAdmissionUnits],
  projectOutputMode: renderAdmissionUnits,
  jobHistoryRetentionDays: renderAdmissionUnits,
  relayClockSkewMs: ["latex-renderer-remote-mcp.service"],
  adminApiWriteEnabled: ["latex-renderer-admin-api.service"],
  // The status responder reads the setting again for each request.
  metricsEnabled: [workerUnit],
  trustLoopbackProxy: ["latex-renderer-api.service"],
};

export function serverSetupChangeUnits(before, after) {
  const units = serverSetupConsumerUnits(before);
  if (before === after) return units;
  if (serverIdleChanged(before, after))
    return [...serverSetupManagerUnits, ...units];

  const previous = importServerSetupReview(before);
  const target = importServerSetupReview(after);
  const manager = "latex-renderer-image-manager.service";
  if (
    !sameServerSetupReview(
      previous,
      {
        ...target,
        backupSchedule: previous.backupSchedule ?? DEFAULT_BACKUP_SCHEDULE,
        backupPreflight: previous.backupPreflight ?? DEFAULT_BACKUP_PREFLIGHT,
        operator: previous.operator ?? {},
      },
      { snapshots: true },
    )
  )
    return (previous.operator?.keepPreviewRuntimes ?? true) !==
      (target.operator?.keepPreviewRuntimes ?? true)
      ? [manager, ...units]
      : units;

  // Compare complete EnvironmentFiles so a removed override uses its default.
  const previousPolicy = operatorSettingValues(previous.operator, {
    preserveUnset: true,
  });
  const targetPolicy = operatorSettingValues(target.operator, {
    preserveUnset: true,
  });
  const affected = new Set(
    Object.entries(operatorConsumers).flatMap(([name, consumers]) =>
      previousPolicy[name] === targetPolicy[name] ? [] : consumers,
    ),
  );
  return [manager, ...units].filter((unit) => affected.has(unit));
}
const authKeys = new Set([
  "AUTH_MODE",
  "AUTH_BACKEND",
  "AUTH_PASSWORD_ENABLED",
  "AUTH_OIDC_ENABLED",
  "OIDC_DISPLAY_NAME",
  "OIDC_REQUESTS_ENABLED",
  "CLOUDFLARE_ACCESS_REQUESTS_ENABLED",
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_ALLOWED_ALGORITHMS",
  "CLOUDFLARE_ACCESS_ISSUER",
  "CLOUDFLARE_ADMIN_AUDIENCE",
  "CLOUDFLARE_REMOTE_MCP_AUDIENCE",
]);
// Exact-byte optimistic-concurrency fingerprint, NOT a password verifier.
// Password credentials are managed separately by the runtime's scrypt policy.
export const authenticationEnvironmentHash = (contents) =>
  createHash("sha256").update(contents).digest("hex");

export function sameOidcProvider(previous, target) {
  return (
    previous?.issuer === target?.issuer &&
    previous?.clientId === target?.clientId
  );
}

export function oidcSecretBinding({ issuer, clientId }, secret) {
  return authenticationEnvironmentHash(
    JSON.stringify([issuer, clientId, secret]),
  );
}

export function requireInactiveOidcSwitch(previous, target) {
  if (previous && target && !sameOidcProvider(previous, target))
    throw Object.assign(new Error("Active OIDC provider differs"), {
      code: "ACTIVE_OIDC_PROVIDER",
    });
}

export function needsOidcSecret(previous, target, secret, binding) {
  requireInactiveOidcSwitch(previous, target);
  // A legacy secret without a binding can be attributed to its active provider.
  return Boolean(
    target &&
    (!secret ||
      (binding == null
        ? !sameOidcProvider(previous, target)
        : binding !== oidcSecretBinding(target, secret))),
  );
}

export function requireManagedOidcSecretSlot(store, contents) {
  const configured = /^OIDC_CLIENT_SECRET_FILE=(.*)$/m.exec(contents)?.[1];
  // Both managed units set this path, and renderer.env takes precedence.
  if (
    configured !== undefined &&
    configured !== oidcSecretSlot(store.environmentPath, store.gid).path
  )
    throw Object.assign(
      new Error(
        "Migrate OIDC_CLIENT_SECRET_FILE to the managed secret slot before setup",
      ),
      { code: "OIDC_SECRET_PATH_MIGRATION_REQUIRED" },
    );
}

// This host adapter, unlike the secret-free Core, handles a complete private
// EnvironmentFile. Preserve every unrelated line; never export or log it.
export function authenticationChangeReview(contents, input) {
  checkedEnvironment(contents);
  const review = validateServerSetupAuthenticationReview(input);
  const before = productionAuthenticationPlan(parseEnvironmentFile(contents));
  if (
    review.deployment.mode !== before.deploymentMode ||
    review.deployment.publicOrigin !== before.publicOrigin
  )
    throw new Error(
      "Authentication changes cannot change deployment or origin",
    );
  const values = serverSetupAuthenticationReviewEnvironment(review);
  const lines = contents
    .split("\n")
    .filter((line) => !authKeys.has(/^([A-Z][A-Z0-9_]*)=/.exec(line)?.[1]));
  while (lines.at(-1) === "") lines.pop();
  for (const [key, value] of values) {
    if (!authKeys.has(key)) continue;
    // The repository's strict unquoted EnvironmentFile format is not a shell.
    // Reject systemd quoting/escape syntax rather than display one value and
    // start services with another. Spaces in a plain display label are allowed.
    // The shared serializer has already checked the display label, where a
    // quote after the first character is text for every reader.
    if (key !== "OIDC_DISPLAY_NAME" && /["'\\]/.test(value))
      throw new Error(
        "Authentication review contains unsupported EnvironmentFile quoting",
      );
    lines.push(`${key}=${value}`);
  }
  const after = `${lines.join("\n")}\n`;
  checkedEnvironment(after);
  productionAuthenticationPlan(parseEnvironmentFile(after));
  return {
    envelope: Object.freeze({
      format: 1,
      baseSha256: authenticationEnvironmentHash(contents),
      candidateSha256: authenticationEnvironmentHash(after),
      review,
    }),
    after,
  };
}

export function serverSetupChangeReview(
  contents,
  input,
  preserveLegacyRendering = false,
) {
  const previous = importServerSetupReview(contents);
  const review = validateServerSetupReview(input, { previous });
  if (
    previous.deployment.authentication.deployment.mode !==
    review.deployment.authentication.deployment.mode
  )
    throw new Error(
      "Deployment migration between Cloudflare and Standalone is unsupported",
    );
  if (
    JSON.stringify(previous.deployment.ingress) !==
    JSON.stringify(review.deployment.ingress)
  )
    throw new Error(
      "Server setup changes require unchanged ingress; transactional network cutover is not implemented",
    );
  for (const key of ["databasePath", "storageRoot", "rendererImage"])
    if (previous.runtime[key] !== review.runtime[key])
      throw new Error(
        "Existing setup cannot move storage/database or switch managed renderer images",
      );
  // The unit's TimeoutStopSec is 15min. Preserve a grace margin rather than
  // silently extending job timeouts beyond its existing graceful-stop budget.
  if (
    previous.runtime.limits.jobTimeoutSeconds > 840 ||
    review.runtime.limits.jobTimeoutSeconds > 840
  )
    throw new Error(
      "Review the worker stop budget before using job timeouts above 840 seconds",
    );
  const authentication = authenticationChangeReview(
    contents,
    review.deployment.authentication,
  );
  const values = serverRuntimeReviewEnvironment(review.runtime);
  const currentPolicy = operatorSettingValues(previous.operator, {
    preserveUnset: true,
  });
  const policyChanges = Object.fromEntries(
    Object.entries(review.operator ?? {}).filter(
      ([name, value]) => value !== currentPolicy[name],
    ),
  );
  for (const entry of operatorSettingsEnvironment(policyChanges))
    values.set(...entry);
  const previousPreflight = new Map(
    backupPreflightEnvironment({
      ...DEFAULT_BACKUP_PREFLIGHT,
      ...previous.backupPreflight,
    }),
  );
  for (const [key, value] of backupPreflightEnvironment(review.backupPreflight))
    if (previousPreflight.get(key) !== value) values.set(key, value);
  if (
    review.backupSchedule !== undefined &&
    review.backupSchedule !==
      (previous.backupSchedule ?? DEFAULT_BACKUP_SCHEDULE)
  )
    values.set(BACKUP_SCHEDULE_KEY, review.backupSchedule);
  if (review.idle) {
    const idleValues = serverIdleReviewEnvironment(review.idle, contents);
    if (
      serverIdleChanged(
        contents,
        [...idleValues].map(([key, value]) => `${key}=${value}`).join("\n"),
      )
    )
      for (const entry of idleValues) values.set(...entry);
  }
  const unchanged = sameServerSetupReview(previous, review);
  const lines = authentication.after
    .split("\n")
    .filter((line) => !values.has(/^([A-Z][A-Z0-9_]*)=/.exec(line)?.[1]));
  while (lines.at(-1) === "") lines.pop();
  for (const [key, value] of values)
    if (value !== null) lines.push(`${key}=${value}`);
  const after =
    unchanged && !preserveLegacyRendering ? contents : `${lines.join("\n")}\n`;
  importServerSetupReview(after);
  return {
    envelope: Object.freeze({
      format: 2,
      baseSha256: authenticationEnvironmentHash(contents),
      candidateSha256: authenticationEnvironmentHash(after),
      review,
    }),
    after,
    unchanged,
  };
}

function checkedEnvironment(contents) {
  if (
    typeof contents !== "string" ||
    Buffer.byteLength(contents) < 1 ||
    Buffer.byteLength(contents) > 128 * 1024
  )
    throw new Error("Invalid authentication EnvironmentFile size");
  parseEnvironmentFile(contents); // validates even excluded/secret-bearing lines
}
function ownerPreparationUnits(journal) {
  return journal.secretBefore !== journal.secretAfter &&
    productionAuthenticationPlan(parseEnvironmentFile(journal.before))
      .oidcEnabled
    ? authenticationUnits
    : [];
}

const ownerConsumerUnits = authenticationUnits.flatMap((unit) => [
  unit.replace(/\.service$/, ".socket"),
  unit,
]);
const ownerPersistentEnablement = ["enabled", "disabled", "static", "masked"];
const ownerRuntimeEnablement = ["enabled-runtime", "masked-runtime"];
const ownerEnablement = [
  ...ownerPersistentEnablement,
  ...ownerRuntimeEnablement,
];
const bootIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

async function readBootId() {
  const bootId = (
    await readFile("/proc/sys/kernel/random/boot_id", "utf8")
  ).trim();
  if (!bootIdPattern.test(bootId)) throw new Error("Invalid boot identity");
  return bootId;
}

function checkedOwnerConsumerStates(states, units) {
  if (
    !states ||
    typeof states !== "object" ||
    Array.isArray(states) ||
    Object.entries(states).some(
      ([unit, state]) =>
        !ownerConsumerUnits.includes(unit) ||
        !units.includes(unit.replace(/\.socket$/, ".service")) ||
        !state ||
        Object.keys(state).sort().join(",") !== "active,enabled" ||
        typeof state.active !== "boolean" ||
        !ownerEnablement.includes(state.enabled),
    ) ||
    units.some((unit) => !Object.hasOwn(states, unit))
  )
    throw new Error("Invalid Owner consumer recovery state");
}

// An existing settings change does not need to publish unit files or change
// boot links unless it switches the way services start. Timeout-only changes
// still restart the consumers chosen by serverSetupChangeUnits.
function sameActivation(before, after) {
  const old = importServerIdleReview(before);
  const next = importServerIdleReview(after);
  return (
    old.runtimeMode === next.runtimeMode &&
    old.httpEnabled === next.httpEnabled &&
    old.workerEnabled === next.workerEnabled
  );
}

export const setupSockets = Object.freeze([
  ...[
    ...serverSetupUnits,
    ...serverSetupManagerUnits,
    "latex-renderer-admin-web.service",
  ].map((unit) => unit.replace(/\.service$/, ".socket")),
  "latex-renderer-status.socket",
  "latex-renderer-backup-control.socket",
  "latex-renderer-output-quota.socket",
]);

function scopedHost(host, journal, units) {
  if (
    journal.format !== 2 ||
    !host.existingActivation ||
    !sameActivation(journal.before, journal.after)
  )
    return host;
  const activation = host.existingActivation(units, journal.before);
  return {
    ...host,
    ...activation,
    activateEngine: undefined,
    finishServices: undefined,
    verifyActivation: undefined,
  };
}

function verifySockets(host, expected) {
  if (!expected?.length) return;
  const open = host.openSockets();
  if (!expected.every((socket) => open.includes(socket)))
    throw new Error("A previously open activation socket is unavailable");
}

function checkedJournal(value) {
  if (value?.format === 5) return checkRelayJournal(value);
  if (value?.format === 4) {
    for (const contents of [value.before, value.after]) {
      checkedEnvironment(contents);
      productionAuthenticationPlan(parseEnvironmentFile(contents));
    }
    return checkTicketJournal(value);
  }
  const hasBinding =
    value?.format === 3 &&
    (Object.hasOwn(value, "secretBindingBefore") ||
      Object.hasOwn(value, "secretBindingAfter"));
  const ownerKeys = [
    "after",
    "before",
    "format",
    "phase",
    "secretAfter",
    "secretBefore",
  ];
  if (value?.format === 3 && Object.hasOwn(value, "consumerStates")) {
    ownerKeys.push("consumerStates");
    if (Object.hasOwn(value, "bootId")) ownerKeys.push("bootId");
  }
  if (hasBinding) ownerKeys.push("secretBindingBefore", "secretBindingAfter");
  if (
    !value ||
    Object.keys(value).sort().join(",") !==
      (value.format === 3
        ? ownerKeys.sort().join(",")
        : value.format === 2 && Object.hasOwn(value, "openSockets")
          ? "after,before,format,openSockets,phase"
          : "after,before,format,phase") ||
    ![1, 2, 3].includes(value.format) ||
    !["pending", "committed", "restoring-activation"].includes(value.phase)
  )
    throw new Error("Invalid authentication recovery journal");
  for (const text of [value.before, value.after]) {
    checkedEnvironment(text);
    productionAuthenticationPlan(parseEnvironmentFile(text));
  }
  if (value.format === 3) {
    if (
      value.before !== value.after ||
      (Object.hasOwn(value, "bootId") &&
        (typeof value.bootId !== "string" ||
          !bootIdPattern.test(value.bootId))) ||
      !(
        value.secretBefore === null ||
        (typeof value.secretBefore === "string" &&
          Buffer.byteLength(value.secretBefore) <= 16 * 1024)
      )
    )
      throw new Error("Invalid Owner preparation journal");
    validateServerOidcClientSecret(value.secretAfter);
    if (hasBinding) {
      checkedOidcSecretBinding(value.secretBindingBefore);
      if (checkedOidcSecretBinding(value.secretBindingAfter) === null)
        throw new Error("Invalid staged OIDC secret binding");
    }
    if (Object.hasOwn(value, "consumerStates"))
      checkedOwnerConsumerStates(
        value.consumerStates,
        ownerPreparationUnits(value),
      );
  }
  if (value.format === 2) {
    if (
      Object.hasOwn(value, "openSockets") &&
      (!Array.isArray(value.openSockets) ||
        value.openSockets.length > setupSockets.length ||
        value.openSockets.some((socket) => !setupSockets.includes(socket)) ||
        !sameActivation(value.before, value.after))
    )
      throw new Error("Invalid server setup socket snapshot");
    const before = importServerSetupReview(value.before);
    const after = importServerSetupReview(value.after);
    const operator = { ...after.operator };
    // Environment snapshots omit removed keys. Replay the explicit reset so
    // the partial review does not inherit the setting from the old file.
    for (const [name, field] of Object.entries(OPERATOR_SETTINGS))
      if (
        (field.default === null || field.allowUnset) &&
        Object.hasOwn(before.operator ?? {}, name) &&
        !Object.hasOwn(operator, name)
      )
        operator[name] = null;
    const replay = serverSetupChangeReview(
      value.before,
      { ...after, operator },
      true,
    );
    if (replay.after !== value.after)
      throw new Error("Invalid server setup recovery journal");
  }
  return value;
}

function checkedOidcSecretBinding(value) {
  if (
    value !== null &&
    (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))
  )
    throw new Error("Invalid OIDC secret provider binding");
  return value;
}

// Paths/ownership are injectable only through the module for disposable tests.
// The privileged entry point uses fixed paths and exposes no arbitrary units,
// executables, secret operations, DB writes, or filesystem roots.
export class AuthenticationChangeStore {
  constructor(environmentPath, root, uid = 0, gid = 0) {
    this.environmentPath = resolve(environmentPath);
    this.root = resolve(root);
    this.uid = uid;
    this.gid = gid;
  }
  async initialize() {
    for (const path of [dirname(this.environmentPath), dirname(this.root)]) {
      const info = await lstat(path);
      if (
        !info.isDirectory() ||
        info.uid !== this.uid ||
        info.mode & 0o022 ||
        (await realpath(path)) !== path
      )
        throw new Error("Unsafe authentication configuration directory");
    }
    await mkdir(this.root, { mode: 0o700 }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
    const info = await lstat(this.root);
    if (
      !info.isDirectory() ||
      info.uid !== this.uid ||
      (info.mode & 0o7777) !== 0o700 ||
      (await realpath(this.root)) !== this.root
    )
      throw new Error("Unsafe authentication recovery directory");
    await this.sync(dirname(this.root));
    // Temporary paths have no authority until the durable rename. A prior
    // process may have died before it; only these two validated files are removed.
    for (const path of [
      join(this.root, ".journal.tmp"),
      join(dirname(this.environmentPath), ".authentication-env.tmp"),
    ]) {
      try {
        // SIGKILL can precede chown/chmod/write. An empty root-created regular
        // temp is disposable; a link or broadly writable file is not.
        const info = await lstat(path);
        if (
          !info.isFile() ||
          info.uid !== this.uid ||
          info.nlink !== 1 ||
          info.mode & 0o7027 ||
          info.size > 1024 * 1024 ||
          ![this.uid, this.gid].includes(info.gid)
        )
          throw new Error("Unsafe authentication temporary file");
        await unlink(path);
        await this.sync(dirname(path));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  }
  async read(path, mode, gid, maximum = 128 * 1024, minimum = 1) {
    const file = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await file.stat();
      if (
        !info.isFile() ||
        info.uid !== this.uid ||
        info.gid !== gid ||
        (info.mode & 0o7777) !== mode ||
        info.nlink !== 1 ||
        info.size < minimum ||
        info.size > maximum
      )
        throw new Error("Unsafe authentication configuration file");
      const bytes = Buffer.alloc(maximum + 1);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await file.read(
          bytes,
          length,
          bytes.length - length,
          null,
        );
        if (!bytesRead) break;
        length += bytesRead;
      }
      const after = await file.stat();
      if (
        length !== info.size ||
        length > maximum ||
        [
          "dev",
          "ino",
          "nlink",
          "uid",
          "gid",
          "mode",
          "size",
          "mtimeMs",
          "ctimeMs",
        ].some((key) => info[key] !== after[key])
      )
        throw new Error("Authentication configuration changed while reading");
      return bytes.subarray(0, length).toString("utf8");
    } finally {
      await file.close();
    }
  }
  async oidcSecret() {
    return new ServerInstallStore(this.root, {}, this.uid).read(
      oidcSecretSlot(this.environmentPath, this.gid),
    );
  }
  async replaceOidcSecret(value) {
    return new ServerInstallStore(this.root, {}, this.uid).write(
      oidcSecretSlot(this.environmentPath, this.gid),
      value,
    );
  }
  oidcSecretBindingSlot() {
    return {
      path: join(
        dirname(this.environmentPath),
        "secrets/oidc-client-secret-binding",
      ),
      mode: 0o600,
      maximum: 64,
      gid: this.uid,
    };
  }
  async oidcSecretBinding() {
    return checkedOidcSecretBinding(
      await new ServerInstallStore(this.root, {}, this.uid).read(
        this.oidcSecretBindingSlot(),
      ),
    );
  }
  async replaceOidcSecretBinding(value) {
    return new ServerInstallStore(this.root, {}, this.uid).write(
      this.oidcSecretBindingSlot(),
      checkedOidcSecretBinding(value),
    );
  }
  async environment() {
    const contents = await this.read(this.environmentPath, 0o640, this.gid);
    checkedEnvironment(contents);
    return contents;
  }
  async journal() {
    try {
      const info = await lstat(this.root);
      if (
        !info.isDirectory() ||
        info.uid !== this.uid ||
        (info.mode & 0o7777) !== 0o700 ||
        (await realpath(this.root)) !== this.root
      )
        throw new Error("Unsafe authentication recovery directory");
      return checkedJournal(
        JSON.parse(
          await this.read(
            join(this.root, "journal.json"),
            0o600,
            this.uid,
            1024 * 1024,
          ),
        ),
      );
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }
  async sync(path) {
    const directory = await open(
      path,
      constants.O_RDONLY | constants.O_DIRECTORY,
    );
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }
  async atomic(path, temporary, contents, mode, gid) {
    const file = await open(
      temporary,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      mode,
    );
    try {
      await file.chown(this.uid, gid);
      await file.chmod(mode);
      await file.writeFile(contents);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
    await this.sync(dirname(path));
  }
  async saveJournal(value) {
    checkedJournal(value);
    await this.atomic(
      join(this.root, "journal.json"),
      join(this.root, ".journal.tmp"),
      JSON.stringify(value),
      0o600,
      this.uid,
    );
  }
  async replaceEnvironment(contents) {
    checkedEnvironment(contents);
    await this.atomic(
      this.environmentPath,
      join(dirname(this.environmentPath), ".authentication-env.tmp"),
      contents,
      0o640,
      this.gid,
    );
  }
  async clear() {
    await unlink(join(this.root, "journal.json"));
    await this.sync(this.root);
  }
}

async function stopConsumers(host, units = authenticationUnits) {
  const gateway = "latex-renderer-standalone-gateway.service";
  for (const unit of [
    ...units.filter((unit) => unit === gateway),
    ...units.filter(
      (unit) => unit !== gateway && !serverSetupManagerUnits.includes(unit),
    ),
    ...units.filter((unit) => serverSetupManagerUnits.includes(unit)),
  ])
    await host.run("stop", unit);
  for (const unit of units)
    if (await host.active(unit))
      throw new Error("Authentication consumers did not stop");
}
async function startConsumers(
  host,
  contents,
  units = authenticationUnits,
  bootPrepared = false,
) {
  if (!bootPrepared) await host.prepareServices?.(units, contents);
  await host.activateEngine?.(units, contents);
  // Attempt every consumer; one failed service must not hide the others.
  let failed = false;
  for (const unit of units) {
    try {
      await host.run("start", unit);
    } catch {
      failed = true;
    }
  }
  if (failed) throw new Error("Authentication consumers did not start");
  for (const unit of units)
    if (!(await host.active(unit)))
      throw new Error("Authentication consumer is not active");
  await host.finishServices?.(units, contents);
  await host.health(contents);
  if (bootPrepared) {
    for (const unit of units)
      if (!(await (host.operational ?? host.active)(unit)))
        throw new Error("Restored authentication consumer is not operational");
    await host.verifyActivation?.(units, contents);
  }
}

const activationPhase = "restoring-activation";

async function ownerConsumerStates(host, units) {
  const states = {};
  for (const unit of ownerConsumerUnits)
    if (units.includes(unit.replace(/\.socket$/, ".service"))) {
      const state = await host.ownerUnitStatus(unit);
      if (state)
        states[unit] = { active: state.active, enabled: state.enabled };
    }
  checkedOwnerConsumerStates(states, units);
  return states;
}

async function restoreOwnerConsumers(host, states, contents, rebooted = false) {
  // Start/stop the exact native units. The logical start adapter can change
  // boot links and can replace a running service with a socket-only listener.
  for (const active of [false, true])
    for (const unit of ownerConsumerUnits) {
      if (states[unit]?.active !== active) continue;
      await host.runOwnerUnit(active ? "start" : "stop", unit);
    }
  const healthy = [];
  for (const [unit, expected] of Object.entries(states)) {
    const current = await host.ownerUnitStatus(unit);
    const listeningSocket =
      unit.endsWith(".service") &&
      states[unit.replace(/\.service$/, ".socket")]?.active;
    // /run unit links expire on reboot. A runtime mask can hide permanent
    // enablement, while runtime enablement cannot hide a permanent mask.
    const expiredEnablement =
      rebooted &&
      ownerRuntimeEnablement.includes(expected.enabled) &&
      ownerPersistentEnablement.includes(current?.enabled) &&
      (current.enabled !== "masked" || expected.enabled === "masked-runtime");
    if (
      !current ||
      (current.enabled !== expected.enabled && !expiredEnablement) ||
      (listeningSocket && current.failed) ||
      (!listeningSocket && current.active !== expected.active)
    )
      throw new Error("Owner consumer state was not restored");
    // An idle backend needs no probe. If traffic has already activated it,
    // check readiness just as for a service that was running before rotation.
    if (unit.endsWith(".service") && current.active) healthy.push(unit);
  }
  await host.ownerHealth?.(contents, healthy);
}

async function queueRestoredActivation(store, host, journal, units) {
  if (journal.format !== 3)
    await host.prepareServices?.(units, journal.before, true);
  if (journal.phase !== activationPhase || journal.openSockets)
    await store.saveJournal({ ...journal, phase: activationPhase });
  await host.queueRecoveryActivation();
}

export async function recoverAuthenticationChange(
  store,
  host,
  beforeStart = false,
  activationOnly = false,
) {
  await store.initialize();
  const journal = await store.journal();
  if (!journal || (activationOnly && journal.phase !== activationPhase))
    return false;
  if (journal.format === 5)
    return recoverRelayChange(store, host, journal, beforeStart);
  if (journal.format === 4)
    return recoverTicketChange(store, host, journal, beforeStart);
  const restoring = journal.phase === activationPhase;
  if (journal.format === 3) {
    const secret = await store.oidcSecret();
    const hasBinding = Object.hasOwn(journal, "secretBindingAfter");
    const binding = hasBinding ? await store.oidcSecretBinding() : null;
    if (
      (await store.environment()) !== journal.before ||
      (secret !== journal.secretBefore && secret !== journal.secretAfter) ||
      (journal.phase === "committed" && secret !== journal.secretAfter) ||
      (restoring && secret !== journal.secretBefore) ||
      (hasBinding &&
        ((binding !== journal.secretBindingBefore &&
          binding !== journal.secretBindingAfter) ||
          (journal.phase === "committed" &&
            binding !== journal.secretBindingAfter) ||
          (restoring && binding !== journal.secretBindingBefore)))
    )
      throw new Error("Owner preparation changed outside the transaction");
    if (journal.phase !== "committed") {
      const units = ownerPreparationUnits(journal);
      if (!restoring) {
        if (beforeStart) {
          for (const unit of units)
            if (await host.active(unit))
              throw new Error(
                "Boot preparation recovery requires stopped consumers",
              );
        } else await stopConsumers(host, units);
        if (secret !== journal.secretBefore)
          await store.replaceOidcSecret(journal.secretBefore);
        if (hasBinding && binding !== journal.secretBindingBefore)
          await store.replaceOidcSecretBinding(journal.secretBindingBefore);
      }
      if (units.length) {
        if (beforeStart) {
          await queueRestoredActivation(store, host, journal, units);
          return true;
        }
        if (journal.consumerStates)
          await restoreOwnerConsumers(
            host,
            journal.consumerStates,
            journal.before,
            journal.bootId !== undefined &&
              journal.bootId !== (await readBootId()),
          );
        else await startConsumers(host, journal.before, units, restoring);
      }
    }
    await store.clear();
    return true;
  }
  const units =
    journal.format === 2
      ? serverSetupChangeUnits(journal.before, journal.after)
      : authenticationUnits;
  host = scopedHost(host, journal, units);
  const current = await store.environment();
  if (
    (current !== journal.before && current !== journal.after) ||
    (restoring && current !== journal.before)
  )
    throw new Error(
      "AUTHENTICATION_REVIEW_REQUIRED: configuration changed outside the transaction",
    );
  using refresh = host.refreshTimers;
  refresh?.pause(units, Boolean(host.openSockets));
  if (journal.phase === "committed") {
    if (current !== journal.after)
      throw new Error(
        "AUTHENTICATION_REVIEW_REQUIRED: committed configuration mismatch",
      );
    if (!beforeStart) verifySockets(host, journal.openSockets);
    refresh?.resume();
    await store.clear();
    return true;
  }
  // Sockets ordered After the recovery guard cannot listen until it exits.
  // Carry the original snapshot through to the separate activation process.
  const live = host.openSockets?.();
  if (live)
    journal.openSockets = [
      ...new Set([...(journal.openSockets ?? []), ...live]),
    ];
  if (!restoring || beforeStart) {
    if (beforeStart) {
      for (const unit of units)
        if (await host.active(unit))
          throw new Error(
            "Boot authentication recovery requires stopped consumers",
          );
    } else await stopConsumers(host, units);
  }
  if (!restoring) {
    await store.replaceEnvironment(journal.before);
    if (
      journal.format === 2 &&
      backupScheduleChanged(journal.before, journal.after)
    )
      await host.prepareBackupSchedule(journal.before);
  }
  // Do NOT restore a DB backup: retired cookies must remain permanently revoked.
  if (beforeStart) {
    await queueRestoredActivation(store, host, journal, units);
    verifySockets(host, live);
    return true;
  }
  await startConsumers(host, journal.before, units, restoring);
  host.restoreWorkerSocket?.(journal.openSockets);
  verifySockets(host, journal.openSockets);
  refresh?.resume();
  await store.clear();
  return true;
}

// Owner credentials are committed by the local provisioner. Recovery restores only the
// secret, its binding and service policy, since links and session revocations are audited
// database operations that must never be replayed or rolled back here.
export async function applyOwnerPreparation(store, host, plan, provision) {
  await store.initialize();
  if (await store.journal())
    throw new Error("Recover the previous transaction first");
  const hasBinding = plan.secretBindingAfter !== undefined;
  requireManagedOidcSecretSlot(store, plan.before);
  if (
    (await store.environment()) !== plan.before ||
    (await store.oidcSecret()) !== plan.secretBefore ||
    (hasBinding &&
      (await store.oidcSecretBinding()) !== plan.secretBindingBefore)
  )
    throw new Error("Owner preparation review is stale");
  if (
    plan.secretAfter === undefined ||
    (plan.secretAfter === plan.secretBefore &&
      (!hasBinding || plan.secretBindingAfter === plan.secretBindingBefore))
  ) {
    await provision();
    return;
  }
  const change = {
    format: 3,
    phase: "pending",
    before: plan.before,
    after: plan.before,
    secretBefore: plan.secretBefore,
    secretAfter: plan.secretAfter,
    ...(hasBinding
      ? {
          secretBindingBefore: plan.secretBindingBefore,
          secretBindingAfter: plan.secretBindingAfter,
        }
      : {}),
  };
  const units = ownerPreparationUnits(change);
  if (
    units.length &&
    !(await host.active("latex-renderer-authentication-recovery.service"))
  )
    throw new Error(
      "Activate the recovery service before rotating the OIDC secret",
    );
  const consumerStates = units.length
    ? await ownerConsumerStates(host, units)
    : {};
  const journal = checkedJournal({
    ...change,
    consumerStates,
    ...(Object.values(consumerStates).some((state) =>
      ownerRuntimeEnablement.includes(state.enabled),
    )
      ? { bootId: await readBootId() }
      : {}),
  });
  await store.saveJournal(journal);
  let provisioned = false;
  try {
    await stopConsumers(host, units);
    if (journal.secretAfter !== journal.secretBefore)
      await store.replaceOidcSecret(journal.secretAfter);
    if (
      hasBinding &&
      journal.secretBindingAfter !== journal.secretBindingBefore
    )
      await store.replaceOidcSecretBinding(journal.secretBindingAfter);
    if (units.length)
      await restoreOwnerConsumers(host, consumerStates, journal.before);
    provisioned = (await provision()) === "committed";
    await store.saveJournal({ ...journal, phase: "committed" });
  } catch (error) {
    try {
      await recoverAuthenticationChange(store, host);
    } catch (recoveryError) {
      if (provisioned)
        throw ownerPreparationFailure("committed", recoveryError);
      if (
        [
          "OWNER_PREPARATION_COMMITTED",
          "OWNER_PREPARATION_INDETERMINATE",
        ].includes(error.code)
      )
        throw error;
      throw recoveryError;
    }
    if (provisioned) throw ownerPreparationFailure("committed", error);
    throw error;
  }
  try {
    await store.clear();
  } catch (error) {
    if (provisioned) throw ownerPreparationFailure("committed", error);
    throw error;
  }
}

export function ownerPreparationFailure(outcome, cause) {
  return outcome === "committed"
    ? Object.assign(
        new Error("Owner preparation committed before the operation failed", {
          cause,
        }),
        {
          code: "OWNER_PREPARATION_COMMITTED",
        },
      )
    : Object.assign(
        new Error("Owner preparation could not be verified", { cause }),
        {
          code: "OWNER_PREPARATION_INDETERMINATE",
        },
      );
}

export async function applyAuthenticationChange(store, host, envelope) {
  return applyReviewedEnvironment(
    store,
    host,
    envelope,
    1,
    authenticationChangeReview,
    authenticationUnits,
  );
}

export async function applyServerSetupChange(store, host, envelope) {
  await applyReviewedEnvironment(
    store,
    host,
    envelope,
    2,
    serverSetupChangeReview,
    serverSetupChangeUnits,
  );
  return importServerSetupReview(await store.environment());
}

async function applyReviewedEnvironment(
  store,
  host,
  envelope,
  format,
  prepare,
  units,
) {
  if (await store.journal())
    throw new Error(
      "AUTHENTICATION_REVIEW_REQUIRED: recover the previous transaction first",
    );
  if (
    !envelope ||
    Object.keys(envelope).sort().join(",") !==
      "baseSha256,candidateSha256,format,review" ||
    envelope.format !== format ||
    !/^[a-f0-9]{64}$/.test(envelope.baseSha256) ||
    !/^[a-f0-9]{64}$/.test(envelope.candidateSha256)
  )
    throw new Error("Invalid reviewed authentication change");
  const before = await store.environment();
  const prepared = prepare(before, envelope.review);
  if (
    envelope.baseSha256 !== prepared.envelope.baseSha256 ||
    envelope.candidateSha256 !== prepared.envelope.candidateSha256
  )
    throw Object.assign(
      new Error(
        "Authentication review is stale or has been edited; review again",
      ),
      { code: "STALE_APPROVAL" },
    );
  const after = prepared.after;
  // Read OIDC through the deployment review so hosts with managed ingress
  // settings can apply changes; the authentication-only import rejects them.
  const oidcOf = (contents) =>
    importServerSetupDeploymentReview(contents).authentication.authentication
      .oidc;
  const previousOidc = oidcOf(before);
  const targetOidc = oidcOf(after);
  if (targetOidc) {
    requireManagedOidcSecretSlot(store, after);
    requireInactiveOidcSwitch(previousOidc, targetOidc);
    if (
      needsOidcSecret(
        previousOidc,
        targetOidc,
        await store.oidcSecret(),
        await store.oidcSecretBinding(),
      )
    )
      throw Object.assign(new Error("Stage the target OIDC secret first"), {
        code: "OIDC_SECRET_REQUIRED",
      });
  }
  if (format === 2 && prepared.unchanged)
    return productionAuthenticationPlan(parseEnvironmentFile(before));
  if (
    format === 2 &&
    importServerSetupReview(after).operator?.managerBuilder &&
    !importServerSetupReview(before).operator?.managerBuilder
  ) {
    const { preflightBuilder } = await import("./runtime-builder.mjs");
    await preflightBuilder();
  }
  await store.initialize();
  units = typeof units === "function" ? units(before, after) : units;
  const reschedule = format === 2 && backupScheduleChanged(before, after);
  await host.preflight(after, reschedule ? [...units, backupTimer] : units);
  for (const unit of units)
    if (!(await host.active(unit)))
      throw new Error(
        "Configuration changes require every selected existing consumer to be active",
      );
  await host.health(before);
  if ((await store.environment()) !== before)
    throw new Error("Authentication configuration changed during preflight");
  const journal = { format, phase: "pending", before, after };
  host = scopedHost(host, journal, units);
  if (host.openSockets) journal.openSockets = host.openSockets();
  await store.saveJournal(journal); // durable BEFORE stopping or publishing
  using refresh = host.refreshTimers;
  try {
    refresh?.pause(units, Boolean(host.openSockets));
  } catch (error) {
    // Nothing else has changed yet. Without the journal no recovery is needed.
    refresh?.resume();
    await store.clear();
    throw error;
  }
  try {
    await stopConsumers(host, units);
    if ((await store.environment()) !== before)
      throw new Error("Authentication configuration changed during cutover");
    await host.requireOwner(after);
    await store.replaceEnvironment(after);
    if (reschedule) await host.prepareBackupSchedule(after);
    await startConsumers(host, after, units);
    host.restoreWorkerSocket?.(journal.openSockets);
    if ((await store.environment()) !== after)
      throw new Error(
        "Authentication configuration changed during readiness checks",
      );
    verifySockets(host, journal.openSockets);
    await store.saveJournal({ ...journal, phase: "committed" });
  } catch {
    try {
      await recoverAuthenticationChange(store, host);
    } catch {
      throw new Error(
        "AUTHENTICATION_REVIEW_REQUIRED: recovery incomplete; private journal retained",
      );
    }
    throw new Error(
      "Authentication change failed; recovery completed; verify the active configuration; retired sessions remain revoked",
    );
  }
  refresh?.resume();
  // If cleanup fails after durable commit, recovery keeps the NEW configuration.
  await store.clear();
  return productionAuthenticationPlan(parseEnvironmentFile(after));
}
