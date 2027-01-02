import { ApiKeyService } from "@latex-renderer/auth";
import { createApiKeySchema } from "@latex-renderer/contracts";
import { fontBlobSchema } from "@latex-renderer/contracts/font-supply";
import {
  assertRequestActive,
  assertSourceWritable,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  bindPersonalFontPreparation,
  RendererSourceStore,
} from "@latex-renderer/renderer-core";
import {
  AppError,
  parseBearer,
  sha256Hex,
  type ResourceLimits,
} from "@latex-renderer/shared";
import { authorizeLocalFontPreparation } from "./local-font-preparation.js";

type Bind = Parameters<typeof bindPersonalFontPreparation>;

// One synchronous server observation. Never take these facts from tool input.
export interface LocalFontOperation {
  connectionId: string;
  authorization: string;
  planDigest: string;
  deadline: number;
  request: NonNullable<ReturnType<Bind[2]>>;
}

const denied = () =>
  new AppError("FORBIDDEN", "Personal font access denied", 403);

// Offline only. Bind before issuing the preview and keep both single-use
// checks on the originating API. No credential service on a second handle.
export function bindLocalPersonalFontPreparation({
  database: db,
  peppers,
  activePepperId,
  storageRoot,
  sourceLimits,
  maxUserStorageBytes,
  current,
  signal,
  acceptLanguage,
}: {
  database: RendererDatabase;
  peppers: ReadonlyMap<string, Uint8Array>;
  activePepperId: string;
  storageRoot: string;
  sourceLimits: Readonly<ResourceLimits>;
  maxUserStorageBytes: number;
  current: () => LocalFontOperation | undefined;
  signal: AbortSignal;
  acceptLanguage?: string;
}) {
  const sources = new RendererSourceStore(
    db,
    storageRoot,
    sourceLimits,
    maxUserStorageBytes,
  );
  let observed: LocalFontOperation | undefined;
  let binding: string | undefined;
  let validUntil = 0;
  let last = 0;

  function read() {
    try {
      observed = current();
      return observed?.request;
    } catch {
      throw denied();
    }
  }

  const authorize: Bind[3] = (target) => {
    if (!observed) throw denied();
    const { connectionId, authorization, planDigest, deadline } = observed;
    const key = authorizeLocalFontPreparation(
      new ApiKeyService(db, peppers, activePepperId),
      authorization,
      target,
      acceptLanguage,
      { recordUsage: false },
    );
    const row = db.apiKeys.get(key.apiKeyId);
    if (
      !row ||
      !connectionId.trim() ||
      !fontBlobSchema.shape.sha256.safeParse(planDigest).success ||
      !Number.isSafeInteger(deadline) ||
      !Number.isSafeInteger(key.userSecurityVersion) ||
      key.userSecurityVersion < 1 ||
      !Number.isSafeInteger(key.serviceAccountSecurityVersion) ||
      key.serviceAccountSecurityVersion < 1
    )
      throw denied();
    const expiry = createApiKeySchema.shape.expiresAt
      .unwrap()
      .parse(row.expires_at);
    validUntil =
      expiry === null ? deadline : Math.min(deadline, Date.parse(expiry));
    // A rotation successor can own the same Jobs, but cannot inherit this preview.
    const digest = sha256Hex(
      JSON.stringify([
        connectionId,
        planDigest,
        deadline,
        sha256Hex(parseBearer(authorization)),
        key,
        expiry,
      ]),
    );
    if (binding !== undefined && digest !== binding) throw denied();
    binding = digest;
    return {
      type: "service_account",
      id: key.serviceAccountId,
      userId: key.userId,
    };
  };

  const cancelled = () => signal.aborted;
  function check<T>(operation: () => T) {
    try {
      validUntil = 0;
      const start = Date.now();
      if (cancelled() || !Number.isSafeInteger(start) || start < last)
        throw denied();
      const result = operation();
      assertRequestActive();
      const end = Date.now();
      if (
        cancelled() ||
        !Number.isSafeInteger(end) ||
        end < start ||
        !Number.isSafeInteger(validUntil) ||
        end >= validUntil
      )
        throw denied();
      last = end;
      return result;
    } catch (error) {
      if (error instanceof AppError && error.code === "INSUFFICIENT_SCOPE")
        throw error;
      throw denied();
    } finally {
      observed = undefined;
    }
  }

  const personal = check(() =>
    bindPersonalFontPreparation(db, sources, read, authorize),
  );
  function recheck(store: RendererDatabase) {
    personal.requireInTransaction(store);
    assertSourceWritable(db);
  }

  let started = false;
  function begin() {
    if (started) throw denied();
    started = true;
    // Never inherit a deferred read snapshot at acquisition start.
    check(() => {
      if (db.raw.isTransaction) throw denied();
      db.transaction(() => recheck(db));
    });
    let consumed = false;
    return function requireInTransaction(store: RendererDatabase) {
      if (consumed) throw denied();
      consumed = true;
      check(() => recheck(store));
    };
  }

  // A heartbeat must check the original binding without consuming either
  // write boundary or inheriting a pending transaction's stale snapshot.
  return Object.assign(begin, {
    requireCurrent() {
      if (db.raw.isTransaction) throw denied();
      check(personal.requireCurrent);
    },
  });
}
