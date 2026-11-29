import { URL } from "node:url";
import { LAN_HTTPS_BACKEND_PORT } from "../../packages/server-setup-core/src/index.mjs";
const internalPorts = [3100, 3101, 3102, 3103, 3104, 3105, 3110];
const httpsPort = (ingress) =>
  Number(new URL(ingress.publicOrigin).port || 443);
function address(value) {
  if (!value.includes(":")) return value;
  const ip = new URL(`http://[${value.split("%")[0]}]/`).hostname.slice(1, -1);
  // Linux can report IPv4 listeners as IPv4-mapped IPv6 addresses.
  const mapped = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(ip);
  if (!mapped) return ip;
  const high = Number.parseInt(mapped[1], 16),
    low = Number.parseInt(mapped[2], 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

export function ingressListenerChanged(before, after) {
  return (
    address(before.listenAddress) !== address(after.listenAddress) ||
    httpsPort(before) !== httpsPort(after) ||
    before.tlsProvider !== after.tlsProvider
  );
}

function overlaps(listener, requested) {
  const local = listener.address;
  if (local === requested || local === "*") return true;
  const ipv6 = local.includes(":");
  if (ipv6 === requested.includes(":")) {
    const wildcard = ipv6 ? "::" : "0.0.0.0";
    return local === wildcard || requested === wildcard;
  }
  // Nginx's IPv6 wildcard is IPv6-only by default. Existing sockets can
  // override bindv6only, so use the per-socket flag from ss -e.
  return local === "::" && !listener.ipv6Only;
}

/** Parse numeric `ss -H -ltn[e]` output; never trust forwarding headers,
 * process names or browser-supplied socket inventories. No state changes.
 */
export function assertServerSetupSockets(output, ingress, options = {}) {
  if (typeof output !== "string" || Buffer.byteLength(output) > 256 * 1024)
    throw new Error("Cannot verify application socket exposure");
  const listeners = output.trim()
    ? output
        .trim()
        .split("\n")
        .filter((line) => line.trim())
        .map((line) => {
          const fields = line.trim().split(/\s+/);
          const endpoint = /^(.*):([0-9]{1,5})$/.exec(fields[3] ?? "");
          if (
            fields.length < 5 ||
            fields[0] !== "LISTEN" ||
            !endpoint ||
            Number(endpoint[2]) > 65535
          )
            throw new Error("Cannot verify application socket exposure");
          const details = fields.slice(5);
          return {
            address: address(endpoint[1].replace(/^\[|\]$/g, "")),
            port: Number(endpoint[2]),
            cgroup: details.find((field) => field.startsWith("cgroup:")),
            ipv6Only: details.includes("v6only:1"),
          };
        })
    : [];
  for (const listener of listeners.filter((entry) =>
    internalPorts.includes(entry.port),
  )) {
    if (
      options.fresh ||
      !(listener.address === "127.0.0.1" || listener.address === "::1")
    )
      throw new Error(
        "Internal application port is occupied or publicly exposed",
      );
  }
  if (options.requireInternal) {
    const required = internalPorts.filter(
      (port) => port !== 3105 || ingress.mode === "standalone",
    );
    if (
      required.some((port) => !listeners.some((entry) => entry.port === port))
    )
      throw new Error("Internal application listener is unavailable");
  }
  if (ingress.tlsProvider === "automatic") {
    const backend = listeners.filter(
      (entry) => entry.port === LAN_HTTPS_BACKEND_PORT,
    );
    const policy = options.lanBackend;
    if (
      backend.some(
        (entry) =>
          options.fresh ||
          entry.address !== "127.0.0.1" ||
          (policy &&
            (!policy.managedCgroup ||
              entry.cgroup !== `cgroup:${policy.managedCgroup}`)),
      )
    )
      throw new Error(
        `LAN HTTPS loopback backend port ${LAN_HTTPS_BACKEND_PORT} is occupied or publicly exposed`,
      );
    if (options.requireInternal && !policy?.allowMissing && !backend.length)
      throw new Error("LAN HTTPS loopback backend listener is unavailable");
  }
  if (options.checkIngressPort && ingress.mode === "standalone") {
    const port = httpsPort(ingress);
    const requested = address(ingress.listenAddress);
    // Only exempt sockets actually held by the managed service that will stop.
    const managedGroup = options.stoppingIngressCgroup;
    if (
      listeners.some(
        (entry) =>
          entry.port === port &&
          overlaps(entry, requested) &&
          !(managedGroup && entry.cgroup === `cgroup:${managedGroup}`),
      )
    )
      throw new Error("Requested HTTPS listener is already occupied");
  }
}
