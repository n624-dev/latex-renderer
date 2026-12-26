import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createAdaptorServer } from "@hono/node-server";
import { readHttpServicesSnapshot } from "../../../deploy/scripts/http-services.mjs";
import { waitingWork } from "../../../deploy/scripts/management-work.mjs";
import {
  readHealthComponents,
  readWorkerHealthAsync,
} from "../../../deploy/scripts/worker-health.mjs";
import {
  startHttpService,
  createHttpActivity,
} from "../../../deploy/scripts/http-idle-server.mjs";
import {
  ApiKeyService,
  createBrowserAuthenticationFromEnvironment,
} from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import { loadSigningKeyRing, TicketService } from "@latex-renderer/ticket";
import {
  loadResourceLimits,
  positiveBytesEnvironment,
  positiveIntegerEnvironment,
  validPortEnvironment,
} from "@latex-renderer/shared";
import { createAdminApp } from "./app.js";
import { ImageManagerClient } from "./services/image-manager.js";
import {
  recordPolicyEvents,
  UpdateManagerClient,
} from "./services/update-manager.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}
if (process.env.ADMIN_API_ENABLED === "false")
  throw new Error("Admin API is disabled by configuration");
const database = new RendererDatabase(required("DATABASE_PATH"));
database.migrate();
const authentication = createBrowserAuthenticationFromEnvironment(database);
const pepperId = process.env.API_KEY_PEPPER_ID ?? "v1";
const pepperPath = process.env.CREDENTIALS_DIRECTORY
  ? join(process.env.CREDENTIALS_DIRECTORY, "api-key-pepper")
  : required("API_KEY_PEPPER_FILE");
const activeTicketKid = process.env.TICKET_SIGNING_KID ?? "v1";
const signingKeys = loadSigningKeyRing(
  activeTicketKid,
  process.env.TICKET_SIGNING_KEY_DIR,
  process.env.TICKET_SIGNING_KEY_FILE,
);
const verificationTicketKids = signingKeys.verification
  .map((key) => key.kid)
  .sort();
const imageManagerUrl = process.env.IMAGE_MANAGER_URL;
const imageManagerTokenPath = imageManagerUrl
  ? process.env.CREDENTIALS_DIRECTORY
    ? join(process.env.CREDENTIALS_DIRECTORY, "image-manager-token")
    : required("IMAGE_MANAGER_TOKEN_FILE")
  : undefined;
const imageManager =
  imageManagerUrl && imageManagerTokenPath
    ? new ImageManagerClient(
        imageManagerUrl,
        readFileSync(imageManagerTokenPath, "utf8").trim(),
      )
    : undefined;
const updateManagerSocket = process.env.UPDATE_MANAGER_SOCKET;
const updateManagerTokenPath = updateManagerSocket
  ? process.env.CREDENTIALS_DIRECTORY
    ? join(process.env.CREDENTIALS_DIRECTORY, "update-manager-token")
    : required("UPDATE_MANAGER_TOKEN_FILE")
  : undefined;
const updateManager =
  updateManagerSocket && updateManagerTokenPath
    ? new UpdateManagerClient(
        updateManagerSocket,
        readFileSync(updateManagerTokenPath, "utf8").trim(),
      )
    : undefined;
const app = createAdminApp({
  httpServices: readHttpServicesSnapshot,
  managementWork: () =>
    waitingWork({ imageStateDirectory: process.env.IMAGE_MANAGER_STATE_ROOT }),
  workerStatus: readWorkerHealthAsync,
  healthComponents: readHealthComponents,
  database,
  apiKeys: new ApiKeyService(
    database,
    new Map([[pepperId, readFileSync(pepperPath)]]),
    pepperId,
  ),
  browserAuth: authentication.browserAuth,
  deploymentMode: authentication.deploymentMode,
  publicOrigin: authentication.publicOrigin,
  allowedOrigins: new Set([authentication.publicOrigin]),
  writeEnabled: process.env.ADMIN_API_WRITE_ENABLED !== "false",
  storageRoot: required("STORAGE_ROOT"),
  rendererVersion: required("RENDERER_IMAGE"),
  ...(imageManager ? { imageManager } : {}),
  ...(updateManager ? { updateManager } : {}),
  ...loadResourceLimits(process.env),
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
  environmentRoot:
    process.env.RENDERER_ENVIRONMENT_ROOT ??
    "/var/lib/latex-renderer/environment",
  activeTicketKid,
  verificationTicketKids,
  renderTickets: {
    tickets: new TicketService(
      database,
      "latex-renderer",
      "latex-render",
      signingKeys.active,
      signingKeys.verification,
    ),
    rendererPublicUrl:
      process.env.RENDERER_PUBLIC_URL ?? authentication.publicOrigin,
  },
});
const activity = createHttpActivity();
// Catch up on each start and occasionally while running. In compact mode both
// services sleep, and each read wakes the controller, so keep the interval long.
let policyTimer: ReturnType<typeof setTimeout> | undefined;
let closing = false;
async function syncPolicyAudit() {
  if (!updateManager) return;
  try {
    const state = await updateManager.state();
    if (!closing) recordPolicyEvents(database, state);
  } catch {
    console.warn("Could not sync update policy audit events. Will retry.");
  }
  if (!closing)
    policyTimer = setTimeout(() => void syncPolicyAudit(), 60 * 60_000).unref();
}
startHttpService(
  createAdaptorServer({
    fetch: activity.track(app.fetch),
    hostname: "127.0.0.1",
  }),
  {
    activity,
    port: validPortEnvironment(process.env, "PORT", 3102),
    name: "admin_api",
    busyUntil: () => authentication.browserAuth.idleBlockedUntil(),
    onIdle: () => {
      closing = true;
      clearTimeout(policyTimer);
      database.close();
    },
    onListening: (info) => {
      void syncPolicyAudit();
      console.log(
        JSON.stringify({
          event: "admin_api.started",
          address: info.address,
          port: info.port,
        }),
      );
    },
  },
);
