import { Socket } from "node:net";
import {
  OIDC_RECOVERY_QUERY_LIMIT,
  readRecoveryFrame,
  recoveryCallbackFields,
  recoveryConnectionLimit,
  recoveryCookieName,
  recoveryEndpoint,
  recoveryPairing,
  validRecoveryStart,
} from "@latex-renderer/auth";

const recoveryConnections = { active: 0 };

export function pairingValue(form: string) {
  // URLSearchParams would also accept a query string as a form.
  if (form.startsWith("?")) return undefined;
  const value = recoveryPairing(form);
  return value && /^[\w-]{43}$/u.test(value) ? value : undefined;
}

function paired(fields: string[]) {
  const [op, authorizationUrl, setCookie] = fields;
  if (fields.length !== 3 || op !== "paired" || !authorizationUrl || !setCookie)
    return undefined;
  return validateRecoveryRedirect({ authorizationUrl, setCookie });
}

export function validateRecoveryRedirect({
  authorizationUrl,
  setCookie,
}: {
  authorizationUrl: unknown;
  setCookie: unknown;
}) {
  if (
    typeof authorizationUrl !== "string" ||
    typeof setCookie !== "string" ||
    authorizationUrl.length > OIDC_RECOVERY_QUERY_LIMIT ||
    /[^!-~]|#|%(?![0-9a-fA-F]{2})/u.test(authorizationUrl)
  )
    return undefined;
  const url = new URL(authorizationUrl);
  if (url.href !== authorizationUrl) return undefined;
  const state = url.searchParams.get("state") ?? "";
  const name = recoveryCookieName(state);
  if (
    !name ||
    !validRecoveryStart(authorizationUrl, state) ||
    !setCookie.startsWith(name + "=")
  )
    return undefined;
  const age =
    /^[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=([1-9]\d{0,2})$/u.exec(
      setCookie.slice(name.length + 1),
    )?.[1];
  return age && Number(age) <= 300
    ? { authorizationUrl, setCookie }
    : undefined;
}

// Admin runs with the renderer service group as its effective GID. Never
// accept a socket address, credential or arbitrary request from the browser.
export function createOidcRecoveryClient(
  endpoint = recoveryEndpoint(process.getegid?.() ?? -1),
) {
  const request = protectedRequest(endpoint, recoveryConnections);
  return {
    async pair(form: string, signal?: AbortSignal) {
      const value = pairingValue(form);
      if (!value) return undefined;
      return request("pair\n" + value + "\n", paired, signal);
    },
    async callback(
      search: string,
      header: string | undefined,
      signal?: AbortSignal,
    ) {
      const fields = recoveryCallbackFields(search, header);
      if (!fields) return false;
      const { state, cookie, code, iss } = fields;
      const issuerField = iss === undefined ? "" : `iss=${iss}\n`;
      return (
        (await request(
          `callback\n${state}\n${cookie}\n${code}\n${issuerField}`,
          (reply) => reply.length === 1 && reply[0] === "received",
          signal,
        )) === true
      );
    },
  };
}

export function protectedRequest(
  endpoint: ReturnType<typeof recoveryEndpoint>,
  connections = { active: 0 },
) {
  return function request<T>(
    frame: string,
    parse: (fields: string[]) => T,
    signal?: AbortSignal,
  ) {
    return new Promise<T | undefined>((resolve) => {
      if (signal?.aborted || connections.active >= recoveryConnectionLimit)
        return resolve(undefined);
      const socket = new Socket({ allowHalfOpen: true });
      connections.active++;
      const abort = () => {
        socket.destroy();
      };
      socket.once("close", () => {
        connections.active--;
        signal?.removeEventListener("abort", abort);
        resolve(undefined);
      });
      signal?.addEventListener("abort", abort, { once: true });
      let sent = false;
      readRecoveryFrame(socket, "response", (fields) => {
        if (sent && !signal?.aborted) resolve(parse(fields));
        socket.destroy();
      });
      try {
        const check = endpoint.guard();
        socket.connect(endpoint.path, () => {
          try {
            check();
            if (socket.destroyed || signal?.aborted) return abort();
            sent = true;
            socket.end(frame);
          } catch {
            abort();
          }
        });
      } catch {
        abort();
      }
    });
  };
}
