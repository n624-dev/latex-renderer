import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  ingressProbeAddress,
  ingressTemplateChallenge,
  LAN_HTTPS_BACKEND_PORT,
} from "../../packages/server-setup-core/src/ingress-nginx.mjs";
import { validateServerIngressReview } from "../../packages/server-setup-core/src/ingress-review.mjs";
import { publicHealthPaths } from "../../packages/server-setup-core/src/public-routing.mjs";
import { standaloneTemplateVersion } from "../../packages/server-setup-core/src/public-routing-nginx.mjs";
import { ownedSocket } from "./ingress-socket-evidence.mjs";
import {
  expectDirectGateway,
  expectResponse,
} from "./ingress-route-evidence.mjs";
import {
  boundedIngressRequest,
  ingressTlsClientOptions,
  ingressTlsHost,
  verifyIngressInterface,
} from "./ingress-transport.mjs";

const routes = new Map([
  ["1.7.2", "/api/v1/projects"],
  ["1.8.0", "/api/v1/environment"],
  ["1.10.1", "/api/v1/environment"],
  ["1.11.0-rc.2", "/api/v1/fonts"],
  [standaloneTemplateVersion, "/api/v1/fonts"],
]);

function requireProof(value) {
  if (!value) throw new Error("Unverified serving route");
}

// Only the synchronous send on the accepted TLS socket can share a leaf.
// Neither the HTTP options nor a caller can supply the observed fingerprint.
const sending = new WeakMap();

export function servingPeerFingerprint(options) {
  const entry = sending.get(options);
  requireProof(
    entry &&
      options.createConnection === entry.connect &&
      options.createConnection() === entry.socket &&
      entry.socket.authorized === true &&
      !entry.socket.destroyed,
  );
  if (!Object.hasOwn(entry, "fingerprint"))
    entry.fingerprint = entry.socket.getPeerX509Certificate()?.fingerprint256;
  return entry.fingerprint;
}

// Inject the locked host's routeWorker, procfs and transport. Each HTTP
// request uses the exact socket checked below, with no Agent or retry.
/** @param {AbortSignal} [cancellation] */
export async function verifyServingRoutes(input, version, io, cancellation) {
  return probeServing(input, version, io, cancellation);
}

// Installation probes use the same fresh, accepted socket as route checks.
// Only the installation adapter supplies the fixed paths and MCP request.
export async function requestServingHttps(input, io, signal, request) {
  requireProof(
    input.mode === "standalone" && input.tlsProvider === "custom" && signal,
  );
  return probeServing(input, standaloneTemplateVersion, io, signal, request);
}

async function probeServing(input, version, io, cancellation, request) {
  // Only fixed labels reach the disposable hostname rehearsal marker.
  const stage = io.routeStage;
  stage?.("routes-input");
  const review = validateServerIngressReview(input);
  const path = routes.get(version);
  requireProof(review.mode === "standalone" && path);
  const origin = new URL(review.publicOrigin);
  const automatic = review.tlsProvider === "automatic";
  const address = review.listenAddress;
  const host = automatic ? "127.0.0.1" : ingressProbeAddress(address);
  const port = automatic ? LAN_HTTPS_BACKEND_PORT : Number(origin.port || 443);
  const endpoint = { host, port };
  requireProof(port > 0);
  const budget = 12000;
  const until = globalThis.performance.now() + budget;
  const signal = globalThis.AbortSignal.any([
    globalThis.AbortSignal.timeout(budget),
    ...(cancellation ? [cancellation] : []),
  ]);
  const pause = io.pause ?? delay;
  const wait = () => pause(25, undefined, { signal });
  // Synchronous procfs and unit checks can delay timer delivery.
  const expired = () =>
    stage?.(cancellation?.aborted ? "routes-cancelled" : "routes-deadline");
  function checkDeadline() {
    if (signal.aborted) expired();
    signal.throwIfAborted();
    const live = globalThis.performance.now() < until;
    if (!live) expired();
    requireProof(live);
  }
  const inspect = async (resume) => {
    checkDeadline();
    const current = await io.routeWorker(review, version);
    stage?.(resume);
    checkDeadline();
    return current;
  };

  async function verify() {
    let current;
    stage?.("routes-worker");
    while ((current = await inspect("routes-worker")) === null) await wait();
    const worker = { ...current };
    requireProof(
      Number.isSafeInteger(worker.worker) &&
        worker.worker > 1 &&
        Number.isSafeInteger(worker.uid) &&
        worker.uid > 0 &&
        typeof worker.generationSha256 === "string" &&
        /^[a-f0-9]{64}$/.test(worker.generationSha256),
    );

    async function get(name, target, headers = {}, body = undefined) {
      stage?.(name + "-interface");
      const interfaces = io.interfaces();
      requireProof(interfaces);
      verifyIngressInterface({ ...review, listenAddress: host }, interfaces);
      checkDeadline();
      stage?.(name + "-connect");
      const socket = io.connect({ host, localAddress: host, port, signal });
      socket.on("error", () => socket.destroy());
      let secure;
      const close = () => {
        secure?.destroy();
        socket.destroy();
      };
      signal.addEventListener("abort", close, { once: true });
      try {
        await once(socket, "connect", { signal });
        const peer = socket.localPort;
        function accepted(connection = socket) {
          checkDeadline();
          requireProof(
            !connection.destroyed &&
              connection.localAddress === host &&
              connection.remoteAddress === host &&
              connection.remotePort === port &&
              Number.isInteger(peer) &&
              peer > 0 &&
              peer <= 65535 &&
              connection.localPort === peer,
          );
          return ownedSocket(
            io.proc,
            endpoint,
            worker.uid,
            worker.worker,
            peer,
          );
        }
        stage?.(name + "-socket");
        let inode;
        while (!(inode = accepted())) await wait();
        requireProof(
          isDeepStrictEqual(worker, await inspect(name + "-socket")) &&
            accepted() === inode,
        );
        if (!automatic) {
          checkDeadline();
          stage?.(name + "-tls");
          secure = io.tlsConnect({
            ...ingressTlsClientOptions,
            ...ingressTlsHost(origin),
            socket,
            signal,
          });
          secure.on("error", () => secure.destroy());
          await once(secure, "secureConnect", { signal });
          requireProof(
            secure.authorized === true &&
              !secure.destroyed &&
              isDeepStrictEqual(worker, await inspect(name + "-tls")) &&
              accepted(secure) === inode,
          );
        }
        checkDeadline();
        stage?.(name + "-request");
        const mark = stage ? (step) => stage(name + "-" + step) : undefined;
        const response = await boundedIngressRequest(
          (options) => {
            if (secure)
              sending.set(options, {
                socket: secure,
                connect: options.createConnection,
              });
            try {
              return mark ? io.request(options, mark) : io.request(options);
            } finally {
              sending.delete(options);
            }
          },
          {
            hostname: host,
            port,
            method: body === undefined ? "GET" : "POST",
            path: target,
            createConnection: () => secure ?? socket,
            headers: {
              Host: origin.host,
              Connection: "close",
              ...(automatic ? { "X-Latex-Renderer-Lan-Peer": address } : {}),
              ...headers,
            },
            maxHeaderSize: 16384,
            signal,
          },
          "Serving route request failed",
          { body, raw: request !== undefined, mark },
        );
        requireProof(
          isDeepStrictEqual(worker, await inspect(name + "-generation")),
        );
        stage?.(name + "-response");
        checkDeadline();
        return response;
      } finally {
        signal.removeEventListener("abort", close);
        close();
      }
    }

    if (request)
      return get("application", request.path, request.headers, request.body);
    const health = await get("routes-health", publicHealthPaths.api);
    expectResponse(health, 200);
    requireProof(health.body === '{"status":"ok"}');
    const id = randomUUID();
    await expectDirectGateway(
      await get("routes-gateway", path, { "X-Request-Id": id }),
      "GET",
      path,
      id,
    );
    stage?.("routes-challenge");
    const wrong =
      origin.hostname === "wrong.invalid" ? "other.invalid" : "wrong.invalid";
    const proof =
      version === standaloneTemplateVersion
        ? ingressTemplateChallenge(review)
        : null;
    const denial = await get("routes-host", publicHealthPaths.api, {
      Host: wrong,
      ...proof?.headers,
    });
    expectResponse(denial, 421);
    if (proof) {
      stage?.("routes-template");
      requireProof(proof.matches(denial));
    }
    expectResponse(
      await get("routes-relay", "/mcp/relay/local-operation"),
      404,
    );
    checkDeadline();
    return {
      generationSha256: worker.generationSha256,
      routesVerified: true,
      ...(proof ? { templateVerified: true } : {}),
    };
  }

  // Also bound an injected inspection that never settles.
  let abort;
  const deadline = new Promise((_, reject) => {
    abort = () => reject(new Error("Serving route verification interrupted"));
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([verify(), deadline]);
  } catch (error) {
    if (signal.aborted) expired();
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
