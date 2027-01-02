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
affect the run. **Re-run failed jobs** keeps the finished plan. If the
assignment was claimed and its registry tag is absent, start a new run on
current `main` instead. A re-run that reuses a verified published Base works
with any `main` commit.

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

Both mandatory Trivy scans cover Debian packages only. The daily review
adds optional TeX Live evidence. Application dependencies such as JAR
files remain outside the scan. A report without findings cannot establish
that TeX Live is unaffected.

### Opt-in published review

On a disposable hosted runner, append `--daily-review` after the output
path in `node deploy/ci/scan-base-vulnerabilities.mjs published "$report"`.
The scan workflow enables this only for scheduled and manually dispatched
runs on `refs/heads/main` in `n624-dev/latex-renderer`. Pull requests,
forks and other refs keep the ordinary published scan.
The option adds `debianReview`,
`priorityReview`, `cveSelection`, `texReview`, `libraryReview` and `ctanReview` to the JSON. The scanner reads the full exception
file once. Trivy receives the active subset and the review receives
the full policy, both evaluated at the same time. The daily summary shows
optional coverage gaps. Trivy still determines the `findings` output and
missing mandatory scans still fail the job.

The command shares one anonymous `publicationPinReaders()` batch across
retained indexes under the limits below. It uses no environment credentials
for pins and has no fallback reader. Legacy indexes lack annotations.
The review reads the rolling CVEProject delta log once after KEV and
merges recent IDs with full scan and tracker evidence before ranking.
After the first verified inventory it collects the signed TeX Live
snapshot and shares one budget of 12 CVE record requests across all
sources and platforms. By default the command saves no review state.
It never sends notices.

`cveSelection.delta.status` distinguishes `partial`, `missing`, `stale`,
`invalid`, `overflow` (batch or event limit) and `rate-limited`.
On partial discovery, `observed` counts leads supplied for ranking and
`deferred` counts any held back by the reader. The report omits raw
feed fields. Feed failures leave discovery missing and keep independent
scan and tracker leads eligible. A rate limit on the shared raw host
stops subsequent KEV, delta or record reads for this run, even with
unknown `retryAfterMs`. See `texReview.cves.rateLimited` when record
lookups were deferred for that reason. A record failure never changes
the discovery status or the required Trivy result.

For a combined scan, pass these fourth-argument options to `scanPublished`.

```js
{
  collect: collectDebianTracker,
  dailyReview: { exceptions: fullPolicy, collect: collectCisaKev },
  texReview: {
    read: readPublicationEvidence,
    collect: collectTexUpstream,
    cves: { ids: discoveryIds, discovery: "partial", collect: collectCveRecords },
  },
}
```

Collectors default to the functions shown. To include rolling observations
in this programmatic example, supply `dailyReview.delta: collectCveDeltaLog`.
For offline command tests inject `delta` alongside the other collectors in
`scanPublishedCommand`. Supply each trusted `previous`
beside its collector. Omit `texReview` without a trusted reader or omit
`cves` to skip engine CVE lookups while retaining package comparisons.

With both `dailyReview` and `texReview.cves`, the scanner merges public
CVE IDs from all Trivy findings, the caller's discovery list and installed
Debian tracker groups. It uses the same KEV lookup and priority order as
the report before applying either size limit. Ties retain input order,
with discovery ahead of tracker-only history. An exclusion alone adds
no candidate. Other evidence for the same ID remains eligible.

`cveSelection` counts invalid discovery inputs, distinct IDs selected
(up to 1,000) and additional distinct IDs deferred before collection.
`texReview.cves.counts.deferred` counts separate deferrals inside that
batch. Pass an empty list and `discovery: "missing"` when only scan leads
are available. A successful lookup never fills a discovery gap.
With the optional queue below, selection passes all distinct leads to
the queue before applying its own capacity and daily request limits.
Each feed runs at most once per scan. The existing per-review limits
apply independently. The daily workflow uses rolling discovery and the
notice decision below. It does not persist the offline CVE queue.

The `collectCisaKev(previous?)` adapter in `deploy/ci/cisa-kev.mjs`
reads the fixed CISA KEV file
from `cisagov/kev-data` with one unauthenticated GET, a 15-second deadline
and an 8 MiB limit. Node 26 loads the shared HTTPS and retry helpers directly.

Pass the last successful result from trusted storage, including its ETag,
to enable conditional reads. A 304 updates `checkedAt` and preserves
`dateReleased`. Report both times. Keep missing and invalid coverage visible
even if an older catalog exists. On rate limits defer until at least
`retryAfterMs` has elapsed, or the next scheduled scan if no delay is given.
Keep cache storage separate from the small scan report.

For an `ok` result, join on exact CVE identifiers to prioritize investigation.
Neither a match nor an absence establishes impact. Require signed evidence
for affected versions and fix approval. Keep the Debian scan independent.

### Daily summary and notice decision

With a published review enabled, `recordScan` keeps detailed evidence in
JSON. The step summary uses fixed labels and counts. It separates required
Debian Trivy findings, including unresolved findings and actual exclusions,
from optional tracker, KEV and TeX Live evidence. Investigation leads and
revision differences do not establish impact or a fix. Missing coverage
remains visible. An unscanned image still fails the scan.

With `dailyReview`, pass a trusted prior checkpoint as
`dailyReview.previousNotice`. Read `result.notice.notify` and the change
counts from the result. Serialize the non-enumerable `result.noticeState`
separately after each accepted run, including clean runs. Absent or invalid
state starts a fresh comparison.
The pure helper `decideDailyNotice(scan, { previous, now })` in
`deploy/ci/daily-notice.mjs` takes the in-memory scan and a millisecond
clock. The JSON report cannot reconstruct the full comparison.

The report retains every native manifest. Before display limits, the
helper groups Trivy findings by issue, binary, installed version, severity,
status and fix. It tracks the affected architectures for each finding in
the corresponding checkpoint entry. A shared finding counts once. Adding
an affected architecture triggers review. Retiring one clears its entry
so a recurrence can trigger review. Checkpoints without architecture data
start a fresh comparison.

KEV and tracker evidence use the relevant package and architecture.
TeX comparisons include the installed and upstream revisions or the
engine binary, installed versions and CVE evidence. Adding, replacing or
retiring equivalent images on one architecture stays quiet. Manifest
digests, unrelated package changes, tags, collection times and ordering
do not enter these identities. The summary counts all incomplete images.
The decision compares gaps by architecture and missing evidence so
duplicate images alone do not multiply warnings.
New or changed observations, increased coverage gaps and newly affected
coverage scopes trigger review. Coverage counts measure changed indicators,
which may overlap. Exception reviews trigger once within seven days of
expiry and again at expiry. Unchanged repeats stay quiet. Removing a
finding clears its identity so recurrence triggers another review. Above
65,536 identities in a category, one digest covers the sorted set and any
change to that set triggers review, including removals.

The decision is advisory. If comparison fails, the result requests review
without a replacement checkpoint. The existing `findings` output still
controls the fixed `Review Base findings` step. For successful
`renderer-image-scan` runs the notifier also accepts a successful
`Review Base daily evidence` step. Either signal requests one issue line,
subject to the repeat check below.
When both succeed, the line distinguishes findings from optional evidence
for investigation. Other workflows retain the findings signal alone.
Failed runs keep their separate failure message.

#### Daily scan metadata

Trusted runs compare against an empty baseline. They use no saved
checkpoint. A successful `Review Base daily evidence` step signals a
review request, including optional evidence gaps. It can succeed alongside
`Review Base findings`. Missing or invalid comparison state requests
review without an identity. Mandatory failures still fail the job and
the JSON report retains its 30-day upload policy.

Every completed daily scan with valid state, including a clean scan,
emits `notice_sha256` and runs a step named `Base notice v1 <digest>`.
The digest is exactly 64 lowercase hexadecimal characters. Version 1
hashes compact UTF-8 JSON with SHA-256. The tuple contains the schema,
gap entries sorted by key, findings, aligned architecture lists,
investigations, exceptions and coverage, in that order. The checkpoint
validator checks the bounds and ordering before hashing. Only the digest
enters the step name. Shell commands never interpolate evidence.

For a successful scan with a review request, the notifier checks all
jobs pages for that attempt. Exactly one successful `Base notice ` marker
with the v1 format adds this acknowledgment to the delivered bot line
in the initial issue body or a comment.

```text
<!-- base-notice-v1 run=<run-id> attempt=<attempt> sha256=<digest> -->
```

The run ID and attempt are positive decimal integers of at most 20 digits.
Missing, malformed or multiple successful markers leave the acknowledgment
off and still deliver the review. An identity alone triggers no delivery.
GitHub supports
[step outputs in step names](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#context-availability),
but the [runner expands names on a best-effort basis](https://github.com/actions/runner/blob/main/src/Runner.Worker/StepsRunner.cs).
If the [attempt jobs API](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt)
does not return the complete name, the review still goes through.

#### Repeat delivery check

Only a successful first attempt of the trusted scan can skip a repeat.
The notifier uses its existing Actions and Issues permissions. It needs
no checkout, logs, artifacts or cache.

1. Read up to 100 recent runs of the exact workflow, including pull
   requests to check consecutive run numbers. The current run must be
   first. Skip pull requests and dispatches on other branches. Require
   ordered, non-overlapping successful main scans back to the delivery.
   Check for older runs retried during the interval. The page must reach
   run one or extend 31 days before the delivery's scan to cover the
   30-day rerun window.
2. Check the current and up to seven preceding eligible attempts.
   Each must have one successful `published` job with the matching run ID
   and first attempt, a successful mandatory scan, identical conclusions
   for both fixed review steps and one exact successful digest marker.
   A clean interval, a different state, failure, cancellation, rerun or
   ambiguous history breaks the chain. A sequence A, clean, A therefore
   delivers A again.
3. Require an exact acknowledgment on the same open bot-owned issue.
   Check the original body after the fixed header and the last page of
   up to 100 comments. Require the Actions bot's account ID, type and
   login, matching creation and update timestamps, and the complete
   generated line including status, run, attempt, link and digest. Delivery
   must fall between that scan's completion and the next scan's creation.
   Recheck the run list and issue before skipping delivery.

The optional check starts only in the first 150 seconds of the five-minute
job. It makes at most 13 reads with four seconds per request and a shared
25-second timeout plus two seconds for termination. Missing evidence,
changes during lookup, or any lookup error retain normal delivery.
This can send another reminder when an acknowledgment ages out of the
window or issue activity changes the original update timestamp. A closed
issue receives the usual comment and reopens.

#### Local notice checkpoints

Published `--daily-review` scans also append `review=true` or
`review=false` to `GITHUB_OUTPUT`. Unchanged findings can give `findings=true`
and `review=false`. New coverage gaps can give the reverse. Without a
checkpoint each run compares against an empty baseline.

To prepare a candidate on a disposable hosted runner, use a fresh private
directory with no concurrent writers. For example, on the first run use

```sh
mkdir -m 700 "$RUNNER_TEMP/base-notice"
node deploy/ci/scan-base-vulnerabilities.mjs published \
  "$RUNNER_TEMP/base-scan.json" --daily-review --notice-checkpoint
```

For later runs, stage only a trusted, accepted checkpoint as
`base-notice/previous.json` before the command. Preserve the compact UTF-8
JSON produced by the scanner. Validation checks the schema, gap counters,
sorted digest sets and architecture lists within 16 MiB. It cannot
authenticate the source. Missing, linked, malformed or oversized inputs
give a fresh comparison. Keep the report directly under the canonical
`RUNNER_TEMP` path and the runner's output and summary files separate.
Unsafe directories, linked reports and occupied destinations stop the
command. The scanner never replaces the prior file.

After the mandatory scans, database checks and report writes succeed,
the command creates `base-notice/next.json` exclusively with mode 0600.
It contains only schema metadata, hashes, architecture labels and gap
counts. An unavailable comparison requests review and produces no file.
Discard candidates from failed or cancelled runs.

Preparing a file does not confirm delivery. When `review=true`, accept
the candidate only after the notifier confirms delivery. On failed or
uncertain delivery retain the last accepted checkpoint so the next scan
can retry. When `review=false`, accept successful runs including clean
ones so a resolved finding can trigger review if it returns. No workflow
currently transfers these files or acknowledges delivery.

### Daily priority and exception review

Call `reviewDailyPriorities(scan, { collect: collectCisaKev, previous, exceptions, now })`
from `deploy/ci/daily-priority-review.mjs` with the result of `scanPublished`.
Supply the full parsed `deploy/security/renderer-base.trivyignore.yaml`,
including expired reviews. The previous trusted KEV projection and clock
in milliseconds are optional. The helper calls the collector once.
The daily scan uses its priorities and exception evidence for notices.
Trivy outcomes and publication gates remain independent.

Exact KEV matches come first. Each row's `kev` contains the catalog dates,
`false` for no match or `null` for unknown coverage. A failed lookup never
falls back to an old catalog. Within each KEV group, rank Trivy findings
by Critical, High, Medium, Low and Unknown before considering fixability.
At equal severity, fixable findings come first. Duplicates retain the
highest severity. Only a fixed version reported consistently by Trivy
qualifies as `fixable`. Missing or conflicting fixes remain `unresolved`.
Debian-only issues follow Trivy findings in their KEV group and remain
`investigation-only`, even when the tracker lists a fix. Join both sources
on package set, binary, installed
version and issue ID. Use `packageSets` for the distinct native manifests.

`exclusions` contains only actual Trivy exclusions. Its `reviews` indexes
point into `policy` by exact ID and statement. The scan's 90-day maximum
applies. Reviews expire at midnight UTC on the deadline. Missing,
ambiguous or expired matches require review. Exclusions never remove
findings or tracker evidence from priorities.

Check `coverage` for incomplete scans, missing feeds, identity gaps and
invalid exceptions. Refer to the original scan for unscanned images.
Totals cover all distinct rows before the first 500 are selected.
`omitted` counts the rest. A `limit` result means the review exceeded
250,000 rows, 500,000 tracker joins, 1,024 reviews, 4,096 exclusions
or 2 MiB of compact JSON. Keep external fields out of workflow commands.

### Optional daily Debian evidence

Call `scanPublished(work, registry, scan, { debianReview: true })` from
`deploy/ci/scan-base-vulnerabilities.mjs` to include `result.debianReview`
in the JSON written by `recordScan`. The CLI includes this review with
`--daily-review`. Trivy alone supplies findings, exclusions and scan failure
decisions. Check `notScanned` independently even when the review says
`ok`. A root can yield Debian evidence even if Trivy failed on it.

The review passes the bytes already read for the package hash from
`usr/lib/os-release` and `var/lib/dpkg/status` to `debianInventory` once
per distinct set. After Trivy, it calls `collectDebianTracker` once for
all distinct source and release pairs, skipping an empty request. The
options also accept a trusted `previous` projection and an injected
`collect(requested, previous)` with the same contract. The adapter parses up to
128 MiB in memory with a 90-second network deadline. Save only the selected
result in trusted storage. A changed set of source and release pairs requires
a full read. A 304 advances `checkedAt` and preserves `fetchedAt` and the
optional HTTP `lastModified`. An absent modification time means the upstream
age is unknown. Report partial coverage when packages or releases are missing
or statuses are unknown. Keep literal tracker values including `0` for review.
No status or version comparison here establishes a fix or changes Trivy results.

For `ok` and `partial`, join `packageSets[].packages` to the Trivy group
by package hash. Each installed binary carries both versions, coverage
and a zero-based `trackerGroup` into the shared `tracker.groups`, or
`null` when no unique group exists. A null tracker means no request.
Match `libraries` to installed rows by source, release and binary.
Unmatched rows remain in `installed`. The review calls
`reviewDebianLibraries` for each native platform and stores the common
mapping once. Apply it only to `identified` platforms. Missing native
identity yields `unavailable` for that platform. Neither the index nor
the package hash substitutes for a manifest digest.

Missing or invalid inventory, incomplete tracker coverage and unavailable
platforms yield `partial`. The inventory reader rejects inputs over 64 KiB
for os-release or 16 MiB for status. Above 100,000 installed rows, 4,096
platforms or 32 MiB of compact review JSON, only `status: "limit"` is
returned for the review. An unexpected review failure yields
`status: "unavailable"`. Keep feed data out of workflow commands and summaries.

The table covers exact Debian source and binary pairs for the tools in
`renderer/Dockerfile.base` and selected runtime libraries. Poppler data has
its own source. Check new pairs against installed dpkg records on both
platforms before extending the table. Fixtures illustrate possible pairs
without asserting installation. Each source and release keeps its binaries
and tracker issues together. Null issues mean no usable group, while an
empty list means the tracker returned no entries. Review partial coverage
and unmapped packages separately. TeX Live may bundle independent copies.
Debian versions supply neither their versions nor OSV or GitHub coordinates.

### CTAN announcement leads

Published `--daily-review` calls `collectCtanAnnouncements()` once across
all retained images, even when neither architecture has a verified TeX
inventory. Ordinary scans skip it. The JSON field `ctanReview` contains
`status`, `coverage` and at most 64 sorted leads with `id`, `updated` and
`reference`. The summary shows only status, count and the rolling coverage
limitation. Inject `dailyReview.ctan` in offline scanner fixtures.

[CTAN](https://ctan.org/ctan-ann) advertises recent
announcements in Atom. Its [published implementation](https://build.ctan.org/jacoco/org.ctan.site.resources.postings/Atom10Resource.java.html)
shows a default window of 64, an entry link containing the posting ID and
an entry update time. The feed UUID and generation time change on retrieval.
No live response was checked. Direct access with the trailing slash, the Atom
namespace, flat XML, UTC timestamps and the accepted message ID characters
remain deployment assumptions. Check them if collection fails.

One anonymous, pinned GET to `https://ctan.org/ctan-ann/atom/` permits
10 seconds and 512 KiB of uncompressed Atom XML. No redirects, retries or
linked resources are followed. Isolated system Python uses Expat with DTDs,
entity declarations and external resolution disabled. It accepts at most
1,024 elements, three levels and 64 entries within a three-second timeout.
Only the posting ID, normalized date and rebuilt CTAN reference survive.
Literal `@` and `%40` identify the same posting. Equal rows collapse in ID
order. Conflicting dates, empty feeds and malformed entries invalidate the
whole snapshot (`invalid`). Retrieval failures report `unavailable`.

A newest posting older than seven days marks retained leads `stale`. This
local threshold can also reflect a quiet period. Even `ok` always reports
`coverage: "incomplete"` because the window can miss announcements. Review
references manually. Never use posting prose or IDs to assign packages,
infer impact or confirm fixes.

Only `stale`, `invalid` and `unavailable` add a CTAN coverage key, one per
status across all architectures. The same gap stays quiet against an
unchanged checkpoint. Recovery clears the key so recurrence is visible.
Posting changes, counts, clocks and the rolling window contribute nothing
to the notice fingerprint. CTAN cannot change Trivy findings, receipt
verification or mandatory scan failures.

### Public TeX Live retrieval

Published `--daily-review` calls `collectTexUpstream()` in
`deploy/ci/collect-tex-upstream.mjs` once after the first verified inventory.
Only an `ok` result supplies `upstream[receipt.architecture]` for comparison.
Both platforms share the same verified package list.

The reader follows the public archive layout in
`deploy/scripts/resolve-texlive-snapshot.sh`. It probes the checksum at
`https://texlive.info/tlnet-archive/YYYY/MM/DD/tlnet/tlpkg/` starting
today in UTC. Only HTTP 404 or 410 on that probe permits an earlier date.
It fetches the detached signature and uncompressed database from that
same directory and the public key from
`https://keys.openpgp.org/vks/v1/by-fingerprint/<pin>` as in the Base build.
Every anonymous GET uses pinned public HTTPS with TLS hostname checks.
Redirects, encoded bodies, mirrors and environment overrides are excluded.
The limits below apply during transfer and again before verification.

The budget allows 14 dates and 17 GETs at most. Each GET has ten seconds
except the database, which has 60 seconds. All requests share 90 seconds
of a two-minute budget. A missing companion file or transport failure
returns `unavailable`. A rate limit returns `rate-limited` with
`retryAfterMs` when known. Malformed responses and verification failures
return `invalid`. None permits fallback to an earlier snapshot.

Keep `archiveDate` (UTC directory), `signedAt` (verified checksum signature),
`fetchedAt` (download completion) and `checkedAt` (check completion)
separate. Archive years 2026 and 2027 are allowed. The verified release
must always be 2026 until annual migration. A future signature is invalid.
A signature older than 72 hours or an archive outside the latest three UTC
dates returns `stale` with verified provenance and no package list. A fresh
signature does not establish when the database contents last changed.

### Offline TeX comparison

Use `verifyTexUpstream` in `deploy/ci/verify-tex-upstream.mjs` for the database
from one TeX Live snapshot. Set `architecture` from the native receipt and
`expectedRelease` from the independently selected release year as a number.
Supply these original bytes.

| Input | Origin | Maximum |
| --- | --- | --- |
| `publicKey` | Out-of-band TeX Live public key, armored or binary | 1 MiB |
| `signature` | `tlpkg/texlive.tlpdb.sha512.asc` | 64 KiB |
| `checksum` | `tlpkg/texlive.tlpdb.sha512` | 1 KiB |
| `database` | Uncompressed `tlpkg/texlive.tlpdb` | 64 MiB |

The trust pin comes from `TEXLIVE_SIGNING_FINGERPRINT` in
`renderer/Dockerfile.base`. Review key changes out of band as for the
[CI mirror](texlive-ci-mirror.md#install-without-deploying-data).
GnuPG imports one primary key into a disposable home. Both its fingerprint
and the primary fingerprint of the single valid detached signature must
match the pin. Require a binary document signature (class `00`) over the
exact checksum bytes, including any line ending. ASCII armor is allowed.
Each command has a ten-second limit and 64 KiB output limit.
No key refresh or network access is needed.

The signed checksum must name exactly `texlive.tlpdb`. The SHA-512 covers
the uncompressed bytes, including line endings. Only the `depend release/YYYY`
entry of `00texlive.config` establishes the release. Keep the returned
`databaseSha512`, `release`, `primaryFingerprint` and `signerFingerprint` with
the comparison for review. The database spans platforms. The architecture
comes from the caller and package names retain their full platform suffixes.
The signature alone establishes neither a snapshot date nor freshness.
Verification errors discard the whole source. Record the failure and pass
`null` to the comparator.

In Linux CI, `tests/verify-tex-upstream.test.ts` uses disposable keys to
sign checksums of `tests/fixtures/texlive/texlive.tlpdb` and malformed
variants. This synthetic fixture includes both platforms. Only the test
substitutes the Dockerfile read. It also checks rejection under the
repository pin.

Call `compareTexUpstream(receipt, inventory, upstream)` in
`deploy/ci/tex-upstream.mjs` after checking the inventory file digest.
It revalidates the native identity and inventory and carries the architecture,
image ID and platform manifest digest into the result. Supply already verified
metadata for that architecture in the shape defined by `VerifiedTexMetadata`,
or pass `null` for an unavailable source. A different architecture is an error.

The mapping table uses the resolved targets and banner spellings from
`base-tex-inventory.mjs`. The current command pairs and package families
come from `tests/base-tex-inventory.test.ts`. The legacy LuaTeX and e-pTeX
cases and separate binary-named packages are compatibility cases covered by
offline fixtures. These fixtures do not establish ownership on a released Base.
For each new combination, check both native inventories against the resolved
path, first banner line and installed TeX Live database's platform-specific
`binfiles` entry. Record the snapshot and evidence in review and add a fixture.

| Command | Resolved binary | Allowed package stems | Product |
| --- | --- | --- | --- |
| lualatex | luahbtex | luatex, luahbtex | LuaHBTeX |
| lualatex | luatex | luatex | LuaTeX |
| pdflatex | pdftex | pdftex | pdfTeX |
| xelatex | xetex | xetex | XeTeX |
| uplatex, platex | euptex | uptex, euptex | e-upTeX |
| platex | eptex | ptex, eptex | e-pTeX |

Require exactly one owner with the full suffix `.x86_64-linux` or
`.aarch64-linux` for the selected platform. Keep missing targets, missing
owners, competing owners and unmapped combinations separate. Each command
keeps its own full version. Missing banners, unknown formats and conflicting
versions for a shared binary remain visible. Compare its package once.

Compare every installed package by exact name and decimal revision, including
packages outside the table. A null installed list, unavailable source, absent
row, duplicate rows and unknown revisions remain distinguishable. A newer
upstream revision is an update lead only. Omit `fixes` for missing evidence
or supply an empty list for an unconfirmed change. Each explicit statement
requires an issue ID, a reference and the exact listed upstream revision.
It describes that package revision alone. Never extrapolate to other
revisions, engines or Base impact from a product name, CVE range or update.

The daily collector joins `reviewedTexFixes()` in `deploy/ci/tex-upstream.mjs`
after signature, release and freshness checks. The signature authenticates
the database. Repository review establishes the separate fix statements.
The list is empty until a public upstream reference explicitly identifies
the issue, exact TeX Live package (including any platform suffix) and
decimal revision containing the fix. Add one `{ name, revision, issue, reference }`
row per statement with a public issue ID (up to 64 characters) and a
canonical public HTTPS URL (up to 256 characters). Review the source and
add an offline fixture. The scanner never fetches these links. Release
prose, CTAN leads and version ranges alone cannot support an entry.

Each platform's `comparison.fixEvidence.counts` counts packages with
`explicit` evidence, `unconfirmed` evidence (listed package without a valid
exact match) or `missing` evidence (no reviewed input or no unique upstream
package). `statements` counts distinct explicit statements and `samples`
keeps up to four with both revisions, issue and reference. The summary
shows only package counts. Before either sample limit, notices compare the
full set of issue and reference pairs by architecture, package and both
revisions. Reordering, duplicates and equivalent images stay quiet.
Missing or unconfirmed statements alone do not trigger notices.

PDF, image and font libraries still need independent identification,
including bundled copies. Review Debian package evidence separately and
confirm library origin, linkage and version before matching advisories.

### CVE candidate review and discovery

For daily engine review, add `cves: { ids, discovery, previous, collect }`
to the `texReview` options of `scanPublished` or the options of
`reviewPublishedTex`. Omit `cves` to leave the report unchanged.
Supply prioritized public CVE IDs and mark discovery `complete` only
for a continuous baseline and all intervening deltas. Use `partial`
for known gaps. Omitted discovery defaults to `missing`, even when
every selected record was retrieved.

The first verified inventory triggers one shared `collectCveRecords`
batch for both architectures. The trusted cache `previous` and injected
`collect` are optional. No verified inventory gives `not-requested`.
An empty selection gives `empty` and makes no request. Collection failure
gives `unavailable`. Neither failure nor missing TeX Live revisions
prevents the other review. The shared `cves` summary counts distinct
record outcomes, including deferred, missing, invalid and rejected IDs.
It keeps the first 12 outcomes in priority order, the invalid input count
and the longest reported retry delay in milliseconds.

Each verified platform uses its full comparison before summarization.
Its `cves` counts distinguish unresolved commands, unmatched products,
ambiguous evidence, unknown engine versions and product-only matches.
`unknownStatuses` counts findings with an exact CNA row marked unknown.
Samples retain up to four findings with four exact version indexes each
and four unmatched product references per native manifest. The report
omits raw records. If adding CVEs would exceed the 1 MiB review limit,
the CVE section falls back to `limit`. These observations establish
neither impact nor fixes. Continuous discovery and persistence remain pending.

The standalone `collectCveRecords(ids, previous)` in `deploy/ci/cvelist-v5.mjs`
reads individual CVEProject cvelistV5 records. Supply up to 1,000 candidate
IDs in priority order. It attempts the first 12 distinct valid IDs once each
(5 seconds and 512 KiB per GET). Persist the last validated `ok` or `rejected`
row per ID in a trusted map for conditional reads. A 304 preserves the fetch
time and source dates. Retain the prior row separately on failures and flag
older revisions or conflicting evidence at the same update time for review.
Only CNA product and version evidence is projected for A3. Review other
containers and upstream information separately. Rejection can supersede a
prior lead. Neither rejection nor a range boundary proves a fix.

For offline review, pass one `compareTexUpstream` result and one
`collectCveRecords` batch to `matchTexEngineCves(comparison, batch)` in
`deploy/ci/tex-engine-cves.mjs`. Each mapped binary keeps its command
aliases under the native manifest digest. CNA products must exactly match
the Product or Resolved binary spelling above. Check vendor, package and
platform restrictions manually. Review unresolved commands, unmatched
products and the original batch (including failures and rejections) separately.

Findings point into the batch by CVE ID and zero-based CNA product and
version indexes. `explicit` means a known alias has the same full version
as a standalone CNA row, even when its status is unknown or unaffected.
Conflicting versions or exact statuses are ambiguous. Missing versions stay
unknown. Ranges, changes and defaults remain available for review without
ordering versions. Neither the matching results nor package revision changes
establish impact or remediation.

### Recent CVEProject leads

`collectCveDeltaLog({ tracked, now })` in `deploy/ci/cve-delta-log.mjs`
makes one anonymous pinned HTTPS GET to the fixed CVEProject cvelistV5
`main/cves/deltaLog.json` raw path (15 seconds, 8 MiB). It ignores supplied
links, follows no redirects and makes no record requests or retries.

The assumed wire format is a nonempty array of up to 4,096 batches.
Each has an ISO timestamp `fetchTime`, arrays `new` (or `added`) and
`updated`, and optionally `rejected`. Numeric `numberOfChanges` must
equal their combined length before deduplication. An optional `error`
array must be empty. Each entry needs a public `cveId` and ISO
`dateUpdated` no later than its fetch. Times require zones and compare
at millisecond precision. Future fetches, malformed entries anywhere
and conflicting kinds for one recent ID and revision invalidate the log.
More than 16,384 entries or too many batches returns `limit`.

The window covers fetches in the last 24 hours relative to `now` (UTC
milliseconds, default current time). Older batches count toward `expired`
by entry. A wholly old log returns `stale`. A fresh empty batch still
gives only `partial` discovery. For each ID the newest recent revision
wins regardless of batch order. `duplicates` counts extra occurrences.
Supply up to 8,192 distinct tracked IDs as strings or as
`{ id, dateUpdated }` with a validated retained record revision.
Equal or older revisions count toward `alreadySeen`. Remaining tracked
changes come first, then other additions and updates, then other
rejections, newest revision first within each group. By default the first
12 become `leads`. `deferred` counts remaining IDs without saving them.
The published review passes `forSelection: true` to rank all bounded
leads together before applying the 1,000-ID cutoff. This lets a late
KEV match take priority over earlier observations.

A rate limit returns `deferred` with `retryAfterMs` (null if unknown).
Respect the delay before further requests. Retrieval failures return
`missing`, malformed or oversized responses return `invalid`. All failures
yield no leads and missing discovery. These assumptions have only synthetic
fixture coverage. Check the upstream schema when investigating daily gaps.

Queue mode skips the rolling feed and retains urgent and FIFO priorities.
Queue seed IDs alone cannot refresh retained records. Never use this
rolling log as a baseline, verified interval, or reason to advance a
checkpoint. Fetch times cannot establish continuity. Confirm record
state, product relevance and impact separately, including for rejections.

### Offline CVE queue

Opt in with `texReview.cves.queue`. Keep supplying `ids` for individual
leads. The queue uses its own prior records and derives discovery coverage
from the supplied baseline and deltas. It ignores the standalone
`previous` cache and `discovery` label. Queue endpoints use UTC epoch
milliseconds. A trusted caller supplies the following inputs.

- On the first run, pass `baseline: { through, ids }` for a reviewed starting
  point. On subsequent runs, pass the last validated checkpoint as `prior`.
- Set `target` to the end of the expected discovery interval. Supply
  `deltas` in order, each with `from`, `through`, and disjoint arrays of
  public CVE IDs named `added`, `updated` and `rejected`. Include empty
  arrays and intervals with no changes.
- Each interval must start at the preceding endpoint and advance time.
  Missing baseline coverage stays `missing`. Gaps, invalid intervals
  and an absent or mismatched target prevent a complete discovery claim.
  Replay from the last accepted `through` after a gap or rejected interval.

Baseline and delta arrays accept plain IDs or `{ id, dateUpdated }`.
Use the CVE source timestamp in ISO 8601 format when available. It must
be valid and no later than the interval endpoint. The queue saves the
required revision with pending work. Later updates cannot lower it.
An unversioned update following a pending dated update requires evidence
newer than that pending revision.

When a baseline arrives after scan leads, cached records need refresh
unless their source revisions already cover the dated baseline entries.
For a dated delta, a validated identical record, including a 304, can
complete the refresh if its source revision covers the event and its
publication or rejection status matches. A newer check time alone cannot
clear stale evidence. Conflicting records at the same source revision
stay pending. Without a source timestamp, a cached record requires a
strictly newer revision to clear a refresh.

After inventory verification, one batch across architectures checks up
to 12 pending IDs. KEV, Critical and High leads have priority. The first
waiting ID always gets a slot. Failed work moves to the back. Successful
records remain available to match against new inventories without another
request. An update or rejection queues a refresh. A prior match stays
visible while the refresh is pending.
Check `pendingRefresh` before interpreting cached matches. Rate limiting
pauses the batch until `retryAt`, with a one-day fallback for an absent delay.

Read `texReview.cves.queue` for the cursor, gaps, overflow, oldest pending
time, pending and retained counts and up to 12 lookup outcomes. The CVE
summary counts in queue mode describe retained evidence. Continuous
discovery can coexist with pending lookups and partial review coverage.

Read `scan.queueState` directly and serialize that value separately.
It is non-enumerable and excluded from the public scan JSON. Standalone
`reviewPublishedTex` exposes the same property. The offline helper
`runCveQueue(input, { ids, urgent, now, collect })` in
`deploy/ci/cve-queue.mjs` returns `{ state, summary }` and uses only
the injected collector. Keep the old checkpoint if state is null or
absent. Invalid prior state stops collection. Store a valid checkpoint
atomically with its pending work. The limits are 8,192 distinct IDs,
7 MiB of projected records and 8 MiB of compact state. Overflow requires
backfill or storage planning. The queue never evicts reviewed records
to make room. The queue has no active storage or verified interval transport.

### Offline selection of changed CVE records

After seeding the queue from a reviewed baseline, call
`selectTexCveDelta(prior, batch, target)` in `deploy/ci/tex-cve-discovery.mjs`
once per interval with the last validated queue state and independently
expected endpoint. The local adapter supplies `{ from, through, complete,
count, changes }` with UTC millisecond endpoints, an independently checked
record count and one `{ id, kind, record }` per changed ID. Use `added`,
`updated` or `rejected` and the decoded CVEProject record. This internal
contract assumes no release archive layout. Only the caller can attest
that all changes were decoded, including for an empty interval.

On `ok`, pass `input` to `runCveQueue`. Exact reviewed CNA product or binary
spellings introduce new leads. Pending and retained IDs follow changes even
after renaming or rejection. Other TeX-like words in product, vendor or
package names yield `unmapped` references by ID, source revision and
zero-based CNA product index for human review. This heuristic can miss
products or include unrelated ones. It consumes no lookup slots by itself.
Keep those references with the checkpoint before advancing. Neither
selection nor continuous intervals establish catalog coverage, impact or fixes.

During catch-up, a validated live record can have a source revision strictly
after the interval endpoint. Validate the historical change and retain any
review references, but omit its obsolete queue event. Existing pending work
keeps its requirements. Once the interval reaches the cached revision,
matching evidence follows the usual dated refresh rules. A later fetch time
alone never justifies skipping an event.

An incomplete interval, duplicate ID, invalid record (even unrelated),
conflicting or otherwise older tracked revision, or exceeded limit yields no queue
input. Keep the checkpoint and backfill. Limits per interval are 4,096
changes, 512 KiB per compact JSON record, 16 MiB total records and 1,024
review references. Bound decoding separately. Source revisions may predate
the interval but cannot exceed its endpoint. Fetching, archive verification,
storage and scheduling remain separate.

Report the last continuous discovery time, gaps, invalid input count,
unmapped products, deferred queue size and oldest pending time alongside
per-ID outcomes. Respect rate limits before resuming. An invalid selection,
missing record, stale response or pending discovery leaves coverage incomplete
even if all other reads succeeded. Scheduled scans use the rolling log.
Continuous discovery through the offline queue remains pending.

### Offline CVE record ZIP input

`selectTexCveZip(prior, interval, target, expected, bytes)` in
`deploy/ci/cve-record-zip.mjs` returns the same result as the selector.
Supply the interval fields above without `changes`, an independently verified
ordered list of `{ id, kind }` and ZIP bytes. The adapter joins on unique ID,
preserves list order and passes the decoded records to the selector. The
caller supplies the distinction between added and updated publications.
Matching files alone cannot establish interval completeness. On any failure
keep the prior checkpoint and obtain corrected input.

This local reader accepts a limited record-only ZIP subset. It assumes no
release directory structure. Each regular file must end in `<CVE-ID>.json`
under zero or more ASCII letter, digit, underscore or hyphen directory
components (256 bytes maximum path). Use stored or deflated files without
encryption, descriptors, extra fields, comments or directory entries.
The reader checks headers, actual inflated lengths, CRCs and UTF-8 JSON
with unique object keys. Limits are 4,096 files, 16 MiB of archive bytes,
512 KiB per decoded file and 16 MiB decoded in total.

Node runs the isolated Python 3 standard library reader in memory with
an empty environment, 192 MiB address space, five CPU seconds, ten seconds
elapsed and 17 MiB output. It extracts nothing to disk. Release metadata,
authenticity checks, retrieval and scheduling remain separate.

### Daily related library evidence

Published `--daily-review` uses the existing Debian review's related binary
list. **No native release currently has a reviewed public mapping.** Both
readers stay idle. The report counts unmapped binaries and shows
`not-requested` for each reader when there are no approved queries.
Missing inventories or native identities are unavailable. Other Debian
packages, independent TeX copies and application dependencies are outside
this lookup. A TeX revision, engine banner or SBOM digest cannot establish
an installed public library version.

Before adding an entry to `reviewedPublicReleases()` in
`deploy/ci/debian-library-review.mjs`, independently verify the public
ecosystem, name and exact release in that native manifest. Pin architecture,
manifest digest, Debian release, source and binary names and both installed
versions. The approved public version must equal the installed binary
version byte for byte. Never strip suffixes or approve private builds.
Ambiguous rows and unsupported coordinates stay unmapped. Only reviewed
literals enter requests. The scanner creates the OSV verification flag.

`libraryReview.platforms` retains each identified native manifest with a
usable inventory once. Its zero-based `packageSet` refers to
`debianReview.packageSets`. Each match links an `installed` row there to a
`target` index in `libraryReview.queries`. Count mapped and unmapped binary
identities per native manifest. Above 100,000 candidates the review returns
`limit` before collection. Select up to 100 distinct public releases in
sorted coordinate and version order across all architectures. A null
target means deferred. The shared `ghsa` batch joins by ecosystem and name,
and `osv` by the full OSV query. Both keep partial results and their own
request budgets. Offline callers can inject `dailyReview.libraries` with
`github` and `osv` collectors, or `libraries` on `scanPublishedCommand`.

Summary counts use each reader's results once. Notices compare evidence
by reader, architecture, public release, advisory ID, aliases, ranges,
reported patches, explicit version evidence and withdrawal state.
Unmapped and deferred coverage is tracked by architecture, failed queries
by source, release, architecture and status. Clocks, retry delays, tag
order and equivalent images do not change the comparison. Neither evidence
nor gaps change Trivy findings, remediation checks or publication.

### Reviewed GitHub advisories

Call `collectGithubAdvisories(pairs, previous?)` in
`deploy/ci/github-advisories.mjs` only with verified inventory or reviewed
mapping entries. Supply `{ ecosystem, name }` for npm, Maven (`maven`,
`group:artifact`), Python (`pip`, normalized distribution name) or Go
(`go`, module path). A TeX package name alone cannot identify a library.
Report unmapped components separately. Unsupported inputs leave coverage
incomplete. Preserve priority order and share one batch across images.

The reader accepts up to 100 inputs and sends at most eight anonymous GETs
to the global advisories endpoint. Each pair gets up to three pages of 50
reviewed advisories, with 7 seconds and 2 MiB per page. Only a validated
cursor can continue the same query. A full page without a next link leaves
coverage uncertain. Pass the prior batch from trusted storage to revalidate
complete single-page results. Multiple pages require a fresh traversal.
Compare the check and fetch times with each advisory's publication, update
and withdrawal dates.

Report incomplete, unavailable and rate-limited pairs even when earlier
pages yielded evidence. Carry pending pairs forward and honor the indicated
delay or defer to the next daily run when no delay is available. Deduplicate
by GHSA within each pair. Keep CVE aliases, affected ranges and reported
first patched versions for investigation. A match or empty result cannot
establish TeX impact or authorize publication.

### OSV installed version queries

The standalone `collectOsv` reader in `deploy/ci/osv.mjs` takes up to 100
entries. Supply exactly `{ verifiedPublic: true, ecosystem, name, version }`
after checking the library identity and installed release against a reviewed
public mapping. The flag records the caller's verification. Syntax alone
cannot distinguish a private package or build from a public release.
Never pass private inventory, derive a library from a TeX name or forward
an untrusted object's verification flag. Count unverified entries separately.

The reader maps the GitHub ecosystem keys `npm`, `maven`, `pip` and `go`
to OSV's `npm`, `Maven`, `PyPI` and `Go`. Each anonymous POST to
`https://api.osv.dev/v1/query` contains only the package name and ecosystem,
installed version and any continuation token. One batch allows eight requests
and three pages per distinct coordinate and version. Each request has a
7-second deadline, a 1 KiB body limit and a 2 MiB response limit.

Keep the check time, advisory dates, aliases, matching ranges and explicit
installed-version entries for investigation. An empty response gives no
proof of safety. Report unsupported inputs, incomplete pages, conflicts,
unavailable data and rate limits even when earlier pages returned leads.
Defer pending work until the retry delay expires or the next scheduled run
when no delay is available.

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
Restart native validation when evidence ages out.

After staging a new or reused native Base, `bind --tex-inventory` reads the
installed TeX Live database and probes the five engine commands in one offline
container using the staged Docker ID. Legacy validation skips staging. The
one-day native artifact carries `<architecture>.tex-inventory.json` (up to
1 MiB) beside the 16 KiB receipt. The receipt's `scan.texInventoryDigest`
binds the exact file bytes with SHA-256. Before publishing, `check` verifies
the file, schema, architecture, Docker ID and platform manifest digest against
the corresponding receipt. A missing, oversized, altered or mismatched file
fails verification. The job warns that the inventory is unusable, discards
its results and continues with the required checks. If collection or binding
fails, the native job warns and writes the scan receipt without an inventory
digest. On retry, a receipt without that digest (including an older receipt)
reports unavailable evidence and ignores any unbound file.

Only TeX inventory evidence is optional. Failures of the required Debian
scan, SBOM, native identity or receipt checks still stop publication.

Read the native and publication summaries for unavailable package data,
unknown revisions and engines missing a binary, version or unique owner.
An oversized inventory is replaced with an unavailable record. Incomplete
or unavailable observations do not block publication. Even a complete
inventory says nothing about vulnerability status.

### Optional daily TeX evidence

Pass `{ texReview: { read, collect } }` as the fourth argument to
`scanPublished`. This can be combined with `debianReview`. The opt-in CLI
uses `indexPins` instead of direct injection. The review uses the native manifest's
config digest even if Debian extraction or Trivy fails. The ordinary
platform records, Trivy findings and exit decisions stay unchanged.

The injected trusted publication reader receives
`read({ manifestDigest, architecture })` once per native identity across
tags and indexes. Return a promise for `null` when absent or
`{ receipt, inventory }` containing the original UTF-8 JSON bytes as
`Uint8Array` values. Enforce the 16 KiB and 1 MiB limits during transfer.
Authenticate the publication source before returning either file. A hash
in an untrusted receipt cannot authenticate the pair.

The review checks both limits again, validates the receipt and compares
the native manifest, architecture and Docker ID against registry data.
It checks the scan proof at its original scan time, then verifies the
inventory hash and schema. A retained inventory can outlive its original
Trivy database. Each daily scan still requires a current database.
Missing evidence or an unbound receipt gives `missing`, a reader error
gives `unavailable`, and failed verification gives `invalid`. A verified
inventory with missing packages, unknown revisions or unresolved engines
gives `incomplete`. Conflicting config digests prevent reuse.

The first verified inventory triggers one `collectTexUpstream()` call
for all architectures. Tests may inject `collect` with that contract.
Only an `ok` snapshot supplies packages to `compareTexUpstream`. Stale,
invalid and unavailable snapshots retain their own status and leave
comparisons null. A null upstream means no lookup was needed.

`recordScan` writes `texReview` details to JSON and aggregate counts to
the daily summary. Check its `platforms`,
`invalidIdentities` count and shared upstream provenance alongside
`notScanned`. Each comparison counts all package outcomes and samples
at most eight revision changes. Engine records contain command and mapping
and version statuses. No banner or full package database is copied.
More than 256 native identities or 1 MiB of compact review JSON yields
`limit`. Changes alone establish neither vulnerability nor remediation.

#### Offline inventory bundles

`deploy/ci/tex-inventory-bundle.mjs` provides an optional handoff. After
successful publication, call `produceTexBundle(directory, platform)` on a
trusted, stable native receipt directory. Supply the independently verified
registry `{ architecture, manifestDigest, configDigest }` for one Linux
platform. Only `ok` supplies `key` and `bytes`. Skip `unavailable` (missing,
unbound or unreadable evidence) and `invalid` (failed checks) without
changing publication or promotion decisions.

The key is `<architecture>/<platform manifest SHA-256 hex>.tex1`. The 70-byte
ASCII header is `tex1 `, the lowercase SHA-256 hex of the concatenated files
and LF. It precedes the exact compact JSON lines from `bind`, receipt first
(16 KiB), then inventory (1 MiB), both including LF. Each must be a regular
single-link file. Only the two fixed names are opened. Unknown receipt,
descriptor, scan or inventory fields, duplicate JSON keys and unrecognized
non-null engine banners disqualify the pair. Never upload the directory,
scan report, SBOM, logs or private inventories.

For bundled evidence, pass `{ texReview: { loadBundle, collect } }` as the
fourth argument to `scanPublished`. It builds `texBundleReader` from the
same retained registry platforms and config digests used in that scan.
Supply no platform list. Each distinct native identity gets at most one
load across tags and indexes. The existing 256-identity limit applies.
Choose one of `loadBundle`, the direct `read` callback or `indexPins`
below. With zero or multiple sources, requested evidence is unavailable
and no transport runs. Omit
`texReview` to skip the review. Evidence gaps feed optional daily notice
coverage and never waive a required Trivy scan.

The loader is the trust boundary. It must authenticate the publisher and
confirm the files are public. A self-consistent pair, its checksum and a
matching registry identity cannot prove who collected it or what was
installed. Have `loadBundle(key, maxBundleBytes)` enforce the byte ceiling
during transfer and resolve to one authenticated `Uint8Array` or `null`
for absence.
Throw for transport failure or unavailable trust. Reject ambiguous objects
with `InvalidPublicationEvidence` from `daily-tex-review.mjs`. Malformed
bundles also yield `invalid`. The review continues in all three cases.

The one-day transfer expires too soon for reliable daily reuse. Retain
verified evidence while any published Base references its platform. The
workflow uses OCI annotations for eligible bundles. It provides no separate
storage service for `loadBundle`.

#### Opt-in pinned OCI inventory reads

Create one `publicationPinReaders` instance per scan from
`deploy/scripts/ghcr-base-publication.mjs`. Pass it in the fourth argument
to `scanPublished` to use inventory annotations on retained Base indexes.

```js
{
  texReview: {
    indexPins: publicationPinReaders(),
    collect: collectTexUpstream,
  },
}
```

The reader exposes only `daily.read`, `revision.read` and `period.read`.
It sends GETs to the GitHub Git API for `n624-dev/latex-renderer` with
redirects disabled. It reads the validated ref, then its annotated tag
object by SHA. The tag must target a commit and contain the parent digest.
It reads no environment credentials. Requests are anonymous unless the
caller explicitly supplies `{ token }`. An optional `signal` cancels the batch.

Both requests and their bodies share five seconds per pin and 30 seconds
across all pins from the first lookup. Each response body is limited to
64 KiB. A timeout, cancellation, HTTP 403 or 429, `Retry-After` or zero
remaining quota stops further requests across all three namespaces.
There are no retries. A missing ref gives `missing`. A dangling ref or
malformed proof gives `invalid`. Transport errors and stopped reads give
`unavailable`.

Each custom `read(tag)` must independently authenticate the matching
publication pin and resolve to the exact parent digest. Return `null` for
a confirmed absent pin and throw for unavailable proof. Enforce request
timeouts and response limits in the reader. Never derive the answer from
the registry tag itself. Daily dates, revision tags and Weekly or Monthly
tags use their own pin namespaces. Neither `latest` nor advisory aliases
trigger lookups or establish trust.

The scan reuses the exact parent bytes from its existing registry walk.
It checks child descriptors against registry metadata and verifies each
bundle with the registry's native manifest and config digests. No archive
access or second registry pass is needed. Parent bytes stay out of reports,
summaries and checkpoints. The scan keeps at most 64 eligible parents of
384 KiB each and reads at most 128 distinct pins, once each across both
architectures. Exceeding either count disables this source for the scan
before any pin reads. Oversized parents are invalid.

For a shared native manifest, any independently pinned copy can supply
missing evidence. All verified bundle bytes must agree, including receipts.
Conflicting pins, malformed evidence or different verified copies give
`invalid`. A failed or unconfigured lookup gives `unavailable` even when
another copy exists. With no matching proof or annotation and no errors,
the status is `missing`. Mandatory scans and gates are unchanged.

#### Daily OCI index assembly

The `publish-index` job in `renderer-image-daily.yml` runs
`node deploy/ci/publish-base-with-tex.mjs publish "$RUNNER_TEMP/receipts"`.
It accepts exactly one trusted directory for both mandatory receipts and
optional inventories. It uses the ordinary hosted-runner guard, publication
environment (including `BASE_VALIDATION_ATTEMPT`), registry, archive and pin
stores. It appends `digest=...` to `GITHUB_OUTPUT` only after successful
publication or verified reuse. Errors exit with status 1. The separate
`scan-base-vulnerabilities.mjs check` step must still succeed on the same
directory before publication.

For library use, import `texInventoryAssembly` from
`deploy/ci/tex-inventory-assembly.mjs` and call
`publishBase(records, expected, registry, archive, pins, texInventoryAssembly(trustedReceiptDirectory))`.
The ordinary CLI omits the option. The publisher rejects the former
directory-only option to prevent an accidental ordinary claim.

The CI helper receives the plain candidate, verified child manifest bytes
and digests, config digests and receipt snapshots. It supplies only the
two optional inventory annotation strings. The shared publisher keeps
control of the descriptors, archive, pins and registry writes. It imports
no CI scanner code, including when loaded by the image manager.

Use the trusted, stable native receipt directory from the current validation
and only public evidence. The caller remains responsible for the mandatory
scan, SBOM, freshness and publication checks. Existing tags follow the
ordinary reuse path and keep their exact bytes.

For an absent tag, the publisher checks both uploaded manifests and
registry configs, rechecks the tag and requires an unclaimed Daily or
revision pin. Each receipt file must match the full validated record in
the compact LF-terminated encoding written by `bind`, including its scan
proof. The producer compares the same bytes it bundles. A changed, missing,
invalid or oversized pair can be omitted independently. If neither fits,
the original index remains the candidate.

For an absent tag, opt-in assembly requires a callable `archive.save` and
`claimNew(tag, digest)` on the selected Daily or revision store. The
publisher checks both before archiving or claiming, even when all optional
evidence is omitted. It saves the final candidate before claiming its
digest and rechecks tag absence after archiving and after claiming.
`claimNew` must create the pin atomically and reject any conflict, even
for the same digest. Ordinary `claim(tag, digest)` still accepts a verified
matching pin and cannot substitute for `claimNew`. Default publication
and existing tag reuse keep their previous requirements.
A failed archive, claim, write or confirmation
stops publication. There is no second write with annotations removed.
The existing publication lock remains necessary because a registry read
and write are separate operations.

Use
`annotateNewTexIndex(bytes, children, bundles)` in
`deploy/ci/tex-index-annotations.mjs` only on a
**new, unclaimed** compact OCI index from `publicationIndex`. Supply the
exact UTF-8 index string, both original child manifest strings keyed by
architecture and optional public bundle bytes keyed the same way. Only a
trusted publication job can establish their origin. The codec checks child
hashes, sizes, media types and config bindings. It preserves the original
descriptors, fields and unrelated annotations. It never replaces an existing
inventory annotation. The parent digest changes when evidence is added.
Never retrofit a published or pinned index.

In amd64 then arm64 order, the codec tries one top-level
`jp.n624.latex-renderer.tex-inventory.v1.<architecture>` string per child.
It encodes the original bundle with level 9 zlib DEFLATE and standard Base64.
Each compressed stream is limited to 128 KiB and inflation to
`maxBundleBytes`. The candidate index must fit 384 KiB. The JSON array
of index and both child strings, escaped again inside a JSON `message`
field, must fit 512 KiB. This reserves space below the 2 MiB `boundedBody`
ceiling for Git API metadata. Missing, invalid or over-budget evidence is
omitted. If nothing fits, the input is returned unchanged. Existing mandatory
validation and archive limits still apply to that input.

Call `readTexIndexBundle(bytes, trustedDigest, platform)` only with exact
registry bytes and an independently authenticated parent digest from a
trusted publication record. Never use a digest calculated from the supplied
bytes alone. Supply independently selected registry architecture, native
manifest digest and config digest. The reader checks the parent before
parsing, then the descriptor and bundle through `texBundleReader`. It returns
the verified bundle bytes, returns `null` for an absent annotation on a valid
index, or throws `InvalidPublicationEvidence`. Skip legacy single images.
Unavailable trust must remain unavailable to the scan.

**Retry after a publication failure.** If the tag exists, the publisher
checks the descriptors and pin and reuses the exact published bytes.
If a Daily or revision pin exists but the registry tag is absent, stop
using the old plan. Start a new `renderer-image-daily` run on current
`main` with the intended snapshot and verification inputs. Let
`validate-source` run `planBase` again and repeat native validation.
The planner can reuse a matching published Base or select the next free
revision. A missing pinned Daily consumes the date and a missing pinned
`-r2` consumes that revision, even if all inventories were omitted.
Never remove the pin, restore the tag from the archive or switch to the
ordinary CLI. Its matching plain claim could recreate a tag removed by
retention.

**Compatibility limits.** A real inventory can pass the 1 MiB file check
and still exceed the 128 KiB compressed limit. Either or both annotations
may be omitted to meet the index and escaped archive budgets above.
These local limits do not guarantee GHCR will accept and preserve the
exact OCI bytes, that clients can pull the annotated index, or that Git
tag messages and API responses will fit service limits. Verify these
with real payloads before rollout. A registry or archive failure stops
publication even if a smaller plain index would fit. Revalidation
can change receipt bytes for a shared native manifest, which the reader
currently treats as conflicting evidence. Scheduled scans have no injected
pin readers. Check request quotas and the time budget against the retained
tag count before enabling them.

#### Read-only archive recovery

Call `baseBindingArchive(options).readIndex(pinnedDigest)` with an
independently trusted parent digest. It returns the original UTF-8 index
string in `bytes` and each child's exact `bytes`, `manifestDigest` and
`configDigest` in `platforms.amd64` and `platforms.arm64`. It verifies the
parent hash, both Linux descriptors, child hashes, sizes, media types and
four distinct manifest and config identities. The archive contains config
references only. It cannot verify the config blobs or the run's authority.

The Git API response and archive message each have a 2 MiB ceiling.
Only an absent binding ref allows the supplied historical fallback, whose
existing advisory file limit is 512 KiB. Absence from both sources returns
`null`. Invalid or conflicting proof throws. Unannotated two-platform
indexes are supported. Use the existing `read` for legacy single-image
identities. The annotation codec's smaller limits still apply separately.

`publishBase` archives before claiming the Daily or revision pin, then calls
`registry.put`. If that write fails, new scan times, run details or compression
versions can change the rebuilt digest. **A missing pinned tag never authorizes
a retry.** It may have expired under retention. The planner treats that
assignment as used. Any future recovery needs independent proof of an
interrupted publication and authorization for the same assignment. Recheck
the pin, tag state, current validated descriptors, registry configs, build
inputs and mandatory gates. Stop on missing or conflicting proof. Only an
authorized retry could put the original verified index string and confirm
the pinned digest. Never regenerate annotations or replace the pin.

### Scan notices and host checks

The separate
`renderer-image-notice` workflow updates or reopens one bot-owned review issue
for main-branch findings, daily scan investigations and failed publication,
scan or advisory runs. A `skipped` conclusion leaves the issue untouched,
including when advisory cutover is off. Cancelled runs and runs with a
missing or unknown conclusion still trigger a report.
Completions queue behind one writer. The first report opens the issue and
later deliveries add comments, preserving earlier attempts and triage edits.
Only proven consecutive scan repeats can skip delivery.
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
The manager saves the digest and dates of a skipped period image. Later checks
pull it again only if the tag moves or the active Base changes.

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
