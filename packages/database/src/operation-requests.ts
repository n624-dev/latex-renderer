import type { RendererDatabase } from "./index.js";
import type { ProjectActor } from "./project-operations.js";
import {
  draftRequestOperation,
  idempotencyStorageDeadline,
} from "./repositories/security.js";
import { AppError, sha256Hex } from "@latex-renderer/shared";

type RequestActor = Pick<ProjectActor, "type" | "id">;

export function draftOperationActor(
  actor: ProjectActor,
): Pick<ProjectActor, "type" | "id" | "userId"> {
  return actor.jobReader?.kind === "api-key"
    ? {
        type: "api_key",
        id: actor.jobReader.credentialOwnerId,
        userId: actor.userId,
      }
    : actor;
}

export type OperationRequest = {
  keyHash: string;
  requestHash: string;
  operation:
    | (typeof draftRequestOperation)[keyof typeof draftRequestOperation]
    | "remote_mcp.create_render"
    | "remote_mcp.retry_render"
    | "project.create"
    | "render.retry"
    | "remote_mcp.render_project_revision"
    | "remote_mcp.apply_project_changes"
    | "remote_mcp.update_project_file"
    | "remote_mcp.delete_project_file"
    | "remote_mcp.import_source_attachment"
    | "remote_mcp.import_staged_source_attachment"
    | "remote_mcp.import_staged_source_attachment_encoding";
};

export function operationRequest(
  operation: OperationRequest["operation"],
  key: string,
  input: object,
): OperationRequest;
export function operationRequest(
  operation: OperationRequest["operation"],
  key: string | undefined,
  input: object,
): OperationRequest | undefined;
export function operationRequest(
  operation: OperationRequest["operation"],
  key: string | undefined,
  input: object,
): OperationRequest | undefined {
  if (key === undefined) return undefined;
  if (key.length < 16 || key.length > 200)
    throw new AppError(
      "INVALID_IDEMPOTENCY_KEY",
      "Idempotency key must contain 16 to 200 characters",
      400,
    );
  return {
    operation,
    keyHash: sha256Hex(key),
    requestHash: sha256Hex(JSON.stringify(input)),
  };
}

export function findOperationRequest(
  database: RendererDatabase,
  actor: RequestActor,
  request: OperationRequest | undefined,
  timestamp: string,
  matchesLegacyRequest?: (
    resourceId: string,
    responseJson: string | null,
  ) => boolean,
): string | undefined {
  return findOperationRequestRecord(
    database,
    actor,
    request,
    timestamp,
    matchesLegacyRequest,
  )?.resourceId;
}

export function findOperationRequestRecord(
  database: RendererDatabase,
  actor: RequestActor,
  request: OperationRequest | undefined,
  timestamp: string,
  matchesLegacyRequest?: (
    resourceId: string,
    responseJson: string | null,
    requestHash: string,
  ) => boolean,
) {
  if (!request) return undefined;
  const record = database.security.idempotency(
    actor.type,
    actor.id,
    request.operation,
    request.keyHash,
    timestamp,
  );
  if (!record) return undefined;
  if (
    record.request_hash !== request.requestHash &&
    !(
      record.resource_id &&
      matchesLegacyRequest?.(
        record.resource_id,
        record.response_json,
        record.request_hash,
      )
    )
  )
    throw new AppError(
      "IDEMPOTENCY_CONFLICT",
      "Idempotency key was reused with different inputs",
      409,
    );
  if (!record.resource_id)
    throw new AppError(
      "REQUEST_UNAVAILABLE",
      "The accepted request is unavailable",
      409,
    );
  return { resourceId: record.resource_id, responseJson: record.response_json };
}

export function recordOperationRequest(
  database: RendererDatabase,
  actor: RequestActor & Partial<Pick<ProjectActor, "userId">>,
  request: OperationRequest | undefined,
  resourceId: string,
  timestamp: string,
  response?: object,
): void {
  if (!request) return;
  database.security.insertIdempotency({
    actorType: actor.type,
    actorId: actor.id,
    ...request,
    resourceId,
    responseCode: request.operation === "project.create" ? 201 : 202,
    responseJson: response === undefined ? null : JSON.stringify(response),
    draftOwnerUserId: actor.userId,
    createdAt: timestamp,
    expiresAt: idempotencyStorageDeadline(request.operation, timestamp),
  });
}
