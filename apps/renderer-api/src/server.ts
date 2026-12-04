import { mkdir } from "node:fs/promises";
import { createAdaptorServer } from "@hono/node-server";
import {
  startHttpService,
  createHttpActivity,
} from "../../../deploy/scripts/http-idle-server.mjs";
import { RendererDatabase } from "@latex-renderer/database";
import { loadSigningKeyRing, TicketService } from "@latex-renderer/ticket";
import {
  loadResourceLimits,
  positiveBytesEnvironment,
  positiveIntegerEnvironment,
  validPortEnvironment,
} from "@latex-renderer/shared";
import { createRendererApp } from "./app.js";
import { readLoopbackProxyTrust } from "./gateway-forwarding-limit.js";

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0)
    throw new Error(`${name} is required`);
  return value;
}

const storageRoot = required("STORAGE_ROOT");
await mkdir(storageRoot, { recursive: true, mode: 0o770 });
const database = new RendererDatabase(required("DATABASE_PATH"));
database.migrate();
const signingKid = process.env.TICKET_SIGNING_KID ?? "v1",
  signingKeys = loadSigningKeyRing(
    signingKid,
    process.env.TICKET_SIGNING_KEY_DIR,
    process.env.TICKET_SIGNING_KEY_FILE,
  );
const tickets = new TicketService(
  database,
  "latex-renderer",
  "latex-render",
  signingKeys.active,
  signingKeys.verification,
);
const app = createRendererApp(
  {
    database,
    tickets,
    storageRoot,
    ...loadResourceLimits(process.env),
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
  },
  process.env.DEPLOYMENT_MODE === "standalone",
  readLoopbackProxyTrust(process.env.STANDALONE_TRUST_LOOPBACK_PROXY),
);
const port = validPortEnvironment(process.env, "PORT", 3100);
const activity = createHttpActivity();
startHttpService(
  createAdaptorServer({
    fetch: activity.track(app.fetch),
    hostname: "127.0.0.1",
  }),
  {
    activity,
    port,
    name: "renderer_api",
    onIdle: () => database.close(),
    onListening: (info) => {
      console.log(
        JSON.stringify({
          event: "renderer_api.started",
          address: info.address,
          port: info.port,
        }),
      );
    },
  },
);
