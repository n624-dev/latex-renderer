import {
  retentionWord,
  retentionOptions,
} from "../../packages/server-setup-core/src/retention-options.mjs";
import {
  attachmentSetting,
  attachmentSettingDefinitions,
} from "../../packages/server-setup-core/src/runtime-settings.mjs";
import { activeRuntimeBuilder } from "./runtime-builder-image.mjs";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { setupSettingsView } from "../../packages/server-setup-core/src/index.mjs";
import { ServerInstallStore } from "./server-install-store.mjs";
import {
  effectiveNormalUpdateMode,
  freshImageUpdatePolicy,
  imageUpdatePolicyNeedsInitialization,
  installedImageUpdatePolicy,
  normalUpdateModes,
} from "./image-update-policy.mjs";

// Managed env files, including the renderer-io additions to renderer.env.
// Only catalogued values may leave the host adapter.
const renderer = "renderer.env";
const updater = "update-manager.env";
const backup = "backup.env";
const deployment = "deployment.env";
const unit = "systemd";
const root = "/etc/latex-renderer";
const data = "/var/lib/latex-renderer";
const imageStateRoot = "/var/lib/latex-renderer-image-manager";
const imageState = "image-manager/state.json";
const released = "Managed by host preparation or the verified release.";
const external =
  "Configure the Cloudflare account, DNS and connector externally.";
const update =
  "Managed by the independent Updater. Changes require its own activation and recovery.";
const security = "Managed by the host credential or isolation policy.";
const hooks =
  "Host-local backup integration. Setup cannot register arbitrary executables or arguments.";
const visibility =
  "The managed unit and health checks require this service. Use the supported ingress scope for exposure.";
const attachment = "DEPLOYMENT.md#attachment-imports-from-host-urls";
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
    OIDC_CLIENT_SECRET_FILE: [
      null,
      "Use setup's dedicated OIDC credential input.",
      true,
    ],
    DOCKER_HOST: [null, security],
    DOCKER_CONFIG: [join(imageStateRoot, "docker-config"), security],
    PORT: [
      [
        "Renderer 3100",
        "Web 3101",
        "Admin 3102",
        "Internal 3103",
        "MCP 3104",
        "Standalone Gateway 3105",
      ],
      released,
    ],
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
    IMAGE_MANAGER_STATE_ROOT: [imageStateRoot, released],
    RENDERER_ENVIRONMENT_ROOT: [join(data, "environment"), released],
    RENDERER_ENV_FILE: [join(root, renderer), released],
    RENDERER_WORKER_USER: ["latex-render-worker", security],
    IMAGE_MANAGER_REPO_ROOT: ["/opt/latex-renderer/current", released],
    TEXLIVE_IMAGE_REPOSITORY: [
      "ghcr.io/n624-dev/latex-renderer-texlive",
      released,
    ],
    IMAGE_MANAGER_FETCH_TIMEOUT_MS: [30000, "Image Manager network policy."],
    IMAGE_MANAGER_MAX_OPERATION_LOG_BYTES: [
      4 * 1024 ** 2,
      "Image Manager log policy.",
    ],
    BACKUP_SOURCE_COORDINATION_DIR: [
      "/run/latex-renderer-backup-coordination",
      released,
    ],
    WORKER_ID: [null, "Defaults to a generated ID for each Worker start."],
    WORKER_HEALTH_FILE: [
      "/run/latex-renderer-worker-health/state.json",
      released,
    ],
    RENDERING_HEALTH_URL: ["http://127.0.0.1:3102/health/rendering", released],
    STATUS_PROBE_TIMEOUT_MS: [1500, released],
    INTERNAL_API_URL: ["http://127.0.0.1:3103", released],
    ALLOW_ROOTFUL_DOCKER: [false, security],
    ALLOW_MUTABLE_RENDERER_IMAGE: [false, security],
    ADMIN_API_ENABLED: [true, visibility],
    ADMIN_UI_ENABLED: [true, visibility],
    AUDIT_EXPORT_CHECKPOINT: [
      null,
      "Keep cleanup and encrypted audit export on the same checkpoint.",
    ],
    UPLOAD_RESERVATION_MINUTES: [
      30,
      "Cleanup recovery deadline. Changing it separately from upload tickets can expire live uploads.",
    ],
    RENDERER_RELAY_HTTPS_ENABLED: [null, "Managed in server setup."],
    RENDERER_RELAY_INSTANCE_ID: [null, "External gateway enrollment."],
    RENDERER_RELAY_INSTANCE_KEY_FILE: [
      null,
      "External gateway enrollment.",
      true,
    ],
    RENDERER_RELAY_AGENT_GRANTS_DB: [
      null,
      "Optional agent service integration.",
    ],
    RENDERER_RELAY_AGENT_PORT: [null, "Optional agent service integration."],
    RENDERER_RELAY_AGENT_SECRET_FILE: [
      null,
      "Optional agent service integration.",
      true,
    ],
    ...Object.fromEntries(
      Object.entries(attachmentSettingDefinitions).map(
        ([key, { fallback }]) => [key, [fallback, "web_" + key]],
      ),
    ),
    REMOTE_MCP_FILE_ORIGINS: ["", attachment],
    REMOTE_MCP_ATTACHMENT_VERIFICATION_USER: [null, attachment, true],
    LATEX_RENDER_ALLOWED_ROOTS: [null, "Local MCP client configuration."],
    LATEX_RENDER_TRUSTED_ADMIN_ORIGINS: [
      null,
      "Admin CLI client configuration.",
    ],
  },
  [updater]: {
    UPDATE_DEPLOY_USER: [
      "ubuntu",
      "Set the deployment account during host preparation. The helper falls back to its sudo caller.",
    ],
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
    UPDATE_MANAGER_SOCKET: [
      "/run/latex-renderer/update-manager.sock",
      released,
    ],
    UPDATE_MANAGER_STATE_ROOT: [join(data, "update-manager"), released],
    UPDATE_MANAGER_TOKEN_FILE: [null, security, true],
  },
  [backup]: {
    DATABASE_PATH: [null, released],
    STORAGE_ROOT: [null, released],
    BACKUP_DIRECTORY: [null, released],
    BACKUP_AGE_RECIPIENT_FILE: [null, security, true],
    BACKUP_AGE_IDENTITY_FILE: [null, security, true],
    BACKUP_SOURCE_COORDINATION_DIR: [
      "/run/latex-renderer-backup-coordination",
      released,
    ],
    BACKUP_PREFLIGHT_PROFILE: [join(root, renderer), released],
    BACKUP_UPLOAD_EXECUTABLE: [null, hooks],
    BACKUP_UPLOAD_ARGS_JSON: [[], hooks, true],
    AUDIT_EXPORT_CHECKPOINT: [
      null,
      "Keep cleanup and encrypted audit export on the same checkpoint.",
    ],
    AUDIT_EXPORT_BATCH_SIZE: [10000, "Encrypted audit export service policy."],
    AUDIT_EXPORT_MAX_BATCHES: [20, "Encrypted audit export service policy."],
  },
  [deployment]: {
    CLOUDFLARE_ACCOUNT_ID: [null, external],
    CLOUDFLARE_TUNNEL_ID: [null, external],
    CLOUDFLARE_ZONE_NAME: [null, external],
    CLOUDFLARE_LEGACY_HOSTNAMES: ["", external],
    CLOUDFLARE_API_TOKEN: [
      null,
      "Use the deployment account's Wrangler login or a scoped credential.",
      true,
    ],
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
  OIDC_REQUESTS_ENABLED: "authentication.oidc.requestsEnabled",
  CLOUDFLARE_ACCESS_REQUESTS_ENABLED: "authentication.accessRequestsEnabled",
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

function inventoryRow(
  environment,
  file,
  defaultValue,
  effective,
  source,
  scopes,
  reason,
  secret = false,
) {
  return {
    environment,
    file,
    default: defaultValue,
    effective,
    source,
    changes: changes(scopes),
    reason,
    secret,
  };
}

// The state holds the signed advisory checkpoint (catalog up to 512 KiB)
// next to the update policy, so allow well beyond that bound.
export const imageUpdateStateMaxBytes = 4 * 1024 * 1024;

async function readImageUpdateState(directory) {
  try {
    if (resolve(directory) !== directory)
      throw new Error("Non-canonical Image Manager state directory");
    const parent = await lstat(directory);
    if (
      !parent.isDirectory() ||
      parent.uid !== 0 ||
      parent.mode & 0o022 ||
      (await realpath(directory)) !== directory
    )
      throw new Error("Unsafe Image Manager state directory");
    const handle = await open(
      join(directory, "state.json"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const maximum = imageUpdateStateMaxBytes;
      const info = await handle.stat();
      if (
        !info.isFile() ||
        info.uid !== 0 ||
        info.nlink !== 1 ||
        info.mode & 0o022 ||
        info.size > maximum
      )
        throw new Error("Unsafe Image Manager state");
      const bytes = Buffer.alloc(maximum + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== info.size)
        throw new Error("Image Manager state changed while reading");
      const state = JSON.parse(bytes.toString("utf8", 0, bytesRead));
      if (
        state?.version !== 1 ||
        !state.desired ||
        typeof state.desired !== "object" ||
        Array.isArray(state.desired)
      )
        throw new Error("Invalid Image Manager state");
      return state;
    } finally {
      await handle.close();
    }
  } catch (error) {
    // null means absent, false means the current choice could not be read.
    return error.code === "ENOENT" ? null : false;
  }
}

function imageUpdateInventory(main, state, initial) {
  const desired = state?.desired ?? {};
  const setup = initial
    ? freshImageUpdatePolicy
    : state !== false && imageUpdatePolicyNeedsInitialization(state)
      ? installedImageUpdatePolicy(main)
      : null;
  const unreadable = !initial && state === false;
  const explicitMode = normalUpdateModes.includes(desired.normalAutoUpdateMode);
  const explicitSecurity =
    typeof desired.securityAutoUpdateEnabled === "boolean";
  const mode =
    setup?.normalAutoUpdateMode ?? effectiveNormalUpdateMode(desired);
  const enabled =
    setup?.securityAutoUpdateEnabled ??
    (explicitSecurity ? desired.securityAutoUpdateEnabled : null);
  const setupSource = initial ? "initial setup" : renderer;
  const sharedSource = unreadable ? "unavailable" : setup ? setupSource : null;
  return [
    inventoryRow(
      "activeRuntimeBuilder",
      imageState,
      null,
      activeRuntimeBuilder(state?.current),
      unreadable ? "unavailable" : imageState,
      [],
      "Builder of the active Runtime.",
    ),
    inventoryRow(
      "normalAutoUpdateMode",
      imageState,
      freshImageUpdatePolicy.normalAutoUpdateMode,
      unreadable ? null : mode,
      sharedSource ??
        (explicitMode
          ? imageState
          : mode === "daily"
            ? "legacy autoUpdate"
            : "unset"),
      [],
      "Fresh-install default. Configure normal TeX image following in the Image Manager.",
    ),
    inventoryRow(
      "securityAutoUpdateEnabled",
      imageState,
      freshImageUpdatePolicy.securityAutoUpdateEnabled,
      unreadable ? null : enabled,
      sharedSource ?? (explicitSecurity ? imageState : "unset"),
      [],
      "Fresh-install default. Configure security update authorization in the Image Manager.",
    ),
  ];
}

export async function readSettingsInventory(
  contents,
  gid,
  { initial = false } = {},
) {
  const files = { [renderer]: parseEnv(contents ?? "") };
  const store = new ServerInstallStore(
    join(root, "installation-transaction"),
    {},
  );
  for (const file of [updater, backup, deployment]) {
    const shared = file === backup;
    try {
      const text = await store.read({
        path: join(root, file),
        gid: shared ? gid : 0,
        mode: shared ? 0o640 : 0o600,
        maximum: 64 * 1024,
      });
      files[file] = parseEnv(text ?? "");
    } catch {
      files[file] = null;
    }
  }
  const imageUpdateState = initial
    ? null
    : await readImageUpdateState(
        files[renderer].IMAGE_MANAGER_STATE_ROOT ?? imageStateRoot,
      );
  return supplementalInventory(files, { initial, imageUpdateState });
}

export function supplementalInventory(
  files = {},
  { initial = false, imageUpdateState = null } = {},
) {
  const main = files[renderer] ?? {};
  const rows = Object.entries(readOnly).flatMap(([file, settings]) =>
    Object.entries(settings).map(([key, [fallback, reason, secret]]) => {
      const rendererOverride =
        file === updater &&
        key !== "UPDATE_DEPLOY_USER" &&
        Object.hasOwn(main, key);
      const stored = rendererOverride ? renderer : file;
      const raw = files[stored]?.[key];
      const defaultValue =
        key === "AUDIT_EXPORT_CHECKPOINT" && files[file]?.DATABASE_PATH
          ? join(
              dirname(files[file].DATABASE_PATH),
              "audit",
              "export.checkpoint",
            )
          : fallback;
      const fromUnit = [
        "API_KEY_PEPPER_FILE",
        "AUTH_PASSWORD_PEPPER_FILE",
        "OIDC_CLIENT_SECRET_FILE",
        "IMAGE_MANAGER_TOKEN_FILE",
        "BACKUP_AGE_RECIPIENT_FILE",
        "BACKUP_AGE_IDENTITY_FILE",
        "UPDATE_MANAGER_TOKEN_FILE",
        "IMAGE_MANAGER_HOST",
        "IMAGE_MANAGER_PORT",
        "IMAGE_MANAGER_URL",
        "UPDATE_MANAGER_SOCKET",
        "UPDATE_MANAGER_STATE_ROOT",
        "INTERNAL_API_URL",
        "WORKER_HEALTH_FILE",
        "BACKUP_SOURCE_COORDINATION_DIR",
        "BACKUP_PREFLIGHT_PROFILE",
        "DOCKER_CONFIG",
        "PORT",
      ].includes(key);
      let invalidAttachmentLimit = false;
      if (
        file === renderer &&
        Object.hasOwn(attachmentSettingDefinitions, key)
      ) {
        try {
          attachmentSetting(key, main);
        } catch {
          invalidAttachmentLimit = true;
        }
      }
      const unavailable =
        invalidAttachmentLimit ||
        files[stored] === null ||
        (raw !== undefined &&
          (/\p{Cc}/u.test(raw) || (file === deployment && /[$`]/.test(raw))));
      const effective =
        secret || unavailable
          ? null
          : raw === undefined
            ? defaultValue
            : typeof fallback === "number"
              ? /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw))
                ? Number(raw)
                : null
              : typeof fallback === "boolean"
                ? fallback
                  ? raw !== "false"
                  : raw === "true"
                : raw;
      return inventoryRow(
        key,
        file,
        secret ? null : defaultValue,
        effective,
        unavailable
          ? "unavailable"
          : raw !== undefined
            ? stored
            : fromUnit
              ? unit
              : "default",
        key === "UPDATE_DEPLOY_USER" ? ["initial"] : [],
        reason,
        secret,
      );
    }),
  );
  rows.push(
    inventoryRow(
      "AUTH_MODE",
      renderer,
      null,
      main.AUTH_MODE ?? null,
      main.AUTH_MODE === undefined ? "default" : renderer,
      [],
      "Legacy authentication selector. Use setup's authentication choices.",
    ),
  );
  return [...rows, ...imageUpdateInventory(main, imageUpdateState, initial)];
}

export function setupEnvironmentInventory(
  review,
  settings = {},
  { initial = false } = {},
) {
  const typed = setupSettingsView(
    review,
    settings.overrides,
    settings.configuredEnvironment,
  );
  const names = new Map(typed.map((item) => [item.name, item]));
  const rows = typed
    .filter((item) => item.environment)
    .map((item) => [item.environment, item]);
  for (const [key, name] of Object.entries(aliases))
    rows.push([key, names.get(name)]);
  return [
    ...rows.map(([key, item]) =>
      inventoryRow(
        key,
        renderer,
        key === "DRAFT_PREVIEW_RETENTION_HOURS" ? 24 : (item.default ?? null),
        key === "ADMIN_API_URL"
          ? item.effective
            ? review.deployment.authentication.deployment.adminApiUrl
            : null
          : item.effective,
        item.override != null
          ? "SQLite"
          : item.inherits &&
              !item.hostConfigured &&
              review.operator?.artifactRetentionHours != null
            ? item.inherits
            : key === "DRAFT_PREVIEW_RETENTION_HOURS" &&
                item.host !== item.effective
              ? "ARTIFACT_RETENTION_HOURS"
              : settings.configuredEnvironment?.includes(key) ||
                  (key.startsWith("AUTH_") &&
                    settings.configuredEnvironment?.includes("AUTH_MODE"))
                ? renderer
                : "default",
        item.scopes,
        item.description ?? `Use ${item.name} in setup.`,
      ),
    ),
    ...(settings.inventory ?? supplementalInventory({}, { initial })),
  ].sort(
    (a, b) =>
      a.environment.localeCompare(b.environment) ||
      a.file.localeCompare(b.file),
  );
}

export function inventoryLine(row, translate) {
  const display = (value) =>
    retentionWord(row.environment, value, translate) ?? value ?? "—";
  const value = row.secret ? "[redacted]" : display(row.effective);
  const scopes = Object.entries(row.changes)
    .map(
      ([channel, values]) =>
        `${channel.toUpperCase()} ${values.join(", ") || "—"}`,
    )
    .join(" / ");
  const reason =
    (translate &&
      Object.hasOwn(attachmentSettingDefinitions, row.environment) &&
      translate(row.reason)) ||
    (translate &&
      row.environment === "IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES" &&
      translate("keepPreviewRuntimesHelp")) ||
    (translate &&
      retentionOptions(row.environment)?.map(display).join(" / ")) ||
    row.reason;
  return `${row.environment} (${row.file}) ${value} ${row.source} default ${display(row.default)} ${scopes} ${reason}`;
}
