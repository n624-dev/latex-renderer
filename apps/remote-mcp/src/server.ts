import { createRemoteMcpRuntime } from "./runtime.js";
import { createAdaptorServer } from "@hono/node-server";
import {
  startHttpService,
  createHttpActivity,
} from "../../../deploy/scripts/http-idle-server.mjs";
import { createBrowserAuthenticationFromEnvironment } from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import { RemoteOAuthService } from "@latex-renderer/remote-mcp-core";
import {
  boundedIntegerEnvironment,
  exactHttpsOrigin,
  loadResourceLimits,
  positiveBytesEnvironment,
  positiveIntegerEnvironment,
  validPortEnvironment,
} from "@latex-renderer/shared";
import {
  createRemoteMcpApp,
  AnonymousRegistrationLimiter,
  defaultRelayClockSkewMs,
  maxRelayClockSkewMs,
} from "./app.js";
import { oauthDiagnostics } from "./diagnostics.js";
import { relayTransportsFromEnvironment } from "./relay-identity.js";
import { loadLocalRelay } from "./relay-agent.js";

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0)
    throw new Error(`${name} is required`);
  return value;
}

const publicOrigin = exactHttpsOrigin(required("PUBLIC_ORIGIN")),
  database = new RendererDatabase(required("DATABASE_PATH"));
database.migrate();
const authentication = createBrowserAuthenticationFromEnvironment(
  database,
  "CLOUDFLARE_REMOTE_MCP_AUDIENCE",
);
const oauth = new RemoteOAuthService(
    database,
    publicOrigin,
    new URL("/mcp", publicOrigin).toString(),
    Date.now,
    oauthDiagnostics(required("STORAGE_ROOT")),
  ),
  runtime = createRemoteMcpRuntime({
    database,
    publicOrigin,
    storageRoot: required("STORAGE_ROOT"),
    rendererVersion: required("RENDERER_IMAGE"),
    maxQueueLength: positiveIntegerEnvironment(
      process.env,
      "MAX_QUEUE_LENGTH",
      100,
    ),
    maxUserStorageBytes: positiveBytesEnvironment(
      process.env,
      "MAX_USER_STORAGE_BYTES",
      1024 * 1024 * 1024,
    ),
    environmentRoot: "/var/lib/latex-renderer/environment",
    sourceLimits: loadResourceLimits(process.env),
    maxOutputBytes: positiveBytesEnvironment(
      process.env,
      "MAX_OUTPUT_BYTES",
      200 * 1024 * 1024,
    ),
    artifactRetentionHours: positiveIntegerEnvironment(
      process.env,
      "ARTIFACT_RETENTION_HOURS",
      24,
    ),
    minFreeStorageBytes: positiveBytesEnvironment(
      process.env,
      "MIN_FREE_STORAGE_BYTES",
      5 * 1024 * 1024 * 1024,
    ),
  }),
  registrationLimiter = new AnonymousRegistrationLimiter(),
  { instanceId, https: relayIdentity } = relayTransportsFromEnvironment(
    publicOrigin,
    process.env,
  ),
  appDependencies = {
    ...runtime,
    browserAuth: authentication.browserAuth,
  },
  relayAgent = loadLocalRelay(appDependencies, instanceId, process.env),
  app = createRemoteMcpApp({
    ...appDependencies,
    registrationLimiter,
    oauth,
    ...(relayIdentity === undefined
      ? {}
      : {
          relayIdentity,
          relayClockSkewMs: boundedIntegerEnvironment(
            process.env,
            "RENDERER_RELAY_CLOCK_SKEW_MS",
            defaultRelayClockSkewMs,
            0,
            maxRelayClockSkewMs,
          ),
        }),
    ...(relayAgent === undefined ? {} : { localRelay: relayAgent.handle }),
  }),
  port = validPortEnvironment(process.env, "PORT", 3104);

const activity = createHttpActivity();
startHttpService(
  createAdaptorServer({
    fetch: activity.track(app.fetch),
    hostname: "127.0.0.1",
  }),
  {
    activity,
    port,
    name: "remote_mcp",
    onIdle: () => {
      runtime.personalFonts.dispose();
      relayAgent?.close();
      database.close();
    },
    busyUntil: () =>
      Math.max(
        oauth.idleBlockedUntil(),
        runtime.personalFonts.idleBlockedUntil(),
        relayAgent?.idleBlockedUntil() ?? 0,
        registrationLimiter.idleBlockedUntil(),
        authentication.browserAuth.idleBlockedUntil(),
      ),
    onListening: (info) => {
      console.log(
        JSON.stringify({
          event: "remote_mcp.started",
          address: info.address,
          port: info.port,
          resource: oauth.resource,
        }),
      );
    },
  },
);
