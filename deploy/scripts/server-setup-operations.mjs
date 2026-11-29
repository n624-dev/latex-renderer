import { readFile } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import {
  authenticationChangeStatus,
  createAuthenticationChangeHost,
  requireAuthenticationOwner,
} from "./configure-authentication.mjs";
import {
  applyOwnerPreparation,
  applyServerSetupChange,
  authenticationEnvironmentHash,
  authenticationUnits,
  recoverAuthenticationChange,
  serverSetupChangeReview,
  serverSetupChangeUnits,
} from "./authentication-change.mjs";
import {
  controlledServerSetupRelease,
  createInitialServerSetupHost,
} from "./server-setup-initial-host.mjs";
import {
  importServerSetupReview,
  productionAuthenticationPlan,
  serverSetupReviewEnvironment,
  isBrowserAuthenticationMethodEnabled,
  validateSetupOwnerRequest,
} from "../../packages/server-setup-core/src/index.mjs";
import { ServerInstallStore } from "./server-install-store.mjs";
import { acquireMutationLock } from "./mutation-lock.mjs";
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
} from "../../packages/auth/src/password-kdf.mjs";
import { ServerSetupSecrets } from "./server-setup-secrets.mjs";
import { applicationDatabaseIdentity } from "./application-database-file.mjs";

const slots = [
  "environment",
  "certificate",
  "privateKey",
  "nginx",
  "oidcSecret",
  "updateEnv",
  "lanConfig",
  "lanInvitation",
];
const installationJournal = new ServerInstallStore(
  "/etc/latex-renderer/installation-transaction",
  Object.fromEntries(slots.map((name) => [name, null])),
);
const secrets = "/etc/latex-renderer/secrets";

export async function setupOperationStatus() {
  const install = await installationJournal.journal();
  const authentication = await authenticationChangeStatus();
  return {
    installation: install
      ? { id: install.id, kind: install.kind, phase: install.phase }
      : null,
    authentication,
  };
}

export async function requireSetupIdle({ allowInitialRetry = false } = {}) {
  const { installation, authentication } = await setupOperationStatus();
  if (
    authentication ||
    (installation &&
      !(
        allowInitialRetry &&
        installation.kind === "initial" &&
        installation.phase === "pending"
      ))
  )
    throw Object.assign(
      new Error("Recover the pending setup transaction first"),
      { code: "RECOVERY_REQUIRED" },
    );
}

async function withLock(operation) {
  const lock = await acquireMutationLock();
  try {
    return await operation();
  } finally {
    await lock.release();
  }
}

export async function recoverSetupOperation() {
  const { installation, authentication } = await setupOperationStatus();
  if (installation) {
    await prepareServerSetupMutationLock();
    return (await createInitialServerSetupHost("auto")).recover();
  }
  if (authentication)
    return withLock(async () => {
      const { store, host } = createAuthenticationChangeHost(
        authentication.format === 2,
      );
      return { recovered: await recoverAuthenticationChange(store, host) };
    });
  return { recovered: false };
}

export async function readSetupHost() {
  const { store } = createAuthenticationChangeHost();
  const contents = await store.environment();
  const current = importServerSetupReview(contents);
  if (current.runtime.databasePath !== setupDatabasePath)
    throw new Error("Server setup requires the existing managed database path");
  return {
    current,
    overrides: await readSetupRuntimeOverrides(current.runtime.limits),
    configuredEnvironment: [...contents.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(
      ([, name]) => name,
    ),
  };
}

export async function setupApprovalKey() {
  const { gid } = createAuthenticationChangeHost();
  return new ServerSetupSecrets(secrets, gid, 0, 0, true).read(
    "update-manager-token",
  );
}

function planFor(review) {
  return productionAuthenticationPlan(serverSetupReviewEnvironment(review));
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

function oidcProvider(review) {
  return review.deployment.authentication.authentication.oidc;
}

function sameOidcProvider(previous, target) {
  return (
    previous?.issuer === target?.issuer &&
    previous?.clientId === target?.clientId
  );
}

function oidcSecretBinding(review, secret) {
  const { issuer, clientId } = oidcProvider(review);
  return authenticationEnvironmentHash(
    JSON.stringify([issuer, clientId, secret]),
  );
}

function requireInactiveOidcSwitch(previous, target) {
  if (previous && target && !sameOidcProvider(previous, target))
    throw Object.assign(new Error("Active OIDC provider differs"), {
      code: "ACTIVE_OIDC_PROVIDER",
    });
}

function needsOidcSecret(candidate, reviewed) {
  const target = oidcProvider(candidate);
  const previous = oidcProvider(reviewed.current);
  requireInactiveOidcSwitch(previous, target);
  // Legacy installs have a raw secret slot. Only an active matching policy
  // can identify its provider. Staging while disabled records the binding.
  if (!target) return false;
  const { oidcSecret, oidcSecretBinding: binding } = reviewed.binding;
  return (
    !oidcSecret ||
    (binding == null
      ? !sameOidcProvider(previous, target)
      : binding !== oidcSecretBinding(candidate, oidcSecret))
  );
}

async function reviewExisting(candidate, store) {
  const before = await store.environment();
  const prepared = serverSetupChangeReview(before, candidate);
  const old = importServerSetupReview(before);
  const ready = ownerReady(candidate);
  return {
    current: old,
    overrides: await readSetupRuntimeOverrides(old.runtime.limits),
    binding: {
      envelope: prepared.envelope,
      oidcSecret: await store.oidcSecret(),
      oidcSecretBinding: await store.oidcSecretBinding(),
      ownerReady: ready,
    },
    unchanged: prepared.unchanged,
    units: prepared.unchanged
      ? []
      : serverSetupChangeUnits(before, prepared.after),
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
) {
  if (scope === "existing")
    return withLock(async () => {
      await requireSetupIdle();
      if ((await controlledServerSetupRelease()) !== release)
        throw Object.assign(new Error("Release changed"), {
          code: "STALE_APPROVAL",
        });
      const { host, store } = createAuthenticationChangeHost();
      const reviewed = await reviewExisting(candidate, store);
      if (needsOidcSecret(candidate, reviewed))
        throw Object.assign(new Error("Stage the target OIDC secret first"), {
          code: "OIDC_SECRET_REQUIRED",
        });
      await confirm(reviewed);
      await applyServerSetupChange(store, host, reviewed.binding.envelope);
      return { unchanged: reviewed.unchanged };
    });
  if (scope === "initial") await prepareServerSetupMutationLock();
  const host = await createInitialServerSetupHost(scope, { readOnly: true });
  return host.applyConfirmed(candidate, credentials, async (reviewed) => {
    await requireSetupIdle({ allowInitialRetry: scope === "initial" });
    if ((await controlledServerSetupRelease()) !== release)
      throw Object.assign(new Error("Release changed"), {
        code: "STALE_APPROVAL",
      });
    await confirm(installationReview(reviewed));
  });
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
      const { overrides, configuredEnvironment } = await readSetupHost();
      return { overrides, configuredEnvironment };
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
      const secretRequired = needsOidcSecret(candidate, reviewed);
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
                ? oidcSecretBinding(candidate, preparation.oidcClientSecret)
                : reviewed.binding.oidcSecretBinding,
              actual.binding.oidcSecretBinding,
            );
            if (!actual.ownerReady) throw new Error("Owner is no longer ready");
          },
          release,
        );
      } catch (cause) {
        if (!prepared) throw cause;
        throw Object.assign(
          new Error("Owner preparation committed before cutover failed", {
            cause,
          }),
          {
            code: "OWNER_PREPARATION_COMMITTED",
          },
        );
      }
    },
    recover: recoverSetupOperation,
  });
}

async function reviewOwner(candidate, request, store) {
  const before = await store.environment();
  const { envelope } = serverSetupChangeReview(before, candidate);
  const old = importServerSetupReview(before);
  const auth = candidate.deployment.authentication.authentication;
  if (!isBrowserAuthenticationMethodEnabled(auth, request.method))
    throw new Error(
      "The preparation method must be enabled on the target review",
    );
  const secretBefore = await store.oidcSecret();
  const secretBindingBefore = await store.oidcSecretBinding();
  const secretBindingAfter = request.oidcClientSecret
    ? oidcSecretBinding(candidate, request.oidcClientSecret)
    : undefined;
  const previousOidc = oidcProvider(old);
  if (secretBindingAfter) requireInactiveOidcSwitch(previousOidc, auth.oidc);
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
    overrides: await readSetupRuntimeOverrides(old.runtime.limits),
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
  return withLock(async () => {
    await requireSetupIdle();
    if ((await controlledServerSetupRelease()) !== release)
      throw Object.assign(new Error("Release changed"), {
        code: "STALE_APPROVAL",
      });
    const { host, store } = createAuthenticationChangeHost(false);
    const reviewed = await reviewOwner(candidate, request, store);
    await confirm(reviewed);
    requireOwnerPreparation(reviewed, request);
    if (!reviewed.unchanged) {
      await applyOwnerPreparation(store, host, reviewed.plan, async () => {
        if (request.secretOnly) return;
        const { uid, gid } = applicationDatabaseIdentity();
        if (![uid, gid].every((id) => Number.isSafeInteger(id) && id > 0))
          throw new Error("Invalid Owner provisioning identity");
        await provisionSetupOwner(release, request, reviewed.issuer);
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

  const committed = readSetupDatabase(databasePath, (db) => {
    const currentVersion = activeOwnerVersion(db, ownerId);
    if (
      !(currentVersion > version) ||
      db
        .prepare(
          "SELECT 1 FROM web_sessions WHERE user_id=? AND user_security_version<? AND revoked_at IS NULL LIMIT 1",
        )
        .get(ownerId, currentVersion)
    )
      return undefined;
    return password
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
  });
  if (!committed)
    throw new Error("Owner credential or session revocation was not committed");
  if (password) {
    const parsed = parsePasswordHash(committed.password_hash);
    if (!parsed) throw new Error("Invalid committed Owner password hash");
    const pepper = await readFile(pepperPath);
    try {
      if (pepper.length !== 32) throw new Error("Invalid password pepper");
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
}

export async function setupInstallationResumeCandidate() {
  const journal = await installationJournal.journal();
  return journal?.kind === "initial" && journal.phase === "pending"
    ? importServerSetupReview(journal.after.environment)
    : null;
}
