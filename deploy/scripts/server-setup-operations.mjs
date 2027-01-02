import { controlled } from "./server-setup-preflight.mjs";
import { readSettingsInventory } from "./server-settings-inventory.mjs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { parseEnv } from "node:util";
import { timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import {
  authenticationChangeStatus,
  createAuthenticationChangeHost,
  requireAuthenticationOwner,
} from "./configure-authentication.mjs";
import {
  applyOwnerPreparation,
  applyAuthenticationReturn,
  applyRetainedOidcReturn,
  planAuthenticationReturn,
  planRetainedOidcReturn,
  applyServerSetupChange,
  authenticationUnits,
  confirmOidcGeneration,
  discardRetainedOidc,
  oidcRetentionStatus,
  needsOidcSecret,
  oidcSecretBinding,
  ownerPreparationFailure,
  recoverAuthenticationChange,
  requireInactiveOidcSwitch,
  requireManagedOidcSecretSlot,
  sameOidcProvider,
  serverSetupChangeReview,
  serverSetupChangeUnits,
} from "./authentication-change.mjs";
import {
  controlledServerSetupRelease,
  createInitialServerSetupHost,
} from "./server-setup-initial-host.mjs";
import {
  importServerSetupReview,
  importServerRuntimeReview,
  productionAuthenticationPlan,
  serverSetupDeploymentReviewEnvironment,
  isBrowserAuthenticationMethodEnabled,
  validateSetupOwnerRequest,
} from "../../packages/server-setup-core/src/index.mjs";
import { withHostMutationLock } from "./mutation-lock.mjs";
import {
  installationJournal,
  oidcSecretSlot,
  readSetupMachineId,
} from "./server-install-files.mjs";
import { prepareServerSetupMutationLock } from "./server-setup-prepare.mjs";
import {
  readSetupDatabase,
  readSetupRuntimeOverrides,
  setupDatabasePath,
} from "./server-setup-state.mjs";
import { runServerSetupChild } from "./server-setup-child.mjs";
import { ownerPasswordPepperPath } from "./server-setup-provision-owner.mjs";
import {
  derivePassword,
  parsePasswordHash,
  validPasswordPepper,
} from "../../packages/auth/src/password-kdf.mjs";
import { ServerSetupSecrets } from "./server-setup-secrets.mjs";
import { applicationDatabaseIdentity } from "./application-database-file.mjs";
import { backupTimer } from "./backup-schedule.mjs";
import { backupScheduleChanged } from "../../packages/server-setup-core/src/backup-schedule.mjs";
import { auditSetupChange, auditSetupRecovery } from "./server-setup-audit.mjs";
import { readSetupDiagnostics } from "./server-setup-diagnostics.mjs";
import { setupInitialBackupRetention } from "./server-setup-backup.mjs";
import { setupOutputStatus } from "./server-setup-wizard.mjs";

export { setupOutputStatus };

export async function setupHostOutputStatus() {
  const contents = await readFile(
    "/etc/latex-renderer/renderer.env",
    "utf8",
  ).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  return contents === null
    ? null
    : setupOutputStatus(importServerRuntimeReview(contents));
}

const secrets = "/etc/latex-renderer/secrets";

export async function setupOidcRetentionStatus() {
  if (process.geteuid?.() !== 0) throw new Error("Root required");
  return oidcRetentionStatus(createAuthenticationChangeHost(false).store);
}

function authenticationReviewHost(store, gid, returning = false) {
  const { uid } = applicationDatabaseIdentity();
  const secretPath = oidcSecretSlot(store.environmentPath, gid).path;
  const swapping = returning === "retained-secret";
  async function fileIdentity(path) {
    const info = await lstat(path, { bigint: true });
    return [info.dev, info.ino, info.ctimeNs].join(":");
  }
  // Only these two files acquire new identities during a retained return.
  // Pin their original identities up to the first guarded rename.
  async function readSlot() {
    return (
      await Promise.all([
        fileIdentity(secretPath),
        fileIdentity(store.oidcSecretBindingSlot().path),
      ])
    ).join("/");
  }
  async function readHost() {
    // During return the planner checks its own exact pending journal.
    if (!returning) await requireSetupIdle();
    else await installationJournal.checkSetupJournals();
    const release = await controlledServerSetupRelease();
    if (
      !uid ||
      (await realpath("/opt/latex-renderer/current")) !== release ||
      import.meta.filename !==
        join(release, "deploy/scripts/server-setup-operations.mjs") ||
      importServerRuntimeReview(await store.environment()).databasePath !==
        setupDatabasePath
    )
      throw new Error("Managed setup required");
    // Also detect replacement followed by a switch back to identical bytes.
    const files = [store.environmentPath];
    if (!swapping) files.push(secretPath);
    if (returning) files.push(store.returnSlot().path);
    const identity = [await readSetupMachineId()];
    for (const path of files) {
      const id = await fileIdentity(path).catch((error) => {
        if (returning && error.code === "ENOENT" && path === secretPath)
          return "absent";
        throw error;
      });
      identity.push(id);
    }
    return identity.join("/");
  }
  return {
    databasePath: setupDatabasePath,
    uid,
    readHost,
    ...(swapping ? { readSlot } : {}),
  };
}

// The terminal supplies only the owner ID and the two local prompts. Keep
// setup, restore and rotation excluded until the final evidence check.
export async function confirmSetupOidcGeneration(ownerId, prompts) {
  if (process.geteuid?.() !== 0) throw new Error("Root required");
  return withHostMutationLock(async () => {
    await requireSetupIdle();
    const { store, gid } = createAuthenticationChangeHost(false);
    const host = authenticationReviewHost(store, gid);
    await host.readHost();
    return confirmOidcGeneration(store, ownerId, prompts, host);
  });
}

// Internal only. Keep the lock across the provider exchange, local approval,
// publication and cleanup. No caller-supplied environment or secret slot.
export async function returnSetupAuthentication(approve, oidc) {
  if (process.geteuid?.() !== 0) throw new Error("Root required");
  return withHostMutationLock(async () => {
    await requireSetupIdle();
    const { store, host, gid } = createAuthenticationChangeHost(false);
    const review = await planAuthenticationReturn(
      store,
      authenticationReviewHost(store, gid, true),
      oidc,
      true,
    );
    return applyAuthenticationReturn(store, host, review, approve);
  });
}

export async function returnSetupRetainedOidc(approve, oidc) {
  if (process.geteuid?.() !== 0) throw new Error("Root required");
  return withHostMutationLock(async () => {
    await requireSetupIdle();
    const { store, host, gid } = createAuthenticationChangeHost(false);
    const review = await planRetainedOidcReturn(
      store,
      authenticationReviewHost(store, gid, "retained-secret"),
      oidc,
    );
    return applyRetainedOidcReturn(store, host, review, approve);
  });
}

// A distinct entry point prevents the CLI from calling an older release's
// unconditional discard operation with a prompt it would ignore.
export async function reviewSetupOidcDiscard(approve) {
  if (typeof approve !== "function") throw new Error("Approval required");
  return discardSetupOidcRetention(approve);
}

export async function discardSetupOidcRetention(approve) {
  if (process.geteuid?.() !== 0) throw new Error("Root required");
  return withHostMutationLock(async () => {
    await requireSetupIdle();
    return discardRetainedOidc(
      createAuthenticationChangeHost(false).store,
      approve,
    );
  });
}

export async function setupOperationStatus() {
  const install = await installationJournal.journal({ forSetup: true });
  const authentication = await authenticationChangeStatus();
  return {
    installation: install
      ? { id: install.id, kind: install.kind, phase: install.phase }
      : null,
    authentication,
  };
}

export async function requireSetupIdle({ allowInitialRetry = false } = {}) {
  if (!allowInitialRetry) await installationJournal.checkSetupJournals();
  const installation = allowInitialRetry
    ? await installationJournal.journal({ forSetup: true })
    : null;
  const authentication = await authenticationChangeStatus();
  if (
    authentication ||
    (installation &&
      (installation.kind !== "initial" || installation.phase !== "pending"))
  )
    throw Object.assign(
      new Error("Recover the pending setup transaction first"),
      { code: "RECOVERY_REQUIRED" },
    );
}

export async function recoverSetupOperation() {
  return recoverOperation(false);
}

async function recoverOperation(web) {
  const { installation, authentication } = await setupOperationStatus();
  if (installation) {
    // Provisioning can rewrite ACLs. Web must use an already prepared lock.
    if (!web) await prepareServerSetupMutationLock();
    const host = await createInitialServerSetupHost("auto");
    return web ? host.recoverWeb() : host.recover();
  }
  if (authentication)
    return withHostMutationLock(async () => {
      await installationJournal.checkSetupJournals();
      const { store, host } = createAuthenticationChangeHost(
        authentication.format === 2,
      );
      return auditSetupRecovery(
        authentication.format === 5
          ? "relay-https"
          : authentication.format === 3
            ? "owner"
            : "existing",
        async () => ({
          recovered: await recoverAuthenticationChange(store, host),
        }),
        { committed: authentication.phase === "committed" },
      );
    });
  return { recovered: false };
}

export async function readSetupHost({ includeInventory = false } = {}) {
  const { store, gid } = createAuthenticationChangeHost();
  const contents = await store.environment();
  const current = importServerSetupReview(contents);
  if (current.runtime.databasePath !== setupDatabasePath)
    throw new Error("Server setup requires the existing managed database path");
  return {
    current,
    ...(includeInventory
      ? { inventory: await readSettingsInventory(contents, gid) }
      : {}),
    overrides: await readSetupRuntimeOverrides(current),
    configuredEnvironment: [...contents.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(
      ([, name]) => name,
    ),
  };
}

export async function setupBackupRetention(request) {
  const run = async () => {
    if (
      import.meta.filename !==
      join(
        await controlledServerSetupRelease(),
        "deploy/scripts/server-setup-operations.mjs",
      )
    )
      throw Object.assign(new Error("The installed release changed"), {
        code: "STALE_APPROVAL",
      });
    await requireSetupIdle();
    const { current } = await readSetupHost();
    return setupInitialBackupRetention(
      request,
      Math.max(
        current.runtime.limits.minFreeStorageBytes,
        current.backupPreflight?.destinationReserveBytes ?? 0,
      ),
    );
  };
  return request?.create || request?.confirmation
    ? withHostMutationLock(run)
    : run();
}

export async function setupApprovalKey() {
  const { gid } = createAuthenticationChangeHost();
  return new ServerSetupSecrets(secrets, gid, 0, 0, true).read(
    "update-manager-token",
  );
}

function planFor(review) {
  return productionAuthenticationPlan(
    serverSetupDeploymentReviewEnvironment(review.deployment),
  );
}

function ownerReady(review) {
  try {
    readSetupDatabase(setupDatabasePath, (db) =>
      requireAuthenticationOwner(db, planFor(review)),
    );
    return true;
  } catch (error) {
    if (error.code === "OWNER_NOT_READY") return false;
    throw error;
  }
}

export function setupDiagnostics() {
  return readSetupDiagnostics({ readHost: readSetupHost, ownerReady });
}

function oidcProvider(review) {
  return review.deployment.authentication.authentication.oidc;
}

async function reviewExisting(candidate, store) {
  const before = await store.environment();
  const prepared = serverSetupChangeReview(before, candidate);
  if (oidcProvider(candidate))
    requireManagedOidcSecretSlot(store, prepared.after);
  const old = importServerSetupReview(before);
  if (candidate.operator?.managerBuilder && !old.operator?.managerBuilder) {
    const { preflightBuilder } = await import("./runtime-builder.mjs");
    await preflightBuilder();
  }
  const ready = ownerReady(candidate);
  return {
    current: old,
    overrides: await readSetupRuntimeOverrides(old),
    binding: {
      envelope: prepared.envelope,
      oidcSecret: await store.oidcSecret(),
      oidcSecretBinding: await store.oidcSecretBinding(),
      ownerReady: ready,
    },
    unchanged: prepared.unchanged,
    units: prepared.unchanged
      ? []
      : [
          ...serverSetupChangeUnits(before, prepared.after),
          ...(backupScheduleChanged(before, prepared.after)
            ? [backupTimer]
            : []),
        ],
    ownerReady: ready,
  };
}

export async function inspectSetupOperation(scope, candidate, credentials) {
  if (scope === "existing")
    return reviewExisting(candidate, createAuthenticationChangeHost().store);
  const host = await createInitialServerSetupHost(scope, { readOnly: true });
  return installationReview(await host.inspect(candidate, credentials));
}

function installationReview(reviewed) {
  return {
    ...reviewed,
    binding: { envelope: reviewed.envelope, pendingId: reviewed.pendingId },
  };
}

export async function applySetupOperation(
  scope,
  candidate,
  credentials,
  confirm,
  release,
  { reason } = {},
) {
  if (scope === "existing")
    return withHostMutationLock(async () => {
      await requireSetupIdle();
      if ((await controlledServerSetupRelease()) !== release)
        throw Object.assign(new Error("Release changed"), {
          code: "STALE_APPROVAL",
        });
      const { host, store } = createAuthenticationChangeHost();
      const reviewed = await reviewExisting(candidate, store);
      await confirm(reviewed);
      await requireSetupIdle();
      return auditSetupChange(
        { scope, candidate, reviewed, reason },
        async () => {
          await applyServerSetupChange(store, host, reviewed.binding.envelope);
          return { unchanged: reviewed.unchanged };
        },
      );
    });
  if (scope === "initial") await prepareServerSetupMutationLock();
  const host = await createInitialServerSetupHost(scope, { readOnly: true });
  return host.applyConfirmed(
    candidate,
    credentials,
    async (reviewed) => {
      await requireSetupIdle({ allowInitialRetry: scope === "initial" });
      if ((await controlledServerSetupRelease()) !== release)
        throw Object.assign(new Error("Release changed"), {
          code: "STALE_APPROVAL",
        });
      await confirm(installationReview(reviewed));
    },
    { reason },
  );
}

// The existing-host UI composes the same two reviewed operations as the CLI.
export function createExistingSetupWizardHost(
  release,
  current,
  {
    inspect = inspectSetupOperation,
    prepare = prepareSetupOwner,
    apply = applySetupOperation,
    requireIdle = requireSetupIdle,
    settings = async () => {
      const { overrides, configuredEnvironment, inventory } =
        await readSetupHost({ includeInventory: true });
      return { overrides, configuredEnvironment, inventory };
    },
  } = {},
) {
  function assertSame(expected, actual) {
    if (JSON.stringify(expected) !== JSON.stringify(actual))
      throw Object.assign(new Error("Setup settings changed after review"), {
        code: "SETTINGS_CHANGED",
      });
  }
  return Object.freeze({
    current,
    settings,
    async preview(candidate, input) {
      await requireIdle();
      const reviewed = await inspect("existing", candidate);
      const auth = candidate.deployment.authentication.authentication;
      const secretRequired = needsOidcSecret(
        oidcProvider(reviewed.current),
        auth.oidc,
        reviewed.binding.oidcSecret,
        reviewed.binding.oidcSecretBinding,
      );
      const methods = ["password", "oidc", "cloudflare-access"].filter(
        (method) => isBrowserAuthenticationMethodEnabled(auth, method),
      );
      const needsPreparation = !reviewed.ownerReady || secretRequired;
      const canOffer = Boolean(
        auth.oidcEnabled &&
        !sameOidcProvider(oidcProvider(reviewed.current), auth.oidc),
      );
      const requirements =
        needsPreparation || canOffer
          ? {
              methods: secretRequired || !needsPreparation ? ["oidc"] : methods,
              secretRequired: Boolean(secretRequired),
              canStageSecretOnly: Boolean(
                reviewed.ownerReady && auth.oidcEnabled,
              ),
            }
          : null;
      let owner;
      let preparation;
      if (input !== undefined) {
        if (!requirements) throw new Error("Owner preparation does not apply");
        preparation = validateSetupOwnerRequest(input);
        if (
          !requirements.methods.includes(preparation.method) ||
          (secretRequired && !preparation.oidcClientSecret) ||
          (preparation.secretOnly && !requirements.canStageSecretOnly)
        )
          throw new Error("Owner preparation does not meet the target policy");
        owner = await prepare(candidate, preparation);
        assertSame(reviewed.binding.envelope, owner.binding.envelope);
        assertSame(reviewed.binding.oidcSecret, owner.binding.secretBefore);
        assertSame(
          reviewed.binding.oidcSecretBinding,
          owner.binding.secretBindingBefore,
        );
        assertSame(reviewed.overrides, owner.overrides);
      }
      return {
        candidate,
        reviewed,
        owner,
        preparation,
        wizard: {
          current: reviewed.current,
          settings: { overrides: reviewed.overrides },
          requirements: needsPreparation ? requirements : null,
          optionalPreparation:
            !needsPreparation && !owner ? requirements : null,
          ready: !needsPreparation || Boolean(owner),
          unchanged: reviewed.unchanged && (!owner || owner.unchanged),
          units: [...new Set([...reviewed.units, ...(owner?.units ?? [])])],
          ownerPreparation: owner
            ? {
                method: preparation.method,
                ownerId: preparation.ownerId,
                revokesOwnerSessions: !preparation.secretOnly,
                stagesOidcSecret: owner.secretChanged,
              }
            : null,
        },
      };
    },
    async apply({ candidate, reviewed, owner, preparation }) {
      let prepared = false;
      if (owner) {
        const result = await prepare(
          candidate,
          preparation,
          (actual) => {
            assertSame(owner.binding, actual.binding);
            assertSame(reviewed.overrides, actual.overrides);
          },
          release,
        );
        prepared = !result.unchanged;
      }
      try {
        return await apply(
          "existing",
          candidate,
          undefined,
          (actual) => {
            assertSame(reviewed.binding.envelope, actual.binding.envelope);
            assertSame(reviewed.overrides, actual.overrides);
            assertSame(
              preparation?.oidcClientSecret ?? reviewed.binding.oidcSecret,
              actual.binding.oidcSecret,
            );
            assertSame(
              preparation?.oidcClientSecret
                ? oidcSecretBinding(
                    oidcProvider(candidate),
                    preparation.oidcClientSecret,
                  )
                : reviewed.binding.oidcSecretBinding,
              actual.binding.oidcSecretBinding,
            );
            if (!actual.ownerReady) throw new Error("Owner is no longer ready");
          },
          release,
        );
      } catch (cause) {
        if (!prepared) throw cause;
        throw ownerPreparationFailure("committed", cause);
      }
    },
    recover: recoverSetupOperation,
    recoverWeb: () => recoverOperation(true),
  });
}

async function reviewOwner(candidate, request, store) {
  const before = await store.environment();
  const { envelope, after } = serverSetupChangeReview(before, candidate);
  const old = importServerSetupReview(before);
  const previousOidc = oidcProvider(old);
  const auth = candidate.deployment.authentication.authentication;
  requireManagedOidcSecretSlot(store, after);
  requireInactiveOidcSwitch(previousOidc, auth.oidc);
  if (!isBrowserAuthenticationMethodEnabled(auth, request.method))
    throw new Error(
      "The preparation method must be enabled on the target review",
    );
  const secretBefore = await store.oidcSecret();
  const secretBindingBefore = await store.oidcSecretBinding();
  const secretBindingAfter = request.oidcClientSecret
    ? oidcSecretBinding(auth.oidc, request.oidcClientSecret)
    : undefined;
  const issuer = request.method === "oidc" ? auth.oidc.issuer : auth.issuer;
  const readiness = readSetupDatabase(setupDatabasePath, (db) => {
    if (
      !db
        .prepare(
          "SELECT id FROM users WHERE id=? AND role='owner' AND status='active'",
        )
        .get(request.ownerId)
    )
      return "inactive";
    const ready =
      request.method === "password"
        ? Boolean(
            db
              .prepare("SELECT 1 FROM local_credentials WHERE user_id=?")
              .get(request.ownerId),
          )
        : Boolean(
            db
              .prepare(
                "SELECT 1 FROM user_identities WHERE user_id=? AND provider=? AND issuer=?",
              )
              .get(request.ownerId, request.method, issuer),
          );
    return ready ? "prepared" : "unprepared";
  });
  const secretChanged =
    request.oidcClientSecret !== undefined &&
    (request.oidcClientSecret !== secretBefore ||
      secretBindingBefore !== secretBindingAfter);
  return {
    binding: { envelope, secretBefore, readiness, secretBindingBefore },
    overrides: await readSetupRuntimeOverrides(old),
    plan: {
      before,
      secretBefore,
      secretAfter: request.oidcClientSecret,
      secretBindingBefore,
      secretBindingAfter,
    },
    issuer,
    units:
      request.oidcClientSecret !== undefined &&
      request.oidcClientSecret !== secretBefore &&
      previousOidc
        ? authenticationUnits
        : [],
    secretChanged,
    unchanged: request.secretOnly && !secretChanged,
  };
}

function requireOwnerPreparation(reviewed, request) {
  const { readiness } = reviewed.binding;
  if (
    readiness === "inactive" ||
    (request.secretOnly && readiness !== "prepared")
  )
    throw Object.assign(
      new Error("Prepare the active Owner's target identity first"),
      {
        code: "OWNER_NOT_READY",
      },
    );
  if (!request.secretOnly && readiness === "prepared")
    throw Object.assign(
      new Error("This Owner already has the requested sign-in method"),
      {
        code: "OWNER_ALREADY_PREPARED",
      },
    );
}

export async function prepareSetupOwner(candidate, request, confirm, release) {
  request = validateSetupOwnerRequest(request);
  if (!confirm) {
    const reviewed = await reviewOwner(
      candidate,
      request,
      createAuthenticationChangeHost().store,
    );
    requireOwnerPreparation(reviewed, request);
    return reviewed;
  }
  return withHostMutationLock(async () => {
    await requireSetupIdle();
    if ((await controlledServerSetupRelease()) !== release)
      throw Object.assign(new Error("Release changed"), {
        code: "STALE_APPROVAL",
      });
    const { host, store } = createAuthenticationChangeHost(false);
    const reviewed = await reviewOwner(candidate, request, store);
    await confirm(reviewed);
    await requireSetupIdle();
    requireOwnerPreparation(reviewed, request);
    if (!reviewed.unchanged) {
      await applyOwnerPreparation(store, host, reviewed.plan, async () => {
        if (request.secretOnly) return;
        const { uid, gid } = applicationDatabaseIdentity();
        if (![uid, gid].every((id) => Number.isSafeInteger(id) && id > 0))
          throw new Error("Invalid Owner provisioning identity");
        return provisionSetupOwner(release, request, reviewed.issuer);
      });
    }
    return { unchanged: reviewed.unchanged };
  });
}

function activeOwnerVersion(database, ownerId) {
  return database
    .prepare(
      "SELECT security_version FROM users WHERE id=? AND role='owner' AND status='active'",
    )
    .get(ownerId)?.security_version;
}

export async function provisionSetupOwner(
  release,
  request,
  issuer,
  {
    runChild = runServerSetupChild,
    databasePath = setupDatabasePath,
    pepperPath = ownerPasswordPepperPath,
  } = {},
) {
  const { ownerId, method } = request;
  const password = method === "password";
  const credential = password
    ? { loginName: request.loginName.toLowerCase(), password: request.password }
    : { issuer, subject: request.subject };
  const version = readSetupDatabase(databasePath, (db) =>
    activeOwnerVersion(db, ownerId),
  );
  if (version === undefined) throw new Error("Active Owner is missing");
  let childFailure;
  try {
    await runChild(
      "/usr/sbin/runuser",
      [
        "-u",
        "latex-renderer",
        "--",
        "/usr/local/bin/node",
        join(release, "deploy/scripts/server-setup-provision-owner.mjs"),
      ],
      JSON.stringify({ ownerId, method, ...credential }),
      { timeoutMs: 60_000 },
    );
  } catch (error) {
    childFailure = error;
  }
  let outcome = "indeterminate";
  try {
    const committed = readSetupDatabase(databasePath, (db) => {
      const currentVersion = activeOwnerVersion(db, ownerId);
      if (!(currentVersion > version)) return undefined;
      const credentialRow = password
        ? db
            .prepare(
              "SELECT password_hash FROM local_credentials WHERE user_id=? AND login_name=? COLLATE BINARY",
            )
            .get(ownerId, credential.loginName)
        : db
            .prepare(
              "SELECT 1 FROM user_identities WHERE user_id=? AND provider=? AND issuer=? AND subject=?",
            )
            .get(ownerId, method, issuer, credential.subject);
      return {
        credentialRow,
        unrevokedSession: db
          .prepare(
            "SELECT 1 FROM web_sessions WHERE user_id=? AND user_security_version<? AND revoked_at IS NULL LIMIT 1",
          )
          .get(ownerId, currentVersion),
      };
    });
    if (!committed?.credentialRow)
      throw new Error("Owner credential was not committed");
    outcome = "committed";
    if (childFailure) throw childFailure;
    if (committed.unrevokedSession)
      throw new Error("Owner session revocation was not committed");
    if (password) {
      const parsed = parsePasswordHash(committed.credentialRow.password_hash);
      if (!parsed) throw new Error("Invalid committed Owner password hash");
      const pepper = await readFile(pepperPath);
      try {
        if (!validPasswordPepper(pepper))
          throw new Error("Invalid password pepper");
        const actual = await derivePassword(
          request.password,
          parsed.salt,
          parsed.logN,
          pepper,
        );
        try {
          if (!timingSafeEqual(actual, parsed.hash))
            throw new Error("Committed Owner password does not match");
        } finally {
          actual.fill(0);
        }
      } finally {
        pepper.fill(0);
      }
    }
    return outcome;
  } catch (cause) {
    throw ownerPreparationFailure(outcome, cause);
  }
}

export async function setupInstallationResumeCandidate() {
  const journal = await installationJournal.journal({ forSetup: true });
  return journal?.kind === "initial" && journal.phase === "pending"
    ? importServerSetupReview(journal.after.environment)
    : null;
}

export async function readPendingInitialSetupInventory() {
  const journal = await installationJournal.journal({ forSetup: true });
  if (journal?.kind !== "initial") return undefined;
  const { gid } = createAuthenticationChangeHost();
  return readSettingsInventory(journal.after.environment, gid);
}

// Keep this adapter local to the host. It accepts no paths or environment
// from the terminal and opens the managed database only after confirmation.
export async function setupLocalRecovery(action, input) {
  if (process.geteuid?.() !== 0) throw new Error("Root required");
  return withHostMutationLock(async () => {
    await requireSetupIdle();
    const release = await controlledServerSetupRelease();
    if (
      import.meta.filename !==
        join(release, "deploy/scripts/server-setup-operations.mjs") ||
      (await realpath("/opt/latex-renderer/current")) !== release
    )
      throw new Error("Release changed");
    const entry = join(release, "apps/admin-local/dist/recovery.js");
    if ((await controlled(entry)) !== entry)
      throw new Error("Untrusted local administration module");
    const { withLocalRecovery } = await import(entry);
    const { uid, gid } = applicationDatabaseIdentity();
    const file = await lstat(setupDatabasePath);
    if (
      !file.isFile() ||
      file.nlink !== 1 ||
      !uid ||
      file.uid !== uid ||
      (await realpath(setupDatabasePath)) !== setupDatabasePath
    )
      throw new Error("Managed database required");
    const store = new ServerSetupSecrets(secrets, gid, 0, 0, true);
    const keys = { pepperId: "v1" };
    if (
      (action === "bootstrap" || action === "provisionOwner") &&
      input?.authMode === "password"
    )
      keys.password = await store.read("auth-password-pepper");
    if (action === "issueKey") {
      const settings =
        await createAuthenticationChangeHost().store.environment();
      keys.pepperId = parseEnv(settings).API_KEY_PEPPER_ID ?? "v1";
      keys.apiKey = await store.read("api-key-pepper");
    }
    try {
      return await withLocalRecovery(
        setupDatabasePath,
        keys,
        input?.password,
        (ops) => {
          switch (action) {
            case "bootstrap":
              return ops.bootstrap(input);
            case "provisionOwner":
              return ops.provisionOwner(input);
            case "enableUser":
              return ops.enableUser(input[0]);
            case "issueKey":
              return ops.issueKey(input[0]);
            case "revokeAll":
              return ops.revokeAll();
            case "listUsers":
              return ops.listUsers();
            case "diagnose":
              return ops.diagnose();
            case "repair":
              return ops.repair(input[0]);
            case "retire":
              return ops.retire(input[0], input[1]);
            case "revokeTicket":
              return ops.revokeTicket(input[0], {
                expiresAt: input[1],
                reason: input[2],
              });
            default:
              throw new Error("Invalid recovery action");
          }
        },
      );
    } finally {
      keys.password?.fill(0);
      keys.apiKey?.fill(0);
    }
  });
}
