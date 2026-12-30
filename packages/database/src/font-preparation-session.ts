import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { unavailable } from "./font-inspection-result.js";
import type { RendererDatabase } from "./index.js";

// Offline B11 only. The operation supplies these independently of the handoff.
interface SessionRequest {
  id: string;
  userId: string;
  securityVersion: number;
  deadline: number;
}

interface SessionBinding {
  binding: string;
  expiresAt: number;
}

// Read the unique dispatch row on this connection, inside the caller's lock.
type ReadBinding = (
  db: RendererDatabase,
  id: string,
) => SessionBinding | undefined;

// Bind an HTTP operation without exporting a reusable session identifier.
export function personalConnection(
  operationId: string,
  kind: "web" | "render",
  credentialId: string,
) {
  return createHmac("sha256", credentialId)
    .update(JSON.stringify(["personal-font/v1", kind, operationId]))
    .digest("hex");
}

const windowMs = 15_000;
const requestId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function requireLive(value: unknown): asserts value {
  if (!value) throw unavailable();
}

function digest(value: unknown) {
  requireLive(typeof value === "string" && /^[0-9a-f]{64}$/.test(value));
  return Buffer.from(value, "hex");
}

function tag(key: Buffer, request: SessionRequest, expiresAt: number) {
  const { id, userId, securityVersion, deadline } = request;
  return createHmac("sha256", key)
    .update("font-preparation/web-session/v1\0")
    .update(JSON.stringify([id, userId, securityVersion, deadline, expiresAt]))
    .digest();
}

function expiry(value: unknown) {
  requireLive(typeof value === "string");
  const time = Date.parse(value);
  requireLive(Number.isFinite(time) && new Date(time).toISOString() === value);
  return time;
}

function checkRequest(db: RendererDatabase, request: SessionRequest) {
  const { id, userId, securityVersion, deadline } = request;
  requireLive(
    db.raw.isTransaction &&
      !db.readOnly &&
      typeof id === "string" &&
      requestId.test(id) &&
      typeof userId === "string" &&
      userId.trim() &&
      Number.isSafeInteger(securityVersion) &&
      securityVersion > 0 &&
      Number.isSafeInteger(deadline) &&
      deadline > Date.now(),
  );
}

function checkSession(
  db: RendererDatabase,
  request: SessionRequest,
  proof: SessionBinding,
) {
  const { userId, securityVersion, deadline } = request;
  const { binding, expiresAt } = proof;
  const now = Date.now();
  requireLive(
    Number.isSafeInteger(expiresAt) &&
      expiresAt <= deadline &&
      now < expiresAt &&
      expiresAt <= now + windowMs,
  );
  const expected = digest(binding);
  const timestamp = new Date(now).toISOString();
  const sessions = db.raw.prepare(
    `SELECT s.token_hash,s.idle_expires_at,s.absolute_expires_at
       FROM main.web_sessions s JOIN main.users u ON u.id=s.user_id
      WHERE s.user_id=? AND u.status='active' AND u.security_version=?
        AND s.user_security_version=u.security_version AND s.revoked_at IS NULL
        AND s.idle_expires_at>? AND s.absolute_expires_at>?`,
  );
  let matches = 0;
  for (const row of sessions.iterate(
    userId,
    securityVersion,
    timestamp,
    timestamp,
  )) {
    const candidate = tag(digest(row.token_hash), request, expiresAt);
    if (!timingSafeEqual(candidate, expected)) continue;
    requireLive(
      expiry(row.idle_expires_at) >= expiresAt &&
        expiry(row.absolute_expires_at) >= expiresAt,
    );
    matches++;
  }
  requireLive(matches === 1 && Date.now() < expiresAt);
}

// Run inside each Worker transition, before acquisition and again before
// inspection. No session lookup result or credential leaves this module.
export function requirePreparationSession(
  db: RendererDatabase,
  request: SessionRequest,
  read: ReadBinding,
) {
  try {
    checkRequest(db, request);
    const proof = read(db, request.id);
    requireLive(proof);
    checkSession(db, request, proof);
  } catch {
    throw unavailable();
  }
}

// Only the originating API keeps the final check. Pin the issued value even
// if another valid session for this user is substituted in the dispatch.
export function bindPreparationSession(
  db: RendererDatabase,
  input: SessionRequest,
  sessionHash: string,
) {
  try {
    const { id, userId, securityVersion, deadline } = input;
    const request = { id, userId, securityVersion, deadline };
    checkRequest(db, request);
    const key = digest(sessionHash);
    const session = db.browserAuth.getSession(sessionHash);
    requireLive(session && session.user_id === userId);
    const expiresAt = Math.min(
      Date.now() + windowMs,
      deadline,
      expiry(session.idle_expires_at),
      expiry(session.absolute_expires_at),
    );
    const binding = tag(key, request, expiresAt).toString("hex");
    const proof = { binding, expiresAt };
    checkSession(db, request, proof);
    return {
      proof,
      validateLocked(read: ReadBinding) {
        requireLive(db.inWriteTransaction);
        requirePreparationSession(db, request, (connection, requestId) => {
          const stored = read(connection, requestId);
          requireLive(
            stored &&
              stored.expiresAt === expiresAt &&
              timingSafeEqual(digest(stored.binding), digest(binding)),
          );
          return stored;
        });
      },
    };
  } catch {
    // SQLite errors and lookup failures must never carry credential material.
    throw unavailable();
  }
}

// Offline only. Separate API and Worker connections in this process share
// verification of a short-lived dispatch, never an OAuth or Agent credential.
// The request hash covers the epoch, preparation, generation and plan (which
// includes the authenticated operation digest). Restart loses this key.
let dispatchKey: Buffer | undefined;
function remoteTag(key: Buffer, hash: string, expiresAt: number) {
  return createHmac("sha256", key)
    .update("font-preparation/remote-dispatch/v1\0")
    .update(digest(hash))
    .update(String(expiresAt))
    .digest();
}

export function remoteDispatchMatches(
  hash: string,
  proof: SessionBinding | undefined,
) {
  return (
    !!dispatchKey &&
    !!proof &&
    timingSafeEqual(
      remoteTag(dispatchKey, hash, proof.expiresAt),
      digest(proof.binding),
    )
  );
}

export function bindRemoteDispatch(
  db: RendererDatabase,
  request: SessionRequest,
  hash: string,
) {
  checkRequest(db, request);
  requireLive(db.inWriteTransaction);
  const expiresAt = Math.min(Date.now() + windowMs, request.deadline);
  dispatchKey ??= randomBytes(32);
  const binding = remoteTag(dispatchKey, hash, expiresAt).toString("hex");
  return {
    proof: { binding, expiresAt },
    validateLocked(read: ReadBinding) {
      checkRequest(db, request);
      const stored = read(db, request.id);
      requireLive(
        db.inWriteTransaction &&
          stored?.binding === binding &&
          stored.expiresAt === expiresAt &&
          Date.now() < expiresAt,
      );
    },
  };
}
