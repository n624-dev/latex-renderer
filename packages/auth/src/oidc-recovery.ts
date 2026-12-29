import { randomBytes, timingSafeEqual } from "node:crypto";

// The separator cannot occur anywhere in a normal base64url login state.
export const OIDC_RECOVERY_PREFIX = "recovery.";
const randomValue = /^[A-Za-z0-9_-]{43}$/u;
export const OIDC_RECOVERY_QUERY_LIMIT = 16 * 1024;

function validEncoding(raw: string) {
  return !/[^!-~]|#|%(?![0-9a-fA-F]{2})|^\??&|&&|&$/u.test(raw);
}

function callbackQuery(raw: unknown) {
  if (typeof raw !== "string" || raw.length > OIDC_RECOVERY_QUERY_LIMIT)
    return undefined;
  // Even an invalid escape elsewhere must not hide a matching recovery state.
  return new URLSearchParams(raw);
}

/** Inspect the entire raw search string before any first-value lookup.
 * Only "login" may reach ordinary sign-in, even with no running review. */
export function classifyOidcCallback(
  search: unknown,
): "login" | "recovery" | "reject" {
  const query = callbackQuery(search);
  if (!query) return "reject";
  const states = query.getAll("state");
  if (states.some((state) => state.startsWith(OIDC_RECOVERY_PREFIX)))
    return "recovery";
  return typeof search !== "string" ||
    !validEncoding(search) ||
    states.length > 1 ||
    states.some((state) => !randomValue.test(state))
    ? "reject"
    : "login";
}

function matches(value: string | null, expected: string) {
  return (
    value !== null &&
    randomValue.test(value) &&
    timingSafeEqual(Buffer.from(value), Buffer.from(expected))
  );
}

function singleCookie(header: unknown, name: string): string | null {
  if (
    typeof header !== "string" ||
    header.length > 8192 ||
    /[^ -~]|,/u.test(header)
  )
    return null;
  let found: string | null = null;
  for (const part of header.split(";")) {
    const field = part.trimStart();
    const separator = field.indexOf("=");
    const key = separator < 0 ? field : field.slice(0, separator);
    if (key.trimEnd() !== name) continue;
    if (found !== null || key !== name || separator < 0) return null;
    found = field.slice(separator + 1);
  }
  return found;
}

export function recoveryCookieName(state: string) {
  if (
    state.length !== OIDC_RECOVERY_PREFIX.length + 43 ||
    !state.startsWith(OIDC_RECOVERY_PREFIX) ||
    !randomValue.test(state.slice(OIDC_RECOVERY_PREFIX.length))
  )
    return undefined;
  return "__Host-latex_renderer_oidc_recovery_" + state;
}

export function recoveryPairing(form: string) {
  if (typeof form !== "string" || form.length > 256 || !validEncoding(form))
    return null;
  const fields = new URLSearchParams(form);
  return fields.size === 1 ? fields.get("pairing") : null;
}

function recoveryResponse(
  search: string,
  query: URLSearchParams,
): { code: string; iss?: string } {
  const code = query.get("code");
  const iss = query.get("iss");
  // The caller has already located state. Counting all entries also rejects
  // duplicates, unknown fields and provider errors alongside a valid code.
  if (
    !validEncoding(search) ||
    query.size !== (iss === null ? 2 : 3) ||
    !code ||
    code.length > 4096 ||
    /[^!-~]/u.test(code) ||
    (iss !== null && !/^[!-~]{1,2048}$/u.test(iss))
  )
    return { code: "" };
  return iss === null ? { code } : { code, iss };
}

// Only the exact flow's cookie may cross the service boundary. A provider
// error or malformed answer spends the matching flow without forwarding
// any error descriptions, extra fields or ambiguous codes.
export function recoveryCallbackFields(
  search: string,
  header: string | undefined,
) {
  const query = callbackQuery(search);
  if (!query || query.getAll("state").length !== 1) return undefined;
  const state = query.get("state") ?? "";
  const name = recoveryCookieName(state);
  const cookie = name && singleCookie(header, name);
  if (!cookie || !randomValue.test(cookie)) return undefined;
  return { state, cookie, ...recoveryResponse(search, query) };
}

export interface OidcRecoveryBrowser {
  pair(
    form: string,
  ): { authorizationUrl: string; setCookie: string } | undefined;
  callback(search: string, cookieHeader: string | undefined): boolean;
}

type Reply = { code: string; state: string; stateCookie: string };
type Review = { state: string; issuer: string; remainingMs: () => number };
interface Pending extends Review {
  name: string;
  signal: AbortSignal;
  resolve: (reply: Reply) => void;
  reject: (error: Error) => void;
  step: { pairing: string; authorizationUrl: string } | { cookie: string };
}

export function validRecoveryStart(authorizationUrl: string, state: string) {
  if (
    authorizationUrl.length > OIDC_RECOVERY_QUERY_LIMIT ||
    !recoveryCookieName(state)
  )
    return false;
  const url = new URL(authorizationUrl);
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.hash &&
    url.searchParams.getAll("state").length === 1 &&
    url.searchParams.get("state") === state
  );
}

/** One instance per locked review. Only the operator receives the pairing
 * value. The browser methods never return the callback or exchange the code.
 * The enclosing review prompt aborts the signal on timeout and on exit. */
export function createOidcRecoveryInteraction(
  ready: (
    pairing: string,
    browser: OidcRecoveryBrowser,
    cancel: () => void,
  ) => void | Promise<void>,
  random: (size: number) => Buffer = randomBytes,
) {
  const failure = () => new Error("OIDC recovery handoff failed");
  function fresh() {
    const bytes = random(32);
    if (bytes.length !== 32) throw failure();
    return bytes.toString("base64url");
  }

  let started = false;
  let pending: Pending | undefined;
  function clear() {
    pending?.signal.removeEventListener("abort", cancel);
    pending = undefined;
  }
  function cancel() {
    pending?.reject(failure());
    clear();
  }
  function remaining() {
    if (!pending) return 0;
    try {
      const left = pending.remainingMs();
      if (
        !pending.signal.aborted &&
        Number.isFinite(left) &&
        left > 0 &&
        left <= 300_000
      )
        return left;
    } catch {
      // The review also refuses clock rollback.
    }
    cancel();
    return 0;
  }

  const browser: OidcRecoveryBrowser = {
    pair(form) {
      const maxAge = Math.floor(remaining() / 1000);
      if (!pending || !("pairing" in pending.step)) return undefined;
      if (!maxAge) {
        cancel();
        return undefined;
      }
      if (!matches(recoveryPairing(form), pending.step.pairing))
        return undefined;
      try {
        const { authorizationUrl } = pending.step;
        const cookie = fresh();
        pending.step = { cookie };
        return {
          authorizationUrl,
          setCookie: `${pending.name}=${cookie}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`,
        };
      } catch {
        cancel();
        return undefined;
      }
    },
    callback(search, cookieHeader) {
      if (!remaining() || !pending || !("cookie" in pending.step)) return false;
      const query = callbackQuery(search);
      if (!query?.getAll("state").includes(pending.state)) return false;
      // A response for this flow spends it, including provider errors.
      const { state, issuer, name, resolve, reject } = pending;
      const { cookie } = pending.step;
      clear();
      const { code, iss } = recoveryResponse(search, query);
      // Compare the once-decoded identifier verbatim to the locked target.
      if (
        !code ||
        (iss !== undefined && iss !== issuer) ||
        !matches(singleCookie(cookieHeader, name), cookie)
      ) {
        reject(failure());
        return false;
      }
      // OidcClient expects a copy of state after browser binding is proven.
      resolve({ code, state, stateCookie: state });
      return true;
    },
  };

  return function interact(
    authorizationUrl: string,
    signal: AbortSignal,
    review: Review,
  ): Promise<Reply> {
    if (started) return Promise.reject(failure());
    started = true;
    return new Promise((resolve, reject) => {
      try {
        const { state } = review;
        const name = recoveryCookieName(state);
        if (
          signal.aborted ||
          !name ||
          !validRecoveryStart(authorizationUrl, state)
        )
          return reject(failure());
        const pairing = fresh();
        pending = {
          state,
          issuer: review.issuer,
          name,
          signal,
          remainingMs: review.remainingMs,
          resolve,
          reject,
          step: { pairing, authorizationUrl },
        };
        if (!remaining()) return;
        signal.addEventListener("abort", cancel, { once: true });
        void Promise.resolve(ready(pairing, browser, cancel)).catch(cancel);
      } catch {
        clear();
        reject(failure());
      }
    });
  };
}
