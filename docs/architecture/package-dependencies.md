# Package dependencies and shared document operations

## Admin API, Web, and Remote MCP

Arrows point from a workspace to a workspace it imports. The diagram shows the
dependencies involved in document operations and their authorization. The
responsibility table records the full set of direct workspace dependencies.

```mermaid
flowchart TD
    Web["web (apps/admin-web)"]
    Admin["admin-api"]
    Internal["internal-api"]
    Remote["remote-mcp"]
    RemoteCore["remote-mcp-core"]
    RendererCore["renderer-core"]
    Auth["auth"]
    Database["database"]
    Contracts["contracts"]

    Web --> Contracts
    Admin --> Auth
    Admin --> RendererCore
    Admin --> Database
    Internal --> Auth
    Internal --> RendererCore
    Internal --> Database
    Remote -->|browser consent| Auth
    Remote --> RemoteCore
    RemoteCore --> RendererCore
    RemoteCore --> Database
    Auth --> Database
    RendererCore --> Database
    Database --> Contracts
```

The Web UI calls the Admin API over HTTP for browser application operations
under `/app/api/v1` and administrative operations under `/admin/api/v1`.
Admin API routes adapt browser identities and admin API keys. Remote MCP owns
its OAuth identities, `mcp:*` tool scopes, rate limits, and tool responses.
It uses the shared browser authentication service from `auth` for OAuth consent.

Admin API and Remote MCP Core call down into `renderer-core` and `database`.
Keep Remote MCP services and scopes out of Admin API and Web, and keep
Admin API actor types and Web routers out of Remote MCP. The combined graph of
direct manifest dependencies and source imports across `apps/` and
`packages/` is acyclic, including type-only imports and the relative workspace
imports listed below.

## Workspace responsibilities

The dependency column is the allowed set of direct in-repository workspace
dependencies for each row. The repository root row records its manifest
dependencies. Names in that column use the suffix after
`@latex-renderer/`. Package names map to directories under `apps/` or
`packages/`, with `@latex-renderer/web` located in `apps/admin-web/`.

| Workspace | Responsibility | Allowed direct workspace dependencies |
| --- | --- | --- |
| `latex-renderer` | Repository tooling, integration tests, and client distribution build. | `auth`, `database`, `setup-core`, `setup-web`, `shared`, `ticket`, `zip-validation` (dev). |
| `@latex-renderer/admin-api` | Browser application and administrative HTTP routes, session and admin-key authorization, and administrative services. | `auth`, `contracts`, `database`, `renderer-core`, `shared`, `ticket`, `zip-validation`. |
| `@latex-renderer/admin-cli` | Administrative command-line interface and local admin credential handling. | `api-client`, `client-core`, `contracts`, `setup-core`, `shared`. |
| `@latex-renderer/admin-local` | Host-local administrative commands for owner bootstrap, recovery, and database maintenance. | `auth`, `database`, `shared`. |
| `@latex-renderer/web` | Browser pages, editor and admin UI, public documentation, and site assets. | `contracts`, `shared`, `server-setup-core` (relative type import for runtime settings). |
| `@latex-renderer/cli` | Rendering and authoring command-line interface and client setup entry point. | `api-client`, `client-core`, `setup-core`, `setup-web`, `shared`. |
| `@latex-renderer/gateway-worker` | Cloudflare Worker adapter for public JSON API gateway routing and proxying. | `contracts` (manifest only), `gateway-core`. |
| `@latex-renderer/internal-api` | Render API key authorization, job and source ticket issuance, and HTTP authoring routes. | `auth`, `contracts`, `database`, `renderer-core`, `shared`, `ticket`, `zip-validation`. |
| `@latex-renderer/mcp-server` | Local stdio MCP server and tool/resource registration. | `contracts`, `mcp-core`, `shared`, `api-client` (dev). |
| `@latex-renderer/public-mcp-agent` | Renderer-side relay connection and enrollment for Public MCP Gateway. | `contracts`, `shared`. |
| `@latex-renderer/public-mcp-gateway` | Hosted MCP endpoint, OAuth and connection management, and dispatch to connected renderers. | `contracts`, `shared`. |
| `@latex-renderer/public-web` | Public site build and deployment via Cloudflare Static Assets. | `api-client` (manifest only), `web`. |
| `@latex-renderer/remote-mcp` | Remote MCP HTTP transport, OAuth and consent routes, tool registration, and relay integration. | `auth`, `contracts`, `database`, `remote-mcp-core`, `shared`. |
| `@latex-renderer/renderer-api` | Ticket-authenticated renderer endpoints for uploads, job access, and artifact transfer. | `contracts`, `database`, `shared`, `ticket`, `zip-validation`. |
| `@latex-renderer/renderer-worker` | Render queue execution, output stages and previews, and render lifecycle maintenance. | `contracts`, `database`, `log-parser`, `shared`, `zip-validation`. |
| `@latex-renderer/standalone-gateway` | Node adapter for standalone JSON API gateway routing and proxying. | `gateway-core`, `shared`. |
| `@latex-renderer/api-client` | Typed HTTP client for renderer, gateway, and admin APIs. | `contracts`, `shared`. |
| `@latex-renderer/auth` | Browser sessions and OIDC, user bootstrap, and API key authentication. | `database`, `server-setup-core`, `shared`. |
| `@latex-renderer/client-core` | Local source packaging, artifact handling, and client filesystem utilities. | `contracts`, `shared`, `zip-validation`. |
| `@latex-renderer/contracts` | API and MCP schemas, shared tool definitions, and authoring guides. | None. |
| `@latex-renderer/database` | SQLite persistence, ownership queries, project and draft state, job registration, and audit records. | `contracts`, `shared`, `zip-validation`, `server-setup-core` (relative runtime-settings re-export). |
| `@latex-renderer/gateway-core` | Shared JSON API gateway route selection and proxy behavior. | None. |
| `@latex-renderer/log-parser` | Parses TeX logs into structured diagnostics. | `contracts`. |
| `@latex-renderer/mcp-core` | Local MCP tool implementations that use the HTTP client and local file operations. | `api-client`, `client-core`, `contracts`, `setup-core`, `shared`. |
| `@latex-renderer/remote-mcp-core` | Remote OAuth grants and scopes, tool-level policy, and Remote MCP operation adapters. | `contracts`, `database`, `renderer-core`, `shared`, `zip-validation`. |
| `@latex-renderer/renderer-core` | Shared document and render operations for source storage, draft files, environment, result access, PDF inspection, previews, and retries. | `contracts`, `database`, `shared`, `zip-validation`. |
| `@latex-renderer/server-setup-core` | Server setup profiles, runtime settings, and ingress, authentication, and deployment configuration. | None. |
| `@latex-renderer/setup-core` | Client connection profiles, credential storage, and setup diagnostics. | `shared`. |
| `@latex-renderer/setup-web` | Local browser UI and server for client setup. | `api-client`, `client-core`, `setup-core`, `shared`. |
| `@latex-renderer/shared` | Common errors, IDs, resource limits, locale support, and utilities. | None. |
| `@latex-renderer/ticket` | Signs, verifies, and tracks Job and Source tickets. | `database`, `shared`. |
| `@latex-renderer/zip-validation` | Validates ZIP paths and resource limits and extracts verified source trees. | `shared`. |

## Actor and authorization contract

Authenticate and authorize the operation at the entry point. Derive the
shared `ProjectActor` from the verified identity. Its `userId` identifies
the owner, and `type` and `id` attribute audits and scope idempotency records
where the operation uses them. Pass credential-level job visibility through
`jobReader` where applicable. Shared service signatures carry actor facts,
authorized records, or authorization callbacks. Persisted operation-request
and audit records use identifiers such as `remote_mcp.apply_project_changes`
and `remote_mcp.render.retried`.

| Entry point | Authorization and identity adaptation |
| --- | --- |
| Browser application | Admin API's `requireAppActor` authenticates an active user and requires CSRF checks on mutations. The resulting `AppActor` supplies `type: "user"`, `id`, and `userId` to shared project operations. Browser job routes check same-user ownership before job access. |
| Admin API | Admin routes check the browser session and role or authenticate a scoped admin API key whose owner still has an active administrative role. Owner-only routes add an owner check. Admin routes authorize privileged job access before invoking artifact helpers. |
| Internal API | Routes authenticate the render API key and check the required `render:*` scope. The project adapter uses `type: "service_account"`, the service account ID for attribution, and `jobReader.kind: "api-key"` with the account and credential owner IDs for job detail visibility. |
| Remote MCP | Remote MCP verifies the OAuth token, and Remote MCP Core checks the required scope. Legacy `mcp` covers only `mcp:read`, `mcp:render`, `mcp:cancel` and `mcp:delete`. Personal font preparation requires explicit `mcp:fonts:prepare`. `projectActor(identity)` maps the verified user to `{ userId, type: "oauth", id: userId }`. Remote operations that need connection-specific job visibility pass the MCP service account. Job helpers apply the MCP principal's access policy. |

| Shared service | Access contract |
| --- | --- |
| Projects, document state, and drafts | `ProjectOperations`, `ProjectDocumentState`, and `ProjectDraftOperations` in `database` scope ownership lookups by `actor.userId`. Revision job summaries apply `jobReader` to determine detail access when supplied. `RendererDrafts` and `downloadProjectSource` build on these ownership checks for file and archive operations. |
| Job results and retries | The caller supplies an authorized Job or artifact to `RendererArtifactReads`, render metadata helpers, and preview requests. PDF inspection and whole-render retry use a caller-supplied `readJob` authorization check. This covers the requested Job and, for retry, any Job returned by idempotent replay. |
| Document environment and storage | Shared environment and saved-source operations use the verified user or project actor for user-owned inputs and apply the operation's storage, availability, and resource checks. Entry points apply their own credential and capability checks before calling them. |

The [Web and Remote MCP boundary test](../../tests/web-remote-mcp-boundary.test.ts)
checks manifest declarations and source imports in both directions, including
type-only and relative imports. The
[architecture test](../../tests/architecture-boundaries.test.ts) checks
that the responsibility table lists every workspace manifest.
