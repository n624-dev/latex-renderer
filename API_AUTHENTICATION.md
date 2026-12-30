# API authentication

| Surface | Credential |
|---|---|
| `POST /api/v1/render-tickets` | long-lived `lrk_` render key |
| List and inspect fonts under `/api/v1/fonts` | Render key with `render:fonts:read` |
| Upload, disable or delete fonts | Render key with `render:fonts:write`. Changing shared fonts requires an administrator |
| Share your own font | Administrator's render key with `render:fonts:share` |
| Check Source or revision fonts | Render key with `render:fonts:read` and `render:project:read` |
| Import or export private packs, diagnose or repair font storage | Administrator’s render key with `render:fonts:share` and `render:fonts:write` |
| `POST /api/v1/source-tickets` | long-lived `lrk_` render key |
| `POST /api/v1/job-tickets/:jobId` | long-lived `lrk_` render key |
| `GET /api/v1/job-tickets/list` and Job manifests | Render key with `render:read:own`. History spans the account. Manifests require the owning key lineage. |
| PDF comparison | Render key with `render:pdf:inspect` owning both Jobs |
| Project list/detail and revision job history under `/api/v1/projects` | `lrk_` render key with `render:read:own`. Projects are shared across keys for the same user |
| Project create/rename/delete, revision attach and render under `/api/v1/projects*` | `lrk_` render key with `render:create` |
| Saved-revision files, file diffs, and Source ZIP, project storage usage, and cleanup planning | `lrk_` render key with `render:project:read` |
| View document conditions, adopted revision, or PDF reviews | `lrk_` render key with `render:project:state:read` |
| Change document conditions, adopt a revision, or record a PDF review | `lrk_` render key with `render:project:state:write` |
| Set or clear saved-revision protection | `lrk_` render key with `render:create` |
| Apply saved-revision cleanup | `lrk_` render key with `render:project:delete` |
| `PUT /api/v1/sources/:sourceId/content` | short-lived Source upload ticket |
| `PUT /api/v1/jobs/:jobId/source` (legacy one-Job upload flow) | short-lived Job upload ticket |
| status/download/cancel/delete for `/api/v1/jobs/:jobId/*` | Short-lived Job ticket. A renewed render-key ticket requires `render:create` as well as `render:read:own` to cancel or delete. |
| `/admin/api/v1/session` and first-login claim | Cloudflare Access JWT; claim also requires CSRF and an active unlinked email invitation |
| Other `/admin/api/v1/*` routes in browser | Cloudflare Access JWT plus linked DB owner/admin role and CSRF header for mutations |
| `/admin/api/v1/*` from Admin CLI | Access service token plus `lra_` admin key |
| Internal API | Private Workers VPC Service binding plus application-layer `lrk_` authentication; never a public client endpoint |

The reusable Source flow separates long-lived authorization from upload capability: the API key reserves or reuses a Source through `POST /api/v1/source-tickets`, and only the returned short-lived Source upload ticket may write that reserved Source through `PUT /api/v1/sources/:sourceId/content`. Once the Source is ready, the API key creates Jobs from `sourceId + entrypoint`; Job operations use the short-lived job ticket.

Select the document-state read, document-state write, and revision cleanup scopes explicitly when issuing a key. Existing keys retain their issued scopes.

The optional Local MCP scope `render:fonts:prepare` is reserved for retrieving and registering only the key owner's private fonts. The tool is not yet available. It will require explicit grants of this scope, `render:create`, `render:project:read`, `render:fonts:read` and `render:fonts:write` on the same render key. No existing operation requires the new scope. Rotation preserves the original grants. Updates and reconnection never add it.

The legacy render-ticket flow remains compatible: `POST /api/v1/render-tickets` with ZIP size/SHA-256 reserves a Job and returns a Job-scoped upload ticket for `PUT /api/v1/jobs/:jobId/source`.

API keys are HMAC-SHA-256 protected with a server-side pepper. Tickets include subject security versions, are revalidated against account/key state, and support JTI/KID revocation. Upload tickets are scoped to the reserved Source or Job and must not be reused as general API credentials.
