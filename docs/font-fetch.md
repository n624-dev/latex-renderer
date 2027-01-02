# External font intake

The [browser API](../openapi/app.openapi.yaml) connects the signed-in account
to [externalFontFetch](../packages/renderer-core/src/font-fetch.ts) and the
[Worker](../apps/renderer-worker/src/font-intake.ts). The API and Worker accept local files independently
of download policy. See [host setup](#host-setup) for optional inputs.

## Browser handoff

Use the same origin, session cookie and mutation CSRF header as the existing
app routes, including from Admin Web. All paths here start at `/app/api/v1`.
Keep the transfer ID in the initiating session. Do not send a URL, an account
ID, a selection name, inspection results or permissions.

1. Read `GET /fonts/families?scope=private` for your account. Administrators
   use `scope=shared` to manage fonts for everyone. Pass `pageSize` (1–50)
   and `cursor` for following pages. Render each family in `items` once per
   group as described below. Show file intake only when `local` is true.
   Offer only the sources in `providers`. An empty array hides external search.
   Do not infer access from saved policy or a previous page.
   Use each item's [automatic update status](#automatic-update-status)
   for every family displayed in that group.
2. Send `POST /fonts/transfers` with the scope and a strict request. For example
   `{"scope":"private","request":{"source":"google-fonts","query":"Noto Sans","offset":0}}`.
   Use the same query shape for all three sources. Search Google Fonts and
   Fontsource by family name and
   GitHub Releases by `owner/repository`. The optional offset is 0–10,000.
   Exact GitHub and Fontsource requests in `FontTransferRequest` still work.
3. Read the initial state from the 202 response. Poll
   `GET /fonts/transfers/{transferId}` about once a second with
   `X-Background-Refresh: 1`. Respect Retry-After. Keep the cancel button during
   `waiting`, `fetching`, `upload`, `inspecting`, `choose`, `confirm` and
   `registering`. Send `DELETE` to that same path to cancel. Continue polling
   during `cancelling`. An already committed addition stays `added`.
4. For `choose`, display either `candidates` (up to 64, with `total`) or
   the inspected `choices` with linked names and variants. Use `name` and
   any reported `variantCount` and `license`. For GitHub, group filenames by
   `release` and select the release marked `latest` first when available.
   For a Fontsource candidate, select from its `subsets` and post both
   values together, for example `{"index":0,"subset":"japanese"}`.
   For other selections post `{"index":0}` to `/fonts/transfers/{transferId}/selection` for the first
   entry. The index is relative to this response. Cancel before a new query
   or offset. A single inspected group needs no group selection.
5. For `confirm`, show every name in `sharing.names`. Use `sharing.shareTerms`
   to show each filename, licence and per-face embedding restrictions, as in
   the existing share dialog. Render embedded text as plain text. New files
   have no reviewed sharing decision (`share: "unknown"`). `sharing.fsTypes`
   lists the distinct flags for the group. Everyone can use a shared font
   and read the file through TeX. For an existing private font, the checkbox
   confirms review of the terms and sharing scope. It does not record a
   grant of redistribution rights. Administrators decide whether they have
   permission. A restriction or a recorded `deny` does not disable sharing.
   Post `{"confirm":true}` to the selection path only after explicit confirmation
   for that group.
6. For local files use `source: "local"` and an ordered `files` array of
   `{filename,size,sha256}` objects. Accept TTF, OTF, TTC and OTC up to 32 MiB
   each, at most 64 files and 64 MiB total. During `upload` send their exact
   concatenated bytes once to `POST /fonts/transfers/{transferId}/files` as
   `application/octet-stream`. The server checks every length and SHA-256
   digest before dispatch. The screen needs only file selection.
7. Stop at `empty`, `cancelled`, `failed` or `added`. For failure translate
   `error` and, when present, show `limit.count`, `limit.limit` and `limit.unit`.
   After success use `fontId` for the whole group. Refresh the list on completion
   or an uncertain outcome. A lost polling response does not cancel accepted
   work. Never replay an addition or confirmation automatically.

One API process holds at most one active transfer per user, nine active in
total, three resident distributions and 256 records including completed ones.
Upload and each choice expire within 90 seconds, subject to the remaining
operation deadline. Results expire after five minutes. A restart loses these
handles. A different login cannot resume them. Reconcile from the family list.
Keep requests on the same process.

## Dispatch and activation

Both `AdminDependencies.fontFamilyIntake` and
`WorkerConfig.fontInspection.familyIntake` must be supplied by
the [API startup](../apps/admin-api/src/server.ts) and
[Worker startup](../apps/renderer-worker/src/index.ts) with their existing
peer UIDs. A missing peer disables dispatch. The API holds off
idle shutdown while a transfer or maintenance pass is running.
The external policy and general-user permission also default to off.
Fontsource requires an administrator and an unpaused database. Debian is unavailable even with trusted host inputs. Neither API keys nor MCP
grants authorize these browser operations.

The API rechecks the same session, role, security version, maintenance
generation and applicable provider policy through publication. Verified source
pins and inspection digests survive restarts in `font_fetch_observations`.
The Debian verifier advances one row per codename in `font_debian_releases`
after verifying the signed Release and the full Packages index. It rechecks
that date and digest through publication. Cancellation leaves the verified
history intact. Neither table grants access.
The Worker reads only locked requests, checks the complete distribution and
loads the selected faces under the current runtime lease. The API verifies the
reply and stored files before publishing and sharing in one transaction.
Failed staging stays inaccessible pending normal storage cleanup.
Retiring a version leaves both verification tables intact.
The app uses the private family page for additions and account storage for
usage. Regular users can inspect shared files through the existing file list.
Only administrators can request the shared family page, so the regular
shared list cannot identify linked collections. Administration shows
shared groups, the effective update state and the latest available result.
The browser requests `X-Font-Family-Links: 1` on its separate actor-bound
update read. Only a signed-in administrator receives `sharedFontId` for an
active shared family on their own target. Expand its row for the history.
Private targets, off-page groups and older replies without a link retain
their histories below the list. API keys receive the original fields.

## Calling the service

Create one instance per trusted policy generation. Pass the permitted source
names in `enabled`. Invalidate existing operations when that policy changes.
Keep the instance, source evidence and file handles on the server.

1. Supply a cancellation signal and a synchronous `current(source)` decision.
   Check the actor, operation, permission and policy generation each time.
   Abort the signal on revocation so a pending read or inspection also stops.
2. For Google Fonts, call `refreshGoogle(owner)` before a search session. Call
   `searchGoogle(owner, query, offset)` locally for pages of up to 64 families.
   Pass a result ID to `googleStyles(owner, id)`. Use the returned handle's
   `acquireFamily(operation)` to inspect every listed file in order. Replacing the index invalidates older handles.
   A failed refresh cannot extend the 24-hour lifetime.
3. For another provider use `search(operation, source, query, offset)`.
   Keep the returned handle private to the transfer. Its single-use
   `select(index, subset?)` resolves the original row for the same operation.
   It returns the identifier for the existing lookup and either the verified
   family or the distribution for group selection. Each search uses the same
   queue, rate and response budgets as a separate catalogue operation.
   For a Fontsource family use `fontsourceFamily(operation, identifier)`
   with source, id, version, subset and format. For Debian and GitHub call `acquire(operation, identifier)`. Use only the
   fields below. Never let a client supply a URL, archive member or trust policy.
4. Supply `accepts(pin, evidence, inspectionSha256)` on the operation.
   Compare the source and its evidence with the live selection and durable
   pins. The inspection digest is absent until the reader returns. Check it
   against any previous observation before accepting the result. In-memory
   pins last for one policy generation and cannot protect a restart on their own.
5. Reserve capacity before dispatch. Bind `inspect(file, bytes, signal)` to
   [inspectFetchedFontIsolated](../apps/renderer-worker/src/font-inspection.ts)
   through an authenticated Worker after normal admission. Keep Docker access
   on the Worker. Return its complete binary reply. The receiver checks it
   against a private copy of the download. Never accept a client inspection.

## Sources and limits

All requests use HTTPS on port 443. The client resolves public addresses,
pins each connection, verifies the certificate for that host and
checks the peer before sending HTTP. All downloads require a complete 200
response. [Debian](#debian) downloads and [GitHub release assets](#github-releases)
can take one intermediate 302 per file. Both requests count toward the same limits of 66 requests and
100 MiB across all response bodies. This covers 64 files plus metadata and a
manifest. The Google name index and style lookup are separate operations.
All files share the same verification and cancellation context.

One transfer runs per process. The catalogue shares this slot and the limit
of 24 request starts per rolling minute. Additions wait in arrival order.
The queue holds eight additions. A GitHub addition takes three requests
or four with a redirect. The five-minute queue limit allows a full transfer to finish and
bounds the lifetime of queued credentials. Large families can exhaust this
allowance. Each rate wait takes at most one rolling minute and counts toward
the active transfer's five minutes. A request times out after 30 seconds
without headers or body progress. Each inspection has 30 seconds. After the
last successful inspection, registration has its own 120 seconds. Recheck
cancellation, live permissions and all content pins through publication.
A 429 pauses that origin according to `Retry-After` (default one minute).
There is no automatic replay.

### Screen integration

Pass `progress(state)` on the owner. On `waiting` show
`fontTransferMessages(appLabels(locale)).FONT_FETCH_WAITING` in a status
region. Clear it on `fetching` and on completion. Keep cancellation available
in both states. Abort the same signal when the user cancels or loses access.
Use the [shared labels](../apps/admin-web/src/font-transfer-messages.ts)
in both views. The public failure codes are `FONT_FETCH_CONNECTION` (503),
`FONT_FETCH_BUSY` (429), `FONT_FETCH_MISSING` (404), `FONT_FETCH_SIZE` (413),
`FONT_FETCH_UNSAFE` (422) and `FONT_FETCH_DENIED` (403). Use
`FONT_FILENAME_CONFLICT` for a name collision. Never display raw upstream
messages, addresses, paths or exception details. Keep structured group
limits separate as described below.

### Google Fonts

Supply the migrated SQLite connection in `googleIndex` (defaults to the
Fontsource database). Without a database the instance only caches in memory.
A single row retains the six bounded responses, timestamp and checksum.
Reloading replays all structural and tree checks. Reuse a verified snapshot
for 23 hours, then refresh on demand. Replace the row only after all checks.
Search and pagination make no requests. A damaged or expired row alone
cannot authorize selection. Weekly updates use the same catalogue checks.

Read up to 10,000 names from `fonts.google.com/metadata/fonts` without an
API key. This endpoint is separate from the documented
[Developer API](https://developers.google.com/fonts/docs/developer_api).
Use `api.github.com` for the [main commit](https://docs.github.com/en/rest/commits/commits#get-a-commit)
of [google/fonts](https://github.com/google/fonts) and its
[trees](https://docs.github.com/en/rest/git/trees#get-a-tree).
Verify Git tree and blob IDs and use only the selected commit under
`raw.githubusercontent.com`. A family can be searchable even when the tree
has no unique matching directory. Require a matching family in `METADATA.pb`
and a listed file. Match the reader's family, weight, slant and PostScript
name. The commit-to-tree mapping relies on the official HTTPS response.

### Debian

This verifier is internal only. Browser requests and policy changes cannot select it.

Search requires a trusted local `debian.localRelease(signal)` reader for
InRelease or Release with Release.gpg, plus `debian.packages(index, signal)`.
The database floor alone carries no names. No HTTP fallback runs during
search. Verify the [signed index](https://wiki.debian.org/DebianRepository/Format)
through its final byte before returning up to 10,000 unique eligible names.
Selection checks the floor again and requires the same signed release date
and digest during the existing online acquisition.

Internal fixtures use `source` set to `debian-main` and a binary `packageName` in section
`fonts`. Derive the directory from signed `Source` (default `Package`).
The prefix is the first letter or the first four characters for lib packages.
Match the binary name, epoch-free version and architecture exactly. For
example, `fonts-lmodern` comes from `pool/main/l/lmodern/`.
Supply the trusted suite, codename, architecture, key, fingerprints and
freshness limits in `debian`. Start each InRelease, Packages and package
download at `https://deb.debian.org`. Accept a direct 200 or one 302 to
[Debian's Fastly mirror](https://deb.debian.org/). The single Location must
match `https://cdn-fastly.deb.debian.org` plus the original path exactly.
Reject credentials, explicit ports, queries, fragments and further redirects.
Discard the redirect body after counting up to 64 KiB against the transfer
limit. Resolve and pin the mirror independently, verify TLS again and send
fresh headers without cookies or credentials. The
[signature verifier](../packages/renderer-core/src/font-debian-verifier.ts)
checks InRelease before the full plain Packages index and package are checked
against their signed lengths and SHA-256 values. Only members under
`usr/share/fonts/` are eligible.

The plain index can be downloaded up to 64 MiB. For larger or compressed
indexes, `debian.packages(index, signal)` may return a local plain APT list
as bounded chunks up to 256 MiB. The signed digest still applies. A missing
expiry, unsupported signature set or unavailable plain list stops acquisition.
Pass the application database as `debianIndex`. The resolver also accepts the same
database through `googleIndex` or `fontsource`. Without a database Debian intake is
disabled. The [release history](font-debian-source.md#release-history) survives
policy changes and restarts. After restore enforce the later of the stored date
and `minimumReleaseDate` and require the same digest at the stored date.

### GitHub Releases

Read the public repository and the [latest release and release list](https://docs.github.com/en/rest/releases/releases).
Search the latest release plus the default page of 30 releases, counting
each release once. Only eligible assets enter the total. An ineligible
latest release leaves older assets unmarked. Check the repository, release,
tag, asset ID, filename, size and digest again before download.

Use `github-releases` with `repository`, `repositoryId`, `releaseId` and
`assetId`. Require a public repository, an immutable published release and
one uploaded asset with a SHA-256 digest. Request the binary from the
[asset API](https://docs.github.com/en/rest/releases/assets) on `api.github.com`.
Accept 200 directly or one 302 with a single HTTPS location on
[`release-assets.githubusercontent.com`](https://docs.github.com/en/actions/reference/runners/self-hosted-runners).
Require the existing release asset path format with the verified repository ID.
Count the redirect body against the transfer limit and cap it at 64 KiB.
Resolve and pin the destination again, build fresh headers without credentials
and verify the final size and SHA-256 against the release metadata.
Keep signed URLs out of logs, errors and stored evidence.

### Fontsource

Filter the [family list](https://fontsource.org/docs/api/reference/listFonts)
locally. The server takes the current npm version from the selected
[family detail](https://fontsource.org/docs/api/reference/getFont), checks
the family, subset and any supplied licence and package version, then uses
WOFF2. Separate style and weight lists cannot prove the number of variants.

For a single file use `fontsource` with `id`, exact npm `version`, `subset`, `weight`, `style`
and `format`. For a family omit `weight` and `style` so all styles are
checked together. Variable files use `wght` and WOFF2. For static distributions match the variant from
`api.fontsource.org` to the exact [versioned npm file](https://www.jsdelivr.com/)
on `cdn.jsdelivr.net`. The short path
`/fontsource/fonts/{id}@{version}/{subset}-{weight}-{style}.{format}`
also requires `packages.static` to match the exact npm version. Always download
from the pinned npm path. Check the length and SHA-256 from the
[file list](https://www.jsdelivr.com/docs/data.jsdelivr.com) on `data.jsdelivr.com`.
This is an unsigned distribution. Supply a durable database handle in
`fontsource`. The existing continuity check and first inspected file pin
apply across restarts. The evidence digest occupies the existing
`review_sha256` column. A restore pause blocks acquisition.

## Registration boundary

The returned `pin` identifies the download. Its digest and size must match
both `evidence.artifact` and `artifactBytes`. Each entry in `files` contains
the exact member name, original bytes, output, decoder options and all faces.
Each file is limited to 32 MiB and 32 faces. Fetched archives allow 64
entries. A group can have up to 64 files, with 64 MiB of
distinct stored contents. The public upload and pack limits still apply
to manual uploads and imports.

### Family selection and display

Keep the acquisition handle on the server. The server checks all files,
including unselected ones, before returning a list. For Debian and GitHub
read `choices`. Each entry has `names`, `families`, `fileCount` and `faceCount`.
Show all names together. The limit counts files. Each collection is one
file regardless of its face count. A `FONT_LIMIT` error with unit `files`
gives the observed count and the maximum. The storage budget uses unit
`bytes`. A per-file face limit uses `faces`. No prefix is registered.
A TTC or OTC joins its families into one choice. Follow shared names across
files, including separate regular and bold collections. For one choice call
`selectGroup()` immediately. Otherwise pass the complete chosen `names`
to `selectGroup(names)`. A partial list fails. The server neither splits
collections nor stores files belonging to other choices. A lookup by
`selectFamily(name)` selects the entire group containing that name.
Show the other names alongside the first, for example “同じファイルの
Noto Sans CJK KR、SC、TC、HK も一緒に追加します。”

Use `importLocalFamily(userId, request, choose, authorize)` for a local
font pack or an array of up to 64 ordinary single-file upload requests.
The browser route also passes `scope` and `beginRegistration`. The latter
receives the selected files after inspection, before storage reservation.
For a shared group it waits for the administrator to confirm.
A pack requires administrator permission. Ordinary uploads keep the user's
existing upload permissions and limits. Pass empty version and licence fields
when there is no declaration. Embedded values stay with the inspected faces.
For every OTC file the stored TeX filename ends in `.ttc`. Keep its original
spelling in the inspection evidence or the local name record. Keep the bytes,
digest and face order intact. Check every final filename ignoring case, even
when no file was renamed. A collision cancels the entire import. Selecting
two families with the same filename also fails before rendering.
After inspecting all the files, the server offers a choice if it finds
several groups. The chooser returns all names of one group, immediately or
in a promise. Keep the choice and the upload on the server.
The single-file upload and the
existing explicit whole-pack import keep their public behavior.

Google and Fontsource return the same selected handle directly. Fontsource
checks all declared weights and styles for the chosen subset against one
metadata response and manifest. A missing file fails the acquisition.
Prefer static files when available. When the only package is `variable` at
the exact npm version, the variable flag is set and variants are empty,
load one complete `@fontsource-variable` WOFF2 file per style. Match
`/files/{id}-{subset}-wght-{style}.woff2` exactly. Numbered pieces cannot
substitute for it. Check the inspected default and axis against the declared
weights before registering the group. The offline cases cover Chiron Hei HK
and Chiron Sung HK at 6.0.1.

Each entry in `families` gives `name`, `count` and
`variants`. Show one row per family, for example **Noto Sans JP (9)**.
Show weight, slant, width and style in details. For a variable weight axis
also show the continuous `range` (min and max). The count includes its
default weight and each multiple of 100 in range for each supported slant.

Call `RendererFontStore.applyFamily(userId, handle, expected, worker, signal, authorize)`
with a live authority check and a trusted Worker. For browser additions,
pass `undefined` for `worker` and append the requested `scope` so the
server dispatches to the isolated Worker. For addition pass null
for `expected`. For replacement use the row's `id` and `update.revision`.
The handle rechecks all original bytes and evidence, while storage gets
only selected members. The manifest pin binds their exact order, provider
pins and inspections. Reserve quota and pending disk space together before
writing. A successful operation returns the representative ID, target ID
and revision. Refresh the list after every attempt, including a conflict.
Use `rollbackFamily(userId, expected, worker, signal, authorize)` to load
the last good generation again. Pass the active ID to `change` for sharing,
disabling or deletion. Deletion checks references to every version and
preserves sealed history. Jobs and revisions resolve the exact generation
that issued the selected ID. Up to 16 selections may expand to 64 files
and 64 MiB for rendering.

Use `familyPage(userId, scope, cursor?, limit?)` with `shared` or `private`.
The result contains `items`, `hasMore` and `nextCursor`. Each item represents
one complete group. Render one row per entry in `item.families`. Show the
other `item.names` beside the choice. Use the same action ID for every row
in that group and count its bytes once. Each item adds
`id`, `source`, `scope`, `state`, `version`, `licenseName`, `createdAt`,
`size` (output bytes) and `engines` to the family details. Show unknown
for a null licence. Keep unrelated legacy registrations separate. Only
the target owner receives the internal `update` record. Its `automatic`
field reflects the saved preference. Hide inactive controls. The browser API
omits it and returns `last` only to that owner. With no history, `last` is
null. Otherwise it gives the status, version, time (`at`) and error of the
latest operation. A missing `last` means unknown history. Localize failure reasons.

### Automatic update status

Every item in `GET /fonts/families` has `automaticActive` in both scopes.
Use it for the whole group. A successful manual update or a saved weekly
preference alone cannot establish that the scheduler is running.

| Value | Meaning |
| --- | --- |
| `true` | A running scheduler confirms the current group is covered. This does not mean a download is in progress. |
| `false` | Updates cannot run. Examples include local uploads, disabled or pinned targets, disabled weekly updates, a blocked source or no scheduler installed. |
| `null` | Status is unknown. This includes another owner's external group and missing or unreadable scheduler information. |

When inactive, `automaticReason` identifies a manual upload (`manual`),
a blocked provider or user (`denied`), an inactive saved setting (`disabled`)
or unavailable execution or evidence (`unavailable`). Another owner's
external group always reports `unavailable`. The optional
`deleteBlocked: "in-use"` covers references to any member, including prior
generations, a pin or a running update. It reveals no referring record.
Deletion still validates integrity and repeats all checks transactionally.

Treat an absent field from an older server as unknown. Display unknown
status without a warning. The list of available providers controls intake
only. The endpoint omits target IDs, revisions and saved preferences.

The [runtime](../apps/admin-api/src/services/font-runtime.ts) supplies
`AdminDependencies.fontUpdateActivity` only with an update manager, Worker
peer and active scheduler. It checks the owner, group,
scope, provider, target and policy revisions again on each read. Missing
or stale observations give no positive answer. Reading the list starts no
work. The legacy administration snapshot describes saved settings only.

### Provider lookup after restart

Each new external generation records one immutable search key in
`font_family_lookups` in the switch transaction. The key is bound to the
owner, target, successful operation, ordered manifest, selected names and
verified observations. The API never returns the key. An upload, failed
transfer or cancellation creates no lookup.

| Provider | Saved key | Next check |
| --- | --- | --- |
| Google Fonts | Exact catalogue family name | Resolve the name in the current index. |
| GitHub Releases | Numeric repository ID | Resolve the public repository by ID. Require one eligible asset on the latest immutable release and verify both again. |
| Debian | Package name | Historical records only. No weekly downloads. |
| Fontsource | Package ID, subset and format | Resolve the current package version. Check the subset, format, manifest and restore pause. |

Keep queries, URLs, repository paths and archive paths out of the lookup.
Groups without a verified key remain unchanged. The family hash alone cannot
reconstruct the provider request. The scheduler checks all selected names
against the active generation before switching.

### Scheduled work and release requirements

The API checks on listening and once a minute while awake. Concurrent ticks
join one pass. Compact installations do not wake for these ticks. The
[scheduler](../packages/renderer-core/src/font-update-admission.ts) accepts
only the latest successful application check, less than 24 hours old, in
an idle selected slot. Each admitted attempt spends that check across all
targets. Wait at least seven days between automatic starts for one target.
Only normal updates for eligible administrators or server owners are supported.
Fonts owned by regular users are excluded from weekly updates.

The administrator's download policy and that owner's enabled weekly
setting together authorize the check. The API binds it to the account,
security version, scope, target revision, active group, policy revision and
maintenance generation. It resolves the candidate from provider data and
computes the family pin from the ordered inspections. Each download and
the final transaction check that the settings and ownership still match.
Fixed versions stay in place. A failure before admission waits for a new
scheduled event. While running, the API skips unchanged groups for seven
days unless settings change. A restart can repeat discovery. The database
enforces the interval between admitted attempts across restarts.

The API uses the same provider checks and isolated Worker inspection as
browser intake. It rechecks the application after the Worker load, then
the handoff, authorization, storage, quota and observed contents before
publication. [Reconciliation](font-update-restart.md) uses the original
operation ID after a lost response and never replays a download. Retirement
also needs [backup and deployment checks](font-retirement-backup.md).
Missing inputs keep the corresponding operation off.

## Existing interfaces and gaps

- The [app routes](../apps/admin-api/src/routes/app.ts) under `/app/api/v1`
  use the signed-in account. Mutations require the browser origin and CSRF
  protection. `GET /fonts?includeFaces=true` pages through personal and
  shared registrations. Use `GET /fonts/{id}` for the origin, creation date
  and embedded metadata. `GET /storage-usage` gives account totals.
  `/environment/fonts/search` searches the installed environment only.
- `POST /fonts` creates a private registration. The owning administrator
  can then use `POST /fonts/{id}/share`. Administrators can disable or
  delete shared fonts using `POST /fonts/{id}/disable` or `DELETE /fonts/{id}`.
  These routes have no external search, acquisition or later declaration
  operation. The [public API](../openapi/gateway.openapi.yaml) uses separate
  read, write and share scopes.
- The [administrator snapshot](font-supply-contract.md#b22-administration-snapshot)
  describes the caller's existing targets. It cannot save a server policy,
  grant general access or schedule updates. Both acquisition permissions
  must default to off. Enabling a source needs an audited policy write,
  live authorization at each step and cancellation when permission changes.
- Verify the selected providers on the target host. Keep the preparation grants
  [explicit](font-supply-contract.md#b21-personal-font-permission).
  The [fetch](../tests/font-fetch.test.ts) and [local intake](../tests/font-transfer-api.test.ts)
  cases exercise the authenticated routes and Worker dispatch with simulated
  provider responses and isolated reader results.

## Integration review before activation

Review retrieval, family registration and permission checks together.
Cover the complete paths through these files.

- Follow downloads and inspection in `packages/renderer-core/src/font-{https,fetch,fetch-transport,fetch-google,debian-index,inspector}.ts` and `packages/database/src/font-{archive-inspection,supply-inspection,evidence}.ts`.
- Follow permission changes through the policy handlers, `font-fetch.ts`, `font-store.ts`, `font-supply-claims.ts` and `font-updates.ts` until commit.
- Read all font migrations under `deploy/migrations`, `packages/database/src/migrations.ts`, `deploy/scripts/backup-boundary.mjs`, `font-repair.ts` and the Fontsource continuity checks through restore and rollback.

## Host setup

A standard installation supports personal and shared file uploads. External
downloads and access for regular users default to off. An administrator can
enable interactive searches of Google Fonts, GitHub Releases and Fontsource
subject to provider checks. The browser requires an administrator for Fontsource. An explicitly authorized
[MCP search](personal-font-preparation.md#personal-family-transfer) may also select it.
Both paths respect the restore pause until verification. Weekly updates use the same enabled sources and require a separate setting
on each eligible family. Retirement has its own requirements below.

1. Back up the database and storage together before upgrading. Drain work and
   upgrade the API and Worker together. Keep their distinct local accounts
   `latex-renderer` and `latex-render-worker`, the shared application group,
   storage, inspection image and sandbox. Start both services. A writable API
   with the correct peer enables file selection. Keep the Worker available.
   Upload and load checks still need it when the update manager is down.
2. Leave downloads off. In the app add a personal file. In Administration
   add a shared file and confirm sharing after inspection. Check that only
   the second file is visible to another account. Check usage and the
   version fixed to a saved document. An empty provider list is normal.
3. To use external search, follow [external font permissions](../ADMIN_GUIDE.md#external-font-permissions).
   Unavailable source selections are retained but ignored. If none are available, downloads stay off. Inspect them before upgrading.
   On startup, eligible families can be checked without an open browser.
4. For optional host inputs, the [installed tmpfiles rule](../deploy/tmpfiles.d/latex-renderer-image-manager.conf) prepares
   `/run/latex-renderer-fonts` as root with group `latex-renderer` and mode
   `0750`. The API only reads it. Publish complete regular files by atomic
   rename as root with that group and mode `0640`. No links. Use strict UTF-8
   JSON up to 64 KiB and Unix milliseconds for times unless noted. Re-establish
   trust after reboot. The installer supplies no Debian public key.

### What the services supply

[Host preparation](../deploy/scripts/prepare-host.sh) calls
[install-manager-tmpfiles](../deploy/scripts/install-manager-tmpfiles.mjs).
Systemd recreates the directory on boot. The [Admin API unit](../deploy/systemd/latex-renderer-admin-api.service)
provides the update manager socket, credential and backup coordination path.
[API startup](../apps/admin-api/src/services/font-startup.ts) connects the
readers before serving requests. The [Worker](../apps/renderer-worker/src/index.ts)
checks the API account separately. It handles inspection and loading, and
cannot change the server's download policy.

| Input | Who supplies it and when | If missing or invalid |
| --- | --- | --- |
| Debian trust and index | The host operator provisions a verified key and policy before API startup and maintains the matching signed index. | This source stays hidden even with valid trust. Failed signature or index checks stop that operation. |
| Backup work record, creation and verification | The control socket reads the creation start, its live invocation or result, the verification pair and the receipt. The API matches the published archive and reader check. | Missing or ambiguous evidence and failed verification defer retirement. |

The [daily timer](../deploy/systemd/latex-renderer-update-refresh.timer)
runs [the scheduled refresh](../deploy/scripts/run-update-refresh.mjs).
The [update manager](../deploy/scripts/update-manager.mjs) records the
check in `refreshEvents` and exposes it through `GET /v1/state`. This proves
which application check ran. It supplies neither an expected font digest
nor permission to replace a family. A manual refresh does not issue that event.

The [backup coordinator](../deploy/scripts/backup.mjs) records the published
archive and the end of font reads under the shared creation lock, before
upload. The API checks the invocation and archive against the latest audit
and verification records. After retirement, [cleanup](../deploy/scripts/cleanup.mjs)
independently checks backup protection before collecting files. Ordinary
cleanup of deleted files still runs independently.

### Debian inputs

These inputs support internal verification only. They cannot enable downloads.

Provide `archive-key` with one independently authenticated public key and
`debian.json` with `suite`, `codename`, `architecture` (amd64 or arm64),
`primaryFingerprint`, `signerFingerprint` (uppercase), `keySha256` (lowercase),
`trustExpiresAt` and `minimumReleaseDate`. Set the floor from an independent
verified release. Keep the plain `Packages` file and its signed `InRelease`
from that architecture and distribution together. Search verifies these
local files. Acquisition also verifies the online release and package.
Unsupported signatures or an index mismatch stop the request. Withdraw
`debian.json` before changing trust and restart the API with the new inputs.

### Update authorization

Enable downloads and the required source in Administration. For a family
you own, save `enabled` and `normalUpdates` using the
[target settings](font-supply-contract.md#b15b22-target-preferences).
The security setting alone does not schedule downloads. The API needs no
additional host file for update permission or recovery.

To stop downloads immediately, disable the source or turn off downloads.
The API checks policy changes during acquisition and before publication.
To stop future checks for one family, clear its weekly setting. A running
operation locks target settings until it finishes. Reload after a conflict.
An interrupted family operation is cancelled after exclusive reconciliation.
The previous selection stays active and the next eligible attempt obtains
fresh provider data and a new Worker challenge.

### Retirement and rollback

The [API maintenance pass](../apps/admin-api/src/services/font-runtime.ts)
counts 30 continuous days without references on both clocks. It pins the
coordination directory at startup. No operator files are needed for retirement.
The [backup checks](backup-run-lock.md) bind the run to the verified archive,
the deployed release, the maintenance generation and the pinned directory.
The backup service creates, checks and publishes the archive. It confirms
that the creation processes have finished reading fonts and records
`archiveReady` before releasing the creation lock. The sender receives the
published archive. Neither `running` nor `finished` alone proves readiness.
The same archive must pass verification in the current generation. Missing
records defer retirement until a managed backup and verification supply them.
An ongoing or failed upload does not block retirement. Upload failures
still trigger notifications. If automatic verification has not run, an owner
can [request verification](../ADMIN_GUIDE.md#backups) for that archive.

The API checks the idle application slot under host exclusion. It repeats
the reference, restore, service and lock checks through the SQLite decision.
On uncertainty the version stays in place. The owner can see the last
recorded backup deferral under font updates. Cleanup runs separately.

For a bad font update disable the source, stop weekly updates and keep the
last good group. The internal rollback requires its owner, current revision
and a complete Worker load of that group. No new public rollback command
is installed. Existing documents retain their pins. For a server downgrade
withdraw all host inputs and stop both services and backup writers. Restore
the matching verified binaries, database and storage together. Do not reuse
a migrated database with older binaries. Verify references, Debian freshness
and the Fontsource restore pause before reopening access.
