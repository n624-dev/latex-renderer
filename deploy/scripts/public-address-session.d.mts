import type { UserIdentityRow, WebSessionRow } from "@latex-renderer/database";

export function addressSessionDigest(
  challenge: string,
  row: WebSessionRow,
  identity: UserIdentityRow | undefined,
): string;
