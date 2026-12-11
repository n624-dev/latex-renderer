import { getRequestListener } from "@hono/node-server";
import { createServer } from "node:http";

export function createRendererHttpServer(
  fetch: Parameters<typeof getRequestListener>[0],
) {
  const handleRequest = getRequestListener(fetch, { hostname: "127.0.0.1" });
  return createServer(
    {
      headersTimeout: 10_000,
      // The Renderer also receives ZIP uploads through this listener.
      requestTimeout: 120_000,
      connectionsCheckingInterval: 1_000,
    },
    (incoming, outgoing) => {
      void handleRequest(incoming, outgoing);
    },
  );
}
