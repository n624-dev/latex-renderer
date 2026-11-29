import type { RendererDatabase } from "@latex-renderer/database";
import { AppError } from "@latex-renderer/shared";
import {
  findOperationRequest,
  recordOperationRequest,
  type OperationRequest,
} from "@latex-renderer/renderer-core";
import type { RemoteMcpIdentity } from "./oauth.js";

export function projectActor(identity: RemoteMcpIdentity) {
  return { userId: identity.userId, type: "oauth", id: identity.userId };
}

export function findRemoteOperationRequest(
  database: RendererDatabase,
  userId: string,
  request: OperationRequest | undefined,
  timestamp: string,
  matchesLegacyRequest?: (
    resourceId: string,
    responseJson: string | null,
  ) => boolean,
) {
  return findOperationRequest(
    database,
    { type: "oauth", id: userId },
    request,
    timestamp,
    matchesLegacyRequest,
  );
}

export function recordRemoteOperationRequest(
  database: RendererDatabase,
  userId: string,
  request: OperationRequest | undefined,
  resourceId: string,
  timestamp: string,
  response?: object,
) {
  recordOperationRequest(
    database,
    { type: "oauth", id: userId },
    request,
    resourceId,
    timestamp,
    response,
  );
}

export function enforceRateLimit(
  database: RendererDatabase,
  userId: string,
  toolName: string,
  limit: number,
): void {
  const minute = new Date();
  minute.setUTCSeconds(0, 0);
  const count = database.remoteMcp.incrementRateLimit(
    userId,
    toolName,
    minute.toISOString(),
  );
  if (count > limit)
    throw new AppError(
      "REMOTE_MCP_RATE_LIMIT",
      "Remote MCP tool rate limit exceeded",
      429,
      { retryAfterSeconds: 60 },
    );
}

export function auditToolCall(
  database: RendererDatabase,
  identity: RemoteMcpIdentity,
  toolName: string,
  result: "success" | "failure",
  metadata: Readonly<Record<string, unknown>> = {},
): void {
  database.audit({
    actorType: "oauth",
    actorId: identity.userId,
    action: `remote_mcp.tool.${toolName}`,
    targetType: "remote_mcp_tool",
    targetId: toolName,
    result,
    metadata,
  });
}
