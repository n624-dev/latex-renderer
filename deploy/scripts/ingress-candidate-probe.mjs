import { randomUUID } from "node:crypto";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { checkServerIdentity } from "node:tls";
import { URL } from "node:url";
import {
  movedGatewayOperations,
  standaloneProbeAuthorization,
} from "../../packages/shared/src/standalone-probe.mjs";
import { planIngressCandidate } from "../../packages/server-setup-core/src/ingress-nginx.mjs";
import { validateServerIngressReview } from "../../packages/server-setup-core/src/ingress-review.mjs";
import {
  gatewayIngressPaths,
  publicHealthPaths,
} from "../../packages/server-setup-core/src/public-routing.mjs";
import { withIngressCandidate } from "./ingress-candidate-host.mjs";
import {
  boundedIngressRequest,
  ingressTlsClientOptions,
  ingressTlsHost,
  verifyIngressInterface,
} from "./ingress-transport.mjs";
import {
  expectDirectGateway,
  expectResponse,
} from "./ingress-route-evidence.mjs";

export { expectDirectGateway, expectResponse };

const peerHeader = "X-Latex-Renderer-Lan-Peer";
const health = publicHealthPaths.api;

// One unauthenticated operation per exact or prefix location. Do not spend
// the full probe burst testing every verb on a shared location.
const operations = [
  ...movedGatewayOperations,
  ["POST", "/api/v1/render-tickets"],
  ["GET", "/api/v1/source-tickets"],
  ["GET", "/api/v1/job-tickets/list"],
  ["GET", "/api/v1/projects"],
  ["GET", "/api/v1/projects/project_" + "0".repeat(32)],
];

function exchange(
  target,
  origin,
  automatic,
  localAddress,
  method,
  path,
  headers,
) {
  const { host, port, signal } = target;
  signal.throwIfAborted();
  const identity = ingressTlsHost(origin);
  const options = {
    hostname: host,
    port,
    localAddress,
    method,
    path,
    headers: { Host: origin.host, Connection: "close", ...headers },
    agent: false,
    maxHeaderSize: 16384,
    signal: globalThis.AbortSignal.any([
      signal,
      globalThis.AbortSignal.timeout(3000),
    ]),
    ...(automatic
      ? {}
      : {
          ...ingressTlsClientOptions,
          // Never derive SNI or the verification name from the negative Host test.
          servername: identity.servername ?? "",
          checkServerIdentity: (_, cert) =>
            checkServerIdentity(identity.host, cert),
        }),
  };
  return boundedIngressRequest(
    automatic ? http : https,
    options,
    "Candidate request failed",
  );
}

function spoof(address) {
  return {
    "X-Forwarded-For": address,
    "X-Real-IP": address,
    "X-Latex-Renderer-Client-IP": address,
    Forwarded: `for="${address.includes(":") ? "[" + address + "]" : address}"`,
  };
}

function expectNginxLimit(response) {
  expectResponse(response, 429);
  const { headers, body } = response;
  const server = headers.server;
  const type = headers["content-type"];
  if (
    headers["x-request-id"] ||
    headers["retry-after"] ||
    server?.length !== 1 ||
    !/^nginx(?:\/[^\s]+)?(?: \([^)]*\))?$/.test(server[0]) ||
    type?.length !== 1 ||
    type[0] !== "text/html" ||
    !body.includes("<title>429 Too Many Requests</title>") ||
    !body.includes("<h1>429 Too Many Requests</h1>")
  )
    throw new Error("Expected Nginx diagnostic limit");
}

/** Only call inside the ownership-checked candidate window. */
export async function probeIngressCandidate(
  input,
  { host, port, signal, assertOwned },
) {
  const review = validateServerIngressReview(input);
  const plan = planIngressCandidate(review, port);
  if (host !== plan.host) throw new Error("Candidate loopback mismatch");
  signal.throwIfAborted();
  const origin = new URL(review.publicOrigin);
  const automatic = review.tlsProvider === "automatic";
  const customLan = !automatic && review.accessScope === "lan";
  if (customLan) verifyIngressInterface(review);
  const target = { host, port, signal };
  const source = customLan ? review.listenAddress : host;
  const allowed = automatic ? { [peerHeader]: review.listenAddress } : {};
  const send = (path, headers = {}, method = "GET") =>
    exchange(target, origin, automatic, source, method, path, {
      ...allowed,
      ...headers,
    });
  const deniedPeer = host === "::1" ? "2001:db8::1" : "192.0.2.1";

  if (review.accessScope === "lan") {
    // An ordinary loopback peer must never pass, even with a claimed LAN IP.
    const forged = spoof(review.listenAddress);
    for (const headers of [
      {},
      forged,
      {
        ...forged,
        [peerHeader]: automatic ? deniedPeer : review.listenAddress,
      },
    ])
      expectResponse(
        await exchange(target, origin, automatic, host, "GET", health, headers),
        403,
      );
  }

  const positive = await send(health, {
    ...spoof(deniedPeer),
    ...(!automatic ? { [peerHeader]: deniedPeer } : {}),
  });
  expectResponse(positive, 200);
  if (positive.body !== JSON.stringify({ status: "ok" }))
    throw new Error("Candidate health failed");

  const wrong =
    origin.hostname === "wrong.invalid" ? "other.invalid" : "wrong.invalid";
  expectResponse(await send(health, { Host: wrong }), 421);
  for (const name of ["operation", "revoke", "download"])
    expectResponse(await send("/mcp/relay/local-" + name), 404);

  async function gateway(method, path, diagnostic, allowLimit = false) {
    const requestId = randomUUID();
    const response = await send(
      path,
      {
        ...(diagnostic ? { Authorization: standaloneProbeAuthorization } : {}),
        "X-Request-Id": requestId,
      },
      method,
    );
    if (allowLimit && response.status === 429) {
      expectNginxLimit(response);
      return "limited";
    }
    await expectDirectGateway(response, method, path, requestId);
    return "direct";
  }

  const started = globalThis.performance.now();
  let accepted = 0;
  // A reply is the latest possible time its request was admitted. Track
  // when even that conservative estimate of the bucket would drain.
  let drainedBy = started;
  function admitted() {
    const now = globalThis.performance.now();
    drainedBy = Math.max(drainedBy, now) + 500;
    accepted++;
    if (accepted > 21 + Math.floor((now - started + 1) / 500))
      throw new Error("Missing candidate diagnostic limit");
  }
  for (const route of gatewayIngressPaths) {
    if (route === health) continue;
    const operation = operations.find(([, path]) =>
      route.endsWith("*")
        ? path.startsWith(route.slice(0, -1))
        : path === route,
    );
    if (!operation) throw new Error("Missing candidate Gateway operation");
    await gateway(operation[0], operation[1], true);
    admitted();
  }

  // burst=20 admits 21 initially. At 120r/m one more fits every 500 ms.
  // Even a completely refilled zone admits at most 27 in this extra window.
  target.signal = globalThis.AbortSignal.any([
    signal,
    globalThis.AbortSignal.timeout(3000),
  ]);
  const path = "/api/v1/environment";
  for (let attempt = 0; attempt < 28; attempt++) {
    assertOwned();
    const before = globalThis.performance.now();
    if ((await gateway("GET", path, true, true)) === "limited") {
      if (accepted < 21 || drainedBy - before < 20 * 500 - 1)
        throw new Error("Premature candidate rate limit");
      // A shared bucket could refill once just after the denial. Require
      // two independent, credential-free Gateway replies in less than 500 ms.
      for (let i = 0; i < 2; i++) {
        assertOwned();
        await gateway("GET", path, false);
        if (globalThis.performance.now() - before >= 500)
          throw new Error("Ambiguous candidate quota separation");
      }
      target.signal.throwIfAborted();
      return;
    }
    admitted();
  }
  throw new Error("Missing candidate diagnostic limit");
}

export function checkIngressCandidate(input, signal) {
  const review = validateServerIngressReview(input);
  return withIngressCandidate(
    review,
    (target) => probeIngressCandidate(review, target),
    signal,
  );
}
