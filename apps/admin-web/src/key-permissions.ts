import type { AdminMessage } from "./admin-messages.js";

export type Scope = readonly [value: string, label: string, selected?: boolean];

export function keyPermissions(adminMessage: (key: AdminMessage) => string) {
  const renderScopes: Scope[] = [
    ["render:create", adminMessage("createJob"), true],
    ["render:read:own", adminMessage("renewAShortLivedTokenFor"), true],
    ["render:project:read", adminMessage("readSavedRevisionFiles"), false],
    ["render:draft:read", adminMessage("readSharedDrafts"), false],
    ["render:draft:write", adminMessage("editSharedDrafts"), false],
    ["render:fonts:read", adminMessage("readFonts"), false],
    ["render:fonts:write", adminMessage("writeFonts"), false],
    ["render:fonts:prepare", adminMessage("preparePrivateFonts"), false],
    ["render:fonts:share", adminMessage("shareFonts"), false],
    ["render:pdf:inspect", adminMessage("inspectOwnedPdfs"), false],
    [
      "render:project:state:read",
      adminMessage("readProjectDocumentState"),
      false,
    ],
    [
      "render:project:state:write",
      adminMessage("writeProjectDocumentState"),
      false,
    ],
    [
      "render:project:delete",
      adminMessage("applyProjectRevisionCleanup"),
      false,
    ],
  ];
  const adminScopes: Scope[] = [
    ["admin:users:read", adminMessage("viewUsers")],
    ["admin:users:write", adminMessage("changeUsers")],
    ["admin:service-accounts:read", adminMessage("viewServiceAccounts")],
    ["admin:service-accounts:write", adminMessage("changeServiceAccounts")],
    ["admin:api-keys:read", adminMessage("viewApiKeys")],
    ["admin:api-keys:write", adminMessage("issueAndRevokeApiKeys")],
    ["admin:jobs:read", adminMessage("viewJobs")],
    ["admin:jobs:write", adminMessage("manageJobs")],
    ["admin:system:read", adminMessage("viewSystemInformation")],
    ["admin:system:write", adminMessage("changeSystemSettings")],
    ["admin:update:read", adminMessage("viewApplicationUpdateStatus")],
    ["admin:update:write", adminMessage("requestApplicationUpdatesOwnersOnly")],
    ["admin:tex-environment:read", adminMessage("viewTexEnvironmentStatus")],
    [
      "admin:tex-environment:write",
      adminMessage("requestTexEnvironmentOperationsRuntimeChanges"),
    ],
    ["admin:audit:read", adminMessage("viewAuditLogs")],
    ["admin:*", adminMessage("allAdministrativeOperationsEmergencyUse")],
  ];
  return { renderScopes, adminScopes };
}
