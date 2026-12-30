# Public MCP gateway

The gateway connects ChatGPT and hosted Claude to a LaTeX Renderer installation over public HTTPS or an outbound agent. The selected installation retains ownership of projects, jobs, and files. The gateway database holds connection and authorization records in an independent SQLite database. Existing direct MCP, CLI, and Web connections continue to use the installation's own URL and credentials.

For the browser steps, see [AI connections](public/en/ai-connections.md). Claude users can add the [directory plugin](https://claude.ai/plugins/id/fe9a51f9-03b9-4f45-9c0b-87eeb570f3f4%40anthropic-plugin-directory?via=directory). ChatGPT has no listing yet, so use a custom app with `https://latex-mcp.n624.jp/mcp`.

The configured gateway host serves four fixed icons without authentication. `GET` and `HEAD` accept only the exact paths `/favicon.ico`, `/favicon.svg`, `/favicon.png` and `/apple-touch-icon.png` for icons. Both methods return the image type, byte length, `Cache-Control: public, max-age=86400` and `X-Content-Type-Options: nosniff`. Only `GET` returns the image. Other methods return 405.

The gateway bundles the consent artwork and two sizes of the integration icon. Both PNG paths use the original 512-pixel image. The ICO contains a 256-pixel PNG. When replacing artwork, update `consent-icon.ts` and `icon-images.ts` in the gateway source as applicable. Deployment needs no separate asset directory.

## Connection and authorization

- HTTPS uses the installation's public `/mcp` on port 443 and its same-origin OAuth endpoints. Browser sign-in at the installation can use an external identity provider. The gateway checks the resource, issuer and callback before sending a code for token exchange.
- New gateway connections require a release that supports the relay protocol. Earlier releases can use the existing direct connection. Keep the public gateway's origin stable once the plugin is submitted.
- An administrator can skip AI connections during setup and enable it later. Skipping requires neither gateway reachability nor local enrollment keys. The agent uses independent control and file connections, and its registration grants no access to a user's documents. For private installations, the user pairs the connection with an eight-digit code during the approval window (five minutes by default).
- For HTTPS Renderers without separate permission choices, the gateway asks about cancellation only if the app requested it. The box starts unchecked. Deletion requires an explicit request and prior read or render access on the same installation and account.
- Initial authorization requests default to `mcp:read` and `mcp:render`. On Renderers with permission choices, cancellation (`mcp:cancel`) and deletion (`mcp:delete`) are separate unchecked choices, even when the app asks for both. Deletion requires read or render access. The same approval can grant both because the permissions are saved together for the same account and installation. Existing direct `mcp` grants keep their original access. Gateway access tokens last up to ten minutes, with a fixed thirty-day maximum for the authorization.
- Personal font downloads and registration (`mcp:fonts:prepare`) have a separate unchecked choice. HTTPS requires `renderer_permission_choices` and the exact scope in `scopes_supported`. For a code, the Renderer sends `Relay-Fonts-Prepare: 1` with its permission choices header. The agent forwards `prepareFonts` only on a control session advertising support. A missing live scope report cannot authorize preparation. This release records the choice without enabling a tool or any download.
- Every client uses PKCE. See [OAuth clients](#oauth-clients) for which clients the gateway accepts. Keep a DCR client registration valid while the connection is in use.
- A DCR registration that never opens the consent page expires after one day. A registration that reached consent and has no authorization expires after seven days. Used registrations remain available while an authorization is active and for seven days after the last authorization ends. A browser can review or remove an expired connection for seven days. Automatic cleanup keeps only the profile identifier needed to recognize the same Renderer user upon reconnection.
- On a new installation or a deliberate clone, generate a new installation identity. The installation key and agent key serve different purposes. Loss of both keys requires new enrollment.

New references are specific to the Renderer installation, profile, OAuth client ID and reference kind. This differs from the per-authorization binding proposed in #434 so a conversation in the same app can continue after reconnection. Each operation still requires its current permissions. Without a recorded client ID, new references work only within that authorization. Older references retain their original installation, profile and kind checks.

## Tool annotations

The gateway and direct endpoint use the same hints for shared tools. Each `tools/list` entry repeats its display title in `annotations.title`. Top-level input parameters state their types directly, without a schema reference. Unions list their alternatives in `anyOf` or `oneOf` without a sibling `type`. Alternatives and nested fields can still reference definitions in the same schema.

Changing a project’s name, document conditions, adopted revision or revision protection sets `destructiveHint` to `true`, even when the change can be undone. `delete_project_file` also sets it to `true` because the new revision omits the file.

`update_project_file` and `save_project_draft` set `destructiveHint` to `false`. They save a new revision and leave earlier revisions intact. `retry_svg_render` also sets it to `false` because it retries a failed SVG export and keeps the PDF.

A missing preview can queue work, so `get_render_preview` has `readOnlyHint: false`. Only the two tools that fetch attachments by host URL set `openWorldHint`. When enabled, the three native upload tools accept files through the gateway and only add sources or inspection requests. Annotations do not change OAuth scopes.

## OAuth clients

`GATEWAY_CLIENTS_FILE` decides which MCP clients may start a connection. Its `mode` is `open` or `restricted`. A file without `mode` is treated as `restricted` and the gateway logs a `public_mcp_gateway.client_config` warning at startup. Use `"mode": "open"` for the project-operated gateway and new installations, as in the [client example](../deploy/public-mcp/clients.json.example).

The gateway supports two [MCP registration methods](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration).

- **Client ID Metadata Document (CIMD).** The `client_id` is an HTTPS URL that serves the client's metadata. The client example includes entries for hosted Claude and ChatGPT and for Codex. The gateway advertises CIMD in open mode or when there is a configured CIMD client. MCP revision `2026-07-28` recommends CIMD for new clients.
- **Dynamic Client Registration (DCR).** The client registers at `/oauth/register`. MCP revision `2026-07-28` deprecates DCR. The gateway keeps it for clients that still need it.

| | `open` | `restricted` |
| --- | --- | --- |
| CIMD client listed under `cimd` | Accepted with the listed callbacks and key URL | Accepted with the listed callbacks and key URL |
| Other CIMD client | Accepted when its document passes the checks below | Refused |
| DCR | Only callbacks listed under `dcr` | Only callbacks listed under `dcr` |

A `restricted` file must list at least one `dcr` callback or `cimd` client. The gateway offers `/oauth/register` only when `dcr` has an entry. With either explicit mode, invalid pins and duplicate CIMD identifiers stop startup.

**Upgrading from v1.7.8.** You can keep the existing file unchanged. Without `mode`, the gateway keeps the old exact HTTPS allowlists, including signed client identifiers with a query and explicitly listed callbacks on another origin. The key URL must still match the pin and share the identifier's origin. The last entry for a repeated identifier takes precedence. Entries that failed the old HTTPS checks remain unusable. This includes loopback callbacks under `dcr` and in `cimd` entries with `jwksUri`. Startup warnings identify entries by array index and explain what to change before adding `mode`. Review these warnings and coordinate any identifier or callback changes with the client operator first.

At code exchange the callback must still be permitted and must match the exact URL stored with the code. Keep `code`, `state`, `iss`, `error`, `error_description` and `error_uri` out of callback query parameter names, including percent-encoded spellings. The gateway preserves the original query encoding when appending response parameters. Legacy pins still allow these names and replace matching fields in the response.

For DCR and unlisted CIMD clients, removing one callback leaves existing refresh grants usable while another permitted callback remains. **A pinned CIMD client needs every callback in its document to be permitted, including during refresh.** Before removing a callback from the pin, have the client remove it from the document and allow cached copies to expire. Refresh stops when the client is blocked, removed from a restricted list, loses its last permitted callback or no longer meets its authentication and metadata requirements. Removing a CIMD pin in open mode lets the document determine the callbacks and keys.

To exclude a host, set `"blockedHosts": ["client.example.com"]` and restart the gateway. Use exact lowercase host names without ports or paths. The list applies to client identifier and callback hosts in both modes. An existing access token can still be used until it expires or the connection is disconnected.

Each `cimd` entry has the client's `id`, its `redirectUris`, and an optional `jwksUri`. Every callback in the client's document must be listed. With `jwksUri`, the document must declare that key URL and `private_key_jwt`, and the client must sign each token request in either mode. A callback list alone leaves the choice of methods and keys to the document.

### Checks on a client document

- The canonical `client_id` URL is at most 1,024 characters and uses HTTPS on port 443 with a DNS host name and a path other than `/`. It has no credentials, query, fragment or dot segments, and is compared as written. A URL on the gateway's own origin is refused.
- The gateway reads the document over HTTPS from a public address, without following redirects or sending cookies. It excludes private and special-purpose addresses, connects to the selected IP and verifies the certificate against the original host name. If a network failure prevents the TLS connection, the gateway can try one public address from the other IP family using the same DNS results. It stops on a connection refusal or certificate error. A document is limited to 5 KiB, a key set to 16 KiB, and each read to three seconds including both connection attempts.
- The document must name the same `client_id`, carry a `client_name`, and offer the authorization code grant.
- `token_endpoint_auth_methods_supported` lists the client's methods in any order. When present, it must explicitly include `none` to allow unsigned requests. The singular `token_endpoint_auth_method` is a preference and must appear in the list if both fields are present. Without a list, the singular method applies and defaults to `none`.
- A client offering `private_key_jwt` must supply exactly one of a same-origin `jwks_uri` or an inline `jwks`. A client offering only this method must sign every token request. Both inline and fetched key sets must contain a usable RS256 or ES256 verification key. A verification key needs a nonempty `kid` unique within its algorithm. RS256 and ES256 keys can share an ID. The gateway ignores missing, empty or ambiguous IDs and unrelated public keys and refuses sets containing private or symmetric key material.
- For a client offering both methods without a key pin, an exchange with `client_id` and neither assertion field selects `none`. Supplying either `client_assertion` or `client_assertion_type` requires both fields and a valid, fresh signed assertion. Empty, incomplete, invalid or replayed assertions fail. The token endpoint refuses `client_secret` and the `Authorization` header.
- Each code is single-use and expires after at most five minutes. Exchange requires the S256 PKCE verifier, the original callback and the exact `resource`. Refresh requires the same resource and authentication method as the exchange, including after rotation. Switching methods requires new consent.
- Refresh tokens rotate on use. A retry with the same refresh token and scope within 30 seconds returns the same replacement while it is current. Signed clients must send a fresh assertion for each retry. Each grant allows 8,191 successful rotations in a rolling 24-hour period. The gateway keeps up to 8,192 pairs including the current pair. It retains consumed pairs for at least 24 hours and until the access token expires. At the limit, the gateway returns HTTP `429` with `temporarily_unavailable`. Wait the number of seconds in `Retry-After` and retry with the same refresh token. Reusing a retained refresh token after the retry window revokes the grant. Older pairs are discarded and cannot be used or trigger revocation.
- A callback is either an HTTPS URL on port 443 or a loopback URL (`http://127.0.0.1`, `http://[::1]` or `http://localhost`). Custom schemes and callbacks on the gateway's origin are refused. Every non-loopback CIMD callback must share the origin of the `client_id` and match exactly. For loopback the scheme, host, path and query must match, with only the port allowed to vary. Code exchange requires the actual callback used at authorization, including its port. DCR always requires a listed callback, including for loopback.

Valid documents and key sets are cached for the time their `Cache-Control` header allows, between five minutes and 24 hours. The five-minute minimum also applies to `no-store` and `no-cache`, so a removed callback or key can stay accepted for up to five minutes. Failed reads and invalid documents are never cached. During a temporary outage, refresh can use the last valid copy until it is 24 hours old. When a required read fails temporarily, the gateway returns HTTP `503` with `temporarily_unavailable` and leaves the grant available for retry. A missing or invalid document returns `invalid_client`. An unknown or ambiguous signing key can trigger one more read. A cached key set must be at least a minute old for this read.

### Consent page

During HTTPS connection, sign-in renewal or a switch to HTTPS, the same browser can send the same successful `GET /oauth/renderer/callback` twice while verification is in progress. Both requests must have the required valid cookies and the exact same URL, including `state` and `code`. The gateway exchanges the code once and checks the Renderer identity and account even if the first request disconnects. The original timeout still applies.

Each waiting request can display the same review page. The user must still confirm the change. The gateway discards the shared response when verification finishes. A later visit to the callback, a denial or an expired request cannot reopen the review.

The consent page names the host of the `client_id` URL for a CIMD client and always names the host the browser returns to. The client's self-declared name appears only as a secondary label marked as not verified. When the callback is a loopback URL, the page warns that the connection goes to an app on this computer. The gateway asks for consent on every authorization. The connection list shows the CIMD host for each approved app. The `public_mcp_gateway.oauth_consent` journal event records only the client host.

### Limits

- `/oauth/register` accepts up to `GATEWAY_REGISTRATIONS_PER_IP_MINUTE` requests per caller address, a body of up to 8 KiB, ten callbacks of up to 2,048 characters each and a client name of up to 100 characters. `GATEWAY_MAX_REGISTRATIONS` limits stored registrations.
- `/oauth/authorize` accepts up to `GATEWAY_AUTHORIZATIONS_PER_IP_MINUTE` requests per caller address (default 30). One caller address can hold up to `GATEWAY_MAX_PENDING_PER_IP` unfinished consent, sign-in renewal and connection change requests together (default 8), and `GATEWAY_MAX_PENDING` limits them in total.
- Document and key reads share limits of six per client, 12 per host and 120 overall per minute, with up to eight simultaneous reads. The gateway retains at most 256 documents and 64 key sets. Clients listed under `cimd` and all other clients each have their own set of these limits. For clients that are not listed, one host can have four simultaneous reads, 16 retained documents and eight retained key sets. Concurrent requests for one document share a read.
- Host names of listed clients are resolved by the operating system, including `/etc/hosts`. A lookup that outlasts the request deadline still counts toward the simultaneous reads until it finishes. Other client host names are resolved only through the DNS servers in `/etc/resolv.conf`, and their lookups end with the request.
- The example keeps 64 pending approvals and 200 registrations. The gateway stores up to 4,096 unexpired client assertion hashes for listed clients and another 4,096 for all other clients, with up to 256 per host among the latter. At a limit, token requests return HTTP `503` with `temporarily_unavailable` until earlier assertions expire.

The caller address comes from the `X-Real-IP` header, and IPv6 callers are grouped by `/64`. The reverse proxy must overwrite this header. Requests without it are refused by the registration and authorization limits.

## Changing the connection method

For a new HTTPS connection, the gateway adds optional scopes beyond the app’s request only when discovery advertises `renderer_permission_choices`. With a code, the Renderer and agent negotiate the offer through the control channel. For a new code connection with an older agent, Renderer offers cancellation only when requested, unchecked by default. Deletion stays unavailable. If the agent cannot offer any requested permission, a compatible agent can still claim the code before it expires. The attempt counts toward the usual limits. Update all components if a choice is missing. The gateway reviews the actual Renderer grant and returns the granted `scope` in the token response. Refresh, sign-in and method changes cannot add permissions. To add one, connect again.

`tools/list` and `get_renderer_capabilities` filter operations by the token, current authorization and the permissions reported after local grant and account checks. The gateway checks once per operation list on both HTTPS and Agent connections. Older peers can omit the grant report. In that case only the original permissions can fall back to stored approval. A capability reply without an operation list needs no extra check. Calls enforce permissions independently. Reload a cached tool list after reconnecting. The stateless routes send no list-change notifications.

Both routes identify the installation by its Renderer instance ID and pinned Ed25519 public key. HTTPS verifies the installation signature over a fresh challenge, origin, local user ID and grant, then checks the same user ID with `get_profile`. Agent enrollment binds a separate agent key to that installation. The authenticated agent returns the signed-in Renderer user ID with the code claim and confirms it with the pairing nonce and approved permissions. The gateway maps the pair of instance ID and local user ID to one stable profile. If the authenticated `get_profile` response includes a `displayName`, the gateway can show it on the review page and save it in that profile on confirmation. An ID alone is sufficient. The name never grants access. A hostname, client name or agent key alone cannot establish that identity.

In the browser that approved the connection, open `/oauth/connection` and choose **Change connection method** on an active connection. For an agent, enroll it on the same installation first, then enter the code in Renderer and check the approval at the gateway. For HTTPS, enter the public address, for example `latex.example.com`, choose **Continue** and sign in to Renderer. Review the connection, old and new methods, account and permissions. Confirm only if they match. If verification fails, check the installation ID and key configuration, sign-in account and requested permissions. Start again if the approval expires or the gateway restarts.

The existing route remains active until confirmation. Before switching to an agent, the gateway checks the approved grant, account and permissions through the agent’s file connection. Wait for Renderer to acknowledge approval before confirming. If the check fails, make sure Renderer is up to date and the agent is connected, then start again.

The gateway changes the route and local grant in one transaction. It keeps the connection ID, profile, public client tokens and original deadline. Each token retains only the permissions it shares with the new grant. Existing object references still resolve on the same installation. Check the status of a pending Job there before starting another render. The gateway never resubmits a write as part of the change. Downloads can continue on the new route with read permission. With render permission, retry an accepted native upload using the same request state and arguments. Agent attachment handles stay on their original socket and stop serving data when the route changes.

Agent revocations use the normal heartbeat and reconnect queue for up to 30 days from the switch or disconnection, even if the public connection expires sooner. The gateway tries to revoke the old HTTPS grant after commit. It also retires unused approvals on cancellation or expiry. Sealed HTTPS credentials awaiting cleanup cannot serve requests. Startup and hourly cleanup retry up to 16 due HTTPS revocations per run for up to 30 days. If `public_mcp_gateway.https_revocation_pending` persists, check Renderer availability and the gateway credential keys. Revoke the unused authorization in Renderer if necessary.

If the gateway cannot save new HTTPS credentials for cleanup, it tries to revoke them immediately. If you see `public_mcp_gateway.https_revocation_failed`, revoke the unused authorization in Renderer. The gateway has no saved credentials for a retry.

The gateway adds optional `switch_pairings` and `switch_https_revocations` tables when opening a version 5 database. Before returning to v1.7.8, finish or cancel pending changes, allow cleanup to run and check for outstanding HTTPS revocations. The earlier gateway ignores both tables and cannot retry these deliveries. It also ignores the optional `client_assertion_hosts` table and still refuses every assertion recorded before the rollback. It can use the committed routes and permissions without a database conversion. Follow the client file rollback instructions below.

## ChatGPT attachment imports

A ChatGPT import accepts one TeX ZIP or 2–100 loose files. For loose files, specify `entrypoint` when several are TeX files. For a ZIP, omit `entrypoint`. A separate inspection request takes one PDF up to 20 MiB. The Renderer may enforce lower limits. The ten-file limit for native uploads below applies to a different transfer method.

| Connection | Fetching service and setting | Unset | Empty |
| --- | --- | --- | --- |
| Direct Remote MCP or gateway over HTTPS | Renderer, `REMOTE_MCP_FILE_ORIGINS` | Disabled | Disabled |
| Outbound agent | Gateway, `GATEWAY_FILE_ORIGINS` | Only `https://files.oaiusercontent.com` | Disabled |

OpenAI does not document stable file delivery hosts. They can change, so an exact list can stop working with `ATTACHMENT_ORIGIN_INVALID`. For ChatGPT the practical choice is `GATEWAY_FILE_ORIGINS=*` for the agent or `REMOTE_MCP_FILE_ORIGINS=*` for HTTPS. With `*`, an authorized signed-in user can cause the fetching service to retrieve public HTTPS URLs within the limits below.

Use `*` alone or a comma-separated list of exact HTTPS DNS origins on port 443. A mixed list prevents startup. Restart the fetching service after changes and test both a ZIP import and a PDF inspection. The [verification tool](../DEPLOYMENT.md#attachment-imports-from-host-urls) `verify_attachment_delivery_origin` is available only on a direct connection and is unnecessary for `*`. Keep signed URLs and attachment hostnames out of logs.

Both modes reject IP literals, credentials, fragments, non-public addresses and known Renderer and gateway names. The gateway checks its own public name before forwarding HTTPS imports. For agent imports it also checks stored HTTPS routes for the same installation. An agent alone does not advertise a Renderer hostname. If services run separately, set `RENDERER_PUBLIC_URL` on the gateway or `GATEWAY_PUBLIC_ORIGIN` on the Renderer to exclude a public name otherwise unknown there. The Renderer also checks `PUBLIC_ORIGIN` and any configured `RENDERER_RELAY_GATEWAY_ORIGIN`. Name checks cannot identify unconfigured aliases.

The agent signs the optional `attachmentRelay: 1` capability on the existing file socket. The gateway returns `agent_upgrade_required` for an older agent. An updated agent returns `GATEWAY_UPDATE_REQUIRED` for an older gateway. Upgrade the agent and its local Renderer together. Other operations, including native uploads, retain their existing protocol.

Only an authenticated `import_source_attachment` or `request_attached_pdf_inspection` call with `mcp:render` can allocate handles. The gateway replaces each supplied URL with a random handle tied to that call and socket. The local Renderer checks the grant and file limits before requesting bytes. The gateway checks the active authorization on each read. The first read starts a single HTTPS request to a pinned public address with certificate verification against the original host. Redirects, range responses, encoded bodies and incomplete HTTP framing are refused. ZIP and PDF responses may omit the media type or use a generic octet stream. Explicit types must match the requested format. The Renderer validates the actual file contents.

- One attachment call runs per agent transport. Its chunk buffers count toward the response budget. A cancelled DNS lookup keeps its attachment slot until resolution finishes. Busy calls return `gateway_busy`.
- `GATEWAY_MAX_SOURCE_BYTES` limits the combined bytes in one call (20 MiB in the example). The Renderer's own ZIP, individual file, extraction and PDF limits also apply. A batch of loose files shares one retrieval deadline, as does a single ZIP or PDF. The [Renderer deadline](../RESOURCE_LIMITS.md#attachment-imports-and-pdf-inspections) and the agent relay deadline each default to 45 seconds. `GATEWAY_TIMEOUT_MS` and the agent operation timeout also bound the complete call.
- The Renderer pulls sequential chunks of up to 128 KiB, one at a time. Allow at least 176 KiB for a base64 reply with framing in both socket limits. While a write is pending the gateway stops reading beyond bounded stream and socket buffers. It keeps no file, database record, body log or retry cache. Cancellation, a socket change or the end of the tool call releases the handles and stops retrieval.
- A separate final reply carries the total length and SHA-256. The Renderer checks both before publishing a Source or accepting a PDF for inspection. An expired link returns `ATTACHMENT_EXPIRED`. Check `get_source_attachment_status` with the original idempotency key before repeating an uncertain Source import.

## Native upload visibility

The gateway reads these settings once at startup. Invalid combinations prevent startup.

- `GATEWAY_NATIVE_UPLOADS` accepts `off` (default), `test` or `on`. Use `off` to hide native intake, `test` to offer it only to listed gateway profiles and `on` to offer it to all profiles. Every mode still requires `mcp:render` for uploads.
- `GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS` defaults to empty and must stay empty for `off` and `on`. For `test`, enter one or more distinct IDs separated by commas without spaces. Each ID starts with `profile_` followed by 32 lowercase hexadecimal digits. Call `get_profile` over the authenticated gateway connection for each test account and copy `structuredContent.id`. Direct connections return a different ID. Display names and client-supplied fields cannot grant access.

Only `import_attached_source_files`, `import_attached_tex_zip` and `inspect_attached_pdf` depend on this setting. With all permissions the gateway currently lists 74 tools by default and 77 with native intake. Check the actual `tools/list` for each connection. On MCP 2026-07-28 its cache scope is private with a zero lifetime. The gateway also filters the files upload capability and the operation list in `get_renderer_capabilities`. Hidden tools respond like unknown names. Native downloads and the host-URL tools `import_source_attachment` and `request_attached_pdf_inspection` keep their own requirements. Hosted file transfers require directory publication, file host approval and an eligible account even in test mode.

Before a restart, pause new reservations and let pending PUTs and completion retries finish on the same process. Allow up to 20 minutes for one file or 75 minutes for several, plus five minutes for completion after the target expires. Wait for active calls to finish. In-memory state cannot move between processes or survive a restart. While the process lives, a previously accepted transfer can finish with the same active authorization, arguments and request state even if the profile is no longer eligible. After an interruption check for an accepted result before starting again.

For `ATTACHMENT_UNSUPPORTED`, ask the server administrator to enable attachments. For `SVG_NOT_RETRYABLE`, check that PDF generation succeeded and SVG generation failed. For `RETENTION_CONFLICT`, check the rule and current holds. Pinning needs individual mode and an unheld result. Release requires an existing hold. To change a result’s expiry, choose an available, unprotected result that is no longer in use.

## Backups and deployment

Use a private backup directory and an age recipient dedicated to the gateway. Keep the credential encryption and token derivation keys with the gateway's separately managed secrets. After a successful backup, the backup task removes encrypted backups at least seven days old. When restoring a backup with incomplete revocation history, keep the saved profile IDs and require new user approvals before accepting commands. Disable restored agent transports and register fresh agent keys with the installations' existing identity keys. Never replace the Renderer DB with a gateway backup.

## Privacy and data handling

The gateway handles tool requests, results and file bytes in transit. It does not persist document, attachment, or artifact contents. The selected Renderer retains those files. Your AI service handles the content it sends and receives under its own terms.

The gateway stores connection and authorization identifiers, the mapping to your Renderer profile, and encrypted credentials for HTTPS connections. Disconnect or forget a connection at `/oauth/connection`. This leaves your documents on Renderer. For privacy questions or requests to remove connection data, email <contact@n624.jp>.

The deployed reverse proxy, monitoring, and crash handling must preserve the same data boundary as the application. Keep request bodies, downloads, secrets and protected URLs out of persistent logs and caches.

Before upgrading, save the current client file and back up the database. The gateway uses the same version 5 database as v1.12.0. Existing signed CIMD, public CIMD and DCR codes and refresh grants keep their original method and deadlines without new consent. Before rolling back to v1.12.0, allow five minutes for outstanding codes to expire. That release cannot redeem new codes issued for both methods or refresh an unsigned grant while the document also declares signing. Registrations from earlier releases keep their seven-day retention period. To return to v1.7.8, restore its client file before restarting that version. It expects both allowlists and a key URL for each CIMD entry. It can use the same version 5 database but cannot serve new unsigned CIMD clients. Rolling back to a gateway release with an older schema requires a pre-upgrade backup. Use the recovery procedure below to handle authorizations when restoring it.

## Install the gateway on a prepared host

For the project-operated gateway, set `GATEWAY_PUBLIC_ORIGIN=https://latex-mcp.n624.jp` and set the reverse proxy's `server_name` to `latex-mcp.n624.jp`. Use a certificate that covers this hostname at the origin and bypass the Cloudflare cache for the entire hostname. Verify `/health` and OAuth discovery through Cloudflare before registering `https://latex-mcp.n624.jp/mcp` with clients.

1. Install a compatible Renderer release that includes the gateway build. Create the dedicated system account and group `latex-renderer-mcp-gateway` without a login shell. Give this account read access to the gateway configuration. The service units use the Renderer group to read the signed release files and make the Renderer's configuration and data directories inaccessible inside the services.
2. Copy [the environment example](../deploy/public-mcp/gateway.env.example) to `/etc/latex-renderer-mcp-gateway/gateway.env`. Generate four independent 32-byte base64url keys for refresh, pairing, protected references, and downstream credential encryption. Keep key files readable only by the gateway account and root. Copy [the client example](../deploy/public-mcp/clients.json.example) to `GATEWAY_CLIENTS_FILE` and choose its `mode` as described under [OAuth clients](#oauth-clients). Only list DCR callback URLs and CIMD metadata and key URLs that you have verified. Review the example resource limits for the host before enabling public traffic.
3. Host preparation and managed upgrades install the gateway unit and its journal policy. For a manual installation, copy [the journal config](../deploy/systemd/journald@latex-renderer-mcp-gateway.conf) to `/etc/systemd/` and [the gateway unit](../deploy/systemd/latex-renderer-public-mcp-gateway.service) to `/etc/systemd/system/`. Run `sudo systemctl daemon-reload` before starting the gateway. For a manual upgrade, replace both files, reload systemd, then run `sudo systemctl try-restart systemd-journald@latex-renderer-mcp-gateway.service` and `sudo systemctl try-restart latex-renderer-public-mcp-gateway.service`.
4. Bind the application to loopback and terminate TLS at your reverse proxy. The [nginx example](../deploy/reverse-proxy/public-mcp-gateway.nginx.conf.example) passes the exact host, replaces the client IP header and enables WebSocket upgrades. Apply equivalent request and response buffering, cache, access log and error log rules at every proxy or CDN layer. Check `/health` and the OAuth discovery endpoints over HTTPS.

   When Cloudflare proxies the hostname, configure nginx's [real IP module](https://nginx.org/en/docs/http/ngx_http_realip_module.html) before using the caller limits. Follow [Cloudflare's visitor IP guidance](https://developers.cloudflare.com/support/troubleshooting/restoring-visitor-ips/restoring-original-visitor-ips/) to authenticate traffic from your zone at the origin. Set `real_ip_header CF-Connecting-IP;` and add `set_real_ip_from` only for the current [Cloudflare IPv4 and IPv6 ranges](https://www.cloudflare.com/ips/). Keep those ranges up to date. Keep `proxy_set_header X-Real-IP $remote_addr;` so the gateway receives the restored address. Verify that requests from two different networks reach the gateway with distinct visitor addresses. Otherwise, callers sharing a proxy may share one limit.

5. Install the backup unit and timer if this gateway will hold active connections. Install `age` and supply a recipient file. Keep the corresponding private identity separately from the VPS. The timer backs up only the gateway database and removes backups older than seven days after a successful backup.

For ChatGPT, confirm the redirect in the MCP settings. The stable DCR callback is `https://chatgpt.com/connector_platform_oauth_redirect`. The [client example](../deploy/public-mcp/clients.json.example) pins `https://chatgpt.com/oauth/jwks.json` for the exact client ID `https://chatgpt.com/oauth/client.json`. That client must sign every token request. A portal client such as `https://chatgpt.com/oauth/<id>/client.json` has a separate ID. In `open` mode, an unlisted portal client that offers both methods can exchange with or without a signature. In `restricted` mode, list the exact ID and approved callbacks. Adding `jwksUri` requires signatures in either mode.

Keep the origin listening on loopback and configure the reverse proxy to overwrite the client-address header used for the registration and authorization rate limits.

Hosted Claude can connect with CIMD as the public client `https://claude.ai/oauth/mcp-oauth-client-metadata` and returns to `https://claude.ai/api/mcp/auth_callback`. It can use CIMD even when dynamic registration is selected, so a `dcr` entry alone is insufficient. An `open` gateway accepts it without an entry. A `restricted` gateway needs the `cimd` entry without `jwksUri` shown in the client example. The gateway challenges for `mcp:read mcp:render` on the first request. Claude Code normally uses the installation's direct MCP connection. An `open` gateway also accepts its loopback callbacks.

`get_project_revision_downloads` reports the delivery modes for the exact revision's TeX ZIP, matching PDF, production manifest and any saved quality report. Open `protectedFallback.url` in the browser that approved the Renderer connection. Both HTTPS and agent connections use that browser's approval and recheck Renderer access during the download. The link has its own `linkExpiresAt`. Repeat the tool call for a fresh link while the underlying component is still available. `get_renderer_capabilities` reports the gateway byte limit. If a file exceeds that limit, use the Renderer Web app.

Signed gateway links for programmatic PDF and Source ZIP downloads are returned in `downloadUrl` for clients using HTTPS links. `protectedFallback.url` uses browser approval. Manifest and report browser downloads through the agent transport require an agent that advertises production downloads. An older agent returns `agent_upgrade_required` in the affected components' `fallbackUnavailableReason`.

Direct Remote MCP links use the installation's owner sign-in. Its manifest and quality report fallbacks identify the corresponding entry in the protected bundle ZIP. A saved Source ZIP is retained by the revision and has no fixed expiry while that revision exists. Manifest resources and evidence download links include the advertised digests. Repeat `get_project_revision_downloads` if a link returns `EXPORT_DESCRIPTOR_STALE`.

`get_render_artifacts` reports each published Job artifact's size, digest, expiry and delivery modes. Check `deliveryModes` before using `resourceUri`. The URI is preserved for existing clients even when the artifact exceeds `inlineMaxBytes`, which is the Renderer's MCP resource limit. The gateway lists `mcp_resource` when the Renderer confirms support and the encoded reply fits the gateway's response limit. Direct Remote MCP returns a digest-bound download link for files served by the signed-in Renderer Web app. The gateway offers PDF and PNG preview downloads within its advertised byte limit. The browser link requires the approval session, and negotiated native file downloads are listed separately. Call `get_render_artifacts` again to renew a gateway browser link or refresh a stale digest. When the gateway cannot transfer an artifact, use the Renderer Web app.

`get_render_artifacts` also accepts the `sourceId` of an owned one-off Source, with an optional `path` for one file. It needs `mcp:read`. The gateway downloads it in chunks through the `one_off_source` target. Chunks of one HTTP transfer share a transfer ID, for which the Renderer checks the owner, expiry and SHA-256 and holds one Source lease. The Renderer's limits of two transfers per owner, eight in total and ten minutes each apply. Exceeding them returns HTTP `429`, and an expired or deleted Source returns HTTP `410`. The gateway closes the transfer when the client stops, and the Renderer closes it after two minutes without a request. The Renderer checks the digest again before it sends the last chunk. A failed transfer ends the connection early.

Agents sign the optional `sourceDownloads` capability on the file socket when the gateway offers it. The gateway returns `renderer_upgrade_required` if the agent or the Renderer does not support one-off Source downloads. Upgrade the agent and its local Renderer together. An older gateway keeps offering Job artifacts from an updated Renderer without these downloads.

## Hosted Claude release

- Edit only the [source plugin](../integrations/latex-renderer/README.md). Before tagging, update [its manifest](../integrations/latex-renderer/.claude-plugin/plugin.json) to match the root package version, then run `pnpm build:claude-directory` and commit the regenerated folder with the version bump. Use `pnpm build:claude-directory --check` to verify it. `pnpm build:authoring-plugin` still builds the Claude ZIP from the source plugin, uses its manifest and connector URL for the public ChatGPT ZIP, and builds the direct-connection authoring ZIP. The release workflow checksums and attests each archive.
- Submit `integrations/claude-directory` on `main` to the Claude plugin directory. Submit the connector separately under the same publisher, using the fixed URL `https://latex-mcp.n624.jp/mcp` from `.mcp.json` in both submissions. Installing the plugin and authorizing the connector are separate actions.
- The bundle's 512 px PNG uses the [site favicon](../apps/admin-web/public/favicon.svg). Re-export it if that artwork changes.
- The gateway offers up to ten native downloads per reply, including available PDFs, PNG previews and saved TeX ZIPs, on MCP revision `2026-07-28` when the call declares the files download capability. It uses the existing authorized HTTPS download path for both Renderer transports. Download URLs expire after ten minutes by default. Repeat the original read operation to reissue expired links. Verify delayed and resumed retrieval in hosted Claude before deciding whether the operator should adjust the lifetime.
- Native intake on the same MCP revision supports one TeX ZIP, up to ten nonempty loose Source files per operation, or one PDF for inspection. It requires the call's upload capability and an updated Renderer. The Renderer reserves all files in a batch together. The gateway streams bounded chunks to the selected Renderer and keeps expiring upload receipts and completion results in memory. Retrying an identical PUT within the target lifetime or a cached completion within the request-state lifetime recovers a lost response. Incomplete uploads expire on the Renderer. After a gateway restart, start a fresh upload. Poll `get_attached_pdf_inspection` with the returned reference and digest.
- Forward `PUT /uploads/` through the gateway proxy with buffering and logging disabled. Match its request size limit to `GATEWAY_MAX_SOURCE_BYTES`. Single-file targets last 20 minutes and multi-file targets last 75 minutes.
- A custom connector can test OAuth and tool calls. Native uploads and downloads need a directory-linked connector, Anthropic approval for `latex-mcp.n624.jp` as a file host, and an eligible account with file transfers enabled. The release workflow, hosted end-to-end acceptance with both Renderer transports, host and account approval, directory review and publication still need verification.

See the [Claude publishing guide](https://claude.com/docs/directory/publish) and [file transfer requirements](https://claude.com/docs/connectors/building/files).

## Monitor credential cleanup

The gateway service sends its operational logs to the dedicated `latex-renderer-mcp-gateway` journal namespace. Journald enforces seven-day retention at journal-file granularity with daily rotation. Entries written before the namespace was installed expire under the host's default journal policy.

Set `MaxRetentionSec` in the `[Journal]` section of a local drop-in under `/etc/systemd/journald@latex-renderer-mcp-gateway.conf.d/` to override the seven-day default. Restart the namespaced journal after changing its configuration.

```sh
sudo journalctl --namespace=latex-renderer-mcp-gateway -u latex-renderer-public-mcp-gateway.service
```

The gateway request log includes a request ID, method category, fixed route label, status and duration. It skips successful health checks and omits query strings, headers, request and response bodies, and download contents. A failed download stream reports a fixed error message so upstream error details stay out of the journal.

For OAuth errors the `public_mcp_gateway.request` event includes a fixed `oauthReason`. `assertion_required` means the document or a key pin requires signing. `invalid_assertion` covers failed verification. `unsupported_credentials` indicates a disallowed credential. `redirect_mismatch`, `code_rejected` and `refresh_rejected` identify the failed grant check. Other refusals use the OAuth error name. The reason adds no client values or exception text to the log and does not change the HTTP response.

For HTTP 4xx and 5xx on `/mcp`, the same request event includes `mcpReason`. Use the gateway `requestId` to correlate it with the response. A JSON-RPC error returned with HTTP 200 does not add these fields.

| `mcpReason` | Meaning |
| --- | --- |
| `header_mismatch` | A required header was absent, malformed or disagreed with the body. When the SDK identifies the check, `mcpHeader` is `MCP-Protocol-Version`, `Mcp-Method` or `Mcp-Name`. |
| `unsupported_protocol_version` | The requested protocol revision failed the version check. |
| `missing_envelope_key` | The SDK reported a missing request envelope field. `mcpEnvelopeKey` identifies the first reported key if it is `_meta`, `io.modelcontextprotocol/protocolVersion` or `io.modelcontextprotocol/clientCapabilities`. |
| `missing_client_capability` | The call requires a capability the client did not declare (`-32021`). This can produce HTTP 400 before any Renderer operation. |
| `body_too_large`, `unreadable_body`, `invalid_json` | The request exceeded the size limit, could not be read or could not be parsed as JSON, respectively. |
| `invalid_message`, `invalid_params` | The JSON-RPC message or parameters failed validation. |
| `unauthorized`, `forbidden`, `method_not_allowed`, `not_acceptable`, `unsupported_media_type` | HTTP 401, 403, 405, 406 or 415, respectively. |
| `request_rejected`, `server_error` | Other HTTP 4xx or 5xx, including failures outside the SDK. Check any existing `capacityRefusal` on the same event. |

`mcpErrorCode` is the numeric JSON-RPC response code when recognized (`-32700`, `-32600` through `-32603`, `-32000`, `-32001`, `-32020`, `-32021`, `-32022`). SDK errors can bypass the error callback. The gateway checks only the first chunk of an SDK JSON error response, up to 16 KiB. Split, oversized or unrecognized errors can leave only HTTP details.

`mcpMethod` and `mcpProtocolVersion` describe recognized **request headers**. On a mismatch the body may differ. The method labels cover `initialize`, `notifications/initialized`, `notifications/cancelled`, `ping`, `server/discover`, `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, `resources/read`, `resources/subscribe`, `resources/unsubscribe`, `prompts/list`, `prompts/get`, `completion/complete`, `logging/setLevel` and `subscriptions/listen`. Revision labels are `2024-10-07`, `2024-11-05`, `2025-03-26`, `2025-06-18`, `2025-11-25` and `2026-07-28`. Unknown or unavailable labels are omitted. The gateway never logs raw header values, SDK error text, tool arguments or client identifiers.

Cleanup runs at startup and hourly. Each run writes one JSON log entry with the event `public_mcp_gateway.cleanup`, its `startedAt` timestamp and a `status` of `ok` or `failed`. `GET /health` is reachable from the internet, so it reports only readiness; read cleanup results from the log.

On success, `expiredRecordsRemoved` counts expired credential and related records deleted directly by cleanup, and `expiredConnectionsRemoved` counts connection authorizations removed after their retention period. `dcrRegistrationsReclaimed` counts DCR clients deleted by this run. `dcrRegistrationsUsed` and `dcrRegistrationCapacityRemaining` report occupied and free DCR slots at the end of the cleanup transaction, based on `GATEWAY_MAX_REGISTRATIONS`. Registration can also reclaim expired clients between cleanup runs. A failed run reports its timestamp and status.

Registration and cleanup retry SQLite lock acquisition for up to five seconds. If registration cannot write, `/oauth/register` returns HTTP `503` with `temporarily_unavailable`.

## Enable a Renderer connection

On the Renderer host, open **HTTPS relay** in `sudo n624-latex server setup --web` or `--cui`. Check the public address, choose **Turn on HTTPS relay** or **Turn off HTTPS relay**, review the change and approve it. The same operations are available from the command line.

```sh
sudo n624-latex server ai https status --json
sudo n624-latex server ai https enable --json
sudo n624-latex server ai https enable --approval ID --json
```

Replace `ID` with the approval from the preview. Use `disable` in both commands to turn the relay off. After an interruption, run `sudo n624-latex server config recover` and check status again.

Setup checks only the configured `PUBLIC_ORIGIN` over HTTPS on port 443. It expects a public DNS address, a valid certificate, the Renderer 401 challenge at `/mcp` and matching metadata at `/.well-known/oauth-protected-resource/mcp`. The Bearer challenge in `WWW-Authenticate` must include a single `resource_metadata` parameter with the exact HTTPS URL of that metadata endpoint. A parameter on another challenge does not count. Redirects and proxy sign-in pages fail the check. Both paths must work from the host before enabling the relay. Check external access separately if your network filters incoming traffic. You can turn the relay off even when the address is unreachable.

Setup normally restarts Remote MCP and verifies the running process. If Remote MCP is already stopped or failed and setup confirms there is no main process, it saves the disabled setting and reloads the unit definitions without starting the service. The JSON preview lists no services to restart (`units: []`). Both the preview and the applied result include `offline: true`. The relay will be off at the next start. The `enabled` field describes the saved setting and `reachable` describes the public address check. If the unit state is unclear or the restart plan changes, check the service and review a new preview.

Setup shares the agent’s Ed25519 key and ID in `/etc/latex-renderer/chatgpt/`. It adopts an existing `instance-id`, `instance.pem` and matching Remote MCP drop-in such as `20-public-https-relay.conf`. Keep that directory private to root. If the pair is incomplete or inconsistent, restore the original files. The managed switch lives in `latex-renderer-remote-mcp.service.d/90-renderer-relay-https.conf`. Turning it off keeps the identity and the outgoing agent. Updates and data restores keep the host’s setting. Back up the host configuration separately for a replacement host.

Under **Connect by address** on the gateway authorization page, enter the host name (for example `latex.example.com`) or paste the HTTPS page URL you normally open. The gateway uses the HTTPS origin on port 443 and adds `/mcp`. Choose **Continue**, check the account at the top right before approving in Renderer, and confirm the connection back at the gateway. The same browser can later disconnect each grant at `/oauth/connection`.

If the gateway reports that HTTPS sign-in is required, open `/oauth/connection` in the browser that approved the connection and choose **Sign in again**. Approve the original account and permissions in Renderer and confirm the sign-in at the gateway. The connection retains its existing profile, permissions, and original expiry. To connect a different account or replace an expired grant, start a new OAuth connection in the MCP client.

The HTTPS connection page shows the last successful contact in UTC. Verified sign-in, successful tool or resource responses, and successful download metadata responses update this time. The display reflects observed traffic and the gateway does not poll the Renderer.

The gateway shows **Under maintenance** when an authenticated HTTPS relay response reports an active Renderer maintenance mode. A later response reporting normal operation clears the state. Tools declined by the lighter maintenance modes over HTTPS return `renderer_maintenance`. An emergency stop returns HTTP 503 with `error.code` set to `LOCKDOWN` over HTTPS or the outbound agent, including for reads, attachment uploads and download links. Earlier gateways or agents may report the Renderer as unavailable. Wait for the operator to lift the stop before trying again. Renderer still permits operations allowed by its current mode. An unreachable listener or a generic upstream error provides no maintenance signal. The gateway browser pages use the browser’s preferred supported language.

The internal `check_renderer_availability` reply can include an opaque `generation` string alongside `available: true`. The initial generation is the empty string. A change during a transfer confirms a stop even if service has resumed. Uploads and downloads wait for their own pending probe before sending the next chunk request. Busy, timed-out or unsupported probes leave local replies and transfers alone. The Renderer still enforces access on each operation. Without two valid generation readings, a stop between checks may go undetected.

After Renderer setup, use `sudo n624-latex server ai` with one of the options below. The earlier name `server chatgpt` still works for these operations. Registration prepares the files for the service. Install and start the service separately.

- **Skip for now** in Web setup, or run `sudo n624-latex server ai --skip` from the terminal. The setup can finish offline and the Renderer is ready for direct use.
- **Connect** with `sudo n624-latex server ai --connect https://gateway.example.com`. This enrolls the agent and writes its configuration under `/etc/latex-renderer/chatgpt`. Registration reuses the existing installation identity.

If an earlier version stopped during the first enrollment after writing only `instance-id`, retry the same `--connect` command after upgrading. If the enrollment lock remains, first confirm that no enrollment is running, then remove only the empty `.enrollment` directory. Setup keeps the original ID and creates the missing `instance.pem` once. You can retry again if registration fails.

This recovery requires the original private ID file (mode `0600`, one ID followed by a newline). Agent files, including pending files, or a Remote MCP service drop-in can indicate a previous installation and block recovery. If the host already used the agent or HTTPS relay, restore the original identity from backup. Keep any pending files for diagnosis. Never delete files to make an established installation look new.

Create the restricted service account `latex-renderer-mcp-agent`. Copy [the agent limits](../deploy/public-mcp/agent-limits.env.example) into that directory as `agent-limits.env`, and install the [Remote MCP drop-in](../deploy/public-mcp/remote-mcp-agent.conf.example) under `/etc/systemd/system/latex-renderer-remote-mcp.service.d/`. Install the optional agent unit. Reload systemd configuration, enable the agent and restart the Remote MCP service so that it reads the installation identity and local pairing settings. The Renderer socket starts the enabled agent. The agent connects out to the gateway and communicates with Renderer over loopback.

Users must be able to reach their Renderer in a browser, for example over the LAN or a VPN. Under **Connect with a code**, choose **Get a connection code**. The page shows the time left for approval, rounded up to whole minutes. If the code expires, restart the connection in the app to get a new one. Sign in to Renderer, enter the code at `/oauth/relay` and choose **Continue**. Review the request and choose **Approve access**. In the original browser choose **Check approval**, review the server, account and permissions, then choose **Confirm connection**. The local page also disconnects individual grants. Pairing and registration leave existing projects and files in place. Use `sudo n624-latex server ai --status` for the local service state and `--stop` to disable the local agent. Use `--retire-key` while connected to invalidate the agent key centrally and disable the service.

After key retirement, reconnect with `--rotate-agent-key` to enroll a replacement key, then run `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`. For routine key rotation, restart the agent after enrollment with `sudo systemctl restart latex-renderer-public-mcp-agent.service`.

Both transports appear under `/oauth/connection` in the browser that approved them. Disconnect takes effect at the gateway immediately. If an agent is unavailable, the gateway retries delivery of the revocation when that agent reconnects, for up to 30 days. Use **Forget connection** after disconnection or expiry to remove the approval and any now-unused profile information. A pending agent revocation retains only the identifiers necessary to deliver it. An HTTPS installation that cannot be reached during disconnect may still hold its original authorization. Revoke that authorization on the installation itself.

## ZIP upload limits

`get_renderer_capabilities` reports the selected Renderer's limits in `capabilities.sourceLimits`. `maxZipEntries` counts ZIP entries, including directories, and `maxExtractedBytes` limits the total extracted size in bytes. Older Renderers may omit these fields.

When `GATEWAY_MAX_SOURCE_BYTES` is lower than the Renderer's `sourceLimits.uploadBytes`, Public MCP also returns `capabilities.transportLimits.maxChunkedUploadBytes`. This is the gateway's maximum compressed ZIP size in bytes for `begin_source_upload`. `GATEWAY_MAX_BODY_BYTES` applies separately to each HTTP request, including its JSON and base64 encoding.

## Dispatch capacity

Edit `gateway.env` and restart the gateway. An existing `GATEWAY_MAX_OPERATIONS=2` still caps the whole process at two regular calls. Remove the line or raise it to 256 to use the new default. Explicit totals of 1 and 2 work with the other new settings omitted. Reduce or omit dependent settings when lowering a limit. Only the two active counts and the wait can be disabled. Use decimal integers. N is 9007199254740991.

| Setting | Default | Inclusive range | Purpose and memory cost |
| --- | --- | --- | --- |
| `GATEWAY_MAX_RESPONSE_BYTES` (R) | Required, example 25165824 | 1–2147483647 | Maximum upstream JSON or whole socket message, including framing. Larger messages require larger buffers. |
| `GATEWAY_MAX_BODY_BYTES` (B) | Required, example 8388608 | 1–N | Maximum individual MCP body including JSON. Parsed data can be larger. |
| `GATEWAY_TIMEOUT_MS` | 60000 | 1–2147483647 | Longer timeouts can retain more work. Dispatch uses at most 59000 ms to leave time for the SDK. |
| `GATEWAY_MAX_OPERATIONS` | 256 | 0–N | All regular calls share this limit. Each active call may hold input and a reply. Zero removes the total count. |
| `GATEWAY_MAX_OPERATIONS_PER_PROFILE` | 32, capped at max(1, total − 1) when enabled | 0–enabled total or N | Limits one profile's share of active memory across grants. Zero removes only this count. |
| `GATEWAY_QUEUE_WAIT_MS` | 10000, clipped to range | 0–half the dispatch timeout, rounded down | Waiting retains input. Zero refuses immediately. Each admission also uses at most half the remaining time. |
| `GATEWAY_MAX_QUEUED` | 16 | 1–N | Waiting operations, including parsed inputs and transfer chunks. |
| `GATEWAY_MAX_QUEUED_PER_PROFILE` | 4, capped at max(1, queue length − 1) | 1–total queue length | Limits retained inputs for one profile. |
| `GATEWAY_ORDINARY_RESPONSE_BYTES` | min(163840, R) | 1–R | Threshold for counting a whole reply. Larger values allow more uncharged bytes per call and sleeping status observation. |
| `GATEWAY_LARGE_BUDGET_BYTES` | max(50331648, R) | R–N | Shared wire byte budget including stream buffers. Always active, even with both counts off. Larger values allow more simultaneous buffering. |
| `GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE` | max(R, floor(global budget / 2)) | R–global budget | Per-profile share across grants, including stream buffers. Raising it lets one profile occupy more of the shared pool. |
| `GATEWAY_REPLY_DELIVERY_MS` | 60000 | 1–2147483647 | Maximum delivery time from readiness for replies holding a slot, a status wait or request body bytes, regardless of reply size. Longer deadlines let replies hold memory and slots longer. |
| `GATEWAY_MAX_CANCELLATIONS` | 1 | 1–N | Separate capacity for cancellation even under full load. Each can return a full Job costing another R. |
| `GATEWAY_MAX_TRANSFERS` | 2 | 1–N | Independent limits of this size on open downloads, receiving native PUTs and unfinished native reservations per profile. Each stream adds chunk buffers. |
| `GATEWAY_MAX_ATTACHMENT_TRANSFERS` | Explicit `GATEWAY_MAX_TRANSFERS` or 8 | 1–N | Active attachment calls across agent transports, also bounded by the total operation count and socket availability. Each uses chunk buffers. Set this explicitly to allow eight relays while keeping an existing transfer limit of two. |
| `GATEWAY_ATTACHMENT_TIMEOUT_MS` | 45000 | 1–600000 | Retrieval from the first read until the last chunk, including backpressure. Longer deadlines keep transfer slots occupied longer. |
| `GATEWAY_UPLOAD_CACHE_BYTES` | max(50331648, R) | R–N | Separate RAM limit for serialized native completion receipts. Each costs its actual length. |
| `GATEWAY_SMALL_BODY_BYTES` | min(8192, B) | 1–B | Exempts small bodies, including typical cancellation requests, from the shared body pool. This allowance adds up across callers. |
| `GATEWAY_BODY_BUDGET_BYTES` | max(16777216, B) | B–N | Aggregate wire bytes of larger MCP inputs, charged in full during reading, waiting, execution and delivery. |
| `GATEWAY_MAX_AGENT_SOCKETS` | Required, example 4 | 1–N | Each socket can buffer a whole R-byte message and pending writes. Each connected installation normally uses two sockets. |

The queue rotates among eligible profiles, skipping blocked work within a profile. A download pull or upload chunk takes one turn. Idle streams keep their buffer allowance. Probes and best-effort closes never join the queue. Status sleeps use separate counts with the same global and profile settings. A status above the threshold returns immediately to avoid retaining it during sleep. An operation in the admission queue has not been sent. A full queue or an expired admission wait returns `gateway_busy`. On admission the gateway checks the current authorization, route and scopes again. Disconnect and shutdown end waits. Body or stream exhaustion can return HTTP 503 before dispatch. The request log records `capacityWait=queued` and a fixed `capacityRefusal` reason when applicable, without profile IDs, tool arguments or payloads.

### Reply classification

The gateway admits calls by count without predicting reply size from the tool name. A reply up to the threshold costs no shared response bytes. Above it, the entire upstream UTF-8 message counts, including text, structured content and envelopes. A cached completion uses the stored length. New work waits when the global budget or the caller's share is full, even with both operation counts disabled. The gateway holds slots and byte charges until HTTP finish or close, or until an in-process reader consumes or cancels the body. A single delivery deadline starts when the first retained result is ready, including small replies and cached results. Queue time, early SSE headers and intermediate status polls do not start it. A status wait that returns the latest observation starts the clock when polling ends. If only request body bytes are held, the clock starts at response handoff or when the SDK finishes the SSE stream. At expiry the gateway closes the response and releases capacity without replaying the operation. An interrupted write can have taken effect. `cancel_render` has independent slots. Its replies count toward usage but never wait for the regular budget. The individual cap R still applies.

When an HTTPS read crosses the threshold, the gateway counts its entire prefix, including the crossing chunk. To resume, it replaces that prefix with the full Content-Length or R if the length is unknown. It refunds unused bytes at EOF. Both the global and profile limits include committed replies, stream buffers and every other parked prefix in their scope. A cached receipt needs room for its full length before decoding. Readers take turns by profile until the call deadline, skipping requests that do not fit. The gateway never resends a write to obtain space.

The limits govern admission. Crossing chunks can take usage over either limit. If no reader fits and no reply is committed, one HTTPS reader can exceed the limits to break a deadlock. With only mutually blocked prefixes, one read can finish even at a budget of R. While stream buffers remain, only a continuation of a buffered transfer can use this exception, including an access check needed to finish the transfer. Cached receipts always wait for space.

Agent frames arrive whole. The gateway charges each pending reply immediately and pauses file reads at the global limit. At a profile's limit it pauses sockets with outstanding calls for that profile. Other installations can continue. One ordered file socket serves all profiles on an installation, so a pending reply for a saturated profile can delay another profile until space returns or the blocking call ends. When no reply is committed, a socket carrying a continuation needed to release transfer buffers can resume even if parked HTTPS reads fill the budget. Other frames ahead of it can arrive too. Call deadlines keep running. Late replies are discarded and the gateway never repeats a call to recover a result. Control sockets stay open for cancellation and heartbeats. Pings continue on paused sockets and pong checks resume after reads restart. Older agents may refuse calls before execution. There is no capacity negotiation. `RENDERER_RELAY_MAX_OPERATIONS` limits simultaneous operations on each agent socket independently (two in the example). Cancellation uses the control socket and can still encounter a busy peer.

Downloads count the current relay chunk and decoded output through handoff. Each buffered output chunk has its own delivery window. Native PUTs count the input, staging buffer and base64 data. When no reply is committed, an active PUT holding buffers can dispatch its next chunk despite byte pressure. Operation counts still apply. Attachments coalesce input into 128 KiB buffers and wait for socket writes. A full receipt cache blocks new completions. A retry waits for room in both response budgets before decoding a large cached receipt. If a completed result exceeds R after formatting or no longer fits the remaining cache, the original caller receives it. A retry reports `outcome_unknown` without replaying the write. Other live receipts remain available.

### Memory planning

**Gateway** — The service uses MemoryHigh = 1536 MiB and MemoryMax = 2048 MiB. With the example R = 24 MiB, budget = 48 MiB and profile share = 24 MiB, plan for the following simultaneous wire data.

- Allow the budget plus about one incoming message per socket and R per cancellation slot. Counting all four sockets conservatively gives 48 + 4 × 24 + 24 = **168 MiB**. This includes the frames crossing the limit. The gateway leaves further data in the transport. Allow another 96 MiB for four outgoing queues. Read-ahead and messages already in a socket read can add bytes. Raising the socket limit to 32 alone permits 768 MiB in each direction.
- At 256 active calls and 256 sleeping observations, allow 40 MiB per group for uncharged replies at 160 KiB. For 256 parked HTTPS readers at 160 KiB plus a 64 KiB crossing chunk, allow another 56 MiB. Actual crossing chunks and stream read-ahead vary. Credential refresh has a separate min(160 KiB, R) cap per response.
- Add 16 MiB for larger bodies, about 4.2 MiB for small bodies including 16 waiters and 48 MiB of cached receipts. Together these allowances are about **468 MiB** before additional stream buffers, runtime and copies. The example allows two downloads, two native uploads and eight attachment relays, subject to connected socket capacity. Include raw, encoded and staged chunks for each. Four copies of the 168 MiB reply allowance alone take 672 MiB.

**Agent** — The service uses MemoryHigh = 768 MiB and MemoryMax = 1024 MiB. Two operations per socket on two channels at 24 MiB allow 96 MiB of results. Four copies plus one incoming and one outgoing frame per socket give **480 MiB** before local HTTP buffers and runtime. A paused gateway can leave writes pending and a full peer queue can fail delivery. Keep the agent's frame and operation limits in the calculation even when the gateway admits more calls.

These estimates cover bounded wire data for the example settings. Neither service has a fixed wire-to-RSS multiplier. Include TLS, kernel buffers, pending ingress, decoded strings and objects, expanded links, serialization and garbage collection. A host with 500 MiB free has little room even for the wire allowances. Disabling counts removes the corresponding bound on small replies and parked prefixes. Measure peak RSS with slow clients on both units before raising limits.

## Interrupted operations

A `gateway_busy` response includes `error.retryAfterSeconds`. The two-second delay is a suggestion. A concurrent upload completion may already be running. An interrupted operation with an unknown outcome needs the recovery steps below.

For `get_render_status`, `waitSeconds` accepts 0–10 whole seconds. The gateway makes short authorized reads and releases both gateway and agent capacity between them. Each read counts toward the Renderer rate limit. Automatic follow-ups use increasing delays (about 1, 3 and 7 seconds from the start of a 10-second wait). Within each gateway process, all connections for the same Renderer profile share a limit of five follow-ups. One becomes available again every three seconds. If none is available, the gateway returns the latest status from that request. Initial reads still count toward the Renderer rate limit. Disconnecting ends the wait and leaves the Job running. The 10-second cap leaves room within the SDK's 60-second request timeout, the example 60-second gateway and agent relay timeouts, and the example proxy timeouts (60 seconds for direct MCP, 120 seconds for the gateway). Shorter custom deadlines can interrupt a wait.

| Operation                                                      | After a lost response                                                          |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Read a guide, Project file, Job, or artifact                   | Read again using the same gateway reference.                                   |
| Upload a Source in chunks                                      | Query the upload status and continue at the reported offset.                   |
| Submit a render or another operation that accepts a replay key | Use the same key and exactly the same input to recover the original operation. |
| Make a change with no replay key                               | Check the Project, Job, or operation result before issuing a fresh change.     |
| Cancel a render                                                | Check the Job state before trying again.                                       |

The gateway never queues a disconnected user's document for later execution. A Job accepted by Renderer continues on that installation when the gateway or agent disconnects.

`GATEWAY_TIMEOUT_MS` defaults to 60000. The HTTPS acceptance window starts before credential refresh. The gateway sends an absolute deadline and the time remaining when it forwards the request. Renderer checks the deadline with a clock tolerance and measures elapsed time spent on receipt and validation against the remaining budget. Set `RENDERER_RELAY_CLOCK_SKEW_MS` in the Remote MCP environment to adjust the tolerance from 0 to 10000 ms (default 2000). Keep both clocks synchronized. With clock skew within the configured tolerance, the absolute check can allow up to twice that tolerance past the gateway deadline when transit consumes the budget. An older compatible Renderer may enforce only the original absolute deadline or ignore the deadline headers.

`GATEWAY_PAIRING_LIFETIME_MS` defaults to 300000, and `GATEWAY_PAIR_ATTEMPTS_*` limits attempts per transport, installation, and gateway during five-minute windows. `GATEWAY_DOWNLOAD_LINK_LIFETIME_MS` defaults to 600000.

## Recover a gateway

1. Stop the gateway and backup timer. Preserve the current DB and its sidecars together until recovery is verified.
2. Run `node apps/public-mcp-gateway/dist/backup-cli.js prepare-restore BACKUP UNUSED_DATABASE AGE_IDENTITY` as the gateway account, with temporary read access to the verified release. Use absolute paths and a new database filename inside the private state directory. The restore validates integrity and disables recovered authorizations and agent transports before it writes the replacement. Remove temporary access to the age identity when the restore finishes.
3. Set the service's database path to the new file and start the gateway. Keep its configured public origin and the separately backed-up secrets. On each private Renderer, rerun `sudo n624-latex server ai --connect GATEWAY_HTTPS_ORIGIN --rotate-agent-key` and restart the agent. This retains the installation identity and replaces the previous communications key. Each user then reapproves access.

Central download links expire after ten minutes by default. A link permits only reading the named artifact and becomes invalid when its authorization is revoked. Treat these URLs as credentials. Render results, files and download links are not persisted by the gateway.

## Verification scope

Size the dispatch and socket limits on the target server. Production proxy disk behavior, updates and rollback with the units installed, and enrollment and rendering from ChatGPT on real devices require acceptance testing.
