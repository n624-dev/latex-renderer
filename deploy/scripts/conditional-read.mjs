import { createHash } from "node:crypto";

// Weak comparison allows derived clocks to advance between identical snapshots.
export function readTag(scope, representation) {
  const digest = createHash("sha256")
    .update(JSON.stringify(scope))
    .update("\0")
    .update(representation)
    .digest("base64url");
  return `W/"${digest}"`;
}

export function matchesReadTag(header, tag) {
  if (!header) return false;
  if (header.trim() === "*") return true;
  // Commas inside a quoted opaque tag are data. Ignore malformed conditions.
  const member = /[ \t]*(?:W\/)?("[!#-~\x80-\xff]*")[ \t]*(?:,|$)/y;
  let matched = false;
  while (member.lastIndex < header.length) {
    const match = member.exec(header);
    if (!match) return false;
    if (match[1] === tag.slice(2)) matched = true;
  }
  return matched;
}
