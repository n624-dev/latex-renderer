import { stripVTControlCharacters } from "node:util";
import {
  storageQuotaDiagnosticSchema,
  type StorageQuotaDiagnostic,
} from "@latex-renderer/contracts";
import { ApiKeyReceiptUncertainError, AppError } from "@latex-renderer/shared";
import { isDraftReplyQuotaErrorCode } from "@latex-renderer/shared/draft-reply-quota";
import { CommanderError } from "commander";
import { humanDiagnostic } from "./messages.js";

export function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

export class AdminHttpError extends AppError {
  constructor(status: number, body: unknown) {
    const { code, message, details } = record(record(body).error);
    const quota =
      code === "USER_STORAGE_QUOTA" || isDraftReplyQuotaErrorCode(code)
        ? storageQuotaDiagnosticSchema.safeParse(details).data
        : undefined;
    super(
      typeof code === "string" && /^[A-Z][A-Z_0-9]{0,79}$/.test(code)
        ? code
        : "ADMIN_HTTP_ERROR",
      quota && typeof message === "string"
        ? message
        : status === 401 || status === 403
          ? "Check the Admin API credential, role, scopes and Access configuration."
          : status === 429
            ? "The Admin API rate limit was reached. Wait before sending more requests."
            : "The Admin API rejected the request. Check the error code and current state before retrying.",
      status,
      quota,
    );
  }
}

function describeError(error: unknown): {
  code: string;
  message: string;
  status?: number;
  operationId?: string;
  details?: StorageQuotaDiagnostic | undefined;
} {
  if (error instanceof CommanderError)
    return {
      code: "INVALID_ARGUMENTS",
      message:
        error.code === "commander.missingMandatoryOptionValue" ||
        error.code === "commander.missingArgument" ||
        error.code === "commander.optionMissingArgument"
          ? error.message.replace(/^error: /, "")
          : "Check the command and its arguments with --help.",
    };
  if (error instanceof ApiKeyReceiptUncertainError)
    return { code: "API_KEY_RECEIPT_UNCERTAIN", message: error.message };
  if (error instanceof DOMException && error.name === "TimeoutError")
    return {
      code: "ADMIN_REQUEST_TIMEOUT",
      message: "The transfer timed out. Check operation state before retrying.",
      status: 504,
    };
  if (error instanceof AppError) {
    const operationId = error.details?.operationId;
    return {
      code: error.code,
      message: error.message,
      status: error.status,
      ...(typeof operationId === "string" ? { operationId } : {}),
      details:
        error.code === "USER_STORAGE_QUOTA" ||
        isDraftReplyQuotaErrorCode(error.code)
          ? storageQuotaDiagnosticSchema.safeParse(error.details).data
          : undefined,
    };
  }
  if (error instanceof Error && "code" in error && error.code === "EEXIST")
    return {
      code: "EEXIST",
      message: "Choose a destination that does not exist.",
    };
  return {
    code: "CLI_FAILURE",
    message: "The CLI could not complete the operation.",
  };
}

export function reportAdminError(error: unknown, json: boolean): number {
  if (error instanceof CommanderError && error.exitCode === 0) return 0;
  const diagnostic = describeError(error);
  process.stderr.write(
    json
      ? `${JSON.stringify({ error: diagnostic })}\n`
      : [
          `n624-latex admin: ${diagnostic.code}: ${humanDiagnostic(diagnostic.message)}`,
          diagnostic.details?.storageUsage,
          diagnostic.details?.storageGuidance,
        ]
          .filter((text): text is string => Boolean(text))
          .map((text) => stripVTControlCharacters(text))
          .join("\n") + "\n",
  );
  // Preserve the historical exit status. Scripts distinguish failures by code.
  return 1;
}
