import type {
  JobRow,
  RemoteMcpPrincipalRow,
  RendererDatabase,
} from "@latex-renderer/database";
import { AppError, newId, nowIso } from "@latex-renderer/shared";

export function ensurePrincipal(
  database: RendererDatabase,
  userId: string,
): RemoteMcpPrincipalRow {
  const existing = database.remoteMcp.principal(userId);
  if (existing !== undefined) return existing;
  const timestamp = nowIso(),
    principal: RemoteMcpPrincipalRow = {
      user_id: userId,
      service_account_id: newId("sa"),
      api_key_id: newId("key"),
      created_at: timestamp,
    };
  try {
    database.transaction(() => {
      database.serviceAccounts.insert({
        id: principal.service_account_id,
        ownerUserId: userId,
        // Display names are user-editable, not a reserved identity. Keep a
        // same-named account separate and check under this write transaction.
        name: database.serviceAccounts.nameExists(userId, "Remote MCP")
          ? `Remote MCP (${principal.service_account_id})`
          : "Remote MCP",
        clientType: "mcp",
        timestamp,
      });
      database.apiKeys.insert({
        id: principal.api_key_id,
        serviceAccountId: principal.service_account_id,
        name: "Remote MCP accounting principal",
        prefix: `oauth_${principal.api_key_id.slice(4)}`,
        kind: "render",
        secretHash: "0".repeat(64),
        pepperId: "oauth-principal",
        scopes: ["oauth:mcp"],
        createdAt: timestamp,
        createdBy: "remote_mcp",
      });
      database.remoteMcp.insertPrincipal(principal);
    });
    return principal;
  } catch (error) {
    const raced = database.remoteMcp.principal(userId);
    if (raced !== undefined) return raced;
    throw error;
  }
}

export function assertReadableJob(
  database: RendererDatabase,
  userId: string,
  jobId: string,
  options?: { provisionPrincipal: boolean },
): JobRow {
  const visible = database.jobs.getVisible(jobId);
  if (
    visible?.user_id === userId &&
    visible.deleted_at === null &&
    database.drafts.isOwnedProjectPreview(jobId, userId)
  )
    return visible;
  return assertOwnedJob(database, userId, jobId, options);
}

export function assertOwnedJob(
  database: RendererDatabase,
  userId: string,
  jobId: string,
  { provisionPrincipal = true } = {},
): JobRow {
  const principal = provisionPrincipal
    ? ensurePrincipal(database, userId)
    : database.remoteMcp.principal(userId);
  const row =
    principal &&
    database.jobs.getOwned(jobId, userId, principal.service_account_id);
  if (row === undefined)
    throw new AppError("JOB_NOT_FOUND", "Job does not exist", 404);
  return row;
}
