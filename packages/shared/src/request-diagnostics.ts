import { AppError } from "./index.js";

/** Header that carries a request ID between services and back to the caller. */
export const requestIdHeader = "X-Request-Id";
/** Longest request ID a service accepts from an upstream before generating its own. */
export const requestIdMaxLength = 128;

const requestIdPattern = /^[A-Za-z0-9_=-]+$/;

/** A request ID is short and limited to letters, digits, `_`, `-` and `=`. */
export function isWellFormedRequestId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= requestIdMaxLength &&
    requestIdPattern.test(value)
  );
}

/** The request ID to log, or `unavailable` when none was set. */
export function loggedRequestId(value: unknown): string {
  return isWellFormedRequestId(value) ? value : "unavailable";
}

const maxNameLength = 64;
const maxMessageLength = 200;
const maxFrames = 5;
const maxFrameLength = 160;

export interface UnexpectedErrorDiagnostic {
  errorName: string;
  errorMessage?: string;
  systemCode?: string;
  syscall?: string;
  errno?: number;
  stack: string[];
}

/**
 * Bounded fields for logging an exception that is not an AppError. The text
 * keeps no control characters, file paths, URLs, quoted values or long
 * token-like strings, so request content and credentials stay out of logs.
 */
export function unexpectedErrorDiagnostic(
  error: unknown,
): UnexpectedErrorDiagnostic | undefined {
  if (error instanceof AppError) return undefined;
  if (!(error instanceof Error))
    return { errorName: "NonError", errorMessage: "", stack: [] };
  if ("syscall" in error || "path" in error || "errno" in error) {
    const { code, syscall, errno } = error as NodeJS.ErrnoException;
    return {
      errorName: "Error",
      ...(typeof code === "string" &&
        /^[A-Z][A-Z0-9_]{0,31}$/.test(code) && { systemCode: code }),
      ...(typeof syscall === "string" &&
        /^[a-z][a-z0-9_]{0,31}$/i.test(syscall) && { syscall }),
      ...(typeof errno === "number" &&
        Number.isSafeInteger(errno) && { errno }),
      stack: stackFrames(error.stack, error.message, true),
    };
  }
  const name = typeof error.name === "string" ? error.name : "";
  return {
    errorName:
      name.length > 0 &&
      name.length <= maxNameLength &&
      /^[A-Za-z_$][\w$.]*$/.test(name)
        ? name
        : "Error",
    errorMessage: bounded(
      redactText(typeof error.message === "string" ? error.message : ""),
      maxMessageLength,
    ),
    stack: stackFrames(error.stack, error.message),
  };
}

function redactText(value: string): string {
  // Keep only the ASCII prefix before any quote, since delimiters can be embedded.
  return value
    .slice(0, 2048)
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ")
    .replace(/['"\x60\P{ASCII}].*/u, "[quoted]")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]")
    .replace(
      /\b(?:authorization|bearer|cookie|password|secret|token|api[_-]?key)\b[\s:=]+.*/gi,
      "[redacted]",
    )
    .replace(/\S*[\\/]\S*/g, "[path]")
    .replace(/[A-Za-z0-9+_=-]{32,}/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
}

function stackFrames(
  stack: unknown,
  message: string,
  repositoryOnly = false,
): string[] {
  if (typeof stack !== "string") return [];
  // V8 includes the full, potentially multiline message before its frames.
  const offset = message ? stack.indexOf(message) : -1;
  if (repositoryOnly && message && offset < 0) return [];
  const start = offset < 0 ? 0 : offset + message.length;
  return stack
    .slice(start, start + 8192)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("at "))
    .map((line) =>
      repositoryOnly ? repositoryFrame(line) : redactFrame(line.slice(3, 515)),
    )
    .filter(Boolean)
    .slice(0, maxFrames)
    .map((frame) => bounded(frame, maxFrameLength));
}

function repositoryFrame(line: string): string {
  const match =
    /^at ((?:async |new )?[\w$.<>]+) \((?:[^()]*\/)?((?:apps|packages)\/[\w-]+\/(?:src|dist)\/(?:[\w-]+\/)*[\w.-]+\.[cm]?[jt]s:\d+:\d+)\)$/.exec(
      line,
    );
  return match ? `${match[1]} (${match[2]})` : "";
}

/** Keep the function name and the file name with its position, not the directory. */
function redactFrame(frame: string): string {
  const location =
    /^(.*?)\s*\(?((?:[a-z][a-z0-9+.-]*:\/\/)?[^\s()]*?)(:\d+:\d+)\)?$/i.exec(
      frame,
    );
  if (location === null) return "[frame]";
  const [, fn = "", file = "", position = ""] = location;
  const base = file.split(/[\\/]/).pop() ?? "";
  const label = /^(?:async |new )?[\w$.<>]+$/.test(fn) ? fn : "";
  const place = /^[\w.-]{1,80}$/.test(base) ? base + position : "[file]";
  return label ? `${label} (${place})` : place;
}

function bounded(value: string, length: number): string {
  return value.length > length ? value.slice(0, length - 1) + "…" : value;
}

/** Request ID and, for an unexpected exception, its bounded cause for one error log line. */
export function errorLogFields(
  error: unknown,
  requestId: unknown,
): { requestId: string } & Partial<UnexpectedErrorDiagnostic> {
  return {
    requestId: loggedRequestId(requestId),
    ...unexpectedErrorDiagnostic(error),
  };
}

/** The `requestId` member of an error body, when the request has one. */
export function errorBodyRequestId(requestId: unknown): { requestId?: string } {
  return isWellFormedRequestId(requestId) ? { requestId } : {};
}
