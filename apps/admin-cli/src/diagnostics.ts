import { formatTerminal as format } from "../../../packages/server-setup-core/src/terminal-messages.mjs";
import { stripVTControlCharacters } from "node:util";
import {
  storageQuotaDiagnosticSchema,
  type StorageQuotaDiagnostic,
} from "@latex-renderer/contracts";
import { ApiKeyReceiptUncertainError, AppError } from "@latex-renderer/shared";
import { isDraftReplyQuotaErrorCode } from "@latex-renderer/shared/draft-reply-quota";
import { CommanderError } from "commander";
import { parserDiagnostic } from "../../../packages/server-setup-core/src/terminal-help.mjs";
import { wrapTerminal } from "../../../packages/server-setup-core/src/text-view.mjs";
import { locale, words as t } from "./terminal.js";
import { fontLabels } from "./font-updates.js";
import { fontsourceLabels } from "./system-status.js";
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

function readable({
  code,
  message,
  operationId,
}: ReturnType<typeof describeError>) {
  if (code === "FONT_PREFERENCES_CONFLICT")
    return fontLabels.fontConflict + " (system font-updates)";
  if (code === "FONTSOURCE_REVIEW_FAILED")
    return fontsourceLabels.fontsourceFailed;
  if (locale === "en") return humanDiagnostic(message);
  if (code === "INVALID_ARGUMENTS")
    return parserDiagnostic(message, t, "n624-latex admin --help");
  if (code === "API_KEY_RECEIPT_UNCERTAIN") {
    const rotation = message.includes("api_key.rotated");
    return [
      t.receipt,
      format(t.auditKey, {
        command: `audit list --action api_key.${rotation ? "rotated" : "created"} --result success`,
      }),
      rotation ? format(t.matchRotated, { field: "replaces" }) : t.matchCreated,
      format(t.replaceKey, {
        verify: "api-keys get <id>",
        revoke: "api-keys revoke <id> --yes",
        create: "api-keys create",
      }),
    ].join("\n");
  }
  const operation = /^(TEX|UPDATE)_OPERATION_(FAILED|UNCONFIRMED)$/.exec(code);
  if (operation) {
    const kind = operation[1]?.toLowerCase();
    const command = operationId
      ? `${kind} operation ${operationId}`
      : `${kind} status`;
    return format(
      operation[2] === "FAILED" ? t.operationFailed : t.unconfirmed,
      { command },
    );
  }
  const origin = format(t.origin, {
    variable: "LATEX_RENDER_TRUSTED_ADMIN_ORIGINS",
  });
  const keyUnreadable = format(t.keyUnreadable, {
    command: "auth login --api-key-stdin",
  });
  const errors: Record<string, string> = {
    CREDENTIAL_ACCESS_FAILED: keyUnreadable,
    CREDENTIAL_DECRYPT_FAILED: keyUnreadable,
    CREDENTIAL_RUNTIME_FAILED: format(t.keyPowerShell, {
      program: "powershell.exe",
      variable: "LATEX_RENDER_ADMIN_API_KEY",
    }),
    CREDENTIAL_MISSING: format(t.noCredential, {
      command: "auth login --api-key-stdin",
    }),
    INVALID_CREDENTIAL_URL: t.url,
    INSECURE_CREDENTIAL_URL: t.https,
    UNTRUSTED_CREDENTIAL_ORIGIN: origin,
    UNTRUSTED_ADMIN_ORIGIN: origin,
    INVALID_SOURCE_ID: format(t.invalidId, { field: "sourceId" }),
    INVALID_JOB_ID: format(t.invalidId, { field: "jobId" }),
    INVALID_ARTIFACT: format(t.artifact, { command: "jobs get <id>" }),
    INVALID_SOURCE_TICKET: format(t.apiInvalid, { field: "uploadUrl" }),
    INPUT_REQUIRED: t.stdin,
    INPUT_TIMEOUT: [t.timeout, t.stdin].join("\n"),
    ADMIN_REQUEST_TIMEOUT: [t.timeout, t.beforeRetry].join("\n"),
    EEXIST: t.target,
    CLI_FAILURE: t.retryStatus,
  };
  if (Object.hasOwn(errors, code)) return errors[code] ?? message;
  if (message.startsWith("Check the Admin API credential")) return t.apiDenied;
  if (message.startsWith("The Admin API rate limit")) return t.rate;
  if (message.startsWith("The Admin API rejected")) return t.rejected;
  if (
    message.startsWith("Could not reach the Admin API") ||
    message.startsWith("The Admin API response was interrupted")
  )
    return [t.network, t.beforeRetry].join("\n");
  if (message.startsWith("The Admin API returned an invalid retention preview"))
    return format(t.previewInvalid, { command: "system config preview" });
  if (message.startsWith("The Admin API returned invalid JSON"))
    return format(t.apiInvalid, { field: "JSON" });
  if (message.includes("must be on or off"))
    return format(t.choicesFor, {
      option: message.split(" ")[0] ?? "",
      values: "on, off",
    });
  if (message.startsWith("Image must be"))
    return format(t.choicesFor, {
      option: "--image",
      values: message.slice("Image must be ".length).replace(", or ", ", "),
    });
  const hints = new Map([
    [
      "Choose either --include-source or --artifact.",
      format(t.one, { options: "--include-source, --artifact" }),
    ],
    [
      "Use --reason only with --include-source.",
      format(t.requires, { option: "--reason", required: "--include-source" }),
    ],
    [
      "Give a reason with --reason using 1–500 characters.",
      format(t.reason, { option: "--reason" }),
    ],
    ["List values must not start with a hyphen", t.hyphen],
    ["--role | --user", format(t.one, { options: "--role, --user" })],
    [
      "Choose fields to update; use either --email or --clear-email",
      format(t.fieldUpdate, { set: "--email", clear: "--clear-email" }),
    ],
    [
      "Choose password with --login-name and --password-stdin, or external with --subject",
      format(t.usersCreate, {
        login: "--login-name",
        password: "--password-stdin",
        subject: "--subject",
      }),
    ],
    [
      "Choose exactly one of --language, --all-languages, or --clear-languages",
      format(t.one, {
        options: "--language, --all-languages, --clear-languages",
      }),
    ],
    [
      "Supply --name or --client-type",
      format(t.atLeast, { options: "--name, --client-type" }),
    ],
    [
      "Specify --normal, --security, or both",
      format(t.atLeast, { options: "--normal, --security" }),
    ],
    [
      "sources create requires --render when --engine is supplied",
      format(t.requires, { option: "--engine", required: "--render" }),
    ],
    [
      "Set one PNG size as a positive integer, together with --artifact previews/page-N.png",
      [
        format(t.pngSize, {
          options: "--dpi, --long-edge-px, --width-px, --height-px",
        }),
        format(t.pngTarget, { option: "--artifact previews/page-N.png" }),
      ].join("\n"),
    ],
    [
      "The stored Admin API credential could not be removed.",
      format(t.logoutFailed, { command: "auth logout" }),
    ],
    ["The download returned no content", t.emptyDownload],
  ]);
  return hints.get(message) ?? humanDiagnostic(message);
}

export function reportAdminError(error: unknown, json: boolean): number {
  if (error instanceof CommanderError && error.exitCode === 0) return 0;
  const diagnostic = describeError(error);
  process.stderr.write(
    json
      ? `${JSON.stringify({ error: diagnostic })}\n`
      : [
          `n624-latex admin: ${diagnostic.code}: ${readable(diagnostic)}`,
          diagnostic.details?.storageUsage,
          diagnostic.details?.storageGuidance,
        ]
          .filter((text): text is string => Boolean(text))
          .map((text) =>
            locale === "en"
              ? stripVTControlCharacters(text)
              : wrapTerminal(
                  stripVTControlCharacters(text),
                  process.stderr.columns,
                ),
          )
          .join("\n") + "\n",
  );
  // Preserve the historical exit status. Scripts distinguish failures by code.
  return 1;
}
