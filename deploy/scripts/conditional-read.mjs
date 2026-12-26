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
  const member = /(?:W\/)?("[!#-~\x80-\xff]*")/y;
  let matched = false;
  let position = 0;
  const skipBlanks = () => {
    while (header[position] === " " || header[position] === "\t") position += 1;
  };
  while (position < header.length) {
    skipBlanks();
    member.lastIndex = position;
    const match = member.exec(header);
    if (!match) return false;
    if (match[1] === tag.slice(2)) matched = true;
    position = member.lastIndex;
    skipBlanks();
    if (position < header.length && header[position++] !== ",") return false;
  }
  return matched;
}
