import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createAdaptorServer } from "@hono/node-server";
import {
  startHttpService,
  createHttpActivity,
} from "../../../deploy/scripts/http-idle-server.mjs";
import { ApiKeyService } from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import { fontPeerUid } from "@latex-renderer/database/font-handoff";
import { loadSigningKeyRing, TicketService } from "@latex-renderer/ticket";
import {
  loadResourceLimits,
  positiveBytesEnvironment,
  positiveIntegerEnvironment,
  validPortEnvironment,
} from "@latex-renderer/shared";
import { createInternalApp } from "./app.js";

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0)
    throw new Error(`${name} is required`);
  return value;
}

const database = new RendererDatabase(required("DATABASE_PATH"));
database.migrate();
const pepperId = process.env.API_KEY_PEPPER_ID ?? "v1";
const pepperPath = process.env.CREDENTIALS_DIRECTORY
  ? join(process.env.CREDENTIALS_DIRECTORY, "api-key-pepper")
  : required("API_KEY_PEPPER_FILE");
const pepper = readFileSync(pepperPath);
const signingKid = process.env.TICKET_SIGNING_KID ?? "v1";
const signingKeys = loadSigningKeyRing(
  signingKid,
  process.env.TICKET_SIGNING_KEY_DIR,
  process.env.TICKET_SIGNING_KEY_FILE,
);
const sourceLimits = loadResourceLimits(process.env);
const shutdown = new AbortController();
const app = createInternalApp({
  shutdown: shutdown.signal,
  fontInspection: { workerUid: fontPeerUid("api") },
  database,
  apiKeys: new ApiKeyService(database, new Map([[pepperId, pepper]]), pepperId),
  tickets: new TicketService(
    database,
    "latex-renderer",
    "latex-render",
    signingKeys.active,
    signingKeys.verification,
  ),
  rendererPublicUrl: required("RENDERER_PUBLIC_URL"),
  ...(process.env.PUBLIC_ORIGIN === undefined
    ? {}
    : { publicOrigin: process.env.PUBLIC_ORIGIN }),
  environmentRoot:
    process.env.RENDERER_ENVIRONMENT_ROOT ??
    "/var/lib/latex-renderer/environment",
  rendererVersion: process.env.RENDERER_IMAGE ?? "latex-renderer:development",
  maxUploadBytes: sourceLimits.maxUploadBytes,
  sourceLimits,
  storageRoot: required("STORAGE_ROOT"),
  maxOutputBytes: positiveBytesEnvironment(
    process.env,
    "MAX_OUTPUT_BYTES",
    200 * 1024 * 1024,
  ),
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
  minFreeStorageBytes: positiveBytesEnvironment(
    process.env,
    "MIN_FREE_STORAGE_BYTES",
    5 * 1024 * 1024 * 1024,
  ),
  artifactRetentionHours: positiveIntegerEnvironment(
    process.env,
    "ARTIFACT_RETENTION_HOURS",
    24,
  ),
});

const port = validPortEnvironment(process.env, "PORT", 3103);
const activity = createHttpActivity();
startHttpService(
  createAdaptorServer({
    fetch: activity.track(app.fetch),
    hostname: "127.0.0.1",
  }),
  {
    activity,
    port,
    name: "internal_api",
    onIdle: () => {
      shutdown.abort();
      database.close();
    },
    onListening: (info) => {
      console.log(
        JSON.stringify({
          event: "internal_api.started",
          address: info.address,
          port: info.port,
        }),
      );
    },
  },
);
