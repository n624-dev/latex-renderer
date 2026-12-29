import {
  retentionOptions,
  retentionWord,
} from "../../packages/server-setup-core/src/retention-options.mjs";
import {
  ServerSetupSessionError,
  setupSettingsDiff,
  setupSettingsView,
  serverRuntimeReviewEnvironment,
} from "../../packages/server-setup-core/src/index.mjs";
import { runtimeSettingDefinitions } from "../../packages/server-setup-core/src/runtime-settings.mjs";
import { totalmem } from "node:os";
import { formatBytes } from "../../packages/shared/src/locale.ts";
import {
  rendererOutputReportedState,
  rendererOutputStatus,
  tmpfsOutputPreflight,
  tmpfsOutputWarning,
} from "./renderer-output-settings.mjs";
import { reviewRendererOutput } from "./prepare-renderer-output.mjs";
import {
  isWorkerHeartbeatFresh,
  readWorkerOutputState,
} from "./worker-health.mjs";
import { outputModeLabel } from "../../packages/server-setup-core/src/output-status-view.mjs";
import { setupResourceFindings } from "./setup-resource-review.mjs";
import { readSetupDatabase, setupDatabasePath } from "./server-setup-state.mjs";

const definitions = {
  "operator.sourceTreeMaxBytes": ["sourceCache"],
  "operator.sourceTreeUserMaxBytes": ["userCache"],
  "operator.sourceTreeTtlSeconds": ["cacheLifetime"],
  "operator.draftWorkCacheBytes": ["draftCache"],
  "operator.draftPreviewSupersedeAfterSeconds": ["previewDelay"],
  "operator.artifactRetentionHours": ["sharedRetention"],
  "operator.sourceOrphanRetentionMinutes": ["unusedRetention"],
  "operator.sourceHistoryRetentionDays": ["inputHistory"],
  "operator.auditLogRetentionDays": ["auditRetention"],
  "operator.cleanupMaxRunSeconds": ["cleanupDuration"],
  "operator.auditPruneBatchSize": ["auditBatch"],
  "operator.relayClockSkewMs": ["clockTolerance"],
  "operator.trustLoopbackProxy": ["trustProxy", "trustProxyHelp"],
  "operator.renderArtifactRetentionHours": ["web_ARTIFACT_RETENTION_HOURS"],
  "operator.sourceRetentionHours": ["web_SOURCE_RETENTION_HOURS"],
  "operator.projectArtifactRetentionHours": [
    "web_PROJECT_ARTIFACT_RETENTION_HOURS",
  ],
  "operator.previewRetentionHours": ["web_PREVIEW_RETENTION_HOURS"],
  "operator.keepPreviewRuntimes": [
    "keepPreviewRuntimes",
    "keepPreviewRuntimesHelp",
  ],
  "operator.logRetentionHours": ["web_LOG_RETENTION_HOURS"],
  "operator.draftPreviewRetentionHours": ["web_DRAFT_PREVIEW_RETENTION_HOURS"],
  "operator.draftPreviewMaxRetainedBytesPerProject": [
    "web_DRAFT_PREVIEW_MAX_RETAINED_BYTES_PER_PROJECT",
    "disableLimit",
  ],
  "operator.allowProjectArtifactPinning": [
    "pinningSetting",
    "projectPinningHelp",
  ],
  "operator.projectOutputMode": ["projectOutputMode", "projectPinningHelp"],
  "operator.jobHistoryRetentionDays": ["web_JOB_HISTORY_RETENTION_DAYS"],
  "operator.draftPreviewKeepGenerations": [
    "web_DRAFT_PREVIEW_KEEP_GENERATIONS",
    "disableLimit",
  ],
  "operator.adminApiWriteEnabled": ["web_ADMIN_API_WRITE_ENABLED"],

  backupSchedule: ["backupSchedule", "backupScheduleHelp"],
  "backupPreflight.temporaryReserveBytes": [
    "backupTemporaryReserve",
    "backupSpaceReserveHelp",
  ],
  "backupPreflight.destinationReserveBytes": [
    "backupDestinationReserve",
    "backupSpaceReserveHelp",
  ],
  deploymentMode: ["publicExposure", "deploymentHelp"],
  publicOrigin: ["publicUrl", "originHelp"],
  publishAdminApiUrl: ["publishAdminApiUrl", "publishAdminApiUrlHelp"],
  rendererImage: ["pinnedTexImage", "imageHelp"],
  "authentication.backend": ["signInMethod", "authenticationHelp"],
  "authentication.passwordEnabled": [
    "passwordAuthentication",
    "authenticationHelp",
  ],
  "authentication.oidcEnabled": ["oidcAuthentication", "authenticationHelp"],
  "authentication.oidc.issuer": ["issuerUrl", "oidcIssuerHelp"],
  "authentication.oidc.clientId": ["oidcClientId", "oidcClientHelp"],
  "authentication.accessRequestsEnabled": ["requestLabel", "requestHelp"],
  "authentication.oidc.requestsEnabled": ["requestLabel", "requestHelp"],
  "authentication.oidc.displayName": ["displayName", "oidcLabelHelp"],
  "authentication.oidc.allowedAlgorithms": [
    "signingMode",
    "oidcAlgorithmsHelp",
  ],
  "authentication.issuer": ["issuerUrl", "accessIssuerHelp"],
  "authentication.adminAudience": ["adminAudience", "accessAdminHelp"],
  "authentication.remoteMcpAudience": ["mcpAudience", "accessMcpHelp"],
  "ingress.accessScope": ["networkExposure", "accessScopeHelp"],
  "ingress.tlsProvider": ["httpsMethod", "httpsMethodHelp"],
  "ingress.listenAddress": ["listenAddress", "listenAddressHelp"],
  "ingress.allowedNetworks": ["allowedNetworks", "allowedNetworksHelp"],
  "ingress.lanHttps.issuerId": ["certificateAuthorityId", "authorityIdHelp"],
  "ingress.lanHttps.termsAccepted": [
    "acceptTheSelectedCertificateAuthorityS",
    "authorityTermsHelp",
  ],
  "ingress.lanHttps.provider.provider": [
    "certificateMethod",
    "certificateMethodHelp",
  ],
  "ingress.lanHttps.provider.serverOrigin": [
    "managementApiHttpsOrigin",
    "authorityOriginHelp",
  ],
  "ingress.lanHttps.provider.lanDomain": [
    "lanDnsDomain",
    "authorityDomainHelp",
  ],
  "ingress.lanHttps.provider.port": ["httpsPort", "httpsPortHelp"],
  "ingress.lanHttps.provider.keylessFallback": [
    "useKeylessSigningWhileNoLocal",
    "keylessFallbackHelp",
  ],
  "runtime.maxUploadBytes": ["uploadLimit", "uploadHelp"],
  "runtime.outputMode": ["outputMode", "outputModeHelp"],
  "runtime.maxExtractedBytes": ["extractLimit", "extractHelp"],
  "runtime.maxFileCount": ["inputFileCount", "inputFilesHelp"],
  "runtime.maxZipEntries": ["zipEntryCount", "zipEntriesHelp"],
  "runtime.maxOutputBytes": ["artifactSizeLimit", "outputHelp"],
  "runtime.maxOutputFileCount": ["artifactFileCount", "outputFilesHelp"],
  "runtime.maxOutputDirectoryCount": [
    "artifactDirectoryCount",
    "outputDirsHelp",
  ],
  "runtime.maxLogBytes": ["logLimit", "logHelp"],
  "runtime.maxSvgObjects": ["svgCount", "svgCountHelp"],
  "runtime.maxSvgBytes": ["svgItemLimit", "svgItemHelp"],
  "runtime.maxSvgTotalBytes": ["svgTotalLimit", "svgTotalHelp"],
  "runtime.svgConversionTimeoutSeconds": ["svgTimeout", "svgTimeoutHelp"],
  "runtime.maxQueueLength": ["queuedJobs", "queueHelp"],
  "runtime.maxUserStorageBytes": ["userQuota", "quotaHelp"],
  "runtime.minFreeStorageBytes": ["freeDisk", "freeDiskHelp"],
  "runtime.jobTimeoutSeconds": ["renderTimeout", "jobTimeoutHelp"],
  "runtime.minimumAvailableMemoryBytes": ["freeRam", "freeRamHelp"],
  "runtime.maximumMemoryBytes": ["executionRam", "executionRamHelp"],
  "runtime.maximumSwapBytes": ["swapLimit", "swapHelp"],
  "runtime.admissionWaitSeconds": ["longWait", "admissionWaitHelp"],
  "operator.memoryPsiLimitPercent": ["memoryPsiLimit", "psiLimitHelp"],
  "operator.ioPsiLimitPercent": ["ioPsiLimit", "psiLimitHelp"],
  "operator.managerBuilder": ["managerBuilder", "managerBuilderHelp"],
  "operator.metricsEnabled": ["metricsOutput", "metricsOutputHelp"],
  "operator.resourceShortageLimitMinutes": [
    "shortageLimit",
    "shortageLimitHelp",
  ],
  "idle.runtimeMode": ["runtimeMode", "runtimeModeHelp"],
  "idle.httpEnabled": ["httpIdle", "httpIdleHelp"],
  "idle.httpTimeoutSeconds": ["httpIdleTimeout", "httpIdleTimeoutHelp"],
  "idle.workerEnabled": ["workerIdle", "workerIdleHelp"],
  "idle.workerTimeoutSeconds": ["workerIdleTimeout", "workerIdleTimeoutHelp"],
  "idle.managerTimeoutSeconds": [
    "managerIdleTimeout",
    "managerIdleTimeoutHelp",
  ],
};

const general = new Set([
  "runtime.outputMode",
  "backupSchedule",
  "deploymentMode",
  "publicOrigin",
  "authentication.backend",
  "ingress.accessScope",
  "ingress.tlsProvider",
  "ingress.listenAddress",
  "ingress.allowedNetworks",
  "ingress.lanHttps.provider.provider",
  "ingress.lanHttps.termsAccepted",
  "runtime.maxQueueLength",
  "runtime.jobTimeoutSeconds",
  "runtime.maxUserStorageBytes",
  "runtime.minimumAvailableMemoryBytes",
  "runtime.maximumMemoryBytes",
  "runtime.maximumSwapBytes",
  "idle.runtimeMode",
]);

function conditions(name) {
  const standalone = ["deploymentMode", "standalone"];
  const lan = ["ingress.accessScope", "lan"];
  const automatic = ["ingress.tlsProvider", "automatic"];
  const localAcme = ["ingress.lanHttps.provider.provider", "akebi-local-acme"];
  if (name.startsWith("authentication.oidc."))
    return [
      ["authentication.backend", "native"],
      ["authentication.oidcEnabled", true],
    ];
  if (
    [
      "authentication.accessRequestsEnabled",
      "authentication.issuer",
      "authentication.adminAudience",
      "authentication.remoteMcpAudience",
    ].includes(name)
  )
    return [["authentication.backend", "cloudflare-access"]];
  if (name.startsWith("ingress.lanHttps."))
    return [
      standalone,
      lan,
      automatic,
      ...([
        "ingress.lanHttps.termsAccepted",
        "ingress.lanHttps.provider.keylessFallback",
      ].includes(name)
        ? [localAcme]
        : []),
    ];
  if (name === "ingress.allowedNetworks") return [standalone, lan];
  if (name.startsWith("ingress.") || name === "operator.trustLoopbackProxy")
    return [standalone];
  return [];
}

export function wizardScope(scope) {
  return scope.split("-")[0];
}

// Only the CLI adapter sees installation evidence. Keep its approval private
// and pass it unchanged to apply, even if another preview could now succeed.
export async function wizardIngressPolicy(run) {
  const { ingressPolicy: status, templateVersion } = await run("status");
  const choices = {
    managed: ["disable"],
    disabled: ["enable"],
    "confirmation-required": ["adopt", "disable"],
    unmanaged: [],
  };
  if (
    typeof status !== "string" ||
    !Object.hasOwn(choices, status) ||
    (status !== "unmanaged" && !templateVersion)
  )
    throw new ServerSetupSessionError("REQUEST_FAILED");
  const view = { status, templateVersion, actions: choices[status] };
  return {
    view,
    async preview(action) {
      if (!view.actions.includes(action))
        throw new ServerSetupSessionError("INVALID_REQUEST");
      const {
        ingressPolicy,
        templateVersion: version,
        action: reviewed,
        approval,
      } = await run("preview", action);
      if (
        ingressPolicy !== status ||
        version !== templateVersion ||
        reviewed !== action ||
        !approval
      )
        throw new ServerSetupSessionError("SETTINGS_CHANGED");
      return async () => {
        try {
          const result = await run("apply", action, approval);
          return { audit: result.audit };
        } catch (error) {
          throw new ServerSetupSessionError(
            error.setupCode === "STALE_APPROVAL"
              ? "SETTINGS_CHANGED"
              : "REQUEST_FAILED",
            undefined,
            error,
          );
        }
      };
    },
  };
}

export function wizardSettings(state) {
  const { scope, review, settings } = state;
  const keys = runtimeSettingDefinitions(review.runtime.limits);
  return setupSettingsView(
    review,
    settings?.overrides,
    settings?.configuredEnvironment,
  ).map((item) => {
    const { name } = item;
    const options = retentionOptions(name);
    const [label, description = ""] = definitions[name];
    const group = /^(backup|operator\.)/.test(name)
      ? "runtime"
      : name.split(".")[0];
    return {
      ...item,
      ...(options && {
        type: item.unit === "flag" ? "boolean" : "string",
        values: options,
        minimum: undefined,
        maximum: undefined,
      }),
      ...(name === "operator.managerBuilder"
        ? {
            activeBuilder:
              settings?.inventory?.find(
                (row) => row.environment === "activeRuntimeBuilder",
              )?.effective ?? "unknown",
          }
        : {}),
      ...(name === "ingress.lanHttps.provider.keylessFallback" &&
      review.deployment.ingress?.lanHttps?.provider.provider === "akebi-keyless"
        ? { draft: item.default }
        : {}),
      label,
      when: conditions(name),
      description,
      category: ["authentication", "runtime", "idle"].includes(group)
        ? group
        : "network",
      advanced: !general.has(name) && group !== "authentication",
      editable:
        item.scopes.includes(wizardScope(scope)) &&
        !(
          scope === "ingress-prepared-host" &&
          name === "publishAdminApiUrl" &&
          item.host
        ),
      scale: ["freeRam", "executionRam", "swapLimit"].includes(label)
        ? 1024 ** 2
        : 1,
      unit: ["freeRam", "executionRam", "swapLimit"].includes(label)
        ? "MiB"
        : ["mode", "flag"].includes(item.unit)
          ? undefined
          : item.unit,
      overrideKey: Object.keys(keys).find(
        (key) => item.environment && keys[key].environment === item.environment,
      ),
    };
  });
}

function methods(review) {
  const auth = review.deployment.authentication.authentication;
  if (auth.backend === "cloudflare-access") return { Access: auth.issuer };
  return {
    ...(auth.passwordEnabled ? { Password: true } : {}),
    ...(auth.oidcEnabled ? { OIDC: auth.oidc.issuer } : {}),
  };
}

export function wizardConfirmation(state, checked) {
  const { review, confirmation, wizard } = checked;
  const scope = wizardScope(state.scope);
  const before = scope === "initial" ? null : (wizard?.current ?? state.review);
  const overrides = wizard?.settings?.overrides ?? state.settings?.overrides;
  const diff = wizard?.unchanged
    ? []
    : setupSettingsDiff(before, review, overrides).map((item) => ({
        ...item,
        shadowed: item.shadowed && item.after !== item.effective,
      }));
  const nextMethods = methods(review);
  const environment = Object.fromEntries(
    serverRuntimeReviewEnvironment(review.runtime),
  );
  const outputStorage = setupOutputStatus(review.runtime);
  return {
    review,
    confirmation,
    outputStorage,
    ...(outputStorage.backend === "tmpfs" && {
      tmpfsOutputWarning,
      outputMemoryWarning: tmpfsOutputPreflight(
        environment,
        Math.min(totalmem(), process.constrainedMemory() || Infinity),
      ),
    }),
    resourceFindings: setupResourceFindings(review, overrides),
    diff,
    unchanged: wizard?.unchanged ?? diff.length === 0,
    services: wizard?.units ?? [],
    credentialChanges: wizard?.credentialChanges ?? [],
    generatedConfigChanges: wizard?.generatedConfigChanges ?? [],
    ...(review.deployment.authentication.deployment.mode === "standalone"
      ? {
          trustLoopbackProxy:
            (review.operator?.trustLoopbackProxy ??
              before?.operator?.trustLoopbackProxy) === true,
        }
      : {}),
    ownerPreparation: wizard?.ownerPreparation ?? null,
    requirements: wizard?.requirements ?? null,
    optionalPreparation: wizard?.optionalPreparation ?? null,
    sessions: before
      ? Object.entries(methods(before))
          .filter(([method, issuer]) => nextMethods[method] !== issuer)
          .map(([method]) => method)
      : [],
    tls:
      scope !== "existing" &&
      review.deployment.ingress?.mode === "standalone" &&
      review.deployment.ingress.tlsProvider === "custom",
    cloudflare:
      scope === "initial" && review.deployment.ingress?.mode === "cloudflare",
  };
}

export function setupOutputStatus(runtime) {
  const environment = Object.fromEntries(
    serverRuntimeReviewEnvironment(runtime),
  );
  const prepared = reviewRendererOutput(environment);
  if (!prepared?.profile)
    return rendererOutputStatus(prepared, runtime.outputMode);
  let worker = readWorkerOutputState();
  if (!worker && runtime.databasePath === setupDatabasePath) {
    try {
      worker = readSetupDatabase(setupDatabasePath, (database) => {
        const row = database
          .prepare(
            "SELECT value_json FROM system_settings WHERE key='worker_heartbeat'",
          )
          .get();
        const heartbeat = row ? JSON.parse(row.value_json) : undefined;
        if (
          isWorkerHeartbeatFresh(heartbeat?.at) &&
          heartbeat?.stopping !== true
        )
          return heartbeat.output;
      });
    } catch {
      /* The setup record is available before the first worker heartbeat. */
    }
  }
  return rendererOutputStatus(
    rendererOutputReportedState(environment, worker, prepared),
    runtime.outputMode,
  );
}

export function canReuseWizardTls(state) {
  return (
    state.scope === "ingress-prepared-host" &&
    state.review.deployment.ingress?.tlsProvider === "custom"
  );
}

export function wizardValue(item, value, translate) {
  if (value === null || value === undefined) return translate("notSet");
  const word = retentionWord(item?.name, value, translate);
  if (word) return word;
  if (item?.name === "backupSchedule") return translate(value);
  if (item?.name === "runtime.outputMode")
    return translate(outputModeLabel(value));
  if (typeof value === "boolean")
    return translate(value ? "enabled" : "disabled");
  if (typeof value === "number") {
    if (
      item.unit === "bytes" &&
      item.scale === 1 &&
      Number.isSafeInteger(value) &&
      value >= 1024
    )
      return `${value} B (${formatBytes(value)})`;
    return String(value / item.scale) + (item.unit ? " " + item.unit : "");
  }
  return Array.isArray(value) ? value.join(", ") : value;
}

export function wizardSource(item) {
  if (item.override !== null) return "databaseSource";
  return item.hostConfigured === false || item.host === null
    ? "defaultValue"
    : "hostSource";
}
