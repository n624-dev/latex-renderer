import { createHash } from "node:crypto";
import { URL } from "node:url";
import {
  renderLanHttpsBackendNginx,
  renderServerIngressNginx,
  wrapManagedIngressNginx,
} from "../../packages/server-setup-core/src/ingress-nginx.mjs";

export function ingressDigest(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

// Preserve the historical generator's fixed directives, whitespace and order.
const v172Locations = String.raw`  location = /api/v1/render-tickets { limit_req zone=latex_renderer_api burst=20 nodelay; proxy_pass http://127.0.0.1:3105; }
  location = /api/v1/source-tickets { limit_req zone=latex_renderer_api burst=20 nodelay; proxy_pass http://127.0.0.1:3105; }
  location ^~ /api/v1/job-tickets/ { limit_req zone=latex_renderer_api burst=20 nodelay; proxy_pass http://127.0.0.1:3105; }
  location = /api/v1/projects { limit_req zone=latex_renderer_api burst=20 nodelay; proxy_pass http://127.0.0.1:3105; }
  location ^~ /api/v1/projects/ { limit_req zone=latex_renderer_api burst=20 nodelay; proxy_pass http://127.0.0.1:3105; }
  location ~ ^/mcp/relay/local-(operation|revoke|download)(/|$) { return 404; }
  location ~ ^/\.well-known/oauth-(authorization-server|protected-resource)(/.*)?$ { proxy_pass http://127.0.0.1:3104; }
  location ~ ^/(oauth|mcp)(/|$) { proxy_pass http://127.0.0.1:3104; }
  location = /auth/password/login { limit_req zone=latex_renderer_login burst=5 nodelay; proxy_pass http://127.0.0.1:3102; }
  location ~ ^/(auth|admin/api|admin/v1|app/api)(/|$) { proxy_pass http://127.0.0.1:3102; }
  location ^~ /api/ { proxy_pass http://127.0.0.1:3100; }

  location @latex_renderer_legacy_api_health { proxy_pass http://127.0.0.1:3105; }
  location = /api/v1/health {
    proxy_pass http://unix:/run/latex-renderer-status/status.sock;
    proxy_intercept_errors on;
    error_page 502 504 = @latex_renderer_legacy_api_health;
  }
  location = /health {
    proxy_pass http://unix:/run/latex-renderer-status/status.sock;
    proxy_intercept_errors on;
    error_page 502 504 = @latex_renderer_web;
  }
  location = /health/rendering { proxy_pass http://unix:/run/latex-renderer-status/status.sock; }
  location = /health/status { proxy_pass http://unix:/run/latex-renderer-status/status.sock; }


  location @latex_renderer_web { proxy_pass http://127.0.0.1:3101; }
  location = / {
    root /opt/latex-renderer/current/apps/public-web/dist;
    try_files /index.html @latex_renderer_web;
    add_header Strict-Transport-Security "max-age=63072000" always;
    add_header Cache-Control "public, max-age=0, must-revalidate, no-transform" always;
    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options DENY always;
    add_header Referrer-Policy no-referrer always;
    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" always;
  }
  location ~ ^/(?:docs(?:/|$)|downloads(?:/|$)|assets/(?:styles\.css|site\.js|login\.js|docs-search\.json)$|openapi/(?:gateway|renderer)\.openapi\.yaml$|(?:en|ja|zh-CN|ko|es|pt|fr|de|it|ru|tr|pl|cs|nl|sv|no|da|fi)(?:/$|/docs(?:/|$)|/downloads/?$|/assets/docs-search\.json$)) {
    root /opt/latex-renderer/current/apps/public-web/dist;
    try_files $uri $uri/index.html @latex_renderer_web;
    add_header Strict-Transport-Security "max-age=63072000" always;
    add_header Cache-Control "public, max-age=0, must-revalidate, no-transform" always;
    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options DENY always;
    add_header Referrer-Policy no-referrer always;
    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" always;
  }

  location / { proxy_pass http://127.0.0.1:3101; }`;
const environmentLocations =
  [
    "= /api/v1/environment",
    "^~ /api/v1/environment/",
    "= /api/v1/pdf-inspections/compare",
  ]
    .map(
      (route) =>
        `  location ${route} { limit_req zone=latex_renderer_api burst=20 nodelay; proxy_pass http://127.0.0.1:3105; }`,
    )
    .join("\n") + "\n";
const oldLocations = v172Locations.replace(
  "  location = /api/v1/projects ",
  environmentLocations + "  location = /api/v1/projects ",
);
const sharedRoutingLocations = oldLocations.replace(
  "  location ~ ^/(auth|admin/api|admin/v1|app/api)(/|$) { proxy_pass http://127.0.0.1:3102; }",
  ["/auth", "/admin/api", "/admin/v1", "/app/api"]
    .map(
      (path) =>
        `  location ~ ^${path}(/|$) { proxy_pass http://127.0.0.1:3102; }`,
    )
    .join("\n"),
);

function historicalPrefix(ingress, lan) {
  const origin = new URL(ingress.publicOrigin);
  const address = ingress.listenAddress.includes(":")
    ? `[${ingress.listenAddress}]`
    : ingress.listenAddress;
  const networks =
    ingress.accessScope === "internet"
      ? ["0.0.0.0/0", "::/0"]
      : ingress.accessScope === "local"
        ? ["127.0.0.0/8", "::1/128"]
        : ingress.allowedNetworks;
  const peer = lan ? "$remote_addr" : "$realip_remote_addr";
  const listener = lan
    ? "127.0.0.1:3180"
    : `${address}:${origin.port || 443} ssl http2`;
  const tls = lan
    ? `  set_real_ip_from 127.0.0.1;
  real_ip_header X-Latex-Renderer-Lan-Peer;
  real_ip_recursive off;`
    : `  ssl_certificate /etc/latex-renderer/secrets/https-cert.pem;
  ssl_certificate_key /etc/latex-renderer/secrets/https-key.pem;
  ssl_protocols TLSv1.2 TLSv1.3;`;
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
# Generated standalone ingress; include ONCE from the http context.
# Requires ngx_http_realip_module; ${lan ? "private TLS-bridge backend only" : "no HTTP listener or provider calls"}.
geo ${peer} $latex_renderer_ingress_allowed {
  default 0;
${networks.map((network) => `  ${network} 1;`).join("\n")}
}
limit_conn_zone ${peer} zone=latex_renderer_connections:10m;
limit_req_zone ${peer} zone=latex_renderer_login:10m rate=5r/m;
limit_req_zone ${peer} zone=latex_renderer_api:10m rate=120r/m;

server {
  listen ${listener};
  server_name ${origin.hostname};
${tls}
  if ($latex_renderer_ingress_allowed = 0) { return 403; }
  if ($host != ${origin.hostname}) { return 421; }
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
`;
}

export function planManagedIngressMigration(contents, ingress) {
  if (ingress?.mode !== "standalone") return { status: "manual-merge" };
  const lan = ingress.tlsProvider === "automatic";
  const candidate = wrapManagedIngressNginx(
    lan
      ? renderLanHttpsBackendNginx(ingress, ingress.lanHttps.provider)
      : renderServerIngressNginx(ingress),
  );
  if (contents.equals(Buffer.from(candidate))) return { status: "current" };
  const prefix = historicalPrefix(ingress, lan);
  const historicalLayouts = [
    v172Locations,
    oldLocations,
    sharedRoutingLocations,
  ];
  if (
    !historicalLayouts.some((locations) =>
      contents.equals(Buffer.from(prefix + locations + "\n}\n\n}\n")),
    )
  )
    return { status: "manual-merge" };
  return {
    status: "migrated",
    mode: lan ? "lan-https" : "custom-tls",
    contents: candidate,
  };
}
