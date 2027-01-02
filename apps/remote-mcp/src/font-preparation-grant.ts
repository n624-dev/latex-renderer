import {
  hasRemoteMcpScope,
  isRendererMcpScope,
  type RendererMcpScope,
} from "@latex-renderer/contracts";
import {
  assertRequestActive,
  assertSourceWritable,
  ProjectOperations,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  RemoteOAuthService,
  requirePersonalFontPreparation,
  type RemoteMcpScope,
} from "@latex-renderer/remote-mcp-core";
import { AppError, sha256Hex } from "@latex-renderer/shared";
import type { LocalRelayGrants } from "./relay-grants.js";

type Relay = {
  instanceId: string;
  // Live intersection from the authenticated public connection.
  forwardedScopes: readonly RendererMcpScope[];
};

type Access = { accessToken: string; clientId: string };

// Server observations only. Absence includes a lost connection, cancellation
// and a public authorization whose current state cannot be established.
export interface RemoteFontOperation {
  userId: string;
  securityVersion: number;
  connectionId: string;
  deadline: number;
  grantId: string;
  credential:
    | ({ kind: "direct" } & Access)
    | ({ kind: "https" } & Access & Relay)
    | ({ kind: "agent"; approved: boolean } & Relay);
  target: {
    ownerUserId: string;
    scope: "private" | "shared";
    thirdParty: boolean;
  };
  document:
    | { kind: "source"; sourceId: string }
    | { kind: "revision"; projectId: string; revisionId: string };
}

type Endpoint =
  | { kind: "direct"; publicOrigin: string }
  | { kind: "https"; publicOrigin: string; instanceId: string }
  | { kind: "agent"; grants: LocalRelayGrants; instanceId: string };

const forbidden = () =>
  new AppError("FORBIDDEN", "Personal font access denied", 403);
const invalidToken = () =>
  new AppError("INVALID_TOKEN", "Access token is invalid", 401);
const invalidRelay = () =>
  new AppError(
    "INVALID_RELAY_GRANT",
    "Renderer relay grant is not authorized",
    403,
  );
const unavailable = () =>
  new AppError("FONT_UNAVAILABLE", "Font preparation unavailable", 503);

function expiry(timestamp: string) {
  const ms = Date.parse(timestamp);
  if (!Number.isSafeInteger(ms) || new Date(ms).toISOString() !== timestamp)
    throw invalidToken();
  return ms;
}

export function authenticateRemoteFont(
  db: RendererDatabase,
  endpoint: Endpoint,
  op: Pick<
    RemoteFontOperation,
    "userId" | "securityVersion" | "grantId" | "credential" | "target"
  >,
  now: number,
) {
  const { userId, securityVersion, credential, grantId } = op;
  const user = db.users.get(userId);
  if (
    !userId.trim() ||
    !grantId.trim() ||
    !Number.isSafeInteger(securityVersion) ||
    securityVersion < 1 ||
    user?.status !== "active" ||
    user.security_version !== securityVersion
  )
    throw invalidToken();
  if (
    endpoint.kind !== credential.kind ||
    !["direct", "https", "agent"].includes(endpoint.kind)
  )
    throw forbidden();

  let scopes: readonly RemoteMcpScope[];
  let credentialId: string;
  let expiresAt: number;
  if (credential.kind === "agent") {
    if (endpoint.kind !== "agent" || !Object.is(credential.approved, true))
      throw invalidRelay();
    const grant = endpoint.grants.lookup(grantId, now);
    if (
      !grant ||
      grant.userId !== userId ||
      grant.securityVersion !== securityVersion ||
      !Number.isSafeInteger(grant.expiresAt)
    )
      throw invalidRelay();
    scopes = grant.scopes;
    credentialId = grant.id;
    expiresAt = grant.expiresAt;
  } else {
    if (endpoint.kind === "agent") throw invalidRelay();
    // Bind the verifier to the exact connection that owns the write lock.
    const oauth = new RemoteOAuthService(
      db,
      endpoint.publicOrigin,
      new URL("/mcp", endpoint.publicOrigin).href,
      () => now,
    );
    const access = oauth.verifyAccessToken(credential.accessToken);
    credentialId = sha256Hex(access.token);
    const row = db.remoteMcp.token(credentialId);
    if (
      !row ||
      access.userId !== userId ||
      !credential.clientId.trim() ||
      access.clientId !== credential.clientId ||
      access.grantId !== grantId
    )
      throw invalidToken();
    expiresAt = Math.min(
      expiry(access.expiresAt),
      expiry(row.family_expires_at),
    );
    scopes = access.scopes;
  }
  if (credential.kind !== "direct") {
    const forwarded = credential.forwardedScopes;
    if (
      endpoint.kind === "direct" ||
      !endpoint.instanceId.trim() ||
      credential.instanceId !== endpoint.instanceId ||
      scopes.includes("mcp") ||
      !Array.isArray(forwarded) ||
      !forwarded.every(isRendererMcpScope)
    )
      throw invalidRelay();
    scopes = forwarded.filter((scope) => scopes.includes(scope));
  }
  requirePersonalFontPreparation({ userId, scopes }, op.target);
  if (!Object.is(op.target.thirdParty, false)) throw forbidden();
  for (const scope of ["mcp:read", "mcp:render"] as const) {
    if (!hasRemoteMcpScope(scopes, scope))
      throw new AppError(
        "INSUFFICIENT_SCOPE",
        `Scope ${scope} is required`,
        403,
      );
  }
  return { credentialId, expiresAt, scopes };
}

function documentBinding(
  db: RendererDatabase,
  { userId, document }: RemoteFontOperation,
  now: number,
) {
  if (document.kind === "revision") {
    const { projectId, revisionId } = document;
    const { source } = new ProjectOperations(db).revision(
      { type: "oauth", id: userId, userId },
      projectId,
      revisionId,
    );
    return [document.kind, projectId, revisionId, source.id, source.sha256];
  }
  if (!Object.is(document.kind, "source")) throw forbidden();
  const source = db.sources.getOwnedReady(
    document.sourceId,
    userId,
    new Date(now).toISOString(),
  );
  if (!source) throw forbidden();
  return [document.kind, source.id, source.sha256];
}

// Offline, process-local and single-use. The owner supplies synchronous local
// observations and a test receipt only. No Worker or transport holds this handle.
function remoteFontChecks({
  database: db,
  endpoint,
  current,
  signal,
  recordForTest,
}: {
  database: RendererDatabase;
  endpoint: Endpoint;
  current: () => RemoteFontOperation | undefined;
  signal: AbortSignal;
  recordForTest: (database: RendererDatabase) => boolean;
}) {
  const destination = { ...endpoint };
  let binding: string | undefined;
  let last = 0;
  const cancelled = () => signal.aborted;
  function check() {
    const op = observe(current);
    const now = Date.now();
    if (
      !op ||
      !op.connectionId.trim() ||
      !Number.isSafeInteger(op.deadline) ||
      !Number.isSafeInteger(now) ||
      now < last ||
      now >= op.deadline ||
      cancelled()
    )
      throw forbidden();
    assertSourceWritable(db);
    const { credentialId, expiresAt, scopes } = authenticateRemoteFont(
      db,
      destination,
      op,
      now,
    );
    const document = documentBinding(db, op, now);
    const digest = sha256Hex(
      JSON.stringify([
        op.connectionId,
        op.userId,
        op.securityVersion,
        op.deadline,
        op.credential.kind,
        op.credential.kind === "agent" ? null : op.credential.clientId,
        op.grantId,
        credentialId,
        expiresAt,
        [...scopes].sort(),
        document,
      ]),
    );
    if (binding !== undefined && digest !== binding) throw forbidden();
    binding = digest;
    assertRequestActive();
    const end = Date.now();
    if (
      !Number.isSafeInteger(end) ||
      end < now ||
      end >= Math.min(expiresAt, op.deadline) ||
      cancelled()
    )
      throw forbidden();
    last = end;
    return { digest, expiresAt, op };
  }

  function withGrantLock(commit: () => void) {
    if (db.readOnly || db.raw.isTransaction) throw unavailable();
    if (destination.kind === "agent")
      destination.grants.withGrantLock(() => {
        commit();
        return true;
      });
    else commit();
  }
  function run(final: boolean) {
    function write() {
      db.transaction(() => {
        check();
        if (final) {
          if (
            !Object.is(
              observe(() => recordForTest(db)),
              true,
            )
          )
            throw unavailable();
          // Roll back even the test receipt on a late cancellation or expiry.
          check();
        }
      });
      return true;
    }
    try {
      withGrantLock(write);
    } catch (error) {
      if (error instanceof AppError) {
        switch (error.code) {
          case "INVALID_TOKEN":
            throw invalidToken();
          case "INVALID_RELAY_GRANT":
            throw invalidRelay();
          case "INSUFFICIENT_SCOPE":
            throw error;
          case "PROJECT_REVISION_NOT_FOUND":
          case "SOURCE_EXPIRED":
          case "FORBIDDEN":
            throw forbidden();
        }
      }
      throw unavailable();
    }
  }

  run(false);
  let consumed = false;
  return {
    check,
    withGrantLock,
    recheck: () => run(false),
    commitForTest: () => {
      if (consumed) throw forbidden();
      consumed = true;
      run(true);
    },
  };
}

type CheckOptions = Parameters<typeof remoteFontChecks>[0];
export function beginRemoteFontPreparation(options: CheckOptions) {
  return remoteFontChecks(options).commitForTest;
}

export function remoteRegistrationChecks(
  options: Omit<CheckOptions, "recordForTest">,
) {
  const { check, withGrantLock, recheck } = remoteFontChecks({
    ...options,
    recordForTest: () => false,
  });
  return { check, withGrantLock, recheck };
}

export function verifyRemoteFontRelay(
  options: Omit<CheckOptions, "recordForTest">,
) {
  return remoteFontChecks({ ...options, recordForTest: () => false }).recheck;
}

// Errors from an observation or the test sink may contain private data.
function observe<T>(read: () => T) {
  try {
    return read();
  } catch {
    throw unavailable();
  }
}
