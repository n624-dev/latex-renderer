# Deployment

Validated Source input reuse is bounded to 64MiB globally and 32MiB per user by
default, with a six-hour lifetime and existing user-quota accounting. It does not
add an unbounded download cache or change the separate CI mirror's 15GiB limit.
Install the shared collector with the Worker and existing cleanup timer. Use
`SOURCE_TREE_MAX_BYTES=0` to disable reuse while retaining normal ZIP validation.
See [Source reuse and recovery](docs/source-input-reuse.md) and the optional
[environment additions](deploy/renderer-io.env.example).

Migration 026 records the inputs used by pending draft previews. Migration 027
records quota reservations for reusable compile state. Migration 028 adds
project document conditions, PDF inspections and date profiles. Migration 029
adds temporary, owner-scoped PDF attachment inspection. Migration 030 pins the
inputs used for Draft PDF positioning. Migration 031 tracks pending PDF
inspection retries. Migration 032 records the API key identity across routine
rotations. Migration 033 records direct saved-file edits in revision history.
Migration 034 tracks document content scrubbing for deleted Projects and lets
scheduled cleanup process previously deleted Projects in batches.
Migration 035 stores bounded per-file hashes for the render manifest.
Migration 036 adds the optional authoring profile to the Project revision key.
Migration 037 indexes idempotency receipt cleanup and Source history lookups.
Migration 038 records which Source uploads were reserved for native attachments.
Migration 039 records the date policy that each job was admitted under.
Migration 040 records one-off Source download eligibility and adds temporary download leases.
Migration 041 records the retention policy for one-off and Project revision Jobs.
Migration 042 preserves direct and inline Remote MCP reuse of Sources with unknown legacy origin.
Migration 043 records Project final-version selections and their verified artifacts.
Migration 044 records Admin retention settings and Draft retention policy revisions at Job admission.
Migration 045 preserves the later Source deadline at render admission and repairs previously shortened deadlines.
Migration 046 clears oversized Draft PDF source-map path lists before they count toward storage quota and adds a cleanup index.
Migration 047 adds retained storage accounting and expiry indexes for Draft
replies.
Migration 048 recreates the source-map cleanup index so the `sqlite3` command
on Debian 12 can check the database.
Migration 049 removes NUL characters from stored user, Project, revision, API
key and service account names.
Migration 050 adds a separate table for PNG pages requested in other sizes.
[Migration 051](MIGRATIONS.md#migration-051-expired-conversion-history) records automatic expiry separately from user deletion.
Migration 052 records the emergency stop generation of previews, inspections and document probes.
Migration 053 adds Project output retention. [Check the orphan Source setting and recovery point](MIGRATIONS.md#upgrading-from-schema-49).
[Migration 054](MIGRATIONS.md#migration-054-retention-scopes) adds user and Project limits and Job review markers.
Migration 055 adds the version and reference tables of the font store.
Migration 056 adds access requests from external sign-in and their limits.
Migration 057 adds an index for searching your own Sources.
Migration 058 adds limits for single users.
Migration 059 stores PDF page dimensions for PNG downloads.
Migration 060 records reviewed cleanup of existing results and Sources.
Migration 061 records the policy behind new Job and Source deadlines.
Migration 062 adds separate administrative Source grants, initially empty.
Migration 063 records when a recovered Job returns to the queue.
Migration 064 records source bindings and optional licence metadata for individual font registrations.
Migration 065 adds empty tables for font update targets, operations and
registration references. [Prepared updates](docs/font-supply-contract.md#hidden-registration-and-selection-b16)
stay private until the final switch. The migration grants no update permissions. See the
[font update migration notes](MIGRATIONS.md#migration-065-font-update-references).
Migration 066 creates [Fontsource file pins and restore continuity](MIGRATIONS.md#migration-066-fontsource-file-pins)
together. A guided restore marker from v1.12.0 pauses Fontsource downloads.
Migration 067 records [font preparation claims](MIGRATIONS.md#migration-067-font-preparation-claims), temporary storage reservations and short-lived Worker lease offers.
Migration 068 exposes the [font storage inventory](MIGRATIONS.md#migration-068-font-storage-inventory) for backup, restore and cleanup.
Migration 069 adds [font generation retention](MIGRATIONS.md#migration-069-font-generation-retention) accounting. Retirement requires 30 continuous days without references, an idle application updater and [matching backup creation and verification records](docs/font-fetch.md#retirement-and-rollback) for the same archive and current deployment generation. The server checks locks and leases. It confirms archive creation, inspection and publication and the end of font reads by the backup creator. An ongoing or failed upload does not block retirement. Upload failures still trigger notifications. Uncertainty defers retirement. File cleanup runs separately.

Migration 074 stores [font family lookup records](MIGRATIONS.md#migration-074-font-family-lookups) for new external registrations. Restore the database and matching font files together. Existing groups without a verified lookup remain pending.

Migration 073 keeps [font source observations](MIGRATIONS.md#migration-073-font-source-observations) in the database. Restore it with the matching font files and check for later observations before resuming intake.

Migration 072 retains [verified Debian font release dates and digests](MIGRATIONS.md#migration-072-debian-font-releases). Debian is unavailable for new font downloads. For internal verification after restore, check the independent `minimumReleaseDate`. The later of that date and the restored date applies.

Migration 071 stores [original collection names and the cached index](MIGRATIONS.md#migration-071-font-intake) in the database. Back up and restore the database together with the font files.

Migration 070 preserves [font family members](MIGRATIONS.md#migration-070-font-family-members) through update and rollback. Upgrade services, Worker and backup tools together.

External font downloads and access for regular users default to off. Review the
[existing permissions](ADMIN_GUIDE.md#external-font-permissions) before upgrading.
The writable API and Worker accept local files even when downloads are off
or the update manager is unavailable. For [weekly normal updates](docs/font-fetch.md#update-authorization), an
administrator allows downloads from the source and the owner enables the
target and normal updates. Fonts owned by regular users are excluded from weekly updates. The API automatically checks the family and the
Worker inspects it before switching. Pinned versions and restore pauses stay
in force. Each attempt needs an idle updater with no nominated candidate
and a successful scheduled check less than 24 hours old. See
[host setup](docs/font-fetch.md#host-setup).
Existing registrations and saved selections remain unchanged.
Run the backup, restore test and migration preflight before deploying all
application services and scheduled cleanup together. Verify the latest schema after
startup. See the migration notes for
[034](MIGRATIONS.md#migration-034-deleted-project-document-scrub),
[035](MIGRATIONS.md#migration-035-render-manifest-input-hashes),
[036](MIGRATIONS.md#migration-036-saved-revision-authoring-profile),
[037](MIGRATIONS.md#migration-037-idempotency-cleanup-indexes),
[038](MIGRATIONS.md#migration-038-native-attachment-reservations),
[039](MIGRATIONS.md#migration-039-job-reproducibility-policy),
[040](MIGRATIONS.md#migration-040-source-download-leases),
[041](MIGRATIONS.md#migration-041-render-and-source-retention),
[042](MIGRATIONS.md#migration-042-legacy-source-origin),
[043](MIGRATIONS.md#migration-043-project-final-versions),
[044](MIGRATIONS.md#migration-044-admin-retention-overrides),
[045](MIGRATIONS.md#migration-045-source-retention-deadline),
[046](MIGRATIONS.md#migration-046-pdf-source-map-path-limit),
[047](MIGRATIONS.md#migration-047-draft-reply-storage-limits), and
[048](MIGRATIONS.md#migration-048-portable-source-map-path-index).

Render manifests record up to 100 input file hashes in path order, with a
32 KiB limit on serialized input metadata. These bytes count toward the account
storage quota. The Worker can record a shorter list or omit the metadata when
space is limited. Scheduled cleanup clears it with the Job's artifacts.
Cleanup also brings existing retained manifests within the limit in batches.

Draft PDF source positioning uses a complete path list capped at 32 KiB and
charged to the account quota. If the list exceeds the available budget, the
PDF remains available and source positioning reports unavailable.

Draft previews are subject to the legacy artifact limit. The cleanup timer
keeps up to three completed previews and targets 32 MiB of retained preview
files per project. `DRAFT_PREVIEW_KEEP_GENERATIONS` and
`DRAFT_PREVIEW_MAX_RETAINED_BYTES_PER_PROJECT` override those thresholds. Zero
disables the corresponding threshold. Set `DRAFT_PREVIEW_RETENTION_HOURS` for a
shorter lifetime. The latest successful PDF stays available until expiry,
subject to explicit project or output deletion. Its size and active leases can
temporarily keep a project above the thresholds. The cleanup journal reports
the number scheduled as `draftPreviewsScheduled`.

A live preview that has run for 30 seconds can yield to a newer queued
preview for the same project. The Worker verifies that the previous container
has stopped before releasing its input or taking the next preview.
`DRAFT_PREVIEW_SUPERSEDE_AFTER_SECONDS=0` lets the old preview finish normally.

`DRAFT_WORK_CACHE_BYTES` enables the optional draft compile cache. The default
is zero. Keep it disabled until cold and warm builds have been compared on the
intended immutable Runtime. The setting bounds logical seed bytes globally.
Each user can consume up to half the budget and each project up to one eighth.
There are at most 128 total entries, 32 per user and 4 per project.
Each current entry holds a one-byte receipt for input media checks.
TeX starts with an empty output directory. Filesystem blocks and database
overhead cost more than the receipt itself. See the
[comparison procedure](docs/renderer-io-performance.md).
Receipts live with their successful preview, follow the preview lifetime
and are never served as artifacts. The Worker skips new seeds when the budget
is exhausted and runs a clean build when the cache misses.
This cache is separate from the TeX Live CI mirror and needs no services.

Migration 022 adds PDF-bound page metadata and a deduplicated preview request
queue. Upgrade database consumers and cleanup together after the encrypted
backup, restore test and private-copy migration preflight, then verify schema 22. Updated Runtimes generate page 1 first; the Worker generates other pages on
authenticated demand. Older Runtimes keep their eager preview behavior without
backfilling historical Jobs. Requests must not extend PDF retention or replace
its immutable identity. Application-only downgrade remains disabled. See
[the lazy-preview contract](docs/lazy-previews.md),
[Migration 022](MIGRATIONS.md#migration-022-pdf-bound-preview-requests) and
[the recovery procedure](deploy/migrations/022_lazy_previews.rollback.md).

Migration 021 introduced durable, independently published PDF/SVG stages,
retained by the current schema. Existing Jobs are not reprocessed.
New PDF+SVG Jobs may expose a verified PDF before SVG finishes; SVG
retries retain that PDF and its original retention deadline. Application-only
downgrade remains disabled. See [Migration 021](MIGRATIONS.md#migration-021-independent-output-stages)
and [the output-stage contract](docs/independent-output-stages.md).

Migration 020 introduced bounded, ten-minute OAuth login continuations, retained
by the current schema. Application and scheduled cleanup must be upgraded together.
Pending login
handles remain browser-bound and single-use across restart; expired flows must
be restarted. Existing users, grants and saved documents are unchanged. Earlier
audit and internal-resource recovery restrictions still apply; application-only
downgrade remains disabled. See [Migration 020](MIGRATIONS.md#migration-020-bounded-oauth-login-continuations)
and the [migration procedure](deploy/migrations/README.md).

Migration 019 classifies production smoke resources as internal diagnostics.
Before upgrading, follow [the migration-copy, backup and full-recovery guide](deploy/migrations/019_internal_smoke_visibility.rollback.md).
Update all database consumers together and verify the migrated schema, ordinary resource
visibility and a complete smoke run. Old application code does not enforce this
visibility boundary, so application-only downgrade remains disabled.

Migration 018 introduces durable audit export sequences and format-3 checkpoints.
Upgrade application, exporter and cleanup together after maintenance, verified
backup and the private-copy migration preflight. Stop audit export and cleanup
timers/services across migration; the new Updater's full-recovery wrapper handles
this for its normal deployment path. Valid legacy checkpoints replay all retained
audit rows once, possibly duplicating previous exports. Keep application-only
rollback disabled and reconcile external checkpoint state explicitly after DB
restoration. See [migration 018 recovery](deploy/migrations/018_audit_export_sequence.rollback.md)
and [audit operations](OPERATIONS.md#audit-export-sequence-and-recovery).

Migration 017 introduces generation-selected artifact storage. Upgrade all
application readers and workers together using the maintenance/drain/backup
procedure; do not use an application-only rollback after new artifacts exist.
Existing artifacts keep their old locations and public URLs. See
[migration 017 recovery](deploy/migrations/017_artifact_generation.rollback.md).

## Authoring tools and tagged PDF

Run `pnpm build:authoring-plugin` to package the authoring Skill, templates,
and Remote MCP connection metadata in `client-dist/`. The release workflow
adds the same archive to the checksum and attestation set. The archive uses
the public service URL and contains no credentials. Install or update the
archive separately from refreshing a registered MCP connection.

Check templates on an isolated host with the exact Runtime image ID.
For tagged Japanese PDF, run the following command with that same image.
It writes evidence to standard output only after the checks pass.

```sh
sh deploy/scripts/smoke-test-renderer-authoring.sh "$runtime_image_id" tagged-ja
```

Install that output as `authoring-profiles.json` in the renderer environment
directory, with the same read access as `engines.json`. Run the command again
after an update changes the Runtime or the bundled fixture. In particular,
replace evidence from before the inline spacing correction in `tagged-ja`.
Until the evidence matches both the Runtime and fixture, the profile is
unverified. The fixture checks tagged structure and Japanese text extraction.
Reading order and PDF/UA conformance require separate checks.
Run the advanced regression separately on the same image with
`sh deploy/scripts/smoke-test-renderer-authoring.sh "$runtime_image_id" tagged-ja-semantics`.

With LuaLaTeX, the `date-profile` fixture checks the visible PDF dates and
times for two distinct epochs. Use it when validating the Runtime used by
`fixed` and `latest` jobs.

```sh
sh deploy/scripts/smoke-test-renderer-authoring.sh "$runtime_image_id" date-profile
```

## Attachment imports from host URLs

For direct Remote MCP and HTTPS gateway connections, the Renderer fetches
the file. Set `REMOTE_MCP_FILE_ORIGINS` in `renderer.env`. Unset or empty
disables these imports. For an outbound agent, the gateway fetches the file
using [`GATEWAY_FILE_ORIGINS`](docs/public-mcp-gateway.md#chatgpt-attachment-imports).
An unset gateway setting permits only `https://files.oaiusercontent.com`
by default. An empty value disables agent imports.

OpenAI does not document stable file delivery hosts. They can change, so an
exact list can stop working with `ATTACHMENT_ORIGIN_INVALID`. For ChatGPT the
practical choice is `REMOTE_MCP_FILE_ORIGINS=*` or `GATEWAY_FILE_ORIGINS=*`
on the service that fetches files. With `*`, an authorized signed-in user can
cause that service to fetch public HTTPS URLs within the time, size and
concurrency limits.

Use `*` alone or list exact HTTPS DNS origins on port 443, separated by
commas, such as `https://files.example.org,https://cdn.example.org`.
Mixing the two forms stops startup. Credentials, fragments, IP literals,
non-public addresses, known service names and redirects are refused.
Keep attachment URLs and hostnames out of logs. Native upload settings are
independent.

For an exact list, `verify_attachment_delivery_origin` is available only on
a direct connection and is unnecessary for `*`. Set
`REMOTE_MCP_ATTACHMENT_VERIFICATION_USER` to the test account ID from
`get_profile`, restart Remote MCP, refresh the tool list with that account
and call the tool with a sample attachment. It returns only the origin
without downloading the file. Check the origin before trusting it and
remove the verification account setting.

Set `REMOTE_MCP_MAX_ATTACHMENT_IMPORTS` and `REMOTE_MCP_ATTACHMENT_TIMEOUT_MS`
in `renderer.env` for the shared import count and retrieval deadline.
See [attachment and PDF settings](RESOURCE_LIMITS.md#attachment-imports-and-pdf-inspections)
for ranges, storage sizing and Worker settings. Keep Renderer and Worker
settings aligned. For agent connections also review the
[gateway transfer settings](docs/public-mcp-gateway.md#dispatch-capacity).

Restart the fetching service after changes, refresh the client tools and
test a ZIP import and a PDF inspection. The uploaded PDF and results expire
one hour after acceptance. They are stored outside Project data and
collected by Worker maintenance.

## Build and validation

Public RC9 failed disposable prepared-host acceptance: existing-settings apply
could report success while the Standalone Gateway remained stopped. The next
candidate includes deployment-specific consumer selection, Gateway readiness
and recovery regressions together with the merged dependency updates. Keep
Stable and production unchanged until the new immutable candidate itself passes
[prepared-host acceptance](docs/server-setup-acceptance.md). Local patched-host
results and ordinary CI do not supersede the public RC9 failure.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm check
pnpm build
docker build -t latex-renderer:2026 renderer
```

Migrations through Migration 016 are required by the v1.3 authentication, lease-fencing, cleanup, admission, upload, pagination, Project-output, and durable API-key invariants. Before applying them, enter maintenance mode, drain active work, stop every database writer, and take the WAL-consistent encrypted backup required by [MIGRATIONS.md](MIGRATIONS.md). Older releases cannot safely enforce the post-migration invariants, so rollback requires restoring that backup. Releases remain immutable under `/opt/latex-renderer/releases/<release-id>` with `/opt/latex-renderer/current` pointing to the active release.

## Host services

Provision persistent host storage for the SQLite database, renderer storage,
and Runtime activation files. See [storage durability](docs/storage-durability.md)
for the filesystem baseline, mount checks, and publication guarantees.

Install the units in `deploy/systemd/` and enable:

```bash
sudo systemctl enable --now \
  latex-renderer-api.service \
  latex-renderer-internal-api.service \
  latex-renderer-admin-api.service \
  latex-renderer-web.service \
  latex-renderer-remote-mcp.service \
  latex-renderer-worker.service \
  latex-renderer-update-manager.service \
  latex-renderer-image-manager.service \
  latex-renderer-image-refresh.timer \
  latex-renderer-image-operation-watchdog.timer \
  latex-renderer-image-log-cleanup.timer \
  latex-renderer-update-refresh.timer \
  latex-renderer-cleanup.timer \
  latex-renderer-backup.timer \
  latex-renderer-audit-export.timer
```

`latex-renderer-admin-web.service` is a compatibility alias for `latex-renderer-web.service` during migration.

Before the first deployment, create host-local configuration from the public
examples and replace every placeholder. These configured files remain outside
the Git worktree. `renderer.env` and `update-manager.env` are common to both
profiles; the remaining files are Cloudflare-only:

```bash
sudo install -d -m 0750 /etc/latex-renderer /etc/cloudflared
sudo install -m 0640 .env.example /etc/latex-renderer/renderer.env
sudo install -m 0600 deploy/update-manager.env.example /etc/latex-renderer/update-manager.env
sudoedit /etc/latex-renderer/renderer.env \
  /etc/latex-renderer/update-manager.env

# DEPLOYMENT_MODE=cloudflare only
sudo install -m 0600 deploy/deployment.env.example /etc/latex-renderer/deployment.env
sudo install -m 0600 deploy/cloudflared/config.example.yml /etc/cloudflared/config.yml
sudo install -m 0600 apps/gateway-worker/wrangler.example.jsonc \
  /etc/latex-renderer/gateway-worker.wrangler.jsonc
sudoedit /etc/latex-renderer/deployment.env \
  /etc/cloudflared/config.yml \
  /etc/latex-renderer/gateway-worker.wrangler.jsonc
```

Set exact `PUBLIC_ORIGIN`, `DEPLOYMENT_MODE=cloudflare|standalone`, and
`AUTH_MODE=cloudflare-access|oidc|password`; no production default is inferred.
Standalone rejects Cloudflare Access. For OIDC, configure the exact HTTPS issuer
and client ID in `renderer.env`, and put the client secret only in the documented
root-owned secret file. Password mode uses the independently generated
root-owned pepper.

For standalone, install one example from `deploy/reverse-proxy/`, replace the
hostname and certificate paths, validate its syntax, and expose no application
port directly. The proxy must strip incoming `CF-Access-*`, replace the trusted
client-IP header, enforce TLS/body/connection/rate/time limits, and send only the
Gateway route families to port 3105. The
[public routing contract](docs/public-routing.md) links to the
[complete Gateway operation list](openapi/gateway.openapi.yaml). Use the
specific Gateway locations alongside the Renderer transfer fallback in the
current reverse proxy examples.

### Refresh older Standalone reverse proxy routes

Application updates preserve the installed reverse proxy configuration.
Proxies from v1.7.2 through v1.10.x send font requests to the Renderer,
which forwards them to the Standalone Gateway. The v1.7.2 rules also send
environment, PDF comparison, and one-off Source download requests this way.

The supplied Nginx, Caddy and Apache templates in these releases all allow
full font uploads. For a custom proxy, preserve `Content-Length` and allow
up to 33,964,033 bytes per request (32 MiB of fonts, 400 KiB of metadata
and one newline). A missing length on a binary upload returns HTTP `411`.
If the proxy returns HTTP `413` before the request reaches the Renderer,
check the body limit on the matching path and any upstream load balancer.

To match the current Nginx Gateway rate, the shim allows 120 requests
per minute with a burst of 20 per client address across the forwarded routes
(21 immediate requests for a fresh client). Its JSON `429` includes
`Retry-After` in whole seconds. Browser environment operations under
`/app/api/v1` require an authenticated session and enforce input bounds.
The Nginx App API location and its application handlers have no request quota
for those operations. The shim's limit applies to the forwarded Gateway routes.

The shim keys requests by the socket peer by default. To opt in to trusting
the client-IP header from loopback peers, review and enable
`operator.trustLoopbackProxy` in server setup. Enable it only after verifying
that every loopback proxy path to the Renderer overwrites
`X-Latex-Renderer-Client-IP` with the actual client address. The setting is
stored as `STANDALONE_TRUST_LOOPBACK_PROXY` in
`/etc/latex-renderer/renderer.env`. For direct edits, use a plain
`STANDALONE_TRUST_LOOPBACK_PROXY=true` or `STANDALONE_TRUST_LOOPBACK_PROXY=false`
assignment on its own line and restart `latex-renderer-api.service`.

When the configured HTTPS origin still uses the shim, the Admin Web dashboard
and System screen, `n624-latex admin system status`, and Admin API
`GET /admin/api/v1/system/status` report **reverse proxy configuration is outdated**.
The check sends each moved operation with a reserved, non-authenticating
authorization value. The Renderer shim and current Nginx configurations give
these requests a separate rate limit. Admin reuses completed checks for 15
seconds. It clears the warning once the Gateway confirms the method and request
target for every operation. A TLS error, timeout, or other inconclusive response
is reported as unknown.

- For setup-managed ingress, including Akebi LAN HTTPS, run
  `sudo n624-latex server setup --web --ingress` and apply the reviewed settings.
- For an operator-owned proxy, merge the matching
  [reverse proxy rules](deploy/reverse-proxy/) for `/api/v1/environment`,
  `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare`,
  `/api/v1/sources/downloads/*`, `/api/v1/fonts` and `/api/v1/fonts/*`.
  These routes go to `127.0.0.1:3105`.
  For Nginx, replace the old `latex_renderer_api` zone with the example's
  `latex_renderer_api_client` and `latex_renderer_api_probe` zones in the
  enclosing `http` context. Copy the example's Gateway `location` and
  `limit_req` directives. Keep the `/api/` fallback for Renderer transfers
  and preserve host-specific TLS and access controls. Run `nginx -t` and
  reload the proxy.

The v1.8.1 proxy templates enable compression for static assets. Updating
the application leaves installed proxy files in place. Earlier configurations
continue to route versioned URLs to Web. To enable compression, review and
apply the ingress settings as above or merge the static locations and
server-level `gzip off` from the Nginx example, validate and reload. Keep
compression scoped to static files, including when using Caddy.

Bootstrap the first owner using the authentication mode already selected in
`renderer.env`. Email is optional and never links an identity. Read secrets
interactively rather than placing them in shell history:

```bash
# cloudflare-access or oidc
sudo env \
  LATEX_RENDER_OWNER_EMAIL=owner@example.com \
  LATEX_RENDER_OWNER_NAME='Owner' \
  LATEX_RENDER_OWNER_SUBJECT=REPLACE_WITH_STABLE_SUBJECT \
  sh deploy/scripts/bootstrap-owner.sh

# password
password_file=$(mktemp)
chmod 0600 "$password_file"
read -r -s -p 'Initial password: ' owner_password
printf '%s' "$owner_password" > "$password_file"
unset owner_password
sudo env \
  LATEX_RENDER_OWNER_EMAIL=owner@example.com \
  LATEX_RENDER_OWNER_NAME='Owner' \
  LATEX_RENDER_OWNER_LOGIN_NAME=owner \
  LATEX_RENDER_OWNER_PASSWORD_FILE="$password_file" \
  sh deploy/scripts/bootstrap-owner.sh
shred -u "$password_file"
```

### Admin API routing

Use `/admin/api/v1` for Admin API clients on both Standalone and Cloudflare.

| Request prefix  | Standalone upstream | Cloudflare upstream |
| --------------- | ------------------- | ------------------- |
| `/admin/api/v1` | Admin API           | Admin API           |
| `/admin/v1`     | Admin API           | Web                 |

Standalone serves `/admin/v1` as a deprecated compatibility alias and returns
the `Deprecation` response header on that prefix. With the Cloudflare routes
supplied by this repository, the Tunnel sends that prefix to Web. See the
[public routing contract](docs/public-routing.md) for both deployments.

### Changing `AUTH_MODE` without locking out the instance

An existing owner is never relinked by email and `bootstrap-owner.sh` never
changes credentials after the first owner exists. Before changing `AUTH_MODE`,
provision the target method locally against the owner's immutable `user_...`
ID. This recovery-only command accepts active owners, refuses to replace an
existing identity or password credential, records an audit event, and revokes
the owner's existing browser sessions.

Stop the Admin API while modifying authentication state, take a current
encrypted backup, and copy the owner ID from the Admin UI or the local
`users list` command. Then run exactly one target-mode command:

```bash
admin_local=/opt/latex-renderer/current/apps/admin-local/dist/index.js
common_env="DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3 API_KEY_PEPPER_ID=v1 API_KEY_PEPPER_FILE=/etc/latex-renderer/secrets/api-key-pepper"
sudo systemctl stop latex-renderer-admin-api.service

# cloudflare-access or oidc: enter the exact configured issuer and stable sub
IFS= read -r -p 'Owner user ID: ' owner_id
IFS= read -r -p 'Target auth mode: ' target_mode
IFS= read -r -p 'Exact issuer: ' target_issuer
IFS= read -r -p 'Stable subject: ' target_subject
sudo env $common_env /usr/local/bin/node "$admin_local" auth provision-owner \
  --owner-id "$owner_id" --auth-mode "$target_mode" \
  --issuer "$target_issuer" --subject "$target_subject" --yes

# password: keep the password out of argv and the environment
password_file=$(mktemp)
chmod 0600 "$password_file"
read -r -s -p 'Initial password: ' owner_password
printf '%s' "$owner_password" > "$password_file"
unset owner_password
sudo env $common_env \
  AUTH_PASSWORD_PEPPER_FILE=/etc/latex-renderer/secrets/auth-password-pepper \
  /usr/local/bin/node "$admin_local" auth provision-owner \
  --owner-id "$owner_id" --auth-mode password --login-name owner \
  --password-file "$password_file" --yes
shred -u "$password_file"
```

Do not use both examples. Configure the target mode and its root-owned secret
files in `/etc/latex-renderer/renderer.env`, run
`validate-production-profile.mjs`, and only then restart the Admin API and Web
service. Confirm login in a private browser window before removing the old
identity or credential. On any failure, leave the old `AUTH_MODE` configured,
restore service availability, and investigate from the audit log; never create
an email-based recovery link.

## Managed TeX Live images

The optional capacity-bounded CI distribution mirror is documented separately
in [docs/texlive-ci-mirror.md](docs/texlive-ci-mirror.md). It supplies immutable
snapshot URLs to trusted image jobs only; it does not change end-user repository
fallbacks or GHCR retention.

CI and image publication use GitHub-hosted runners; no self-hosted runner is
required. TeX Docker layers are not exported to GitHub Actions caches because
each snapshot consumes several GiB. The `actions-cache-cleanup` workflow deletes
disposable Actions caches after CI workflows complete and daily as a fallback;
it can also be dispatched manually. It has only Actions write permission and
never checks out or executes triggering PR code. Concurrent jobs may have cache
misses and download dependencies again. GHCR packages, release assets and SBOM
artifacts are separate and are not deleted by this cleanup.

The public repository contains the reproducible Base and local Runtime builders,
language-profile generator, registry helpers, renderer smoke tests, and the
scheduled GHCR publication workflow. Pull-request image validation and daily
publication both use ephemeral GitHub-hosted runners. Pull requests receive
only read permission and never publish; only the scheduled/manual daily job has
job-scoped package-write permission. Production hosts and private
infrastructure configuration are not involved in public package builds.

For an existing personal-account package, repository linking and ordinary
**Manage access** roles do not grant a workflow access. In the package's
**Manage Actions access** settings, add the repository that owns the publishing
workflow and assign it the **Write** role. Before setting up Docker or
downloading TeX Live, the daily workflow asks GHCR to mount the config blob from
the package's existing single-platform `latest` manifest back into that same
package. The blob is already linked, so this proves push access while creating
no manifest, tag, layer, or package version. The workflow stops immediately if
GHCR denies that probe.
Do not replace this repository-scoped `GITHUB_TOKEN` flow with a long-lived
personal access token.

After changing package access, run the `ghcr-publish-access` workflow first. It
performs only the token-scope check and does not build or push an image. Start
`renderer-image-daily` only after that short workflow succeeds.

The public package is `ghcr.io/n624-dev/latex-renderer-texlive`. It contains
only the language-neutral Base built from `renderer/Dockerfile.base`; the Base
intentionally excludes optional language collections and application renderer
files. Before publishing a Base, the daily workflow derives an English/Japanese
Runtime inside the hosted runner and requires its PDF, PNG, standard renderer,
and SVG smoke tests to pass. That Runtime is a temporary validation artifact: it
is never pushed to GHCR and is removed during job cleanup. The publication
workflow archives the Base index and its platform manifests in GitHub before
publishing the dated tag. The advisory publisher verifies those manifests by
digest so it can bind advisories for archived Bases after GHCR retention.

Legacy `runtime-v1-*` package versions are preserved during the transition so
an older server is not broken by the publication change. After every server
using the package has successfully upgraded to the Base-only/local-Runtime
release, and its application update has replaced the old public Runtime with a
locally derived Runtime from the same verified Base, manually dispatch
`renderer-image-daily` for `latest` with publication enabled and
`purge_legacy_runtimes=true`. Never enable that cleanup before the last older
server has moved away from public Runtime pulls and passed rendering checks.

Both the Debian substrate and TeX Live inputs are pinned. Registry consumers
should select a dated tag or digest; `latest` is convenient for discovery but
must resolve to and be persisted as an immutable digest before activation.
Anonymous pull access is required for the managed-image feature. The Image
Manager keeps desired configuration separate from the active image and commits
a change only after build, validation, and activation succeed.

Both Web UI and `n624-latex admin tex ...` use the same Admin API and the same
loopback-only Image Manager. Desired image selector, optional language
collections, country override, and `latest` auto-follow state are stored outside
Docker images. New installations start with **no optional language selected in
the managed desired configuration**. The server-side country hint changes only
ordering: the mapped local language collection(s) are shown first, English
second unless already present, and remaining collections alphabetically. Nothing
is checked automatically. The country can be persistently overridden or cleared
from either Web UI or CLI; neither client has a private locale heuristic.

When applying a new image or language set, the Image Manager reuses an exact
local Runtime when one exists; otherwise it always builds the Runtime locally
from the clean selected Base, selected optional languages, and currently
installed renderer code. Derived Runtimes are not registry packages.
The Image Manager does not accumulate `tlmgr install`/`remove` mutations in the active runtime. Language collection identifiers
are schema/syntax-validated before privileged execution, then `tlmgr` verifies
each requested collection against the **exact selected TeX Live snapshot** before
installing it. This means applying a historical Base is not gated on whatever
collections happen to exist in today's latest catalog. The state records the
user's selected collections separately from `effectiveLanguageCollections`,
which may also contain dependencies pulled by TeX Live (for example CJK
dependencies of a selected language).

During setup or upgrade, the Image Manager initializes
`/etc/latex-renderer/docker-build-proxies.json` as a root-owned `0600` file if
the path is absent. For each proxy setting, it checks the Image Manager's
worker Docker client configuration (`$DOCKER_CONFIG/config.json`, normally
`/var/lib/latex-renderer-image-manager/docker-config/config.json`), the worker's
`~/.docker/config.json`, then proxy environment variables in `renderer.env` and
inherited by the manager or setup command. The environment fallback accepts
`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `FTP_PROXY`, and `ALL_PROXY` in uppercase
or lowercase. Within each Docker configuration, migration uses the local
daemon's entry when present and otherwise uses the default scope. The startup
log records the migrated setting names and sources.

Migration copies proxy endpoints and `noProxy` lists. It skips credentials,
including URLs with user information, paths, query strings, or fragments, and
all unrelated Docker client settings. The file starts with an empty `proxies`
object if no proxy settings were configured. Edit this file as root to change
build proxies or configure an authenticated proxy. When provisioning this file
manually, set root ownership and mode `0600` before adding credentials. The Image
Manager preserves an existing file and checks its ownership and permissions
when reading it for each Runtime build.

```json
{
  "proxies": {
    "default": {
      "httpProxy": "http://proxy.example.net:3128",
      "httpsProxy": "http://proxy.example.net:3128",
      "noProxy": "localhost,127.0.0.1,.example.net"
    }
  }
}
```

The build client accepts `httpProxy`, `httpsProxy`, `noProxy`, `ftpProxy`, and
`allProxy` under `default` or under the worker daemon's exact endpoint
(`unix:///run/user/<worker-uid>/docker.sock`). An exact daemon entry takes
precedence over `default`. Docker injects the selected values as build
arguments. The worker's existing Docker configuration still applies to its
pulls, and the managed Base uses anonymous registry access.
[Docker CLI proxy configuration](https://docs.docker.com/engine/cli/proxy/#build-with-a-proxy-configuration)

An explicit apply is transactional: its requested selector, language set, and
auto-update setting become the persisted desired configuration only after the
new Runtime has passed validation and activation. A pull, build, or validation
failure leaves both the active Runtime and the previous desired configuration
unchanged, records the failure, and is shown as such by the Web UI and CLI.

If the live language catalog is unavailable, both Web and CLI use the same
degraded response and keep persisted choices visible. Existing selections can be
kept or cleared, but "select all" is deliberately disabled because the saved
subset is not a complete catalog and must never be misinterpreted as all
languages.

A dated image missing from GHCR can be rebuilt locally from that date's TeX Live
archive, but the Admin API enables that expensive fallback only after a successful
GHCR tag-list request confirms that the dated tag is absent. A DNS, TLS, registry,
or other transient lookup failure therefore returns an error instead of silently
starting a multi-gigabyte cold build. Before switching, the new runtime is
smoke-tested and its package/font inventory is generated.

A newly built Runtime contains the **installed renderer code** over the
selected TeX Live Base, even when zero optional languages are selected. A normal
application deployment compares the renderer runtime fingerprint and starts
consumers on the configured Runtime. The scheduled Image Manager refresh
rebuilds a pending Runtime from its persisted Base after deployment releases
the mutation lock. Direct deployment also queues reconciliation of a legacy
Runtime using the saved selector and language settings.

On classic service startup, the Worker starts with the configured Runtime and
the scheduled image refresh retries pending rebuilds. Signed Base verification
uses local Docker manifest metadata when available. On engines that need the
archive fallback, the Image Manager cancels the export pipeline after five
minutes by default. Set `IMAGE_MANAGER_BASE_EXPORT_TIMEOUT_MS` in
`renderer.env` to adjust the deadline from 1000 to 600000 milliseconds.

### Updating the TeX environment

Use either the administrator Web page at `/admin/tex-environment/` or
`n624-latex admin`; both call the same transactional operation and persist the
same desired state. In the web interface, choose the image and language
collections, then select **Apply**. Closing the page leaves the operation
running. Check its result in the operation history.

Change the update policy separately with the web controls or
`n624-latex admin tex policy`. New installations start with weekly normal
updates and security updates enabled. Pinning a date sets normal updates to
manual. Signed security fixes can still apply while enabled.

For CLI administration, inspect the available images and languages first:

```bash
n624-latex admin tex status
n624-latex admin tex images
n624-latex admin tex history
n624-latex admin tex languages --search japanese
```

Follow the newest published Base daily and install English and Japanese support:

```bash
n624-latex admin tex apply \
  --image latest \
  --language collection-langenglish collection-langjapanese \
  --auto-update on \
  --rebuild-if-missing off \
  --reason "Enable Japanese document support" \
  --yes
```

For a fixed TeX Live date, select a published build for the host architecture.
For a Debian rebuild of the same date, use a selector such as
`--image 2026-12-03-r2`. Check `current.debianSnapshot` in `tex status`.
Only a plain date permits a local build of a missing Base. The
[separate builder](docs/runtime-builder.md) requires a published Base.

```bash
n624-latex admin tex apply \
  --image 2026-08-26 \
  --language collection-langenglish collection-langjapanese \
  --auto-update off \
  --rebuild-if-missing on \
  --reason "Pin the TeX Live archive date" \
  --yes
```

For `latest`, Image Manager pulls the public GHCR package and persists its
resolved digest. For a date, it pulls the matching dated GHCR tag when present.
With `--rebuild-if-missing on`, it starts the long local archive build only
after a successful registry listing proves that the dated tag is absent; a
registry or network failure does not silently trigger that fallback. Rebuilds with a revision suffix, weekly
(`weekly:YYYY-Www`), monthly (`monthly:YYYY-MM`) and digest selectors are
pull-only. After the Base is resolved, the selected Runtime
is always an exact local reuse or local build; no derived Runtime is downloaded
from or uploaded to GHCR. Use the operation ID returned by `apply` to
inspect a long-running change:

```bash
n624-latex admin tex operation <operation-id>
```

Application releases preserve this desired selector, language list, and
automatic-update setting. For direct deployment, `deploy-production-release.sh`
takes the shared mutation lock before quiescing services or preparing the host.
With the empty Runtime
placeholder, the Image Manager uses the verified installer's defaults of
Weekly with security updates enabled. It checks the signed advisory checkpoint
and prepares the initial Runtime under the deployment lock before starting
consumers.
Credentials, `/etc/latex-renderer`, Image Manager state, databases, and
host-specific Worker/Tunnel configuration remain outside Git.

### Checking a direct deployment

If the launcher exits or another attempt reports a busy lock (exit 75), run
this from the trusted release tree on the host:

```sh
sudo /usr/local/bin/node deploy/scripts/direct-mutation-lock.mjs --status
```

The driver keeps the lock and can finish after its launcher exits. The latest
direct run replaces `/run/latex-renderer-direct-deployment.json` (root, 0600).
It contains the release ID, UTC start, PID, process start ticks, phase and
exit code. Reboot clears it. If the driver cannot publish the initial record,
it removes the previous record and continues deployment. Status can be
**unavailable** until a later phase is recorded.

- **running** means the PID and start ticks match a live driver. Wait and
  check again, including during recovery. Leave the lock and driver alone.
- **finished** with exit code 0 means deployment succeeded. For a nonzero
  code, check the active release, service health and journal before retrying.
- **unfinished** means no live driver matches. The last phase may predate a
  service change. Inspect the current release and systemd units, restore
  affected services and verify health before retrying.
- **unavailable** means there is no readable record. Check host processes
  and the Update Manager. Other operations can hold the same lock. Always
  wait for the lock to clear before retrying.

### Updating the application

System installations use a non-root Update Manager controller over a
permission-restricted local Unix socket and a fixed, argument-free sudo
launcher for a short-lived root helper. The Web/API processes never run `sudo`
and never receive a general root shell. The one-time `install-host.sh` bootstrap
creates the helper, its random credential, durable operation state, and the root-owned
`/etc/latex-renderer/update-manager.env`. Set `UPDATE_DEPLOY_USER` there to the
non-root account that owns the pnpm and Wrangler login used for deployments.
The shared `/var/lib/latex-renderer` parent remains root-owned and group-writable
(`root:latex-renderer`, mode `2770`) so root-owned Manager state is never reached
through a service-user-owned parent. Service-owned storage remains in dedicated
children. The deployment builds `client-dist` before copying the immutable
release and waits for the Update Manager socket before continuing verification.

The default application policy is stable **notification only**. Check, apply,
and rollback from `/admin/updates/` or the equivalent CLI commands:

```bash
n624-latex admin update status
n624-latex admin update check
n624-latex admin update policy --mode notify --reason "Keep updates manual" --yes
n624-latex admin update apply v1.3.2 --reason "Apply verified stable release" --yes
n624-latex admin update rollback --reason "Recover previous known-good release" --yes
```

`latex-renderer-update-refresh.timer` performs the same stable check daily with
jitter. To opt in to unattended verified updates, use the Web policy control or
`n624-latex admin update policy --mode automatic --reason "Approve automatic verified updates" --yes`. Return to the safer
default with `--mode notify`. Automatic mode still refuses mutable releases,
missing/mismatched assets, invalid upgrade paths, or an already active update.

An apply accepts only `n624-dev/latex-renderer` semantic-version releases. It
requires GitHub to report the release as immutable, resolves the locked tag to
its commit, requires the exact `latex-renderer-server-<version>-managed.tar.gz` asset,
and verifies the API-provided SHA-256 digest and embedded version/tag/commit
metadata, Node/pnpm requirements, renderer fingerprint, and available staging
and release filesystem capacity. Caller-supplied URLs, paths, repositories,
branches, service names, and commands are not accepted. Application and TeX
mutations share a non-blocking host lock; a concurrent request is rejected
instead of waiting behind a long-running build or deployment. Public Sigstore
bundles are fetched anonymously from GitHub's attestation API and passed to
`gh attestation verify --bundle`; production hosts do not need a GitHub login or
token.

API keys use dedicated `admin:update:read/write` and
`admin:tex-environment:read/write` scopes; legacy `admin:system:read/write`
scopes authorize only system endpoints. The runtime-changing TeX operations and
application update policy, refresh, apply, and rollback require an owner and a
non-empty reason, retained as audit metadata. Reserve `admin:*` for emergency
compatibility keys.

The host must already provide the release's required Node major. The updater
activates the manifest-pinned pnpm only through a Corepack shim inside the
operation-private non-root build tree, verifies the resulting version, and then
performs the frozen-lockfile install. Nested workspace scripts receive only that
private shim on `PATH`; no user or global pnpm installation is modified.

The production deployment driver also prepares its manifest-pinned Corepack
shim/cache in `.deployment-tooling` below the non-root-owned build tree. It
does not require `~/.local/share/pnpm/bin`, write tooling into the sealed control
tree, or change global package-manager installations. `unzip`, `bsdtar` and
`setfacl` must already be installed; missing prerequisites fail before service
quiescing. Prepared-host setup does not install these OS dependencies itself.

Fresh setup keeps backup/audit directories at exactly `0750` (without inherited
setgid), preserves the initial owner while preparing SQLite and its sidecars
for shared service writes, and installs the complete declared Updater payload
and GC entry. Boot recovery recreates the volatile shared mutation lock in
place before reading the installation journal; repeated preparation never
replaces a held lock inode. The standalone ingress runs as `latex-renderer` with
only `CAP_NET_BIND_SERVICE`, retaining `NoNewPrivileges` and the filesystem
sandbox. Its runtime directory and `nginx -t` use that same service identity.

Prepared-host checks also require `/usr/bin/systemd-run`. HTTPS configuration
validation uses a fixed, bounded transient unit with the ingress identity,
`CAP_NET_BIND_SERVICE` and the service's sandbox; neither a root Nginx check nor
changes to the host's privileged-port threshold are needed. Foreground setup
recovery starts and checks consumers before reporting success, even if its
journal already records a durable commit. Failures retain the recovery journal.
Boot dependency recovery remains non-recursive and hands startup to systemd.

If initial setup exhausts space and leaves a zero-byte SQLite file, free space
without removing the journal or database. Retry through the normal setup
recovery path. Only the same pending initial transaction, expected UID/GID,
mode `0640` or `0660`, one regular-file link and no WAL/SHM/rollback sidecar qualify.
An unrelated, unsafe or nonempty database is not reset to make recovery proceed.
Artifact cleanup protects recorded current and previous Runtime/Base image IDs,
including prepared legacy runtimes; no historical fixed tag is required when
the recorded current identity exists. Invalid image state stops cleanup safely.

Published RC7 and RC8 failed disposable Ubuntu 24.04 Stable acceptance. Their
immutable tags/assets must not be replaced, and successful operation on an already
configured Cloudflare host is not fresh-install acceptance. Issue
[#180](https://github.com/n624-dev/latex-renderer/issues/180) tracks the integrated
fixes. Before Stable promotion, publish a new signed candidate and test the
actual candidate's signed Web update/recovery paths on a disposable host.
Local fixture success and the supplied local-patch VM report are separate
evidence, not a formal candidate pass. The RC8 local-patch report adds real
DB/storage write-back, journal/database ENOSPC, interrupted/reboot recovery and
disabled-OIDC direct-route checks; these do not certify a newly signed candidate.
Repeat candidate acceptance and retain untested boundaries, including storage
stream/mkdir ENOSPC, other interruption points, and external OIDC/Cloudflare/ACME
integrations, rather than treating earlier local results as a formal pass.

The root helper independently verifies the bundle and runs the build under a
transient UID in a private workspace. It assembles the release from the verified
source and copies only dependency trees, compiled workspace outputs, and client
assets from the build workspace. The helper verifies the assembled tree and
records its own digests before deployment. `UPDATE_DEPLOY_USER` owns
the separate copy for Cloudflare publishing checks. The helper takes the
configured backup and deploys from the sealed control tree. Releases remain
immutable under `/opt/latex-renderer/releases`.
Configuration, credentials,
databases, storage, TeX desired state, and host-specific Cloudflare files remain
outside the bundle and outside Git. A failed deployment attempts to redeploy the
previous known-good release only when the embedded release policy declares that
rollback compatible and the previous publication has a build receipt. The updater
records results in a redacted durable log. A preparation failure stops before
deployment. When application-only rollback is
unavailable, follow the [full update recovery procedure](docs/update-recovery.md#failure-inspection-and-recovery).

The one-time transition from the v1.2.x root daemon to this split architecture
cannot use the old Web updater, because that updater cannot construct the new
control/build boundary. Download and verify the target immutable server bundle,
then run `sudo sh deploy/scripts/bootstrap-update-manager-transition.sh
<version>` from that exact extracted release. The transition helper downloads
and verifies the release again as root, builds only as `UPDATE_DEPLOY_USER`,
acquires the shared mutation lock, stops the legacy manager, deploys from a
sealed assembly, and verifies that the active unit now runs as
`latex-renderer-update`. It refuses to run after the split manager is active.
Rootless installations can check releases, but service/image activation must be
performed by their external administrator or orchestrator.

Maintainers must enable GitHub **immutable releases** before publishing an
updater-compatible release. A stable server release is gated by an immutable
`vX.Y.Z-rc.N` prerelease that has already completed a real update on the
production validation host. Keep the immutable RC and its assets intact. Use a
separate Stable tag whose executable source may differ only by the exact
RC-to-Stable version replacement.

Before the first managed release, merge the n624-dev/apt workflow, protect
its main branch and confirm main-only signing and Pages environments.
Then merge the latex-renderer tooling. Set `APT_RECOVERY_TOOLS_COMMIT`
to its reviewed full main SHA before historical recovery. Keep Stable guide
pins on the reviewed release branch until promotion succeeds.

Use this release order:

1. Add a dated `X.Y.Z-rc.N` section to [CHANGELOG.md](CHANGELOG.md) for the
   candidate. Summarize the changes included in the first RC and the changes
   since the previous RC for each subsequent candidate. Keep the planned
   Stable notes under **Unreleased** until promotion. Merge the reviewed
   candidate with package version `X.Y.Z-rc.N` and create the protected tag.
   Verify the repository immutable-release setting, then run
   `server-release` with `release_kind=candidate` and no `candidate_tag`.
2. Run `pnpm verify:release-draft vX.Y.Z-rc.N` to independently verify all nine
   draft files: the eight distribution assets listed below and `SHA256SUMS`.
   It checks every asset against `SHA256SUMS`, verifies its attestation, and
   checks the repository immutable-release setting. After it reports `PASS`,
   replace the workflow-generated draft notes with the matching `X.Y.Z-rc.N`
   changelog section, then publish the draft as a
   **prerelease** with Latest disabled. Confirm the API reports
   `immutable=true`, `prerelease=true`, and `draft=false`.
3. Keep the validation host in **normal** maintenance mode, wait for active
   jobs to drain, and take the encrypted pre-update backup. If the installed
   Updater cannot create a full recovery point, follow the
   [manual full recovery point procedure](docs/update-recovery.md#manual-full-recovery-point)
   before applying the RC.
   With `rollbackCompatible=false`, the Updater refuses application-only
   rollback. Restore the pre-upgrade database and all application storage
   from one verified point with the attested release in its manifest. Restore
   required host configuration from its separate backup. Record the effective
   legacy `ARTIFACT_RETENTION_HOURS` value,
   renderer image selection, and backup timer schedule. Keep `reject-new-jobs`
   disabled for the production render smoke. The Update Manager quiesces writers
   before taking its full recovery point. For the first managed RC on v1.7.4,
   install the matching guarded RC package after the native `verify_only`
   checks. Run `sudo /usr/bin/n624-latex server update-preflight`, then
   `sudo /usr/bin/n624-latex server updater-bootstrap upgrade X.Y.Z-rc.N`.
   Confirm the new Updater is active and leave automatic apply off.
   Apply the exact RC explicitly. A
   legacy v1.2.x host uses the one-time
   transition command, while a split-manager host uses
   `n624-latex admin update apply X.Y.Z-rc.N --reason "Validate release candidate" --yes`.
4. On that host, verify the active release and non-root Update Manager identity,
   all services and timers, and database migrations. If migration 041 ran,
   compare the backfill on existing Jobs with the
   [preflight value](deploy/migrations/README.md).
   Verify the saved renderer image selection and the active Runtime, and that
   `latex-renderer-backup.timer` is active on the configured schedule. Follow the
   [RC backup verification procedure](docs/update-recovery.md#rc-backup-verification)
   and require a `latestVerification` receipt for the intended archive with a
   `verifiedAt` timestamp later than the verification request.
   Check Japanese/English PDF and PNG rendering, client/MCPB downloads, browser
   authentication and Admin UI, public/private route boundaries, TeX state
   restoration, and a follow-up stable update check. Do not create the stable
   tag if any check fails.
5. On the reviewed release branch, prepare Stable by replacing
   `X.Y.Z-rc.N` with `X.Y.Z`. Update the Stable pointer in
   `docs/self-hosting-release.json`, the README and setup pins, and all 18
   self-hosting guides. Move the release's notes from **Unreleased** into a
   dated `X.Y.Z` changelog section. Create the protected stable tag and run
   `server-release` with `release_kind=stable` and the tested RC in
   `candidate_tag` after verifying the immutable-release setting. The workflow
   verifies that the RC is a published immutable prerelease, is an ancestor of
   the stable tag, shares the same version core, and has no executable difference
   other than the exact version replacement.
6. Edit the stable draft with the `X.Y.Z` changelog section. Keep the
   manifest-derived rollout note as a separate line. For releases that require
   the build receipt, the note directs operators to apply v1.7.3 and wait for its
   Updater to activate before applying this release. After the final notes edit,
   run `pnpm verify:release-draft vX.Y.Z`. Require `PASS` for the assets, the
   rollout notes and the immutable-release setting. The server bundle records
   `validatedCandidateTag` in `.latex-renderer-release.json`.
7. Use one trusted Debian host and account with a full reviewed checkout
   (including the v1.7.4 commit), Node.js, Git, flock, curl, GnuPG, APT,
   dpkg and a current authenticated GitHub CLI. Export
   `N624_APT_FINGERPRINT` with the independently confirmed primary fingerprint.
   Reserve release operations through promotion. Change Latest only through
   these commands on this host. They share `/run/user/$UID/n624-latex-stable.lock`
   in the account's private runtime directory. Run both from a clean repository
   root with GitHub origin. Publication requires HEAD at the fetched Stable tag
   (detached or on the reviewed release branch at that commit). Promotion
   requires HEAD at freshly fetched `origin/main`.
   GitHub offers no atomic conditional update or authorization dry run.
   The commands check repository write access and both `repo` and `workflow`
   scopes for publication and restoration. A policy change, expired login
   or API outage can still prevent either write.
   Run
   `node deploy/apt/publish-stable.mjs vX.Y.Z`. It repeats draft verification,
   publishes with `make_latest=false` and checks that `/releases/latest` still
   identifies the previous Stable. Record both release IDs, both tags, the
   resolved commit and server archive SHA-256. On interruption check the draft,
   published tag and Latest before retrying. Reverify an edited draft. For
   changes to immutable assets start with a new RC.
8. Run **publish-apt** on `n624-dev/apt` main for that Stable tag with both
   switches off. Confirm both native installations and the signed Pages
   downloads. Save the successful run ID, attempt and attested
   `apt-evidence.json`. On failure keep the previous Latest, check the signing
   environment, indexes and Pages. After a failed deployment, start a fresh
   publication or rerun all jobs including signing. If only evidence failed,
   rerun verification after propagation. Use the successful attempt number.
   Use `verify_only` for RC installation checks only.
9. From reviewed main on the same host run
   `node deploy/apt/promote-stable.mjs vX.Y.Z RUN_ID ATTEMPT`.
   It downloads the evidence, checks the successful main workflow attempt,
   provenance, live repository and legacy controller, then sets Latest and
   confirms it with three consecutive reads and another admission check.
   Exit 0 means promoted, 2 means already promoted and verified, 1 means
   verification or setup failed, 3 means the previous Latest was restored
   and 4 means unresolved. On failure check Latest and the published tag.
   For an interrupted or unresolved write, stop all release operations,
   check for another maintainer's change and reconcile with the recorded IDs.
   Only for manual recovery, if still appropriate, use the printed
   `gh api --hostname github.com repos/n624-dev/latex-renderer/releases/PREVIOUS_ID -X PATCH -f make_latest=true`
   and confirm the previous ID three times via `gh api repos/n624-dev/latex-renderer/releases/latest`.
   Retry with matching evidence. Republish APT for expired or superseded evidence.
10. The release event tests Homebrew and WinGet against the explicit tag.
    Merge the updated setup pins into main after promotion. Then publish
    the tap and catalog changes and deploy the public
    guides with the matching Latest client. If an issue appears later, restore
    the prior Latest separately from package and [application recovery](docs/update-recovery.md).
    To restore an older APT pair, run **publish-apt** for that tag with
    `recovery` enabled. The initial APT predecessor is 1.7.2 from run
    46023193957. The previous GitHub Latest is v1.12.1.
    `sudo apt install n624-latex=X.Y.Z` selects a version for one install.
    Persistent pinning needs a separate APT policy. Keep the installed host
    policy and guarded Updater.

See the [APT operator guide](deploy/apt/README.md) for package checks.
Complete the installed transition gate and coordinated guide rollout before
using this sequence for a public release.

Use a current, authenticated GitHub CLI with access to the draft and
attestations and Administration read permission on `n624-dev/latex-renderer`.
The verifier downloads the draft to a temporary directory, requires the exact
nine-file set, and checks each distribution file against `SHA256SUMS` and the
provenance attestation for the release workflow, tag and source commit. It checks
the repository setting with `gh api repos/n624-dev/latex-renderer/immutable-releases`
and exits nonzero on any failed check, including when GitHub denies access to the
setting. For stable drafts it also reads the verified server manifest and checks the
prerequisite in the current notes. The verifier uses read-only GitHub operations
and removes the temporary downloads. If the notes, assets, or tag change after
verification, run it again
before publishing.

Both workflow modes upload nine files to a draft first: the server bundle
(`latex-renderer-server-X.Y.Z-managed.tar.gz`), the client ZIP
(`latex-renderer-client-X.Y.Z.zip`), the signed MCPB
(`latex-renderer-local-X.Y.Z.mcpb`), the authoring, ChatGPT and Claude plugin
ZIPs (`latex-renderer-{authoring,chatgpt,claude}-plugin-X.Y.Z.zip`), the
Windows x64 and arm64 CLI ZIPs (`n624-latex-X.Y.Z-windows-{x64,arm64}.zip`),
and the combined `SHA256SUMS`. Publication locks the tag and assets. The
workflow's repository-scoped token cannot read the administrative
immutable-release setting, so a maintainer verifies that setting before every
candidate or stable publication. Latest checks and automatic policy deliberately
ignore prereleases; RC installation requires its exact version and an audited
owner action. The updater rejects older mutable releases, including v1.0.0;
v1.1.0 is the first updater-compatible server release.

The disposable update hosts acquire and verify their historical baseline before
activating local HTTPS. Host preparation creates the fixture certificate and
configuration but leaves nginx stopped and does not add the fixture hostname or
install its CA into the system store. Baseline acquisition retains immutable
release identity, checksum, publisher/workflow/tag/commit attestation, and archive
validation. Only successful acquisition enables fixture DNS, CA trust and nginx;
the same real HTTPS update/recovery tests then run. A failed acquisition stops
without a retry or fixture activation. Its bounded DNS/TLS diagnostic event
omits credentials, headers, response bodies and raw certificate dumps. Any later
diagnostic probe is distinguished from the original failed connection.

The previous runtime is retained for rollback, including the legacy runtime that
was active before the first managed switch. Managed rollback re-derives the
previous Base/language selection using the current renderer code; the initial
legacy rollback target is retained as-is. Cleanup protects both current and
previous managed Runtime/Base image IDs even if the active target is temporarily
the legacy rollback image. If service restart or inventory activation fails,
`renderer.env` and the previous inventory are restored and the old consumers are
restarted.

The Image Manager runs as a separate localhost-only privileged service. The
Admin API does not receive the Docker socket or arbitrary command execution; it
can call only the Image Manager's allowlisted operations. The helper itself
connects only to the dedicated `latex-render-worker` rootless Docker daemon. Its
systemd sandbox uses `/var/lib/latex-renderer-image-manager/tmp` as the explicit
shared writable temporary root so paths passed to the separate rootless Docker
daemon remain visible while `ProtectSystem=strict` stays enabled. Worker,
Internal API, and Remote MCP require successful Image Manager startup/restoration
before they can start, preventing persisted managed state from silently falling
back to the legacy bootstrap image.

The signed advisory checkpoint and its verification history live in the
root-owned `/var/lib/latex-renderer-image-manager` directory. Host preparation
migrates existing manager state and checks that the worker can read it and the
service accounts cannot modify it or replace its directory entry. Migration
retains known affected scope and requires a successful refresh to renew
checkpoint authorization.

Only entries valid when accepted can add warnings or withdraw affected scope.
An established warning survives entry expiry until a verified replacement or
valid withdrawal clears it. On a host that records a Base index, the Image
Manager saves the verified native manifest and config digests with the Runtime.
It retains that Base identity and its signed CVE requirements when the Runtime
ages out of the current and rollback records, so pinned previews can still match
platform-specific advisories after Base cleanup.

A replacement Base needs fresh signed coverage for the source Base's stored
CVEs and its applicable or unresolved advisories. An affected-only entry keeps
its scope in force until a signed supersession remediates or explicitly
withdraws it. If the manager cannot determine applicability or verify coverage,
it keeps the configured Runtime, records a warning, and retries. Deferred
previews keep the pinned Runtime, log the reason, and check again on subsequent
requests.

The worker account and its rootless Docker daemon are trusted to build and run
Runtimes. Rendering already uses that daemon, so if the account or daemon is
compromised, the signed-fix evidence the Image Manager recorded from it is
unreliable. A manager-owned builder is planned in [issue #553](https://github.com/n624-dev/latex-renderer/issues/553).

With security updates enabled, a new Runtime activation requires a current
verified checkpoint or an explicit, audited override. If a deployment rebuild
is blocked, the configured Runtime continues rendering and the Image Manager
records the reason. Rebuilding the same immutable Base preserves its stored
coverage and still requires verified build provenance for an installed fix.

Image operations normally complete or fail through their retained operation
record. A five-minute watchdog checks for an operation that has remained running
for more than four hours. If one is stale, it restarts the Image Manager; startup
marks the interrupted operation failed and restores/revalidates the persisted
Runtime before the watchdog restarts renderer consumers that had been active.
This bounds the manager-side operation lock instead of allowing every later
apply/rollback to remain blocked indefinitely. Operation logs are retained for
30 days and temporary files for one day by tmpfiles policy plus a daily cleanup
timer. Image and language apply inputs are schema-validated by the common Admin
API and language collection identifiers are additionally validated by the
runtime build script before they can reach `tlmgr`. Mutating TeX-environment
requests are also recorded in the existing database audit log with the requesting
admin actor. Country changes are rejected while an image operation is active so
a long apply cannot overwrite a concurrently saved country override.

## Safe rollout order

1. Enable maintenance mode `reject-new-jobs`, let active work drain, stop the worker, and take the pre-migration database backup.
2. Verify exact `PUBLIC_ORIGIN`, deployment/authentication mode, root-owned secret files, and the selected external issuer/audience. Apply all pending migrations through Migration 016. Do not start an older release against schema 16.
3. Bootstrap or verify at least one active owner with an explicit provider/issuer/subject identity or password credential. Never claim an account by email. On a clean install, the first deployment defers only the authenticated render smoke test until this bootstrap is complete; run `smoke-test-production.sh` after the TeX environment is ready.
4. Start the common loopback services and verify their local health. Confirm ports 3100-3105 are unreachable from an external interface.
5. For Cloudflare, configure `/auth`, `/app`, `/admin`, and `/oauth/authorize` in the intended Access application when Access is the selected authentication mode; deploy the Gateway Worker, reconcile Tunnel paths, preview public Web, and apply only the explicit Worker Routes. For OIDC/password, do not create a conflicting Access policy in front of the login callbacks.
6. For standalone, enable the standalone gateway, validate and reload exactly one TLS reverse proxy example, verify that spoofed Cloudflare/client-IP headers are replaced, and confirm that Internal API and manager endpoints have no route.
7. Run unified-origin and public/private boundary smoke tests. In a signed-out browser, verify that `/app/` and `/admin/` enter the configured login flow while `/docs/` stays public. Sign in as a user and as an owner/admin, then verify logout and CSRF rejection.
8. Run a real English/Japanese PDF and SVG render, verify Remote MCP consent with the same browser session, start the worker, and disable maintenance mode. Retain the pre-Migration-007 backup until a restore drill succeeds.

## Public Web CI and preview

Every pull request runs `pnpm check` in `.github/workflows/ci.yml` with only
`contents: read`. The public Web workspace build performs all of the following
before the PR can merge:

1. Generate the deterministic client and public static asset tree.
2. Run a Wrangler deploy dry-run, including the Static Assets limits check.
3. Start `wrangler dev --local` on an ephemeral loopback port.
4. Probe representative HTML, CSS, OpenAPI, redirect, security-header, and 404
   behavior against that local Preview.

The workflow receives no Cloudflare secret and contains no deployment step, so
fork and external pull requests cannot publish a Worker or alter production
routes. For an interactive equivalent Preview, run:

```bash
pnpm --filter @latex-renderer/public-web dev
```

## Public Web production deploy

Use the guarded deployment command from a clean, up-to-date `main` checkout:

```bash
pnpm exec wrangler login
export PUBLIC_ORIGIN=https://latex.example.com
export CLOUDFLARE_ACCOUNT_ID=REPLACE_WITH_ACCOUNT_ID
export CLOUDFLARE_ZONE_NAME=example.com
export LATEX_RENDER_PUBLIC_PREVIEW_URL=https://REPLACE_WITH_WORKER_SUBDOMAIN.workers.dev
deploy/scripts/deploy-public-web-production.sh
```

The command rejects another branch, a dirty worktree, or a local commit that
does not exactly match `origin/main`. It records the active Worker version,
runs the complete repository check and local Preview before changing remote
state, uploads the Worker, verifies the `workers.dev` URL, applies the route
allowlist, and runs both production smoke suites. A failed build or Preview
therefore cannot update production. If post-cutover boundary verification
fails, the command removes the public routes and verifies the VPS fallback.

The operator credential needs only Account Workers Scripts Write, Zone Workers
Routes Write, and Zone Read for your deployment zone. Tunnel, Access, DNS, and
account administration permissions are not needed by this public-only deploy. Keep the
credential in Wrangler's user login or `CLOUDFLARE_API_TOKEN`; do not add it to
the pull-request workflow.

The production release command deploys and smoke-tests the local services and
Workers before reconciling the Tunnel routes. The invoking user must already be
logged in with Wrangler and have the required Worker, Route, and Tunnel access:

```bash
# Keep the configured Gateway Worker file outside the repository at
# /etc/latex-renderer/gateway-worker.wrangler.jsonc (root:root, mode 0600).
# Keep Account, Tunnel, and Zone identifiers in /etc/latex-renderer/deployment.env
# (root:root, mode 0600). Edit both host-local files with deployment values.
pnpm exec wrangler login
# First installation only, from the verified published release bundle:
sudo /usr/local/bin/node deploy/scripts/bootstrap-published-host.mjs <published-version>
```

Existing hosts use the authenticated Update Manager rather than rerunning the
first-install bootstrap. The internal deployment driver requires a sealed
root-owned control tree and a separate non-root build tree. The independent
Updater layout, activation journal and release-only CI are documented in
[independent-updater.md](docs/independent-updater.md).

After all production smoke tests pass, the command retains the three newest
immutable host releases (and always preserves the active release). For legacy
renderer mode it removes only dangling images after verifying that the tagged
renderer image still matches the immutable image ID in `renderer.env`. If either
the active or previous rollback target is a managed TeX Runtime, generic Docker
image pruning is skipped; cleanup is delegated to the Image Manager so the
current/previous Runtime and current/previous Base remain available for rollback.
Failed or partially verified deploys do not run this cleanup.

To inspect or apply only the remote Tunnel change, use:

```bash
export PUBLIC_ORIGIN=https://latex.example.com
export CLOUDFLARE_ACCOUNT_ID=REPLACE_WITH_ACCOUNT_ID
export CLOUDFLARE_TUNNEL_ID=REPLACE_WITH_TUNNEL_ID
node deploy/scripts/sync-cloudflare-tunnel-config.mjs
node deploy/scripts/sync-cloudflare-tunnel-config.mjs --apply
```

The script reads the current remote configuration, replaces only the exact
`latex.example.com` routes, preserves every unrelated shared-tunnel route,
and verifies the resulting Cloudflare configuration version by reading it back.

The public Worker remains route-free in `apps/public-web/wrangler.jsonc` so an upload cannot
accidentally claim the entire shared hostname. Inspect, apply, and verify its
path allowlist with:

```bash
export PUBLIC_ORIGIN=https://latex.example.com
export LATEX_RENDER_BASE_URL=$PUBLIC_ORIGIN
export CLOUDFLARE_ACCOUNT_ID=REPLACE_WITH_ACCOUNT_ID
export CLOUDFLARE_ZONE_NAME=example.com
pnpm --filter @latex-renderer/public-web run deploy
node deploy/scripts/sync-public-worker-routes.mjs
node deploy/scripts/sync-public-worker-routes.mjs --apply
deploy/scripts/smoke-test-public-worker-boundary.sh
```

The boundary smoke test retries public paths for up to two minutes because new
zone routes can become visible across Cloudflare edge servers incrementally.
Private and dynamic boundary violations still fail immediately.

The allowlist contains only `/`, `/docs`, `/downloads`, `/assets`, `/openapi`,
and `/client` route patterns. `/admin`, `/admin/api`, `/api`, `/status`, upload,
job, and artifact requests continue through the existing Gateway/Tunnel/VPS
boundary. The reconciler refuses to replace a matching pattern owned by another
Worker and preserves all unrelated zone routes.

Remote MCP and OAuth are not public Worker assets. Verify discovery and the bearer challenge after deployment:

```bash
curl --fail "$PUBLIC_ORIGIN/.well-known/oauth-protected-resource/mcp"
curl -i -X POST "$PUBLIC_ORIGIN/mcp"
```

The second request must return `401` with a `WWW-Authenticate` link to the protected-resource metadata. Then add the deployment's `/mcp` URL as a Claude custom Web connector and complete one user OAuth consent flow.

For a trusted MCPB release, set `MCPB_SIGNING_CERT_FILE` and `MCPB_SIGNING_KEY_FILE` to a code-signing certificate and its private key while running the client build. Builds without both variables use an ephemeral self-signed certificate so CI and local clean-install tests still verify cryptographic integrity, but Claude Desktop may show an untrusted-publisher warning.

## Rollback

Managed upgrades and rollbacks start from released versions.

### Recovering v1.7.x

Follow the [recovery procedure](docs/update-recovery.md#recovering-v17x).
Application-only rollback is unavailable. Restore the verified database and
complete storage from one pre-upgrade point with the attested release recorded
in its manifest. The highest `schema_migrations.version` must match that
release's last numbered file in `deploy/migrations` (49 for v1.7.8, 48 for
v1.7.3–v1.7.7, 32 for v1.7.2).

From v1.7.3 onward, signed TeX advisories are supported. Use
`--configure-runtime-restore` with the target release to remove any remaining
v1.7.2 overrides, then run `systemctl daemon-reload`. Leave any existing pause
for Image Manager to clear on recheck with the image refresh timer active.
In these releases, the pause can persist until a signed advisory catalog is
published. Inspect the recorded result even after the pause clears.

#### Recovering v1.7.2

Only [v1.7.2 recovery](docs/update-recovery.md#recovering-v172) requires
installing Runtime overrides and running `--record-recovery-pause`. Save the
output in the recovery log. While v1.7.2 is active,
signed-advisory checks, Runtime activation safeguards, automatic fixes and
retries, and automatic image refresh are paused. The legacy timer can still
show as active. Avoid **Check for the latest version**, **Apply**, and **TeX
rollback** in the legacy Web UI, CLI, or API. These operations remain available
at the operator's risk and can change the Runtime without a signed check.

Upgrade to v1.8 or later to restore protection. After an upgrade to
v1.7.3–v1.7.8, the pause can persist until a signed advisory catalog is
published. When the check runs, the Image Manager compares the active Runtime with the
current signed checkpoint, clears the pause, and records the recheck result in
**TeX environment**, `n624-latex admin tex status`, and the operation log. If an
affected Runtime cannot be safely replaced, it keeps rendering with a warning
and automatic security updates retry if enabled.

### Public routing and manual recovery

The public-only emergency commands do not require a clean main checkout:

```bash
# Fastest recovery: return all public paths to the independently running VPS.
deploy/scripts/deploy-public-web-production.sh --rollback-vps

# Restore a known Worker version while leaving the public route allowlist on.
deploy/scripts/deploy-public-web-production.sh --rollback-version <version-id>
```

`wrangler rollback` creates a new deployment of the selected version at 100%
but does not change route associations. Use the exact previous version printed
by the production deploy command. A public Worker rollback alone leaves the database and application in place.
For an application rollback, check the [migration notes](MIGRATIONS.md) first.
This release blocks application-only rollback. Stop admission and all writers,
restore the verified pre-upgrade database and matching storage, then start
the matching release and services.

1. Disable only the public Worker Routes and verify that the old VPS pages answer again:

   ```bash
   node deploy/scripts/sync-public-worker-routes.mjs --disable
   curl --fail --silent --show-error https://latex.example.com/ | grep -F 'LaTeX Renderer'
   curl --fail --silent --show-error https://latex.example.com/downloads/ | grep -F '最新版ZIP'
   ```

   A Worker version rollback alone does not remove its route associations;
   `--disable` is the production-origin rollback switch. Reapply the verified
   routes with `--apply` after the incident is resolved.

2. Restore the prior remote Tunnel and Access configuration.

## Health and logs

Run the combined route and endpoint health check after deploys and during an
incident:

```bash
deploy/scripts/check-public-web-health.sh
```

It verifies route ownership, public Worker responses, Access/no-store
boundaries, Gateway endpoints, Renderer routes, uploads/artifacts, and the VPS
status surface. For diagnosis, inspect the active version and live Worker logs,
then check the independently hosted VPS services:

```bash
pnpm --filter @latex-renderer/public-web exec wrangler deployments list
pnpm --filter @latex-renderer/public-web exec wrangler tail --format=json
sudo systemctl --no-pager --full status latex-renderer-web latex-renderer-api latex-renderer-admin-api
sudo journalctl -u latex-renderer-web -u latex-renderer-api -u latex-renderer-admin-api --since '30 minutes ago'
```

The Worker has persistent invocation logs enabled in `apps/public-web/wrangler.jsonc`; `tail`
is for immediate rollout/incident feedback. Cloudflare logs and VPS journals
must be checked separately because the public Worker and private services have
independent failure and recovery paths.

### 起動復旧と外部プロキシの回帰検証

初回セットアップのowner作成後に中断した場合、認証復旧サービスが設定と管理対象のsystemd unitを再構成してからconsumerを起動します。保守timerの永続的な有効化は、初回セットアップの正常性確認とcommit後に行います。復旧サービスの`ProtectSystem=strict`を維持し、unit再生成に必要な`/etc/systemd/system`を明示的な書込先として許可します。

署名付き更新・復旧CIのfresh-host検証では、実際の復旧サービスとsandboxを使い、owner-readyからの起動、mutation lockの再作成、commit後のtimer有効化、保留中のHTTPS設定の巻戻しを確認します。この検証ではconsumerをCI用の無処理サービスに置き換え、owner DBと既存鍵の保持を検査します。描画と更新後の正常性は、別の実サービスによる更新・復旧検証で確認します。

compact構成の更新失敗後は、GatewayをHTTP activation経由で復元します。復旧点の保護は残るため、失敗原因とサービス状態を確認してから、既存の`update-recovery-host.mjs acknowledge`手順を使います。

Caddyの設定例は、ホスト名を実際の公開名に置き換え、適用前に`caddy adapt --config <設定ファイル> --adapter caddyfile`と`caddy validate --config <設定ファイル> --adapter caddyfile`を実行します。CIはディストリビューション版とchecksum固定のCaddy 2.11.9で設定例を検査します。検査用証明書と設定は一時領域に作成し、公開リスナーの起動や証明書発行は行いません。
