import { RenderDiagnostic } from "./diagnostics.js";

export type RenderFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export function storageDiagnosticMessage(
  message: string,
  details: unknown,
): string {
  if (typeof details !== "object" || details === null) return message;
  const { storageUsage, storageGuidance } = details as Record<string, unknown>;
  return [message, storageUsage, storageGuidance]
    .filter((text) => typeof text === "string" && text.length > 0)
    .join(" ");
}

export async function responseError(response: Response): Promise<Error> {
  let code = "HTTP_ERROR";
  let message = `HTTP ${response.status}`;
  try {
    const value = (await response.json()) as unknown;
    if (typeof value === "object" && value !== null && "error" in value) {
      const error = (value as { error?: unknown }).error;
      if (typeof error === "object" && error !== null) {
        const record = error as Record<string, unknown>;
        if (typeof record.code === "string") code = record.code;
        if (typeof record.message === "string") message = record.message;
        message = storageDiagnosticMessage(message, record.details);
      }
    }
  } catch {
    // Keep the status-only message for non-JSON responses.
  }
  const error = new Error(`${code}: ${message}`) as Error & {
    code?: string;
    status?: number;
    retryAfterMs?: number;
  };
  error.code = code;
  error.status = response.status;
  const retryAfter = response.headers.get("Retry-After");
  if (code === "ZIP_INTAKE_BUSY" && response.status === 503 && retryAfter) {
    const ms = /^\d+$/.test(retryAfter)
      ? Number(retryAfter) * 1_000
      : Date.parse(retryAfter) - Date.now();
    if (ms >= 0 && ms <= 2_147_483_647) error.retryAfterMs = ms;
  }
  return error;
}

export async function responseJson(response: Response): Promise<unknown> {
  if (!response.ok) throw await responseError(response);
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new RenderDiagnostic("INVALID_RESPONSE", "Response is not JSON");
  }
}
