import { requireInitialRuntimeInventory } from "./manager-demand.mjs";
import { selectInstallationHostname } from "./public-address-return-store.mjs";
import { installationDestinationObserver } from "./public-address-return-observer.mjs";
import { readSettingsInventory } from "./server-settings-inventory.mjs";
import {
  freshImageUpdatePolicy,
  initialImageUpdateEnvironment,
  installedImageUpdatePolicy,
} from "./image-update-policy.mjs";
import { isDeepStrictEqual, parseEnv } from "node:util";
import { operatorSettingsEnvironment } from "../../packages/server-setup-core/src/operator-settings.mjs";
import { readSetupRuntimeOverrides } from "./server-setup-state.mjs";
import { prepareRendererOutputIfChanged } from "./prepare-renderer-output.mjs";
import {
  controlService,
  httpServiceStatus,
  httpSocketUnit,
  prepareHttpActivation,
  refreshTimerGuard,
  resumeFailureReason,
  prepareIdleActivation,
  activateIdleEngine,
  finishIdleActivation,
  verifyIdleActivation,
} from "./http-services.mjs";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { parseCertificateChain } from "../../packages/server-setup-core/src/ingress-tls.mjs";
import {
  generateManagedIngressFiles,
  matchingIngressRecord,
  decodeIngressManagementRecord,
  disableIngressRecord,
} from "../../packages/server-setup-core/src/ingress-management.mjs";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import {
  chmod,
  chown,
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  open,
  rm,
  writeFile,
} from "node:fs/promises";
import { constants, lstatSync, realpathSync } from "node:fs";
import { readAuditDatabaseId } from "./audit-checkpoint.mjs";
import { authenticationOwnerBinding } from "./authentication-owner-readiness.mjs";
import { databaseIdentity } from "./oidc-confirmation.mjs";
import { dirname, resolve } from "node:path";
import { auditSetupChange, auditSetupRecovery } from "./server-setup-audit.mjs";
import { runServerSetupChild } from "./server-setup-child.mjs";
import {
  validateServerSetupReview,
  validateServerInitialInput,
  validateServerIngressInput,
  validateServerIngressTls,
  serverSetupReviewEnvironment,
  serverSetupDeploymentReviewEnvironment,
  initialServerSetupDefaults,
  sameServerSetupReview,
  serverIdleChanged,
  serverIdleReviewEnvironment,
  INGRESS_PROFILE_KEYS,
  SERVER_INGRESS_TLS_PATHS,
  checkServerSetupOidc,
  importServerSetupReview,
} from "../../packages/server-setup-core/src/index.mjs";
import {
  installationSetupUnits,
  setupRuntimeUnits as runtimeUnits,
  setupMaintenanceUnits as maintenanceUnits,
  setupManagerUnits as managers,
  setupIngressUnit as ingressUnit,
} from "./server-setup-units.mjs";
import { ServerSetupSecrets } from "./server-setup-secrets.mjs";
import {
  assertServerSetupSockets,
  ingressListenerChanged,
} from "./server-setup-network.mjs";

import {
  inspectInstallation,
  installationSnapshotDigest,
  applyInstallation,
  recoverInstallation,
  installationReadyForConsumerStart,
  installationUnitActive,
} from "./server-install-transaction.mjs";
import {
  acquireMutationLock,
  HOST_MUTATION_DIRECTORY,
  openHostMutationLockForPath,
  readMutationIdentity,
  sameInode,
} from "./mutation-lock.mjs";
import { queueSetupRecoveryActivation } from "./setup-recovery-activation.mjs";
import { prepareBackupSchedule } from "./backup-schedule.mjs";
import { backupScheduleChanged } from "../../packages/server-setup-core/src/backup-schedule.mjs";
import { withScopedContainerEngine } from "./on-demand-engine.mjs";
import {
  runSetupRecoveryCommand,
  setupRuntimeEnvironment,
  setupRuntimeRecoveryArgs,
} from "./setup-runtime-recovery.mjs";
import { runtimeEnvironment, runtimeMode } from "./runtime-mode.mjs";
import {
  prepareApplicationDatabase,
  applicationDatabaseIdentity,
} from "./application-database-file.mjs";
import {
  verifyIngressInterface,
  verifyProductionIngressTls,
  verifyStagedIngressTrust,
  checkIngressHttpsHealth,
} from "./server-ingress.mjs";
import {
  authenticationChangeStatus,
  checkAuthenticationHealth,
  requireAuthenticationOwner,
  requireServerSetupRecoveryOrdering,
} from "./configure-authentication.mjs";
import {
  installationStore,
  installationJournalRoot,
} from "./server-install-files.mjs";
import { readSetupDatabase } from "./server-setup-state.mjs";
import {
  lanConfiguration as installationLanConfiguration,
  lanStateRoot,
  validateInstallationLanFiles,
} from "./ingress-lan-configuration.mjs";
import {
  productionAuthenticationPlan,
  parseEnvironmentFile,
} from "../../packages/server-setup-core/src/index.mjs";

export {
  ordinarySetupHost as createInitialServerSetupHost,
  requireInitialRuntimeInventory,
  restoreRuntimeInventory,
  validateInstallationLanFiles,
};

const databasePath = "/var/lib/latex-renderer/renderer.sqlite3";
const journalRoot = installationJournalRoot;
const secretRoot = "/etc/latex-renderer/secrets";
const lanUnit = "latex-renderer-lan-https.service";
const lanTimer = "latex-renderer-lan-renew.timer";
const lanRenew = "latex-renderer-lan-renew.service";
const lanConfigPath = "/etc/latex-renderer/lan-https-client.json";
const nginxPath = "/etc/latex-renderer/ingress-nginx.conf";
const childEnvironment = {
  PATH: "/usr/local/bin:/usr/bin:/bin",
  LANG: "C.UTF-8",
};

/** Private replacement EnvironmentFile, not a public configuration review.
 * HTTPS-only changes preserve operator settings, comments and rotated key IDs.
 * Public/profile parsers intentionally continue to omit unrelated/secret keys. */
function installationCredentialChanges(before, after) {
  const certificateChanged = () => {
    if (before.certificate == null || after.certificate == null)
      return before.certificate !== after.certificate;
    try {
      return (
        JSON.stringify(
          parseCertificateChain(before.certificate).map(
            (cert) => cert.fingerprint256,
          ),
        ) !==
        JSON.stringify(
          parseCertificateChain(after.certificate).map(
            (cert) => cert.fingerprint256,
          ),
        )
      );
    } catch {
      return true;
    }
  };
  const privateKeyChanged = () => {
    if (before.privateKey == null || after.privateKey == null)
      return before.privateKey !== after.privateKey;
    try {
      return !createPublicKey(createPrivateKey(before.privateKey)).equals(
        createPublicKey(createPrivateKey(after.privateKey)),
      );
    } catch {
      return true;
    }
  };
  return [
    ...(certificateChanged() ? ["certificate"] : []),
    ...(privateKeyChanged() ? ["privateKey"] : []),
    ...(before.lanInvitation !== after.lanInvitation ? ["lanInvitation"] : []),
  ];
}

export function createIngressSetupWizard(inspect, applyConfirmed) {
  return {
    async preview(candidate, credentials) {
      const reviewed = await inspect(candidate, credentials);
      const {
        current,
        overrides,
        unchanged,
        units,
        credentialChanges,
        generatedConfigChanges,
      } = reviewed;
      return {
        reviewed,
        wizard: {
          current,
          settings: { overrides },
          unchanged,
          units,
          credentialChanges,
          generatedConfigChanges,
        },
      };
    },
    apply: ({ reviewed }, credentials) =>
      applyConfirmed(reviewed.envelope.candidate, credentials, (actual) => {
        if (
          actual.envelope.baseSha256 !== reviewed.envelope.baseSha256 ||
          actual.pendingId !== reviewed.pendingId ||
          JSON.stringify(actual.overrides) !==
            JSON.stringify(reviewed.overrides)
        )
          throw Object.assign(
            new Error("Ingress settings changed after review"),
            {
              code: "SETTINGS_CHANGED",
            },
          );
      }),
  };
}

export function installationGeneratedConfigChanges(before, after) {
  return ["nginx", "lanConfig"].filter((slot) => before[slot] !== after[slot]);
}

export function installationIngressNeedsRepair(before, after) {
  return (
    installationGeneratedConfigChanges(before, after).length > 0 ||
    installationCredentialChanges(before, after).some(
      (slot) =>
        slot === "certificate" ||
        slot === "privateKey" ||
        slot === "lanInvitation",
    )
  );
}

export function installationSettingsUnchanged(before, after) {
  return (
    sameServerSetupReview(
      importServerSetupReview(before.environment),
      importServerSetupReview(after.environment),
      { snapshots: true },
    ) &&
    installationCredentialChanges(before, after).length === 0 &&
    installationGeneratedConfigChanges(before, after).length === 0
  );
}

export function serverSetupEnvironmentFile(
  kind,
  contents,
  review,
  workerUid,
  pendingEnvironment,
) {
  if (!["initial", "ingress"].includes(kind))
    throw new Error("Invalid setup environment mode");
  const previous =
    kind === "ingress" ? importServerSetupReview(contents) : undefined;
  const env = serverSetupReviewEnvironment(review, { previous });
  if (review.idle) serverIdleReviewEnvironment(review.idle, contents);
  if (kind === "initial") {
    for (const [key, value] of Object.entries({
      CLIENT_DIST_ROOT: "/opt/latex-renderer/current/client-dist",
      API_KEY_PEPPER_ID: "v1",
      TICKET_SIGNING_KID: "v1",
      TICKET_SIGNING_KEY_DIR: "/etc/latex-renderer/ticket-keys",
      DOCKER_HOST: `unix:///run/user/${workerUid}/docker.sock`,
      RENDERER_CONTAINER_UID: "10000",
      RENDERER_CONTAINER_GID: "10000",
      RENDERER_SECCOMP_PROFILE: "/etc/latex-renderer/seccomp.json",
      ADMIN_API_WRITE_ENABLED: "true",
      ADMIN_API_ENABLED: "true",
      ADMIN_UI_ENABLED: "true",
    }))
      if (!env.has(key)) env.set(key, value);
    const imagePolicy =
      pendingEnvironment === undefined
        ? freshImageUpdatePolicy
        : installedImageUpdatePolicy(parseEnv(pendingEnvironment));
    if (imagePolicy)
      for (const [key, value] of Object.entries(
        initialImageUpdateEnvironment(imagePolicy),
      ))
        env.set(key, value);
  }
  if (previous) {
    const previousPolicy = new Map(
      operatorSettingsEnvironment(previous.operator),
    );
    for (const [key, value] of operatorSettingsEnvironment(review.operator)) {
      if (previousPolicy.get(key) === value) env.delete(key);
      else env.set(key, value);
    }
  }
  const lines = (kind === "ingress" ? contents.split("\n") : []).filter(
    (line) => {
      const key = /^([A-Z][A-Z0-9_]*)=/.exec(line)?.[1];
      // A legacy AUTH_MODE is replaced by the reviewed multi-method fields,
      // not retained alongside the mutually exclusive AUTH_BACKEND syntax.
      return !(
        env.has(key) ||
        INGRESS_PROFILE_KEYS.includes(key) ||
        (key === "AUTH_MODE" && env.has("AUTH_BACKEND"))
      );
    },
  );
  while (lines.at(-1) === "") lines.pop();
  for (const [key, value] of env)
    if (value !== null) lines.push(`${key}=${value}`);
  const result = `${lines.join("\n")}\n`;
  importServerSetupReview(result);
  if (kind === "ingress" && backupScheduleChanged(contents, result))
    throw new Error(
      "Backup schedule changes require initial or existing setup",
    );
  return result;
}
function command(path, args, timeout = 60_000, env = childEnvironment) {
  return runSetupRecoveryCommand(path, args, {
    encoding: "utf8",
    timeout,
    maxBuffer: 64 * 1024,
    env,
    stdio: ["ignore", "pipe", "ignore"],
  });
}
const systemctl = (...args) =>
  command(
    "/usr/bin/systemctl",
    args,
    args[0] === "stop" && args[1] === "latex-renderer-worker.service"
      ? 16 * 60_000
      : 60_000,
  );
const serviceCgroup = (unit) =>
  systemctl("show", "--property=ControlGroup", "--value", unit).trim();
export async function prepareServerSetupDirectory(path, gid, mode, uid = 0) {
  // Only application-owned fixed directories, never OS/account/Docker setup.
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    ![uid, gid].every((value) => Number.isSafeInteger(value) && value >= 0) ||
    !Number.isSafeInteger(mode) ||
    mode < 0 ||
    mode > 0o7777 ||
    mode & 0o022 ||
    (await realpath(dirname(path))) !== dirname(path)
  )
    throw new Error("Prepared application directory identity is unsafe");
  let created = false;
  await mkdir(path, { mode })
    .then(() => {
      created = true;
    })
    .catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
  if (created) {
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      await handle.chown(uid, gid);
      await handle.chmod(mode);
    } finally {
      await handle.close();
    }
  }
  const info = await lstat(path);
  if (
    !info.isDirectory() ||
    info.uid !== uid ||
    info.mode & 0o022 ||
    (await realpath(path)) !== path
  )
    throw new Error("Prepared application directory is unsafe");
  // Existing directories are never repaired. A newly created directory may
  // acquire the application's read-only group before any credential is placed.
  if (info.gid !== gid || (info.mode & 0o7777) !== mode)
    throw new Error(
      "Prepare application directory ownership and permissions first",
    );
}
export const supportsRecoveryRoot = true;
export async function controlledServerSetupRelease(recoveryRoot) {
  const selected = dirname(dirname(import.meta.dirname));
  const release =
    recoveryRoot ??
    (selected.startsWith("/opt/latex-renderer/releases/")
      ? selected
      : await realpath("/opt/latex-renderer/current"));
  if (
    !/^\/opt\/latex-renderer\/releases\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(
      release,
    )
  )
    throw new Error("Verified prepared release required");
  for (const suffix of [
    "deploy/scripts/server-setup-owner.mjs",
    "deploy/scripts/server-setup-provision-owner.mjs",
    "deploy/scripts/is-main-module.mjs",
    "packages/auth/src/password-kdf.mjs",
    "packages/database/dist/index.js",
    "packages/auth/dist/bootstrap-owner.js",
  ]) {
    const path = `${release}/${suffix}`,
      file = await lstat(path);
    if (!file.isFile() || file.uid !== 0 || file.mode & 0o022)
      throw new Error("Root-controlled built application required");
    for (let parent = dirname(path); parent !== "/"; parent = dirname(parent)) {
      const info = await lstat(parent);
      if (
        !info.isDirectory() ||
        info.uid !== 0 ||
        info.mode & 0o022 ||
        (await realpath(parent)) !== parent
      )
        throw new Error("Release parents are not root controlled");
    }
  }
  return release;
}
function account(name) {
  const value = Number(command("/usr/bin/id", ["-u", name], 5000).trim());
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new Error("Prepared non-root account required");
  return value;
}

// Use the host's prepared database, never a path supplied by a candidate.
// Ordinary activity can change the WAL and timestamps during confirmation.
function returnDatabaseIdentity(identity) {
  const [dev, ino, birth] = databaseIdentity(identity);
  const info = lstatSync(identity.databasePath, { bigint: true });
  if (
    !sameInode(info, { dev, ino }) ||
    info.gid !== BigInt(identity.gid) ||
    ![0o640n, 0o660n].includes(info.mode & 0o7777n)
  )
    throw new Error("Unsafe installation return database");
  return [dev, ino, birth, info.uid, info.gid, info.mode].map(String);
}

function returnOwnerEvidence(identity, before, after, ownerIdSha256) {
  const current = importServerSetupReview(before);
  const destination = importServerSetupReview(after);
  for (const review of [current, destination])
    if (
      review.runtime.databasePath !== identity.databasePath ||
      review.deployment.ingress?.mode !== "standalone" ||
      review.deployment.ingress.tlsProvider !== "custom"
    )
      throw new Error("Invalid installation return deployment");
  const source = productionAuthenticationPlan(parseEnvironmentFile(before));
  const target = productionAuthenticationPlan(parseEnvironmentFile(after));
  if (
    source.publicOrigin === target.publicOrigin ||
    !isDeepStrictEqual(
      { ...source, publicOrigin: target.publicOrigin },
      target,
    ) ||
    !isDeepStrictEqual(
      current.deployment.authentication.authentication,
      destination.deployment.authentication.authentication,
    )
  )
    throw new Error("Installation return authentication policy changed");

  const file = returnDatabaseIdentity(identity);
  const evidence = readSetupDatabase(identity.databasePath, (db) => {
    db.exec("BEGIN");
    const databaseId = readAuditDatabaseId(db);
    const owners = authenticationOwnerBinding(db, source, ownerIdSha256);
    if (owners !== authenticationOwnerBinding(db, target, ownerIdSha256))
      throw new Error("Installation return owner changed");
    return installationSnapshotDigest({ file, databaseId, owners });
  });
  if (!isDeepStrictEqual(file, returnDatabaseIdentity(identity)))
    throw new Error("Installation return database changed");
  return evidence;
}

// This adapter is scoped to one acquired lock. No pre-journal owner proof
// is needed for initial setup or when resuming a durable transaction.
export function lockedInstallationHost(adapter, store, lock, identity) {
  async function assertReturnLock(setup) {
    if (adapter.kind !== "ingress" || setup !== store)
      throw new Error("Invalid installation return adapter");
    const handle = await openHostMutationLockForPath(
      HOST_MUTATION_DIRECTORY,
      0,
    );
    try {
      const held = await readMutationIdentity("self", lock.fd);
      if (!held || !sameInode(held, await handle.stat({ bigint: true })))
        throw new Error("Missing exclusive installation lock");
    } finally {
      await handle.close();
    }
  }
  const host = { ...adapter, assertReturnLock };
  if (adapter.kind === "ingress") {
    // Only the dedicated hostname terminal provides a reader.
    if (adapter.attestReturnDestination !== undefined) {
      if (adapter.returnDestination !== undefined)
        throw new Error("Ambiguous installation destination observer");
      host.returnDestination = installationDestinationObserver(
        store,
        assertReturnLock,
        identity,
        adapter.attestReturnDestination,
      );
    }
    host.returnReaderEvidence = async (setup) => {
      await assertReturnLock(setup);
      const { installedReturnReaders } =
        await import("./public-address-return-readers.mjs");
      return installedReturnReaders(
        identity.release,
        account("latex-renderer-update"),
        systemctl,
      );
    };
    host.returnOwnerEvidence = async (setup, before, after, ownerIdSha256) => {
      await assertReturnLock(setup);
      return returnOwnerEvidence(identity, before, after, ownerIdSha256);
    };
  }
  return host;
}

async function attestationAvailable(available, review) {
  const controller = new globalThis.AbortController();
  const until = globalThis.performance.now() + 10000;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = globalThis.setTimeout(() => {
      reject(new Error());
      controller.abort();
    }, 10000);
  });
  try {
    const target = Object.freeze({
      origin: review.destinationOrigin,
      generation: review.generation,
    });
    const ready = await Promise.race([
      available(target, controller.signal),
      timeout,
    ]);
    return ready === true && globalThis.performance.now() < until;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

function hostnameConfirmation(
  host,
  provider,
  selection,
  plan,
  credentials,
  confirm,
) {
  const { reviewed, before, after } = plan;
  const { current, envelope, units, overrides } = reviewed;
  const { candidate } = envelope;
  const { attest, available } = provider ?? {};
  const observer = host.returnDestination;
  const supported = () =>
    typeof attest === "function" &&
    typeof available === "function" &&
    provider.attest === attest &&
    provider.available === available &&
    observer === host.returnDestination &&
    typeof observer?.open === "function" &&
    observer.attest === attest;
  const managed = (review, files) => {
    const generated = generateManagedIngressFiles(review.deployment.ingress);
    return (
      files.nginx === generated.nginx &&
      files.ingressManagement === generated.ingressManagement
    );
  };
  if (
    !supported() ||
    typeof confirm !== "function" ||
    reviewed.unchanged ||
    reviewed.pendingId !== null ||
    !managed(current, before) ||
    !managed(candidate, after)
  )
    throw new Error("Invalid public address return state");

  const planSha256 = installationSnapshotDigest({ after, units });
  const overridesSha256 = installationSnapshotDigest(overrides);
  return {
    operation: selection.operation,
    planSha256,
    async compatibility(review) {
      if (!supported()) throw new Error();
      // Availability is only an admission check. The independent challenge
      // still has to pass against the actual serving worker before commit.
      if (!(await attestationAvailable(available, review))) throw new Error();
      await selection.recheck(review, before);
      await host.validateReview?.(candidate);
      const checked = await host.validateCredentials(
        candidate,
        credentials,
        before,
      );
      const files = await host.files(candidate, checked, before, null);
      if (
        !supported() ||
        installationSnapshotDigest({
          after: files,
          units: host.units(candidate, before, files),
        }) !== planSha256 ||
        installationSnapshotDigest(await readSetupRuntimeOverrides(current)) !==
          overridesSha256
      )
        throw new Error();
      return { destinationHealth: true };
    },
    async approve(review) {
      const details = {
        ...review,
        accessScope: candidate.deployment.ingress.accessScope,
        previousOrigin: selection.previousOrigin,
        units: Object.freeze([...units]),
        credentialChanges: Object.freeze([...reviewed.credentialChanges]),
        generatedConfigChanges: Object.freeze([
          ...reviewed.generatedConfigChanges,
        ]),
      };
      const reviewSha256 = installationSnapshotDigest({
        details,
        overridesSha256,
      });
      const answer = await confirm(Object.freeze({ ...details, reviewSha256 }));
      if (answer !== reviewSha256) throw new Error();
      return review.reviewSha256;
    },
  };
}

// The ordinary setup factory below supplies no provider. Only an internal
// composition can select the hostname-only confirmation contract.
export function installationConfirmation(store, adapter, locked, provider) {
  const { kind } = adapter;
  async function inspectPlan(candidate, credentials) {
    const { envelope, before, pending } = await inspectInstallation(
      store,
      adapter,
      candidate,
      {
        readOnly: true,
      },
    );
    const checked = await adapter.validateCredentials(
      candidate,
      credentials,
      before,
    );
    const after = await adapter.files(candidate, checked, before, pending);
    const unchanged =
      kind === "ingress" && (await adapter.unchanged(before, after));
    const current =
      kind === "ingress" ? importServerSetupReview(before.environment) : null;
    const reviewed = {
      envelope,
      pendingId: pending?.id ?? null,
      ...(kind === "initial"
        ? {
            imageUpdatePolicy: installedImageUpdatePolicy(
              parseEnv(after.environment),
            ),
          }
        : {}),
      ...(current
        ? {
            current,
            overrides: await readSetupRuntimeOverrides(current),
          }
        : {}),
      unchanged,
      units: unchanged
        ? []
        : (pending?.units ?? [
            ...adapter.units(candidate, before, after),
            ...(current?.deployment.ingress?.tlsProvider === "automatic" ||
            candidate.deployment.ingress.tlsProvider === "automatic"
              ? [lanUnit, lanTimer, lanRenew]
              : []),
          ]),
      credentialChanges: installationCredentialChanges(before, after),
      generatedConfigChanges: installationGeneratedConfigChanges(before, after),
    };
    return { reviewed, before, after };
  }
  const inspect = async (candidate, credentials) =>
    (await inspectPlan(candidate, credentials)).reviewed;

  const applyConfirmed = (candidate, credentials, confirm, { reason } = {}) =>
    locked(async (lockedHost) => {
      const selection =
        provider === undefined
          ? null
          : await selectInstallationHostname(store, lockedHost, candidate);
      if (selection) candidate = selection.candidate;
      const plan = await inspectPlan(candidate, credentials);
      const { reviewed } = plan;
      const request = selection
        ? hostnameConfirmation(
            lockedHost,
            provider,
            selection,
            plan,
            credentials,
            confirm,
          )
        : undefined;
      if (!request) await confirm(reviewed);
      if (
        ((await store.journal({ forSetup: true }))?.id ?? null) !==
        reviewed.pendingId
      )
        throw Object.assign(new Error("Installation review is stale"), {
          code: "STALE_APPROVAL",
        });
      if (!reviewed.unchanged && !request)
        await prepareServerSetupDirectory(journalRoot, 0, 0o700);
      const operation = () =>
        applyInstallation(
          store,
          lockedHost,
          reviewed.envelope,
          credentials,
          kind === "ingress"
            ? async (before) => {
                const current = importServerSetupReview(before.environment);
                const overrides = await readSetupRuntimeOverrides(current);
                if (
                  JSON.stringify(overrides) !==
                  JSON.stringify(reviewed.overrides)
                )
                  throw Object.assign(
                    new Error("Ingress settings changed after review"),
                    {
                      code: "SETTINGS_CHANGED",
                    },
                  );
              }
            : undefined,
          ...(request ? [request] : []),
        );
      // First-time setup records the Owner it creates.
      return kind === "ingress"
        ? auditSetupChange(
            { scope: kind, candidate, reviewed, reason },
            operation,
          )
        : operation();
    });
  return Object.freeze(
    provider === undefined ? { inspect, applyConfirmed } : { applyConfirmed },
  );
}

function ownerState(id, path = databasePath) {
  return readSetupDatabase(path, (db) => {
    if (
      !db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='server_setup_bootstrap'",
        )
        .get()
    )
      return "foreign";
    const marker = db.prepare("SELECT id FROM server_setup_bootstrap").all();
    if (marker.length !== 1 || marker[0].id !== id) return "foreign";
    // A crash can happen between the durable marker and schema migration.
    // Only this exact journal marker permits resuming that unowned database.
    if (
      !db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='users'",
        )
        .get()
    )
      return "none";
    const users = db.prepare("SELECT id FROM users WHERE role='owner'").all();
    if (!users.length) return "none";
    if (users.length !== 1) return "foreign";
    const audit = db
      .prepare(
        "SELECT target_id FROM audit_logs WHERE actor_id=? AND action='user.created' AND result='success'",
      )
      .all(`server-setup:${id}`);
    return audit.length === 1 && audit[0].target_id === users[0].id
      ? "ours"
      : "foreign";
  });
}
/** Read-only initial recovery inspection. Zero bytes are recoverable only for
 * the exact pending initial journal, never an existing database or sidecar. */
export async function inspectInitialSetupDatabase(path, id, identity, journal) {
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    resolve(path) !== path ||
    !/^[a-f0-9]{48}$/.test(id) ||
    ![identity?.uid, identity?.gid].every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    ) ||
    (await realpath(dirname(path))) !== dirname(path)
  )
    throw new Error("Initial database identity is unsafe");
  const info = await lstat(path).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) return "none";
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.uid !== identity.uid ||
    info.gid !== identity.gid ||
    ![0o640, 0o660].includes(info.mode & 0o7777)
  )
    throw new Error("Initial database is unsafe");
  if (info.size === 0) {
    if (
      journal?.kind !== "initial" ||
      journal.id !== id ||
      journal.phase !== "pending"
    )
      throw new Error(
        "Empty initial database has no matching pending transaction",
      );
    for (const suffix of ["-wal", "-shm", "-journal"])
      if (
        await lstat(`${path}${suffix}`).catch((error) => {
          if (error.code === "ENOENT") return null;
          throw error;
        })
      )
        throw new Error("Empty initial database has a SQLite sidecar");
    return "none";
  }
  return ownerState(id, path);
}
/** Fixed transient unit, matching the ingress service's non-root bind-only
 * identity. Never lower the host port threshold or run nginx validation root. */
export function serverSetupIngressCheckArgs(
  configuration = nginxPath,
  unit = "latex-renderer-ingress-config-check",
) {
  return [
    "--quiet",
    "--wait",
    "--pipe",
    "--collect",
    `--unit=${unit}`,
    "--property=Type=exec",
    "--property=User=latex-renderer",
    "--property=Group=latex-renderer",
    "--property=CapabilityBoundingSet=CAP_NET_BIND_SERVICE",
    "--property=AmbientCapabilities=CAP_NET_BIND_SERVICE",
    "--property=NoNewPrivileges=yes",
    "--property=ProtectSystem=strict",
    "--property=ProtectHome=yes",
    "--property=PrivateTmp=yes",
    "--property=PrivateDevices=yes",
    "--property=RestrictSUIDSGID=yes",
    "--property=ProtectKernelTunables=yes",
    "--property=ProtectKernelModules=yes",
    "--property=ProtectControlGroups=yes",
    "--property=LockPersonality=yes",
    "--property=RuntimeMaxSec=30s",
    "--property=TimeoutStartSec=30s",
    "--property=TimeoutStopSec=5s",
    "--property=UMask=0027",
    "--property=ReadWritePaths=/var/lib/latex-renderer/ingress /run/latex-renderer-ingress",
    "/usr/sbin/nginx",
    "-t",
    "-c",
    configuration,
  ];
}
export function lanConfiguration(ingress) {
  return installationLanConfiguration(ingress);
}

// The trusted transaction snapshot determines both provenance and slot set.
// Old pending journals must reproduce their approved files without a new key.
export function installationIngressFiles(kind, ingress, before) {
  const generated = generateManagedIngressFiles(ingress);
  if (!Object.hasOwn(before, "ingressManagement"))
    return { nginx: generated.nginx };
  if (
    kind === "initial" &&
    before.environment === null &&
    before.nginx === null &&
    before.ingressManagement === null &&
    before.lanConfig === null
  )
    return generated;
  if (typeof before.ingressManagement === "string") {
    try {
      const { disabledId } = decodeIngressManagementRecord(
        before.ingressManagement,
      );
      // Even a reviewed repair must keep the administrator’s opt-out.
      if (disabledId)
        return {
          ...generated,
          ingressManagement: disableIngressRecord(
            generated.ingressManagement,
            disabledId,
          ),
        };
      if (
        kind === "ingress" &&
        matchingIngressRecord(
          validateInstallationLanFiles(before),
          before.nginx,
        ) === before.ingressManagement
      )
        return generated;
    } catch {
      // Setup can repair a broken baseline, but cannot prove ownership.
    }
  }
  // A repair must not make a stale record valid again.
  return { nginx: generated.nginx, ingressManagement: null };
}

async function verifyInstallationIngressTrust(ingress, files) {
  if (ingress.tlsProvider !== "custom") return;
  const certificate = Buffer.from(files.certificate ?? "");
  const key = Buffer.from(files.privateKey ?? "");
  validateServerIngressTls(ingress, certificate, key);
  await verifyStagedIngressTrust(ingress.publicOrigin, certificate, key);
}

export async function preflightStagedInstallationIngress(files, checkNginx) {
  const { ingress } = importServerSetupReview(files.environment).deployment;
  validateInstallationLanFiles(files);
  await checkNginx(files, true);
  await verifyInstallationIngressTrust(ingress, files);
}

export async function preflightIngressRecovery(
  before,
  after,
  checkNginx,
  checkAutomaticHttps = checkIngressHttpsHealth,
  checkRollbackAuthority,
) {
  const previous = importServerSetupReview(before.environment).deployment
    .ingress;
  const candidate = importServerSetupReview(after.environment).deployment
    .ingress;
  const sameEndpoint =
    !ingressListenerChanged(previous, candidate) &&
    previous.publicOrigin === candidate.publicOrigin;
  let baselineValid = true;
  try {
    validateInstallationLanFiles(before);
    await checkNginx(before, false);
    await verifyInstallationIngressTrust(previous, before);
    if (previous.tlsProvider === "automatic")
      await checkAutomaticHttps(previous.publicOrigin);
  } catch {
    baselineValid = false;
  }
  if (
    !baselineValid ||
    !sameEndpoint ||
    installationIngressNeedsRepair(before, after)
  )
    await preflightStagedInstallationIngress(after, checkNginx);

  // A syntactically valid Nginx file can still bind a different listener.
  const rollback = {
    ...before,
    ...installationIngressFiles("ingress", previous, before),
    lanConfig:
      previous.tlsProvider === "automatic"
        ? JSON.stringify(lanConfiguration(previous)) + "\n"
        : null,
  };
  if (
    baselineValid &&
    rollback.nginx === before.nginx &&
    rollback.lanConfig === before.lanConfig
  )
    return { recoverForward: false };
  // The staged custom certificate has already passed a trust check. An
  // automatic candidate's authority is independent of its public endpoint,
  // so retain the previous authority with a regenerated Nginx configuration.
  if (!baselineValid && sameEndpoint && previous.tlsProvider === "custom")
    return { recoverForward: true };
  if (previous.tlsProvider === "custom") {
    try {
      await verifyInstallationIngressTrust(previous, rollback);
    } catch {
      // A renewed certificate can cover both the previous and new origins.
      rollback.certificate = after.certificate;
      rollback.privateKey = after.privateKey;
    }
  }
  await preflightStagedInstallationIngress(rollback, checkNginx);
  if (previous.tlsProvider === "automatic" && !baselineValid) {
    await checkAutomaticHttps(previous.publicOrigin);
    if (previous.lanHttps.provider.provider === "akebi-keyless") {
      if (!checkRollbackAuthority)
        throw new Error("Previous keyless authority could not be verified");
      await checkRollbackAuthority(rollback);
    }
  }
  return { recoverForward: false, rollback };
}

async function verifyRollbackKeylessAuthority(files, release, uid, gid) {
  const directory = await mkdtemp("/run/latex-renderer-keyless-check-");
  try {
    await chown(directory, 0, gid);
    await chmod(directory, 0o710);
    const config = JSON.parse(files.lanConfig);
    const configPath = `${directory}/client.json`;
    delete config.invitationFile;
    const invitationCode = files.lanInvitation
      ? JSON.parse(files.lanInvitation).invitationCode
      : "";
    if (invitationCode) {
      // The bridge only accepts private files inside an owner-only directory.
      const privateDirectory = `${directory}/private`;
      config.invitationFile = `${privateDirectory}/invitation.json`;
      await mkdir(privateDirectory, { mode: 0o700 });
      await writeFile(
        config.invitationFile,
        JSON.stringify({
          format: 1,
          serverOrigin: config.provider.serverOrigin,
          invitationCode,
        }),
        { mode: 0o600 },
      );
      await chown(config.invitationFile, uid, gid);
      await chown(privateDirectory, uid, gid);
    }
    await writeFile(configPath, JSON.stringify(config), { mode: 0o400 });
    await chown(configPath, 0, gid);
    await chmod(configPath, 0o440);
    await runServerSetupChild(
      "/usr/sbin/runuser",
      [
        "-u",
        "latex-renderer",
        "--",
        "/usr/local/bin/node",
        `${release}/deploy/lan-https/cli.mjs`,
        "client",
        "keyless-check",
        "--config",
        configPath,
      ],
      "",
      { timeoutMs: 20000 },
    );
  } finally {
    await rm(directory, { recursive: true });
  }
}

async function validateStagedIngress(files, gid, unit) {
  const directory = await mkdtemp("/run/latex-renderer-ingress-check-");
  try {
    await chown(directory, 0, gid);
    await chmod(directory, 0o710);
    const path = `${directory}/nginx.conf`;
    let nginx = files.nginx;
    for (const slot of ["certificate", "privateKey"]) {
      if (!nginx.includes(SERVER_INGRESS_TLS_PATHS[slot])) continue;
      const staged = `${directory}/${slot}.pem`;
      await writeFile(staged, files[slot], { mode: 0o400, flag: "wx" });
      await chown(staged, 0, gid);
      await chmod(staged, 0o440);
      nginx = nginx.replaceAll(SERVER_INGRESS_TLS_PATHS[slot], staged);
    }
    await writeFile(path, nginx, { mode: 0o400, flag: "wx" });
    await chown(path, 0, gid);
    await chmod(path, 0o440);
    command("/usr/bin/systemd-run", serverSetupIngressCheckArgs(path, unit));
  } finally {
    await rm(directory, { recursive: true });
  }
}

async function runOwner(release, input) {
  await runServerSetupChild(
    "/usr/sbin/runuser",
    [
      "-u",
      "latex-renderer",
      "--",
      "/usr/local/bin/node",
      `${release}/deploy/scripts/server-setup-owner.mjs`,
    ],
    JSON.stringify(input),
    { timeoutMs: 60_000 },
  );
}

// Keep terminal callbacks outside the ordinary factory's options and
// the Web and CUI setup sessions built from that factory.
function ordinarySetupHost(kind, options) {
  return createInitialServerSetupHost(kind, options);
}

export function runInstalledHostname(command, terminal) {
  return createInitialServerSetupHost("ingress", {}, { command, terminal });
}

function preflightInitialRuntime(release, image, confirm = false) {
  // Collect a scratch inventory during preflight and gate the publication
  // separately, immediately before the first renderer.env write.
  command(
    "/bin/sh",
    [
      `${release}/deploy/scripts/restore-managed-runtime.sh`,
      confirm ? "--confirm-initial-image" : "--check-initial-image",
      image,
    ],
    5 * 60_000,
    { ...childEnvironment, ...setupRuntimeEnvironment(release) },
  );
}

// Setup owns the mutation lock. Rebuilding would change the journaled image.
function restoreRuntimeInventory(release, recoveryArgs) {
  try {
    runSetupRecoveryCommand(
      recoveryArgs ? "/usr/bin/systemd-run" : "/bin/sh",
      recoveryArgs ?? [
        `${release}/deploy/scripts/restore-managed-runtime.sh`,
        "--cold",
        "--defer-rebuild",
      ],
      {
        timeout: (recoveryArgs ? 7 : 5) * 60_000,
        killSignal: "SIGKILL",
        maxBuffer: 64 * 1024,
        stdio: ["ignore", "ignore", "pipe"],
        env: recoveryArgs
          ? childEnvironment
          : { ...childEnvironment, ...setupRuntimeEnvironment(release) },
      },
    );
  } catch (error) {
    const stderr = error.stderr?.toString().trim();
    const detail =
      stderr?.match(/^\w*Error: .+$/m)?.[0] ?? stderr?.split("\n").at(-1);
    const reason = resumeFailureReason(
      detail ? { code: error.code, stderr: detail } : error,
    ).replace(
      /(?:authorization|password|secret|token|credential|api[_-]?key)\s*[=:].*/i,
      "[withheld]",
    );
    const message = `Runtime inventory restoration failed: ${reason}`;
    // Interactive setup shows this text, which contains no private values.
    throw Object.assign(new Error(message), {
      code: error.code,
      status: error.status,
      setupDiagnostic: message,
    });
  }
}

/** Fresh application setup on prepared infrastructure. No OS installer, user
 * creation, Docker reconfiguration, downloads, Cloudflare API or shell input.
 */
async function createInitialServerSetupHost(
  kind = "initial",
  { bootRecovery = false, recoveryRoot } = {},
  hostname,
) {
  if (!["initial", "ingress", "auto"].includes(kind))
    throw new Error("Invalid setup scope");
  if (process.geteuid?.() !== 0) throw new Error("Initial setup requires root");
  const gid = Number(
    command("/usr/bin/getent", ["group", "latex-renderer"], 5000).split(":")[2],
  );
  if (!Number.isSafeInteger(gid) || gid <= 0)
    throw new Error("Renderer group is not prepared");
  const workerUid = account("latex-render-worker");
  const rendererUid = account("latex-renderer");
  account("latex-renderer-update");
  account("latex-renderer-backup");
  const release = await controlledServerSetupRelease(recoveryRoot);
  const services = { source: release, run: systemctl };
  const recoverRuntime = (values, action, image) =>
    command(
      "/usr/bin/systemd-run",
      setupRuntimeRecoveryArgs(
        release,
        workerUid,
        runtimeMode(values),
        action,
        image,
      ),
      (action === "replace" ? 67 : 7) * 60_000,
    );
  const file = (path, mode, maximum, group = gid) => ({
    path,
    mode,
    maximum,
    gid: group,
  });
  const store = installationStore(gid);
  const existingJournal = await store.journal({ forSetup: true });
  if (kind === "auto") kind = existingJournal?.kind ?? "initial";
  if (existingJournal && existingJournal.kind !== kind)
    throw new Error("Recover using the matching setup scope");
  const keys = new ServerSetupSecrets(secretRoot, gid, 0, 0, true),
    tickets = new ServerSetupSecrets(
      "/etc/latex-renderer/ticket-keys",
      gid,
      0,
      0,
      true,
    );
  async function pendingOwner(id) {
    return inspectInitialSetupDatabase(
      databasePath,
      id,
      { uid: rendererUid, gid },
      // Web setup reuses this adapter after apply/recovery. Ownership must
      // follow the current durable journal, not the factory's initial view.
      await store.journal(),
    );
  }
  async function verifyInitialRuntime(contents) {
    await requireInitialRuntimeInventory(
      "/var/lib/latex-renderer/environment",
      importServerSetupReview(contents).runtime.rendererImage,
      { uid: 0, gid },
    );
  }
  async function activateInitialRecoveryGuard() {
    const unit = "latex-renderer-authentication-recovery.service";
    if (kind === "initial" && !(await adapter.active(unit)))
      systemctl("start", unit);
  }
  const adapter = {
    kind,
    refreshTimers:
      kind === "ingress" ? refreshTimerGuard(systemctl) : undefined,
    async validateReview(candidate) {
      if (await authenticationChangeStatus())
        throw Object.assign(new Error("Recover authentication first"), {
          code: "RECOVERY_REQUIRED",
        });
      const pending = await store.journal();
      const env = await store.read(store.slot("environment"));
      const current =
        kind === "ingress" && env ? importServerSetupReview(env) : undefined;
      const review = validateServerSetupReview(candidate, {
        previous: current,
      });
      if (
        review.runtime.databasePath !== databasePath ||
        review.runtime.storageRoot !== "/var/lib/latex-renderer/storage" ||
        review.runtime.limits.jobTimeoutSeconds > 840 ||
        !review.deployment.ingress
      )
        throw new Error(
          "Prepared application paths, explicit HTTPS and bounded worker drain required",
        );
      if (
        kind === "initial" &&
        !/^sha256:[a-f0-9]{64}$/.test(review.runtime.rendererImage)
      )
        throw new Error(
          "First installation requires a local immutable Runtime image ID",
        );
      if (kind === "initial" && !pending && env !== null)
        throw new Error(
          "Use existing-host setup; never replace an initialized environment",
        );
      const db = await lstat(databasePath).catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (
        kind === "initial" &&
        db &&
        (!pending || (await pendingOwner(pending.id)) !== "none")
      )
        throw new Error("Recover the existing initial database first");
      if (kind === "ingress") {
        if (!current || !db)
          throw new Error("Existing configured database required");
        if (
          current.deployment.authentication.deployment.mode !== "standalone" ||
          current.deployment.ingress?.mode !== "standalone" ||
          review.deployment.ingress.mode !== "standalone" ||
          current.runtime.rendererImage !== review.runtime.rendererImage ||
          JSON.stringify(current.deployment.authentication.authentication) !==
            JSON.stringify(review.deployment.authentication.authentication)
        )
          throw new Error(
            "Ingress setup preserves existing auth, deployment mode and image",
          );
        if (review.idle) serverIdleReviewEnvironment(review.idle, env);
      }
    },
    async preflight(review, before, after) {
      const pending = await store.journal();
      let initialRuntimeRejection;
      const env = await store.read(store.slot("environment"));
      const previous =
        kind === "ingress" ? importServerSetupReview(env) : undefined;
      const previousIngress = previous?.deployment.ingress;
      const automatic = review.deployment.ingress.tlsProvider === "automatic";
      const previousAutomatic = previousIngress?.tlsProvider === "automatic";
      const lanUnits =
        automatic || previousAutomatic ? [lanUnit, lanTimer, lanRenew] : [];
      if (kind === "ingress") {
        const database = new DatabaseSync(databasePath, { readOnly: true });
        try {
          requireAuthenticationOwner(
            database,
            productionAuthenticationPlan(
              serverSetupDeploymentReviewEnvironment(review.deployment),
            ),
          );
        } finally {
          database.close();
        }
      }
      for (const unit of kind === "initial"
        ? [...runtimeUnits, ...managers, ...maintenanceUnits]
        : runtimeUnits) {
        if (
          systemctl("show", "--property=LoadState", "--value", unit).trim() !==
          "loaded"
        )
          throw new Error("Application units are not prepared");
        if (kind === "initial" && (await adapter.active(unit)))
          throw new Error("Fresh setup requires stopped application services");
        if (kind === "ingress" && !(await adapter.active(unit)))
          throw new Error("Ingress setup requires healthy existing services");
      }
      requireServerSetupRecoveryOrdering(
        systemctl(
          "show",
          "--property=Before",
          "--value",
          "latex-renderer-authentication-recovery.service",
        ),
        systemctl(
          "show",
          "--property=Requires",
          "--value",
          "latex-renderer-api.service",
        ),
        [
          ...runtimeUnits,
          ...(review.deployment.ingress.mode === "standalone"
            ? [ingressUnit]
            : []),
          ...lanUnits,
        ],
      );
      // Prepare recovery before acquiring the mutation lock during apply; it
      // must not start recursively inside a service's Requires dependency.
      if (
        !(await adapter.active(
          "latex-renderer-authentication-recovery.service",
        )) &&
        !(
          kind === "initial" &&
          pending &&
          pending.phase === "pending" &&
          (await pendingOwner(pending.id)) === "none"
        )
      )
        throw new Error(
          "Activate the prepared recovery unit before starting setup",
        );
      await withScopedContainerEngine(
        async () => {
          const socket = await lstat(`/run/user/${workerUid}/docker.sock`);
          if (!socket.isSocket() || socket.uid !== workerUid)
            throw new Error("Rootless Docker is not prepared");
          if (kind === "initial" && after) {
            preflightInitialRuntime(release, review.runtime.rendererImage);
            try {
              preflightInitialRuntime(
                release,
                review.runtime.rendererImage,
                true,
              );
            } catch (error) {
              if (error.status !== 79) throw error;
              initialRuntimeRejection = error;
            }
            return;
          }
          const inspected = command("/usr/sbin/runuser", [
            "-u",
            "latex-render-worker",
            "--",
            "/usr/bin/docker",
            "--host",
            `unix:///run/user/${workerUid}/docker.sock`,
            "image",
            "inspect",
            "--format",
            "{{.Id}}",
            review.runtime.rendererImage,
          ]);
          if (!/^sha256:[a-f0-9]{64}\s*$/.test(inspected))
            throw new Error("Prepared immutable runtime image required");
        },
        kind === "ingress" ? runtimeEnvironment(env) : {},
      );
      for (const unit of lanUnits)
        if (
          systemctl("show", "--property=LoadState", "--value", unit).trim() !==
            "loaded" ||
          !systemctl("show", "--property=Requires", "--value", unit)
            .split(/\s+/)
            .includes("latex-renderer-authentication-recovery.service")
        )
          throw new Error("LAN HTTPS units with recovery ordering required");
      verifyIngressInterface(review.deployment.ingress);
      const ingressRepair =
        kind === "ingress" &&
        after &&
        installationIngressNeedsRepair(before, after);
      const lanBackendCgroup = previousAutomatic
        ? serviceCgroup(ingressUnit)
        : undefined;
      const listenerChanged =
        previousIngress &&
        ingressListenerChanged(previousIngress, review.deployment.ingress);
      const checkIngressPort =
        kind === "initial" || listenerChanged || ingressRepair;
      const sockets = command("/usr/bin/ss", [
        "-H",
        checkIngressPort || automatic ? "-ltne" : "-ltn",
      ]);
      const stoppingIngressCgroup =
        previousIngress && checkIngressPort
          ? serviceCgroup(previousAutomatic ? lanUnit : ingressUnit)
          : undefined;
      assertServerSetupSockets(sockets, review.deployment.ingress, {
        fresh: kind === "initial",
        requireInternal: kind === "ingress",
        checkIngressPort,
        stoppingIngressCgroup,
        lanBackend: automatic
          ? {
              allowMissing: !previousAutomatic || ingressRepair,
              managedCgroup: lanBackendCgroup,
            }
          : undefined,
      });
      if (review.deployment.ingress.mode === "standalone") {
        if (
          systemctl(
            "show",
            "--property=LoadState",
            "--value",
            ingressUnit,
          ).trim() !== "loaded" ||
          !systemctl("show", "--property=Requires", "--value", ingressUnit)
            .split(/\s+/)
            .includes("latex-renderer-authentication-recovery.service")
        )
          throw new Error(
            "Dedicated managed HTTPS service with recovery ordering required",
          );
        if (kind === "ingress" && !ingressRepair) {
          if (!(await adapter.active(ingressUnit)))
            throw new Error("Existing HTTPS service must be active");
        }
      } else if (!(await adapter.active("cloudflared.service")))
        throw new Error("Existing Cloudflare connector required");
      await checkServerSetupOidc(review, { previous });
      await keys.directory();
      await tickets.directory();
      if (after && review.deployment.ingress.mode === "standalone")
        await prepareServerSetupDirectory(
          "/run/latex-renderer-ingress",
          gid,
          0o750,
          rendererUid,
        );
      if (
        kind === "initial" &&
        after &&
        review.deployment.ingress.mode === "standalone"
      )
        await preflightStagedInstallationIngress(after, (files) =>
          validateStagedIngress(
            files,
            gid,
            "latex-renderer-ingress-staged-check",
          ),
        );
      if (initialRuntimeRejection) {
        // Stage and confirm a signed fix before journaling or creating the owner.
        // Publication checks the replacement again before writing renderer.env.
        try {
          const initialRuntimeReplacement =
            await adapter.replaceAffectedInitialRuntime(after);
          await adapter.confirmInitialRuntime(initialRuntimeReplacement);
          return { initialRuntimeReplacement };
        } catch (cause) {
          throw Object.assign(initialRuntimeRejection, { cause });
        }
      }
      if (kind === "ingress") {
        await checkAuthenticationHealth(env, true);
        if (!ingressRepair)
          await checkIngressHttpsHealth(
            productionAuthenticationPlan(parseEnvironmentFile(env))
              .publicOrigin,
          );
        if (before && after) {
          return preflightIngressRecovery(
            before,
            after,
            (files, staged) => {
              const ingress = importServerSetupReview(files.environment)
                .deployment.ingress;
              if (staged) {
                if (files !== after) {
                  verifyIngressInterface(ingress);
                  assertServerSetupSockets(sockets, ingress, {
                    checkIngressPort: true,
                    stoppingIngressCgroup,
                    lanBackend: previousAutomatic
                      ? { managedCgroup: lanBackendCgroup }
                      : undefined,
                  });
                }
                return validateStagedIngress(
                  files,
                  gid,
                  files === after
                    ? "latex-renderer-ingress-staged-check"
                    : "latex-renderer-ingress-rollback-check",
                );
              }
              verifyProductionIngressTls(ingress, gid);
              command(
                "/usr/bin/systemd-run",
                serverSetupIngressCheckArgs(
                  nginxPath,
                  "latex-renderer-ingress-baseline-check",
                ),
              );
            },
            checkIngressHttpsHealth,
            (files) =>
              verifyRollbackKeylessAuthority(files, release, rendererUid, gid),
          );
        }
      }
    },
    validateCredentials: async (candidate, credentials, before) => {
      if (
        kind === "ingress" &&
        candidate.deployment.ingress.tlsProvider === "custom" &&
        !Object.hasOwn(credentials ?? {}, "tls")
      )
        credentials = {
          ...credentials,
          tls: {
            certificate: before.certificate,
            privateKey: before.privateKey,
          },
        };
      const checked = (
        kind === "initial"
          ? validateServerInitialInput
          : validateServerIngressInput
      )(candidate, credentials);
      if (kind === "initial") {
        if (!checked.deploymentUser)
          throw new Error("Choose an existing non-root deployment user");
        account(checked.deploymentUser);
        if (
          Number(
            command("/usr/bin/id", ["-g", checked.deploymentUser], 5000).trim(),
          ) <= 0
        )
          throw new Error("Deployment user group must be non-root");
      }
      return checked;
    },
    unchanged: installationSettingsUnchanged,
    units: (candidate, before, after) =>
      installationSetupUnits(
        kind,
        candidate,
        kind === "ingress" &&
          serverIdleChanged(before.environment, after.environment),
        kind === "ingress" &&
          (importServerSetupReview(before.environment).operator
            ?.keepPreviewRuntimes ?? true) !==
            (importServerSetupReview(after.environment).operator
              ?.keepPreviewRuntimes ?? true),
      ),
    finalize: async (units) => {
      // Persistent activation happens only AFTER health and durable commit.
      // A crash here keeps a committed journal and retries enable, not owner DB.
      if (kind === "initial")
        for (const unit of units) controlService("enable", unit, services);
      const current = importServerSetupReview(
        await store.read(store.slot("environment")),
      );
      for (const unit of [lanUnit, lanTimer])
        if (
          systemctl("show", "--property=LoadState", "--value", unit).trim() ===
          "loaded"
        )
          controlService(
            current.deployment.ingress?.tlsProvider === "automatic"
              ? "enable"
              : "disable",
            unit,
            services,
          );
    },
    prepareServices: async (files, units, beforeStart) => {
      const source = release;
      const values = runtimeEnvironment(files.environment);
      if (
        !beforeStart &&
        kind === "ingress" &&
        units?.includes("latex-renderer-worker.service")
      )
        prepareRendererOutputIfChanged(parseEnv(files.environment));
      if (managers.some((unit) => units?.includes(unit)))
        prepareIdleActivation(source, {
          run: systemctl,
          values,
          units: units.filter(httpSocketUnit),
          beforeStart: beforeStart && kind === "ingress",
        });
      else prepareHttpActivation(source);
      if (
        kind === "initial" &&
        beforeStart &&
        runtimeMode(values) === "compact"
      ) {
        try {
          await verifyInitialRuntime(files.environment);
        } catch {
          // Forward recovery can publish renderer.env for the first time during
          // this boot. Compact startup has no Image Manager ExecStartPre.
          if (bootRecovery)
            restoreRuntimeInventory(
              release,
              setupRuntimeRecoveryArgs(
                release,
                workerUid,
                runtimeMode(values),
                "restore",
              ),
            );
          else
            await withScopedContainerEngine(
              () => restoreRuntimeInventory(release),
              values,
            );
          await verifyInitialRuntime(files.environment);
        }
      }
    },
    activateEngine: async (files, units) => {
      const values = runtimeEnvironment(files.environment);
      if (managers.some((unit) => units.includes(unit)))
        activateIdleEngine(values);
      if (kind === "initial") {
        restoreRuntimeInventory(release);
        await verifyInitialRuntime(files.environment);
      }
    },
    finishServices: (files, units) => {
      if (kind === "ingress" && managers.some((unit) => units?.includes(unit)))
        finishIdleActivation(units.filter(httpSocketUnit), {
          source: release,
          run: systemctl,
          values: runtimeEnvironment(files.environment),
        });
    },
    queueRecoveryActivation: () =>
      queueSetupRecoveryActivation("ingress", execFileSync, release),
    operational: (unit) =>
      httpSocketUnit(unit)
        ? httpServiceStatus(unit, { run: systemctl }).operational
        : systemctl(
            "show",
            "--property=ActiveState",
            "--value",
            unit,
          ).trim() === "active",
    verifyActivation: (files, units) => {
      if (managers.some((unit) => units.includes(unit)))
        verifyIdleActivation({
          ...services,
          values: runtimeEnvironment(files.environment),
        });
    },
    active(unit) {
      if (
        unit === ingressUnit &&
        [lanUnit, lanTimer, lanRenew].some(
          (auxiliary) =>
            systemctl(
              "show",
              "--property=LoadState",
              "--value",
              auxiliary,
            ).trim() === "loaded" && adapter.active(auxiliary),
        )
      )
        return true;
      if (httpSocketUnit(unit))
        return httpServiceStatus(unit, { run: systemctl }).active;
      return installationUnitActive(
        systemctl("show", "--property=LoadState", "--value", unit).trim(),
        systemctl("show", "--property=ActiveState", "--value", unit).trim(),
      );
    },
    stop: (unit) => {
      if (unit === ingressUnit)
        for (const auxiliary of [lanTimer, lanRenew, lanUnit]) {
          if (
            systemctl(
              "show",
              "--property=LoadState",
              "--value",
              auxiliary,
            ).trim() === "loaded"
          )
            controlService("stop", auxiliary, services);
        }
      return controlService("stop", unit, services);
    },
    start: async (unit) => {
      await activateInitialRecoveryGuard();
      const result = controlService("start", unit, services);
      if (unit === ingressUnit) {
        const bytes = await store.read(store.slot("environment"));
        const current = importServerSetupReview(bytes);
        if (current.deployment.ingress.tlsProvider === "automatic")
          for (const auxiliary of [lanUnit, lanTimer])
            controlService("start", auxiliary, services);
      }
      return result;
    },
    ownerState: async (id) => {
      if (kind === "initial") return pendingOwner(id);
      const pending = await store.journal();
      const database = new DatabaseSync(databasePath, { readOnly: true });
      try {
        requireAuthenticationOwner(
          database,
          productionAuthenticationPlan(
            parseEnvironmentFile(pending.after.environment),
          ),
        );
        return "ours";
      } finally {
        database.close();
      }
    },
    async ensureSecrets() {
      if (kind === "ingress") return; // no rotation/repair during ingress change
      await keys.recover();
      await tickets.recover();
      for (const name of [
        "api-key-pepper",
        "auth-password-pepper",
        "image-manager-token",
        "update-manager-token",
      ])
        await keys.ensure(name);
      await tickets.ensure("v1.key");
      const identitySlot = file(
        `${secretRoot}/backup-age-identity`,
        0o400,
        16 * 1024,
        0,
      );
      const recipientSlot = file(
        `${secretRoot}/backup-age-recipient`,
        0o440,
        1024,
      );
      let identity = await store.read(identitySlot),
        recipient = await store.read(recipientSlot);
      if (!identity && recipient)
        throw new Error(
          "Backup identity is missing; never regenerate a referenced identity",
        );
      if (!identity) {
        identity = command("/usr/bin/age-keygen", [], 5000);
        if (!/^AGE-SECRET-KEY-1[A-Z0-9]+$/m.test(identity))
          throw new Error("Invalid generated backup identity");
        await store.write(identitySlot, identity);
      }
      const output = await runServerSetupChild(
        "/usr/bin/age-keygen",
        ["-y"],
        identity,
        { timeoutMs: 5000, maxOutputBytes: 1024 },
      );
      if (!/^age1[a-z0-9]+\n?$/.test(output))
        throw new Error("Invalid backup recipient");
      const expectedRecipient = output.trim();
      if (recipient && recipient.trim() !== expectedRecipient)
        throw new Error("Existing backup key pair does not match");
      if (!recipient)
        await store.write(recipientSlot, `${expectedRecipient}\n`);
    },
    async createOwner(id, review, credentials) {
      if (kind === "ingress") return;
      const pepper = await keys.read("auth-password-pepper");
      try {
        await runOwner(release, {
          id,
          databasePath,
          review,
          owner: credentials.owner,
          pepper: pepper.toString("base64"),
        });
      } finally {
        pepper.fill(0);
      }
    },
    files(review, credentials, before, pending) {
      const result = {
        environment: serverSetupEnvironmentFile(
          kind,
          kind === "ingress" ? before.environment : "",
          review,
          workerUid,
          pending?.after.environment,
        ),
        oidcSecret:
          kind === "ingress"
            ? before.oidcSecret
            : (credentials.oidcClientSecret ?? null),
        updateEnv:
          kind === "initial"
            ? `UPDATE_DEPLOY_USER=${credentials.deploymentUser}\n`
            : before.updateEnv,
      };
      const ingress = review.deployment.ingress;
      const automatic = ingress.tlsProvider === "automatic";
      if (ingress.mode === "standalone")
        Object.assign(result, {
          certificate: automatic
            ? before.certificate
            : credentials.tls.certificate,
          privateKey: automatic
            ? before.privateKey
            : credentials.tls.privateKey,
          ...installationIngressFiles(kind, ingress, before),
        });
      if (automatic) {
        result.lanConfig = JSON.stringify(lanConfiguration(ingress)) + "\n";
        const previous =
          kind === "ingress"
            ? importServerSetupReview(before.environment).deployment.ingress
                .lanHttps
            : undefined;
        result.lanInvitation =
          kind === "ingress" &&
          credentials.lanInvitation === undefined &&
          previous?.issuerId === ingress.lanHttps.issuerId &&
          previous?.provider?.provider === ingress.lanHttps.provider.provider &&
          previous?.provider?.serverOrigin ===
            ingress.lanHttps.provider.serverOrigin
            ? before.lanInvitation
            : JSON.stringify({
                invitationCode: credentials.lanInvitation ?? "",
              }) + "\n";
      } else if (Object.hasOwn(before, "lanConfig")) {
        result.lanConfig = null;
        result.lanInvitation =
          before.lanConfig === null ? before.lanInvitation : null;
      }
      return result;
    },
    async confirmInitialRuntime(files) {
      const { runtime } = importServerSetupReview(files.environment);
      const values = runtimeEnvironment(files.environment);
      try {
        if (bootRecovery)
          recoverRuntime(values, "confirm", runtime.rendererImage);
        else
          await withScopedContainerEngine(() => {
            command(
              "/bin/sh",
              [`${release}/deploy/scripts/wait-rootless-docker.sh`],
              5 * 60_000,
            );
            preflightInitialRuntime(release, runtime.rendererImage, true);
          }, values);
      } catch (error) {
        if (error.status === 79)
          throw Object.assign(
            new Error(
              "Signed advisories do not authorize the unpublished Runtime",
            ),
            {
              code: "AFFECTED_INITIAL_RUNTIME",
            },
          );
        throw error;
      }
    },
    async replaceAffectedInitialRuntime(files) {
      const values = runtimeEnvironment(files.environment);
      const { runtime } = importServerSetupReview(files.environment);
      const output = bootRecovery
        ? recoverRuntime(values, "replace", runtime.rendererImage)
        : await withScopedContainerEngine(() => {
            command(
              "/bin/sh",
              [`${release}/deploy/scripts/wait-rootless-docker.sh`],
              5 * 60_000,
            );
            return command(
              "/usr/local/bin/node",
              [
                `${release}/deploy/scripts/image-manager.mjs`,
                "--prepare-initial-runtime",
                runtime.rendererImage,
              ],
              60 * 60_000,
              { ...childEnvironment, ...setupRuntimeEnvironment(release) },
            );
          }, values);
      const image = output.trim();
      if (!/^sha256:[a-f0-9]{64}$/.test(image))
        throw new Error("Invalid prepared TeX Runtime identity");
      return {
        ...files,
        environment: files.environment.replace(
          /^RENDERER_IMAGE=.*$/m,
          `RENDERER_IMAGE=${image}`,
        ),
      };
    },
    async validatePublished(files, beforeStart = false) {
      const review = importServerSetupReview(files.environment);
      if (kind === "initial") {
        if (review.backupSchedule !== undefined)
          await prepareBackupSchedule(files.environment, systemctl);
        // SQLite's default 0644 cannot grant the worker group write access via
        // umask. Preserve the committed owner and sidecars while preparing the
        // shared mode before any consumer starts, including forward recovery.
        await prepareApplicationDatabase(
          databasePath,
          applicationDatabaseIdentity(),
        );
        command("/bin/sh", [
          `${release}/deploy/scripts/configure-renderer-storage-acl.sh`,
          "/var/lib/latex-renderer/storage",
          "/etc/latex-renderer/renderer.env",
        ]);
        if (!beforeStart) {
          try {
            command(
              "/usr/local/bin/node",
              [
                `${release}/deploy/scripts/prepare-renderer-output.mjs`,
                "--install-tools",
              ],
              240_000,
            );
          } catch (error) {
            throw new Error(
              "Renderer output preflight could not record the selected backend",
              { cause: error },
            );
          }
        }
      }
      if (review.deployment.ingress.tlsProvider === "automatic") {
        await prepareServerSetupDirectory(
          lanStateRoot,
          gid,
          0o700,
          rendererUid,
        );
        const cli = [
          "-u",
          "latex-renderer",
          "--",
          "/usr/local/bin/node",
          `${release}/deploy/lan-https/cli.mjs`,
          "client",
        ];
        await runServerSetupChild(
          "/usr/sbin/runuser",
          [...cli, "init", "--config", lanConfigPath],
          "",
          { timeoutMs: 60000 },
        );
        await runServerSetupChild(
          "/usr/sbin/runuser",
          [...cli, "set-invitation", "--config", lanConfigPath],
          files.lanInvitation ?? JSON.stringify({ invitationCode: "" }),
          { timeoutMs: 60000 },
        );
        if (!beforeStart) {
          // Renewal also requires the guard. On initial resume, hand off the
          // published owner-ready state before queuing the first consumer.
          await activateInitialRecoveryGuard();
          await runServerSetupChild(
            "/usr/bin/systemctl",
            ["start", lanRenew],
            "",
            { timeoutMs: 660000 },
          );
        }
      }
      if (review.deployment.ingress.mode === "standalone") {
        verifyProductionIngressTls(review.deployment.ingress, gid);
        if (!beforeStart) {
          await prepareServerSetupDirectory(
            "/run/latex-renderer-ingress",
            gid,
            0o750,
            rendererUid,
          );
          command("/usr/bin/systemd-run", serverSetupIngressCheckArgs());
        }
      }
    },
    async health(files) {
      const review = importServerSetupReview(files.environment);
      // Type=simple is active before Node has opened its listeners. Allow the
      // bounded readiness checks to finish before verifying socket exposure.
      await checkAuthenticationHealth(files.environment, true);
      if (kind === "initial") await verifyInitialRuntime(files.environment);
      if (review.deployment.ingress.tlsProvider === "automatic")
        for (const unit of [lanUnit, lanTimer])
          if (!(await adapter.active(unit)))
            throw new Error("LAN HTTPS lifecycle service is not active");
      if (review.deployment.ingress.tlsProvider !== "automatic")
        for (const unit of [lanUnit, lanTimer])
          if (
            systemctl(
              "show",
              "--property=LoadState",
              "--value",
              unit,
            ).trim() === "loaded" &&
            (await adapter.active(unit))
          )
            throw new Error("Unexpected LAN HTTPS service remains active");
      await checkIngressHttpsHealth(
        review.deployment.authentication.deployment.publicOrigin,
      );
      const automatic = review.deployment.ingress.tlsProvider === "automatic";
      assertServerSetupSockets(
        command("/usr/bin/ss", ["-H", automatic ? "-ltne" : "-ltn"]),
        review.deployment.ingress,
        {
          requireInternal: true,
          lanBackend: automatic
            ? { managedCgroup: serviceCgroup(ingressUnit) }
            : undefined,
        },
      );
    },
  };
  // A file on disk alone cannot prove this installation committed.
  let initialComplete = false;
  async function locked(operation, recovery = false, web = false) {
    const lock = await acquireMutationLock();
    try {
      const pending = await store.journal({ forSetup: true });
      if (
        pending &&
        (pending.kind !== kind ||
          (web && Object.hasOwn(pending, "publicAddressReturn")) ||
          (!recovery && (kind !== "initial" || pending.phase !== "pending")))
      )
        throw Object.assign(
          new Error("Recover the pending setup transaction first"),
          { code: "RECOVERY_REQUIRED" },
        );
      const result = await operation(
        lockedInstallationHost(adapter, store, lock, {
          release,
          databasePath,
          uid: rendererUid,
          gid,
        }),
        pending,
      );
      if (kind === "initial" && (result.installed || result.committed))
        initialComplete = true;
      return result;
    } finally {
      await lock.release();
    }
  }
  if (hostname) {
    const { hostnameOperation, requireHostnameAdmission } =
      await import("./public-address-return-host.mjs");
    const identity = { uid: rendererUid, gid, databasePath, release };
    const provider = hostnameOperation(store, identity, hostname.terminal);
    adapter.attestReturnDestination = provider.attest;
    adapter.confirmReturnDestination = hostname.terminal.confirm;
    const checkRelease = () => {
      if (realpathSync("/opt/latex-renderer/current") !== release)
        throw new Error("Installation release changed");
    };
    adapter.checkReturnConfirmation = () => {
      checkRelease();
      hostname.terminal.checkCommit();
    };
    const { command } = hostname;
    const bind = (operation, recovery = false) =>
      locked(async (host) => {
        checkRelease();
        hostname.terminal.check();
        let stage;
        if (!recovery) {
          await host.assertReturnLock(store);
          await requireHostnameAdmission(store, release, command, () => {
            host.activationStage = (name) => {
              if (stage !== null) stage = name;
            };
          });
        }
        provider.bind(host);
        try {
          return await operation(host);
        } catch (error) {
          // Only the admitted disposable pair can record a pre-login failure.
          if (stage)
            await writeFile("/run/hostname-activation-stage", stage, {
              flag: "wx",
              mode: 0o600,
            }).catch(() => undefined);
          throw error;
        }
      }, recovery);
    if (command.operation === "recover") {
      return bind(async (host) => {
        const pending = await store.journal({ forSetup: true });
        if (!pending?.publicAddressReturn)
          throw new Error("Expected hostname recovery");
        await host.assertReturnLock(store);
        return auditSetupRecovery(kind, () => recoverInstallation(store, host));
      }, true);
    }
    // Reject unsupported sign-in policies before even acquiring the mutation
    // lock. Admission is repeated against the locked installation above.
    await requireHostnameAdmission(store, release, command);
    return installationConfirmation(
      store,
      adapter,
      bind,
      provider,
    ).applyConfirmed(command, {}, hostname.terminal.approve);
  }
  const { inspect, applyConfirmed } = installationConfirmation(
    store,
    adapter,
    locked,
  );
  return Object.freeze({
    scope:
      kind === "initial" ? "initial-prepared-host" : "ingress-prepared-host",
    current: async () => {
      const pending = initialComplete ? null : await store.journal();
      return pending
        ? importServerSetupReview(pending.after.environment)
        : kind === "ingress" || initialComplete
          ? importServerSetupReview(await store.read(store.slot("environment")))
          : initialServerSetupDefaults(process.env.N624_INITIAL_RUNTIME);
    },
    settings: async () => {
      const installed = kind === "ingress" || initialComplete;
      const pending = installed ? null : await store.journal();
      const contents = installed
        ? await store.read(store.slot("environment"))
        : (pending?.after.environment ?? null);
      return {
        inventory: await readSettingsInventory(contents, gid, {
          initial: !installed && !pending,
        }),
        ...(!installed || contents === null
          ? {}
          : {
              overrides: await readSetupRuntimeOverrides(
                importServerSetupReview(contents),
              ),
              configuredEnvironment: [
                ...contents.matchAll(/^([A-Z][A-Z0-9_]*)=/gm),
              ].map(([, key]) => key),
            }),
      };
    },
    inspect,
    ...(kind === "ingress"
      ? createIngressSetupWizard(inspect, applyConfirmed)
      : {
          async preview(review) {
            const { envelope, pending } = await inspectInstallation(
              store,
              adapter,
              review,
              { readOnly: true },
            );
            return {
              envelope,
              wizard: {
                units: pending?.units ?? [
                  ...installationSetupUnits(kind, review),
                  ...(review.deployment.ingress.tlsProvider === "automatic"
                    ? [lanUnit, lanTimer, lanRenew]
                    : []),
                ],
              },
            };
          },
          apply: ({ envelope }, credentials) =>
            locked(async (lockedHost) => {
              await prepareServerSetupDirectory(journalRoot, 0, 0o700);
              return applyInstallation(
                store,
                lockedHost,
                envelope,
                credentials,
              );
            }),
        }),
    applyConfirmed,
    recover,
    recoverWeb: () => recover(false, false, true),
  });

  async function recover(
    beforeStart = false,
    activationOnly = false,
    web = false,
  ) {
    try {
      return await locked(
        (lockedHost, pending) => {
          // Bind the transaction read to the journal admitted under this lock,
          // including a verified absence.
          const operation = () =>
            recoverInstallation(
              store,
              lockedHost,
              beforeStart,
              activationOnly,
              web ? pending : undefined,
            );
          // Boot recovery runs before the application and does not write to it.
          return kind === "ingress" && !beforeStart && !activationOnly
            ? auditSetupRecovery(kind, operation)
            : operation();
        },
        true,
        web,
      );
    } catch (error) {
      // Reactivating a failed boot guard during initial apply must not acquire
      // its parent's live lock or start consumers recursively. Only verify
      // the exact owner-ready published state; keep journal until health.
      if (
        beforeStart &&
        error.code === "MUTATION_LOCK_BUSY" &&
        (await installationReadyForConsumerStart(store, adapter))
      ) {
        const journal = await store.journal({ forSetup: true });
        const review = importServerSetupReview(journal.after.environment);
        if (review.deployment.ingress.mode === "standalone")
          verifyProductionIngressTls(review.deployment.ingress, gid);
        for (const name of [
          "api-key-pepper",
          "auth-password-pepper",
          "image-manager-token",
          "update-manager-token",
        ])
          (await keys.read(name)).fill(0);
        (await tickets.read("v1.key")).fill(0);
        return { recovered: true, pendingHealth: true };
      }
      throw error;
    }
  }
}
