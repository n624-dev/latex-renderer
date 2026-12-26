/**
 * A client-side check failed. `code` selects the localized message; the
 * English message stays available as a technical detail.
 */
export type RenderDiagnosticCode =
  | "INVALID_RESPONSE"
  | "UNEXPECTED_ENDPOINT"
  | "ARTIFACT_MISMATCH"
  | "SESSION_UNCONFIRMED";

export class RenderDiagnostic extends Error {
  constructor(
    readonly code: RenderDiagnosticCode,
    message: string,
  ) {
    super(message);
  }
}
