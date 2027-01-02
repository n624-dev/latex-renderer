import { createHash } from "node:crypto";

// Both sides compute this locally. Exclude mutable activity timestamps.
// Neither the session lookup key nor provider subject travels over IPC.
export function addressSessionDigest(challenge, row, identity) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        challenge,
        row.token_hash,
        row.user_id,
        row.user_security_version,
        row.auth_mode,
        row.created_at,
        row.absolute_expires_at,
        row.identity_id,
        identity
          ? [
              identity.provider,
              identity.issuer,
              identity.subject,
              identity.linked_at,
            ]
          : null,
      ]),
    )
    .digest("hex");
}
