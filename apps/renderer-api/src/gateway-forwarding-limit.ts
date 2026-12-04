import { isIP } from "node:net";

const requestIntervalMs = 500; // 120 requests per minute
const burst = 20;
const idleMs = (burst + 1) * requestIntervalMs;
const maximumClients = 65_536;

function normalizeAddress(address: string): string | undefined {
  switch (isIP(address)) {
    case 4:
      return address;
    case 6: {
      // Fold equivalent IPv6 strings and IPv4-mapped addresses into one key.
      const host = new URL(`http://[${address.split("%", 1)[0]}]`).hostname;
      const [, highBits, lowBits] =
        /^\[::ffff:([0-9a-f]+):([0-9a-f]+)\]$/.exec(host) ?? [];
      if (!highBits || !lowBits) return host;
      const high = Number.parseInt(highBits, 16);
      const low = Number.parseInt(lowBits, 16);
      return [high >>> 8, high & 255, low >>> 8, low & 255].join(".");
    }
    default:
      return undefined;
  }
}

export function forwardingClientAddress(
  peerAddress: string | undefined,
  forwardedAddress: string | undefined,
): string {
  const peer = normalizeAddress(peerAddress ?? "");
  // Standalone trusts this header from a loopback proxy that overwrites it.
  if (peer?.startsWith("127.") || peer === "[::1]") {
    const forwarded = normalizeAddress(forwardedAddress ?? "");
    if (forwarded) return forwarded;
  }
  return peer ?? "unavailable";
}

export function createGatewayForwardingLimit(now = () => performance.now()) {
  const clients = new Map<string, { next: number; acceptedAt: number }>();
  return (address: string): boolean => {
    const time = now();
    // Insertion order follows accepted requests. Expire balances at full refill.
    for (const [key, { acceptedAt }] of clients) {
      if (acceptedAt + idleMs > time) break;
      clients.delete(key);
    }
    const previous = clients.get(address);
    if (!previous && clients.size >= maximumClients) return false;
    const next = Math.max(time, previous?.next ?? time);
    if (next > time + burst * requestIntervalMs) return false;
    clients.delete(address);
    clients.set(address, { next: next + requestIntervalMs, acceptedAt: time });
    return true;
  };
}
