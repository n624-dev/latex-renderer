import { readFileSync } from "node:fs";
import { URL } from "node:url";
import {
  preferredDisplayLanguages,
  resolveDisplayLocale,
  terminalDisplayLocale,
} from "../../packages/shared/src/locale.ts";

const english = {
  showPassword: "Show password",
  hidePassword: "Hide password",
  showKey: "Show key",
  hideKey: "Hide key",
  showSecret: "Show client secret",
  hideSecret: "Hide client secret",
  showCode: "Show code",
  hideCode: "Hide code",
  ticketKeys: "Ticket signing keys",
  ticketRemove: "Remove key",
  ticketHelp: "Allow a few minutes for API restarts. Running renders continue.",
  ticketWait: "Normally, remove the old key after 35 minutes.",
  ticketLeak: "If it leaked, an owner should revoke it now under Administration → System. This ends its open tickets.",
  ticketUnsupported: "Use the standard ticket-keys directory without TICKET_SIGNING_KEY_FILE.",
  ticketUndo: "Change failed. Previous key restored.",
  ticketConfirm: "Enter the approval ID to apply.",
  ticketRecover: "Recovery pending — sudo n624-latex server config recover",
  ticketRestore: "Restore keeps this host’s keys and the later revocation expiry from either database.",
  restoreSetupRequired: "Set up the server before restoring a backup.",
  restoreMenu: "Restore a backup",
  restorePrompt: "Archive name or RECOVER after interruption",
  restoreWarning: "Replaces the database, accounts, jobs and sources. Newer changes and files outside the backup will be lost.",
  replaceFonts: "Registered fonts will be replaced with verified copies from this backup.",
  keepFonts: "This backup has no fonts. Current fonts will stay in place.",
  restoreConfirm: "Enter the approval ID to restore. Enter alone cancels.",
  restoreRequired: "Finish the restore. Run sudo n624-latex server restore recover",
  restoreFailed: "Restore failed. Check the archive and run server restore recover after interruption.",
  restoreSpace: "Not enough free space.",
  restoreVersion: "Release or schema mismatch.",
  restoreBusy: "Another operation is active. Retry later.",
  restoreChanged: "Data or approval changed. Preview again.",
  restoreDone: "Restored. Check access before lifting lockdown.",
  restoreUndo: "Original data restored.",
  restoreIdle: "No restore pending.",
  initialChecks: "Requirements and free space / minimum",
  hostReadiness: "Service, credential and Owner readiness",
  updateRecovery: "Recovery after an update",
  localRecovery: "Local recovery",
  hostReady: "Ready",
  hostNotReady: "Not ready",
  recoveryPending: "Recovery pending",
  recoveryClear: "No recovery pending",
  hostDone: "Done",
  localSchemaMismatch: "Database version mismatch. Finish the update or use the matching release.",
  hostFailure: "Could not confirm the result. Check the status before retrying.",
  agentRegister: "Register the agent with the gateway",
  agentRotate: "Replace the agent key at the gateway",
  agentStatus: "Check the agent service",
  agentStop: "Stop and disable the agent",
  agentRetire: "Retire the key, then stop and disable the agent",
  gatewayOrigin: "Gateway HTTPS origin",
  agentRegistered: "Registered. Start or restart the agent service separately.",
  bootstrap: "Create the first Owner",
  provisionOwner: "Add an Owner sign-in method",
  listUsers: "List users",
  enableUser: "Enable a user",
  issueKey: "Issue a full admin key, shown once",
  revokeAll: "Revoke all external API keys, including render keys",
  diagnose: "Check Web and MCP accounts and old keys",
  repair: "Restore an internal account and key",
  retireLegacyKey: "Revoke an old key after testing its replacement",
  revokeTicket: "Block tickets signed with this key until expiry",
  userId: "User ID",
  serviceId: "Service account ID",
  keyId: "Key ID",
  replacementKey: "Verified replacement key ID",
  ticketExpiry: "Expiry (UTC, ISO 8601)",
  ticketReason: "Reason (saved)",
  queueGroup: "Admission and queue",
  uploadGroup: "Uploads",
  memoryGroup: "Render time and memory",
  outputGroup: "Output and log sizes",
  retentionGroup: "Retention",
  serviceGroup: "Cleanup, monitoring and admin API",
  loginOwner: "Sign-in and owner",
  installReview: "Review and apply",
  openAdmin: "Open administration",
  web_ARTIFACT_RETENTION_HOURS: "One-off artifact retention",
  web_SOURCE_RETENTION_HOURS: "One-off Source retention",
  web_PROJECT_ARTIFACT_RETENTION_HOURS: "Project artifact retention",
  web_PREVIEW_RETENTION_HOURS: "Render preview retention",
  web_LOG_RETENTION_HOURS: "Render log retention",
  web_DRAFT_PREVIEW_RETENTION_HOURS: "Draft preview retention",
  web_DRAFT_PREVIEW_MAX_RETAINED_BYTES_PER_PROJECT: "Draft preview size limit per Project",
  web_JOB_HISTORY_RETENTION_DAYS: "Job history retention",
  web_DRAFT_PREVIEW_KEEP_GENERATIONS: "Maximum generations",
  web_ADMIN_API_WRITE_ENABLED: "Writes",
  connectedAgain: "Connection restored",
  retry: "Try again",
  proxyStatus: "Reverse proxy",
  modeFixed: "The installation type cannot be changed here.",
  rotateHelp: "The previous key will stop working.",
  stopHelp: "New requests will stop. The key stays valid.",
  retireHelp: "The key cannot be used again.",
  appearanceLanguage: "Appearance and language",
  themeSystem: "System",
  themeLight: "Light",
  themeDark: "Dark",
  language: "Display language",
  healthStopped: "Stopped",
  backups: "Backups",
  cancel: "Cancel",
  change: "Change",
  close: "Close",
  copyCredential: "Copy",
  couldNotVerify: "Could not verify",
  currentStatus: "Current status",
  details: "Details",
  expired: "Expired",
  expires: "Expires",
  healthy: "Healthy",
  needsAttention: "Needs attention",
  open: "Open",
  operationFailed: "Operation failed",
  owner: "Owner",
  pause: "Pause",
  running: "Running",
  service: "Service",
  settings: "Settings",
  status: "Status",
  healthUnverified: "Not checked",
  retentionLatestLocalBackup: "Latest local backup",
  selectAnActiveOwner: "Select an active owner.",
  standbyStartsOnRequest: "Standby (starts on request)",
  next: "Next",
  back: "Back",
  webExit: "Exit",
  continue: "Continue",
  install: "Server installation",
  installNow: "Install with these settings",
  preflight: "Server prerequisites",
  webDeadline: "Unsaved input is lost after 10 minutes idle or at {time}.",
  idleWarning: "Closing soon due to inactivity. Unsaved input will be lost.",
  finalWarning: "Closes at {time}. This cannot be extended.",
  SESSION_CLOSED: "Setup expired. Reopen it on the server.",
  URL_USED: "This URL has already been used. Use the original tab.",
  lost: "Connection lost. Last check {time}.",
  reconnect: "Reconnect",
  restored: "Previous settings restored. Re-enter secrets.",
  terms: "Terms of service",
  PORT_BUSY: "Port already in use. Choose another port.",
  ADDRESS_UNAVAILABLE: "Address not assigned to this server.",
  CERTIFICATE_MISMATCH: "Certificate does not match the public URL.",
  proxyFix: "Rebuild proxy configuration",
  proxyOld: "Proxy configuration is outdated",
  points: "Update recovery points",
  acknowledge: "Mark as checked",
  pointWarning: "Check the version, sign-in and a render first. This allows automatic deletion and further updates.",
  register: "Register and start",
  rotate: "Replace key and restart",
  retire: "Permanently revoke key and stop",
  start: "Start automatically",
  relay: "Relay server URL",
  "auto": "Automatic (recommended)",
  "ext4-volume": "ext4 volume",
  "project-quota": "Project quota",
  "zfs-quota": "ZFS quota",
  "btrfs-quota": "Btrfs quota",
  "external-storage": "External storage",
  "monitoring": "Monitoring",
  "outputTmpfs": "tmpfs (not recommended)",
  "outputUnselected": "Unavailable",
  "outputEnforced": "Enforced",
  "outputUnenforced": "Filesystem limit unverified",
  "outputConfigured": "Configured output mode",
  "outputEffective": "Effective output mode",
  "outputFilesystem": "Output filesystem",
  "outputBytes": "Output byte limit",
  "outputFiles": "Output file count limit",
  "outputInodeBudget": "Shared inode limit for files and directories",
  "outputProtection": "Output protection",
  "full": "Full",
  "partial": "Partial",
  "monitoring-only": "Monitoring only",
  "outputVerification": "Last output check",
  "outputCheck-verified": "Verified",
  "outputCheck-failed": "Failed",
  "outputCheck-pending": "Pending",
  "outputCheck-monitoring": "Monitoring active",
  "outputReason": "Output fallback or failure reason",
  "outputSharedStorage": "Shared storage limit",
  "outputMonitoringWarning": "Output size is not enforced on this host. Provide usable loop devices or enable storage project quotas to enforce it.",
  "outputTmpfsWarning": "Tmpfs is not recommended. Large documents can run out of memory because TeX and its output share host RAM.",
  "outputMode": "Output storage mode",
  "outputModeHelp": "Choose how the host limits render output.",
  environmentInventory: "Effective environment settings",
  redacted: "Redacted",
  retentionReduced: "The new policy can expire or delete existing data earlier.",
  reuseTlsHelp:
    "Leave both PEM fields blank to use the installed certificate and key if they match the proposed origin.",
  reuseTlsImpact: "Use the installed HTTPS certificate and private key.",
  certificatePemOrReuse:
    "Certificate PEM file, or Enter to reuse the installed certificate and key:",
  tlsPairRequired: "Supply both the certificate and its private key.",

  optionalOwnerPreparation:
    "Prepare an OIDC Owner or replace the saved client secret",
  offerOwnerPreparation:
    "Type PREPARE to prepare an OIDC Owner or replace the saved client secret. Enter to continue to review.",
  skipOwnerPreparation: "Continue without Owner preparation",

  automaticLanHttps: "Automatic LAN HTTPS",
  enterListenAddress: "Enter an interface address manually",
  chooseSecretOnly:
    "Press Enter to register an OIDC identity, or choose the listed option",
  confirmRecovery: "Type RECOVER to reconcile an interrupted operation",
  INVALID_REVIEW:
    "Check the values and required fields for the selected settings.",
  INVALID_INITIAL_CREDENTIALS: "Check the credential inputs and review again.",
  SETTINGS_CHANGED:
    "Settings changed on the host. Reopen setup to review the current configuration.",
  HOST_REVIEW_FAILED:
    "The host could not review these settings. Check the values and host setup status.",
  OWNER_NOT_READY: "Use an active Owner with the required identity.",
  OWNER_ALREADY_PREPARED:
    "This Owner already has the requested sign-in method.",
  ACTIVE_OIDC_PROVIDER:
    "Disable the active OIDC provider before staging a secret for a different issuer or client.",
  OIDC_SECRET_REQUIRED:
    "Stage an OIDC client secret for the selected issuer and client ID before applying.",
  OIDC_SECRET_PATH_MIGRATION_REQUIRED:
    "Migrate OIDC_CLIENT_SECRET_FILE to the managed secret slot before applying.",
  OIDC_DISPLAY_NAME_CHANGE_REQUIRED:
    "Change the OIDC display name. It must not start with a quote (\", ' or `) or contain a backslash (\\) or #.",
  OWNER_PREPARATION_COMMITTED:
    "Owner preparation committed. The settings switch could not be confirmed. Review the host state before retrying.",
  OWNER_PREPARATION_INDETERMINATE:
    "The Owner preparation result could not be verified. Check the Owner credential and host state before retrying.",
  credentialChanges: "Credential changes",
  generatedConfigChanges: "Generated configuration changes",
  certificate: "HTTPS certificate",
  privateKey: "HTTPS private key",
  lanInvitation: "LAN HTTPS invitation",
  nginx: "Nginx ingress configuration",
  lanConfig: "LAN HTTPS client configuration",
  RECOVERY_REQUIRED: "Recover the interrupted setup before applying settings.",

  network: "Network and HTTPS",
  authentication: "Authentication",
  runtime: "Capacity and time limits",
  idle: "Service lifecycle",
  advancedSettings: "Advanced settings",
  backupTemporaryReserve: "Backup temporary space reserve",
  backupDestinationReserve: "Backup destination space reserve",
  initialBackupRetention: "Initial backup retention",
  initialBackupRetentionHelp:
    "Suggestions use the completed backup size and available disk space. Review the limits and the deletion plan before enabling cleanup. You can finish setup and configure retention later in Admin Web or with server config backup-retention.",
  "backupFreeSpace": "Free space",
  "backupSize": "Backup size",
  "backupFreeBytes": "Free space {free} bytes",
  "backupSizeBytes": "Backup size {size} bytes",
  "serviceChecks": "Service and credential checks",
  backupWaiting: "Waiting for a completed backup.",
  backupChoose: "Choose an action or press Enter to finish setup.",
  createFirstBackup: "Create first backup",
  refreshBackup: "Check backup status",
  maxAgeDays: "Maximum age (days)",
  maxGenerations: "Maximum generations",
  maxTotalBytes: "Total archive budget (bytes)",
  backupDeleteCount: "Archives to delete immediately: {count}",
  backupConfirm: "Confirm retention and allow cleanup",
  backupConfirmPrompt:
    "Type PRUNE to confirm these limits and allow cleanup, or Enter to finish setup.",
  backupConfirmed: "Backup retention is enabled.",
  backupPrunePending:
    "The policy was saved. Check the first cleanup result in Admin Web or Admin CLI before retrying.",
  backupSetupFailed:
    "Could not complete retention setup. Check backup status and review again.",
  INVALID_INPUT: "Check the retention limits and review again.",
  RETENTION_CONFIRMATION_REQUIRED:
    "The deletion plan changed. Review it again before confirming.",
  RETENTION_ALREADY_CONFIGURED:
    "Retention is already configured. Use Admin Web or Admin CLI to change it.",
  finishSetup: "Finish setup",
  PROTECTED_OVER_BYTES:
    "Protected backups exceed the archive budget and will be kept.",
  PROTECTED_OVER_GENERATIONS:
    "Protected backups exceed the generation limit and will be kept.",
  PROTECTED_OVER_AGE:
    "Protected backups exceed the age limit and will be kept.",
  backupSpaceReserveHelp:
    "Free bytes to leave beyond the estimated space needed for the backup. A shared filesystem uses the larger reserve.",
  currentValue: "Current",
  defaultValue: "Default",
  effectiveValue: "Effective",
  settingSource: "Source",
  allowedValues: "Allowed values",
  hostSource: "Host configuration",
  databaseSource: "Admin database override",
  overrideWarning:
    "The Admin database overrides this host value. To use the host value, reset the override in Admin Web or run {command}.",
  selectCategory: "Choose a category, review, recover, or quit",
  selectSetting: "Choose a setting or press Enter to go back",
  reviewMenu: "Review changes",
  quitMenu: "Cancel setup",
  keepValue: "Enter keeps the value",
  invalidChoice: "Choose one of the listed options.",
  retrySettings: "Check the settings and review again.",
  noChanges: "No settings changed.",
  servicesStart: "Services and units activated by installation",
  servicesRestart: "Affected services and units may restart",
  sessionImpact: "Sessions for these sign-in methods will be invalidated",
  originSessionImpact:
    "Changing the public origin requires users to sign in at the new address.",
  ownerSessionImpact:
    "Preparing this credential invalidates the selected Owner’s sessions.",
  stageSecretImpact: "Store the OIDC client secret.",
  prepareOwnerImpact: "Prepare the active Owner before applying the settings",
  ownerRequired:
    "The target settings need an active Owner credential or OIDC client secret. Complete preparation below and review again.",
  prepareOwnerId: "Active Owner user ID (from Admin Web or admin users list)",
  prepareMethod: "Owner preparation method",
  secretOnly: "Stage the secret for an Owner already linked to this issuer",
  cloudflareSetupImpact:
    "Configure DNS, HTTPS and the Cloudflare Tunnel externally. If using Access, configure the matching Access applications.",
  initialOwnerImpact: "Create the first Owner and activate the installation.",
  tlsImpact: "Install the supplied certificate and private key.",
  deploymentHelp:
    "Select Standalone HTTPS or an externally configured Cloudflare deployment.",
  originHelp:
    "Use the HTTPS origin that clients will open. The artifact URL uses the same origin.",
  publishAdminApiUrl: "Include the Admin API URL in the host configuration",
  publishAdminApiUrlHelp:
    "Write the public origin as the optional Admin API URL.",
  imageHelp:
    "Enter the prepared local image digest or use the managed image selection.",
  authenticationHelp:
    "Use Native password, OIDC, or both. Access is available on Cloudflare deployments.",
  oidcIssuerHelp:
    "HTTPS issuer from the provider’s OpenID Connect discovery document.",
  oidcClientHelp:
    "Client ID registered for this application at the identity provider.",
  requestLabel: "Access requests",
  requestHelp: "Let people request access after signing in. An administrator must approve.",
  oidcLabelHelp: "Label shown for the OIDC sign-in button.",
  oidcAlgorithmsHelp:
    "Signature algorithms accepted for ID tokens. Select the algorithms used by your provider.",
  accessIssuerHelp: "HTTPS issuer for the Cloudflare Access team.",
  accessAdminHelp:
    "Audience of the Cloudflare Access application for administration.",
  accessMcpHelp:
    "Audience of the Cloudflare Access application for Remote MCP.",
  accessScopeHelp:
    "Limit HTTPS to this machine, a private LAN, or internet clients.",
  httpsMethodHelp: "Use your certificate or obtain LAN HTTPS through Akebi.",
  listenAddressHelp:
    "Literal IPv4 or IPv6 address for the Standalone HTTPS listener.",
  allowedNetworksHelp:
    "Comma-separated private client network CIDRs allowed to connect over the LAN.",
  authorityIdHelp: "Issuer ID published by the certificate authority.",
  authorityTermsHelp:
    "Local ACME registration requires explicit acceptance of the selected authority’s terms.",
  authorityOriginHelp:
    "HTTPS origin of the certificate authority’s management API.",
  authorityDomainHelp:
    "DNS suffix delegated by the authority for LAN certificates.",
  httpsPortHelp: "Port used in the generated LAN HTTPS origin.",
  keylessFallbackHelp:
    "Allow Keyless signing until the local certificate is ready.",
  uploadHelp: "Maximum compressed upload size.",
  extractHelp: "Maximum total size after extraction.",
  inputFilesHelp: "Maximum number of input files.",
  zipEntriesHelp: "Maximum archive entries, including directories.",
  outputHelp: "Maximum total render output size.",
  outputFilesHelp: "Maximum files in render output.",
  outputDirsHelp: "Maximum directories in render output.",
  logHelp: "Maximum size of the retained render log.",
  svgCountHelp: "Maximum number of extracted SVG objects.",
  svgItemHelp: "Maximum size of an individual SVG object.",
  svgTotalHelp: "Maximum total size of the extracted SVG objects.",
  svgTimeoutHelp: "Time allowed for SVG conversion.",
  queueHelp: "Maximum number of jobs waiting in the render queue.",
  quotaHelp: "Maximum artifact storage per user.",
  freeDiskHelp: "Storage to keep free before accepting work.",
  jobTimeoutHelp: "Maximum execution time for a render job.",
  freeRamHelp: "Available RAM required before starting a job.",
  executionRamHelp: "Maximum RAM a running job can use.",
  swapHelp: "Additional host swap allowed per running job.",
  memoryPsiLimit: "Memory pressure limit (PSI)",
  ioPsiLimit: "I/O pressure limit (PSI)",
  psiLimitHelp:
    "New rendering work waits while full avg10 is at or above this percentage. Enter a percentage above 0 and up to 100, or off. Off removes only this check.",
  psiLimitRisk:
    "With a high limit or off, work can start while the host is short of memory or its storage is overloaded. Rendering can then slow down other services or run out of memory.",
  "managerBuilder": "Build with Image Manager",
  "managerBuilderHelp": "Requires separate rootless Docker and a published Base.",
  "activeRuntime": "Active Runtime",
  metricsOutput: "Metrics output",
  metricsOutputHelp:
    "Provides Prometheus metrics on the local status socket for administrators of this host. They are never available on a public route.",
  shortageLimit: "Automatic limit for new Jobs",
  shortageLimitHelp:
    "New Jobs are not accepted after no Job could start for this many minutes in a row because server resources are short. Enter 5 to 1440, or 0 to turn this off. Accepted Jobs keep waiting. Maintenance modes do not change.",
  resourceStartMemoryExceedsHost:
    "The free memory required to start exceeds the memory of this host, so rendering cannot start. Lower the requirement or add memory.",
  resourceStartMemoryExceedsCgroup:
    "The free memory required to start exceeds the memory limit of the container environment. Rendering can run out of memory.",
  resourceRenderMemoryExceedsHost:
    "The memory limit for rendering exceeds the memory of this host.",
  resourceStartMemoryBelowRenderLimit:
    "The free memory required to start is lower than the memory limit for rendering. A large document can run out of host memory.",
  resourceSwapMissing: "A swap limit is set, but this host has no swap.",
  resourceFreeStorageExceedsCapacity:
    "The free storage to keep exceeds the capacity of the storage, so new Jobs cannot be accepted. Lower the value or add storage.",
  admissionWaitHelp:
    "Delay before a job waiting on resources reports a long wait.",
  runtimeMode: "Runtime mode",
  backupSchedule: "Backup schedule",
  backupScheduleHelp:
    "Daily at 02:15, every 12 hours at 02:15 and 14:15, or weekly on Sunday at 02:15. Times use the server time zone. Each run can be delayed by up to 20 minutes.",
  daily: "Daily",
  "every-12-hours": "Every 12 hours",
  weekly: "Weekly",
  runtimeModeHelp:
    "Compact mode can stop idle managers and the container engine. It requires HTTP and Worker idle activation.",
  httpIdle: "Stop idle HTTP backends",
  httpIdleHelp:
    "Allow HTTP backends to stop while activation sockets remain available.",
  httpIdleTimeout: "HTTP backend idle timeout",
  httpIdleTimeoutHelp: "Idle time before a backend stops.",
  workerIdle: "Stop the idle worker",
  workerIdleHelp: "Allow the worker to stop when it has no work.",
  workerIdleTimeout: "Worker idle timeout",
  workerIdleTimeoutHelp: "Idle time before the worker stops.",
  managerIdleTimeout: "Manager idle timeout",
  managerIdleTimeoutHelp: "Idle time before managers stop in Compact mode.",

  optionalChatGptConnection: "AI connections (optional)",
  enableChatGptFromTerminal:
    "To enable the connection, run this command on the server:",
  skipChatGptConnection: "Skip for now",
  skippedChatGptConnection: "Setup complete. You can enable AI connections later.",
  acceptTheSelectedCertificateAuthorityS:
    "Accept the selected certificate authority’s terms",
  additionalSwapLimit0DisablesIt: "Additional swap limit (0 disables it)",
  adminAudience: "Administration authentication audience",
  administratorAndCredentials: "Administrator and credentials",
  akebiKeylessSigning: "Akebi: Keyless signing",
  akebiObtainALocalCertificateAutomatically:
    "Akebi: obtain a local certificate automatically",
  allowedNetworks: "Allowed networks",
  applied:
    "Changes applied. Sign in and test a render.",
  appliedVerifyOwnerLoginAndA:
    "Applied. Verify owner login and a representative render.",
  applyStopsTheFixedServiceSet:
    "Apply stops the fixed service set, validates existing credentials/owner and recovers failures. No credentials are collected here.",
  applyTheseSettings: "Apply these settings",
  applyInputRejected:
    "No settings were applied. Check the Owner and credential inputs, then review and apply again.",
  applyUnconfirmed:
    "The result could not be confirmed. Check with the recovery button below before submitting again.",
  applying: "Applying… The worker may need time to stop.",
  artifactDirectoryCount: "Artifact directory count",
  artifactFileCount: "Artifact file count",
  artifactSizeLimit: "Artifact size limit (bytes)",
  authorityAcmeIssuerId: "Authority ACME issuer ID:",
  authorityHttpsOrigin: "Authority HTTPS origin:",
  authorityInvitationHiddenOptionalForOpen:
    "Authority invitation (hidden, optional for open registration):",
  cancelledNoSettingsApplied: "Cancelled; no settings applied.",
  capacityAndTimeLimits: "Capacity and time limits",
  certificateAuthority1Shared2Self:
    "Certificate authority: 1 shared / 2 self-hosted [1]:",
  certificateAuthorityId: "Certificate authority ID",
  certificatePem: "Certificate PEM",
  certificatePemFile: "Certificate PEM file:",
  certificateServer: "Certificate server",
  chooseATemplate: "Choose a template",
  closed: "Setup has closed.",
  confirmOwnerPasswordHidden: "Confirm owner password (hidden):",
  confirmPassword: "Confirm password",
  confirmTheSelectedCaTermsType:
    "Confirm the selected CA terms. Type AGREE to enable account registration:",
  connecting: "Connecting…",
  customServerInvitationCodeOnlyIf:
    "Custom server invitation code (only if required)",
  databasePath: "Database path",
  delegatedLanDnsDomain: "Delegated LAN DNS domain:",
  destination: "Destination",
  detailsOfReviewedSettings: "Details of reviewed settings",
  disabled: "Disabled",
  displayName: "Display name",
  doNotEnterSecrets: "Do not enter secrets",
  enabled: "Enabled",
  exactIdpSubjectOidcOnlyOr: "Exact IdP subject (OIDC only or Access)",
  exactProviderSubjectNotEmail: "Exact provider subject (not email):",
  executionRam: "Runtime RAM limit (MiB)",
  existingNonRootDeploymentUserFor:
    "Existing non-root deployment user for Updater builds:",
  existingNonRootUserForUpdater: "Existing non-root user for Updater builds",
  existingPreparedHostOnlyNoOs:
    "Existing prepared host only. No OS, user, Docker, disk, owner, key or ingress changes. Blank input retains a value.",
  exitAndDiscardUnappliedChanges: "Exit and discard unapplied changes",
  extractLimit: "Extracted size limit (bytes)",
  freeDisk: "Reserved free disk space (bytes)",
  freeRam: "Free RAM required to start (MiB)",
  freeRamRequiredToStart: "Free RAM required to start",
  httpsCertificate: "HTTPS certificate",
  httpsMethod: "HTTPS method",
  httpsPort: "HTTPS port",
  httpsPort443: "HTTPS port [443]:",
  ingressScope:
    "Change HTTPS and network exposure for the existing Standalone installation. The owner, authentication and image are retained. A failure restores the previous settings.",
  initialOwnerDisplayName: "Initial owner display name:",
  initialScope:
    "Set up a prepared host. Configure the HTTPS origin, network exposure and immutable image, then create the initial owner. The OS, Docker, system users and disks remain as configured.",
  inputFileCount: "Input file count",
  interfaceNumber: "Interface number:",
  internet: "Internet",
  invalidSettings:
    "Check the values and required fields for the selected settings.",
  invalidStart:
    "The setup URL is invalid or expired, or the host has not been prepared.",
  issuerUrl: "Identity provider URL",
  lanDnsDomain: "LAN DNS domain",
  lanInterface: "LAN interface",
  lanInterfaces: "LAN interfaces:",
  listenAddress: "Listen address",
  localNetwork: "Local network",
  logLimit: "Log limit (bytes)",
  loginMethodsBlankKeepsCurrentPassword:
    "Login methods [blank keeps current; password / oidc / both]:",
  loginNameWhenUsingPasswordAuthentication:
    "Login name (when using password authentication)",
  longWait: "Long-wait notice delay (seconds, jobs continue)",
  managementApiHttpsOrigin: "Management API HTTPS origin",
  mcpAudience: "MCP authentication audience",
  networkExposure: "Network exposure",
  networkExposureAndHttps: "Network exposure and HTTPS",
  noOwnerWasCommittedReviewThe:
    "No owner was committed. Review the same settings and resubmit credentials.",
  notSet: "Not set",
  oidcAuthentication: "oidc authentication",
  oidcClientId: "Authentication client ID",
  oidcClientIdValue: "OIDC client ID [{value}]:",
  oidcClientSecret: "OIDC client secret",
  oidcClientSecretHidden: "OIDC client secret (hidden):",
  oidcDisplayNameValue: "OIDC display name [{value}]:",
  oidcHttpsIssuerValue: "OIDC HTTPS issuer [{value}]:",
  oidcIssuerHttpsUrl: "OIDC issuer HTTPS URL:",
  ownerDisplayName: "Owner display name",
  ownerEmailOptionalNeverUsedFor:
    "Owner email (optional, never used for automatic account linking)",
  ownerEmailOptionalNeverUsedTo:
    "Owner email (optional; never used to link identity):",
  ownerLoginName: "Owner login name:",
  ownerPassword: "Owner password",
  ownerPasswordHidden: "Owner password (hidden):",
  password: "Password",
  passwordAndOidc: "Password and OIDC",
  passwordAuthentication: "password authentication",
  passwordMismatch: "The passwords do not match.",
  pinnedTexImage: "Pinned TeX image",
  preparedImmutableRuntimeDigestValue:
    "Prepared immutable Runtime digest [{value}]:",
  preparedInfrastructureOnlyNoOsAccount:
    "Prepared infrastructure only. No OS, account, Docker or disk changes. Select automatic LAN HTTPS, custom HTTPS, or existing Cloudflare ingress.",
  privateKeyPem: "Private key PEM",
  privateKeyPemFileNeverDisplayed: "Private key PEM file (never displayed):",
  publicExposure: "Network exposure",
  publicOriginValue: "Public origin: {value}",
  publicUrl: "Public URL",
  queuedJobs: "Queued jobs",
  recoverInterruptedSetup: "Recover interrupted setup",
  recovered:
    "Recovery completed. HTTPS and service health were verified, and setup shut down.",
  auditWriteFailed: "Could not write to the audit log.",
  recoveredAndVerified: "Recovered and verified.",
  recovering: "Recovering…",
  recoveryFailed:
    "Recovery failed. The private recovery record was kept. Ask an administrator to check the status.",
  renderTimeout: "Conversion timeout (seconds, up to 840)",
  requireAuthority:
    "Enter the certificate server, LAN domain and certificate authority ID.",
  requireExposure: "Select the network exposure.",
  requireInterface: "Select a LAN interface.",
  resultsUrl: "Artifact download URL",
  reviewBeforeApplying: "Review before applying",
  reviewCapacityTimeLimitsAndAuthentication:
    "Review capacity, time limits and authentication",
  reviewChanges:
    "Enter and review your changes. Unapplied changes are discarded.",
  reviewRecovery:
    "The recovery record was checked. Review the settings and re-enter any required secrets.",
  reviewSettings: "Review changes",
  reviewed: "Review complete. Use the button below to apply.",
  runtimeRamLimit: "Runtime RAM limit",
  scopeOfChangesAndPrecautions: "Scope of changes and precautions",
  secretsAreExcludedFromTheReview:
    "Secrets are excluded from the review screen, browser storage and logs. Automatic HTTPS generates its private key on the installation host. Supply your own certificate in PEM format.",
  selectAnOption: "Select an option",
  selectTheNetworkExposure: "Select the network exposure",
  selfHostedOrCustomServer: "Self-hosted or custom server",
  serverSettings: "Server settings",
  servicesStopBrieflyToApplyThe:
    "Services stop briefly to apply the settings. Keep this page open until the operation finishes.",
  setStorageAndTimeLimitsFor:
    "Set storage and time limits for the existing environment.",
  setupCompletedWithServiceAndHttps:
    "Setup completed with service and HTTPS health verified. Verify owner login and a representative render.",
  setupFailedTypeRecoverToReconcile:
    "Setup failed. Type RECOVER to reconcile private state now:",
  sharedServer: "Shared server",
  signInMethod: "Sign-in method",
  signingMode: "Signing method",
  supplyYourOwnCertificate: "Supply your own certificate",
  svgCount: "SVG count",
  svgItemLimit: "Limit per SVG (bytes)",
  svgTimeout: "SVG conversion timeout (seconds)",
  svgTotalLimit: "Total SVG limit (bytes)",
  swapLimit: "Additional swap limit (MiB, 0 disables it)",
  theDestinationIpDeterminesTheUrl:
    "The destination IP determines the URL. Different networks with the same IP share browser storage, so sign in again after moving networks if necessary. The private key is stored on this installation.",
  theFirstCertificateRequestMayTake:
    "The first certificate request may take a few minutes. Setup finishes only after both HTTPS and service checks complete.",
  theOsDockerUsersAndDisk:
    "The OS, Docker, users and disk layout stay as they are. Normal setup preserves secrets, administrators, storage paths, the public URL and HTTPS. Set the processing time to 840 seconds or less to fit the service shutdown grace period.",
  theStartThresholdChecksAvailableRam:
    "The start threshold checks available RAM. During execution, RAM is used as needed up to its limit. Additional swap uses existing swap space. Set it to 0 to disable it. 1 GiB = 1024 MiB.",
  thisComputerOnly: "This computer only",
  tls1LocalCertificate2Keyless: "TLS: 1 local certificate / 2 Keyless [1]:",
  typeApplyToApplyAnythingElse: "Type APPLY to apply; anything else cancels:",
  typeApplyToCreateTheOwner:
    "Type APPLY to create the owner and activate HTTPS/services:",
  typeRecoverToRecoverAnInterrupted:
    "Type RECOVER to recover an interrupted setup; Enter to configure:",
  unchangedSettings:
    "No settings changed. Initial setup and certificate configuration will be applied after this review.",
  uploadLimit: "Upload limit (bytes)",
  useKeylessSigningWhileNoLocal:
    "Use Keyless signing while no local certificate is usable",
  useKeylessWhileNoLocalCertificate:
    "Use Keyless while no local certificate is usable? yes/no [no]:",
  userQuota: "Storage quota per user (bytes)",
  zipEntryCount: "ZIP entry count",
};
let cached;
export function setupTexts(locale) {
  if (locale === "en") return english;
  if (cached?.locale !== locale) {
    const file = new URL(`./setup-locales/${locale}.json`, import.meta.url);
    cached = {
      locale,
      messages: { ...english, ...JSON.parse(readFileSync(file, "utf8")) },
    };
  }
  return cached.messages;
}
export function browserSetupLocale(header) {
  return resolveDisplayLocale({ preferred: preferredDisplayLanguages(header) });
}
export function terminalSetupText(key, values = {}) {
  const catalog = setupTexts(
    terminalDisplayLocale(
      process.env.N624_SETUP_LOCALE
        ? { LANG: process.env.N624_SETUP_LOCALE }
        : process.env,
    ),
  );
  return (catalog[key] ?? key).replaceAll(
    /\{([a-zA-Z][a-zA-Z0-9]*)\}/g,
    (match, name) =>
      Object.hasOwn(values, name) ? String(values[name]) : match,
  );
}
