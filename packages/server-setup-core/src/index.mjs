// Pure, secret-free server configuration core. Importing does not read host
// files/environment, open listeners, contact providers or apply configuration.
// Discovery I/O is explicit and shared with runtime; importing still does none.
export {
  createServerSetupSession,
  setupAuditWarning,
  ServerSetupSessionError,
} from "./setup-session.mjs";
export {
  SERVER_RUNTIME_LIMITS,
  validateServerRuntimeReview,
  importServerRuntimeReview,
  serverRuntimeReviewEnvironment,
  validateServerSetupReview,
  sameServerSetupReview,
  initialServerSetupDefaults,
  importServerSetupReview,
  serverSetupReviewEnvironment,
} from "./runtime-review.mjs";
export {
  serverOidcDiscoveryUrl,
  validateServerOidcMetadata,
  discoverServerOidcProvider,
  serverOidcRedirectRefused,
} from "./oidc-discovery.mjs";
export {
  reviewServerSetupReadiness,
  checkServerSetupOidc,
} from "./setup-readiness.mjs";
export {
  INGRESS_PROFILE_KEYS,
  serverIngressFromEnvironment,
  validateServerIngressReview,
  serverIngressReviewEnvironment,
  serverIngressContainsAddress,
} from "./ingress-review.mjs";
export { validateServerIngressTls } from "./ingress-tls.mjs";
export {
  renderServerIngressNginx,
  renderLanHttpsBackendNginx,
  LAN_HTTPS_BACKEND_PORT,
  SERVER_INGRESS_TLS_PATHS,
} from "./ingress-nginx.mjs";
export {
  importServerSetupDeploymentReview,
  validateServerSetupDeploymentReview,
  serverSetupDeploymentReviewEnvironment,
} from "./deployment-review.mjs";
export {
  parseEnvironmentFile,
  validateProfileValues,
} from "./production-profile.mjs";
export {
  importServerSetupProfile,
  validateServerSetupProfile,
  serverSetupProfileEnvironment,
} from "./profile-model.mjs";
export {
  accessRequestSetting,
  browserAuthenticationFromMode,
  parseBrowserAuthenticationSelection,
  validateBrowserAuthenticationSelection,
  isBrowserAuthenticationMethodEnabled,
  browserAuthenticationRequirements,
  legacyBrowserAuthenticationMode,
} from "./browser-auth-selection.mjs";
export {
  importServerSetupAuthenticationReview,
  migrateServerSetupAuthenticationReview,
  validateServerSetupAuthenticationReview,
  serverSetupAuthenticationReviewEnvironment,
  serverSetupInitialOwnerPlan,
  productionAuthenticationPlan,
} from "./authentication-review.mjs";
export {
  validateServerInitialInput,
  validateSetupOwnerRequest,
  validateServerOidcClientSecret,
  validateServerIngressInput,
} from "./initial-input.mjs";
export {
  normalizeLanHttpsDomain,
  lanHttpsHostname,
  LAN_HTTPS_COMMON,
  lanHttpsInterfaceChoices,
  lanHttpsAddress,
  lanHttpsOrigin,
  validateLanHttpsServerOrigin,
  validateLanHttpsProvider,
  LAN_HTTPS_AUTHORITY_DEFAULTS,
  validateLanHttpsAuthorityPolicy,
} from "./lan-https.mjs";
export {
  SERVER_IDLE_DEFAULTS,
  SERVER_IDLE_SETTINGS,
  importServerIdleReview,
  validateServerIdleReview,
  serverIdleReviewEnvironment,
  serverIdleChanged,
} from "./idle-review.mjs";
export {
  SERVER_SETUP_SETTINGS,
  setupSettingsValues,
  setupSettingsPatch,
  patchServerSetupReview,
  setupSettingsView,
  setupSettingsDiff,
} from "./settings-review.mjs";
