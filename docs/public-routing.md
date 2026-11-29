# Public routing contract

[The public routing definition](../packages/server-setup-core/src/public-routing.mjs)
owns the edge path families, upstreams and routing precedence for the renderer
origin. It drives the Gateway Worker example, the Public Web Worker route
allowlist, Tunnel reconciliation and the managed Standalone Nginx configuration
for custom TLS and the LAN HTTPS backend. Run
`node deploy/scripts/generate-public-routing.mjs` after editing it. CI compares
the generated sections in the Wrangler, Tunnel and Nginx examples and in the
[Cloudflare routing guide](../CLOUDFLARE_ACCESS.md#worker-routes).

The edge selects an upstream. For exact operations, methods, application
authorization and body limits, see the [HTTP API route map](http-api-routes.md)
and the linked OpenAPI documents. Gateway Worker and Standalone Gateway use the
same [Gateway Core matcher](../packages/gateway-core/src/index.ts). CI checks
that its canonical paths are reachable through both entry points, alongside the
existing API contract and request-schema tests.

| Surface | Cloudflare | Standalone Nginx |
| --- | --- | --- |
| Gateway API | Gateway Worker reaches Internal API through the VPC binding. | Exact and longest-prefix locations reach the local Gateway. Per-client API rate limits apply. |
| Source upload and Job artifacts | Tunnel sends `/api/v1/sources/*` and `/api/v1/jobs/*` directly to Renderer API. | Nginx sends them directly to Renderer API and retains the 220 MiB ingress ceiling. |
| Auth, Admin and App | Tunnel sends auth and canonical API paths to the Admin/App service. With Cloudflare Access enabled, the Access application protects browser entry and the origin validates the audience. | The Admin/App service receives the same canonical paths. Password login has a distinct per-client rate limit. |
| Admin compatibility | `/admin/v1` falls through to Web. | `/admin/v1` reaches the Admin API and returns the `Deprecation` header. |
| OAuth and MCP | Ordered Tunnel rules serve OAuth discovery and Remote MCP. Browser OIDC callbacks use the auth route. The local relay rules return 404 before the MCP rule. | Regex locations use the same routing and denial order. |
| Static and Web | The Public Web Worker serves its static allowlist. Remaining requests reach the Tunnel, where Web is the hostname fallback. | Nginx serves the static build for the configured public paths, including localized docs. Web handles static misses and is the general fallback. |
| Health | Gateway Worker serves canonical API health. If a request reaches the Tunnel, passive health can use the status socket when enabled. | Exact health paths use the status socket. Canonical API health and `/health` fall back to the Gateway and Web respectively if the socket fails. |

Renderer and Gateway keep API key or ticket checks at the application layer.
The Admin/App service retains role, session and CSRF checks. Internal API
port 3103 stays on loopback and has no public upstream. The separate
[Public MCP gateway and agent](public-mcp-gateway.md) use their own origin
and deployment rules.

Tunnel ingress uses first match. Nginx selects exact locations before prefixes
and regexes and can redirect a bare proxied prefix to its slash form. Worker
route patterns ending in `*` match suffixes. Exact patterns require a URL
without a query, so, for example, a queried `/api/v1/environment` goes to
the Tunnel on Cloudflare and still selects the Gateway on Standalone.
Application-level `/v1/*` aliases do not have public ingress rules on either
deployment. [Cloudflare route matching](https://developers.cloudflare.com/workers/configuration/routing/routes/),
[Nginx location matching](https://nginx.org/en/docs/http/ngx_http_core_module.html#location).

CI checks repository examples and exercises the managed Nginx generator.
Host-local Wrangler files, Cloudflare dashboard routes, Access rules, remote
Tunnel configuration, account limits and TLS settings require the existing
deployment checks and operator review. The Caddy and Apache
examples remain maintained separately. To exercise a local Tunnel example with
the Cloudflare parser, run `deploy/scripts/validate-unified-routing.sh`.
