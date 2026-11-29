import { ApiKeyReceiptUncertainError, AppError } from "@latex-renderer/shared";
import { CommanderError } from "commander";
import { humanDiagnostic } from "./messages.js";

export function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

export class AdminHttpError extends AppError {
  constructor(status: number, body: unknown) {
    const code = record(record(body).error).code;
    super(
      typeof code === "string" && /^[A-Z][A-Z_0-9]{0,79}$/.test(code)
        ? code
        : "ADMIN_HTTP_ERROR",
      status === 401 || status === 403
        ? "Check the Admin API credential, role, scopes and Access configuration."
        : status === 429
          ? "The Admin API rate limit was reached. Wait before sending more requests."
          : "The Admin API rejected the request. Check the error code and current state before retrying.",
      status,
    );
  }
}

function describeError(error: unknown): {
  code: string;
  message: string;
  status?: number;
  operationId?: string;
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

export function reportAdminError(error: unknown, json: boolean): void {
  if (error instanceof CommanderError && error.exitCode === 0) return;
  const diagnostic = describeError(error);
  process.stderr.write(
    json
      ? `${JSON.stringify({ error: diagnostic })}\n`
      : `latex-render-admin: ${diagnostic.code}: ${humanDiagnostic(diagnostic.message)}\n`,
  );
  // Preserve the historical exit status. Scripts distinguish failures by code.
  process.exitCode = 1;
}
