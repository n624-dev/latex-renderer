import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  importServerSetupDeploymentReview,
  parseEnvironmentFile,
  productionAuthenticationPlan,
  validateServerSetupAuthenticationReview,
} from "../../packages/server-setup-core/src/index.mjs";
import { authenticationOwnerReadiness } from "./authentication-owner-readiness.mjs";
import { readSetupDatabase } from "./server-setup-state.mjs";
import { oidcSecretSlot } from "./server-install-files.mjs";
import {
  databaseIdentity,
  observeOidcOwner,
  oidcReviewWindow,
  reviewOwnerLogin,
} from "./oidc-confirmation.mjs";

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

export const returnLimit = 128 * 1024;
export const digestPattern = /^[a-f0-9]{64}$/;
const isDigest = (value) =>
  typeof value === "string" && digestPattern.test(value);
const digest = (value) => authenticationEnvironmentHash(JSON.stringify(value));
const fileHash = (contents) =>
  contents === null ? null : authenticationEnvironmentHash(contents);
const policy = (contents) =>
  importServerSetupDeploymentReview(contents).authentication;

function requireEvidence(valid) {
  if (!valid) throw new Error("Invalid authentication return evidence");
}

const keysOf = (value) => Object.keys(value).sort().join(",");

function checkedSecret(provider, secret, binding) {
  requireEvidence(
    provider &&
      typeof secret === "string" &&
      Buffer.byteLength(secret) <= 16 * 1024 &&
      secret.trim().length >= 16 &&
      secret.trim().length <= 4096 &&
      binding === oidcSecretBinding(provider, secret),
  );
}

const validTime = (value) =>
  typeof value === "string" &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;

// Reusing the same secret later must not make an older sign-in count again.
function activation(binding) {
  return {
    id: randomUUID(),
    binding,
    activatedAt: new Date().toISOString(),
    confirmation: null,
  };
}

function checkGeneration(generation, binding) {
  requireEvidence(
    keysOf(generation) === "activatedAt,binding,confirmation,id" &&
      typeof generation.id === "string" &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        generation.id,
      ) &&
      isDigest(binding) &&
      generation.binding === binding &&
      validTime(generation.activatedAt),
  );
  const proof = generation.confirmation;
  if (proof === null) return;
  requireEvidence(
    keysOf(proof) === "at,generationId,policy,policySha256" &&
      proof.generationId === generation.id &&
      validTime(proof.at) &&
      Date.parse(proof.at) > Date.parse(generation.activatedAt) &&
      isDeepStrictEqual(
        proof.policy,
        validateServerSetupAuthenticationReview(proof.policy),
      ) &&
      proof.policy.authentication.oidc &&
      proof.policySha256 === digest(proof.policy),
  );
}

function checkRetained(retained, previous) {
  const { generation, secret, since } = retained;
  requireEvidence(
    keysOf(retained) === "generation,secret,since" && validTime(since),
  );
  checkGeneration(generation, generation.binding);
  const provider = generation.confirmation?.policy.authentication.oidc;
  requireEvidence(
    provider && sameOidcProvider(previous.authentication.oidc, provider),
  );
  checkedSecret(provider, secret, generation.binding);
}

// A return record is private input. Never propagate parser errors containing
// fragments of it, even to a root-only status or recovery caller.
function parseRecord(contents) {
  try {
    const record = JSON.parse(contents);
    const { approval, previous, currentSha256, credentials, retained } = record;
    requireEvidence(
      ["oidc", "pepperSha256", "oidc,pepperSha256", ""].includes(
        keysOf(credentials),
      ) && credentials.constructor === Object,
    );
    if (Object.hasOwn(credentials, "pepperSha256"))
      requireEvidence(isDigest(credentials.pepperSha256));
    if (Object.hasOwn(credentials, "oidc"))
      requireEvidence(
        keysOf(credentials.oidc) === "binding,bound" &&
          isDigest(credentials.oidc.binding) &&
          typeof credentials.oidc.bound === "boolean",
      );
    const tracked = record.format === 3 || record.format === "tracking";
    if (tracked && record.generation !== null)
      checkGeneration(record.generation, credentials.oidc?.binding);
    if (record.format === "invalidated" || record.format === "tracking") {
      requireEvidence(
        keysOf(record) ===
          (tracked
            ? "credentials,current,format,generation"
            : "credentials,current,format") &&
          isDeepStrictEqual(
            record.current,
            validateServerSetupAuthenticationReview(record.current),
          ),
      );
      return {
        ...record,
        currentSha256: digest(record.current),
        retained: null,
      };
    }
    requireEvidence(
      (record.format === 2 || record.format === 3) &&
        keysOf(record) ===
          (tracked
            ? "approval,credentials,currentSha256,format,generation,previous,retained"
            : "approval,credentials,currentSha256,format,previous,retained") &&
        keysOf(approval) === "baseSha256,candidateSha256,format" &&
        [1, 2, 3].includes(approval.format) &&
        isDigest(approval.baseSha256) &&
        isDigest(approval.candidateSha256) &&
        isDigest(currentSha256) &&
        isDeepStrictEqual(
          previous,
          validateServerSetupAuthenticationReview(previous),
        ),
    );
    if (approval.format === 3)
      requireEvidence(
        previous.authentication.oidc &&
          credentials.oidc?.bound &&
          currentSha256 === digest(previous) &&
          approval.baseSha256 === approval.candidateSha256,
      );
    if (tracked && retained !== null) {
      requireEvidence(
        record.generation && retained.generation.id !== record.generation.id,
      );
      checkRetained(retained, previous);
    } else if (retained !== null) {
      // Older records have no owner sign-in proof. They can be discarded
      // but their secret cannot be carried to a new generation.
      checkedSecret(
        previous.authentication.oidc,
        retained.secret,
        retained.binding,
      );
      requireEvidence(
        keysOf(retained) === "binding,policySha256,secret,since" &&
          credentials.oidc &&
          retained.policySha256 === digest(previous) &&
          typeof retained.since === "string" &&
          new Date(retained.since).toISOString() === retained.since,
      );
    }
    return record;
  } catch {
    throw new Error("Invalid authentication return record");
  }
}

async function liveCredentials(store, before, previous, current, changed) {
  const credentials = {};
  const provider = current.oidc ?? previous.oidc;
  let secret;
  if (provider) {
    requireManagedOidcSecretSlot(store, before);
    requireInactiveOidcSwitch(previous.oidc, current.oidc);
    secret = await store.oidcSecret();
    const binding = await store.oidcSecretBinding();
    if (needsOidcSecret(previous.oidc, provider, secret, binding))
      throw Object.assign(new Error("Stage the target OIDC secret first"), {
        code: "OIDC_SECRET_REQUIRED",
      });
    const effective = binding ?? oidcSecretBinding(provider, secret);
    if (changed) checkedSecret(provider, secret, effective);
    credentials.oidc = { binding: effective, bound: binding !== null };
  }
  if (changed && (previous.passwordEnabled || current.passwordEnabled))
    credentials.pepperSha256 = await store.passwordPepperHash(before);
  return { credentials, secret };
}

function returnContents(journal) {
  const { format, before, after, returnChange } = journal;
  if (journal.retainedReturn)
    return JSON.stringify({
      format: "tracking",
      current: policy(after),
      credentials: returnChange.credentials,
      generation: returnChange.generation,
    });
  const tracked = Object.hasOwn(returnChange, "generation");
  const contents = JSON.stringify({
    format: tracked ? 3 : 2,
    approval: {
      format,
      baseSha256: authenticationEnvironmentHash(before),
      candidateSha256: authenticationEnvironmentHash(after),
    },
    previous: policy(before),
    currentSha256: digest(policy(after)),
    credentials: returnChange.credentials,
    ...(tracked ? { generation: returnChange.generation } : {}),
    retained: returnChange.retained,
  });
  requireEvidence(Buffer.byteLength(contents) <= returnLimit);
  return contents;
}

// This comparison is only for credential continuity. Return approval still
// covers the exact address. Never rebind an older policy to the new origin.
function matchesPolicy(record, current) {
  if (digest(current) === record.currentSha256) return true;
  // Both profiles are validated. Apart from mode, deployment contains only
  // the origin and its renderer and optional Admin API URLs.
  // Ingress can add the Admin API URL but preserves it once published.
  const { deployment } = record.current ?? record.previous;
  return (
    current.deployment.mode === deployment.mode &&
    current.deployment.publicOrigin !== deployment.publicOrigin &&
    (!deployment.adminApiUrl || current.deployment.adminApiUrl !== undefined) &&
    digest({ ...current, deployment }) === record.currentSha256
  );
}

function checkContinuity(record, current, credentials) {
  const auth = current.authentication;
  const proof = record.generation?.confirmation;
  requireEvidence(
    matchesPolicy(record, current) &&
      record.credentials.oidc?.binding === credentials.oidc.binding &&
      (!auth.passwordEnabled ||
        record.credentials.pepperSha256 === credentials.pepperSha256) &&
      (!proof || sameOidcProvider(auth.oidc, proof.policy.authentication.oidc)),
  );
}

export async function prepareReturnChange(store, journal) {
  const previous = policy(journal.before);
  const current = policy(journal.after);
  const rotation = journal.format === 3;
  if (rotation) {
    if (!previous.authentication.oidc) return;
    checkedSecret(
      previous.authentication.oidc,
      journal.secretAfter,
      journal.secretBindingAfter,
    );
    if (journal.secretBefore === journal.secretAfter) return;
  }
  const changed =
    rotation ||
    !isDeepStrictEqual(previous.authentication, current.authentication);
  const { credentials, secret } = await liveCredentials(
    store,
    journal.before,
    previous.authentication,
    current.authentication,
    changed,
  );
  if (!changed) return;
  const contents = await store.readReturn();
  const prior = contents === null ? null : parseRecord(contents);
  let generation = null;
  let retained = null;
  if (previous.authentication.oidc && prior) {
    checkContinuity(prior, previous, credentials);
    if (current.authentication.oidc && prior.generation) {
      // A policy edit cannot certify a secret. Only retire the outgoing
      // generation on rotation if an owner actually signed in with it.
      generation = rotation ? null : prior.generation;
      retained =
        rotation && prior.generation.confirmation
          ? {
              generation: prior.generation,
              secret,
              since: new Date().toISOString(),
            }
          : prior.retained;
    }
  }
  if (rotation) {
    requireEvidence(
      secret === journal.secretBefore &&
        journal.secretBindingBefore ===
          (credentials.oidc.bound ? credentials.oidc.binding : null),
    );
    credentials.oidc = { binding: journal.secretBindingAfter, bound: true };
  }
  journal.returnChange = {
    credentials,
    generation,
    retained,
    replacesSha256: fileHash(contents),
  };
}

// Start the evidence window only after the new slot and consumers are live.
// Persist its ID and time once, including when recovery publishes the record.
export async function commitCutover(store, journal, beforeRename) {
  if (journal.policyReturn) {
    requireEvidence(
      isDeepStrictEqual(await store.journal(), {
        ...journal,
        phase: "pending",
      }),
    );
    await checkCutoverEvidence(store, journal);
  }
  const change = journal.returnChange;
  if (change) {
    await checkCutoverEvidence(store, journal);
    if (!change.generation && policy(journal.after).authentication.oidc)
      change.generation = activation(change.credentials.oidc.binding);
    change.recordSha256 = authenticationEnvironmentHash(
      returnContents(journal),
    );
  }
  await store.saveJournal(journal, beforeRename);
}

export function checkedReturnChange(journal) {
  const change = journal.returnChange;
  requireEvidence(
    journal.phase === "committed" &&
      change &&
      [
        "credentials,recordSha256,replacesSha256,retained",
        "credentials,generation,recordSha256,replacesSha256,retained",
      ].includes(keysOf(change)) &&
      (change.replacesSha256 === null || isDigest(change.replacesSha256)),
  );
  const contents = returnContents(journal);
  requireEvidence(
    authenticationEnvironmentHash(contents) === change.recordSha256,
  );
  const record = parseRecord(contents);
  const current = policy(journal.after).authentication;
  if (journal.retainedReturn) {
    requireEvidence(
      change.replacesSha256 === journal.retainedReturn &&
        change.retained === null &&
        record.format === "tracking" &&
        current.oidc &&
        record.credentials.oidc?.bound &&
        record.generation?.confirmation === null,
    );
    return contents;
  }
  if (record.format === 3) {
    requireEvidence(Boolean(current.oidc) === Boolean(record.generation));
    if (journal.format === 3 || !record.previous.authentication.oidc)
      requireEvidence(!record.generation?.confirmation);
  }
  if (journal.format === 3) {
    requireEvidence(
      journal.secretBefore !== journal.secretAfter &&
        record.credentials.oidc.binding === journal.secretBindingAfter,
    );
    checkedSecret(
      current.oidc,
      journal.secretBefore,
      journal.secretBindingBefore ??
        oidcSecretBinding(current.oidc, journal.secretBefore),
    );
    checkedSecret(
      current.oidc,
      journal.secretAfter,
      journal.secretBindingAfter,
    );
  } else
    requireEvidence(
      !isDeepStrictEqual(record.previous.authentication, current),
    );
  if (!current.oidc) requireEvidence(record.retained === null);
  return contents;
}

export async function checkCutoverEvidence(
  store,
  journal,
  expectedHash = journal.policyReturn?.recordSha256 ??
    journal.returnChange?.replacesSha256,
) {
  if (!journal.returnChange && !journal.policyReturn) return;
  if (journal.format === 3)
    requireEvidence((await store.environment()) === journal.before);
  const { credentials } = await liveCredentials(
    store,
    journal.before,
    policy(journal.before).authentication,
    policy(journal.after).authentication,
    true,
  );
  requireEvidence(
    (journal.policyReturn
      ? digest(credentials) === journal.policyReturn.credentialsSha256
      : isDeepStrictEqual(credentials, journal.returnChange.credentials)) &&
      (await store.returnHash()) === expectedHash,
  );
}

// Check both sides of the rename. A retry after a failed directory sync can
// find either generation. An unrelated replacement must never be overwritten.
async function publish(store, change, contents, verify) {
  await store.sync(store.root);
  if ((await store.returnHash()) !== change.recordSha256)
    await store.saveReturn(contents, () => verify(change.replacesSha256));
  await verify(change.recordSha256);
  await store.clear();
}

export async function finishCutover(store, journal) {
  if (journal.policyReturn) {
    // Commit is also durable intent to remove exactly this record. Never
    // publish the outgoing policy as a new generation, even after restart.
    requireEvidence(journal.phase === "committed");
    const change = {
      replacesSha256: journal.policyReturn.recordSha256,
      recordSha256: null,
    };
    return publish(store, change, null, async (expectedHash) => {
      requireEvidence(
        isDeepStrictEqual(await store.journal(), journal) &&
          (await store.environment()) === journal.after,
      );
      if (expectedHash !== null) {
        const record = parseRecord(await store.readReturn());
        requireEvidence(
          record.approval &&
            record.approval.format !== 3 &&
            record.currentSha256 === digest(policy(journal.before)) &&
            isDeepStrictEqual(record.previous, policy(journal.after)),
        );
      }
      await checkCutoverEvidence(store, journal, expectedHash);
    });
  }
  if (!journal.returnChange) return store.clear();
  const contents = checkedReturnChange(journal);
  await publish(store, journal.returnChange, contents, async (expectedHash) => {
    if (journal.retainedReturn) {
      requireEvidence(isDeepStrictEqual(await store.journal(), journal));
      if (expectedHash === journal.retainedReturn) {
        const reviewed = await store.readReturn();
        requireEvidence(fileHash(reviewed) === expectedHash);
        const record = parseRecord(reviewed);
        requireRetainedRotation(record, policy(journal.before));
        const { generation } = journal.returnChange;
        requireEvidence(
          record.retained.generation.binding === generation.binding &&
            generation.id !== record.retained.generation.id &&
            generation.id !== record.generation.id,
        );
      }
    }
    requireEvidence((await store.environment()) === journal.after);
    await checkCutoverEvidence(store, journal, expectedHash);
  });
}

async function liveSnapshot(store, record) {
  requireEvidence(!(await store.journal()));
  const contents = await store.environment();
  const current = policy(contents);
  const auth = current.authentication;
  requireEvidence(auth.oidc);
  const { credentials } = await liveCredentials(
    store,
    contents,
    auth,
    auth,
    true,
  );
  if (record) checkContinuity(record, current, credentials);
  return { current, credentials, environmentSha256: fileHash(contents) };
}

function requireRetainedRotation(record, current) {
  requireEvidence(
    record.format === 3 &&
      record.approval.format === 3 &&
      record.retained &&
      isDeepStrictEqual(
        record.retained.generation.confirmation.policy,
        record.previous,
      ) &&
      isDeepStrictEqual(record.previous, current),
  );
}

// Only the recorded change decides which credential to use. A policy edit
// can carry an older retained generation that belongs to a different policy.
async function returnTarget(store, build, pending = null) {
  requireEvidence(isDeepStrictEqual(await store.journal(), pending));
  const contents = await store.readReturn();
  const record = parseRecord(contents);
  const { previous, approval } = record;
  const before = await store.environment();
  const current = policy(before);
  requireEvidence(
    approval &&
      digest(current) === record.currentSha256 &&
      isDeepStrictEqual(current.deployment, previous.deployment) &&
      (record.format !== 3 ||
        Boolean(current.authentication.oidc) === Boolean(record.generation)) &&
      (current.authentication.oidc || !record.retained),
  );
  const rotation = approval.format === 3;
  if (rotation) {
    requireRetainedRotation(record, current);
  } else {
    requireEvidence(
      typeof build === "function" &&
        approval.baseSha256 !== approval.candidateSha256 &&
        !isDeepStrictEqual(previous.authentication, current.authentication),
    );
  }
  // Historical full-file hashes describe the cutover, not the environment
  // now. Rebuild just the authentication lines on top of today's settings.
  const after = rotation ? before : build(before, previous).after;
  requireEvidence(isDeepStrictEqual(policy(after), previous));
  const { credentials, secret } = await liveCredentials(
    store,
    after,
    current.authentication,
    previous.authentication,
    true,
  );
  requireEvidence(
    isDeepStrictEqual(credentials, record.credentials) &&
      (!previous.authentication.oidc || credentials.oidc?.bound),
  );
  if (current.authentication.oidc)
    checkContinuity(record, current, credentials);
  const recordSha256 = fileHash(contents);
  requireEvidence((await store.returnHash()) === recordSha256);
  let swap;
  if (rotation) {
    const retained = record.retained;
    requireEvidence(secret.trim() !== retained.secret.trim());
    swap = {
      before,
      after: before,
      secretBefore: secret,
      secretAfter: retained.secret,
      secretBindingBefore: credentials.oidc.binding,
      secretBindingAfter: retained.generation.binding,
      retainedReturn: recordSha256,
    };
  }
  return {
    kind: rotation ? "retained-secret" : "policy",
    target: previous,
    plan: productionAuthenticationPlan(parseEnvironmentFile(after)),
    secret: rotation ? record.retained.secret : secret,
    swap,
    credentials,
    evidence: {
      recordSha256,
      environmentSha256: fileHash(before),
      candidateSha256: fileHash(after),
      credentialsSha256: digest(credentials),
    },
  };
}

// The caller holds the host mutation lock through the last recheck. Only
// the authentication-change adapter supplies the existing policy builder.
async function reviewReturn(
  store,
  host,
  oidc,
  { build, expectedHash, expectedKind },
) {
  const hostId = await host.readHost();
  const slotId = await host.readSlot?.();
  const database = databaseIdentity(host);
  const { kind, target, plan, secret, evidence, swap, credentials } =
    await returnTarget(store, build);
  if (expectedKind) requireEvidence(kind === expectedKind);
  if (expectedHash !== undefined)
    requireEvidence(
      kind === "retained-secret" && evidence.recordSha256 === expectedHash,
    );
  const { prompt, checkTime, remainingMs } = oidcReviewWindow();
  function requireOwner(db) {
    requireEvidence(authenticationOwnerReadiness(db, plan).ready);
  }
  async function verify(pending, installed) {
    checkTime();
    requireEvidence(
      hostId === (await host.readHost()) &&
        isDeepStrictEqual(database, databaseIdentity(host)),
    );
    if (installed) {
      // Between the two renames only the secret has moved. Keep checking
      // the original review, allowing exactly the intended slot transition.
      requireEvidence(
        swap &&
          isDeepStrictEqual(await store.journal(), pending) &&
          (await store.environment()) === swap.before &&
          (await store.returnHash()) === evidence.recordSha256 &&
          (await store.oidcSecret()) === swap.secretAfter &&
          (await store.oidcSecretBinding()) ===
            (installed === "secret"
              ? swap.secretBindingBefore
              : swap.secretBindingAfter) &&
          (!credentials.pepperSha256 ||
            (await store.passwordPepperHash(swap.before)) ===
              credentials.pepperSha256),
      );
    } else
      requireEvidence(
        slotId === (await host.readSlot?.()) &&
          isDeepStrictEqual(
            evidence,
            (await returnTarget(store, build, pending)).evidence,
          ),
      );
    checkTime();
  }
  if (!plan.oidcEnabled) {
    async function localCheck(pending) {
      await verify(pending);
      readSetupDatabase(host.databasePath, requireOwner);
      requireEvidence(isDeepStrictEqual(database, databaseIdentity(host)));
      checkTime();
    }
    await localCheck();
    return {
      kind,
      authMode: plan.authMode,
      recheck: localCheck,
      evidence,
      target,
      prompt,
    };
  }
  // Ask for an owner only once the locked destination requires OIDC. The
  // prompt shares the review deadline and receives no destination data.
  const { ownerId, interact } =
    typeof oidc === "function" ? await prompt(oidc) : oidc;
  requireEvidence(
    typeof ownerId === "string" &&
      ownerId.length > 0 &&
      typeof interact === "function" &&
      process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0",
  );
  const { issuer, clientId, allowedAlgorithms } = target.authentication.oidc;
  const owner = await observeOidcOwner(host, ownerId, issuer);
  async function recheck(pending, installed) {
    await owner.inspect(() => verify(pending, installed), requireOwner);
    checkTime();
  }

  // Keep unrelated setup and boot recovery independent of the built client.
  const { OidcClient } = await import("../../packages/auth/dist/oidc.js");
  const client = new OidcClient({
    stateNamespace: "recovery",
    issuer,
    clientId,
    algorithms: allowedAlgorithms,
    publicOrigin: target.deployment.publicOrigin,
    // As in runtime-builder, strip file padding only after binding raw bytes.
    clientSecret: secret.trim(),
  });
  await recheck();
  const { authorizationUrl, state: expectedState } = await client.begin();
  const controller = new globalThis.AbortController();
  let response;
  try {
    response = await prompt(() =>
      interact(authorizationUrl, controller.signal, {
        state: expectedState,
        issuer,
        remainingMs,
      }),
    );
  } finally {
    controller.abort();
  }
  requireEvidence(keysOf(response) === "code,state,stateCookie");
  const { code, state, stateCookie } = response;
  requireEvidence(
    typeof code === "string" &&
      typeof state === "string" &&
      typeof stateCookie === "string",
  );
  await recheck();
  const { identity } = await client.callback({
    code,
    state,
    stateCookie,
    strictTokenResponse: true,
  });
  requireEvidence(
    identity.issuer === issuer &&
      identity.subject === owner.baseline.identity.subject &&
      (identity.payload.azp === undefined || identity.payload.azp === clientId),
  );
  const expires = Date.parse(identity.expiresAt);
  async function accepted(pending, installed) {
    await recheck(pending, installed);
    requireEvidence(Date.now() < expires);
  }
  await accepted();
  return {
    kind,
    authMode: plan.authMode,
    recheck: accepted,
    swap,
    credentials,
    evidence,
    target,
    prompt,
  };
}

// A non-global symbol is local to this process. Its value cannot be supplied
// by the browser, serialized into a journal or reconstructed from a digest.
const acceptances = new WeakMap();
const acceptanceFailure = () => new Error("Retained OIDC verification failed");

// The future caller holds the host mutation lock from review through use.
// The reviewed file pins both generation IDs, the original confirmation,
// the exact secret bytes and the complete target policy.
export async function verifyRetainedOidc(
  store,
  recordSha256,
  ownerId,
  host,
  interact,
) {
  try {
    requireEvidence(isDigest(recordSha256));
    const { recheck } = await reviewReturn(
      store,
      host,
      { ownerId, interact },
      { expectedHash: recordSha256 },
    );
    const proof = Symbol();
    acceptances.set(proof, { store, recordSha256, ownerId, recheck });
    return proof;
  } catch {
    // Includes callback transport errors, which can contain the callback URL.
    throw acceptanceFailure();
  }
}

export async function consumeRetainedOidc(store, recordSha256, ownerId, proof) {
  const review = acceptances.get(proof);
  acceptances.delete(proof);
  try {
    requireEvidence(
      review &&
        review.store === store &&
        review.recordSha256 === recordSha256 &&
        review.ownerId === ownerId,
    );
    await review.recheck();
  } catch {
    throw acceptanceFailure();
  }
}

// Object identity is the review handle. A copy of the two safe summary
// fields carries no authority. No file contents or hashes leave the review.
const plans = new WeakMap();
const planFailure = () => new Error("Authentication return review failed");

export async function prepareAuthenticationReturn(
  store,
  host,
  oidc,
  build,
  expectedKind,
) {
  try {
    const plan = await reviewReturn(store, host, oidc, {
      build,
      expectedKind,
    });
    const { kind, authMode } = plan;
    const review = Object.freeze({ kind, authMode });
    plans.set(review, { store, build, ...plan });
    return review;
  } catch {
    throw planFailure();
  }
}

async function takeReview(store, review, kind, build) {
  const plan = plans.get(review);
  plans.delete(review);
  try {
    requireEvidence(plan && plan.store === store);
    if (kind)
      requireEvidence(
        plan.kind === kind &&
          typeof build === "function" &&
          plan.build === build,
      );
    await plan.recheck();
    return plan;
  } catch {
    throw planFailure();
  }
}

export async function consumeAuthenticationReturnReview(store, review) {
  await takeReview(store, review);
}

async function approvedReturn(store, review, kind, build, approve) {
  const plan = await takeReview(store, review, kind, build);
  if ((await plan.prompt(() => approve(review))) !== review) return null;
  await plan.recheck();
  return plan;
}

// Only the transaction adapter can turn the private plan into a cutover.
export async function takePolicyReturn(store, review, build, approve) {
  const plan = await approvedReturn(store, review, "policy", build, approve);
  if (!plan) return null;
  const { target, evidence, recheck } = plan;
  return {
    envelope: {
      format: 1,
      review: target,
      baseSha256: evidence.environmentSha256,
      candidateSha256: evidence.candidateSha256,
    },
    evidence,
    recheck,
  };
}

export async function takeRetainedReturn(store, review, build, approve) {
  const plan = await approvedReturn(
    store,
    review,
    "retained-secret",
    build,
    approve,
  );
  if (!plan) return null;
  return {
    swap: plan.swap,
    recheck: plan.recheck,
    credentials: {
      ...plan.credentials,
      oidc: { binding: plan.swap.secretBindingAfter, bound: true },
    },
  };
}

export function checkRetainedReturnJournal(journal) {
  requireEvidence(
    journal.format === 3 &&
      isDigest(journal.retainedReturn) &&
      journal.before === journal.after &&
      !Object.hasOwn(journal, "policyReturn"),
  );
  if (journal.phase === "committed") {
    requireEvidence(
      keysOf(journal) ===
        "after,before,format,phase,retainedReturn,returnChange",
    );
    checkedReturnChange(journal);
    return;
  }
  const provider = policy(journal.before).authentication.oidc;
  checkedSecret(provider, journal.secretBefore, journal.secretBindingBefore);
  checkedSecret(provider, journal.secretAfter, journal.secretBindingAfter);
  requireEvidence(
    journal.consumerStates &&
      !Object.hasOwn(journal, "returnChange") &&
      journal.secretBefore.trim() !== journal.secretAfter.trim(),
  );
}

export function checkPolicyReturnJournal(journal, build) {
  const { before, after, policyReturn } = journal;
  const current = policy(before);
  const target = policy(after);
  requireEvidence(
    journal.format === 1 &&
      !Object.hasOwn(journal, "returnChange") &&
      keysOf(policyReturn) ===
        "candidateSha256,credentialsSha256,environmentSha256,recordSha256" &&
      isDigest(policyReturn.recordSha256) &&
      isDigest(policyReturn.credentialsSha256) &&
      policyReturn.environmentSha256 === fileHash(before) &&
      policyReturn.candidateSha256 === fileHash(after) &&
      isDeepStrictEqual(current.deployment, target.deployment) &&
      !isDeepStrictEqual(current.authentication, target.authentication) &&
      build(before, target).after === after,
  );
}

// Local approval is valid only for the snapshot that opened the window.
// Neither prompt can supply a generation ID, login time or session.
export async function confirmOidcGeneration(store, ownerId, prompts, host) {
  requireEvidence(
    typeof ownerId === "string" &&
      ownerId.length > 0 &&
      typeof prompts?.waitForSignIn === "function" &&
      typeof prompts.approve === "function",
  );
  await store.initialize();
  let contents = await store.readReturn();
  const record = contents === null ? null : parseRecord(contents);
  const snapshot = await liveSnapshot(store, record);
  const { current, credentials } = snapshot;
  const verify = async () => {
    requireEvidence(
      isDeepStrictEqual(snapshot, await liveSnapshot(store, record)) &&
        (await store.returnHash()) === fileHash(contents),
    );
  };
  let generation = record?.generation;
  if (generation?.confirmation) {
    // A retry after rename can finish the directory sync without accepting
    // another approval or consuming another sign-in.
    await store.sync(store.root);
    await verify();
    return true;
  }
  if (!generation) {
    // An installed slot without activation history needs a new window.
    generation = activation(credentials.oidc.binding);
    const tracked = record?.approval
      ? { ...record, format: 3, generation, retained: null }
      : { format: "tracking", current, credentials, generation };
    const next = JSON.stringify(tracked);
    parseRecord(next);
    await store.saveReturn(next, verify);
    contents = next;
  }
  const proof = await reviewOwnerLogin(host, ownerId, prompts, {
    current,
    generation,
    verify,
  });
  if (!proof) return false;
  const confirmation = {
    generationId: generation.id,
    at: proof.at,
    policy: current,
    policySha256: digest(current),
  };
  const next = JSON.stringify({
    ...JSON.parse(contents),
    generation: { ...generation, confirmation },
  });
  parseRecord(next);
  await store.saveReturn(next, proof.recheck);
  return true;
}

export async function oidcRetentionStatus(store) {
  const contents = await store.readReturn();
  const record = contents === null ? null : parseRecord(contents);
  const since = record?.retained?.since ?? null;
  let currentConfirmed = false;
  if (record?.generation?.confirmation) {
    try {
      await liveSnapshot(store, record);
      currentConfirmed = (await store.returnHash()) === fileHash(contents);
    } catch {
      // A pending transaction or missing live evidence cannot certify a slot.
    }
  }
  return { present: since !== null, since, currentConfirmed };
}

// Discard only the retained generation, even if the live address changed
// or the provider is unavailable. The original return approval stays scoped.
function redacted(contents) {
  const prior = parseRecord(contents);
  return prior.retained
    ? JSON.stringify({ ...prior, retained: null })
    : contents;
}

export function checkDiscardJournal(journal) {
  requireEvidence(
    journal.format === 6 &&
      journal.phase === "committed" &&
      keysOf(journal) === "format,phase,recordSha256,replacesSha256" &&
      isDigest(journal.replacesSha256) &&
      (journal.recordSha256 === null || isDigest(journal.recordSha256)),
  );
  return journal;
}

export async function finishDiscard(store, journal) {
  checkDiscardJournal(journal);
  const contents = await store.readReturn();
  const cleaned = journal.recordSha256 === null ? null : redacted(contents);
  requireEvidence(fileHash(cleaned) === journal.recordSha256);
  await publish(store, journal, cleaned, async (expectedHash) => {
    requireEvidence((await store.returnHash()) === expectedHash);
  });
}

// Called under the host mutation lock. The durable discard intent contains
// only hashes, so recovery can never reconstruct a discarded secret.
async function cleanup(store, completedHash, approve) {
  await store.initialize();
  if (await store.journal())
    throw new Error("Recover the previous transaction first");
  const contents = await store.readReturn();
  if (completedHash !== null) {
    requireEvidence(
      isDigest(completedHash) && fileHash(contents) === completedHash,
    );
    const record = parseRecord(contents);
    const { deployment } = policy(await store.environment());
    const retainedPolicy = record.retained?.generation?.confirmation.policy;
    requireEvidence(
      record.previous &&
        isDeepStrictEqual(record.previous.deployment, deployment) &&
        (!retainedPolicy ||
          isDeepStrictEqual(retainedPolicy.deployment, deployment)),
    );
  } else if (contents === null) return approve ? "unchanged" : undefined;
  const cleaned = completedHash === null ? redacted(contents) : null;
  if (cleaned === contents) return approve ? "unchanged" : undefined;
  if (approve) {
    const { since } = parseRecord(contents).retained;
    if ((await approve(since)) !== true) return "cancelled";
    // The displayed date is not unique. Consent covers the exact private file.
    if (
      (await store.journal()) ||
      (await store.returnHash()) !== fileHash(contents)
    )
      throw Object.assign(new Error("Retention changed"), {
        code: "STALE_APPROVAL",
      });
  }
  const journal = {
    format: 6,
    phase: "committed",
    replacesSha256: fileHash(contents),
    recordSha256: fileHash(cleaned),
  };
  await store.saveJournal(journal);
  await finishDiscard(store, journal);
  if (approve) return "discarded";
}

export const discardRetainedOidc = (store, approve) =>
  cleanup(store, null, approve);

// Standalone cleanup for a caller that already completed its return.
export function completeAuthenticationReturn(store, usedRecordSha256) {
  requireEvidence(isDigest(usedRecordSha256));
  return cleanup(store, usedRecordSha256);
}
