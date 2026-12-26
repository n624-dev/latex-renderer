import { isIP } from "node:net";

/**
 * The address the reverse proxy reports for the caller. IPv6 callers are
 * grouped by their /64 network, which is the usual per-subscriber allocation.
 */
export function peerKey(request: Request): string | undefined {
  const peer = request.headers.get("X-Real-IP");
  if (!peer) return undefined;
  const family = isIP(peer);
  if (family === 4) return peer;
  if (family !== 6) return undefined;
  const groups = expandIpv6(peer);
  if (!groups) return undefined;
  // An IPv4-mapped address counts as its IPv4 address.
  if (
    groups.slice(0, 5).every((group) => group === 0) &&
    groups[5] === 0xffff
  ) {
    const high = groups[6] ?? 0,
      low = groups[7] ?? 0;
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":")}::/64`;
}

function expandIpv6(address: string): number[] | undefined {
  const [text = ""] = address.split("%");
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const parse = (part: string): number[] | undefined => {
    if (part === "") return [];
    const groups: number[] = [];
    const pieces = part.split(":");
    for (const [index, piece] of pieces.entries()) {
      if (piece.includes(".")) {
        if (index !== pieces.length - 1 || isIP(piece) !== 4) return undefined;
        const [a = 0, b = 0, c = 0, d = 0] = piece.split(".").map(Number);
        groups.push((a << 8) | b, (c << 8) | d);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(piece)) return undefined;
        groups.push(Number.parseInt(piece, 16));
      }
    }
    return groups;
  };
  const head = parse(halves[0] ?? ""),
    tail = halves.length === 2 ? parse(halves[1] ?? "") : [];
  if (!head || !tail) return undefined;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return undefined;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

/**
 * A fixed one-minute window per caller. Requests without a valid proxy-supplied
 * address are refused, and so are new callers once the table is full.
 */
export function createPeerRateLimiter(options: {
  perMinute: number;
  maxPeers: number;
  clock?: () => number;
}): (request: Request) => boolean {
  const { perMinute, maxPeers, clock = Date.now } = options;
  if (
    !Number.isSafeInteger(perMinute) ||
    perMinute < 1 ||
    !Number.isSafeInteger(maxPeers) ||
    maxPeers < 1
  )
    throw new Error("A positive rate limit is required");
  const used = new Map<string, number>();
  let window = 0;
  return (request) => {
    const peer = peerKey(request);
    if (peer === undefined) return false;
    const minute = Math.floor(clock() / 60_000);
    if (window !== minute) {
      used.clear();
      window = minute;
    }
    const count = used.get(peer);
    if (count === undefined && used.size >= maxPeers) return false;
    if ((count ?? 0) >= perMinute) return false;
    used.set(peer, (count ?? 0) + 1);
    return true;
  };
}
