import { setTimeout as delay } from "node:timers/promises";
import {
  gatewayForwardingHeader,
  movedGatewayOperations,
  standaloneGatewayHeader,
  standaloneGatewayMarker,
  standaloneProbeAuthorization,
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

const refreshIntervalMs = 15_000;
type Result = typeof warning | typeof unknown | null;

export function createReverseProxyStatus(
  publicOrigin: string,
  request: typeof fetch = globalThis.fetch,
) {
  let pending: Promise<Result> | undefined;
  let completed: { result: Result; refreshAt: number } | undefined;
  async function probe(): Promise<Result> {
    const check = async ([
      method,
      path,
    ]: (typeof movedGatewayOperations)[number]) => {
      try {
        // Use the configured origin even for status requests made over the local API.
        const response = await request(new URL(path, publicOrigin), {
          method,
          redirect: "error",
          credentials: "omit",
          headers: { Authorization: standaloneProbeAuthorization },
          // Waiting for rate or connection capacity is outside this request's timeout.
          signal: AbortSignal.timeout(3_000),
        });
        await response.body?.cancel();
        if (response.headers.get(gatewayForwardingHeader) === "1")
          return "forwarded";
        if (
          response.status === 401 &&
          response.headers.get(standaloneGatewayHeader) ===
            (await standaloneGatewayMarker(method, path))
        )
          return "direct";
        return "unknown";
      } catch {
        return "unknown";
      }
    };
    // Nginx allows 20 connections and 21 immediate requests per peer.
    // Start the refill interval after a reply, so DNS/TLS setup doesn't
    // consume the second needed for two more requests at 120/min.
    const active = new Set<ReturnType<typeof check>>();
    const start = (operation: (typeof movedGatewayOperations)[number]) => {
      const pending = check(operation);
      active.add(pending);
      return pending.finally(() => {
        active.delete(pending);
      });
    };
    const probes = movedGatewayOperations.slice(0, 12).map(start);
    await Promise.race(probes);
    await delay(1_100);
    for (const operation of movedGatewayOperations.slice(12)) {
      if (active.size >= 20) await Promise.race(active);
      probes.push(start(operation));
    }
    const routes = await Promise.all(probes);
    if (routes.includes("forwarded")) return warning;
    return routes.every((route) => route === "direct") ? null : unknown;
  }
  return () => {
    if (completed && performance.now() < completed.refreshAt)
      return Promise.resolve(completed.result);
    return (pending ??= probe()
      .then((result) => {
        completed = {
          result,
          refreshAt: performance.now() + refreshIntervalMs,
        };
        return result;
      })
      .finally(() => {
        pending = undefined;
      }));
  };
}
