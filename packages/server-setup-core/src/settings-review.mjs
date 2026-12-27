import {
  OPERATOR_SETTINGS,
  operatorSettingValues,
} from "./operator-settings.mjs";
import {
  initialServerSetupDefaults,
  SERVER_RUNTIME_LIMITS,
  validateServerSetupReview,
} from "./runtime-review.mjs";
import { SERVER_IDLE_DEFAULTS, SERVER_IDLE_SETTINGS } from "./idle-review.mjs";
import { LAN_HTTPS_COMMON, validateLanHttpsProvider } from "./lan-https.mjs";
import { profileRecord } from "./profile-shape.mjs";
import { parsePsiLimit } from "./psi-limit.mjs";
import { rendererOutputModes } from "./output-mode.mjs";
import {
  BACKUP_PREFLIGHT_KEYS,
  DEFAULT_BACKUP_PREFLIGHT,
} from "./backup-preflight.mjs";
import {
  BACKUP_CALENDARS,
  BACKUP_SCHEDULE_KEY,
  DEFAULT_BACKUP_SCHEDULE,
} from "./backup-schedule.mjs";

const initial = initialServerSetupDefaults();
const allScopes = ["initial", "existing", "ingress"];
const publication = ["initial", "ingress"];
const authentication = ["initial", "existing"];
const field = (type, scopes, options = {}) => ({ type, scopes, ...options });
const text = (scopes, options) => field("string", scopes, options);

export const SERVER_SETUP_SETTINGS = Object.freeze({
  deploymentMode: text(["initial"], {
    values: ["standalone", "cloudflare"],
    default: "standalone",
  }),
  publicOrigin: text(publication),
  publishAdminApiUrl: field("boolean", publication, { default: false }),
  rendererImage: text(["initial"], { default: "managed" }),
  "authentication.backend": text(authentication, {
    values: ["native", "cloudflare-access"],
    default: "native",
  }),
  "authentication.passwordEnabled": field("boolean", authentication, {
    default: true,
  }),
  "authentication.oidcEnabled": field("boolean", authentication, {
    default: false,
  }),
  "authentication.oidc.issuer": text(authentication),
  "authentication.oidc.clientId": text(authentication),
  "authentication.oidc.allowedAlgorithms": field("string[]", authentication, {
    default: ["RS256", "ES256"],
    values: ["RS256", "RS384", "RS512", "ES256", "ES384", "ES512"],
  }),
  "authentication.oidc.displayName": text(authentication, { default: "OIDC" }),
  "authentication.accessRequestsEnabled": field("boolean", authentication, {
    default: true,
  }),
  "authentication.oidc.requestsEnabled": field("boolean", authentication, {
    default: false,
  }),
  "authentication.issuer": text(authentication),
  "authentication.adminAudience": text(authentication),
  "authentication.remoteMcpAudience": text(authentication),
  "ingress.accessScope": text(publication, {
    values: ["local", "lan", "internet"],
  }),
  "ingress.tlsProvider": text(publication, {
    values: ["custom", "automatic", "cloudflare"],
  }),
  "ingress.listenAddress": text(publication, { default: "127.0.0.1" }),
  "ingress.allowedNetworks": field("string[]", publication),
  "ingress.lanHttps.issuerId": text(publication, {
    default: LAN_HTTPS_COMMON.issuerId,
  }),
  "ingress.lanHttps.termsAccepted": field("boolean", publication, {
    default: false,
  }),
  "ingress.lanHttps.provider.provider": text(publication, {
    values: ["akebi-keyless", "akebi-local-acme"],
    default: "akebi-local-acme",
  }),
  "ingress.lanHttps.provider.serverOrigin": text(publication, {
    default: LAN_HTTPS_COMMON.serverOrigin,
  }),
  "ingress.lanHttps.provider.lanDomain": text(publication, {
    default: LAN_HTTPS_COMMON.lanDomain,
  }),
  "ingress.lanHttps.provider.port": field("integer", publication, {
    minimum: 1,
    maximum: 65535,
    default: 443,
  }),
  "ingress.lanHttps.provider.keylessFallback": field("boolean", publication, {
    default: false,
  }),
  ...Object.fromEntries(
    Object.entries(SERVER_RUNTIME_LIMITS).map(
      ([
        name,
        [environment, value, maximum = Number.MAX_SAFE_INTEGER, minimum = 1],
      ]) => [
        "runtime." + name,
        field("integer", allScopes, {
          environment,
          default: value,
          minimum: name === "maximumMemoryBytes" ? 128 * 1024 ** 2 : minimum,
          maximum: name === "jobTimeoutSeconds" ? 840 : maximum,
          unit: name.endsWith("Bytes")
            ? "bytes"
            : name.endsWith("Seconds")
              ? "seconds"
              : "count",
          ...(["maximumMemoryBytes", "maximumSwapBytes"].includes(name)
            ? { multipleOf: 64 * 1024 ** 2 }
            : {}),
        }),
      ],
    ),
  ),
  ...Object.fromEntries(
    Object.entries(SERVER_IDLE_SETTINGS).map(([name, [environment, type]]) => [
      "idle." + name,
      field(type, allScopes, {
        environment,
        default: SERVER_IDLE_DEFAULTS[name],
        ...(type === "integer"
          ? { minimum: 30, maximum: 86400, unit: "seconds" }
          : {}),
        ...(name === "runtimeMode" ? { values: ["classic", "compact"] } : {}),
      }),
    ]),
  ),
  backupSchedule: text(["initial", "existing"], {
    environment: BACKUP_SCHEDULE_KEY,
    values: Object.keys(BACKUP_CALENDARS),
    default: DEFAULT_BACKUP_SCHEDULE,
  }),
  ...Object.fromEntries(
    Object.entries(BACKUP_PREFLIGHT_KEYS).map(([name, environment]) => [
      `backupPreflight.${name}`,
      field("integer", allScopes, {
        environment,
        default: DEFAULT_BACKUP_PREFLIGHT[name],
        minimum: 0,
        maximum: Number.MAX_SAFE_INTEGER,
        unit: "bytes",
      }),
    ]),
  ),
  "runtime.outputMode": text(allScopes, {
    environment: "RENDERER_OUTPUT_MODE",
    values: rendererOutputModes,
    default: "auto",
  }),
  ...Object.fromEntries(
    Object.entries(OPERATOR_SETTINGS).map(([name, definition]) => [
      `operator.${name}`,
      field(definition.type, allScopes, definition),
    ]),
  ),
});

function readPath(root, name) {
  return name.split(".").reduce((value, part) => value?.[part], root);
}

export function setupSettingsValues(review) {
  const profile = review.deployment.authentication;
  const values = {
    deploymentMode: profile.deployment.mode,
    publicOrigin: profile.deployment.publicOrigin,
    publishAdminApiUrl: Boolean(profile.deployment.adminApiUrl),
    rendererImage:
      review.runtime.rendererImage === initial.runtime.rendererImage
        ? "managed"
        : review.runtime.rendererImage,
    authentication: profile.authentication,
    ingress: review.deployment.ingress,
    runtime: {
      ...review.runtime.limits,
      outputMode: review.runtime.outputMode ?? "auto",
    },
    operator: operatorSettingValues(review.operator),
    idle: review.idle ?? SERVER_IDLE_DEFAULTS,
    backupSchedule: review.backupSchedule ?? DEFAULT_BACKUP_SCHEDULE,
    backupPreflight: { ...DEFAULT_BACKUP_PREFLIGHT, ...review.backupPreflight },
  };
  return Object.fromEntries(
    Object.keys(SERVER_SETUP_SETTINGS).map((name) => [
      name,
      readPath(values, name) ?? null,
    ]),
  );
}

export function setupSettingsPatch(input, prefix = "") {
  return Object.fromEntries(
    Object.entries(
      profileRecord(input, "settings patch", [
        ...new Set(
          Object.keys(SERVER_SETUP_SETTINGS)
            .filter((name) => name.startsWith(prefix))
            .map((name) => name.slice(prefix.length).split(".")[0]),
        ),
      ]),
    ).flatMap(([key, value]) => {
      const name = prefix + key;
      return Object.hasOwn(SERVER_SETUP_SETTINGS, name)
        ? [[name, value]]
        : Object.entries(setupSettingsPatch(value, name + "."));
    }),
  );
}

export function patchServerSetupReview(
  base,
  patch,
  scope,
  { preserveOmittedIdle = false } = {},
) {
  const values = setupSettingsValues(base);
  const supplied = (name) => Object.hasOwn(patch, name);
  for (const [name, input] of Object.entries(patch)) {
    const definition =
      Object.hasOwn(SERVER_SETUP_SETTINGS, name) && SERVER_SETUP_SETTINGS[name];
    if (!definition || !definition.scopes.includes(scope))
      throw new Error(
        name === "deploymentMode"
          ? "Deployment migration between Cloudflare and Standalone is unsupported"
          : "A setting is outside this setup scope",
      );
    // Text fields and flags carry a percentage as text.
    const value =
      definition.type === "percent" && input !== null
        ? (parsePsiLimit(input) ?? NaN)
        : input;
    if (value === null && Object.hasOwn(definition, "default")) {
      values[name] = definition.allowUnset ? null : definition.default;
      continue;
    }
    if (
      !(definition.type === "integer"
        ? Number.isSafeInteger(value)
        : definition.type === "string[]"
          ? Array.isArray(value) &&
            value.every((item) => typeof item === "string")
          : definition.type === "percent"
            ? !Number.isNaN(value)
            : typeof value === definition.type) ||
      (definition.values &&
        (Array.isArray(value) ? value : [value]).some(
          (item) => !definition.values.includes(item),
        )) ||
      (!name.startsWith("operator.") &&
        definition.maximum !== undefined &&
        value > definition.maximum) ||
      (definition.minimum !== undefined && value < definition.minimum)
    )
      throw new Error(`Invalid type or value for ${name}`);
    values[name] = value;
  }
  const reject = (prefix) => {
    if (
      Object.keys(patch).some(
        (name) => name === prefix || name.startsWith(prefix + "."),
      )
    )
      throw new Error(
        "A setting does not apply to the selected authentication or HTTPS policy",
      );
  };
  const group = (prefix) =>
    Object.fromEntries(
      Object.entries(values)
        .filter(
          ([name, value]) =>
            value !== null &&
            name.startsWith(prefix + ".") &&
            !name.slice(prefix.length + 1).includes("."),
        )
        .map(([name, value]) => [name.slice(prefix.length + 1), value]),
    );
  const auth = group("authentication");
  const authBefore = base.deployment.authentication;
  if (auth.backend === "cloudflare-access") {
    for (const key of ["passwordEnabled", "oidcEnabled", "oidc"]) {
      reject("authentication." + key);
      delete auth[key];
    }
  } else {
    for (const key of [
      "issuer",
      "adminAudience",
      "remoteMcpAudience",
      "accessRequestsEnabled",
    ]) {
      reject("authentication." + key);
      delete auth[key];
    }
    auth.passwordEnabled ??= true;
    auth.oidcEnabled ??= false;
    if (auth.oidcEnabled) auth.oidc = group("authentication.oidc");
    else reject("authentication.oidc");
  }
  let ingress = base.deployment.ingress;
  let publicOrigin = values.publicOrigin;
  if (scope !== "existing") {
    ingress = { format: 1, mode: values.deploymentMode, ...group("ingress") };
    if (ingress.mode === "cloudflare") {
      ingress.accessScope = supplied("ingress.accessScope")
        ? ingress.accessScope
        : "internet";
      ingress.tlsProvider = supplied("ingress.tlsProvider")
        ? ingress.tlsProvider
        : "cloudflare";
      for (const key of ["listenAddress", "allowedNetworks", "lanHttps"]) {
        reject("ingress." + key);
        delete ingress[key];
      }
    } else {
      if (ingress.accessScope !== "lan") {
        reject("ingress.allowedNetworks");
        delete ingress.allowedNetworks;
      }
      if (ingress.tlsProvider === "automatic") {
        const lanProvider = group("ingress.lanHttps.provider");
        const providerKey = "ingress.lanHttps.provider.provider";
        const fallbackKey = "ingress.lanHttps.provider.keylessFallback";
        if (supplied(providerKey)) {
          if (lanProvider.provider === "akebi-keyless")
            lanProvider.keylessFallback = true;
          else if (
            !supplied(fallbackKey) &&
            base.deployment.ingress?.lanHttps?.provider.provider ===
              "akebi-keyless"
          )
            lanProvider.keylessFallback =
              SERVER_SETUP_SETTINGS[fallbackKey].default;
        }
        const provider = validateLanHttpsProvider({
          format: 1,
          provider: SERVER_SETUP_SETTINGS[providerKey].default,
          serverOrigin: LAN_HTTPS_COMMON.serverOrigin,
          lanDomain: LAN_HTTPS_COMMON.lanDomain,
          keylessFallback: SERVER_SETUP_SETTINGS[fallbackKey].default,
          ...lanProvider,
          address: ingress.listenAddress,
        });
        ingress.lanHttps = {
          format: 1,
          issuerId: LAN_HTTPS_COMMON.issuerId,
          termsAccepted: false,
          ...group("ingress.lanHttps"),
          provider,
        };
        const previous = base.deployment.ingress?.lanHttps;
        if (
          (previous?.provider.serverOrigin !== provider.serverOrigin ||
            previous?.issuerId !== ingress.lanHttps.issuerId) &&
          (provider.provider !== "akebi-local-acme" ||
            !supplied("ingress.lanHttps.termsAccepted"))
        )
          ingress.lanHttps.termsAccepted = false;
        if (!supplied("publicOrigin")) publicOrigin = provider.publicOrigin;
      } else reject("ingress.lanHttps");
    }
    ingress.publicOrigin = publicOrigin;
  }
  if (
    scope === "initial" &&
    !supplied("publicOrigin") &&
    publicOrigin === initial.deployment.ingress.publicOrigin
  )
    throw new Error("Initial setup requires an explicit public HTTPS origin");
  const { adminApiUrl, ...deployment } = authBefore.deployment;
  if (scope === "ingress" && adminApiUrl && !values.publishAdminApiUrl)
    throw new Error("Ingress preserves the published Admin API URL");
  const includeIdle =
    !preserveOmittedIdle ||
    base.idle !== undefined ||
    Object.keys(patch).some((name) => name.startsWith("idle."));
  const backupPreflight = Object.fromEntries(
    Object.keys(BACKUP_PREFLIGHT_KEYS)
      .filter((name) => supplied(`backupPreflight.${name}`))
      .map((name) => [name, values[`backupPreflight.${name}`]]),
  );
  const { outputMode, ...limits } = group("runtime");
  const operator = { ...base.operator };
  for (const name of Object.keys(OPERATOR_SETTINGS))
    if (supplied(`operator.${name}`))
      operator[name] = values[`operator.${name}`];
  const candidate = {
    ...base,
    ...(Object.keys(operator).length ? { operator } : {}),
    deployment: {
      ...base.deployment,
      authentication: {
        ...authBefore,
        deployment: {
          ...deployment,
          mode: values.deploymentMode,
          publicOrigin,
          rendererPublicUrl: publicOrigin,
          ...(values.publishAdminApiUrl ? { adminApiUrl: publicOrigin } : {}),
        },
        authentication: auth,
      },
      ingress,
    },
    runtime: {
      ...base.runtime,
      rendererImage:
        values.rendererImage === "managed"
          ? base.runtime.rendererImage
          : values.rendererImage,
      outputMode,
      limits,
    },
    ...(includeIdle ? { idle: group("idle") } : {}),
    ...(supplied("backupSchedule")
      ? { backupSchedule: values.backupSchedule }
      : {}),
    ...(Object.keys(backupPreflight).length
      ? { backupPreflight: { ...base.backupPreflight, ...backupPreflight } }
      : {}),
  };
  return validateServerSetupReview(candidate, {
    previous: scope === "initial" ? undefined : base,
  });
}

export function setupSettingsView(
  review,
  overrides = {},
  configuredEnvironment,
) {
  const values = setupSettingsValues(review);
  return Object.entries(SERVER_SETUP_SETTINGS).map(([name, schema]) => {
    const host = values[name];
    const override = overrides[schema.environment] ?? null;
    const fallback =
      (name === "authentication.accessRequestsEnabled" &&
        review.deployment.authentication.authentication.backend ===
          "cloudflare-access") ||
      (name === "authentication.oidc.requestsEnabled" &&
        review.deployment.authentication.authentication.oidc)
        ? schema.default
        : name === "authentication.oidc.displayName" &&
            review.deployment.authentication.authentication.oidc
          ? schema.default
          : null;
    return {
      name,
      ...schema,
      host,
      override,
      effective:
        name === "operator.draftPreviewRetentionHours"
          ? Math.min(
              override ?? host ?? Infinity,
              values["operator.artifactRetentionHours"],
            )
          : schema.inherits && readPath(review, name) == null
            ? (override ?? review.operator?.artifactRetentionHours ?? host)
            : (override ?? host ?? fallback),
      ...(schema.environment
        ? {
            hostConfigured:
              configuredEnvironment?.includes(schema.environment) ?? false,
          }
        : {}),
    };
  });
}

export function setupSettingsDiff(base, candidate, overrides = {}) {
  const previous = base ? setupSettingsValues(base) : {};
  const draftRetention = "operator.draftPreviewRetentionHours";
  const artifactRetention = "operator.artifactRetentionHours";
  const previousDraftHost = Math.min(
    previous[draftRetention] ?? Infinity,
    previous[artifactRetention],
  );
  const mergedCandidate = {
    ...candidate,
    operator: { ...base?.operator, ...candidate.operator },
    backupSchedule: candidate.backupSchedule ?? base?.backupSchedule,
    backupPreflight: {
      ...base?.backupPreflight,
      ...candidate.backupPreflight,
    },
  };
  const proposed = setupSettingsValues(mergedCandidate);
  const draftHost = Math.min(
    proposed[draftRetention] ?? Infinity,
    proposed[artifactRetention],
  );
  return setupSettingsView(mergedCandidate, overrides)
    .filter(
      (item) =>
        JSON.stringify(previous[item.name] ?? null) !==
          JSON.stringify(item.host) ||
        (base &&
          ((item.name === draftRetention && previousDraftHost !== draftHost) ||
            (item.allowUnset &&
              (readPath(base, item.name) ?? null) !==
                (readPath(mergedCandidate, item.name) ?? null)))),
    )
    .map(({ name, host, effective, override }) => ({
      name,
      before: previous[name] ?? null,
      after: host,
      effective,
      shadowed: override !== null,
      ...(base &&
      (name === draftRetention
        ? draftHost < previousDraftHost
        : /^operator\.(artifactRetentionHours|(?:jobHistory|sourceHistory|auditLog)RetentionDays)$/.test(
              name,
            )
          ? host < previous[name]
          : /^operator\.draftPreview(?:KeepGenerations|MaxRetainedBytesPerProject)$/.test(
              name,
            ) &&
            host > 0 &&
            (previous[name] === 0 || host < previous[name]))
        ? { retentionReduced: true }
        : {}),
    }));
}
