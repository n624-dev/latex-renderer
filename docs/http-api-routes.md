# HTTP API route map

| Client surface          | Canonical contract                                   | Service                                                                                                                                                                             |
| ----------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/v1` control plane | [Gateway OpenAPI](../openapi/gateway.openapi.yaml)   | Gateway handles health and forwards fonts, Projects, revisions, Drafts, Job and Source tickets, account Jobs, Source downloads, Job archives, environment and PDF inspection to the private Internal API. |
| `/api/v1` transfers     | [Renderer OpenAPI](../openapi/renderer.openapi.yaml) | Renderer accepts ticket-authorized ZIP uploads and serves job state, artifacts, and previews.                                                                                       |
| `/admin/api/v1`         | [Admin OpenAPI](../openapi/admin.openapi.yaml)       | Admin API serves the administrative Web UI and CLI. Use the canonical prefix on both Standalone and Cloudflare.                                                                     |
| `/app/api/v1`           | [App API route inventory](app-api-routes.md)         | Same-origin Web application endpoint. The browser session identifies the user, and mutations require CSRF validation.                                                               |

The Renderer `/v1` prefix is a compatibility alias for its transfer routes.
The Admin `/admin/v1` prefix is a deprecated Standalone compatibility alias.
The Gateway OpenAPI lists its own compatibility aliases as path references.

The [App OpenAPI](../openapi/app.openapi.yaml) describes the requests and
responses of the App inventory. Contract tests compare each document with the
registered routes, request schemas, successful replies, and the scopes and
owner role enforced for each operation. An operation added to only one side
fails these tests.

Service operations outside those contracts are listed below. Internal API
upstream paths under `/internal/v1` are private. Their client-facing operations
use the Gateway paths and the existing render-key authorization.

| Service       | Operation                                                                                                                                    | Reason                                                                           |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Renderer      | `GET /health`, `GET /ready`                                                                                                                  | Service liveness and readiness probes.                                           |
| Internal      | `GET /health`                                                                                                                                | Service liveness probe on the private origin.                                    |
| Admin service | `GET /health`, `GET /health/rendering`                                                                                                       | Operational health probes.                                                       |
| Admin service | `GET /auth/branding`, `GET /auth/branding/:file` | Public server name and content-addressed PNGs. |
| Admin service | `GET /auth/request`, `POST /auth/request`, `GET /auth/config`, `GET /auth/session`, `POST /auth/password/login`, `GET /auth/oidc/start`, `GET /auth/oidc/callback`, `POST /auth/logout` | Same-origin browser sign-in, session, and redirect endpoints used by the Web UI. |
| Admin service | `POST /auth/oidc/start` | Same-origin browser pairing for a local recovery review. It does not create a login session. |
| Admin service | `ALL /auth/oidc/start` | Hono response middleware only. It sets the confirmation page headers on successful HTML POST responses and accepts no additional methods. |

Hono supplies implicit `HEAD` for `GET`. Admin serves CORS preflight through
shared `OPTIONS` middleware. The Gateway registers its health `HEAD` explicitly.

### External sign-in requests

`GET /auth/config` includes `requestsEnabled` so administrators can share the
right instructions. For an OIDC account switch, the login page can pass
`prompt=select_account` to `GET /auth/oidc/start`. Only this value is forwarded.
The provider controls whether an account chooser appears.

If an external sign-in is canceled, expires or fails, a browser navigation to
`GET /auth/oidc/start` or `GET /auth/oidc/callback` returns to `/login/` with a
fixed `reason` (`incomplete`, `timeout`, `unavailable` or `contact`). The login
page explains it. Provider text is never shown. Other clients get the JSON error.

On an unlinked Access identity the login client reads `GET /auth/request`.
An opted-in OIDC callback redirects to `/login/?request=1` with an opaque
five-minute HttpOnly cookie. Only the verifying process can accept it.
`POST /auth/request` takes an empty JSON object and requires the exact origin.
Both return only `state` (available, waiting, cooldown, full, busy or linked).
Repeat sign-in if the proof expires. Neither route issues a session.
See the Admin OpenAPI for review under `/admin/api/v1/users/requests`.
