import { getRequestListener } from "@hono/node-server";
import { createServer } from "node:http";

export function createRendererHttpServer(
  fetch: Parameters<typeof getRequestListener>[0],
) {
  const handleRequest = getRequestListener(fetch, { hostname: "127.0.0.1" });
  return createServer(
    {
      headersTimeout: 10_000,
      // Streaming proxies also send ZIP uploads through this listener.
      requestTimeout: 300_000,
      connectionsCheckingInterval: 1_000,
    },
    (incoming, outgoing) => {
      void handleRequest(incoming, outgoing);
    },
  );
}
