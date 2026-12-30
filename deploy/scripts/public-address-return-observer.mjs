import fs from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { connect as tlsConnect } from "node:tls";
import { isDeepStrictEqual } from "node:util";
import { parseCertificateChain } from "../../packages/server-setup-core/src/ingress-tls.mjs";
import { standaloneTemplateVersion } from "../../packages/server-setup-core/src/public-routing-nginx.mjs";
import { importServerSetupReview } from "../../packages/server-setup-core/src/runtime-review.mjs";
import { remoteMcpChallenge } from "./check-remote-mcp.mjs";
import {
  checkMasterSignals,
  legacyFileIdentity,
} from "./ingress-legacy-reload.mjs";
import {
  requestServingHttps,
  servingPeerFingerprint,
  verifyServingRoutes,
} from "./ingress-serving-routes.mjs";
import { serving } from "./ingress-worker-evidence.mjs";
import { installationSnapshotDigest } from "./server-install-transaction.mjs";
import { setupIngressUnit } from "./server-setup-units.mjs";

const group = "/system.slice/" + setupIngressUnit;
const cgroup = "/sys/fs/cgroup" + group;
const system = {
  proc: fs,
  interfaces: networkInterfaces,
  connect,
  tlsConnect,
  request,
};
const reads = new Set([
  "/auth/config",
  "/admin/api/v1/me",
  "/admin/v1/me",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
  "/health/rendering",
]);

function requireProof(ok) {
  if (!ok) throw new Error("Unverified installation destination");
}

// The fixed service cgroup is independent of the service-writable PID file.
// Installation starts a fresh unit. Never select between overlapping workers.
function members(proc) {
  const info = proc.lstatSync(cgroup, { bigint: true });
  requireProof(
    info.isDirectory() &&
      info.uid === 0n &&
      !(info.mode & 0o022n) &&
      info.ino > 0n,
  );
  const text = proc.readFileSync(cgroup + "/cgroup.procs", "utf8");
  requireProof(/^[1-9]\d{0,9}\n[1-9]\d{0,9}\n$/.test(text));
  const ids = text
    .trim()
    .split("\n")
    .map(Number)
    .sort((a, b) => a - b);
  requireProof(ids[0] > 1 && ids[0] !== ids[1]);
  for (const pid of ids)
    requireProof(
      proc.readFileSync("/proc/" + pid + "/cgroup", "utf8") ===
        "0::" + group + "\n",
    );
  return { ids, invocation: [info.dev, info.ino].join(":") };
}

function generation(proc, account, ingress, setup, mark, phase) {
  const step = (name) => mark?.(phase + "-" + name);
  step("members");
  const current = members(proc);
  const { ids, invocation } = current;
  step("master");
  const masters = ids.filter((pid) => {
    const stat = proc.readFileSync("/proc/" + pid + "/stat", "utf8");
    return ["R", "S"].some((state) =>
      stat.startsWith(pid + " (nginx) " + state + " 1 "),
    );
  });
  requireProof(masters.length === 1);
  const [pid] = masters;
  checkMasterSignals(proc, pid, false);
  step("listener");
  const config = setup.slot("nginx");
  const workers = serving(
    proc,
    {
      evidence: { ingress, rendererGid: account.gid, config },
      identity: { pid, invocation },
      account,
    },
    false,
  );
  requireProof(workers.length === 1 && ids.includes(workers[0].worker));
  step("binary");
  const binary = proc.statSync("/usr/sbin/nginx", { bigint: true });
  requireProof(binary.isFile() && binary.uid === 0n && !(binary.mode & 0o022n));
  for (const id of ids) {
    const exe = proc.statSync("/proc/" + id + "/exe", { bigint: true });
    requireProof(exe.dev === binary.dev && exe.ino === binary.ino);
  }
  step("files");
  const files = ["nginx", "certificate", "privateKey"].map((name) =>
    legacyFileIdentity(proc, pid, setup.slot(name).path),
  );
  step("stable");
  requireProof(isDeepStrictEqual(current, members(proc)));
  checkMasterSignals(proc, pid, false);
  return {
    worker: workers[0].worker,
    uid: account.uid,
    generationSha256: installationSnapshotDigest({
      process: workers[0],
      binary: [binary.dev, binary.ino, binary.ctimeNs].join(":"),
      files,
    }),
  };
}

// Reconstruct only the fixed anonymous probes. Never forward a caller's
// headers, credentials, agent, socket, URL authority or arbitrary body.
function probe(origin, url, options) {
  const { signal, redirect, credentials, cache, ...input } = options;
  requireProof(
    redirect === "manual" && credentials === "omit" && cache === "no-store",
  );
  signal.throwIfAborted();
  requireProof(typeof url === "string");
  const path = url.slice(origin.length);
  requireProof(url === origin + path);
  if (path === "/mcp") {
    const challenge = remoteMcpChallenge();
    requireProof(isDeepStrictEqual(input, challenge));
    return { path, headers: challenge.headers, body: challenge.body };
  }
  requireProof(reads.has(path) && isDeepStrictEqual(input, {}));
  return { path };
}

function response(url, { status, headers, body }) {
  const fields = new globalThis.Headers();
  for (const [name, values] of Object.entries(headers)) {
    // Admin and Remote MCP set HSTS via secureHeaders. Managed Nginx
    // appends its own policy. Pin both layers in wire order, including
    // on the private owner probe. Passive health has no upstream policy.
    const layered =
      name === "strict-transport-security" &&
      !url.endsWith("/health/rendering") &&
      isDeepStrictEqual(values, [
        "max-age=15552000; includeSubDomains",
        "max-age=63072000",
      ]);
    requireProof(!fields.has(name) && (values.length === 1 || layered));
    for (const value of values) fields.append(name, value);
  }
  for (const name of [
    "location",
    "set-cookie",
    "mcp-session-id",
    "content-encoding",
  ])
    requireProof(!fields.has(name));
  requireProof(
    [200, 401].includes(status) &&
      fields.get("content-type")?.split(";", 1)[0] === "application/json",
  );
  // No redirects or URL resolution take place on this one checked socket.
  const text = new globalThis.TextDecoder("utf-8", { fatal: true }).decode(
    body,
  );
  return Object.defineProperty(
    new globalThis.Response(text, { status, headers: fields }),
    "url",
    { value: url },
  );
}

// Require the same process visibility and managed route proof before
// stopping the old worker. A replacement during review invalidates the plan.
export async function baselineWorker(
  setup,
  account,
  files,
  signal,
  io = system,
) {
  const { ingress } = importServerSetupReview(files.environment).deployment;
  requireProof(
    ingress.mode === "standalone" && ingress.tlsProvider === "custom",
  );
  const [leaf] = parseCertificateChain(files.certificate);
  const sample = () => generation(io.proc, account, ingress, setup);
  const old = sample();
  const result = await verifyServingRoutes(
    ingress,
    standaloneTemplateVersion,
    {
      ...io,
      routeWorker() {
        requireProof(isDeepStrictEqual(old, sample()));
        return old;
      },
      request(options) {
        requireProof(
          options.createConnection().getPeerX509Certificate()
            ?.fingerprint256 === leaf.fingerprint256,
        );
        return io.request(options);
      },
    },
    signal,
  );
  requireProof(
    result.routesVerified &&
      result.templateVerified &&
      result.generationSha256 === old.generationSha256,
  );
  return old.generationSha256;
}

// Bound only by the trusted ingress adapter. Each foreground attempt opens
// a private scope with a new worker pin, including after a committed retry.
/** @param {object} [io] */
export function installationDestinationObserver(
  setup,
  assertLock,
  { uid, gid },
  attest,
  io = system,
) {
  requireProof(
    typeof attest === "function" && typeof assertLock === "function",
  );
  const account = { uid, gid };
  return Object.freeze({
    attest,
    open(journal, stage = undefined) {
      const bytes = JSON.stringify(journal);
      const { kind, after, phase, publicAddressReturn, units } =
        JSON.parse(bytes);
      requireProof(kind === "ingress" && publicAddressReturn);
      stage?.("routes-phase");
      requireProof(["owner-ready", "committed"].includes(phase));
      stage?.("routes-unit");
      requireProof(units.includes(setupIngressUnit));
      stage?.("routes-profile");
      const { ingress } = importServerSetupReview(after.environment).deployment;
      requireProof(
        ingress.mode === "standalone" && ingress.tlsProvider === "custom",
      );
      const origin = ingress.publicOrigin;
      stage?.("routes-chain");
      const [leaf] = parseCertificateChain(after.certificate);
      const sample = (mark, phase) =>
        generation(io.proc, account, ingress, setup, mark, phase);
      let pinned;
      const transport = {
        proc: io.proc,
        interfaces: io.interfaces,
        connect: io.connect,
        tlsConnect: io.tlsConnect,
        async routeWorker(review, version, mark = undefined) {
          mark?.("routes-version");
          requireProof(version === standaloneTemplateVersion);
          mark?.("routes-review");
          requireProof(isDeepStrictEqual(review, ingress));
          mark?.("routes-lock");
          await assertLock(setup);
          const current = sample(mark, "routes-sample");
          mark?.("routes-pin");
          requireProof(!pinned || isDeepStrictEqual(pinned, current));
          mark?.("routes-journal-read");
          const stored = await setup.journal();
          mark?.("routes-journal-match");
          requireProof(JSON.stringify(stored) === bytes);
          mark?.("routes-snapshot-read");
          const files = await setup.snapshotFiles(after);
          mark?.("routes-snapshot-match");
          requireProof(isDeepStrictEqual(files, after));
          mark?.("routes-relock");
          await assertLock(setup);
          const latest = sample(mark, "routes-resample");
          mark?.("routes-stability");
          requireProof(isDeepStrictEqual(current, latest));
          pinned ??= Object.freeze(current);
          return pinned;
        },
        request(options, mark = undefined) {
          mark?.("authorized");
          const socket = options.createConnection();
          requireProof(socket.authorized === true);
          mark?.("peer-read");
          const fingerprint = servingPeerFingerprint(options);
          mark?.("peer-match");
          requireProof(fingerprint === leaf.fingerprint256);
          mark?.("send");
          return io.request(options);
        },
      };
      return {
        serving(selected) {
          requireProof(selected === origin);
          return transport;
        },
        // One private correlation value for the process reached through
        // this pinned worker. The HTTP response never carries evidence.
        async ownerProbe(nonce, signal) {
          requireProof(
            pinned && typeof nonce === "string" && /^[a-f0-9]{64}$/.test(nonce),
          );
          const path = "/auth/config";
          const result = await requestServingHttps(ingress, transport, signal, {
            path,
            headers: { "X-Latex-Renderer-Hostname-Probe": nonce },
          });
          const config = response(origin + path, result);
          requireProof(
            config.status === 200 &&
              config.headers.get("x-renderer-access") === "open" &&
              (await config.json()).publicOrigin === origin,
          );
          return leaf.fingerprint256;
        },
        async request(url, options) {
          requireProof(pinned);
          const target = probe(origin, url, options);
          const result = await requestServingHttps(
            ingress,
            transport,
            options.signal,
            target,
          );
          return response(url, result);
        },
      };
    },
  });
}
