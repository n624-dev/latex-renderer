import { createHash, randomBytes } from "node:crypto";
import { validateServerIngressReview } from "./ingress-review.mjs";
import { URL } from "node:url";
import { validateLanHttpsProvider } from "./lan-https.mjs";
import {
  renderGatewayRateZones,
  renderPublicLocations,
  zoneSuffix,
} from "./public-routing-nginx.mjs";

export const LAN_HTTPS_BACKEND_PORT = 3180;

export function wrapManagedIngressNginx(server) {
  return wrapIngress(server);
}

function wrapIngress(server, directory = null) {
  const runtime = directory ?? "/run/latex-renderer-ingress";
  const temp = directory ?? "/var/lib/latex-renderer/ingress";
  return `# Managed LaTeX Renderer HTTPS; independent of co-hosted nginx.service.
# systemd sets the same non-root master/worker identity.
worker_processes 1;
pid ${runtime}/nginx.pid;
error_log stderr warn;
events { worker_connections 256; }
http {
access_log off;
include /etc/nginx/mime.types;
client_body_temp_path ${temp}/client;
proxy_temp_path ${temp}/proxy;${
    directory
      ? `
fastcgi_temp_path ${temp}/fastcgi;
uwsgi_temp_path ${temp}/uwsgi;
scgi_temp_path ${temp}/scgi;`
      : ""
  }
${server}
}
`;
}

export const SERVER_INGRESS_TLS_PATHS = Object.freeze({
  certificate: "/etc/latex-renderer/secrets/https-cert.pem",
  privateKey: "/etc/latex-renderer/secrets/https-key.pem",
});

// Only validated values enter this fixed http-context template. No arbitrary
// directives, file paths, upstreams or provider configuration are accepted.
export function renderServerIngressNginx(input) {
  const review = validateServerIngressReview(input);
  if (review.mode !== "standalone" || review.tlsProvider !== "custom")
    throw new Error("Nginx rendering requires standalone/custom ingress");
  return renderIngress(review);
}

// The TLS bridge is the only public listener. The existing route policy runs
// on a fixed loopback-only HTTP backend; it never becomes a public fallback.
export function renderLanHttpsBackendNginx(input, provider) {
  const review = validateServerIngressReview(input);
  const checked = validateLanHttpsProvider(provider);
  if (
    review.mode !== "standalone" ||
    review.accessScope !== "lan" ||
    review.tlsProvider !== "automatic" ||
    review.publicOrigin !== checked.publicOrigin ||
    review.listenAddress !== checked.address
  )
    throw new Error(
      "LAN backend requires matching automatic LAN ingress and provider settings",
    );
  return renderIngress(review);
}

// Only the management recognizer needs the pre-versioned standalone bytes.
export function renderLegacyIngressNginx(input) {
  const review = validateServerIngressReview(input);
  if (review.mode !== "standalone")
    throw new Error("Standalone ingress required");
  return wrapIngress(renderIngress(review, { versioned: false }));
}

// The caller will reserve the port and create an exclusive private directory.
// No caller-supplied path or Nginx text enters the candidate.
export function renderIngressCandidate(input, port) {
  return planIngressCandidate(input, port).nginx;
}

export function planIngressCandidate(input, port) {
  const review = validateServerIngressReview(input);
  if (
    review.mode !== "standalone" ||
    !Number.isInteger(port) ||
    port < 49152 ||
    port > 65535 ||
    port === Number(new URL(review.publicOrigin).port)
  )
    throw new Error(
      "Candidate requires standalone ingress and a distinct high port",
    );
  const directory = `/run/latex-renderer-ingress-candidate-${port}`;
  // A custom LAN probe needs the same family as its reviewed source address.
  const host =
    review.tlsProvider === "custom" &&
    review.accessScope === "lan" &&
    review.listenAddress.includes(":")
      ? "::1"
      : "127.0.0.1";
  const endpoint = `${host === "::1" ? "[::1]" : host}:${port}`;
  return {
    directory,
    host,
    port,
    nginx: wrapIngress(renderIngress(review, { endpoint }), directory),
  };
}

export function ingressProbeAddress(address) {
  const numeric = address.includes(":")
    ? new URL("http://[" + address + "]").hostname.slice(1, -1)
    : address;
  return numeric === "0.0.0.0"
    ? "127.0.0.1"
    : numeric === "::"
      ? "::1"
      : numeric;
}

// Hash the complete production template before adding any proof directives.
// Candidate endpoints and temporary paths never enter this calculation.
function templateMarker(review) {
  return createHash("sha256")
    .update(wrapIngress(renderTemplate(review)))
    .digest("hex");
}

const proofHeader = "X-Latex-Renderer-Template";

// One response from boundedIngressRequest, using its distinct header values.
// The caller must independently verify the local denial and serving worker.
export function ingressTemplateChallenge(input) {
  const review = validateServerIngressReview(input);
  if (review.mode !== "standalone")
    throw new Error("Standalone ingress required");
  const marker = templateMarker(review);
  const nonce = randomBytes(16).toString("hex");
  const until = globalThis.performance.now() + 12000;
  let used = false;
  return {
    headers: { [proofHeader]: marker + ":" + nonce },
    matches(response) {
      if (used) return false;
      used = true;
      const values = response?.headers?.[proofHeader.toLowerCase()];
      return (
        globalThis.performance.now() < until &&
        response?.status === 421 &&
        Array.isArray(values) &&
        values.length === 1 &&
        values[0] === nonce
      );
    },
  };
}

function renderIngress(review, { versioned = true, endpoint = null } = {}) {
  return renderTemplate(review, {
    versioned,
    endpoint,
    marker: versioned ? templateMarker(review) : null,
  });
}

function renderTemplate(
  review,
  { versioned = true, endpoint = null, marker = null } = {},
) {
  const lanBackend = review.tlsProvider === "automatic";
  const suffix = zoneSuffix(versioned);
  const origin = new URL(review.publicOrigin);
  const hostname = origin.hostname;
  // URL allows unusual DNS spellings; restrict the configuration grammar.
  if (!/^(?:[a-z0-9.-]+|\[[0-9a-f:]+\])$/i.test(hostname))
    throw new Error("Ingress hostname cannot be represented safely in Nginx");
  const ipv6 = review.listenAddress.includes(":");
  const address = ipv6 ? `[${review.listenAddress}]` : review.listenAddress;
  const networks =
    review.accessScope === "internet"
      ? ["0.0.0.0/0", "::/0"]
      : review.accessScope === "local"
        ? ["127.0.0.0/8", "::1/128"]
        : review.allowedNetworks;
  const peer = lanBackend ? "$remote_addr" : "$realip_remote_addr";
  endpoint ??= lanBackend
    ? `127.0.0.1:${LAN_HTTPS_BACKEND_PORT}`
    : `${address}:${origin.port || 443}`;
  const listener = lanBackend ? endpoint : `${endpoint} ssl http2`;
  const proofMap = marker
    ? `geo ${peer} $latex_renderer_local_probe {
  default 0;
  ${ingressProbeAddress(review.listenAddress)} 1;
}
map "$latex_renderer_local_probe:$http_x_latex_renderer_template" $latex_renderer_nonce {
  default "";
  "~^1:${marker}:([0-9a-f]{32})$" $1;
}
`
    : "";
  const denial = marker
    ? `if ($host != ${hostname}) {
    set $latex_renderer_proof $latex_renderer_nonce;
    return 421;
  }
  add_header ${proofHeader} $latex_renderer_proof always;
  proxy_set_header ${proofHeader} "";
  proxy_hide_header ${proofHeader};`
    : `if ($host != ${hostname}) { return 421; }`;
  const tls = lanBackend
    ? `  set_real_ip_from 127.0.0.1;
  real_ip_header X-Latex-Renderer-Lan-Peer;
  real_ip_recursive off;`
    : `  ssl_certificate ${SERVER_INGRESS_TLS_PATHS.certificate};
  ssl_certificate_key ${SERVER_INGRESS_TLS_PATHS.privateKey};
  ssl_protocols TLSv1.2 TLSv1.3;`;
  // Custom ingress uses the original socket peer even if enclosing realip is
  // enabled. The private LAN backend instead accepts the bridge handoff solely
  // from its explicit loopback listener and overwrites downstream identity.
  return `# Generated standalone ingress; include ONCE from the http context.
# Requires ngx_http_realip_module; ${lanBackend ? "private TLS-bridge backend only" : "no HTTP listener or provider calls"}.
geo ${peer} $latex_renderer_ingress_allowed {
  default 0;
${networks.map((network) => `  ${network} 1;`).join("\n")}
}
limit_conn_zone ${peer} zone=latex_renderer_connections${suffix}:10m;
limit_req_zone ${peer} zone=latex_renderer_login${suffix}:10m rate=5r/m;
${renderGatewayRateZones(peer, versioned)}

${proofMap}server {
  listen ${listener};
  server_name ${hostname};
${tls}
  ${marker ? 'set $latex_renderer_proof "";\n  ' : ""}if ($latex_renderer_ingress_allowed = 0) { return 403; }
  ${denial}
  add_header Strict-Transport-Security "max-age=63072000" always;
  client_max_body_size 220m;
  client_body_timeout 60s;
  client_header_timeout 20s;
  keepalive_timeout 30s;
  send_timeout 360s;
  limit_conn latex_renderer_connections${suffix} 20;
  limit_conn_status 429;
  limit_req_status 429;
  proxy_set_header Host ${origin.host};
  proxy_set_header X-Forwarded-Proto https;
  proxy_set_header X-Forwarded-Host ${origin.host};
  proxy_set_header X-Forwarded-For ${peer};
  proxy_set_header X-Real-IP ${peer};
  proxy_set_header Forwarded "";
  proxy_set_header X-Latex-Renderer-Client-IP ${peer};
  proxy_set_header CF-Access-Jwt-Assertion "";
  proxy_set_header CF-Connecting-IP "";
  proxy_redirect off;
  proxy_connect_timeout 5s;
  proxy_send_timeout 120s;
  proxy_read_timeout 360s;
${renderPublicLocations(versioned)}
}
`;
}
