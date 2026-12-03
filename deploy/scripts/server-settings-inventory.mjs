import { dirname, join } from "node:path";
import { parseEnv } from "node:util";
import { setupSettingsView } from "../../packages/server-setup-core/src/index.mjs";
import { ServerInstallStore } from "./server-install-store.mjs";

// Managed env files, including the renderer-io additions to renderer.env.
// Only catalogued values may leave the host adapter.
const renderer = "renderer.env";
const updater = "update-manager.env";
const backup = "backup.env";
const deployment = "deployment.env";
const unit = "systemd";
const root = "/etc/latex-renderer";
const data = "/var/lib/latex-renderer";
const released = "Managed by host preparation or the verified release.";
const external = "Configure the Cloudflare account, DNS and connector externally.";
const update = "Managed by the independent Updater. Changes require its own activation and recovery.";
const security = "Managed by the host credential or isolation policy.";
const hooks = "Host-local backup integration. Setup cannot register arbitrary executables or arguments.";
const visibility = "The managed unit and health checks require this service. Use the supported ingress scope for exposure.";
const attachment = "Requires verified attachment delivery and a trusted origin.";
const readOnly = {
  [renderer]: {
    DATABASE_PATH: [null, released],
    STORAGE_ROOT: [null, released],
    CLIENT_DIST_ROOT: ["/opt/latex-renderer/current/client-dist", released],
    API_KEY_PEPPER_ID: ["v1", security],
    TICKET_SIGNING_KID: ["v1", security],
    TICKET_SIGNING_KEY_DIR: [join(root, "ticket-keys"), security],
    TICKET_SIGNING_KEY_FILE: [null, security, true],
    API_KEY_PEPPER_FILE: [null, security, true],
    AUTH_PASSWORD_PEPPER_FILE: [null, security, true],
    OIDC_CLIENT_SECRET_FILE: [null, "Use setup's dedicated OIDC credential input.", true],
    DOCKER_HOST: [null, security],
    DOCKER_CONFIG: [join(data, "image-manager/docker-config"), security],
    PORT: [["Renderer 3100", "Web 3101", "Admin 3102", "Internal 3103", "MCP 3104", "Standalone Gateway 3105"], released],
    RENDERER_CONTAINER_UID: [10000, security],
    RENDERER_CONTAINER_GID: [10000, security],
    RENDERER_SECCOMP_PROFILE: [null, security],
    RENDERER_APPARMOR_PROFILE: [null, security],
    IMAGE_CLEANUP_INTERVAL_HOURS: [24, "Image Manager cleanup policy."],
    IMAGE_CLEANUP_RETENTION_HOURS: [24, "Image Manager cleanup policy."],
    IMAGE_BUILD_CACHE_MAX_GIB: [2, "Image Manager cleanup policy."],
    IMAGE_MANAGER_HOST: ["127.0.0.1", released],
    IMAGE_MANAGER_PORT: [3110, released],
    IMAGE_MANAGER_URL: ["http://127.0.0.1:3110", released],
    IMAGE_MANAGER_TOKEN_FILE: [null, security, true],
    IMAGE_MANAGER_STATE_ROOT: [join(data, "image-manager"), released],
    RENDERER_ENVIRONMENT_ROOT: [join(data, "environment"), released],
    RENDERER_ENV_FILE: [join(root, renderer), released],
    RENDERER_WORKER_USER: ["latex-render-worker", security],
    IMAGE_MANAGER_REPO_ROOT: ["/opt/latex-renderer/current", released],
    TEXLIVE_IMAGE_REPOSITORY: ["ghcr.io/n624-dev/latex-renderer-texlive", released],
    IMAGE_MANAGER_FETCH_TIMEOUT_MS: [30000, "Image Manager network policy."],
    IMAGE_MANAGER_MAX_OPERATION_LOG_BYTES: [4 * 1024 ** 2, "Image Manager log policy."],
    BACKUP_SOURCE_COORDINATION_DIR: ["/run/latex-renderer-backup-coordination", released],
    WORKER_ID: [null, "Defaults to a generated ID for each Worker start."],
    WORKER_HEALTH_FILE: ["/run/latex-renderer-worker-health/state.json", released],
    PUBLIC_DOCS_SOURCE: ["markdown", "Managed Web documentation bundle."],
    RENDERING_HEALTH_URL: ["http://127.0.0.1:3102/health/rendering", released],
    STATUS_PROBE_TIMEOUT_MS: [1500, released],
    INTERNAL_API_URL: ["http://127.0.0.1:3103", released],
    ALLOW_ROOTFUL_DOCKER: [false, security],
    ALLOW_MUTABLE_RENDERER_IMAGE: [false, security],
    ADMIN_API_ENABLED: [true, visibility],
    ADMIN_UI_ENABLED: [true, visibility],
    AUDIT_EXPORT_CHECKPOINT: [null, "Keep cleanup and encrypted audit export on the same checkpoint."],
    UPLOAD_RESERVATION_MINUTES: [30, "Cleanup recovery deadline. Changing it separately from upload tickets can expire live uploads."],
    RENDERER_RELAY_INSTANCE_ID: [null, "External gateway enrollment."],
    RENDERER_RELAY_INSTANCE_KEY_FILE: [null, "External gateway enrollment.", true],
    RENDERER_RELAY_AGENT_GRANTS_DB: [null, "Optional agent service integration."],
    RENDERER_RELAY_AGENT_PORT: [null, "Optional agent service integration."],
    RENDERER_RELAY_AGENT_SECRET_FILE: [null, "Optional agent service integration.", true],
    REMOTE_MCP_FILE_ORIGINS: ["", attachment],
    REMOTE_MCP_ATTACHMENT_VERIFICATION_USER: [null, attachment, true],
    LATEX_RENDER_ALLOWED_ROOTS: [null, "Local MCP client configuration."],
    LATEX_RENDER_TRUSTED_ADMIN_ORIGINS: [null, "Admin CLI client configuration."],
  },
  [updater]: {
    UPDATE_DEPLOY_USER: ["ubuntu", "Set the deployment account during host preparation. The helper falls back to its sudo caller."],
    UPDATE_MAX_BUNDLE_BYTES: [1024 ** 3, update],
    UPDATE_MAX_ARCHIVE_ENTRIES: [50000, update],
    UPDATE_MAX_EXPANDED_BYTES: [2 * 1024 ** 3, update],
    UPDATE_MAX_EXPANDED_FILE_BYTES: [256 * 1024 ** 2, update],
    UPDATE_MAX_OPERATION_LOG_BYTES: [4 * 1024 ** 2, update],
    UPDATE_LOG_RETENTION_DAYS: [7, update],
    UPDATE_LOG_TOTAL_MAX_BYTES: [40 * 1024 ** 2, update],
    UPDATE_REPOSITORY: ["n624-dev/latex-renderer", released],
    UPDATE_RELEASE_ROOT: ["/opt/latex-renderer/releases", released],
    UPDATE_CURRENT_LINK: ["/opt/latex-renderer/current", released],
    UPDATE_MANAGER_SOCKET: ["/run/latex-renderer/update-manager.sock", released],
    UPDATE_MANAGER_STATE_ROOT: [join(data, "update-manager"), released],
    UPDATE_MANAGER_TOKEN_FILE: [null, security, true],
  },
  [backup]: {
    DATABASE_PATH: [null, released],
    STORAGE_ROOT: [null, released],
    BACKUP_DIRECTORY: [null, released],
    BACKUP_AGE_RECIPIENT_FILE: [null, security, true],
    BACKUP_AGE_IDENTITY_FILE: [null, security, true],
    BACKUP_SOURCE_COORDINATION_DIR: ["/run/latex-renderer-backup-coordination", released],
    BACKUP_PREFLIGHT_PROFILE: [join(root, renderer), released],
    BACKUP_UPLOAD_EXECUTABLE: [null, hooks],
    BACKUP_UPLOAD_ARGS_JSON: [[], hooks, true],
    AUDIT_EXPORT_CHECKPOINT: [null, "Keep cleanup and encrypted audit export on the same checkpoint."],
    AUDIT_EXPORT_BATCH_SIZE: [10000, "Encrypted audit export service policy."],
    AUDIT_EXPORT_MAX_BATCHES: [20, "Encrypted audit export service policy."],
  },
  [deployment]: {
    CLOUDFLARE_ACCOUNT_ID: [null, external],
    CLOUDFLARE_TUNNEL_ID: [null, external],
    CLOUDFLARE_ZONE_NAME: [null, external],
    CLOUDFLARE_LEGACY_HOSTNAMES: ["", external],
    CLOUDFLARE_API_TOKEN: [null, "Use the deployment account's Wrangler login or a scoped credential.", true],
  },
};

const aliases = {
  DEPLOYMENT_MODE: "deploymentMode",
  PUBLIC_ORIGIN: "publicOrigin",
  RENDERER_PUBLIC_URL: "publicOrigin",
  ADMIN_API_URL: "publishAdminApiUrl",
  RENDERER_IMAGE: "rendererImage",
  AUTH_BACKEND: "authentication.backend",
  AUTH_PASSWORD_ENABLED: "authentication.passwordEnabled",
  AUTH_OIDC_ENABLED: "authentication.oidcEnabled",
  OIDC_ISSUER: "authentication.oidc.issuer",
  OIDC_CLIENT_ID: "authentication.oidc.clientId",
  OIDC_DISPLAY_NAME: "authentication.oidc.displayName",
  OIDC_ALLOWED_ALGORITHMS: "authentication.oidc.allowedAlgorithms",
  CLOUDFLARE_ACCESS_ISSUER: "authentication.issuer",
  CLOUDFLARE_ADMIN_AUDIENCE: "authentication.adminAudience",
  CLOUDFLARE_REMOTE_MCP_AUDIENCE: "authentication.remoteMcpAudience",
  INGRESS_ACCESS_SCOPE: "ingress.accessScope",
  INGRESS_TLS_PROVIDER: "ingress.tlsProvider",
  INGRESS_LISTEN_ADDRESS: "ingress.listenAddress",
  INGRESS_LAN_NETWORKS: "ingress.allowedNetworks",
  INGRESS_LAN_PROVIDER: "ingress.lanHttps.provider.provider",
  INGRESS_LAN_SERVER_ORIGIN: "ingress.lanHttps.provider.serverOrigin",
  INGRESS_LAN_DOMAIN: "ingress.lanHttps.provider.lanDomain",
  INGRESS_LAN_ISSUER: "ingress.lanHttps.issuerId",
  INGRESS_LAN_KEYLESS_FALLBACK: "ingress.lanHttps.provider.keylessFallback",
  INGRESS_LAN_CA_TERMS_ACCEPTED: "ingress.lanHttps.termsAccepted",
};

function changes(scopes) {
  return { web: scopes, cui: scopes, cli: scopes };
}

function inventoryRow(environment, file, defaultValue, effective, source, scopes, reason, secret = false) {
  return { environment, file, default: defaultValue, effective, source, changes: changes(scopes), reason, secret };
}

export async function readSettingsInventory(contents, gid) {
  const files = { [renderer]: parseEnv(contents ?? "") };
  const store = new ServerInstallStore(join(root, "installation-transaction"), {});
  for (const file of [updater, backup, deployment]) {
    const shared = file === backup;
    try {
      const text = await store.read({
        path: join(root, file), gid: shared ? gid : 0,
        mode: shared ? 0o640 : 0o600, maximum: 64 * 1024,
      });
      files[file] = parseEnv(text ?? "");
    } catch {
      files[file] = null;
    }
  }
  return supplementalInventory(files);
}

export function supplementalInventory(files = {}) {
  const main = files[renderer] ?? {};
  const rows = Object.entries(readOnly).flatMap(([file, settings]) =>
    Object.entries(settings).map(([key, [fallback, reason, secret]]) => {
      const rendererOverride = file === updater && key !== "UPDATE_DEPLOY_USER" && Object.hasOwn(main, key);
      const stored = rendererOverride ? renderer : file;
      const raw = files[stored]?.[key];
      const defaultValue = key === "AUDIT_EXPORT_CHECKPOINT" && files[file]?.DATABASE_PATH
        ? join(dirname(files[file].DATABASE_PATH), "audit", "export.checkpoint") : fallback;
      const fromUnit = [
        "API_KEY_PEPPER_FILE", "AUTH_PASSWORD_PEPPER_FILE", "OIDC_CLIENT_SECRET_FILE",
        "IMAGE_MANAGER_TOKEN_FILE", "BACKUP_AGE_RECIPIENT_FILE", "BACKUP_AGE_IDENTITY_FILE",
        "UPDATE_MANAGER_TOKEN_FILE", "IMAGE_MANAGER_HOST", "IMAGE_MANAGER_PORT", "IMAGE_MANAGER_URL",
        "UPDATE_MANAGER_SOCKET", "UPDATE_MANAGER_STATE_ROOT", "INTERNAL_API_URL", "WORKER_HEALTH_FILE",
        "BACKUP_SOURCE_COORDINATION_DIR", "BACKUP_PREFLIGHT_PROFILE", "DOCKER_CONFIG", "PORT",
      ].includes(key);
      const unavailable = files[stored] === null ||
        (raw !== undefined && (/\p{Cc}/u.test(raw) || (file === deployment && /[$`]/.test(raw))));
      const effective = secret || unavailable ? null : raw === undefined ? defaultValue :
        typeof fallback === "number" ? (/^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null) :
        typeof fallback === "boolean" ? (fallback ? raw !== "false" : raw === "true") : raw;
      return inventoryRow(key, file, secret ? null : defaultValue, effective,
        unavailable ? "unavailable" : raw !== undefined ? stored : fromUnit ? unit : "default",
        key === "UPDATE_DEPLOY_USER" ? ["initial"] : [], reason, secret);
    }));
  rows.push(inventoryRow("AUTH_MODE", renderer, null, main.AUTH_MODE ?? null,
    main.AUTH_MODE === undefined ? "default" : renderer, [],
    "Legacy authentication selector. Use setup's authentication choices."));
  return rows;
}

export function setupEnvironmentInventory(review, settings = {}) {
  const typed = setupSettingsView(review, settings.overrides, settings.configuredEnvironment);
  const names = new Map(typed.map((item) => [item.name, item]));
  const rows = typed.filter((item) => item.environment).map((item) => [item.environment, item]);
  for (const [key, name] of Object.entries(aliases)) rows.push([key, names.get(name)]);
  return [
    ...rows.map(([key, item]) => inventoryRow(key, renderer,
      key === "DRAFT_PREVIEW_RETENTION_HOURS" ? 24 : item.default ?? null,
      key === "ADMIN_API_URL" ? (item.effective ? review.deployment.authentication.deployment.adminApiUrl : null) : item.effective,
      item.override != null ? "SQLite" :
        item.inherits && !item.hostConfigured && review.operator?.artifactRetentionHours != null ? item.inherits :
        key === "DRAFT_PREVIEW_RETENTION_HOURS" && item.host !== item.effective ? "ARTIFACT_RETENTION_HOURS" :
        settings.configuredEnvironment?.includes(key) || (key.startsWith("AUTH_") && settings.configuredEnvironment?.includes("AUTH_MODE")) ? renderer : "default",
      item.scopes, item.description ?? `Use ${item.name} in setup.`)),
    ...(settings.inventory ?? supplementalInventory()),
  ].sort((a, b) => a.environment.localeCompare(b.environment) || a.file.localeCompare(b.file));
}

export function inventoryLine(row) {
  const value = row.secret ? "[redacted]" : row.effective ?? "—";
  const scopes = Object.entries(row.changes).map(([channel, values]) =>
    `${channel.toUpperCase()} ${values.join(", ") || "—"}`).join(" / ");
  return `${row.environment} (${row.file}) · ${value} · ${row.source} · default ${row.default ?? "—"} · ${scopes} · ${row.reason}`;
}
