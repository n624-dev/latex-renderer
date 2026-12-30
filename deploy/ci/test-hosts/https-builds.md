# Two validation archives for disposable HTTPS rehearsal (#555)

This step verifies two inputs in the guest. The separate
[single-archive control fixture](https-pair.md) still checks two inventories
of one build. Neither check proves an application update. Automatic
application stays off.

## Selecting the two commits

Wait until integration includes v1.12.1 and current main and the rehearsal
is ready. Start a disposable branch at the integration tip in a worktree
whose name begins with `v113-`. Avoid the `release/` prefix. **Never merge
the disposable branch into integration.** Keep integration's version
unchanged. Create no tags or releases and publish no packages.

The coordinator selects the disposable worktree by putting only its name
on one line in `~/agent-tmp/latex-renderer/lead/v113/host-worktree`.
Each `host_test` call sends the clean, committed tip to `test/v1.13-hosts`.
The relay rejects uncommitted changes or missing current main. Never
change the override while any `host_test` is running.

Use consecutive commits with identical branch workflow files. Each must
declare its own `1.13.0-rc.N` version and pass the existing workspace,
client, version inventory and documentation checks. Prefer `rc.901` then
`rc.902` to avoid public release numbers. If those fail version checks,
use `rc.1` then `rc.2` only here and keep every check intact.

1. Commit A alone. Run ordinary restore once with `baseline=transition`
   and `ingress_rehearsal=false`. Confirm the entire run succeeded. Record
   the commit, run ID, attempt, `update-validation-<run>-<attempt>`
   artifact ID, digest and expiry.
2. **Only after A succeeds**, commit B directly on A with the higher
   version. Keep B unchanged for both native rehearsals. Use
   `baseline=transition` and `ingress_rehearsal=true` once for
   `debian-amd64-classic` and once for `debian-arm64-classic`. Both runs
   must fetch A within its one-day window. Each builds and attests B
   from its own checkout. Missing, ambiguous, failed or expired evidence
   stops the rehearsal. Never substitute another commit or unsigned files.
3. Once all relay calls finish, the coordinator removes the override to
   restore integration as the default. Report cleanup of the disposable
   branch, worktree and artifacts, including any pending expiry.

## Evidence and limits

In the branch `verify` job, [the selector](../https-builds.mjs) checks Git
and Actions metadata before downloading A by run and artifact ID. The
[branch verifier](../../scripts/ci-release-artifact.mjs) checks both
server archives against their respective checksums and provenance bundles,
the same branch and signer workflow, exact source commits, validation-only
manifests and package versions. The Actions artifact digest covers the
outer transfer. Each server digest covers its own managed tarball.

Require successful jobs and an `https-builds` log record matching
`builds.json` in `https-predecessor-<run>-<attempt>`. Compare both run
identities, commits, versions, archive names, SHA-256 and proof hashes.
On this validation branch all transfers, transition evidence and font
proofs have one-day retention. Only A's unchanged server archive,
`PROVENANCE.jsonl` and the receipt travel in the extra same-run transfer.
They land in `/assets/https-predecessor/` in the historical and dedicated
serving A guests. B and its proof stay in `/assets/`.
The release workflow, ordinary restore, historical `rollback-incompatible`
check and C6 hostname guest retain their existing paths.

## Guest verification and handoff

The verify job sends the SHA-256 of the exact receipt, including its final
newline, separately through a workflow output. This binds A to B's first
parent, the unchanged validation workflow and the package files read from
both Git commits. A receipt alone grants no trust. A missing transfer or
pin, duplicate evidence or either failed verification stops the guest.

On **pause** and **apply**, the [guest verifier](https-builds-guest.mjs)
checks fresh private copies before the driver extracts B. It runs the
branch verifier on B and then A. Each must have one verified statement
with the expected builder, run, attempt and server subject. The additional
A check runs in an isolated network namespace. If the verifier cannot
use locally available trust data, stop and investigate. Never retry with
another source, proof, trust root or network access.

Require one `https-builds-guest` log record per phase in each of those
guests on each native CPU. Check `predecessorGuest` against the job.
Compare the receipt digest and both archive digests across phases and
against the runner's selection. Require `prerequisitesOnly=true`,
`published=false` and `qualified=false`. The handoff checks B's extracted package against its Git
blob and carries both private archive and proof paths with their pins
only for the current phase. Cleanup removes the staging directory. Only
the [dedicated guest](https-predecessor.md) installs A. The historical
guest keeps its existing JSONL contract and proceeds to B as before.

## Remaining blockers

The [offline tests](../../../tests/ci-https-builds-guest.test.ts) substitute
the signature command. Confirm the real CLI output and isolated verification
on both native architectures. Keep the packed guard review separate.
The [supervised cases](https-pair.md#evidence-still-required-on-both-native-architectures)
still need A serving before B, successful guarded application, failed
verification with configuration restoration and interrupted recovery.
Check application rollback policy and schema separately. Owner review
of both architectures and the installed caller is required before activation.
