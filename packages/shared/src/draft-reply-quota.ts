// File-system-free so client bundles can use it without the locale loader.
export function isDraftReplyQuotaErrorCode(code: unknown): boolean {
  return (
    code === "DRAFT_REPLY_STORAGE_QUOTA" || code === "DRAFT_REPLY_STORAGE_RETRY"
  );
}
