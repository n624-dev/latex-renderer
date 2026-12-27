import { requestId } from "hono/request-id";
import { getRequestListener, type HttpBindings } from "@hono/node-server";
import { createServer } from "node:http";
import {
  createHttpActivity,
  startHttpService,
} from "../../../deploy/scripts/http-idle-server.mjs";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import {
  errorResponse,
  GATEWAY_RESPONSE_HEADERS,
  gatewayRoute,
  requestIdOptions,
  proxyGatewayJson,
} from "@latex-renderer/gateway-core";
import {
  standaloneGatewayHeader,
  standaloneGatewayMarker,
  validPortEnvironment,
} from "@latex-renderer/shared";

if (process.env.DEPLOYMENT_MODE !== "standalone")
  throw new Error("Standalone Gateway requires DEPLOYMENT_MODE=standalone");
const upstream = exactInternalOrigin(
  process.env.INTERNAL_API_URL ?? "http://127.0.0.1:3103",
);
const app = new Hono<{ Bindings: HttpBindings }>();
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
    const response = await proxyGatewayJson({
      request: c.req.raw,
      requestId: id,
      upstreamPath: route.upstreamPath,
      idempotencyRequired: route.idempotencyRequired,
      bodyRequired: route.bodyRequired,
      fetchUpstream: (input, init) => {
        const url = new URL(input);
        url.protocol = upstream.protocol;
        url.hostname = upstream.hostname;
        url.port = upstream.port;
        // A streamed upload cannot be replayed on a 401. The API key is explicit.
        return fetch(url, { ...init, credentials: "omit" });
      },
    });
    response.headers.set(
      standaloneGatewayHeader,
      await standaloneGatewayMarker(
        c.env.incoming.method ?? "",
        c.env.incoming.url ?? "",
      ),
    );
    return response;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "standalone_gateway.error",
        requestId: id,
        errorName: error instanceof TypeError ? "TypeError" : "Error",
      }),
    );
    return errorResponse("GATEWAY_ERROR", "Gateway request failed", 502, id);
  }
});

const activity = createHttpActivity();
const listener = getRequestListener(activity.track(app.fetch));
startHttpService(
  createServer((request, response) => {
    void listener(request, response);
  }),
  {
    activity,
    name: "standalone-gateway",
    port: validPortEnvironment(process.env, "PORT", 3105),
  },
);

function exactInternalOrigin(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    url.port !== "3103" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.username !== "" ||
    url.password !== ""
  )
    throw new Error("INTERNAL_API_URL must be http://127.0.0.1:3103");
  return url;
}
