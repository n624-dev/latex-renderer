# Base-only renderer image CI

## Verified registry retention

Registry Runtime support (`runtime-v1-*`) has ended; current hosts build Runtime
locally from verified Base. Daily retention removes unsupported legacy versions
first, by default. It keeps Daily through day 14, Weekly through day 90 from the
ISO week's Monday, and Monthly until the first day of that month the following
year. It also protects `latest`, unknown/mixed tags and the bounded on-demand
hold. Dates use the registry retention calendar in UTC.

Retention deletes GHCR versions by digest once all their tags and references
allow deletion. A digest pin is usable for as long as the registry retains that
version. Local Runtime, the TeX Live CI mirror and VPS backups have their own
retention policies. A revision tag stays for 14 days from its publication.

Project Base deletion uses the `registry-maintenance` job under the advisory
publication lock. Its dedicated classic token needs package Admin for the
maintenance identity and the `read:packages` and `delete:packages` scopes. The
ordinary workflow token reads package inventory. Each DELETE logs its status
and is verified against a fresh active-version list.
An HTTP 404 never counts as a newly deleted version. Remaining versions after
three bounded checks fail the job, and retention errors are not hidden by daily.
Untagged manifests reachable from retained indexes/subjects are preserved.

Complete the cutover before enabling advisory publication and registry maintenance.

1. Pause the daily and advisory workflows. Cancel or drain queued and running
   jobs that could delete GHCR versions, including older cleanup jobs and
   reruns. Wait for their API requests to finish before relying on keep tags.
2. In the Base package settings, disable inherited repository access if needed
   and reduce the publishing repository's **Manage Actions access** to Write.
   Revoke any other deletion credentials that old workflows could still use.
   GitHub reruns use the original revision and can run for up to 30 days.
   [GitHub rerun behavior](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)
   [GitHub package permissions](https://docs.github.com/en/packages/learn-github-packages/deleting-and-restoring-a-package)
3. Put `GHCR_MAINTENANCE_TOKEN` in the protected
   `renderer-registry-maintenance` Actions environment restricted to
   protected `main`. Confirm the repository token has Write access and the
   maintenance identity has Admin. Set the repository variable
   `GHCR_RETENTION_CUTOVER_COMPLETE` to `true` and re-enable the workflows.

For cleanup without any image build/publication, manually dispatch
`renderer-image-daily` with `texlive_date=latest`, `publish=true`,
`maintenance_only=true`, and `purge_legacy_runtimes=true`. Source checks still run,
and the same workflow concurrency group serializes publication and retention.
The default `maintenance_only=false` keeps ordinary daily validation/publication.
Locally, `GHCR_DRY_RUN=true` plans retention without DELETE. Maintenance
verifies existing unexpired Weekly and Monthly tags against their independent
Git pins. Before cutover, review any existing unpinned tag against the original
publication record. If the assignment is confirmed, create the annotated Git
tag `ghcr-period/<tag>` at the reviewed publication commit with the original
`sha256:…` digest as its message, then push `refs/tags/ghcr-period/<tag>`.
For example, the GHCR tag `weekly-2026-W48` uses
`refs/tags/ghcr-period/weekly-2026-W48`. If the assignment
cannot be established, resolve it explicitly before proceeding. Promotion
and maintenance stop when they encounter an existing period tag without a pin.
For a completed ISO week still within the 90-day window with Daily images and
no Weekly tag, retention holds the newest dated source. This covers the
cutover from the delayed Weekly policy. Dry runs report the source tag and
digest under `weeklyRecovery`. A separate one-time migration can verify the
candidate, publish the missing Weekly tag, then confirm that the tag resolves
to the verified digest. The hold ends when the Weekly tag is visible in the
inventory or the week expires.
The diagnostic `GHCR_PURGE_LEGACY_RUNTIMES=false` override is not a compatibility
support guarantee. Public versions over GitHub's download deletion limit must
not be forcibly removed. Version counts do not measure shared-layer GiB savings.

The original issue #62 established the amd64 Base-only policy. New dates now
extend it to native amd64 and ARM64 runners, without QEMU or changing historical
amd64-only date tags. Both architectures must pass the complete validation
before a new two-platform date index is created; both must then pass anonymous
native pulls before `latest` advances. The per-platform Base uploads are
digest-only, not public Runtime tags. See the [publication and retention
contract](texlive-ci-mirror.md#multi-platform-base-publication) for bounded
transfer, receipt verification, failed-run cleanup and migration boundaries.
Signed ARM host update/recovery acceptance is a separate mandatory release gate;
passing the app's native unit tests alone does not certify an ARM deployment.

## Base revisions

`YYYY-MM-DD` names the first Base of a TeX Live snapshot. When the same snapshot
needs other build inputs, such as newer Debian packages, the daily workflow
publishes `YYYY-MM-DD-r2`, then `-r3`. It never rewrites a published tag, and
the current Weekly and Monthly tags keep their Base.

The build inputs are the Base Dockerfile with its Debian image digest and APT
snapshot, the Debian installer, the two TeX Live helpers and the profile
generator. `deploy/ci/base-build-inputs.mjs` hashes them into the image label
`jp.n624.latex-renderer.base-inputs-sha256`. Matching inputs reuse the newest
published Base of that snapshot. A Base without the label keeps its former
date-only identity on ordinary runs. For an emergency build with `verify_cves`,
an unlabeled image cannot prove matching inputs. The planner allocates a new
dual-native revision instead.

The publisher records each new or revalidated Daily digest under
`refs/tags/ghcr-daily/YYYY-MM-DD` using the same atomic claims as revisions.
Protect those refs from updates and deletion. If the Daily disappears after
a claim, a subsequent build receives a revision. Before cutover, backfill
historical Daily pins from reviewed evidence as for period tags above.
A previously deleted, unrecorded tag cannot be recovered from its date. Each Base also records its Debian image digest, APT
snapshot and source commit as labels.

The Git tag `ghcr-revision/<tag>` records the digest before the GHCR tag is
written. The number stays taken after retention removes the image or a
publication stops halfway. A digest that differs from its record stops the
workflow.

Only runs on `main` publish. A dispatch from another branch needs
`publish=false`. When a publishing run plans a new revision, its commit must
also be the current head of `main`, so a re-run of an old run cannot replace
newer inputs. Start a new run instead. A merge after the planning step does not
affect the run, and **Re-run failed jobs** keeps the finished plan. A re-run that
reuses a published Base works with any `main` commit.

To publish an urgent Debian fix without waiting for the next daily run, merge
the reviewed pin update, then dispatch `renderer-image-daily` on `main` with
`texlive_date=latest` and `publish=true`. Every native validation, scan and
anonymous pull still applies before `latest` advances. Supply the comma-separated Debian
CVE IDs in `verify_cves` for a claimed remediation. Both platforms must stop
reporting those IDs, including suppressed results. Verify the installed and
fixed package versions and applicability before signing. Absence alone cannot
establish a fix. Do not sign an unverified or failed build.

## Vulnerability scans

The daily workflow scans each native Base before it creates the publication
receipt. The report lists every severity, including findings without a fix.
Ordinary findings do not stop publication. A CVE explicitly claimed as fixed must pass the targeted check. A failed scan, an unrecognized package
database or a vulnerability database at least 72 hours old does, because the
result would be unknown.

`renderer-image-scan` checks every retained public Base again each day at
02:23 UTC. It downloads only the two Debian layers, verifies their digests and
scans tags with the same digest, and digests with the same packages, once. The
job summary and a 30-day artifact hold the counts, findings, image digests,
scan time and database time. An image that cannot be read, recognized or scanned
is listed there as not scanned. The other images are still scanned, and the job
fails after it has written the report.

Both scans cover Debian packages only. They do not cover TeX Live packages or
the application dependencies in them, such as JAR files. Compare the TeX Live
snapshot with upstream announcements separately, and never read a report
without findings as proof that TeX Live is unaffected.

Check TeX Live announcements manually each day, including engine and package
revisions against the installed inventory. Record the upstream reference,
affected versions and reviewer in the maintenance record. Review Debian CVEs
and dependency alerts (including GHSA) against deployed versions. Prioritize
active exploitation at any severity, then affected Critical and High issues,
especially engines, file processing and isolation. Schedule other findings
with normal maintenance. For an unfixed issue, assess exposure and mitigation,
publish affected scope and revisit it daily. Follow SECURITY.md for private reports.
Application fixes need a reviewed Stable release. Host administrators patch
Docker and the kernel separately. Revalidate the local Runtime after a Base change.

Record each reviewed exception in the `vulnerabilities` array in
`deploy/security/renderer-base.trivyignore.yaml` using the JSON subset of YAML.
Include `id`, `statement` (specific evidence and rationale, over 20 characters),
`reviewed_at` and `expired_at` (UTC YYYY-MM-DD). Reviews last at most 90 days.
The exclusion ends at the start of the expiry date. Reassess before renewing.
The scanner rejects malformed reviews and reports suppressed findings.

The scan receipt binds the Docker ID, scan time, database time and SHA-256
hashes of the report and CycloneDX SBOM to the native manifest. Publication
checks both receipts and promotion rechecks the older database timestamp.
Restart native validation when evidence ages out. The separate
`renderer-image-notice` workflow updates or reopens one bot-owned review issue
for main-branch findings and failed publication, scan or advisory runs.
Completions queue behind one writer. The first report opens the issue and
later reports add comments, preserving earlier attempts and triage edits.
Inspect the linked reports, including failures to download the database.
Close the issue after triage. A clean run never closes outstanding work.
The notifier reads job metadata only. Enable repository Issues and allow
the dedicated job to update them.

For a separate host check, run the following after Runtime validation and
daily from an operator timer with the worker's rootless Docker environment.
Use a reviewed Trivy installation, a private writable report directory and
the full `current.runtimeImageId` from `n624-latex admin tex status`. Refresh
the ID on every run. The command uses only the local Docker image and applies
no Base exceptions. Monitor the exit status and report timestamp separately
from the manager's signed advisory check. Missing, failed or overdue reports
leave coverage unknown.

```sh
node deploy/ci/scan-base-vulnerabilities.mjs runtime "$report_dir/runtime.json" "$runtime_image_id"
```

The same workflow compares the pinned Debian image and APT snapshot with
upstream and shows the matching new pair in its summary. Update both pins in
both renderer Dockerfiles in one reviewed change when the upstream content
changes. Routine Docker pull requests are disabled. The daily publisher
checks both pinned platform creation dates against the APT snapshot.
The workflow never edits the pins.

## Server image update policy

The Image Manager's authenticated loopback API accepts
`POST /v1/update-policy` with either or both of these fields. An omitted field
keeps its saved value. The existing Image Manager bearer credential is required.

| Field | Explicit values |
| --- | --- |
| `normalAutoUpdateMode` | `daily` follows `latest`. `weekly` and `monthly` follow the current UTC ISO week or UTC month tag, respectively. `manual` disables normal refresh. |
| `securityAutoUpdateEnabled` | `true` authorizes security updates independently of normal refresh and the saved image selector. `false` withholds that authorization. |

New server installations start with `normalAutoUpdateMode: weekly` and
`securityAutoUpdateEnabled: true`. Web, CUI and non-interactive setup all
record these choices when they commit the first installation and enable the
image refresh timer. Verified published-tarball bootstrap also fills in these
defaults before the Image Manager starts, preserving settings in the host
environment file. The setup settings inventory shows the defaults and the
current effective policy.

Upgrades preserve both settings, including unset values. On an existing
installation with the normal mode unset, legacy `autoUpdate: true` with a
`latest` selector continues to follow `latest`. Other legacy settings
leave normal refresh disabled. An unset security setting keeps security
authorization unconfigured. Apply requests can change the saved selector
and language set.
Owners can change either setting in the TeX environment page, with
`n624-latex admin tex policy --normal weekly --security on --reason Maintenance --yes`,
or through `POST /admin/api/v1/tex-environment/update-policy`. Apply with
a fixed selector or legacy `autoUpdate: false` sets normal updates to Manual.
Legacy `autoUpdate: true` requires `latest` and selects Daily. Applying
`latest` with the flag omitted preserves the effective cadence. Rollback
pauses normal following and preserves the security setting.

The existing refresh timer retries missing Weekly and Monthly tags until
publication. A refresh resolves the selected tag to a registry digest before
pulling. It keeps the active Base when a period image has an older snapshot,
and skips activation when the resolved digest and local Runtime are current.
An explicit normal mode keeps the active Base during application reconciliation.
A period image with the same TeX Live date is also skipped when its Debian
snapshot is older, so changing to Weekly does not undo a newer revision.

Select a revision with `{"mode":"revision","value":"2026-12-03-r2"}`,
`n624-latex admin tex apply --image 2026-12-03-r2`, or the date field in Admin.
The manager checks the tag against its Git record and saves the selection by
digest, which older managers can also read. A revision has no local rebuild,
because its Debian packages belong to the published Base.

`GET /v1/state` reports the saved policy and its effective normal refresh mode.
`current.debianSnapshot` and, for newer Bases, `current.debianImageDigest`
identify the Debian content. `GET /v1/operations` and
`n624-latex admin tex history` list the last 50 retained operations with their
reason (`manual`, `normal`, `security`, `reconcile` or `rollback`) and result.
`desired.selector` records the saved manual selection, while `current` records
the applied selector, Base digest and update reason.

### Signed Base security advisories

Once a maintainer confirms that a CVE affects a project Base, publish the
affected scope even if a fix is still in progress. Dispatch
`renderer-security-advisories` on `main` after merging a PR that updates
`deploy/advisories/catalog.json`. Dispatch accepts the ID of a committed
catalog in that directory, with `catalog` as the default. The daily checkpoint
uses the default catalog, so it must include every published entry. Each entry
has the following fields.

| Field | Meaning |
| --- | --- |
| `id`, `cves` | Unique advisory ID and array of CVE IDs |
| `severity` | Optional `CRITICAL`, `HIGH`, `MEDIUM`, `LOW` or `UNKNOWN`. Omission displays as unknown. Severity never authorizes installation. |
| `affected` | Either `{"digests":["sha256:…"]}` or `{"snapshotRange":{"from":"2026-11-30","through":"2026-12-02"}}` (both dates inclusive) |
| `fixedDigest` | Optional exact project Base index digest approved for this fix. Omit the field while a fix is unavailable. A matching fixed digest is excluded from that entry's affected range. |
| `publishedAt`, `expiresAt` | UTC ISO timestamps with milliseconds. A fix can be offered for up to 90 days after publication. |
| `supersedes` | Optional IDs of earlier entries replaced by this entry. List those entries first and include their CVEs. |
| `withdrawsAffectedScope` | Optional subset of `supersedes`. Use only when the review approves dropping part of an earlier entry's affected scope. Without this field, each superseded digest list or snapshot range must be fully covered. |

A `snapshotRange` covers every revision of its dates except the fixed digest.
Use `digests` for a snapshot with revisions, so that a later revision which
keeps the fix is not listed as affected.

Include every previously published entry unchanged. Append a new advisory to
extend, correct or replace earlier evidence. When a fixed Base passes the
native publication checks and a maintainer confirms remediation of every
listed CVE on amd64 and arm64, append an entry with the fixed digest that
supersedes the affected-only entry and preserves its affected scope. Use a
common fixed digest when several advisories affect the same Base.
Prefer a revision of the current TeX Live date. The manager uses available
date and revision tags to prioritize matching signed candidates. If those
tags have expired it can still validate a signed digest. No backport is guaranteed.
The Admin state lists severity and fresh signed candidate digests on
`runningAffectedImage.advisories` and flags a known affected previous Base in
`rollbackAffectedImage`. A candidate must still pass local validation and
coverage checks. Disabling security updates keeps previously known warnings
and stops automatic catalog checks. Check the public reports separately.
For each active fix, CI confirms the public GHCR digest has an amd64/arm64
index and validates each platform's Base provenance.
The dedicated workflow signs the catalog with GitHub Artifact Attestations and
binds it to the reviewed `main` commit. Before publishing the exact payload
and its bundle on the `renderer-security-advisories` branch, the workflow
verifies a GHCR `advisory-keep-<digest>` tag for each fixed index in the package
inventory and stages the signed catalog on `renderer-security-advisory-holds`.
The signed catalog also binds named Base digests to verified platform manifest
and image identities. The publisher carries these bindings forward after the
referenced versions age out.
After expiry or published supersession, the publisher moves unused keep tags to
an empty index so the original Base can age out. Registry maintenance
shares the publication job's concurrency group. It retains the fixed index
and its platform manifests through expiry or published supersession, including
when the index loses its Daily tag. Require PR review on `main` and restrict
updates and deletion of the publication and hold branches to the publisher.

The hourly refresh (also available in Admin and `n624-latex admin tex refresh`)
checks the advisory catalog when security updates are enabled, including in
Manual mode. It resolves the publication head through GitHub's API, verifies
the catalog bytes at that immutable commit and checks the signed checkpoint's
age. Set `IMAGE_MANAGER_ADVISORY_MAX_AGE_SECONDS` to change the default 72-hour
limit. The manager rejects checkpoints older than its last accepted one,
verifies the configured Runtime, live consumers and Base before determining
applicability, and reconfirms the publication head and fix expiry immediately
before replacing `renderer.env`. Publish the initial checkpoint and set up a
managed Runtime before enabling security refresh on a legacy installation.

When a signed entry confirms that the configured Runtime is affected,
rendering continues on that Runtime while a verified fix is unavailable.
Admin Web, CLI status and the Admin API show **Running an affected image**
with the advisory and CVE IDs, including after restart and activation recovery.
With security updates enabled, the host checks later checkpoints for a fix,
spacing scheduled retries by one, two, and then four hours. Owners can retry
immediately with a manual refresh. Automatic security activation requires a
verified fixed digest that covers all applicable advisories and installed CVEs.

When signed evidence identifies the active or selected Base as a fix, the
manager records its CVEs. A normal refresh can replace that Base only with a
digest that has current signed coverage for all recorded CVEs. An affected
target requires an explicit override before apply, rollback, or reconciliation.
For manual host reconciliation, root can pass `--override-security-update` to
`deploy/scripts/reconcile-managed-runtime.mjs`. Owners can supply the override
for apply or rollback in Admin or with
`n624-latex admin tex apply --override-security-update` or
`n624-latex admin tex rollback --override-security-update`. Rollback also
requires an override when it would drop recorded CVE coverage. The operation
records the advisory and CVE IDs, and the Admin request audit records the
owner and reason.

By default, cleanup keeps the Runtime recorded for each saved PDF.
With `IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=false`, both manual and automatic
cleanup still protect running previews. If Docker confirms that the recorded
Runtime is gone, new pages use the current Runtime and may look different.
A connection failure cannot trigger this switch.

When the pinned Runtime exists, a deferred preview uses it unless its Base is known
affected and the configured Runtime is a verified replacement. Replacement
requires a confirmed, fresh checkpoint and signed coverage for every
applicable CVE. When no verified replacement is available, conversion
continues and logs a warning with the known advisory and CVE IDs.

`n624-latex admin tex operation <id>` includes the advisory IDs, CVEs, previous
and target Base digests, signed catalog commit and digest, and activation
target and outcome. Signed refresh also records pull and validation outcomes.
The manager records authorization before attempting a signed fix pull.

By default the worker's rootless Docker daemon builds and runs the Runtime.
Signed-fix evidence then depends on the worker account and daemon. The optional
[Image Manager builder](runtime-builder.md) verifies the build in a separate
store. Rendering still depends on the worker and its daemon.

## Base validation

Both `renderer-image` and `renderer-image-daily` use
`deploy/scripts/ci-validate-texlive-base.sh`:

1. Validate the language-neutral Base.
2. Discard the Base builder's redundant local build cache after loading Base.
3. Build one temporary English/Japanese Runtime from that exact Base using the
   application's language-runtime builder, with layer-cache reuse disabled.
4. Run basic rendering, English/Japanese PDF + PNG, five-engine PDF/SVG and
   bibliography smoke tests, and compatibility tests. Compare cold and
   precomputed font caches, then run Source/client integration.
5. Remove the temporary Runtime and unused default-builder cache, even on failure.

The Runtime build pre-extracts packed Biber into `/opt/renderer/biber-cache`,
with read-only files and directories. Rendering selects that cache explicitly
so the bundled interpreter executes from the immutable image. PAR's `inc.lock`
points to a per-container data lock in `/tmp`; executable cache files stay
read-only. Job `/tmp` keeps
its `noexec,nosuid,nodev` mount options.

The engine and Biber smoke tests verify the selected TeX engine, the
bibliography command that ran, and the resolved citation and bibliography
text in the final PDF. Both require a first-page PNG.

| Engine | Classic bibliography fixture | Biber fixture |
| --- | --- | --- |
| LuaLaTeX | `article`, BibTeX with `plain` | `article`, `fontspec` and TeX Gyre Pagella |
| pdfLaTeX | `article`, BibTeX with `plain` | `report`, T1 encoding and Latin Modern |
| XeLaTeX | `article`, BibTeX with `plain` | `article`, `fontspec` and TeX Gyre Pagella |
| upLaTeX | `jsarticle` with `uplatex,dvipdfmx`, upBibTeX with `jplain` | Same class and options with Biber |
| pLaTeX | `jsarticle` with `dvipdfmx`, pBibTeX with `jplain` | Same class and options with Biber |

The pLaTeX and upLaTeX fixtures check UTF-8 Japanese document text. The
classic fixtures for those engines also check a Japanese bibliography author.
The pLaTeX and upLaTeX Biber fixtures cite a UTF-8 bibliography entry and
check its Japanese title in the final PDF. The LuaLaTeX and XeLaTeX
fixtures check for Pagella Regular, Bold, and Italic in the final PDF.
The separate English/Japanese smoke test exercises LuaLaTeX with
`ltjsarticle`.

Use a Runtime with the Japanese collection for the full matrix. For a
Runtime without that collection, pass `standard` instead of `japanese` to
exercise LuaLaTeX, pdfLaTeX and XeLaTeX.

```sh
sh deploy/scripts/smoke-test-renderer-engines.sh "$runtime" japanese
sh deploy/scripts/smoke-test-renderer-biber.sh "$runtime" japanese
```

Font-cache comparisons and host admission controls are described in
[レンダリング資源保護とRemote MCPの再認証](runtime-resource-and-oauth-recovery.md).

On ephemeral hosted runners, both workflows select and verify the native
`default` Docker builder by default, avoiding a separate builder container.
`builder_driver=docker-container` in manual dispatch retains the previous
export/load path for comparison and rollback. `renderer-image` also accepts an
explicit `texlive_date` for a same-snapshot, non-publishing cold comparison.
Manual Renderer comparisons have their own run-ID concurrency group and do not
cancel push/PR validation or other comparisons. Daily publication and retention
still share their original serialized group. Hosted validation defaults to four
format workers; `format_jobs=1` or `2` retains serial/lower-parallelism comparison
and rollback, without changing the one-worker default for normal host builds.
The default builder is pruned only on the disposable runner; it is never
removed. Native selection does not enable cache reuse or skip verification.
Actual hosted native-driver results are still required before claiming a
performance or disk improvement. See [measurement and comparison](actions-efficiency.md).

### Bounded Debian bootstrap

Both Dockerfiles bind-mount `renderer/install-debian-packages.sh` only for their
APT phase. The Debian snapshot is pinned to `20261224T235959Z`, separately
from the TeX Live archive date. Update this pin together with the Debian image
digest: an older archive may lack the exact package versions already present
in a newer slim image. Do not silently downgrade essential packages.
The helper keeps the exact configured Debian snapshot, signed Release/package checks,
HTTP bootstrap of CA certificates and subsequent verified HTTPS. No floating
Debian mirror, unverified data or permanent download cache is introduced.

Every request has an explicit 30-second connect/inactivity timeout and three
retries. Each index/download operation also has a 180-second wall-clock
deadline. A transient transport failure gets at most one retry through the
other official snapshot endpoint (`snapshot.debian.org` or
`snapshot-cloudflare.debian.org`), always with the same timestamp and suites.
Index signatures are verified again after changing hosts. Downloads use
`--download-only`; dpkg installation uses `--no-download` and is never retried.
Signature, checksum, certificate and local-state failures stop immediately.
HTTP pipelining is disabled for proxy/CDN compatibility, and unneeded
APT description translations are not fetched. Both index updates use
`--error-on=any`, so a transient index failure cannot produce a successful build
with incomplete package lists. The entire bootstrap and package installation
has a separate 20-minute deadline with a 15-second forced-termination grace;
request timeouts alone would not bound slow responses or retry delays.
The supervising shell waits for the actual APT process even after TERM, so
the force-kill timer still applies to a request ignoring TERM. Exhausted
acquisition attempts and installation failures remain fatal. The small
inventory is collected before sorting,
so a failed `dpkg-query` is not hidden by a successful `sort`.

Build arguments (validated by the helper):

- `DEBIAN_INSTALL_TIMEOUT_SECONDS=1200`, range 1..3600.
- `DEBIAN_ACQUIRE_TIMEOUT_SECONDS=30`, range 1..120.
- `DEBIAN_ACQUIRE_RETRIES=3`, range 0..5 (additional attempts).
- `DEBIAN_ACQUIRE_STAGE_TIMEOUT_SECONDS=180`, range 1..600.

`DEBIAN_INSTALL_PHASE` identifies the active operation, and `DEBIAN_APT_STAGE`
records its wall time and exit status. A timeout may terminate before a stage's
completion record; absence of that record is not success. GNU timeout returns
124 on a normal timeout, or SIGKILL/137 if forced termination is necessary.
These limits concern Debian only, not the VPS mirror sync's three-hour limit.
See the Debian [transport](https://manpages.debian.org/bookworm/apt/apt-transport-http.1.en.html),
[retry configuration](https://manpages.debian.org/bookworm/apt/apt.conf.5.en.html)
and [strict-update](https://manpages.debian.org/bookworm/apt/apt-get.8.en.html) references.

The manual `debian-snapshot-diagnostics` workflow compares HTTP/HTTPS and
curl/APT user agents on native amd64 and arm64 runners. It only downloads
bounded signed metadata, logs status/timing/hash, and makes no package or
registry changes. Response bodies, runner IPs, proxy settings and credentials
are not printed. Success is a diagnostic observation, not a substitute for
signed APT installation and the full renderer validation. A later successful
runner cannot establish whether an earlier, retired runner was rate limited.

The PR168 old-head run stalled at the first HTTP Packages index, before any
TeX installation or image export. VPS HEAD probes returned HTTP 200 for both
transports, but do not establish hosted-runner connectivity or identify the
precise CDN/network fault. The transport workaround and native-driver speedup
still require a completed hosted cold build; the old run is not a benchmark.
Fixture tests use fake APT commands and isolated destinations, but real GNU
timeout, including a TERM-ignoring process. No host APT configuration is changed.
They select `gnutimeout` or a `timeout --version` identifying GNU coreutils;
having a same-named uutils/BusyBox command is not equivalent to testing Debian's
implementation. If neither GNU command exists, the POSIX fixture tests fail
with a dependency error rather than silently treating an untested deadline as
success. Temporary command wrappers, destinations and process groups are
removed on success or failure.

For an optional real Debian-only check, on a disposable machine with Docker:

```sh
docker run --rm --user 0 \
  --mount "type=bind,src=$PWD/renderer/install-debian-packages.sh,dst=/tmp/install-debian-packages.sh,readonly" \
  --env DEBIAN_FRONTEND=noninteractive \
  debian:bookworm-slim@sha256:99c0b25c46d0214d5a2091092e7908907dcaecd6a962cde0ac700acee222b6f3 \
  sh /tmp/install-debian-packages.sh 20261224T235959Z curl
```

This installs only inside the disposable container, requires network access,
and leaves Docker's normal pulled-image storage. Do not prune a production
daemon to clean it up. This check was not run on the VPS.

PR CI does not log in to GHCR or publish images. Daily publishes only Base after
the entire sequence succeeds. No language Runtime is published. Installer
signature/checksum verification in the Base Dockerfile remains mandatory.

Base installation uses `--no-continue`: a failed package must fail the build,
even if the upstream installer considers it inessential. Language installation
also checks required collections and installed-package dependencies directly
from TLPDB, plus `tlmgr check files`, before generating
formats/caches. An incomplete installation is retried once with collection
reinstallation, preserving checksum verification; a second failure stops the
build. The language-install helper participates in Runtime identity and recovery.
Standalone fonts in the language-neutral Base are allowed: unlike the broad
`tlmgr check depends` audit, this does not require every package to belong to an
installed collection. Missing required dependencies still fail the check.
With docfiles disabled, an empty `texmf-dist/doc/man` directory keeps the shipped
`bin/<arch>/man` symlink valid. No documentation payload is downloaded, and the
normal missing-file check remains enabled.

The cold Base build explicitly installs the Perl LWP HTTPS modules used by
`install-tl` and enables its standard persistent downloader. This keeps the
installer's normal, serial package installation order while reusing the HTTPS
connection instead of starting a separate `curl` process for every archive.
The Docker build log emits `TEXLIVE_INSTALL_SECONDS` (including the installer's
format generation) and `TEXLIVE_FONT_CACHE_SECONDS` for the subsequent font cache
step so hosted-run regressions can be compared without exposing the private
download repository. Setting
`TL_DOWNLOAD_PROGRAM` would bypass this LWP path and is intentionally avoided.

Initial diagnostic evidence (2026-09-08): hosted run `34220055487` reached
package 2574/4557 after 20m55s of installation before cancellation. A local
LWP-enabled cold build reached package 3740/4555 after 9m41s before cancellation.
These are incomplete runs on different machines and slightly different generated
profiles, not a controlled speedup measurement or total build times. Compare
completed hosted runs before attributing an improvement to LWP.

The completed LWP-only hosted run `34222463572` took 29m06s for installation
(packages finished at 26m41s), 11s for font cache, 32m48s for the Base build,
4m55s for Base/runtime validation, and 41m25s for the entire job. This is the
baseline for bounded prefetch. It passed the PDF/PNG/SVG tests, vulnerability
scan, SBOM generation, and lease release. GHCR publication was not part of this
PR job. CPU time and peak temporary disk were not sampled in that run.
Subsequent log auditing found missing `collection-texworks`/`texworks` archives
even in this nominally successful baseline. The checked-in mirror profile now
includes that collection. Its `.ARCH` dependency is conditional, as in the
standard installer: Windows-only binaries do not imply a Linux binary exists.
The stricter failure policy above prevents this incomplete Base from recurring.

The completed 16-object prefetch run `34239058615` took 13m21s for installation,
10s for font cache, 16m47s for the Base build, 4m39s for validation, and 25m34s
for the job. Main package-phase download wait was 156.034s, package wall time
664.094s and CPU time 533.160s; peak reserved compressed buffer was 107663828
bytes. All validation, security scan, SBOM and lease release passed. This is
an observed comparison, not a controlled same-snapshot benchmark, and does not
yet measure the subsequent 20-object automatic-refill change.

### Bounded archive prefetch

`TeXLivePrefetch.pm` is mounted only during the Base install RUN. It wraps the
standard installer's resolved `install_packages` list and `download_file`
entry point; it does not edit upstream Perl sources or metadata. The standard
installer continues installing one package at a time. Four persistent LWP
HTTPS workers fetch later archives while the installer verifies and extracts
the current one. Workers verify the exact size and SHA-512 from the already
verified TLPDB; standard `unpack` then checks them again before extraction.
Database, installer, signatures, and unexpected URLs use the original path.

The default compressed lookahead budget is 256MiB, with at most 20 objects
ahead and four concurrent transfers (not twenty simultaneous transfers).
A separate coordinator refills idle workers as downloads finish, including
while the installer is extracting. It pauses below twenty objects whenever the
next archive would exceed the byte budget, and resumes after consumption.
Reservations count incomplete downloads at their full expected size.
Each response is capped while streaming, retries are limited to two, and each
attempt has a 120s deadline. Unknown sizes, objects larger than the budget,
non-HTTPS repositories, and profiles requesting sources/docs use the standard
downloader. Prefetch rejects redirects to keep each request at its fixed
snapshot origin; the standard path remains available for non-prefetched files.
Workers prioritize the currently requested object before scheduling later
ones. Workers and their private temporary directory are removed at the end of
each install phase, including normal failures. Abrupt parent termination closes
the coordinator control socket; it reaps workers on EOF. An active demanded
download can delay EOF handling, bounded by the attempt deadlines. A hard kill
can leave temporary files until the build's temporary filesystem is discarded;
it does not create a persistent cache.

This budget covers prefetched compressed archives, not the installed tree,
the current archive handed to standard unpack, its expanded tar, or Docker
export state. Existing hosted-run disk guards remain required. Nothing is
cached in Actions or permanently on the VPS. Base/runtime validation and
publication policy are unchanged.

Use `--build-arg TEXLIVE_PREFETCH_WORKERS=0` for the LWP-only baseline or a value
from 1 to 8 for comparison. The module also validates `TEXLIVE_PREFETCH_BYTES`
(1..1073741824) and `TEXLIVE_PREFETCH_WINDOW` (1..64) when run directly. The
`TEXLIVE_PREFETCH` log lines report time blocked on prefetched downloads,
verified bytes, peak reserved buffer bytes, package-phase wall time, and summed
process/child CPU seconds. Download waits exclude original-downloader fallbacks;
CPU seconds may exceed wall time because workers overlap. A speed comparison
must use the same snapshot/profile and include complete hosted validation.

Run `python3 -m unittest -v tests/texlive_prefetch_test.py` with Perl LWP HTTPS
modules and OpenSSL installed. Tests use a small local HTTPS server with a
temporary CA certificate; they do not download TeX Live or require root.
They also simulate extraction pauses to check autonomous refill, the twenty
object ceiling, byte-budget pauses below that ceiling and subsequent resumption,
as well as worker/coordinator failures and skipped/backward package requests.

## Failed builds, retries and cache

A cached layer or existing local tag is never evidence of passing validation.
Both Base cold builds and CI Runtime builds disable layer-cache reuse; neither
workflow imports or exports an Actions build cache. Runtime tags include the run
ID and attempt, are removed before use, and are discarded after testing.
Runtime cache policy on end-user servers is unchanged.

Only the language-install helper is copied before the expensive language layer
in a managed Runtime build; renderer sources and their fingerprint ARG follow
it. Host builds can reuse existing language layers on renderer-only changes,
without adding a new cache. Runtime identity still covers all current sources,
the Base ID and selected languages; installer changes invalidate that layer.
CI still cold-builds the Runtime. Language install, format generation and font
caches have separate wall-time log markers; each command's failure remains
fatal. `TEXLIVE_CI_STAGE` also records each required validation stage and its
exit status, including failure, without recording private URLs or arguments.

Daily checks the public registry for the immutable dated Base. A manifest 404
means missing; authentication/network/server failures stop the run. It does not
use GitHub's potentially permission-masked package-list 404 as proof of absence.
An existing Base is pulled by digest and must match the selected snapshot,
installer checksum, profile and Base-kind labels and pass fresh tests with the
current renderer code. A changed dated digest before publication is rejected.

If a previous attempt published Base but failed later, the next attempt verifies
and reuses that Base rather than overwriting it. If no Base was published, the
next attempt cold-builds it. Failed/unvalidated builds are not published as
checkpoints. This deliberately favors correctness over faster failed retries.

Scheduled runs and publishing dispatches with `texlive_date=latest` promote
the Base after validation, dated publication and anonymous digest-qualified
pull/Base tests on both native architectures succeed. After confirming
`latest`, the publisher creates any missing `weekly-YYYY-Www` and
`monthly-YYYY-MM` tags for the current UTC periods. Before writing to GHCR,
the promotion job records each choice in a create-only GitHub annotated tag
reference under `refs/tags/ghcr-period/`. The annotation holds the verified
Base digest and survives a failed workflow run. If a GHCR write commits but
its reply is lost, the next run uses that same digest even if GHCR reports
the period tag missing. Retention protects the recorded digests for the current
periods while their public tags are pending. A reused snapshot is eligible
after fresh validation. Existing fixed tags, including pre-migration Weekly
tags, keep their digests. Historical Weekly recovery depends on the versions
still available in the registry.

## Disk lifecycle and evidence

The CI-only disk helper logs `df` and `docker system df`, requiring at least
12 GiB free before a Base build/pull and 6 GiB before language validation. These
are early safety checks, not a proven upper bound on peak usage. Actual hosted
run results remain required before claiming the disk budget is satisfied.
The Base and one derived Runtime share Docker layers; there is no second
language-neutral Runtime or parallel language-variant build. Intermediate
BuildKit state is discarded between stages, before SBOM generation/publication.
Do not run CI cleanup helpers against production Docker: they require
`GITHUB_ACTIONS=true` and `RUNNER_ENVIRONMENT=github-hosted`.

Validation commands:

```sh
pnpm exec vitest run tests/renderer-ci-validation.test.ts tests/renderer-builder-selection.test.ts tests/runtime-build-layer.test.ts tests/application-update-contract.test.ts tests/tex-environment-contract.test.ts tests/supply-chain-contract.test.ts
```

The command-level failure tests use isolated fake Docker/smoke commands, never
production images. Real rendering still requires the GitHub-hosted image CI.
Run a non-publishing Daily dispatch to exercise registry reuse; run PR image CI
to exercise a cold build. Long image CI is not continuously monitored.

## Disposable local-DB save trials

`renderer-image` dispatch exposes `database_save_batch` (1/16/64, default 64).
Use the same source commit, explicit `texlive_date`, `builder_driver=docker`
and `format_jobs=4` for comparisons. This workflow never publishes. Ordinary
PR/push validation and fresh Daily builds use the validated 64 setting; host
fallback and the Dockerfile default retain standard 1-request saves.
The setting is checked before Docker mutation and batching requires a
disposable GitHub-hosted runner. Daily can publish with validated 64 or rollback
1 only after all existing validation, provenance and immutable-tag gates.
The experimental 16 setting cannot publish or reuse a dated Base for comparison.
Normal Daily reuse with 64 remains digest-qualified and freshly validated,
without rebuilding or overwriting that dated Base.

For example, after the comparison branch is pushed, dispatch a candidate using
its actual ref (replace the placeholders, do not use a moving `latest` date):

```sh
gh workflow run renderer-image.yml --ref <comparison-ref> \
  -f texlive_date=<YYYY-MM-DD> -f builder_driver=docker \
  -f format_jobs=4 -f database_save_batch=64
```

Run or identify the matched standard-1 baseline and, if needed, a 16-request
trial. A missing/deleted snapshot fails; do not switch silently to another date.
Read completed logs for `TEXLIVE_DATABASE_SAVES` plus existing installer,
package, prefetch, Runtime and disk metrics. Every candidate must still pass
Base/basic/en-jp/PDF/PNG/SVG/compatibility/Source validation and both image
analyzers. The matched 1/16/64 trials selected 64 based on save-plus-verify CPU
and installer time, not the whole-job ranking on different runners. To roll
back hosted behavior, dispatch with `database_save_batch=1`; do not turn off
checks or resume a failed install. See [measured comparison and selection](actions-efficiency.md#hosted-1--16--64-comparison-and-selection).

The standard installer remains sequential. The preload defers only local target
DB saves, bounded by the chosen request count, verifies every saved checkpoint,
and flushes before postactions and return. Failed or interrupted CI builds are
not resumed. The source DB and signed installer/archives are not rewritten;
canonical identity, Base provenance and public fallback remain mandatory.

Local regression commands, requiring no TeX download:

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest tests/texlive_prefetch_test.py tests/texlive_package_metrics_test.py tests/texlive_database_batch_test.py
pnpm exec vitest run tests/texlive-database-save-settings.test.ts
```

## Smoke-test output isolation

Renderer and Base smoke fixtures use a temporary Docker-managed output volume,
not a host bind mount whose ownership assumes identical host/container UIDs.
This supports the root caller of Image Manager with rootless Docker as well as
rootful GitHub-hosted CI. A restricted initialization container owns only that
new output volume; actual rendering runs as UID/GID 10000 with the existing
read-only filesystem, network, capability, seccomp, and resource restrictions.
Results are copied back for PDF/PNG/SVG validation and failure diagnostics.
The temporary containers and output volume are removed on success and failure;
failure to remove them fails the smoke test rather than reporting success.
Base fixtures also copy input to their temporary workspace, so Docker does not
need access to a caller's private checkout directory.

If a newly reviewed advisory names a deleted Base with no archive record, the
publisher logs the advisory ID and digest. When the original OCI metadata is
available, commit `deploy/advisories/manifests/<digest-without-sha256-prefix>.json`
with a JSON array of the original manifest text. For an index, include its
original text first, followed by both original platform manifest texts. CI
checks the exact bytes against the advisory digest and index descriptors before
signing the platform identities. Use the advisory workflow's
`renew_previous=true` dispatch to renew the last verified catalog while
resolving an unbindable new entry.
