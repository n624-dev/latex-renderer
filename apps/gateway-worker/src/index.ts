import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import {
  errorResponse,
  GATEWAY_RESPONSE_HEADERS,
  gatewayRoute,
  requestIdOptions,
  proxyGatewayJson,
} from "@latex-renderer/gateway-core";

export interface GatewayEnv {
  INTERNAL_API: { fetch: typeof fetch };
}

const app: Hono<{ Bindings: GatewayEnv }> = new Hono();
app.use("*", requestId(requestIdOptions));
app.use("*", secureHeaders());
app.use("*", async (c, next) => {
  for (const [name, value] of Object.entries(GATEWAY_RESPONSE_HEADERS))
    c.header(name, value);
  await next();
  c.res.headers.set("X-Request-Id", c.get("requestId"));
});

app.all("*", async (c) => {
  const id = c.get("requestId");
  const route = gatewayRoute(c.req.path, c.req.method);
  if (route === "health") return c.json({ status: "ok" });
  if (route === "invalid-job")
    return errorResponse("INVALID_JOB_ID", "Job id is invalid", 400, id);
  if (route === "method-not-allowed")
    return errorResponse(
      "METHOD_NOT_ALLOWED",
      "Method is not allowed",
      405,
      id,
    );
  if (route === undefined)
    return errorResponse("NOT_FOUND", "Route not found", 404, id);
  try {
    return await proxyGatewayJson({
      request: c.req.raw,
      requestId: id,
      upstreamPath: route.upstreamPath,
      idempotencyRequired: route.idempotencyRequired,
      bodyRequired: route.bodyRequired,
      fetchUpstream: (input, init) => c.env.INTERNAL_API.fetch(input, init),
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "gateway.error",
        requestId: id,
        errorName: error instanceof TypeError ? "TypeError" : "Error",
      }),
    );
    return errorResponse("GATEWAY_ERROR", "Gateway request failed", 502, id);
  }
});

export default app;
