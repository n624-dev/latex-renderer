# Bootstrap A in a dedicated Debian classic guest (#555)

The [guest callback](https-bootstrap-guest.mjs) runs only in the separate
[serving A case](https-predecessor.md). B's installed package can request A's exact Updater from the
historical selection through the existing CI fixture. No package-version
floor forces B's Updater on that hop. The real verifier, Apply, service
cutover and recovery still have to succeed on both native CPUs.

## Installed trust and order

1. Use the [two verified builds](https-builds.md) and the separate
   predecessor preparation. Pass A's original tag, commit, managed archive,
   digest, branch ref and proof through
   [applyWithInstalledController](../installed-update-apply.mjs) as the
   release. Leave B as the driver's target and native package. The guest
   checks dpkg, the unpacked package against the installed server, runtime
   and launcher, the regular pinned verifier, A's packed host tools and the
   shared bootstrap policy before the call. Policy drift stops this case.
2. The existing `packagedReady` route selects `guardedFixture(..., "package")`.
   Its private mount adds the fixture import before the snapshot loader for
   the invocation of `/usr/bin/n624-latex server updater-bootstrap upgrade A_VERSION`.
   The [launcher](../../apt/launcher.sh) and isolated Python guard still
   require an explicit version, admission, settled journals, completed
   preflight and ready markers on this predecessor. The package runs
   [runBootstrap](../../scripts/upgrade-updater.mjs) with the checked
   bootstrap-v1 slots. It compares the request with the selected envelope.
   A is managed and newer than v1.7.4. A previously selected B would fail
   `Select a current or newer guarded Updater version`. A different
   nomination or unfinished activation is also a stop.
3. [managed-release](../../scripts/managed-release.mjs) checks the immutable
   tag, commit, unique asset, size, digest, proof and archive. The installed
   [dispatch](../../scripts/updater-slot-entry.mjs) checks a registered
   verifier descriptor and a release-shaped command for `server-release.yml`,
   a tag ref, commit, SLSA provenance and hosted runner. Direct branch
   arguments fail. The existing [fixture transport](../update-fixture-transport.mjs)
   translates the workflow and ref **after** dispatch for the exact pinned
   command. Bootstrap uses fd 3 and `updater/stage-UUID/attestation.jsonl`.
   Controller and helper use the approved staging paths, fd 3 or 4 and
   `release-attestations.jsonl`. The same real gh must verify A's bundle
   and commit each time. This does not give installed production code trust
   in a branch, a receipt, the package or the earlier guest check.
4. Before Apply, require the idle notify controller serving the historical
   app from A's selected and running slot. The slot ID must hash A's entire
   serialized envelope. [requireTargetUpdater](../../scripts/updater-status.mjs)
   rejects a pending or nominated slot, wrong running version, selection
   mismatch or different envelope. The [helper](../../scripts/update-manager-helper.mjs)
   also refuses an application older than its own package. After the real
   Apply require A's publication and build receipt, unchanged signed
   envelope, restored policy, deferred runtime work and render smoke.

## Provisioning the managed runtime

The historical [independent registration](../host-runtime.mjs) must remain
on Node 24 through controller cutover. Installing a deb does not convert it.
[Refresh](../../scripts/refresh-host-runtime.mjs) returns for independent
launchers. [Toolchain status](../../scripts/server-toolchain-status.mjs)
requires managed copies and a newer, nondecreasing same-major candidate.
24 to 26 is incompatible and identical pins are current. Initial manual
bootstrap also refuses an existing installation.

Use explicit disposable host provisioning only after A is running. This
is not a production conversion command or evidence of automatic refresh.
The callback refuses an existing runtime tree or unexpected launchers. It
checks the registered tools with the installed guard, retains their bytes
as the direct fallback (`.`), and stages the matching A/B runtime from B's
verified native payload with [stageHostRuntime](../../scripts/host-runtime-generation.mjs).
The real version probes run. Under host mutation and Worker activation
locks it installs the two managed launchers and selects the named trial.
The installed guard must accept the tools.

Release both locks for the public preflight, which takes its own locks.
Its same-package refresh republishes private legacy tool bindings.
Follow the [host restart order](../../../docs/independent-updater.md).
Require service readiness, the Image Manager on the new legacy tool copy,
the Update Manager on the actual named generation and stable PIDs.
Reacquire both locks, recheck the trial and idle state and only then
advance `confirmed`. Recheck both selectors, executable digests and PIDs.

Release both locks before submitting the render job. The Worker needs
a shared activation lock and matching `active` and `confirmed` selectors
to claim it. After rendering, recheck the runtime and manager processes
before creating the recovery point. On failure preserve the allowed
evidence for review and discard the guest.
Never retry a partial conversion or manufacture a refresh result.

## Driver handoff and decision

Use a **new disposable guest per case** on Debian amd64 and arm64 classic.
Keep the original historical veto, independent runtime, single-archive
controls, C6 hostname and ordinary restore guests unchanged. The existing
pause deliberately moves gh and tests a symlink in classic. The dedicated
case requires the pinned regular executable
from the outset. [Verifier preparation](../../scripts/install-github-cli.py)
cannot reuse a symlink. Do not label this case as symlink repair coverage.

The dedicated Apply branch of [resumeTransition](transition.mjs) runs
after fenced retry, original unit and slot checks, verifier and fixture hash
checks, **before** the usual B bootstrap. Keep the activation barrier
and `HTTPS_PREDECESSOR_GUEST=true`. Carry the original private root,
unchanged target, frozen Apply finalizer result, maintenance, historical
release directory, fixture and data in the predecessor context. Also pass
the driver's bounded `run` and `completeDeferredRuntimeRebuild` functions.
The [driver](https-serving-guest.mjs) makes the in-process call below.

```js
await prepareServingPredecessor(context, (a) => installA(context, a));
```

The callback uses the installed guard's internal `recovery-point create`
entry. It returns only `{ id, sha256 }` for one new full A point matching
the verification event and ciphertext inventory, with historical points
preserved. Predecessor preparation owns rechecking the decrypted point,
ledger, fixture, TLS and listener. The outer driver owns cleanup. Keep
maintenance paused through handoff. After checking the first managed
hop's historical policy restoration, the callback saves stable notify
through the installed controller before taking the A point. Both serving
snapshots require notify. The only Apply requested here targets A explicitly.

**Connection boundary.** Use only the existing transition bridge, runner
relay, fixture transport and destinations already approved for installed
Apply. The initial A provenance check on each boot stays under
`unshare --net`. The installed gh has private homes and caches. The fresh
[build worker](../../scripts/release-build-worker.mjs) needs pnpm and
frozen dependencies through the existing Apply path. A fully disconnected
worker tries to download pnpm on its first version probe. If verification
or assembly needs any other connection, permission, trust source or cache,
stop the run. Record the failing stage and unmet requirement for owner
review. Do not retry online, import another cache or relax a check.

Building A's deb separately is unnecessary for matching policy and
insufficient to fix verifier, dependency or runtime failures. Downgrading
after B preflight fails [check_package](../../scripts/prepare-legacy-upgrade.py).
If package policy diverges, the smallest alternative to review is starting
a fresh guest with an independently verified matching A package **before**
preflight, retaining all installed checks and reviewing compatibility with
B separately. It still needs A's attested archive and real managed tools.

The [offline tests](../../../tests/ci-https-bootstrap.test.ts) stop before
signature execution and exercise file and policy checks. They cannot
establish successful verification or a serving host. The production
`_ingress_update_profile` still returns `host-unproven` even with a
confirmed runtime and matching sandbox. Keep the historical
`rollback-incompatible` check and both rollback vetoes intact.
