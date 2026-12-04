import {
  gatewayForwardingHeader,
  movedGatewayRoutes,
} from "@latex-renderer/shared";

const warning = {
  code: "REVERSE_PROXY_OUTDATED",
  message: "reverse proxy configuration is outdated",
  guidance:
    "For setup-managed ingress, re-run sudo n624-latex server setup --web --ingress. For an operator-owned proxy, merge the routes from deploy/reverse-proxy/ as documented in DEPLOYMENT.md, then validate and reload the proxy.",
} as const;

export function createReverseProxyStatus(
  publicOrigin: string,
  request: typeof fetch = globalThis.fetch,
) {
  let pending: Promise<typeof warning | null> | undefined;
  async function probe() {
    // Use the configured origin even for status requests made over the local API.
    const signal = AbortSignal.timeout(3_000);
    const forwarded = await Promise.all(
      Object.values(movedGatewayRoutes).map(async (path) => {
        try {
          const response = await request(new URL(path, publicOrigin), {
            method: "HEAD",
            redirect: "error",
            signal,
          });
          return response.headers.get(gatewayForwardingHeader) === "1";
        } catch {
          return false;
        }
      }),
    );
    return forwarded.includes(true) ? warning : null;
  }
  return () =>
    (pending ??= probe().finally(() => {
      pending = undefined;
    }));
}
