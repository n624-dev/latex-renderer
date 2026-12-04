import {
  gatewayForwardingHeader,
  movedGatewayOperations,
  standaloneGatewayHeader,
} from "@latex-renderer/shared";

const warning = {
  code: "REVERSE_PROXY_OUTDATED",
  message: "reverse proxy configuration is outdated",
  guidance:
    "For setup-managed ingress, re-run sudo n624-latex server setup --web --ingress. For an operator-owned proxy, merge the routes from deploy/reverse-proxy/ as documented in DEPLOYMENT.md, then validate and reload the proxy.",
} as const;

const unknown = {
  code: "REVERSE_PROXY_UNKNOWN",
  message: "reverse proxy routing could not be verified",
  guidance:
    "Check that the configured HTTPS origin is reachable and serves the Standalone Gateway routes.",
} as const;

export function createReverseProxyStatus(
  publicOrigin: string,
  request: typeof fetch = globalThis.fetch,
) {
  let pending: Promise<typeof warning | typeof unknown | null> | undefined;
  async function probe() {
    // Use the configured origin even for status requests made over the local API.
    const signal = AbortSignal.timeout(3_000);
    const routes = await Promise.all(
      movedGatewayOperations.map(async ([method, path]) => {
        try {
          const response = await request(new URL(path, publicOrigin), {
            method,
            redirect: "error",
            credentials: "omit",
            signal,
          });
          await response.body?.cancel();
          if (response.headers.get(gatewayForwardingHeader) === "1")
            return "forwarded";
          if (
            response.status === 401 &&
            response.headers.get(standaloneGatewayHeader) === "1"
          )
            return "direct";
          return "unknown";
        } catch {
          return "unknown";
        }
      }),
    );
    if (routes.includes("forwarded")) return warning;
    return routes.every((route) => route === "direct") ? null : unknown;
  }
  return () =>
    (pending ??= probe().finally(() => {
      pending = undefined;
    }));
}
