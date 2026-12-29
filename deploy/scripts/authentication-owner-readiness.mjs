import { createHash } from "node:crypto";
import { URL } from "node:url";
import { parsePasswordHash } from "../../packages/auth/src/password-kdf.mjs";

// Access and OIDC subjects are opaque, including whitespace.
function usableSubject(subject) {
  if (typeof subject !== "string" || subject.length < 1 || subject.length > 500)
    return false;
  for (const character of subject) {
    const code = character.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

export function authenticationOwnerReadiness(database, plan) {
  return inspectOwners(database, plan);
}

// A second suitable owner must not mask revocation or replacement of the
// first. Keep all registration data inside the read-only inspection.
export function authenticationOwnerBinding(database, plan, ownerIdSha256) {
  const hash = createHash("sha256");
  const { ready, methods } = inspectOwners(database, plan, hash, ownerIdSha256);
  if (
    !ready ||
    (ownerIdSha256 !== undefined && !Object.values(methods).every(Boolean))
  )
    throw new Error("Authentication owner is not ready");
  return hash.digest("hex");
}

function inspectOwners(database, plan, hash, ownerIdSha256) {
  const access = plan.authMode === "cloudflare-access";
  const provider = access
    ? "cloudflare-access"
    : plan.oidcEnabled
      ? "oidc"
      : null;
  // AccessJwtVerifier uses URL.origin. OIDC preserves the exact issuer.
  const issuer = access
    ? new URL(plan.externalIssuer).origin
    : plan.externalIssuer;
  const methods = {};
  if (plan.passwordEnabled) methods.password = false;
  if (provider) methods[provider] = false;

  // Ordinary readiness also serves older databases. Select version and
  // registration metadata only for the protected transaction checks.
  const binding = hash
    ? `, u.id, u.security_version, instr(u.id, char(0)) AS invalid_id,
         hex(c.password_updated_at) AS password_updated_at,
         hex(i.id) AS identity_id, hex(i.linked_at) AS linked_at`
    : "";
  // Reject embedded NULs in SQLite before a text conversion can hide a suffix.
  const owners = database.prepare(`
    SELECT c.login_name, c.password_hash, i.subject ${binding}
    FROM users u
    LEFT JOIN local_credentials c ON c.user_id=u.id AND ?=1
      AND instr(c.login_name, char(0))=0
      AND instr(c.password_hash, char(0))=0
    LEFT JOIN user_identities i ON i.user_id=u.id AND i.provider=? AND i.issuer=?
      AND instr(i.subject, char(0))=0
    WHERE u.role='owner' AND u.status='active'
    ${hash ? "ORDER BY u.id" : ""}`);
  for (const row of owners.iterate(
    Number(plan.passwordEnabled),
    provider,
    issuer,
  )) {
    const { login_name, password_hash, subject } = row;
    if (hash) {
      if (
        typeof row.id !== "string" ||
        !row.id ||
        row.invalid_id !== 0 ||
        !Number.isSafeInteger(row.security_version) ||
        row.security_version < 1
      )
        throw new Error("Invalid authentication owner evidence");
      hash.update(JSON.stringify(row));
      // Still bind the entire owner set. Only the challenged owner can
      // satisfy the enabled methods for the final hostname decision.
      if (
        ownerIdSha256 !== undefined &&
        createHash("sha256").update(row.id).digest("hex") !== ownerIdSha256
      )
        continue;
    }
    // Password sign-in validates the normalized name and looks it up with NOCASE.
    if (
      plan.passwordEnabled &&
      typeof login_name === "string" &&
      /^[a-z0-9][a-z0-9._-]{2,63}$/i.test(login_name) &&
      typeof password_hash === "string" &&
      parsePasswordHash(password_hash) !== undefined
    )
      methods.password = true;
    if (provider && usableSubject(subject)) methods[provider] = true;
  }
  return { ready: Object.values(methods).some(Boolean), methods };
}
