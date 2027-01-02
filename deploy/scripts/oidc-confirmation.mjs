import { lstatSync, realpathSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { clearTimeout, setTimeout } from "node:timers";
import { isDeepStrictEqual } from "node:util";
import {
  readAuditDatabaseState,
  validateAuditCheckpoint,
} from "./audit-checkpoint.mjs";
import { readSetupDatabase } from "./server-setup-state.mjs";

const windowMs = 5 * 60_000;

function requireFresh(ok) {
  if (!ok) throw new Error("Fresh owner OIDC sign-in and approval required");
}

export function databaseIdentity({ databasePath, uid }) {
  const file = lstatSync(databasePath, { bigint: true });
  requireFresh(
    file.isFile() &&
      file.nlink === 1n &&
      file.uid === BigInt(uid) &&
      !(file.mode & 0o002n) &&
      realpathSync(databasePath) === databasePath,
  );
  // Restore replaces the database. Ordinary login writes change its contents.
  return [file.dev, file.ino, file.birthtimeNs];
}

function owner(db, ownerId, issuer) {
  const row = db
    .prepare(
      `
    SELECT u.security_version, i.id, i.subject, i.linked_at
    FROM users u JOIN user_identities i ON i.user_id=u.id
    WHERE u.id=? AND u.status='active' AND u.role='owner'
      AND i.provider='oidc' AND i.issuer=? AND instr(i.subject,char(0))=0`,
    )
    .get(ownerId, issuer);
  requireFresh(row);
  return row;
}

// Reuse the audit export's database identity and random sequence anchor.
// A restored branch can have the same timestamps and sequence numbers.
function auditPosition(db) {
  const state = readAuditDatabaseState(db);
  const sequence = state.highWater;
  const token =
    sequence === "0"
      ? ""
      : db
          .prepare("SELECT token FROM audit_export_sequence WHERE sequence=?")
          .get(BigInt(sequence))?.token;
  return validateAuditCheckpoint(
    db,
    {
      format: 3,
      databaseId: state.databaseId,
      sequence,
      token,
    },
    state,
  );
}

function timestamp(value) {
  const ms = Date.parse(value);
  requireFresh(Number.isFinite(ms) && new Date(ms).toISOString() === value);
  return ms;
}

function loginMetadata(contents) {
  try {
    return JSON.parse(contents);
  } catch {
    // JSON parser errors can include fragments of private audit data.
    return null;
  }
}

// finishOidc touches the linked identity, then creates the session and the
// success audit event together. Cookie repair can update last_login_at but
// does not touch the identity or emit a login. Reject ambiguous attempts.
function login(db, ownerId, challenge) {
  const { identity, issuer, after, cursor } = challenge;
  const sessions = db
    .prepare(
      `
    SELECT s.token_hash, s.auth_mode, s.identity_id, s.created_at,
           s.revoked_at, s.idle_expires_at, s.absolute_expires_at,
           s.user_security_version, i.last_seen_at, u.last_login_at
    FROM web_sessions s JOIN users u ON u.id=s.user_id
    LEFT JOIN user_identities i ON i.id=s.identity_id AND i.user_id=u.id
    WHERE s.user_id=? AND s.created_at>? LIMIT 2`,
    )
    .all(ownerId, after);
  const events = db
    .prepare(
      `
    SELECT a.id, a.created_at, a.metadata_json, e.token
    FROM audit_export_sequence e JOIN audit_logs a ON a.id=e.audit_id
    WHERE e.sequence>? AND actor_type='user' AND actor_id=? AND action='auth.login'
      AND target_type='user' AND target_id=? AND result='success' LIMIT 2`,
    )
    .all(BigInt(cursor.sequence), ownerId, ownerId);
  requireFresh(sessions.length === 1 && events.length === 1);
  const [session] = sessions,
    [event] = events;
  const metadata = loginMetadata(event.metadata_json);
  const at = timestamp(session.created_at);
  const seen = timestamp(session.last_seen_at);
  const audited = timestamp(event.created_at);
  const now = Date.now();
  requireFresh(
    session.auth_mode === "oidc" &&
      session.identity_id === identity.id &&
      session.user_security_version === identity.security_version &&
      session.revoked_at === null &&
      session.last_login_at === session.created_at &&
      timestamp(after) < seen &&
      seen <= at &&
      at <= audited &&
      audited <= now &&
      timestamp(session.idle_expires_at) > now &&
      timestamp(session.absolute_expires_at) > now &&
      metadata?.mode === "oidc" &&
      metadata.provider === "oidc" &&
      metadata.issuer === issuer &&
      metadata.identityId === identity.id &&
      (!Object.hasOwn(metadata, "clientId") ||
        metadata.clientId === challenge.clientId) &&
      (!Object.hasOwn(metadata, "generationId") ||
        metadata.generationId === challenge.generationId),
  );
  // These identifiers stay inside the operation and never reach the prompt.
  return {
    at: session.created_at,
    session: session.token_hash,
    event: event.id,
    anchor: event.token,
  };
}

// Both reviews pin the registration before interaction. Only confirmation
// of a live generation needs to inspect browser sessions.
export async function observeOidcOwner(host, ownerId, issuer, initial) {
  const hostId = await host.readHost();
  const database = databaseIdentity(host);
  const baseline = readSetupDatabase(host.databasePath, (db) => ({
    identity: owner(db, ownerId, issuer),
    cursor: auditPosition(db),
    latest: initial?.(db),
  }));
  async function inspect(verify, read) {
    requireFresh(
      hostId === (await host.readHost()) &&
        isDeepStrictEqual(database, databaseIdentity(host)),
    );
    await verify();
    const evidence = readSetupDatabase(host.databasePath, (db) => {
      validateAuditCheckpoint(db, baseline.cursor);
      requireFresh(
        isDeepStrictEqual(owner(db, ownerId, issuer), baseline.identity),
      );
      return read?.(db);
    });
    requireFresh(isDeepStrictEqual(database, databaseIdentity(host)));
    return evidence;
  }
  return { baseline, inspect };
}

export function oidcReviewWindow() {
  const start = Date.now();
  const deadline = performance.now() + windowMs;
  const expired = () =>
    Object.assign(new Error("Fresh owner OIDC confirmation expired"), {
      code: "OIDC_CANCELLED",
    });
  function remainingMs() {
    const now = Date.now();
    requireFresh(now >= start);
    const left = Math.min(start + windowMs - now, deadline - performance.now());
    if (left <= 0) throw expired();
    return left;
  }
  function checkTime() {
    remainingMs();
  }
  async function prompt(run) {
    checkTime();
    let timer;
    try {
      return await Promise.race([
        run(),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(expired()),
            deadline - performance.now(),
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  return { start, prompt, checkTime, remainingMs };
}

// One process holds the host mutation lock for the entire window. No bearer
// token, session identifier or reusable approval is written to disk.
export async function reviewOwnerLogin(
  host,
  ownerId,
  prompts,
  { current, generation, verify },
) {
  const { issuer, clientId } = current.authentication.oidc;
  const observation = await observeOidcOwner(
    host,
    ownerId,
    issuer,
    (db) =>
      db
        .prepare(
          "SELECT max(created_at) AS at FROM web_sessions WHERE user_id=?",
        )
        .get(ownerId).at,
  );
  const { baseline } = observation;
  await verify();
  const { start, prompt, checkTime } = oidcReviewWindow();
  requireFresh(
    start >= timestamp(generation.activatedAt) &&
      (baseline.latest === null || timestamp(baseline.latest) <= start),
  );
  const challenge = {
    ...baseline,
    issuer,
    clientId,
    generationId: generation.id,
    after: new Date(start).toISOString(),
  };
  async function inspect() {
    checkTime();
    const evidence = await observation.inspect(verify, (db) =>
      login(db, ownerId, challenge),
    );
    checkTime();
    return evidence;
  }

  await prompt(() => prompts.waitForSignIn());
  const evidence = await inspect();
  // Only the local approval for this particular review can be returned.
  const approval = Symbol();
  if ((await prompt(() => prompts.approve(approval))) !== approval) return null;
  return {
    at: evidence.at,
    async recheck() {
      requireFresh(isDeepStrictEqual(evidence, await inspect()));
    },
  };
}
