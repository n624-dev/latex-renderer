import { execFile } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { connect } from "node:tls";
import { URL } from "node:url";
import { promisify } from "node:util";
import {
  createLanHttpsAuthorityClient,
  requestLanHttpsAuthorityJson,
} from "../lan-https/authority-client.mjs";
import { controlledServerSetupRelease } from "./server-setup-initial-host.mjs";
import {
  setupDiagnostics,
  setupOperationStatus,
  requireSetupIdle,
} from "./server-setup-operations.mjs";
import { setupDatabasePath, readSetupDatabase } from "./server-setup-state.mjs";
import { handleBackupRequest } from "./backup-control.mjs";
import { readBackupRetentionPolicy } from "./backup-retention.mjs";
import { withHostMutationLock } from "./mutation-lock.mjs";
import { pendingUpdatePoint } from "./update-recovery-host.mjs";

const unit = "latex-renderer-public-mcp-agent.service";
const agentFile = "/etc/latex-renderer/chatgpt/agent.env";
const execute = promisify(execFile);
async function run(file, args) {
  const operation = execute(file, args, {
    env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8" },
    timeout: 120000,
    maxBuffer: 1024 * 1024,
  });
  operation.child.stdin.end();
  return (await operation).stdout;
}
const privileged = (...args) =>
  run("/usr/bin/python3", [
    "-I",
    "-B",
    "-S",
    "/usr/local/libexec/privileged-runtime.py",
    ...args,
  ]);
const systemctl = (...args) => run("/usr/bin/systemctl", [...args, unit]);
async function optional(read) {
  try {
    return await read();
  } catch {
    return null;
  }
}

function httpsOrigin(input) {
  const url = new URL(input);
  if (url.protocol !== "https:" || url.origin !== input)
    throw new Error("Invalid relay origin");
  return url.origin;
}
export async function readAgent() {
  let origin = null;
  try {
    const info = await lstat(agentFile);
    if (
      info.uid !== 0 ||
      !info.isFile() ||
      info.size > 8192 ||
      info.mode & 0o077 ||
      (await realpath(agentFile)) !== agentFile
    )
      throw new Error("Invalid registration");
    const file = await readFile(agentFile, "utf8");
    origin = httpsOrigin(
      /^RENDERER_RELAY_GATEWAY_ORIGIN=(.+)$/m.exec(file)?.[1],
    );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const state = await systemctl(
    "show",
    "--property=LoadState,ActiveState,UnitFileState",
  );
  return {
    origin,
    active: /^ActiveState=active$/m.test(state),
    failed: /^ActiveState=failed$/m.test(state),
    enabled: /^UnitFileState=enabled$/m.test(state),
    installed: /^LoadState=loaded$/m.test(state),
  };
}

export async function setupAction(action, value) {
  if (action === "acknowledge") {
    await requireSetupIdle();
    if (
      !/^rp-\d{13}-[a-f0-9]{12}$/.test(value) ||
      value !== (await pendingUpdatePoint())?.id
    )
      throw new Error("Point changed");
    await privileged("recovery-point", "acknowledge", value);
    return;
  }
  return withHostMutationLock(() => changeAgent(action, value));
}

async function changeAgent(action, value) {
  await requireSetupIdle();
  const current = await readAgent();
  if (!current.installed) throw new Error("Agent unavailable");
  const release = await controlledServerSetupRelease();
  if (action === "register" && !current.origin) {
    await privileged(
      "setup",
      "agent",
      release,
      "--connect",
      httpsOrigin(value),
    );
    await systemctl("enable", "--now");
    return;
  }
  if (!current.origin || current.origin !== value)
    throw new Error("Registration changed");
  switch (action) {
    case "start":
      await systemctl("enable", "--now");
      break;
    case "rotate":
      await privileged(
        "setup",
        "agent",
        release,
        "--connect",
        current.origin,
        "--rotate-agent-key",
      );
      if (!current.enabled) await systemctl("enable");
      await systemctl("restart");
      break;
    case "stop":
      await systemctl("disable", "--now");
      break;
    case "retire":
      await privileged("setup", "agent", release, "--retire-key");
      await systemctl("disable", "--now");
      break;
    default:
      throw new Error("Unknown action");
  }
}
export function setupOwners() {
  return readSetupDatabase(setupDatabasePath, (db) =>
    db
      .prepare(
        `SELECT u.id, u.display_name AS name, c.login_name AS login
 FROM users u LEFT JOIN local_credentials c ON c.user_id=u.id
 WHERE u.role='owner' AND u.status='active' ORDER BY u.display_name,u.id`,
      )
      .all(),
  );
}
export async function setupPoints() {
  const result = JSON.parse(await privileged("recovery-point", "status"));
  const pending = await pendingUpdatePoint();
  if (Boolean(pending) !== result.pending)
    throw new Error("Recovery state changed");
  return {
    pending,
    bytes: result.bytes,
    points: result.points.map(({ id, createdAt, archive }) => ({
      id,
      createdAt,
      bytes: archive.bytes,
    })),
  };
}

export async function setupTerms(
  provider,
  issuerId,
  transport = requestLanHttpsAuthorityJson,
) {
  // Metadata is public. Never open the installation identity or enroll here.
  const { issuers } = await createLanHttpsAuthorityClient({
    provider,
    identityKey: generateKeyPairSync("ed25519").privateKey,
    transport,
  }).metadata();
  const issuer = issuers.find(({ id }) => id === issuerId);
  if (!issuer) throw new Error("Issuer unavailable");
  const directory = await transport(new URL(issuer.directoryUrl), {
    method: "GET",
  });
  const url = new URL(directory.body?.meta?.termsOfService);
  if (
    directory.status !== 200 ||
    url.protocol !== "https:" ||
    url.username ||
    url.password
  )
    throw new Error("Terms unavailable");
  return url.href;
}

function certificateExpiry(origin) {
  const url = new URL(origin);
  return new Promise((resolve, reject) => {
    const socket = connect({
      host: url.hostname.replace(/^\[|\]$/g, ""),
      port: Number(url.port || 443),
      servername: url.hostname,
      signal: globalThis.AbortSignal.timeout(3000),
    });
    // Read the peer certificate even on an expiry error. No application data is sent.
    function finish() {
      const expiry = socket.getPeerX509Certificate()?.validTo;
      socket.destroy();
      if (expiry) resolve(new Date(expiry).toISOString());
      else reject(new Error("Certificate unavailable"));
    }
    socket.once("secureConnect", finish);
    socket.once("error", finish);
  });
}

async function backupSummary() {
  const { latestBackup, latestVerification } = await handleBackupRequest(
    "retention\n",
    {
      directory: "/var/lib/latex-renderer/backups",
      databasePath: setupDatabasePath,
      readPolicy: (path) => readSetupDatabase(path, readBackupRetentionPolicy),
    },
  );
  return {
    latest: latestBackup,
    verified: Boolean(
      latestBackup && latestBackup.archive === latestVerification?.archive,
    ),
  };
}

export async function proxyState(origin) {
  const { createReverseProxyStatus } =
    await import("../../apps/admin-api/dist/services/reverse-proxy-status.js");
  return (await createReverseProxyStatus(origin)())?.code ?? "ok";
}
export async function setupOverview(review) {
  const { authentication, ingress } = review.deployment;
  const { publicOrigin, mode } = authentication.deployment;
  const [diagnostics, backup, expiresAt, proxy, agent, pending, operation] =
    await Promise.all([
      optional(setupDiagnostics),
      optional(backupSummary),
      optional(() => certificateExpiry(publicOrigin)),
      mode === "standalone"
        ? optional(() => proxyState(publicOrigin))
        : "external",
      optional(readAgent),
      optional(async () => Boolean(await pendingUpdatePoint())),
      optional(setupOperationStatus),
    ]);
  return {
    diagnostics,
    backup,
    expiresAt,
    proxy,
    managed: ingress?.mode === "standalone",
    agent,
    pending,
    recovery: operation
      ? (operation.installation?.kind ??
        (operation.authentication ? "existing" : false))
      : null,
  };
}
