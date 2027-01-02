# Migrations

Migration 001 creates the initial tables, constraints, and indexes and is idempotently applied by the database package. It is forward-only because dropping the initial schema would destroy data. A WAL-consistent backup is mandatory before every future schema change.

Future migrations must be numbered, transactional where SQLite permits, recorded in `schema_migrations`, tested against a copy of production data, and state whether the previous application version can read the new schema. Rollback normally means restoring the pre-migration backup; never edit the live SQLite file with a text or generic file-copy tool while services are active.

For each migration release, update `deploy/release-policy.json` as part of the
same pull request. `rollbackCompatible` may remain `true` only if the immediately
preceding release can safely use all post-upgrade schema and persisted data.
Otherwise set it to `false`; application-only rollback will be blocked and
recovery requires the migration's documented database restore procedure. Raise
`minimumSourceVersion` whenever skipping older releases would be unsafe.

## Migration 004: Remote MCP

Migration 004 adds OAuth client/code/token-family/token tables, an internal Remote MCP accounting principal, owner-scoped short-lived Source references, and per-tool rate windows. It is additive and the previous application version can read the database, but it does not know how to expire the new records. Rollback therefore means stopping the Remote MCP unit and restoring the encrypted pre-migration backup; do not drop these tables from a live database. The SQL and rollback checklist are in `deploy/migrations/004_remote_mcp.sql` and `deploy/migrations/004_remote_mcp.rollback.md`.

## Migration 005: Web application Projects

Migration 005 adds the persistent structures used by the signed-in Web application:

- `web_principals` links a Web user to the internal service account and API key used for render operations.
- `projects` stores owner-scoped Project metadata.
- `project_revisions` links immutable Source revisions and entrypoints to a Project.
- `jobs.project_revision_id` optionally links a Job to the Project revision that created it.
- indexes are added for owner Project listing, Project revision lookup, Source lookup, and Job linkage.

The SQL is `deploy/migrations/005_web_app_projects.sql`, and successful application records schema version `5` in `schema_migrations`. The migration is additive: it creates new tables and indexes and adds one nullable foreign-key column to `jobs`; it does not rewrite or delete existing Job, Source, user, or Remote MCP data. Previous application versions ignore the new structures, but rollback compatibility must still be verified before a release because new Web data created after migration will not be understood by older code.

Treat Migration 005 as forward-only in production. Take the required WAL-consistent backup before applying it. If schema rollback is required, stop all database writers and restore that backup rather than attempting to drop the new tables or column manually.

## Migration 006: SVG outputs

Migration 006 records each Job's requested output formats in `jobs.outputs_json`, defaulting existing and unspecified Jobs to `["pdf"]`. It also rebuilds the `artifacts` table constraint so workers can publish validated `svg` objects and an `svg_manifest` alongside the required PDF.

The SQL is `deploy/migrations/006_svg_outputs.sql`, and successful application records schema version `6` in `schema_migrations`. Apply it only after entering maintenance mode, draining active Jobs, stopping database writers, and taking a WAL-consistent encrypted backup. The application release that introduces SVG must not run against schema version 5 because it persists `outputs_json` and the new artifact types.

Treat Migration 006 as forward-only in production. To return to an older application, stop admission and workers and restore the pre-migration backup. The detailed data-preserving rebuild procedure for a controlled non-production rollback is in `deploy/migrations/006_svg_outputs.rollback.md`; do not manually alter the live tables while services are running.

## Migration 007: Browser authentication

Migration 007 generalizes browser authentication for the Cloudflare and standalone deployment profiles. It rebuilds `users` so `email` is nullable and no longer unique, preserves the internal immutable user ID and legacy Access columns, and adds:

- `user_identities`, uniquely keyed by provider, exact issuer, and subject;
- `local_credentials`, with one normalized unique login name and scrypt hash per user;
- `web_sessions`, containing only session-token and CSRF hashes with idle, absolute, revocation, and user-security-version checks;
- `auth_login_attempts`, containing keyed rate-limit counters rather than login names or IP addresses.

The SQL is `deploy/migrations/007_browser_auth.sql`, and successful application records schema version `7` in `schema_migrations`. Existing Cloudflare Access subjects are copied into the new identity table only after startup has an explicit, valid Access issuer, then cleared from the legacy columns. This is a one-time consumption: explicitly unlinking the new identity cannot recreate it on restart. Email and display-name values never link identities automatically. The first password or OIDC owner must be explicitly bootstrapped on the host.

Migration 007 is forward-only in production. Version 1.1 cannot safely administer the nullable-email and provider-neutral identity model. Before upgrading, enter maintenance mode, drain Jobs, stop every SQLite writer, and take a WAL-consistent encrypted backup. To return to 1.1, stop admission and all writers and restore that backup; do not merely point `current` at an older release. The non-production inspection and rebuild notes are in `deploy/migrations/007_browser_auth.rollback.md`.

## Migration 008: Worker lease fencing

Migration 008 adds `jobs.lease_generation`, which is incremented whenever a Worker or recovery claimant takes ownership. Every heartbeat, transition, artifact publication, failure, and recovery update must match both the owner and generation. This prevents a stale Worker from changing a Job after a replacement Worker has recovered it.

## Migration 009: Cleanup state

Migration 009 separates the terminal Render result from physical deletion state for Jobs and Sources. It adds retry count, bounded error, and next-attempt fields plus indexes for cleanup retries. A failed filesystem deletion no longer rewrites a successful Render result, and one permanently bad item no longer blocks later cleanup candidates.

## Migration 010: Admission reservations

Migration 010 adds `jobs.reserved_output_bytes` and a user-active-Job index. Admission now reserves the configured maximum future output size and enforces a user-wide active Job limit across service accounts. Existing terminal Jobs are backfilled with no reservation.

## Migration 011: Upload claim leases

Migration 011 gives Job and Source upload nonces an independently renewable `claim_expires_at`. Slow uploads heartbeat the claim, and cleanup can recover an abandoned claim after its lease expires without extending the ticket's original lifetime.

## Migration 012: OAuth authorization security version

Migration 012 records the user's `security_version` on every Remote MCP authorization code. Code exchange atomically rechecks that version before consuming the code and issuing a token family, so disabling a user or changing security state invalidates already issued codes.

## Migration 013: Keyset pagination indexes

Migration 013 adds deterministic timestamp-and-ID indexes for user, service-account, API-key, Job, Source, Project, revision, and related-Job pages. List/search endpoints use keyset cursors and database-side counts rather than fixed recent-row windows.

## Migration 014: Project revision outputs

Migration 014 persists each Project revision's requested output formats in `project_revisions.outputs_json`. Re-rendering an existing revision therefore preserves optional SVG output instead of silently reverting to PDF-only.

## Migration 015: Source upload concurrency

Migration 015 stores the durable received-byte offset and renewable writer lease for Remote MCP chunk uploads. Chunk creation is immutable, append/finalize operations are fenced across processes, and a crashed instance can be recovered after the short lease expires.

## Migration 016: Durable API key kind

Migration 016 adds the validated `api_keys.kind` invariant. Existing `lra_` keys are backfilled once as admin keys; all other existing keys remain render keys. Authentication and rotation thereafter require the credential prefix, stored prefix, stored kind, and allowed scopes to agree instead of inferring authority solely from attacker-presented credential text.

Migrations 008 through 016 are additive but change the ownership, cleanup, admission, OAuth, upload, pagination, Project output, and credential invariants used by v1.2. Apply them only through the application migrator after the normal maintenance/drain/backup sequence. Treat the combined upgrade as forward-only: an older release does not enforce these invariants and must not be started on schema 16. Rollback requires stopping admission and every database writer, then restoring the WAL-consistent encrypted pre-migration backup.

## Migration 017: Generation-selected artifact storage

Migration 017 adds nullable `artifacts.storage_generation`. Existing rows remain
NULL and keep the legacy `jobs/<id>/output/` location. New normal and failure
outputs use `jobs/<id>/outputs/<lease-generation>/`; their generation is selected
in the same fenced database transaction as Job finalization. A stale worker
cannot replace the files selected by a newer worker. Public artifact paths and
URLs do not change. Admin, Renderer API and Remote MCP resolve the selected
generation, and normal Job cleanup removes both output layouts.

Upgrade all readers and workers together after maintenance/drain and backup.
Do not mix old readers with new generation-aware writers. Keep release
`rollbackCompatible: false`: dropping the column or switching only application
code back would make newer artifacts unreadable. See
[migration 017 recovery](deploy/migrations/017_artifact_generation.rollback.md)
for legacy compatibility, crash cleanup and restoration requirements.

## Migration 018: Durable audit export sequence

Migration 018 assigns each audit INSERT a persistent AUTOINCREMENT sequence and
random token, with a separate singleton database identity. Existing rows are
backfilled once, without deleting or changing their audit fields. New inserts
are ordered by sequence regardless of timestamp or ID; audit UPDATE is rejected.
Format-3 export checkpoints bind that sequence to the database and row token.

On migration from a valid legacy checkpoint, re-export all audit rows still in
the DB once: duplicates with older encrypted exports are possible, but the old
timestamp position cannot safely distinguish omissions. Cleanup only prunes
expired, acknowledged rows and reclaims obsolete ledger entries in bounded
batches while retaining the checkpoint anchor. Corrupt or restored/forked
checkpoint state stops audit export and pruning instead of skipping data.

Stop export/cleanup timers and application writers during migration; deploy the
application, exporter and cleanup together after the verified backup/preflight.
Keep `rollbackCompatible: false`. Do not drop the ledger or use an old exporter
with the new checkpoint. Restore the pre-upgrade DB/storage and corresponding
application when rollback is required, preserving newer encrypted exports.
See [migration 018 recovery](deploy/migrations/018_audit_export_sequence.rollback.md)
and [audit operations](OPERATIONS.md#audit-export-sequence-and-recovery) for the
explicit retained-row replay procedure after DB restoration.

## Migration 019: Internal production smoke resources

Migration 019 adds a server-owned purpose classification to service accounts
and Sources. Locally issued diagnostic clients and their exclusive Sources are
excluded from ordinary client/key/job/input/audit views, search, pagination and
direct-ID management. Legacy local creation markers are required: a matching
client name alone never hides user data. Previously shared and Project-retained
input stays visible. Workers, admission/storage accounting and local bounded
audit export still process internal diagnostics normally.

Apply all new consumers together after the encrypted backup, restore test and
WAL-consistent migration-copy preflight. The target database version is 19.
No rows are deleted, but old application code ignores the visibility boundary;
`rollbackCompatible` therefore remains false. Downgrades require the verified
full recovery point, not an application-only rollback or live column removal.
See [the migration and recovery guide](deploy/migrations/019_internal_smoke_visibility.rollback.md).

## Migration 026: Frozen draft preview inputs

Migration 026 pins the exact file versions used by each queued or active draft
preview. The Worker verifies and unpacks these files into its per-attempt working
directory. File pins are released once the job is terminal and its worker lease
has been cleared. The encrypted backup includes sources with active pins.

Migration 023 adds engines and output sets to saved revision identities and
defaults existing jobs and revisions to LuaLaTeX. Migration 024 adds versioned
drafts and their source references. Migration 025 records the account display
language.

## Migration 027: Draft work-cache reservations

Migration 027 accounts for private work-cache entries and bounds them by their
owning project and account. Cache files expire with their completed preview.
Verify schema 27 after a restore test and private-copy migration
preflight. Deploy the application, Worker and cleanup together. Downgrades
require the verified full recovery point.

## Migration 028: Project document state and PDF inspection

Migration 028 adds project document conditions, adopted revisions, PDF review
records, saved revision metadata, and revision protection. It also adds
on-demand PDF inspection and crop requests bound to a specific PDF, and records
the selected date profile for reproducible renders. Existing jobs and projects
keep their default behavior. Verify schema 28 after startup.

## Migration 029: Attached PDF inspection

Migration 029 preserves existing inspection records and adds requests for
uploaded PDFs. Deploy Remote MCP, the Worker, and its reconciler together.
Uploaded PDFs and their report files are temporary and kept outside saved
Project data. Verify schema 29 after startup. To downgrade, restore the
matching application, database, and storage from a verified recovery point.

## Migration 030: Draft PDF positioning inputs

Stores the paths and Sources used by a Draft PDF so its SyncTeX data can be resolved after the Draft changes. Existing PDF artifacts remain available. A PDF with no retained inputs cannot provide a verified source position from those inputs.

## Migration 031: PDF inspection retry tracking

Records the attempt count and schedule for temporary PDF inspection failures. Expired input cannot be retried. Existing inspection results remain tied to the PDF that was inspected.

## Migration 032: API key rotation

A routine rotation performed after this migration links the replacement key to the original application's Job history. A queued Job can continue if the active replacement is still authorized to render. Revocation invalidates the revoked key and its tickets. Keys issued independently or rotated before this migration retain their existing isolation.

### Job ownership across key rotation

- **Per-key isolation.** Each key can access only its own Jobs. A replacement starts with an empty Job history, even under the same service account.
- **Rotation lineage (used by migration 032).** Rotation links the successor to the same lineage within the service account. Jobs retain the ID of their original key. An active successor can renew tickets and recover idempotent responses for that lineage, subject to its current scopes.
- **Explicit transfer.** An administrator would separately select Jobs and assign them to another key. This would allow a selective handoff and require an additional operation to move each set of Jobs.

Lineage preserves access during routine secret replacement and keeps the original key ID on each Job. Independently issued keys stay isolated, including keys under the same service account.

## Migration 033: Direct revision change history

Project revision history can now record direct saved-file updates and deletions, not only Draft saves. The migration rebuilds `project_revision_changes` so that `draft_version` is optional and copies existing rows unchanged. A direct edit records its parent revision, change description and conditions version with no Draft version. Existing history pages keep returning only Draft saves unless a client sets `history.includeDirectEdits`.

## Migration 034: Deleted Project document scrub

Migration 034 tracks whether each deleted Project's document content has been
scrubbed. New deletions clear revision change descriptions and PDF review notes
and remove document conditions that no retained change or review references.
Scheduled cleanup processes previously deleted Projects in batches of up to 100
per run and retries any incomplete scrubs. Retained revision and review records
keep their references to document conditions.

Deploy the application and scheduled cleanup together. Verify schema 34 after
startup.

## Migration 035: Render manifest input hashes

Adds a nullable column to `jobs` for file hashes established during Worker input preparation. The manifest exposes up to 100 files in path order and flags truncation. Jobs without recorded hashes return `inputFiles: null`. The settings fingerprint hashes recorded engine, output formats, date profile, Runtime digest and entrypoint. Missing profile or Runtime values are represented as null in the fingerprint input.

Deploy the Worker and application services together after the backup, restore test and migration preflight. Verify schema 35. Previous versions reject newer schemas. Restore the pre-migration backup for downgrade.

## Migration 036: Saved revision authoring profile

Rebuilds the Project revision key to include the optional authoring profile. Existing revision IDs and references are preserved, with no profile selected. A save can reuse the same Source and build settings with a different profile and receive a distinct revision. The selected profile comes from the versioned document conditions used for the save and contributes to the render manifest's settings fingerprint.

Stop SQLite writers and take a WAL-consistent backup before applying the migration. Verify schema 36 and SQLite foreign-key integrity. Previous versions reject schema 36. Restore the pre-migration backup for downgrade.

## Migration 037: Idempotency cleanup indexes

Adds indexes for bounded cleanup of Remote render receipts by acceptance time, other receipts by expiry time, and Source history lookups by resource ID. The migration leaves existing receipts intact. Remote `create_render`, `render_project_revision`, and `retry_render` keys replay for 24 hours, return `IDEMPOTENCY_EXPIRED` (410) until seven days after acceptance, and can start new work at the seven-day cutoff. Cleanup removes old receipts in indexed batches.

Deploy the application and scheduled cleanup together after backup, restore testing, and migration preflight. Verify schema 37 at startup. Previous application versions reject schema 37, so `rollbackCompatible` stays `false` and downgrade requires the pre-migration backup.

## Migration 038: Native attachment reservations

Adds a marker for new native attachment reservations. Existing reservations
retain their upload progress and remain unmarked, including any native intake
that was still pending at upgrade. Restart those native intakes after upgrading.
Ordinary resumable uploads can continue using their existing upload IDs.

Deploy after the backup, restore test and migration preflight. Verify schema
38. Previous versions reject this schema, so downgrades require restoring the
pre-migration backup.

## Migration 039: Job reproducibility policy

Adds a date-policy version to each job's reproducibility record. Existing jobs
keep version 1, so a job accepted before the upgrade, including a later
SVG-only retry, keeps its admission timestamp as the typesetting date. Jobs
admitted after the upgrade use version 2, which takes the start time of each
execution for the `latest` date profile.

Deploy after the backup, restore test and migration preflight. Verify schema
39. Previous versions reject this schema, so downgrades require restoring the
pre-migration backup.

## Migration 040: Source download leases

Adds temporary leases that protect Source archives during owner downloads.
Existing Sources keep their identifiers, archives and retention deadlines.
One-off download eligibility is recorded at Source creation. For existing
data, the migration recognizes recorded upload reservations and the legacy
Job input path. Sources whose upload origin cannot be established remain
available through their existing operations.

Deploy the API and scheduled cleanup together after the backup, restore test
and migration preflight. Restore the pre-migration backup for downgrade.

## Migration 041: Render and Source retention

The application migrator records the installed `ARTIFACT_RETENTION_HOURS`
value on every existing Job, with a 24-hour fallback. Run the migrator with the
installed renderer environment so it captures any explicit legacy value. The
numbered SQL by itself uses the 24-hour fallback. New one-off and Project
revision Jobs record their own settings. Existing Source references and history
stay in place. The migration claims no files and performs no cleanup.

Verify schema 41 after startup. Keep `rollbackCompatible: false` and use a
verified pre-upgrade recovery point for downgrade. Reverting a setting cannot
restore files already removed by cleanup.

## Migration 042: Legacy Source origin

Migration 042 marks Sources without one-off download eligibility whose
creation timestamp is at or before the recorded application time of migration
040. Direct and inline Remote MCP requests can reuse these ready archives for
the same owner and prefer a downloadable copy when one exists.

The timestamp is a heuristic. A fast clock can leave a pre-040 Source outside
the cutoff, so a repeat submission at quota can fail. A clock rollback can put
a newer Project Source inside the cutoff, including after restoring a schema
040 or 041 backup that carries the original cutoff. The flag permits only
same-owner reuse of matching content. One-off downloads still require the
eligibility recorded by migration 040 or at Source creation.

## Migration 043: Project final versions

Adds one optional final-version selection per Project, a revision token for
updates to that selection, and the recorded identities of the retained output
files. Existing Projects start with no final version. Existing Sources, Jobs
and retention deadlines are preserved.

Deploy the application, cleanup, backup and restore verification together
after a verified backup and migration preflight. Verify schema 43 after
startup. Downgrading requires the matching pre-upgrade database and storage
recovery point.

## Migration 044: Admin retention overrides

Adds nullable Job fields for log retention, Draft generation and byte
thresholds, and Job history retention. New Draft Jobs record their admission
policy revision and store their lifetime in the existing artifact retention
field. Existing Jobs start at revision zero and keep their recorded settings
or legacy host defaults. An artifact download lease index supports scheduled
log and preview cleanup.

Deploy the Admin API, renderer and cleanup together after migration. Verify
schema 44 after startup. Downgrading requires the pre-update recovery point.

## Migration 045: Source retention deadline

Updates both render admission triggers to keep the latest of the original
Source expiry, the recorded render-retention deadline, and the new Job's
Source deadline. Migration 045 raises existing render-retention deadlines
that precede the original expiry. Job cleanup preserves the stored Source
deadline when the last Job reference disappears.

Supported upgrades start from released versions (schema 32 in v1.7.2).

Migration 045 adds `sources.deletion_origin`. Pending administrator requests
and deletions with a matching audit record are `explicit`. Other legacy claims
and retries are `unknown` because their audit records may have been pruned.
Both origins stay unavailable and are eligible for cleanup before the Source
deadline once references, leases, and any scheduled retry allow deletion, as
with administrator requests in v1.7.2. Cleanup records new expiry-driven
claims as `automatic`. Only an `automatic` claim can return to `ready`, and
only before the effective deadline after cleanup verifies the archive's size
and SHA-256. A missing or invalid archive stays unavailable and is eligible
for cleanup at the effective deadline. A `NULL` value means the origin was
never recorded.

After the backup, restore test and migration preflight, stop the cleanup timer
and any active cleanup service before deploying the application and cleanup
together. After startup, verify that migration 045 is recorded and that the
highest schema version matches the release. Then restart the timer and run
`latex-renderer-cleanup.service` to reconcile in-flight deletions during the
upgrade. Check the cleanup log for archive verification failures.

Recovery of a deleted archive requires a pre-deletion copy containing its ZIP.
Normal backups can include a one-off Source's database row while omitting
its ZIP. A successful restore test verifies only the files included in the backup.
Downgrading requires the matching pre-upgrade database and storage recovery point.

## Migration 046: PDF source-map path limit

Clears stored PDF source-map path lists larger than 32 KiB before render
admission resumes. PDFs, map checksums, and path lists within the limit are
preserved. Scheduled cleanup uses a partial index for oversized lists.

Verify that migration 046 is recorded after deploying the application and cleanup together.
Downgrading requires the matching pre-upgrade database and storage recovery point.

## Migration 047: Draft reply storage limits

Adds owner and retained-byte accounting to Draft edit receipts. Existing
receipts count toward the global limit, and receipts whose owners can be
identified also count toward the per-user limit. New replies are subject to a
3 MiB size limit and retained storage limits of 32 MiB per user and
128 MiB per database. Indexed cleanup reclaims expired Draft replies.

Deploy the application and scheduled cleanup together after the backup, restore
test and migration preflight. Verify schema 47 after startup. Keep
`rollbackCompatible` set to `false`. Restore the pre-migration backup to
downgrade.

## Migration 048: Portable source-map path index

Recreates the partial index for oversized PDF source-map path lists with
`length(CAST(paths_json AS BLOB))` instead of `octet_length()`. The `sqlite3`
command on Debian 12 (SQLite 3.40) cannot evaluate `octet_length()`, so
`PRAGMA integrity_check` failed on schemas from migration 046. Stored data is
unchanged. Scheduled cleanup uses the same predicate, so it still uses the
index.

Verify schema 48 after startup. Keep `rollbackCompatible` set to `false`.
Restore the pre-migration backup to downgrade.

## Migration 049: NUL-free stored names

Removes NUL characters from user, Project and revision display names and from
revision original filenames. SQLite's `length()` stops at the first NUL, so
earlier releases could store a NUL after the first character despite the
length checks. Applications now reject NUL before writing, so copying such a
name into a new revision (for example a Remote MCP file edit) would otherwise
fail. The migration splits the stored UTF-8 bytes at each NUL because
`replace()` and text `substr()` also stop at NUL, and it keeps each value
within its column's character limit. A backup from an earlier release is
cleaned the same way when the application migrates it after restoration. The
previous application can read the result; restore the pre-migration backup only
if the original bytes are required.

API key names are cleaned the same way. Service account names are unique per
owner, so a service account name keeps its NUL when the cleaned name would
match another name of the same owner; rename it through the admin API. The
migration only changes a UTF-8 database. The application never changes
SQLite's default UTF-8 encoding; a database in another encoding is left
unchanged.

Verify schema 49 after startup. Keep `rollbackCompatible` set to `false`.

## Upgrading from schema 49

Verify a recovery point covering SQLite and the matching storage before
upgrading. A scheduled backup omits temporary outputs. Upgrade the services,
Worker, backup and cleanup together. Each migration since v1.8.2 preserves
the row counts of existing application tables for the installed updater’s
preflight check. The migrator records each completed transaction.
After an interruption, restart it and verify schema 55 after startup.
Keep `rollbackCompatible` set to `false`. To downgrade, stop all writers
and restore the pre-upgrade recovery point with its application version.

Check the effective `source_orphan_retention_minutes` after the upgrade.
Setup and the server ignore the original 60-minute default from migration
003 without removing its row. The host default then applies. A saved
administrator override, even 60 minutes, still takes precedence.

## Migration 050: PNG pages in other sizes

Adds `job_preview_variants` for PNG pages requested with another DPI, long
edge, width or height. The table starts empty. Default 150 DPI pages stay in
`job_preview_requests`, and existing rows and files are unchanged. The Worker
takes the oldest request from both tables. The files are stored as ordinary
preview artifacts under `previews/<size>/`, so storage quotas and retention
cover them. Backups omit them like other PNG previews. They can be requested
again after a restore while the PDF is available.

## Migration 051: Expired conversion history

Adds the nullable column `jobs.history_expired_at`. Cleanup records the
artifact deadline when retiring a conversion automatically. The owner's web
history can then show the expired entry until normal history cleanup removes
it. Explicit deletion clears the marker. Earlier deletions have no reliable
origin and stay hidden. No artifacts or access rights are restored.

## Migration 052: Emergency stop during auxiliary work

Adds `lockdown_generation` to both preview
queues, PDF inspections and document probes. Existing rows start with the
empty generation. The Worker compares it during processing and recovery,
including after a restart. No files or saved results change.

## Migration 053: Project output retention

Creates empty policy and selection tables in one transaction and records
Job admission order and retained files. Existing Projects use `final`.
Existing Jobs keep their recorded hours, deadlines and final selections.
No revision is promoted. Only new admissions qualify for automatic `latest`
or `all` retention. Scheduled backups list retained PDFs and SVG outputs in
`projectFinalArtifacts`. Changing settings cannot recover deleted files.

## Migration 054: Retention scopes

The retention scopes migration adds empty user limits, optional Project hours
and Job review markers. It preserves all deadlines and explicit overrides.
Only future automatic cleanup marks a one-off Job as retryable after deletion.
Existing history timestamps are preserved. They do not grant retry access
to older deleted rows. Explicitly removing an expired entry clears both
markers without changing the Source deadline. Upgrade all writers, readers
and cleanup together. Older versions cannot enforce these limits. Rollback requires a
verified pre-upgrade database and corresponding storage. Resetting settings
cannot restore deleted files.

## Migration 057: Source search

Migration 057 adds a partial index for listing an owner's one-off Sources
in creation order. It excludes deleted Sources and leaves stored data unchanged.
Keep `rollbackCompatible` false and restore
the pre-upgrade database and matching storage to downgrade.

## Migration 058: Limits for single users

The new `user_limits` table starts empty. Existing accounts inherit the current server settings. Encrypted SQLite backups include the overrides and their authorization to exceed the host default. Restore the matching database and storage together. Upgrade all admission services and the Worker together. Older versions cannot enforce the new limits. Keep `rollbackCompatible` false and restore the pre-upgrade backup to downgrade.

## Migration 059: PNG page dimensions

This migration adds a nullable `page_sizes_json` column to `job_preview_documents`. Existing PDFs keep their previous metadata. Deploy the APIs and Worker together and update the Runtime image to record page sizes on new Jobs. Older binaries reject the new schema and ignore the PNG settings. Keep `rollbackCompatible` false and restore the matching pre-upgrade database and storage to downgrade.

## Migration 060: Reviewed cleanup

Migration 060 adds the nullable `reviewed_cleanup` column to `jobs` and `sources`, two indexes and a trigger that ends a review when a later conversion extends the Source deadline. Existing deadlines stay unchanged. Upgrade the APIs and cleanup together. Removed files cannot be restored by changing settings. Keep `rollbackCompatible` false and restore the matching pre-upgrade database and storage to downgrade.

## Migration 061: Retention origins

Migration 061 records the policy behind new Job output, preview, log and Source deadlines. Existing deadlines stay unchanged and missing origins remain unknown. Both render admission triggers now save the origin of an extended Source deadline. The migration 060 trigger still clears the earlier review on extension.

Upgrade the APIs, Worker and scheduled cleanup together. Keep `rollbackCompatible` false. To downgrade, restore the matching pre-upgrade database and storage.

## Migration 062: Administrative Source grants

The new `admin_content_grants` table starts empty. Existing roles, browser sessions and API keys receive no grant. Only a signed-in owner can authorize a person or an admin key separately. Job results and tickets keep their existing access rules.

Every grant or revocation replaces `grant_id`. Revocation clears `user_id` and `security_version` and retains the row so an old confirmation stays invalid even after access returns to disabled. Preserve these rows during backup and restore. A new grant cannot resume a transfer opened under an earlier grant.

Upgrade the admin web app and all Admin API instances together. Owners with an older page open must reload it to submit the reviewed version. Older binaries reject the new schema. Keep `rollbackCompatible` false and restore the matching pre-upgrade database and storage to downgrade.

## Migration 063: Render queue times

Migration 063 adds a nullable `jobs.requeued_at` and a queue index. Existing Jobs keep their original queue times. A recovered Job waits from the time it returns to the queue. Earlier Workers ignore the new time. Upgrade Workers together and restore the matching pre-upgrade database and storage to downgrade.

## Migration 064: Font registration evidence

Upgrade the published v1.12.x database (schema 063) through the latest migration. Each migration commits separately. If an upgrade of this release is interrupted, retry the same release with the ledger intact. A partially upgraded database is ineligible for backup or guided restore. After startup, check the complete ledger, integrity, foreign keys, saved selections and storage inventory.

If startup or preflight reports an incompatible font format from a development build, stop the services. The old development migrations 064–070 and an unpublished 072 with a per-target Debian history stored different font records under overlapping migration numbers. Retrying will not convert them. Keep the database and original files intact. Do not edit the migration history, delete tables or overwrite the existing directory. Restore a verified v1.12.x database (schema 063) and its original files from the same backup into a separate directory. Verify the copy before upgrading it. If the backup is unavailable, keep the services stopped and ask the administrator to locate a matching recovery point.

The [font evidence migration](docs/font-supply-contract.md#registration-evidence-and-recovery) adds an empty table and a view. Existing declarations, shares, charges and pins stay in place. Upgrade the services together after a verified backup, restore rehearsal and private-copy preflight. Earlier releases reject this schema. Keep `rollbackCompatible` false and restore the matching pre-upgrade release, database and storage together.

## Migration 065: Font update references

The [font update migration](docs/font-supply-contract.md#font-update-records) creates empty target, operation and registration reference tables. The operation stores the [preparation flag and deadline](docs/font-supply-contract.md#hidden-registration-and-selection-b16). A view lists staged members and a trigger guards publication. This migration does not authorize updates. Published fonts, charges and saved selections stay intact.

Start from the verified v1.12.0 database at schema 063 and matching storage. Rehearse restore and run preflight on a private copy. Upgrade the application, cleanup, backup and restore tools together. Retry interrupted startup on the same release. Check the ledger, integrity, foreign keys, inventory and saved selections after startup. Keep `rollbackCompatible: false`. To return to the earlier release, restore its verified database and storage together.

## Migration 066: Fontsource file pins

The [Fontsource migration](docs/font-supply-contract.md#fontsource-snapshots-and-recovery) creates an empty `fontsource_pins` table and a single `fontsource_continuity` row in one transaction. Guards prevent replacing, changing or deleting a pin. A `lockdown_generation` setting written by `host-restore` on v1.12.0 starts the new generation paused. No pins are inferred from registrations or files. The migration preserves saved selections and grants no download permissions.

Upgrade the services and backup and restore tools together after a verified backup, restore rehearsal and private-copy preflight. Retry interrupted startup on the same release. Earlier releases reject the schema. Keep `rollbackCompatible` false and restore the verified pre-upgrade release, database and storage together. A snapshot cannot recover pins first recorded after it was taken.

## Migration 067: Font preparation claims

The [B11 migration](docs/font-supply-contract.md#durable-b11-handoff) creates empty claim, API epoch and single-use approval tables with indexes for pending quota and live approvals. A released hold records whether it was exchanged for staging charges. The upgrade from published schema 063 leaves registrations, files and selections unchanged. Check the ledger, integrity, foreign keys and [backup inventory](deploy/scripts/backup-boundary.mjs) after migration. A restored row cannot recreate the issuing process. Earlier snapshots lack later claims.

The empty `font_preparation_commits` table records [offline private registration](docs/font-supply-contract.md#offline-private-registration) separately from inspection. Preparation, operation, request and Local reference hashes are unique. The backup boundary checks its structure. No existing registration is backfilled. Restore and production retention are unchanged.

The [offline dispatch adapter](packages/database/src/font-preparation-dispatch.ts) spends an exchanged claim once. The temporary row holds the request UUID, API epoch, database generation, deadlines, ordered load metadata and at most one Worker lease. The nullable [browser session binding and expiry](docs/font-preparation-session.md) must appear together. Their fixed lifetime is at most 15 seconds. Heartbeats cannot extend it. The backup inventory checks both columns and the revocation trigger.

The issuing API retains the row until it consumes the approval and deletes the request in one transaction. Cancellation, failure and epoch replacement discard the request and revoke any open approval. A snapshot adds no staging files or inspection authority. The [offline fixture](tests/font-preparation-load.test.ts) supplies receipt delivery. Production dispatch and collection remain disconnected.

Restore leaves the archived rows intact. A changed lockdown generation or database file identity immediately blocks reuse. On the first writable offline API start, `startPreparationApi` runs `purgePreparationDispatches` in the epoch transaction. It deletes expired and stale requests across issuers, revokes their open approvals and preserves the spent claims. Live requests from other APIs remain valid. The [restore tests](tests/server-restore.test.ts) cover guided restore and manual extraction.

Take a WAL-consistent backup, rehearse restore and run the private-copy preflight before upgrading services and backup tools together. Retry interrupted startup on the same release. Earlier releases reject this schema. Keep `rollbackCompatible` false and restore the verified pre-upgrade release, database and storage together.

## Migration 068: Font storage inventory

The [storage inventory](docs/font-supply-contract.md#registration-evidence-and-recovery) exposes all roles for each registration to backup, restore and cleanup. Legacy rows keep their original file. The view adds no files or implied grants.

Take a WAL-consistent backup, rehearse restore and run the private-copy preflight. Upgrade services, backup, restore and cleanup together. Retry interrupted startup on the same release and check the migration ledger, integrity, foreign keys and file inventory. Earlier binaries reject the schema. Keep `rollbackCompatible` false and recover the verified pre-upgrade release, database and storage together.

## Migration 069: Font generation retention

The [B19 observer](docs/font-supply-contract.md#b19-final-reference-accounting) uses an empty observation table, triggers that discard observations when references return. Two empty [history tables](docs/font-supply-contract.md#retired-generation-history) preserve retired successes and their ordered registration declarations without adding storage references. Saved selections, files and cleanup policies stay unchanged. No elapsed time is inferred on upgrade, restart or restore. Retirement requires [publication and verification of the same archive](docs/font-fetch.md#retirement-and-rollback) in the current generation and confirmation that the backup creator finished reading fonts.

Take a WAL-consistent backup, rehearse restore and run the private-copy preflight. Deploy matching services, backup, restore and cleanup tools together. Retry interrupted startup on this release. Verify the migration ledger, integrity, foreign keys, saved selections and full storage inventory. Earlier binaries reject this schema. Keep `rollbackCompatible` false and recover the verified pre-upgrade release, database and storage together.

## Migration 056: Sign-in requests

Migration 056 adds `sign_in_requests` and `sign_in_limits`, both empty, and a
trigger on `user_identities` that removes a request once its identity is
registered. A request holds the provider, issuer, subject and the display name
and email the provider reported. It expires after 14 days. After a decline only
a digest of the identity stays, for seven days.

Deploy the application, backup, restore and cleanup scripts together. Verify
schema 56 after startup. Existing users and sign-in identities are unchanged.
Keep `rollbackCompatible` false and restore the pre-upgrade database to
downgrade.

## Migration 055: Additional font storage

The [font store](docs/font-manager.md) migration adds empty version and
reference tables. Existing Jobs and revisions keep their original inputs.
Deploy the Worker, application, backup, restore and cleanup scripts together.
Verify schema 55 after startup. Earlier binaries cannot use these pins. Keep `rollbackCompatible` false
and restore the pre-upgrade database and matching storage to downgrade.

## Migration 022: PDF-bound preview requests

The same migration adds bounded `source_trees` and `source_tree_readers` for
owner-bound, read-only validated input reuse. Reservations include filesystem
blocks and metadata and remain charged until deletion completes. Reader pins
survive process restarts and require exact daemon-stop confirmation before
recovery. Deploy the application, Worker and common timer collector together;
see [Source input reuse](docs/source-input-reuse.md). The numbered SQL is tested
against the canonical application SQL, including byte reservations and the
internal audit tombstones below.

Migration 022 adds `job_preview_documents` and `job_preview_requests` for
page counts bound to an immutable PDF artifact and deduplicated, bounded page
requests. Queuing a request must not extend the PDF retention deadline or
change the Job result. Conversion remains the responsibility of a sandboxed
Worker, never an HTTP request handler. The migration is infrastructure: it does
not by itself switch an existing Runtime from eager to on-demand previews.
Historical previews remain available without backfilling or rerendering.
The same migration retains positively classified internal-smoke resource IDs
after physical Job/Source/key/account deletion, so their audit records do not
reappear in user-facing views. Raw diagnostic export remains unfiltered.
Classification IDs are collected only once no retained audit row refers to them;
unattributable historical records are not hidden by name-based guesses.
Running conversions reserve bounded bytes in per-user storage accounting;
cleanup protects them even after a lease expires until daemon recovery has
verified the old container stopped. Updated six-file Runtimes emit page metadata
and generate page 1 initially. See [the preview contract](docs/lazy-previews.md).

Deploy database consumers and cleanup together after an encrypted backup,
restore test and private-copy migration preflight, and verify schema 22.
`rollbackCompatible` remains false; downgrade requires the verified full
recovery point. Do not remove live tables or replay expired page requests.
See [migration 22 recovery](deploy/migrations/022_lazy_previews.rollback.md).

## Migration 021: Independent output stages

Migration 021 adds `job_output_stages` and terminal/recovery triggers. New
PDF+SVG Jobs use separate fenced, immutable output generations. PDF publication
persists its digest, SyncTeX checkpoint and retention start independently of SVG.
SVG-only retries reuse the same Job, increment a bounded attempt counter, and
never extend the PDF deadline. Legacy and PDF-only Jobs keep their existing
execution and response contracts; no historical Job is rerendered or backfilled.

The [output-stage contract](docs/independent-output-stages.md) describes partial
success and compatibility. Apply all consumers together after a verified encrypted
backup, restore test and migration-copy preflight. The target schema is 21.
`rollbackCompatible` remains false: downgrading only the application would ignore
stage publication and retention semantics. Recovery requires the verified full
recovery point, not live table removal.

## Migration 020: Bounded OAuth login continuations

Migration 020 adds `remote_mcp_login_continuations` and its expiry index. Long
authorization requests are retained behind a short random handle instead of
being embedded in the browser login URL. The handle and browser-binding cookie
are independent server-generated 32-byte secrets. Only their SHA-256 lookup
hashes are stored; these are not user-selected passwords. Actual password
authentication continues to use salted scrypt.

Continuations expire after ten minutes, are consumed atomically once, and
require both the browser-binding cookie and a valid authenticated session.
The original authorization request is then validated again, including redirect
URI, PKCE and consent/CSRF checks. At most 1,000 pending records are retained
globally; a request already carrying eight continuation cookies cannot start
another flow. Expired records are removed during access and scheduled cleanup.
Restarting or restoring a database does not extend their original expiry.

Apply the application migrator after the verified backup, restore test and
private-copy preflight; the target database version is 20. Deploy the updated
cleanup script with the application. Existing users, grants, Projects and Sources
are unchanged. Keep `rollbackCompatible: false` because the earlier audit and
internal-resource migrations still require a full recovery point for downgrade.
Do not drop live tables or rewrite pending credentials to work around a failed
login: restart the login flow instead. See the [migration procedure](deploy/migrations/README.md).

## Administrative API migration for 0.3

This release changes administrative HTTP routes but does not require an additional database migration beyond the schema migrations documented above.

- Replace `POST /admin/api/v1/users/{id}/unlock` with the explicit `enable` or `disable` route. The deprecated Standalone alias `/admin/v1` follows the same contract.
- Replace `DELETE /admin/api/v1/api-keys/{id}` with `POST /admin/api/v1/api-keys/{id}/revoke`.
- Stop consuming the removed `user.unlocked` and `api_key.deleted` audit actions. Use `user.enabled`, `user.disabled`, and `api_key.revoked`.

Both removed routes now return HTTP 404. Update administrative clients before deploying this release; there is no temporary compatibility alias because the old names misrepresented the persisted state transition.

## Migration 070: Font family members

Migration 070 preserves registration order, IDs, existing pins and sealed retirement records. A verified family operation can bind up to 64 files at positions 0 through 63. A removal records the last target revision so an explicit re-add can reuse an identical source version without reviving old IDs. Existing single-file targets keep their original checks. New local group imports retain their ordered member IDs in `font_local_members`. Existing uploads stay independent.

Verify the database and storage backup before upgrading. Upgrade the services, Worker and backup tools together. Retry interrupted migration on this release. Keep `rollbackCompatible` false. To downgrade, restore the verified pre-upgrade database and storage with the previous release. The migration preserves existing [download permissions](ADMIN_GUIDE.md#external-font-permissions).

## Migration 071: Font intake

Local OTC imports retain their original spelling in `font_collection_names` alongside the registered TTC name. Existing registrations require no renaming or backfill. Back up the complete database with its original font files. Restore them together and check the registration evidence before resuming updates.

`font_google_index` holds one replaceable public index. A reader checks its age, checksum and tree contents before reuse. This migration does not start downloads or change permissions.

## Migration 072: Debian font releases

The new `font_debian_releases` table starts empty. Each Debian codename retains its highest accepted signed Release date in Unix milliseconds and the SHA-256 of its authenticated payload. Changing the signing key, suite or architecture does not clear the record. Triggers guard the release history against deletion and rollback. No network request or permission change is involved.

Upgrade the services, Worker and backup tools together. Retry an interrupted migration on the same release. Back up the full database and matching storage. Restore them together. Use the previous release with its matching pre-upgrade backup for a downgrade. Before allowing Debian intake after a restore or first upgrade, set `minimumReleaseDate` from an independent trusted record. A backup cannot account for later acceptances. The later of the stored and configured dates applies. At the stored date the digest must also match.

## Migration 073: Font source observations

The empty `font_fetch_observations` table retains hashes of provider identities,
artifacts and inspection results across restarts. It does not grant access
or start transfers. Keep the table with the database and matching font files
through backup and restore. Before resuming intake, check for newer observations
missing from the backup. Upgrade the API, Worker and backup tools together.
For a downgrade restore the verified pre-upgrade database and storage together.

## Migration 074: Font family lookups

The empty `font_family_lookups` table binds each new external generation to
its [provider search key](docs/font-fetch.md#provider-lookup-after-restart)
and verified observations. The migration starts no downloads and infers no
identifiers for existing groups. Keep all lookup records with the database,
including those for retired generations. Restore the matching verified
database and storage together. A failed integrity check requires a matching
backup. Upgrade the API, Worker and backup tools together. Retry interrupted
startup on this release. To downgrade, restore the verified pre-upgrade
database and files with the corresponding release.
