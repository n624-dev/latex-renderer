import { readFileSync } from "node:fs";
import { PLATFORM_VERSION } from "@latex-renderer/shared";
import { pairingLifetimeMs } from "./agent-pairing.js";
import { parseGatewayClientConfig } from "./client-config.js";
import { downloadLinkLifetimeMs } from "./downloads.js";
import { createGateway } from "./gateway.js";
import { HttpsCredentialKeys } from "./https-credential-keys.js";
import { createPeerRateLimiter } from "./rate-limit.js";
import { SqliteConnectionStore } from "./sqlite-connections.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function integer(
  name: string,
  max = Number.MAX_SAFE_INTEGER,
  fallback?: number,
): number {
  const value = Number(process.env[name] ?? fallback ?? required(name));
  if (!Number.isSafeInteger(value) || value < 1 || value > max)
    throw new Error(`${name} must be a valid integer`);
  return value;
}

function key(name: string): Buffer {
  const value = readFileSync(required(name), "utf8").trim();
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length !== 32 || bytes.toString("base64url") !== value)
    throw new Error(`${name} must contain a 32-byte key`);
  return bytes;
}

const origin = required("GATEWAY_PUBLIC_ORIGIN"),
  port = integer("GATEWAY_PORT", 65535);
const clients = parseGatewayClientConfig(
  JSON.parse(readFileSync(required("GATEWAY_CLIENTS_FILE"), "utf8")) as unknown,
  origin,
);
for (const warning of clients.warnings)
  console.warn(
    JSON.stringify({ event: "public_mcp_gateway.client_config", warning }),
  );
const store = new SqliteConnectionStore(required("GATEWAY_DATABASE"));
const maxTimerMs = 2_147_483_647;
const limits = {
  pending: integer("GATEWAY_MAX_PENDING"),
  maxBodyBytes: integer("GATEWAY_MAX_BODY_BYTES"),
  maxSourceBytes: integer("GATEWAY_MAX_SOURCE_BYTES"),
  maxResponseBytes: integer("GATEWAY_MAX_RESPONSE_BYTES"),
  maxDownloadBytes: integer("GATEWAY_MAX_DOWNLOAD_BYTES"),
  maxSockets: integer("GATEWAY_MAX_AGENT_SOCKETS"),
  concurrency: integer("GATEWAY_MAX_OPERATIONS"),
  registrations: integer("GATEWAY_MAX_REGISTRATIONS"),
  pendingPerPeer: integer(
    "GATEWAY_MAX_PENDING_PER_IP",
    Number.MAX_SAFE_INTEGER,
    8,
  ),
  timeoutMs: integer("GATEWAY_TIMEOUT_MS", maxTimerMs, 60_000),
  pairingLifetimeMs: integer(
    "GATEWAY_PAIRING_LIFETIME_MS",
    maxTimerMs,
    pairingLifetimeMs,
  ),
  downloadLinkLifetimeMs: integer(
    "GATEWAY_DOWNLOAD_LINK_LIFETIME_MS",
    maxTimerMs,
    downloadLinkLifetimeMs,
  ),
  attempts: {
    perTransport: integer(
      "GATEWAY_PAIR_ATTEMPTS_PER_TRANSPORT",
      Number.MAX_SAFE_INTEGER,
      10,
    ),
    perInstance: integer(
      "GATEWAY_PAIR_ATTEMPTS_PER_INSTANCE",
      Number.MAX_SAFE_INTEGER,
      10,
    ),
    total: integer("GATEWAY_PAIR_ATTEMPTS_TOTAL", Number.MAX_SAFE_INTEGER, 100),
  },
};
// Both limits key on the address the reverse proxy supplies in X-Real-IP.
const allowRegistration = createPeerRateLimiter({
  perMinute: integer("GATEWAY_REGISTRATIONS_PER_IP_MINUTE"),
  maxPeers: limits.pending,
});
const allowAuthorization = createPeerRateLimiter({
  perMinute: integer(
    "GATEWAY_AUTHORIZATIONS_PER_IP_MINUTE",
    Number.MAX_SAFE_INTEGER,
    30,
  ),
  maxPeers: 4096,
});
const gateway = createGateway({
  store,
  origin,
  version: PLATFORM_VERSION,
  limits,
  fileOrigins: process.env.GATEWAY_FILE_ORIGINS,
  secrets: {
    refresh: key("GATEWAY_REFRESH_KEY_FILE"),
    pairing: key("GATEWAY_PAIRING_KEY_FILE"),
    references: key("GATEWAY_REFERENCE_KEY_FILE"),
    https: new HttpsCredentialKeys(
      "current",
      new Map([["current", key("GATEWAY_HTTPS_KEY_FILE")]]),
    ),
  },
  clientMode: clients.mode,
  legacyPins: clients.legacyPins,
  blockedHosts: clients.blockedHosts,
  auditClient: (host) =>
    console.info(
      JSON.stringify({
        event: "public_mcp_gateway.oauth_consent",
        clientHost: host,
      }),
    ),
  dcrRedirectUris: clients.dcrRedirectUris,
  cimdClients: clients.cimdClients,
  allowRegistration,
  allowAuthorization,
});

gateway.cleanup();
const cleanup = setInterval(gateway.cleanup, 3600_000).unref();
gateway.server.listen(port, "127.0.0.1");
for (const event of ["SIGTERM", "SIGINT"] as const)
  process.once(event, () => {
    clearInterval(cleanup);
    gateway.closeConnections();
    gateway.server.close(() => store.close());
  });
