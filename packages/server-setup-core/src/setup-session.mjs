import { randomBytes, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { performance } from "node:perf_hooks";
import {
  readServerSetupReview,
  sameServerSetupReview,
  validateServerSetupReview,
} from "./runtime-review.mjs";
import { patchServerSetupReview } from "./settings-review.mjs";
import { reviewServerSetupReadiness } from "./setup-readiness.mjs";
import {
  validateServerInitialInput,
  validateServerIngressInput,
} from "./initial-input.mjs";

export class ServerSetupSessionError extends Error {
  constructor(code, detail, cause) {
    super(code);
    this.code = code;
    if (detail !== undefined) this.detail = detail;
    Object.assign(this, setupAuditWarning(cause));
  }
}

// Owner preparation may wrap the original failure. Only the warning crosses
// the host process and session boundaries, never the underlying exception.
export function setupAuditWarning(value) {
  for (let depth = 0; value && depth < 8; depth++) {
    if (value.audit === "failed") return { audit: "failed" };
    if (!(value instanceof Error)) break;
    value = value.cause;
  }
  return {};
}

// Only text that a host adapter explicitly marked as safe to display leaves
// the session. Other messages can contain private values.
function hostDiagnostic(error) {
  for (let depth = 0; error instanceof Error && depth < 8; depth += 1) {
    if (typeof error.setupDiagnostic === "string") return error.setupDiagnostic;
    error = error.cause;
  }
  return undefined;
}

const sameToken = (actual, expected) =>
  typeof actual === "string" &&
  typeof expected === "string" &&
  /^[A-Za-z0-9_-]{43}$/.test(actual) &&
  actual.length === expected.length &&
  timingSafeEqual(Buffer.from(actual), Buffer.from(expected));

/** A single CUI/Web state machine, not a second deployment implementation.
 * Host operations are trusted adapters and never serialized to the frontend.
 * A review token binds the exact validated candidate and the host's stale-base
 * guard. Nothing is applied by editing a draft or requesting status.
 */
export function createServerSetupSession(host, options = {}) {
  const clock = options.clock ?? (() => performance.now());
  const lifetimeMs = options.lifetimeMs ?? 30 * 60_000;
  if (
    !Number.isSafeInteger(lifetimeMs) ||
    lifetimeMs < 1000 ||
    lifetimeMs > 2 * 60 * 60_000
  )
    throw new ServerSetupSessionError("INVALID_LIFETIME");
  let expires = clock() + lifetimeMs,
    phase = "editing",
    busy = false;
  const scope = host.scope ?? "existing-prepared-host";
  let installed = null,
    pending = null,
    pendingReview = null,
    pendingIngress = null,
    confirmation = null,
    reviews = 0;
  function alive() {
    if (clock() >= expires && !busy) {
      phase = "closed";
      pending =
        pendingReview =
        pendingIngress =
        confirmation =
        installed =
          null;
    }
    if (phase === "closed") throw new ServerSetupSessionError("SESSION_CLOSED");
  }
  async function exclusive(operation, { readOnly = false } = {}) {
    alive();
    if (busy) throw new ServerSetupSessionError("SESSION_BUSY");
    if (phase === "complete" && !readOnly)
      throw new ServerSetupSessionError("SESSION_COMPLETE");
    busy = true;
    try {
      return await operation();
    } finally {
      busy = false;
    }
  }
  const session = {
    async status() {
      alive();
      if (busy) throw new ServerSetupSessionError("SESSION_BUSY");
      // Keep the editing baseline stable. The backup steps need the committed
      // host instead of the initial defaults or a pending recovery journal.
      const afterInstall =
        phase === "complete" && scope === "initial-prepared-host";
      if (installed === null || afterInstall) {
        await exclusive(
          async () => {
            try {
              installed = readServerSetupReview(await host.current());
            } catch {
              throw new ServerSetupSessionError("HOST_UNAVAILABLE");
            }
          },
          { readOnly: afterInstall },
        );
      }
      return {
        phase,
        review: installed,
        scope,
        ...(host.settings ? { settings: await host.settings() } : {}),
      };
    },
    async preview(input, options = {}) {
      return exclusive(async () => {
        pending = pendingReview = pendingIngress = confirmation = null;
        phase = "editing";
        if (++reviews > 128) throw new ServerSetupSessionError("REVIEW_LIMIT");
        let candidate, previous;
        try {
          if (
            options.preparation !== undefined &&
            scope !== "existing-prepared-host"
          )
            throw new Error("Owner preparation requires an existing host");
          if (options.patch) {
            previous = installed ??= readServerSetupReview(
              await host.current(),
            );
            candidate = patchServerSetupReview(
              previous,
              input,
              scope.split("-")[0],
              {
                preserveOmittedIdle: true,
              },
            );
          } else {
            if (scope !== "initial-prepared-host")
              previous =
                installed ?? readServerSetupReview(await host.current());
            candidate = validateServerSetupReview(input, { previous });
          }
        } catch (error) {
          // An OIDC display name that setup does not write, such as one
          // installed by an earlier release, blocks every review until it is
          // changed. Its own code tells the operator which setting that is.
          throw new ServerSetupSessionError(
            error?.code === "OIDC_DISPLAY_NAME_CHANGE_REQUIRED"
              ? error.code
              : "INVALID_REVIEW",
          );
        }
        let hostInput = options.preparation;
        if (scope === "ingress-prepared-host") {
          try {
            const input = options.collectIngressCredentials
              ? await options.collectIngressCredentials(candidate)
              : options.ingressCredentials === undefined
                ? {}
                : options.ingressCredentials;
            hostInput = validateServerIngressInput(candidate, input, {
              allowInstalledTls: true,
            });
          } catch {
            throw new ServerSetupSessionError("INVALID_INITIAL_CREDENTIALS");
          }
        }
        try {
          pending =
            hostInput === undefined
              ? await host.preview(candidate)
              : await host.preview(candidate, hostInput);
          const current = pending?.wizard?.current;
          if (
            options.patch &&
            current &&
            !sameServerSetupReview(installed, current, { snapshots: true })
          )
            throw new ServerSetupSessionError("SETTINGS_CHANGED");
          pendingReview = candidate;
        } catch (error) {
          const code = [
            "SETTINGS_CHANGED",
            "RECOVERY_REQUIRED",
            "OWNER_NOT_READY",
            "OWNER_ALREADY_PREPARED",
            "ACTIVE_OIDC_PROVIDER",
            "OIDC_SECRET_PATH_MIGRATION_REQUIRED",
          ].includes(error.code)
            ? error.code
            : "HOST_REVIEW_FAILED";
          pending = null;
          throw new ServerSetupSessionError(code);
        }
        const wizard = pending?.wizard;
        if (wizard?.ready !== false) {
          if (scope === "ingress-prepared-host") pendingIngress = hostInput;
          confirmation = randomBytes(32).toString("base64url");
          phase = "reviewed";
        } else pending = pendingReview = null;
        return {
          review: candidate,
          readiness: reviewServerSetupReadiness(candidate, { previous }),
          confirmation,
          ...(wizard ? { wizard } : {}),
        };
      });
    },
    async apply(token, credentials) {
      return exclusive(async () => {
        if (phase !== "reviewed" || !sameToken(token, confirmation))
          throw new ServerSetupSessionError("REVIEW_CONFIRMATION_REQUIRED");
        const envelope = pending;
        let privateInput = pendingIngress;
        try {
          if (host.scope === "initial-prepared-host")
            privateInput = validateServerInitialInput(
              pendingReview,
              credentials,
            );
          else if (credentials !== undefined)
            throw new Error("Credentials must be supplied at review");
        } catch {
          throw new ServerSetupSessionError("INVALID_INITIAL_CREDENTIALS");
        }
        pending = pendingIngress = confirmation = null;
        phase = "applying";
        try {
          const result = privateInput
            ? await host.apply(envelope, privateInput)
            : await host.apply(envelope);
          phase = "complete";
          return { phase: "complete", ...setupAuditWarning(result) };
        } catch (error) {
          phase = "failed";
          // Do not retain a reusable token after a partial/failed transaction.
          // The durable host journal, not this ephemeral session, owns recovery.
          throw new ServerSetupSessionError(
            [
              "SETTINGS_CHANGED",
              "OWNER_PREPARATION_COMMITTED",
              "OWNER_PREPARATION_INDETERMINATE",
              "OIDC_SECRET_REQUIRED",
              "OIDC_SECRET_PATH_MIGRATION_REQUIRED",
              "ACTIVE_OIDC_PROVIDER",
            ].includes(error.code)
              ? error.code
              : "APPLY_FAILED_RECOVERY_MAY_BE_REQUIRED",
            hostDiagnostic(error),
            error,
          );
        } finally {
          if (privateInput?.owner) {
            privateInput.owner.password = undefined;
            privateInput.oidcClientSecret = undefined;
            privateInput.tls = undefined;
          }
          pendingReview = null;
        }
      });
    },
    async recover() {
      return exclusive(async () => {
        if (!host.recover)
          throw new ServerSetupSessionError("RECOVERY_UNAVAILABLE");
        pending = pendingReview = pendingIngress = confirmation = null;
        try {
          const result = await host.recover();
          phase = result?.committed ? "complete" : "editing";
          installed = null;
          return {
            phase,
            awaitingCredentials: result?.awaitingCredentials === true,
            ...setupAuditWarning(result),
          };
        } catch (error) {
          phase = "failed";
          throw new ServerSetupSessionError(
            "RECOVERY_FAILED_PRIVATE_STATE_RETAINED",
            hostDiagnostic(error),
            error,
          );
        }
      });
    },
    close() {
      if (busy) throw new ServerSetupSessionError("SESSION_BUSY");
      phase = "closed";
      expires = 0;
      installed =
        pending =
        pendingReview =
        pendingIngress =
        confirmation =
          null;
    },
  };
  return Object.freeze(session);
}
