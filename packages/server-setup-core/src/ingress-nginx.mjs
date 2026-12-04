import { validateServerIngressReview } from "./ingress-review.mjs";
import { URL } from "node:url";
import { validateLanHttpsProvider } from "./lan-https.mjs";
import { renderPublicLocations } from "./public-routing-nginx.mjs";

export const LAN_HTTPS_BACKEND_PORT = 3180;

export function wrapManagedIngressNginx(server) {
  return `# Managed LaTeX Renderer HTTPS; independent of co-hosted nginx.service.
# systemd sets the same non-root master/worker identity.
worker_processes 1;
pid /run/latex-renderer-ingress/nginx.pid;
error_log stderr warn;
events { worker_connections 256; }
http {
access_log off;
include /etc/nginx/mime.types;
client_body_temp_path /var/lib/latex-renderer/ingress/client;
proxy_temp_path /var/lib/latex-renderer/ingress/proxy;
${server}
}
`;
}

export function renderIngressRequestZones(peer) {
  return `limit_req_zone ${peer} zone=latex_renderer_login:10m rate=5r/m;
limit_req_zone ${peer} zone=latex_renderer_api:10m rate=120r/m;`;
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
  return renderIngress(review, false);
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
  return renderIngress(review, true);
}

function renderIngress(review, lanBackend) {
  const origin = new URL(review.publicOrigin);
  const hostname = origin.hostname;
  // URL allows unusual DNS spellings; restrict the configuration grammar.
  if (!/^(?:[a-z0-9.-]+|\[[0-9a-f:]+\])$/i.test(hostname))
    throw new Error("Ingress hostname cannot be represented safely in Nginx");
  const address = review.listenAddress.includes(":")
    ? `[${review.listenAddress}]`
    : review.listenAddress;
  const networks =
    review.accessScope === "internet"
      ? ["0.0.0.0/0", "::/0"]
      : review.accessScope === "local"
        ? ["127.0.0.0/8", "::1/128"]
        : review.allowedNetworks;
  const peer = lanBackend ? "$remote_addr" : "$realip_remote_addr";
  const listener = lanBackend
    ? `127.0.0.1:${LAN_HTTPS_BACKEND_PORT}`
    : `${address}:${origin.port || 443} ssl http2`;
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
limit_conn_zone ${peer} zone=latex_renderer_connections:10m;
${renderIngressRequestZones(peer)}

server {
  listen ${listener};
  server_name ${hostname};
${tls}
  if ($latex_renderer_ingress_allowed = 0) { return 403; }
  if ($host != ${hostname}) { return 421; }
  add_header Strict-Transport-Security "max-age=63072000" always;
  client_max_body_size 220m;
  client_body_timeout 60s;
  client_header_timeout 20s;
  keepalive_timeout 30s;
  send_timeout 360s;
  limit_conn latex_renderer_connections 20;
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
${renderPublicLocations()}
}
`;
}
