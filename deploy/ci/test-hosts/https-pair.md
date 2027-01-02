# Disposable HTTPS control generations (#555, C1–C4)

Automatic HTTPS application stays off. No installed profile has qualified.
Both control trees come from one attested archive. This rehearsal checks
prerequisites only. It provides no evidence of an application update between
commits, a serving configuration change or a successful rollback.

## Where to look

Use the existing [branch transition](transition.md#restricted-ingress-rehearsal)
with `baseline=transition`, `ingress_rehearsal=true` and the
`debian-amd64-classic` and `debian-arm64-classic` cells at one reviewed
commit. Only the historical v1.7.4-to-B guest in each cell adds this step.
It follows the installed candidate smoke test and precedes the usual
historical ingress checks. It uses three minutes of spare Apply time.
The existing phase timeout remains the outer limit.

Require a successful job and exactly one `https-control-pair` log line per
architecture. Keep the run ID and attempt with the commit and archive SHA-256
from `applied`. Compare the architecture and native package digest, both
release IDs, tree and slot hashes, runtime generation and Node and Corepack
hashes, old configuration and record hashes and proposed configuration hash.
The retained slot must equal the actual applied slot. The two trees and slots
must differ within a job. The control hashes should agree across CPUs. Node
and package bytes are architecture-specific. Require `prerequisitesOnly=true`, `published=false`,
`qualified=false` and `guard=compatible`. Missing, partial or
conflicting evidence fails review. The fixture removes its private root
before printing and adds no artifact. A failed step reports a fixed stage.

The historical ledger and installed selectors must survive unchanged.
Continue requiring the independent `rollback-incompatible` result, retained
handoff and expiry. The compact custom PEM exercise and separate C6 hostname
guest do not use this fixture. Require ordinary restore separately with
`ingress_rehearsal=false`. Keep both historical baselines.

## Trust and limits

[The guest](https-pair-guest.mjs) inherits the branch workflow, marker,
pinned archive and attestation verification from the transition driver.
Under the mutation lock it checks idle journals, the installed publication,
build receipt, historical retention and selected envelope. It stages the
native package's runtime under `/opt/ci-https-pair`, compares it to a fresh
local package extraction and checks both direct selectors. The installed
guard resolves the same executable and Corepack. The real controller still
uses registered tools.

[The builder](https-pair.mjs) makes two validation-only control trees.
A takes its files from the installed application. B uses the separately
extracted verified source and rebuilds the packed tools and updater
envelope. Only B's fixture package version advances by one RC number.
Both manifests identify the original commit and archive, with explicit
fixture provenance. The HTTPS template version is independent of that
package label. These are two independently checked inventories from **one**
attested source. Neither is a second attested application archive. No
release receipt, tag, signing key, verifier substitution or trust grant is
created. The trees have no deployable application outputs.

The check pins every expected file before staging. It verifies both trees
and complete slots before and after inspection. The private current link
moves from A to B using the real retention functions. A remains on disk,
first in the ledger before the switch and second afterwards. A's updater
stays selected and B's is nominated with no pending activation. Private
state never selects a host path. The installed helper never runs against
the private root.

For each slot, verify the envelope, commit, file inventory and bundle digest
before reading the embedded tools as data. Require the exact bytes emitted by
[`packageUpdaterTools`](../../package-updater.mjs), including key order and
final newline. Require one `privileged-runtime.py` and one `install-github-cli.py`.
Each must match both the bytes and SHA-256 of its source at the checked commit.
Reject missing, duplicate, extra or malformed entries even if the outer
digest matches. Never import the bundle or run embedded Python to extract it.

[The installed guard check](https_pair_guard.py) uses the same executable
Python file as the historical rehearsal. Its SHA-256 must match the server
package and the pinned source. It checks the release readers and completion
units, then calls `_update_guard_refusal` with the checked application,
rollback and host trees for each slot. Both calls must return `None`.
The guest verifies the returned running and nominated IDs in order, the
guard digest and the managed Node digest before reporting compatibility.
Neither slot may contain standalone copies of the tools. Digest maps
without checked file identities cannot establish compatibility.

The old file comes from the frozen `1.11.0-rc.2` custom fixture with only
the four localhost references set to the guest name. Require its pinned
source digest, exact legacy rendering and canonical enabled record for
the reviewed settings. The protected store writes and rereads both private
files with the installed ownership and modes. The managed Node runs each
generation's reader and checks the same old record and distinct `1.13.0`
candidate. Offline Vitest also checks the frozen automatic LAN backend.
No certificate, credentials, journal or serving worker is fabricated.

## Decisions before a supervised update

The [serving predecessor handoff](https-predecessor.md) runs in a separate
guest for the two-commit selection. Compare its old configuration and record
hashes with this control. It stops before applying B.

1. The approved next step uses two separately verified full validation
   archives from distinct commits within the existing branch workflow.
   Keep artifacts for one day and add no keys, secrets or permissions.
   This rehearsal still uses only one archive. Local
   fixture labels and guest signatures cannot satisfy the installed
   attestation policy. Preserve the branch verifier, release trust and
   workflow permissions. Check the real schema and rollback policy too.
   Matching HTTPS readers cannot grant application rollback.
2. Review the [installed caller and sandbox](../../../docs/standalone-ingress.md#restricted-runtime-review-before-activation)
   separately. The [Apply review](https-profile.md) traces the installed
   caller and the remaining activation and recovery checks.
   `_ingress_update_profile` refuses every live host. Private
   selectors do not convert the registered launchers, qualify a transient
   helper or authorize APPLY. No permission expansion is part of this check.

## Evidence still required on both native architectures

Repeat each case for custom PEM and automatic LAN on amd64 and arm64.
Use fresh disposable guests and retain the actual predecessor and its
verified recovery point through every decision.

- **Supervised success** — Start with A serving the older managed bytes.
  Verify the live controller, both runtime selectors and executable, old
  worker, service and TLS. Observe protocol 2 admission with both locks,
  successful backup, deploy, smoke and verified B/A retention before the
  nested candidate. Check private listener ownership, routing, denials,
  rate limits and cleanup. Require the guarded reload, new worker and
  fresh TLS responses, canonical B record and empty journals before
  updater activation. A failed helper must never launch the candidate.
- **Failed post-apply verification** — Fail the serving probe after the
  real switch. Prove restoration of both old files and the old serving
  behavior on fresh connections, including the historical worker handoff.
  Keep B installed. If proof is incomplete retain the journal for recovery.
  A missing version echo or file hash alone cannot prove rollback.
- **Interruptions** — Restart during candidate testing, each file rename,
  before and after reload, during restoration and after commit. Check
  stopped recovery without signals, same-boot online completion, expired
  handoff refusal and idempotent retry. Record PID 1, lock, journal and
  worker identities. A container restart preserves the kernel boot ID.
- **TLS paths** — Verify SAN, chain, hostname and access rules using
  guest-only PEM trust. For automatic LAN separately prove the backend,
  native front binary, unit, startup marker, listener and approved TLS
  behavior. Avoid enrollment and external providers. Keep any path that
  might trigger Keyless or fallback passive and explicitly unproven.
- **Edits and rollback** — Change a byte, metadata, record, link, unit
  or opt-out before admission and during recovery. Preserve operator
  changes. Require confirmation for a missing record. Test application
  rollback independently with compatible schema, retained settings,
  updater and boot recovery. Exercise the encrypted restore route if
  schema policy blocks rollback. Verify fresh rendering and owner access.

Require separate owner review of both architectures before any activation.
The [offline tests](../../../tests/ci-https-pair.test.ts) and these guest
control checks alone cannot establish eligibility.
