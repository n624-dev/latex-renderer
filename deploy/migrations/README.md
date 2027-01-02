# Database migrations

Application startup applies pending migrations through `RendererDatabase.migrate()`.
The numbered SQL files are the source for the startup bootstrap and all
subsequent migrations. The signed server bundle includes these files for runtime
use, manual inspection and compatibility tests. For versions 002 and later,
the server owns the transaction and checks `schema_migrations` while holding the
write lock. Use the application preflight for partially initialized databases
or databases restored with older schema markers.

## Legacy bootstrap and migration parity

Startup runs `schemaSql` from `packages/database/src/schema.ts` before
`applyDatabaseMigrations`. It derives connection settings, base tables and
indexes, the version 1 marker and the `maintenance_mode` seed from 001. Startup
uses its historical idempotent statements and runs them without the standalone
`BEGIN IMMEDIATE` wrapper. It reproduces the historical startup DDL formatting
because SQLite stores that text in `sqlite_master`.

When tables are missing, startup uses the `users` layout and partial unique
subject index from 002, Sources from 003, Remote MCP from 004 and Projects from
005. Jobs indexes that require later columns are installed by those migrations.
Startup gets the OAuth authorization code security version from 012, the
revision outputs column from 014, the Sources upload columns from 015 and
`api_keys.kind` from 016. Existing tables keep their layouts until a migration
alters or rebuilds them.

| Version | Historical runtime and numbered SQL                                                                                                                                                                                                  |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 002     | Runtime uses the numbered SQL to rebuild `users`, backfill subject link timestamps and generations, and create a partial unique subject index.                                                                                       |
| 003     | Runtime uses the numbered SQL to link Jobs to Sources, add entrypoints, backfill Sources, and seed orphan retention. It reuses tables and indexes created by bootstrap.                                                              |
| 004     | Runtime uses the numbered SQL and reuses any Remote MCP tables and indexes created by bootstrap. Migration 012 adds `remote_mcp_authorization_codes.user_security_version` if bootstrap did not create it.                           |
| 005     | Runtime uses the numbered SQL to create Web principals and Projects and to link Jobs to revisions. It reuses bootstrap objects and includes the `project_revisions.outputs_json` definition from 014.                                |
| 006     | Runtime uses the numbered SQL to add Job output selection and rebuild `artifacts` for SVG. The script copies the seven existing artifact columns by name.                                                                            |
| 007     | Runtime uses the numbered SQL to rebuild `users` with nullable, non-unique email and add browser identities, credentials, sessions and login throttling.                                                                             |
| 012     | Bootstrap reads the authorization code column definition from the numbered SQL. Runtime keeps foreign-key enforcement on and skips the additive change when the column already exists.                                              |
| 015     | Numbered SQL adds three upload columns and backfills all ready Sources. Runtime checks each column independently, fills only zero offsets for ready Sources, and ensures the lease index exists even with a restored version marker. |
| 016     | Numbered SQL adds `api_keys.kind` and backfills legacy `lra_*` keys as admin. Runtime backfills if the version marker or column is missing. When both exist it preserves the stored kind.                                            |

Each historical migration checks its marker under `BEGIN IMMEDIATE`. Runtime
002, 003, 006, 007, 023 and 036 disable foreign-key enforcement during the change
and restore it afterward, including when lock acquisition fails. Runtime
002–007, 023 and 036 check foreign keys before committing.
Runtime groups 024–035 in one transaction. Numbered 002, 007 and 012 report
foreign-key violations after committing. Numbered 003, 015 and 016 leave the
transaction to the caller. Runtime strips standalone transaction and connection
directives, so the standalone 30-second busy timeout in 002, 007 and 012 leaves
the application's connection timeout unchanged.

The SQLite fixtures in `tests/database-migrations.test.ts` pin the exact
`sqlite_master` text from the original startup bootstrap and compare normalized
schemas at the historical checkpoints and through 016 after startup.
They also compare the bytes sent to SQLite for 005–007 against
fingerprints of the former TypeScript statements, exercise fresh startup and
upgrades from every numbered version, and test rollback and retry for 002–007.
The schema comparisons account for the timing and placement of the 012 and 014
columns, as well as the placement of upload columns and key kind created by
bootstrap. The formatting of numbered 005 matches the former runtime body.
Separate fixtures cover duplicate-column errors from raw 015 and 016 and verify
that runtime reconciliation restores schema parity, preserves nonzero upload
offsets, and handles restored markers. The startup tests in
`tests/database-migration-startup.test.ts` run two processes against one SQLite
file and verify write-lock contention and exactly-once version recording. They
also kill a process after it writes the 002 marker inside its transaction and
verify that reopening rolls back the schema and marker before a restart applies
the pending migrations.
CI exercises the numbered files directly, including the runtime checks for
sequence gaps, duplicate versions, invalid filenames and a mismatched latest
version.

Before migrations on production:

1. Run the encrypted backup service and confirm it completed successfully.
2. Run `restore-test.mjs` against that new backup.
3. Build the database package and run the WAL-consistent copy preflight with
   the installed renderer environment file. Use an account that can read both
   files. For a WAL-mode database, the `-wal` and `-shm` sidecars must both
   exist and be readable, or SQLite needs write permission on the database
   directory to create them. The live connection is read-only and runs
   `VACUUM INTO` to make the private snapshot. The preflight reads its baseline
   and runs all migrations and test writes on that snapshot. To guarantee zero
   filesystem changes beside the live database, supply a verified offline
   database snapshot as `DATABASE_PATH` and keep using the installed environment
   file. See [SQLite's read-only WAL requirements](https://sqlite.org/wal.html#read_only_databases).

   ```bash
   pnpm --filter @latex-renderer/database build
   node deploy/scripts/preflight-users-migration.mjs \
     /var/lib/latex-renderer/renderer.sqlite3 /etc/latex-renderer/renderer.env
   ```

4. Confirm `targetVersion` matches the latest numbered migration in the release
   and `legacyArtifactRetentionHours` matches the value migration 041 should
   backfill on existing Jobs. Preflight checks the file's production syntax
   before reading `ARTIFACT_RETENTION_HOURS` and uses 24 hours if the key is
   absent, just as managed deployment does. Deploy the application. Each
   migration's `BEGIN IMMEDIATE` lock serializes the version check and
   application, so later starters observe it as applied.
5. Verify `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, migration version,
   service health, and the production smoke test.

Do not run a numbered SQL migration if its version already exists in
`schema_migrations`. Use the corresponding rollback document when restoration
is required.

Every release that adds a migration must also review `deploy/release-policy.json`.
Keep `rollbackCompatible` set to `true` only when the preceding application
release can safely run against every database and persisted object the new
release can create. Set it to `false` for a forward-only or otherwise
incompatible change; the Update Manager will then refuse an application-only
rollback. Raise `minimumSourceVersion` when the release cannot be safely applied
from every older supported installation. These values are copied into the
signed release manifest during the server release workflow, so changing them
after publication is intentionally impossible.

Migration 18 replaces timestamp-based audit export positions with durable
sequences. Upgrade export and cleanup scripts together with application code;
do not run older timestamp-based cleanup against the migrated database. Valid
legacy checkpoints replay retained audit rows once, with possible duplicates.
The external checkpoint must be reconciled separately after DB restoration.
Keep `rollbackCompatible: false`; see
[migration 18 recovery](018_audit_export_sequence.rollback.md) and
[audit operations](../../OPERATIONS.md#audit-export-sequence-and-recovery).

Migration 19 marks locally issued production smoke principals and their exclusive
Sources as internal diagnostics. Ordinary resource APIs exclude their keys, jobs,
Sources and audit entries, including direct-ID access. Local diagnostic export,
worker cleanup, storage and admission accounting still include them. Existing
clients are never classified by name alone, and previously shared Project inputs
remain visible. Keep `rollbackCompatible: false`: older code does not enforce this
visibility boundary. Restore a verified full recovery point to downgrade; see
[migration 19 recovery](019_internal_smoke_visibility.rollback.md).

Migration 20 adds bounded, browser-bound pending OAuth logins. It does not change
existing users, grants, Projects or Sources. Pending records expire after ten
minutes and are removed by ordinary cleanup; expiration or a restored, expired
record requires restarting login, not reconstructing authorization parameters.
Deploy the application and cleanup script together. The additive table does not
relax the migration 18/19 recovery restrictions: `rollbackCompatible` remains
`false`, and application-only downgrade is still unsupported. Use a verified full
recovery point when restoring an earlier release; do not drop the table or edit
live authorization records manually.

Migration 21 adds independently published PDF/SVG checkpoints. Deploy all
consumers and cleanup together. SVG retries must not extend PDF retention or
replace its immutable generation. Historical and PDF-only Jobs are not
backfilled. Application-only downgrade remains unsupported; see
[migration 21 recovery](021_independent_output_stages.rollback.md).

Migration 22 adds PDF-bound preview page counts and a deduplicated request queue.
It also records bounded, owner-bound validated Source input trees and persistent
reader pins. Deploy the Source collector with the application and Worker; both
storage accounting and cleanup include its reservations. Numbered and application
SQL are tested for parity, including preview byte reservations and internal audit
tombstones. See [Source reuse](../../docs/source-input-reuse.md).
Preview conversion must remain in the sandboxed Worker; queuing or retrying a
page must not extend PDF retention or change the Job result. Historical eager
previews remain usable without backfilling. Keep `rollbackCompatible: false`;
see [migration 22 recovery](022_lazy_previews.rollback.md).

Migration 23 records the TeX engine on Jobs and Project revisions. Existing
records default to LuaLaTeX. Existing revision IDs and Job references are
preserved. Revisions can record different engines or output settings while
sharing the same Source. Earlier applications cannot interpret these settings.
Restore the matching application, database and storage from a verified recovery
point to return to an earlier release.

Migration 24 stores each active Project draft and its immutable file references.
Draft references keep their Sources available for editing. Upgrade the backup,
restore verification and Source cleanup together with the application.

Migration 25 preserves the account's chosen display language across devices.

Migration 26 records the file versions used by queued and active draft previews.
Migration 27 accounts for bounded, disposable preview work-cache entries.
The Worker reads these records to keep each preview stable while editing continues.
Accounts without a preference continue to use device language negotiation.

Migration 28 stores versioned document conditions, the selected Project revision,
and review records bound to a Job and PDF digest. Back up the database and its
matching storage as one recovery point.

Migration 32 records logical ownership for API keys rotated after the migration.
It does not infer relationships from old audit logs or change a Job's original
credential ID.

Migration 43 creates the final-version selection without changing existing
retention or adopting any previously protected revisions as final. Before
rolling back, restore the matching pre-upgrade database and storage together.

Migration 49 removes NUL characters from user, Project and revision display
names and revision original filenames. SQLite's `length()` stops at the first
NUL, so older releases could store such names past the length checks.
Applications now reject NUL before writing, and an unchanged copy of an old
revision name would be refused. Text after a removed NUL is kept within each
column's character limit. A backup from an earlier release is cleaned the same
way when the application migrates it after restoration. API key names are
cleaned too. A service account name is left unchanged when the cleaned name
would duplicate another name of the same owner. Only a UTF-8 database is
changed.

Migration 50 adds a queue for PNG pages requested with another DPI or pixel
size. It does not change default 150 DPI pages or existing records. Deploy the
application, Worker and cleanup together. Restore the matching pre-upgrade
database and storage to roll back.

Migration 51 adds `jobs.history_expired_at` for automatically expired results.
Existing deleted rows stay hidden. Deploy cleanup together with the application
and restore the matching backup for a downgrade.

Migration 52 records the emergency stop generation when
the Worker claims a preview, PDF inspection or document probe. Existing rows
start with the empty generation. To downgrade, restore the pre-upgrade
database and storage together.

The Project output retention migration records a policy only when an owner
changes it. Existing Jobs, deadlines and settings are unchanged. Setup and
the server recognize the original 60-minute unused Source default from
migration 003 and preserve all operator overrides, including 60 minutes.
Deploy the Worker, APIs, cleanup and backup together. Restore the matching
pre-upgrade database and storage to roll back.

Migration 54 adds retention scopes after the Project output policy tables.
It preserves explicit settings and existing deadlines. Only one-off Jobs
retired automatically by the updated cleanup script get a retry marker.
Upgrade cleanup and the application together. Restore the matching
pre-upgrade database and storage to downgrade.

Migration 55 adds empty version and reference tables for the font store.
Existing Jobs and revisions keep their original inputs. Deploy the Worker,
application, backup, restore and cleanup scripts together. Restore the
matching pre-upgrade database and storage to roll back.

Migration 56 adds empty sign-in requests and rate limits. Manual identity
registration clears a pending request for that exact identity. Snapshots
include requests and cooldowns. Upgrade APIs and cleanup together. Restore
the matching pre-upgrade database and storage to downgrade.

Migration 57 indexes one-off Sources by owner, purpose, creation time and ID
for paged searches. It leaves the stored Sources unchanged. Restore the
matching pre-upgrade database and storage to downgrade.

Migration 58 adds an empty table keyed by user and setting.
Database snapshots include the limits. Upgrade all APIs and the Worker
together. Restore the pre-upgrade database and storage to downgrade.

Migration 59 stores optional dimensions on the existing
PDF preview document. Existing rows keep a null value. Upgrade the Worker
and APIs together. Restore the matching pre-upgrade database and storage
to downgrade.

Migration 60 (reviewed retention) adds nullable collection records to Jobs and Sources. Existing deadlines stay unchanged. Upgrade cleanup with the APIs. Downgrading requires the matching database and storage snapshot. A settings rollback cannot restore removed files.

Migration 61 (retention origins) records which policy determined each new
deadline. Existing timestamps and host settings stay in place. A missing
historical origin remains unknown. A later extension still clears the earlier
cleanup review. Upgrade the APIs, Worker and scheduled cleanup together.
Restore the pre-upgrade database and matching storage to downgrade.

Migration 62 (administrative Source grants) adds an empty table for grants to
administrators and admin keys. No access is granted on upgrade. Upgrade all
Admin API instances together. Restore the matching pre-upgrade database and
storage to downgrade.

Migration 63 records when a recovered Job returns to the queue. Existing
Jobs retain their original queue times. Upgrade Workers together. Restore
the matching pre-upgrade database and storage to downgrade.

Upgrade v1.12.0 from schema 063 through the latest migration. Each migration commits separately.
Keep the ledger intact for retries. The private-copy preflight checks the
completed font schema and file references. Verify the files separately with
`restore-test.mjs`. Finish the upgrade before taking a new backup.

The [font registration evidence migration](../../docs/font-supply-contract.md#registration-evidence-and-recovery)
leaves existing registrations and pins unchanged. Earlier releases reject the
schema. Keep `rollbackCompatible: false` and restore the matching pre-upgrade
release, database and storage together.

The [font update migration](../../docs/font-supply-contract.md#font-update-records)
creates empty targets, operations and registration references with a
[private preparation view and publication guard](../../docs/font-supply-contract.md#hidden-registration-and-selection-b16).
Deploy the matching cleanup and backup tools. Retry interrupted migration on this release.
For an earlier release restore its verified database and storage together.

Migration 066 adds [Fontsource file pins](../../docs/font-supply-contract.md#fontsource-snapshots-and-recovery).
The empty pin table and one continuity generation commit together. The
v1.12.0 `host-restore` marker on `lockdown_generation` starts that generation
paused. Registrations, documents and saved selections stay intact. No download
is enabled.
Deploy matching services, backup and restore tools after the backup, restore
rehearsal and private-copy preflight. Retry interrupted startup on this release.
Keep `rollbackCompatible: false`. Earlier releases require their verified
pre-upgrade database and storage together. A snapshot preserves only the pins
already committed when it was taken.

The [font preparation claim migration](../../MIGRATIONS.md#migration-067-font-preparation-claims)
adds temporary requests and single-use Worker lease offers. Browser requests
also carry a fixed binding and expiry through the final approval transaction.
The generation and database file checks block restored requests immediately.
Offline API startup removes stale requests and revokes their open approvals.
The claims remain spent. These records add no files. Upgrade services and
backup tools together. Retry interrupted startup on the same release.
Earlier releases require the matching verified pre-upgrade database and storage.

The [font storage inventory](../../MIGRATIONS.md#migration-068-font-storage-inventory)
exposes registration files for backup and cleanup. Upgrade storage tools and services together.
Retry interrupted startup on this release. Restore the matching verified
pre-upgrade database and storage to return to the previous release.

The [font generation retention migration](../../MIGRATIONS.md#migration-069-font-generation-retention)
adds no historical observations. Upgrade the services and backup tools
together. Retry interrupted startup on the same release. Restore the verified
previous database and storage with the previous release for rollback.

The [font family migration](../../MIGRATIONS.md#migration-070-font-family-members)
preserves ordered registrations and retirement history. Upgrade the services,
Worker and backup tools together. Retry on this release after interruption.
Restore the matching pre-upgrade database and storage to downgrade.

The [font intake migration](../../MIGRATIONS.md#migration-071-font-intake)
preserves original OTC names and provides one cache slot for the Google index.

The [Debian font migration](../../MIGRATIONS.md#migration-072-debian-font-releases)
retains signed dates and payload digests. Restore the database and files together
and check the trusted date before resuming intake.

The [font observation migration](../../MIGRATIONS.md#migration-073-font-source-observations)
retains artifact and inspection hashes across restarts. It starts no transfers.

The [family lookup migration](../../MIGRATIONS.md#migration-074-font-family-lookups)
binds stable provider keys to verified generations without backfilling older
groups. Restore the database and matching storage together.
