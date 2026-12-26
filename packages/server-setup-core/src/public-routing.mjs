// Public entry points select an upstream by path. Gateway Core and the
// upstream applications own method matching, authentication and authorization.
export const publicUpstreams = Object.freeze({
  renderer: "http://127.0.0.1:3100",
  web: "http://127.0.0.1:3101",
  admin: "http://127.0.0.1:3102",
  mcp: "http://127.0.0.1:3104",
  gateway: "http://127.0.0.1:3105",
});
export const passiveHealthSocket = "/run/latex-renderer-status/status.sock";

export const publicHealthPaths = {
  api: "/api/v1/health",
  web: "/health",
  webSuffixes: ["/rendering", "/status"],
};

// Only terminal /* selects descendants. Standalone overrides API health with the passive socket.
export const gatewayIngressPaths = [
  publicHealthPaths.api,
  "/api/v1/render-tickets",
  "/api/v1/source-tickets",
  "/api/v1/sources/downloads/*",
  "/api/v1/job-tickets/*",
  "/api/v1/environment",
  "/api/v1/environment/*",
  "/api/v1/pdf-inspections/compare",
  "/api/v1/fonts",
  "/api/v1/fonts/*",
  "/api/v1/projects",
  "/api/v1/projects/*",
];

export const publicWebWorkerPaths = [
  "/",
  "/docs",
  "/docs/*",
  "/downloads",
  "/downloads/*",
  "/assets/*",
  "/openapi/*",
  "/client",
  "/client/*",
];

export const standaloneStaticPaths = {
  root: "/",
  pattern: String.raw`^/(?:docs(?:/|$)|downloads(?:/|$)|assets/(?:styles\.css|site\.js|login\.js|docs-search\.json)$|openapi/(?:gateway|renderer)\.openapi\.yaml$|(?:en|ja|zh-CN|ko|es|pt|fr|de|it|ru|tr|pl|cs|nl|sv|no|da|fi)(?:/$|/docs(?:/|$)|/downloads/?$|/assets/docs-search\.json$))`,
};

// Tunnel uses first match. Nginx uses exact matches, longest prefixes and
// then the first matching regex. The local relay denial precedes MCP in both.
export const originIngress = [
  {
    pattern: "^/mcp/relay/local-(operation|revoke|download)(/|$)",
    tunnel: "deny",
    standalone: "deny",
    label: "Loopback-only MCP relay paths",
  },
  {
    pattern: String.raw`^/\.well-known/oauth-(authorization-server|protected-resource)(/.*)?$`,
    tunnel: "mcp",
    standalone: "mcp",
    label: "OAuth discovery metadata",
  },
  {
    pattern: "^/(oauth|mcp)(/|$)",
    tunnel: "mcp",
    standalone: "mcp",
    label: "`/oauth/*` and `/mcp`",
  },
  {
    exact: "/auth/password/login",
    standalone: "admin",
    rateLimit: "login",
  },
  { subtree: "/auth", tunnel: "admin", standalone: "admin" },
  { subtree: "/admin/api", tunnel: "admin", standalone: "admin" },
  // Standalone's deprecated Admin API alias falls under Web in the Tunnel.
  { subtree: "/admin/v1", standalone: "admin" },
  { subtree: "/admin", tunnel: "web" },
  {
    subtree: "/app/api",
    tunnel: "admin",
    standalone: "admin",
    serviceLabel: "App API",
  },
  { subtree: "/app", tunnel: "web" },
  {
    subtree: "/api",
    tunnel: "renderer",
    standalone: "renderer",
    standaloneChildrenOnly: true,
  },
  { tunnel: "web", standalone: "web", label: "hostname catch-all" },
];
