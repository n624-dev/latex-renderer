import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import type { RequestOptions } from "node:https";
import { BlockList, isIP, type Socket } from "node:net";
import { addAbortSignal } from "node:stream";
import { checkServerIdentity, connect, type ConnectionOptions } from "node:tls";

const specialUse = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.31.196.0", 24],
  ["192.52.193.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  specialUse.addSubnet(network, prefix);

const globalUnicastV6 = new BlockList();
globalUnicastV6.addSubnet("2000::", 3, "ipv6");
specialUse.addSubnet("2001::", 23, "ipv6");
specialUse.addSubnet("2001:db8::", 32, "ipv6");
specialUse.addSubnet("2002::", 16, "ipv6");
specialUse.addSubnet("2620:4f:8000::", 48, "ipv6");
specialUse.addSubnet("3fff::", 20, "ipv6");

type PinnedDestination = Pick<
  RequestOptions,
  | "hostname"
  | "family"
  | "port"
  | "servername"
  | "path"
  | "agent"
  | "createConnection"
  | "checkServerIdentity"
  | "rejectUnauthorized"
>;

// With createConnection, the request hostname still names the first IP even
// when HTTPS receives the other socket. Keep the dialed IP with each socket.
const socketPins = new WeakMap<Socket, LookupAddress>();

export function matchesPinnedHttpsPeer(
  endpoint: PinnedDestination,
  socket: Socket,
): boolean {
  const pin = endpoint.createConnection
    ? socketPins.get(socket)
    : { address: endpoint.hostname, family: endpoint.family };
  const peer = socket.remoteAddress;
  if (!pin?.address || !peer || isIP(peer) !== pin.family) return false;
  const family = pin.family === 6 ? "ipv6" : "ipv4";
  const pinned = new BlockList();
  pinned.addAddress(pin.address, family);
  return pinned.check(peer, family);
}

function isPublicAddress({ address, family }: LookupAddress): boolean {
  return (
    isIP(address) === family &&
    !address.includes("%") &&
    (family === 4
      ? !specialUse.check(address)
      : family === 6 &&
        globalUnicastV6.check(address, "ipv6") &&
        !specialUse.check(address, "ipv6"))
  );
}

// Only network failures during the handshake qualify. A refusal, certificate
// failure or other TLS error is final.
const unreachable = new Set([
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ENETDOWN",
  "EHOSTDOWN",
  "EADDRNOTAVAIL",
  "EAFNOSUPPORT",
  "ECONNRESET",
  "ETIMEDOUT",
]);

/** Keep HTTP off the first socket until TLS succeeds. Even a POST is sent once. */
function connectEitherFamily(
  first: LookupAddress,
  other: LookupAddress,
  tls: ConnectionOptions,
  signal: AbortSignal,
  firstAttemptMs: number,
): NonNullable<RequestOptions["createConnection"]> {
  function open({ address, family }: LookupAddress) {
    signal.throwIfAborted();
    if (!isPublicAddress({ address, family }))
      throw new Error("Untrusted HTTPS address");
    const options = { ...tls, host: address, family };
    const socket = connect(options);
    socketPins.set(socket, { address, family });
    return socket;
  }

  return (_options, ready) => {
    // The request cannot cancel a socket it hasn't received yet.
    const socket = addAbortSignal(signal, open(first));
    const timer = setTimeout(() => {
      socket.destroy(
        Object.assign(new Error("HTTPS connection timed out"), {
          code: "ETIMEDOUT",
        }),
      );
    }, firstAttemptMs);
    function connected() {
      clearTimeout(timer);
      socket.off("error", failed);
      ready(null, socket);
    }
    function failed(error: NodeJS.ErrnoException) {
      clearTimeout(timer);
      socket.off("secureConnect", connected);
      socket.destroy();
      if (signal.aborted || !unreachable.has(error.code ?? "")) {
        ready(error, socket);
        return;
      }
      // Give HTTP the last socket directly, just like a single-address hop.
      let last;
      try {
        last = open(other);
      } catch {
        ready(error, socket);
        return;
      }
      ready(null, last);
    }
    socket.once("error", failed);
    socket.once("secureConnect", connected);
    return undefined;
  };
}

/** Check the trusted origin and resolve public addresses for a single HTTPS hop. */
export async function pinPublicHttps(
  url: URL,
  trustedOrigin: string,
  signal: AbortSignal,
  onPendingLookup?: (pending: Promise<LookupAddress[]>) => void,
  resolve: (
    hostname: string,
    signal: AbortSignal,
  ) => Promise<LookupAddress[]> = (name) => lookup(name, { all: true }),
  timeoutMs?: number,
): Promise<PinnedDestination | null> {
  return pinHttps(
    url,
    trustedOrigin,
    signal,
    onPendingLookup,
    resolve,
    "",
    timeoutMs,
  );
}

/** Only a host owner's exact DNS name may opt out of public routing. */
export function pinConfiguredHttps(
  url: URL,
  privateHost: string,
  signal: AbortSignal,
) {
  return pinHttps(
    url,
    url.origin,
    signal,
    undefined,
    (name) => lookup(name, { all: true }),
    privateHost,
  );
}
async function pinHttps(
  url: URL,
  trustedOrigin: string,
  signal: AbortSignal,
  onPendingLookup: ((pending: Promise<LookupAddress[]>) => void) | undefined,
  resolve: (hostname: string, signal: AbortSignal) => Promise<LookupAddress[]>,
  privateHost: string,
  timeoutMs?: number,
): Promise<PinnedDestination | null> {
  if (
    url.origin !== trustedOrigin ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    isIP(url.hostname.replace(/^\[|\]$/g, ""))
  )
    return null;

  const { hostname, port, pathname, search } = url;
  const started = performance.now();
  const addresses = await new Promise<LookupAddress[]>((done, reject) => {
    signal.throwIfAborted();
    const pending = resolve(hostname, signal);
    const stop = () => {
      // The operating system's resolver continues after the caller stops.
      onPendingLookup?.(pending);
      reject(new Error("HTTPS DNS lookup aborted", { cause: signal.reason }));
    };
    signal.addEventListener("abort", stop, { once: true });
    void pending
      .then(done, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
  signal.throwIfAborted();
  const address = addresses.find((entry) =>
    hostname === privateHost
      ? isIP(entry.address) === entry.family && !entry.address.includes("%")
      : isPublicAddress(entry),
  );
  if (!address) return null;
  const other = addresses.find(
    (entry) => entry.family !== address.family && isPublicAddress(entry),
  );

  const tls = {
    servername: hostname,
    rejectUnauthorized: true,
    checkServerIdentity: (_name, certificate) =>
      checkServerIdentity(hostname, certificate),
  } satisfies ConnectionOptions;
  const endpoint = {
    ...tls,
    hostname: address.address,
    family: address.family,
    port: port || 443,
    path: pathname + search,
  };
  if (!other || hostname === privateHost) return { ...endpoint, agent: false };

  // Reserve half of the remaining read for the other family. Callers with
  // only a signal still bound the entire operation, including both sockets.
  const firstAttemptMs =
    timeoutMs === undefined
      ? 5_000
      : Math.max(1, (timeoutMs - (performance.now() - started)) / 2);
  // Setting agent: false would create a new Agent and bypass createConnection.
  return {
    ...endpoint,
    createConnection: connectEitherFamily(
      address,
      other,
      { ...tls, port: Number(endpoint.port) },
      signal,
      firstAttemptMs,
    ),
  };
}
