import { parseEnvironmentFile } from "./production-profile.mjs";
import {
  importServerSetupProfile,
  validateServerSetupProfile,
  serverSetupProfileEnvironment,
} from "./profile-model.mjs";
import {
  accessRequestSetting,
  parseBrowserAuthenticationSelection,
  validateBrowserAuthenticationSelection,
  browserAuthenticationRequirements,
} from "./browser-auth-selection.mjs";
import { profileRecord as record } from "./profile-shape.mjs";
import {
  INGRESS_PROFILE_KEYS,
  serverIngressFromEnvironment,
} from "./ingress-review.mjs";

const SELECTION_KEYS = [
  "AUTH_BACKEND",
  "AUTH_PASSWORD_ENABLED",
  "AUTH_OIDC_ENABLED",
  "OIDC_DISPLAY_NAME",
  "OIDC_REQUESTS_ENABLED",
  "CLOUDFLARE_ACCESS_REQUESTS_ENABLED",
];

// Every enabled method must pass existing production-profile validation.
export function importServerSetupAuthenticationReview(contents) {
  const values = parseEnvironmentFile(contents);
  if (INGRESS_PROFILE_KEYS.some((key) => values.has(key)))
    throw new Error(
      "Authentication-only import cannot preserve ingress settings; use the deployment review API",
    );
  const selection = parseBrowserAuthenticationSelection(values);
  const requests = accessRequestSetting(selection, (key) => values.get(key));
  const legacy = (mode) => {
    const projected = new Map(values);
    for (const key of SELECTION_KEYS) projected.delete(key);
    projected.set("AUTH_MODE", mode);
    return importServerSetupProfile(environmentContents(projected));
  };
  if (selection.backend === "cloudflare-access") {
    const checked = legacy("cloudflare-access");
    return reviewFromProfiles(selection, checked, undefined, requests);
  }
  const password = selection.passwordEnabled ? legacy("password") : undefined;
  const oidc = selection.oidcEnabled ? legacy("oidc") : undefined;
  return reviewFromProfiles(selection, password ?? oidc, oidc, requests);
}

// Existing format-1 callers stay unchanged; JSON migration is always explicit.
export function migrateServerSetupAuthenticationReview(input) {
  return importServerSetupAuthenticationReview(
    environmentContents(serverSetupProfileEnvironment(input)),
  );
}

export function validateServerSetupAuthenticationReview(input) {
  const model = record(input, "authentication review", [
    "format",
    "deployment",
    "authentication",
  ]);
  if (model.format !== 2)
    throw new Error("Server authentication review format must be 2");
  const auth = record(model.authentication, "authentication", [
    "backend",
    "passwordEnabled",
    "oidcEnabled",
    "oidc",
    "issuer",
    "accessRequestsEnabled",
    "adminAudience",
    "remoteMcpAudience",
  ]);
  const legacy = (authentication) =>
    validateServerSetupProfile({
      format: 1,
      deployment: model.deployment,
      authentication,
    });
  if (auth.backend === "cloudflare-access") {
    record(auth, "Cloudflare authentication", [
      "backend",
      "issuer",
      "accessRequestsEnabled",
      "adminAudience",
      "remoteMcpAudience",
    ]);
    const checked = legacy({
      mode: "cloudflare-access",
      issuer: auth.issuer,
      adminAudience: auth.adminAudience,
      remoteMcpAudience: auth.remoteMcpAudience,
    });
    return reviewFromProfiles(
      { backend: "cloudflare-access" },
      checked,
      undefined,
      auth.accessRequestsEnabled,
    );
  }
  record(auth, "native authentication", [
    "backend",
    "passwordEnabled",
    "oidcEnabled",
    "oidc",
  ]);
  let oidc;
  if (Object.hasOwn(auth, "oidc"))
    oidc = record(auth.oidc, "OIDC configuration", [
      "issuer",
      "clientId",
      "allowedAlgorithms",
      "displayName",
      "requestsEnabled",
    ]);
  const selection = validateBrowserAuthenticationSelection({
    backend: auth.backend,
    passwordEnabled: auth.passwordEnabled,
    oidcEnabled: auth.oidcEnabled,
    ...(oidc && Object.hasOwn(oidc, "displayName")
      ? { oidcDisplayName: oidc.displayName }
      : {}),
  });
  if (selection.oidcEnabled !== Boolean(oidc))
    throw new Error(
      "OIDC configuration must exist exactly when OIDC is enabled",
    );
  const passwordProfile = selection.passwordEnabled
    ? legacy({ mode: "password" })
    : undefined;
  const oidcProfile = oidc
    ? legacy({
        mode: "oidc",
        issuer: oidc.issuer,
        clientId: oidc.clientId,
        ...(Object.hasOwn(oidc, "allowedAlgorithms")
          ? { allowedAlgorithms: oidc.allowedAlgorithms }
          : {}),
      })
    : undefined;
  return reviewFromProfiles(
    selection,
    passwordProfile ?? oidcProfile,
    oidcProfile,
    oidc?.requestsEnabled,
  );
}

// renderer.env stores one unquoted KEY=value line per setting, and its
// readers must all see the same label. systemd and Node's parseEnv read a
// quote that starts the value as quoting; systemd reads a backslash as an
// escape, and one at the end joins the following line; parseEnv ends the
// value at "#". A quote after the first character is text for every reader.
// The code lets a setup session name the setting that has to change.
export function requireSerializableOidcDisplayName(review) {
  const displayName = review.authentication.oidc?.displayName;
  if (displayName !== undefined && /^["'`]|[\\#]/.test(displayName))
    throw Object.assign(
      new Error(
        "OIDC display name must not start with a quote or contain a backslash or #",
      ),
      { code: "OIDC_DISPLAY_NAME_CHANGE_REQUIRED" },
    );
}

export function serverSetupAuthenticationReviewEnvironment(input) {
  const review = validateServerSetupAuthenticationReview(input);
  requireSerializableOidcDisplayName(review);
  const auth = review.authentication;
  let authentication;
  if (auth.backend === "cloudflare-access") {
    authentication = {
      mode: "cloudflare-access",
      issuer: auth.issuer,
      adminAudience: auth.adminAudience,
      remoteMcpAudience: auth.remoteMcpAudience,
    };
  } else if (auth.oidcEnabled) {
    authentication = {
      mode: "oidc",
      issuer: auth.oidc.issuer,
      clientId: auth.oidc.clientId,
      allowedAlgorithms: auth.oidc.allowedAlgorithms,
    };
  } else authentication = { mode: "password" };
  const values = serverSetupProfileEnvironment({
    format: 1,
    deployment: review.deployment,
    authentication,
  });
  values.delete("AUTH_MODE");
  if (auth.accessRequestsEnabled !== undefined)
    values.set(
      "CLOUDFLARE_ACCESS_REQUESTS_ENABLED",
      String(auth.accessRequestsEnabled),
    );
  if (auth.oidc?.requestsEnabled !== undefined)
    values.set("OIDC_REQUESTS_ENABLED", String(auth.oidc.requestsEnabled));
  values.set("AUTH_BACKEND", auth.backend);
  if (auth.backend === "native") {
    // These are validated policy flags, not credentials. Emit fixed literals
    // rather than propagating arbitrary input into the host EnvironmentFile.
    values.set(
      "AUTH_PASSWORD_ENABLED",
      auth.passwordEnabled ? "true" : "false",
    );
    values.set("AUTH_OIDC_ENABLED", auth.oidcEnabled ? "true" : "false");
    if (auth.oidc && Object.hasOwn(auth.oidc, "displayName"))
      values.set("OIDC_DISPLAY_NAME", auth.oidc.displayName);
  }
  return values;
}

// The approved dual-method policy: password first, explicit OIDC linkage later.
// This is a plan, not owner creation, password generation or identity linking.
export function serverSetupInitialOwnerPlan(input) {
  const { authentication: auth } =
    validateServerSetupAuthenticationReview(input);
  const requirements = browserAuthenticationRequirements(
    auth.backend === "cloudflare-access"
      ? { backend: auth.backend }
      : {
          backend: auth.backend,
          passwordEnabled: auth.passwordEnabled,
          oidcEnabled: auth.oidcEnabled,
        },
  );
  return Object.freeze({
    bootstrapMethod: requirements.bootstrapMethod,
    followUpOidcRegistration: requirements.followUpOidcRegistration,
  });
}

// Host consumers share this validated, non-secret execution plan. Format-1
// profile APIs remain legacy-only. No full EnvironmentFile is exported.
export function productionAuthenticationPlan(values) {
  // Validate ingress before projecting the explicitly auth-only execution plan.
  serverIngressFromEnvironment(values);
  const authenticationValues = new Map(values);
  for (const key of INGRESS_PROFILE_KEYS) authenticationValues.delete(key);
  const review = importServerSetupAuthenticationReview(
    environmentContents(authenticationValues),
  );
  const selection = parseBrowserAuthenticationSelection(values);
  const requirements = browserAuthenticationRequirements(selection);
  const auth = review.authentication;
  return Object.freeze({
    deploymentMode: review.deployment.mode,
    publicOrigin: review.deployment.publicOrigin,
    ...requirements,
    authMode:
      auth.backend === "cloudflare-access"
        ? "cloudflare-access"
        : auth.passwordEnabled && auth.oidcEnabled
          ? "native"
          : requirements.bootstrapMethod,
    externalIssuer:
      auth.backend === "cloudflare-access"
        ? auth.issuer
        : auth.oidcEnabled
          ? auth.oidc.issuer
          : "",
  });
}

function reviewFromProfiles(selection, primary, oidc, requests) {
  if (requests !== undefined && typeof requests !== "boolean")
    throw new Error("Invalid access request setting");
  const source = primary.authentication;
  const authentication =
    selection.backend === "cloudflare-access"
      ? {
          backend: "cloudflare-access",
          ...(requests === undefined
            ? {}
            : { accessRequestsEnabled: requests }),
          issuer: source.issuer,
          adminAudience: source.adminAudience,
          remoteMcpAudience: source.remoteMcpAudience,
        }
      : {
          backend: "native",
          passwordEnabled: selection.passwordEnabled,
          oidcEnabled: selection.oidcEnabled,
          ...(oidc
            ? {
                oidc: Object.freeze({
                  ...(requests === undefined
                    ? {}
                    : { requestsEnabled: requests }),
                  issuer: oidc.authentication.issuer,
                  clientId: oidc.authentication.clientId,
                  allowedAlgorithms: oidc.authentication.allowedAlgorithms,
                  ...(Object.hasOwn(selection, "oidcDisplayName")
                    ? { displayName: selection.oidcDisplayName }
                    : {}),
                }),
              }
            : {}),
        };
  return Object.freeze({
    format: 2,
    deployment: primary.deployment,
    authentication: Object.freeze(authentication),
  });
}

function environmentContents(values) {
  return [...values].map(([key, value]) => `${key}=${value}`).join("\n");
}
