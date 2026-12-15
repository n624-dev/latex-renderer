import { hasNulCharacter } from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";

/**
 * Reject a NUL character before a name reaches SQLite. SQLite's length()
 * stops at the first NUL, so such a value would fail the column's length
 * CHECK as a database error or be stored differently from what was accepted.
 * API schemas reject the same input first; this keeps every other caller
 * (services, bootstrap and future routes) on the same client-error path.
 */
export function assertStorableName(
  value: string,
  label: "Display name" | "Original filename" = "Display name",
): void {
  if (hasNulCharacter(value))
    throw new AppError("INVALID_REQUEST", `${label} is invalid`, 400);
}
