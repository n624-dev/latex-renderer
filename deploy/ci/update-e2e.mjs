import {
  managedRelease,
  serverArchive,
  serverDirectory,
} from "../scripts/release-build-policy.mjs";
import assert from "node:assert/strict";
import { publishRollbackFixture } from "./application-rollback.mjs";
import { maintenancePause, withRestoration } from "./host-maintenance.mjs";
import { registerCiRuntime, restoreInitialInventory } from "./host-runtime.mjs";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  copyFile,
  chmod,
  chown,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { parseEnv } from "node:util";
import {
  verifyCiReleaseArtifact,
  verifyCiValidationArtifact,
} from "../scripts/ci-release-artifact.mjs";
import {
  acquireUpdateBaseline,
  isPredecessorBaseline,
  predecessorSeedTag,
  readUpdateBuildPolicy,
  updateBaselineTag,
  updateTransitionTag,
  usesInstalledBaselineUpdater,
} from "./update-baseline.mjs";
import {
  capturePredecessorHost,
  configurePredecessorRecovery,
  expectedSchema,
  readPredecessorFixture,
  readRecoveryDatabase,
  restorePredecessor,
  seedPredecessorSettings,
  verifyPredecessorFixture,
  verifyRestoredOwnerLogin,
  verifyUpdateRecoveryPoint,
} from "./predecessor-recovery.mjs";
import {
  applyWithPredecessorProxy,
  ciHostname,
  ciProxyPath,
  readStandaloneProxy,
  standaloneSmokeArgs as smokeArgs,
  verifyPredecessorProxyContent,
  verifyPredecessorProxyRoutes,
} from "./standalone-fixture.mjs";
import { downloadPublishedRelease } from "./published-release.mjs";
import { activateStandaloneHttps } from "./standalone-https.mjs";
import {
  installPredecessorManagedIngress,
  managedIngressFixtureEnvironment,
  assertRetainedManagedIngress,
  verifyRetainedProxyRateLimit,
} from "./retained-ingress-fixture.mjs";
import {
  applyWithInstalledController,
  checkAutomaticPolicy,
  copyAsCaller,
  installedController,
  phaseTimeLeft,
  requireAppliedOperation,
  runUpdatePreflight,
  stageCandidateArchive,
  verifyControllerIdentity,
  verifyInstalledEnvelope,
  verifySelectedUpdater,
  waitForInstalledController,
} from "./installed-update-apply.mjs";
import { verifyActivationCommitBarrier } from "./updater-activation-barrier.mjs";
import { retryCiMutation } from "./retry-ci-mutation.mjs";
import { runCiProcessGroup } from "./process-group.mjs";
import { verifyPrivateMcpbHandoff } from "./mcpb-metadata-handoff.mjs";
import { verifyRuntimeAssembly } from "./runtime-dependencies.mjs";
import {
  brokenUpdaterSource,
  assertStartupRecovery,
  schemaRollbackRefused,
} from "./updater-recovery-evidence.mjs";
import { deploymentFailure, recordUpdateFailure } from "./release-failure.mjs";

const variant = process.env.CI_UPDATE_BASELINE;
const transitionHost = variant === "transition";
const servingGuest = process.env.HTTPS_PREDECESSOR_GUEST;
if (servingGuest !== undefined)
  assert(transitionHost && ["true", "false"].includes(servingGuest));
const stableHost = variant === "stable-host";
const currentStable = variant === "current-stable" || stableHost;
const predecessorTag = process.env.CI_UPDATE_PREDECESSOR_TAG;
const predecessor = isPredecessorBaseline(variant);
const legacy = variant === "legacy";
const managedOnly = variant === "managed-predecessor";
const useInstalledUpdater = usesInstalledBaselineUpdater(variant);
const environmentPath = "/etc/latex-renderer/renderer.env";

if (
  process.getuid() !== 0 ||
  process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
  process.env.GITHUB_ACTIONS !== "true" ||
  !resolve(process.argv[1]).startsWith("/home/runner/work/")
)
  throw new Error("CI update entry is not a production installer");
const markerPath = "/etc/latex-renderer-ci-host.json",
  info = await lstat(markerPath);
if (!info.isFile() || info.uid !== 0 || info.mode & 0o077)
  throw new Error("Missing sealed CI host marker");
const marker = JSON.parse(await readFile(markerPath, "utf8"));
if (
  marker.runId !== process.env.GITHUB_RUN_ID ||
  marker.bootId !==
    (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim()
)
  throw new Error("CI host marker does not match this run/boot");
if (process.argv.length !== 7 && process.argv.length !== 8)
  throw new Error(
    "usage: update-e2e.mjs ARTIFACT TAG COMMIT sha256:DIGEST ATTESTATION [VALIDATION_SOURCE_REF]",
  );
const [input, tag, commit, digest, proofInput, validationSourceRef] =
  process.argv.slice(2);
if (
  validationSourceRef &&
  process.env.GITHUB_WORKFLOW_REF !==
    `n624-dev/latex-renderer/.github/workflows/server-update-validation.yml@${validationSourceRef}`
)
  throw new Error("Branch validation requires its dedicated workflow identity");
if (process.env.NODE_EXTRA_CA_CERTS || process.env.NODE_USE_SYSTEM_CA)
  throw new Error(
    "Pass --use-system-ca to the CI driver without a CA environment override",
  );
// An update without a verified advisory checkpoint keeps the configured
// Runtime and defers its rebuild to the Image Manager's next refresh. Run that
// refresh now, as a host would on its retry, before testing rendering.
async function completeDeferredRuntimeRebuild() {
  const token = (
    await readFile("/etc/latex-renderer/secrets/image-manager-token", "utf8")
  ).trim();
  const call = async (path, method = "GET") => {
    const response = await globalThis.fetch(`http://127.0.0.1:3110${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
      },
      ...(method === "POST" ? { body: "{}" } : {}),
      signal: globalThis.AbortSignal.timeout(30_000),
    });
    const body = await response.json();
    return { status: response.status, body };
  };
  // Deployment records a pending rebuild; a blocked retry keeps the Runtime.
  const deferred = (state) =>
    /^(?:A TeX Runtime rebuild is pending|Keeping the configured Runtime)/.test(
      state.lastApplyError ?? "",
    );
  const before = (await call("/v1/state")).body;
  console.log(
    JSON.stringify({
      event: "ci.deferred_runtime_rebuild.state",
      deferred: deferred(before),
      lastApplyError: before.lastApplyError ?? null,
    }),
  );
  if (!deferred(before)) return;
  const since = Date.now();
  assert(
    phaseTimeLeft() > 30_000,
    "Too little phase time to start Runtime rebuild",
  );
  // The resumed maintenance timers can briefly hold the host lock.
  const started = await retryCiMutation(async () => {
    const response = await call("/v1/refresh", "POST");
    if (response.status !== 202) {
      const code = response.body.error?.code;
      throw Object.assign(
        new Error(
          `Image Manager refresh was not accepted: ${response.status} ${code}`,
        ),
        { code },
      );
    }
    return response;
  });
  const deadline = Date.now() + Math.min(45 * 60_000, phaseTimeLeft());
  let operation;
  for (;;) {
    operation = (await call(`/v1/operations/${started.body.id}`)).body;
    const state = (await call("/v1/state")).body;
    if (
      ["failed", "succeeded"].includes(operation.status) &&
      !state.activeOperationId
    )
      break;
    if (Date.now() > deadline)
      throw new Error(
        `Deferred Runtime rebuild ${started.body.id} did not finish: ${operation.status}`,
      );
    await delay(5_000);
  }
  const after = (await call("/v1/state")).body;
  if (
    operation.status !== "succeeded" ||
    deferred(after) ||
    after.current?.runtimeImageId === before.current?.runtimeImageId
  ) {
    const error = new Error(
      `Deferred Runtime rebuild did not complete: ${JSON.stringify({ status: operation.status, error: operation.error, lastApplyError: after.lastApplyError })}`,
    );
    if (operation.status === "failed")
      error.relay = {
        since,
        until: Date.parse(operation.finishedAt),
        message: operation.error,
      };
    throw error;
  }
  console.log(
    JSON.stringify({
      event: "ci.deferred_runtime_rebuild.passed",
      runtimeImageId: after.current.runtimeImageId,
    }),
  );
}
// Node remembers where a link pointed when it resolves a module. Resolve the
// release here so that a later import uses the installed version.
async function importCurrent(path) {
  const release = await realpath("/opt/latex-renderer/current");
  return import(pathToFileURL(join(release, path)));
}
const root = await mkdtemp("/opt/latex-renderer/update-staging/bootstrap-");
const run = (cmd, args, options = {}) =>
  execFileSync(cmd, args, {
    stdio: "inherit",
    ...options,
    timeout: Math.min(options.timeout ?? 5_400_000, phaseTimeLeft(2)),
  });
function mcpbSignatureDigest(bytes) {
  const footer = Buffer.from("MCPB_SIG_END"),
    marker = Buffer.from("MCPB_SIG_V1");
  const end = bytes.length - footer.length,
    start = bytes.lastIndexOf(marker, end);
  if (
    end < 0 ||
    !bytes.subarray(end).equals(footer) ||
    start < 0 ||
    start + marker.length + 4 > end
  )
    throw new Error("Missing bounded MCPB signature in redeployment fixture");
  const offset = start + marker.length,
    size = bytes.readUInt32LE(offset);
  if (size < 1 || offset + 4 + size !== end)
    throw new Error("Invalid MCPB signature length in redeployment fixture");
  return createHash("sha256")
    .update(bytes.subarray(offset + 4, end))
    .digest("hex");
}
// Maintenance has its own short command limit and must still run during cleanup.
const maintenance = maintenancePause(execFileSync);
let settingsRoot;
async function runUpdate() {
  // Check the actual mapping and system trust on every boot, without using
  // any API budget. The relay rejects this path locally.
  const probe = await globalThis.fetch("https://api.github.com/ci-probe", {
    redirect: "error",
    signal: globalThis.AbortSignal.timeout(5000),
  });
  await probe.body?.cancel();
  assert.equal(probe.status, 403);
  assert.equal(probe.headers.get("x-ci-relay"), "denied");
  const stage =
    transitionHost || stableHost
      ? (await import("./test-hosts/transition-stage.mjs")).stage
      : async () => {};
  await stage("candidate-verification");
  const attestationBundle = join(root, "candidate-attestation.jsonl");
  for (const [path, maximum] of [
    [input, 1024 ** 3],
    [proofInput, 8 * 1024 ** 2],
  ]) {
    const file = await lstat(path);
    if (!file.isFile() || file.size < 1 || file.size > maximum)
      throw new Error("Unbounded CI release input");
  }
  // CI inputs become private root-owned bytes before any verification or use.
  const artifact = await stageCandidateArchive(root, input, tag);
  await copyAsCaller(proofInput, attestationBundle);
  const pin = {
    artifact,
    tag,
    commit,
    digest,
    attestationBundle,
    sourceRef: validationSourceRef,
  };
  let handoff;
  if (
    transitionHost &&
    (process.env.HTTPS_PREDECESSOR_ID ||
      process.env.HTTPS_BUILDS_DIGEST ||
      servingGuest === "true" ||
      (await readdir("/assets")).includes("https-predecessor"))
  ) {
    await stage("https-builds-verification");
    const { verifyTransitionBuilds } =
      await import("./test-hosts/https-builds-guest.mjs");
    handoff = await verifyTransitionBuilds(root, pin, input, proofInput);
  } else {
    await (
      validationSourceRef ? verifyCiValidationArtifact : verifyCiReleaseArtifact
    )(pin);
  }
  run("/usr/bin/tar", [
    "-xzf",
    artifact,
    "--no-same-owner",
    "--no-same-permissions",
    "-C",
    root,
  ]);
  const candidate = join(root, serverDirectory(tag.slice(1)));
  const target = {
    ...pin,
    version: tag.slice(1),
    source: candidate,
  };
  const httpsBuilds = await handoff?.(target);
  // Recreate both /run barriers on every boot, including resumed Apply.
  // Historical releases schedule the bootstrap directly after ten seconds;
  // creating this drop-in only after owner/render smoke leaves a live job
  // able to consume the candidate while the next assembly is being prepared.
  const activationDropIn =
    "/run/systemd/system/latex-renderer-updater-activate.service.d";
  await mkdir(activationDropIn, { recursive: true });
  await writeFile(
    join(activationDropIn, "90-ci-explicit-activation.conf"),
    "[Unit]\nConditionPathExists=!/etc/latex-renderer-ci-host.json\n",
    { mode: 0o644 },
  );
  if (predecessor || legacy) {
    const restartDropIn =
      "/run/systemd/system/latex-renderer-update-manager-restart-.service.d";
    await mkdir(restartDropIn, { recursive: true });
    // Historical controllers also schedule a controller-only restart after apply.
    await copyFile(
      join(activationDropIn, "90-ci-explicit-activation.conf"),
      join(restartDropIn, "90-ci-explicit-activation.conf"),
    );
  }
  run("/usr/bin/systemctl", ["daemon-reload"]);
  if (transitionHost && process.env.TRANSITION_PHASE !== "pause") {
    const { resumeTransition } = await import("./test-hosts/transition.mjs");
    return resumeTransition({
      root,
      run,
      target,
      httpsBuilds,
      maintenance,
      completeDeferredRuntimeRebuild,
    });
  }
  await stage("publication");
  // Use the signed candidate's actual publication code on a tiny private
  // tmpfs. This never fills the runner filesystem or changes a live release.
  run("/usr/local/bin/node", [
    join(candidate, "deploy/ci/release-publication-e2e.mjs"),
  ]);
  // Exercise the candidate's actual extraction module under the controller's
  // seccomp/mount/user restrictions, not only the root E2E deployment helper.
  run("/usr/local/bin/node", [
    join(candidate, "deploy/ci/restricted-release-extraction.mjs"),
  ]);
  const helper = await import(
    pathToFileURL(join(candidate, "deploy/scripts/update-manager-helper.mjs"))
  );
  const deployUser = process.env.SUDO_USER;
  if (
    !deployUser ||
    deployUser === "root" ||
    !/^[a-z_][a-z0-9_-]*$/.test(deployUser)
  )
    throw new Error("Missing CI deployment user");
  const identity = {
    deployUser,
    uid: execFileSync("id", ["-u", deployUser], { encoding: "utf8" }).trim(),
    gid: execFileSync("id", ["-g", deployUser], { encoding: "utf8" }).trim(),
  };
  const deploy = async (
    source,
    release,
    initialInstall,
    deployer = helper,
    publishedMcpbRoot = null,
  ) => {
    const manifest = await deployer.verifyExtractedRelease(release, source);
    const stage = await mkdtemp("/opt/latex-renderer/update-staging/initial-");
    try {
      const assembly = await deployer.buildBootstrapRelease(
        stage,
        source,
        manifest.packageManager,
        identity,
        undefined,
        {
          artifact:
            source === candidate
              ? artifact
              : join(dirname(source), serverArchive(release.version)),
        },
      );
      if (source === candidate && deployer === helper)
        await verifyRuntimeAssembly({
          assembly,
          stage,
          identity,
          run,
          rehydrate: process.env.CI_UPDATE_BASELINE === "installed",
        });
      const builtMcpb =
        release.tag === tag && process.env.CI_UPDATE_BASELINE === "installed"
          ? JSON.parse(
              await readFile(join(assembly, "client-dist/mcpb.json"), "utf8"),
            )
          : null;
      if (builtMcpb)
        builtMcpb.signatureDigest = mcpbSignatureDigest(
          await readFile(
            join(
              assembly,
              "client-dist",
              `latex-renderer-local-${release.version}.mcpb`,
            ),
          ),
        );
      if (publishedMcpbRoot)
        builtMcpb.privateHandoff = await verifyPrivateMcpbHandoff({
          assembly,
          stage,
          publishedRoot: publishedMcpbRoot,
          identity,
        });
      // The helper streams the deploy script's error to stdout and throws
      // only its exit status. Keep a bounded tail in memory for classification.
      const write = process.stdout.write;
      const since = Date.now();
      let tail = "";
      process.stdout.write = function (chunk, ...args) {
        tail = (tail + chunk).slice(-4096);
        return write.call(this, chunk, ...args);
      };
      if (initialInstall) process.env.NODE_USE_SYSTEM_CA = "1";
      try {
        await deployer.deploySealedAssembly(
          assembly,
          stage,
          release,
          manifest,
          initialInstall,
        );
      } catch (error) {
        const exit = /exited with code ([1-9]\d*)$/.exec(error.message);
        if (exit)
          error.relay = {
            since,
            until: Date.now(),
            message: deploymentFailure(tail, exit[1]),
          };
        throw error;
      } finally {
        process.stdout.write = write;
        if (initialInstall) delete process.env.NODE_USE_SYSTEM_CA;
      }
      await maintenance.deployed(source === candidate);
      return builtMcpb;
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  };
  const oldStage = join(root, "baseline");
  await mkdir(oldStage);
  const [candidateManifest, candidatePolicy] =
    await readUpdateBuildPolicy(candidate);
  const historicalTag = `v${[1, 3, 4].join(".")}`;
  const historical = legacy
    ? {
        ...(await downloadPublishedRelease(
          historicalTag,
          await mkdtemp(join(root, "historical-")),
        )),
        tag: historicalTag,
      }
    : null;
  const requestedBaseline = updateBaselineTag(
    variant,
    process.arch,
    predecessorTag,
  );
  const transitionTag = updateTransitionTag(
    variant,
    requestedBaseline,
    candidateManifest,
    candidatePolicy,
  );
  const installedApply = predecessor || legacy;
  const policyTag = `v${[1, 7, 4].join(".")}`;
  const policyHop =
    installedApply &&
    managedRelease(candidateManifest.version) &&
    (transitionTag ?? requestedBaseline) === `v${[1, 7, 3].join(".")}`
      ? await downloadPublishedRelease(
          policyTag,
          await mkdtemp(join(root, "policy-")),
        )
      : null;
  const transition = transitionTag
    ? { tag: transitionTag, stage: join(root, "transition") }
    : undefined;
  if (transition) await mkdir(transition.stage);
  const seedTag = predecessorSeedTag(variant);
  const seedStage = seedTag ? join(root, "seed") : null;
  if (seedStage) await mkdir(seedStage);
  await stage("baseline-download");
  const { baseline, baselineTag, intermediate, seed } =
    await acquireUpdateBaseline(
      {
        variant,
        architecture: process.arch,
        stage: oldStage,
        predecessorTag,
        transition,
        run,
        ...(seedTag ? { seed: { tag: seedTag, stage: seedStage } } : {}),
      },
      {
        activateHttps: async (run, baseline) => {
          if (predecessor)
            await writeFile(
              ciProxyPath,
              await readStandaloneProxy(baseline.source),
            );
          await activateStandaloneHttps(run);
        },
      },
    );
  assert.equal(baselineTag, requestedBaseline);
  if (currentStable)
    assert(seed, "current-stable requires the published transition seed");
  if (transitionHost) {
    const { baseline: pin } = await import("./test-hosts/transition.mjs");
    const archive = join(oldStage, serverArchive(baseline.version));
    const hash = createHash("sha256")
      .update(await readFile(archive))
      .digest("hex");
    if (
      baselineTag !== pin.tag ||
      baseline.commit !== pin.commit ||
      "sha256:" + hash !== pin.digest
    )
      throw new Error("Unexpected published transition baseline");
  }
  if (intermediate) {
    const [manifest, policy] = await readUpdateBuildPolicy(intermediate.source);
    if (
      manifest.tag !== transitionTag ||
      manifest.version !== intermediate.version ||
      manifest.commit !== intermediate.commit
    )
      throw new Error(
        "Signed transition release identity does not match its published tag",
      );
    updateTransitionTag(variant, baselineTag, manifest, policy);
  }
  if (predecessor) await seedPredecessorSettings();
  await stage("classic-deploy");
  await maintenance.pause();
  const hostChecks = stableHost
    ? await (
        await import("./test-hosts/stable-host.mjs")
      ).stableHostChecks({
        run,
        target,
        maintenance,
        baseline: { ...baseline, tag: baselineTag },
      })
    : undefined;
  await deploy(
    (seed ?? baseline).source,
    seed ? { ...seed, tag: seedTag } : { ...baseline, tag: baselineTag },
    true,
  );
  const { UpdaterSlots, updaterEnvelope } = await import(
    pathToFileURL(join(candidate, "deploy/scripts/updater-slots.mjs"))
  );
  const slots = new UpdaterSlots("/opt/latex-renderer/updater", 0);
  const bootstrap =
    "/opt/latex-renderer/updater/bootstrap-v1/updater-bootstrap.mjs";
  const activateUpdater = () =>
    retryCiMutation(() =>
      run("/usr/local/bin/node", [bootstrap, "activate"], {
        stdio: ["ignore", "inherit", "pipe"],
        encoding: "utf8",
      }),
    );
  if (seed) {
    await stage("baseline-update");
    // Use the installed update path, including the target's own preflight
    // and Updater bootstrap for the first managed application.
    await applyWithInstalledController({
      slots,
      run,
      from: { ...seed, tag: seedTag },
      release: {
        ...baseline,
        tag: baselineTag,
        artifact: join(oldStage, serverArchive(baseline.version)),
        attestationBundle: join(oldStage, "attestation.jsonl"),
      },
      // v1.7.2 verifies its published client assets over the CI HTTPS host.
      historicalHop: !currentStable,
      automatic: transitionHost,
    });
    await maintenance.deployed();
    // Preflight and bootstrap already activated Stable before its first Apply.
    if (!currentStable) await activateUpdater();
    verifyControllerIdentity(
      await waitForInstalledController(await installedController()),
      { ...baseline, tag: baselineTag },
      (await slots.state()).current,
    );
    console.log(
      JSON.stringify({
        event: "ci.predecessor_reached_by_update",
        seed: seedTag,
        predecessor: baselineTag,
      }),
    );
  }
  let previousRelease = baseline;
  if (historical) {
    try {
      await lstat(bootstrap);
      throw new Error("Historical baseline already has the bootstrap");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }

    const call = await installedController();
    if (
      (await waitForInstalledController(call)).installed?.version !==
      baseline.version
    )
      throw new Error("Historical controller is not serving the baseline");
    // The historical helper runs the public checks in a transient service.
    const helperDropIn = "/run/systemd/system/run-.service.d";
    const caDropIn = join(helperDropIn, "90-ci-system-ca.conf");
    await mkdir(helperDropIn, { recursive: true });
    await writeFile(caDropIn, "[Service]\nEnvironment=NODE_USE_SYSTEM_CA=1\n", {
      mode: 0o644,
      flag: "wx",
    });
    try {
      run("/usr/bin/systemctl", ["daemon-reload"]);
      // Only this hop reaches api.github.com from an installed Updater. Later
      // hops resolve their pinned release through the sealed fixture transport.
      await requireAppliedOperation({
        call,
        release: historical,
        timeoutMs: 35 * 60_000,
        // Host maintenance timers take the same mutation lock.
        lockBusyRetryMs: 60_000,
      });
    } finally {
      await rm(caDropIn);
      run("/usr/bin/systemctl", ["daemon-reload"]);
    }
    await maintenance.deployed();
    await lstat(bootstrap);
    await activateUpdater();
    const { state: selection } = await verifySelectedUpdater(slots, historical);
    verifyControllerIdentity(
      await waitForInstalledController(await installedController()),
      historical,
      selection.current,
      { legacy: true },
    );
    previousRelease = historical;
  }
  // A published transition driver can stop dedicated ingress without restoring
  // it for its public checks. Keep the external listener for that historical
  // hop, then exercise the exact v1.7.2 setup output against the candidate.
  const installManagedIngress = () =>
    installPredecessorManagedIngress(baseline.source, run, { environmentPath });
  let managedIngress =
    managedOnly && !intermediate ? await installManagedIngress() : null;
  // Predecessor recovery and the installed rollback check both return to the
  // release that was active before the candidate update.
  const baselineRoot =
    predecessor || variant === "installed"
      ? await realpath("/opt/latex-renderer/current")
      : null;
  const runningUpdater = async (release) =>
    (await verifySelectedUpdater(slots, release)).updater;
  const updaterHelper = (updater) =>
    import(
      pathToFileURL(
        join(updater.root, "deploy/scripts/update-manager-helper.mjs"),
      )
    );
  let candidateDeployer = helper;
  let baselineUpdater;
  if (useInstalledUpdater || ["installed", "native-arm64"].includes(variant)) {
    baselineUpdater = await runningUpdater(baseline);
    // Exercise the verified installed helper and its own deployment tools.
    if (useInstalledUpdater && !predecessor)
      candidateDeployer = await updaterHelper(baselineUpdater);
    const installedBootstrap = await readFile(
      "/opt/latex-renderer/updater/bootstrap-v1/published-release.mjs",
    );
    if (
      !installedBootstrap.equals(
        await readFile(
          join(baseline.source, "deploy/scripts/published-release.mjs"),
        ),
      )
    )
      throw new Error(
        "Baseline bootstrap was replaced before candidate update",
      );
  }
  // Releases from v1.7.4 through v1.7.8 create the first Runtime of a direct
  // deployment without the saved languages. Apply them as an operator would.
  const images = JSON.parse(
    await readFile(
      "/var/lib/latex-renderer-image-manager/state.json",
      "utf8",
    ).catch((error) => {
      if (error.code === "ENOENT") return "{}";
      throw error;
    }),
  );
  if (
    images.current &&
    images.desired.languages.some(
      (name) => !images.current.languages?.includes(name),
    )
  ) {
    await stage("baseline-languages");
    run("/usr/local/bin/node", [
      "/opt/latex-renderer/current/deploy/scripts/reconcile-managed-runtime.mjs",
    ]);
  }
  await stage("baseline-smoke");
  await hostChecks?.configureBaseline();
  // Persist a real owner, DB record and storage data before candidate update.
  const password = "/etc/latex-renderer/ci/password";
  await writeFile(password, randomBytes(32).toString("base64url"), {
    mode: 0o600,
  });
  const adminEnv = {
    ...process.env,
    DATABASE_PATH: "/var/lib/latex-renderer/renderer.sqlite3",
    API_KEY_PEPPER_FILE: "/etc/latex-renderer/secrets/api-key-pepper",
    AUTH_PASSWORD_PEPPER_FILE:
      "/etc/latex-renderer/secrets/auth-password-pepper",
  };
  run(
    "/usr/local/bin/node",
    [
      "/opt/latex-renderer/current/apps/admin-local/dist/index.js",
      "bootstrap",
      "--auth-mode",
      "password",
      "--display-name",
      "Release E2E owner",
      "--login-name",
      "release-e2e",
      "--password-file",
      password,
    ],
    { env: adminEnv, stdio: "pipe" },
  );
  const data = randomBytes(32).toString("hex"),
    sentinel = "/var/lib/latex-renderer/storage/update-e2e-sentinel";
  await writeFile(sentinel, data, { mode: 0o640 });
  run("/usr/bin/chown", ["latex-renderer:latex-renderer", sentinel]);
  run("/usr/bin/env", smokeArgs);
  const fixture = predecessor
    ? readPredecessorFixture(await expectedSchema(baseline.source))
    : null;
  if (fixture) await verifyPredecessorFixture(fixture, fixture.schema);
  const compactOrigin = variant === "compact-origin";
  let compactControllerPid;
  let compactControllerReady;
  let originalIdleLines = [];
  if (
    compactOrigin ||
    (transitionHost && process.env.TRANSITION_MODE === "compact") ||
    (stableHost && process.env.TRANSITION_MODE === "compact")
  ) {
    await stage("compact-reconcile");
    const path = "/etc/latex-renderer/renderer.env";
    const settings = {
      HTTP_IDLE_ENABLED: "true",
      HTTP_IDLE_TIMEOUT_SECONDS: "900",
      WORKER_IDLE_ENABLED: "true",
      WORKER_IDLE_TIMEOUT_SECONDS: "900",
      RENDERER_RUNTIME_MODE: "compact",
      MANAGER_IDLE_TIMEOUT_SECONDS: "900",
    };
    const before = await readFile(path, "utf8");
    originalIdleLines = before
      .split("\n")
      .filter((line) => Object.hasOwn(settings, line.split("=", 1)[0]));
    await writeFile(
      path,
      before
        .split("\n")
        .filter((line) => !Object.hasOwn(settings, line.split("=", 1)[0]))
        .join("\n") +
        "\n" +
        Object.entries(settings)
          .map(([key, value]) => `${key}=${value}`)
          .join("\n") +
        "\n",
    );
    await retryCiMutation(() =>
      run(
        "/usr/local/bin/node",
        [
          "/opt/latex-renderer/current/deploy/scripts/http-services.mjs",
          "reconcile",
        ],
        { stdio: "pipe" },
      ),
    );
    await maintenance.pause(["worker-reconcile", "engine-idle"]);
    // The real installed an inherited listener before the
    // upgrade. Its live service is deliberately not stopped by the CI driver.
    const call = await installedController();
    compactControllerReady = () => waitForInstalledController(call);
    await compactControllerReady();
    for (const unit of [
      "latex-renderer-update-manager.service",
      "latex-renderer-update-manager.socket",
    ])
      if (
        run("/usr/bin/systemctl", ["is-active", unit], {
          encoding: "utf8",
          stdio: "pipe",
        }).trim() !== "active"
      )
        throw new Error(
          "Compact baseline must retain both the live controller and listener",
        );
    compactControllerPid = readCompactControllerPid();
  }
  if (currentStable) {
    const { updateFromCurrentStable } = await import("./current-stable.mjs");
    return updateFromCurrentStable({
      root,
      run,
      slots,
      target,
      maintenance,
      completeDeferredRuntimeRebuild,
      baseline: { ...baseline, tag: baselineTag },
      activationDropIn,
      fixture,
      passwordFile: password,
      data,
      sentinel,
      hostChecks,
    });
  }
  if (transitionHost) {
    const { pauseTransition } = await import("./test-hosts/transition.mjs");
    return pauseTransition({
      run,
      target,
      httpsBuilds,
      slots,
      fixture,
      data,
      maintenance,
      baseline: {
        ...baseline,
        tag: baselineTag,
        artifact: join(oldStage, serverArchive(baseline.version)),
        attestationBundle: join(oldStage, "attestation.jsonl"),
      },
    });
  }
  if (predecessor) maintenance.resume();
  const predecessorHost = predecessor
    ? await capturePredecessorHost({
        root,
        run,
        baselineSource: baseline.source,
        pinnedBaseline: variant === "predecessor" || managedOnly,
      })
    : null;
  if (predecessor) await maintenance.pause();
  // This disposable host drives activation synchronously. Prevent the signed
  // driver's delayed systemd job from racing our positive/negative fixtures.
  // Activation and recovery still take the shared host lock.
  // Model a genuinely upgraded host, not just a fresh host provisioned using
  // candidate install-host.sh. Old OS policy can survive multiple releases and
  // undo the controller ownership when tmpfiles runs again after deployment.
  const tmpfilesPath = "/etc/tmpfiles.d/latex-renderer-image-manager.conf";
  const legacyTmpfiles = (await readFile(tmpfilesPath, "utf8"))
    .split("\n")
    .filter((line) => !line.includes("/update-manager"))
    .join("\n");
  await writeFile(
    tmpfilesPath,
    `${legacyTmpfiles}\nd /var/lib/latex-renderer/update-manager 0750 root latex-renderer -\nd /var/lib/latex-renderer/update-manager/staging 0750 root latex-renderer -\nd /var/lib/latex-renderer/update-manager/operations 0750 root latex-renderer -\ne /var/lib/latex-renderer/update-manager/staging - - - 1d\ne /var/lib/latex-renderer/update-manager/operations - - - 30d\n`,
  );
  function readCompactControllerPid() {
    const pid = run(
      "/usr/bin/systemctl",
      [
        "show",
        "--property=MainPID",
        "--value",
        "latex-renderer-update-manager.service",
      ],
      { encoding: "utf8", stdio: "pipe" },
    ).trim();
    if (!/^[1-9]\d*$/.test(pid))
      throw new Error("Missing compact controller PID");
    return pid;
  }
  const verifyCompactController = async () => {
    if (!compactOrigin) return;
    if (readCompactControllerPid() !== compactControllerPid)
      throw new Error(
        "Host preparation stopped the live self-update controller",
      );
    await compactControllerReady();
  };
  const { RecoveryStore } = await import(
    pathToFileURL(join(candidate, "deploy/scripts/update-recovery.mjs"))
  );
  const retention = fixture ? await configurePredecessorRecovery() : undefined;
  const recovery = new RecoveryStore(
    "/var/lib/latex-renderer-update-recovery",
    retention,
  );
  const fromLegacyController = (release) =>
    release.version === historical?.version;
  let firstRecovery;
  const checkRecovery = async (release, databaseBefore) => {
    if ((await readFile(sentinel, "utf8")) !== data)
      throw new Error("Storage was not preserved");
    // v1.3.4 did not create full recovery points. The later installed
    // controller and predecessor cases still require an actual snapshot.
    if (fromLegacyController(release)) return;
    const options = { root, recovery, release, databaseBefore, data, run };
    const { recovered, retained } = await verifyUpdateRecoveryPoint(options);
    if (fixture && release === baseline) {
      await verifyPredecessorFixture(
        fixture,
        fixture.schema,
        join(recovered, "renderer.sqlite3"),
      );
      firstRecovery = { ...options, retained };
    }
    await rm(recovered, { recursive: true, force: true });
  };
  const candidateRelease = { version: tag.slice(1), tag, commit };
  const verifyRetainedProxyContent = async () => {
    const { zipFiles } = await importCurrent(
      "packages/renderer-core/dist/source-archive.js",
    );
    const filePath = "chapters/日本語.tex";
    const file = Buffer.from(
      `% update gate ${randomBytes(16).toString("hex")}\r\n日本語\r\n`,
    );
    const archive = await zipFiles([{ path: filePath, bytes: file }], {
      maxArchiveBytes: 4096,
      maxExtractedBytes: 4096,
      maxFileBytes: 4096,
      maxFiles: 1,
      maxEntries: 1,
      maxDepth: 4,
      maxNameLength: 200,
    });
    const smokeKey = (...args) =>
      run(
        "/usr/local/bin/node",
        [
          "/opt/latex-renderer/current/apps/admin-local/dist/index.js",
          "smoke-key",
          ...args,
        ],
        { env: adminEnv, stdio: "pipe" },
      ).toString("utf8");
    const { token, keyId, serviceAccountId } = JSON.parse(
      smokeKey("create", "--owner-id", fixture.owner.id, "--yes"),
    );
    try {
      await verifyPredecessorProxyContent({ token, archive, filePath, file });
    } finally {
      smokeKey(
        "revoke",
        "--key-id",
        keyId,
        "--service-account",
        serviceAccountId,
        "--yes",
      );
    }
  };
  const apply = async (release, source, pins) => {
    const databaseBefore = readRecoveryDatabase(undefined, fixture?.job.id);
    const legacyController = fromLegacyController(previousRelease);
    const applyInstalled = () =>
      applyWithInstalledController({
        slots,
        run,
        from: { ...previousRelease, tag: `v${previousRelease.version}` },
        release: { ...release, ...pins, source },
        historicalHop:
          legacyController ||
          source === intermediate?.source ||
          source === policyHop?.source,
        legacy: legacyController,
        receiptTransition:
          release.version === candidateManifest.version &&
          candidateManifest.minimumApplicationVersion !== undefined &&
          previousRelease.version ===
            candidateManifest.buildReceiptTransitionVersion,
      }).then(() => maintenance.deployed(source === candidate));
    if (predecessor) {
      const proxy = managedIngress ?? predecessorHost.proxy;
      if (managedIngress !== null) {
        await assertRetainedManagedIngress(managedIngress);
        await applyInstalled();
        await assertRetainedManagedIngress(managedIngress);
        run("/usr/bin/systemctl", [
          "is-active",
          "--quiet",
          "latex-renderer-ingress.service",
        ]);
      } else {
        await applyWithPredecessorProxy(proxy, applyInstalled);
      }
      if (
        release.version === candidateRelease.version &&
        (managedOnly || variant === "predecessor")
      ) {
        const trustKey = "STANDALONE_TRUST_LOOPBACK_PROXY";
        const environment = await readFile(environmentPath, "utf8");
        if (Object.hasOwn(parseEnv(environment), trustKey))
          throw new Error(
            "The predecessor fixture must start without a loopback trust setting",
          );
        const restartRenderer = () =>
          run("/usr/local/bin/node", [
            "/opt/latex-renderer/current/deploy/scripts/http-services.mjs",
            "restart",
            "latex-renderer-api.service",
          ]);
        restartRenderer();
        const cookie = await verifyRestoredOwnerLogin({
          passwordFile: password,
          fixture,
        });
        const response = await globalThis.fetch(
          `https://${ciHostname}/admin/api/v1/system/status`,
          {
            headers: { Cookie: cookie },
            redirect: "error",
            signal: globalThis.AbortSignal.timeout(15_000),
          },
        );
        if (response.status !== 200)
          throw new Error(
            `Unable to read Admin status through the retained proxy: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`,
          );
        const { reverseProxyWarning } = await response.json();
        if (reverseProxyWarning?.code !== "REVERSE_PROXY_OUTDATED")
          throw new Error(
            "Admin status did not warn about the retained v1.7.2 routes",
          );
        await verifyRetainedProxyRateLimit({ sharedBudget: true });
        try {
          // Both predecessor proxy templates overwrite the client-IP header.
          const separator = environment.endsWith("\n") ? "" : "\n";
          await writeFile(
            environmentPath,
            `${environment}${separator}${trustKey}=true\n`,
          );
          restartRenderer();
          await verifyRetainedProxyRateLimit({ sharedBudget: false });
        } finally {
          await writeFile(environmentPath, environment);
          restartRenderer();
        }
      }
      await verifyPredecessorProxyRoutes(
        proxy,
        await readStandaloneProxy(source),
        {
          predecessorVersion: baseline.version,
          releaseVersion: release.version,
        },
      );
      await verifyRetainedProxyContent();
    } else if (legacy) {
      await applyInstalled();
    } else {
      await deploy(source, release, false, candidateDeployer);
    }
    return databaseBefore;
  };
  if (intermediate) {
    const databaseBefore = await apply(
      { ...intermediate, tag: transitionTag },
      intermediate.source,
      {
        artifact: join(transition.stage, serverArchive(intermediate.version)),
        attestationBundle: join(transition.stage, "attestation.jsonl"),
      },
    );
    await verifyCompactController();
    await checkRecovery(previousRelease, databaseBefore);
    if (fixture)
      await verifyPredecessorFixture(
        fixture,
        await expectedSchema(intermediate.source),
      );
    await activateUpdater();
    const transitionUpdater = await runningUpdater(intermediate);
    if (predecessor || legacy) {
      verifyControllerIdentity(
        await waitForInstalledController(await installedController()),
        { ...intermediate, tag: transitionTag },
        (await slots.state()).current,
      );
    } else {
      candidateDeployer = await updaterHelper(transitionUpdater);
    }
    previousRelease = intermediate;
    if (compactOrigin) {
      await compactControllerReady();
      compactControllerPid = readCompactControllerPid();
    }
  }
  // The receipt transition ends on v1.7.3. Reach the published policy
  // layout with its installed controller before running guarded preflight.
  if (policyHop) {
    const stable = target.version.split("-rc.")[0];
    await checkAutomaticPolicy(
      run,
      { ...target, version: stable, tag: "v" + stable },
      "unavailable",
    );
    await (
      await installedController()
    )("/v1/policy", { channel: "stable", mode: "notify" });
    const stage = dirname(policyHop.source);
    const before = await apply(
      { ...policyHop, tag: policyTag },
      policyHop.source,
      {
        artifact: join(stage, serverArchive(policyHop.version)),
        attestationBundle: join(stage, "attestation.jsonl"),
      },
    );
    await checkRecovery(previousRelease, before);
    await activateUpdater();
    await runningUpdater(policyHop);
    previousRelease = policyHop;
  }
  if (managedOnly && intermediate) {
    managedIngress = await installManagedIngress();
    predecessorHost.savedEnvironment = managedIngressFixtureEnvironment(
      predecessorHost.savedEnvironment,
    );
    // v1.7.2 had no dedicated listener in its active-unit capture for this
    // historical first hop. Start it explicitly when exercising rollback.
  }
  const legacyPath = "/run/latex-renderer/mutation.lock";
  const mutationPath = "/run/latex-renderer-mutation/mutation.lock";
  const mutationBefore = await lstat(legacyPath);
  // Synthetic direct helpers lack the installed controller's operation lease.
  // This disposable host explicitly takes one before handing off to the policy.
  if (!installedApply && candidateDeployer === helper) {
    const { installHostMutationPolicy } = await import(
      pathToFileURL(join(candidate, "deploy/scripts/host-mutation-policy.mjs"))
    );
    const { acquireMutationLockOnHandle } = await import(
      pathToFileURL(join(candidate, "deploy/scripts/mutation-lock.mjs"))
    );
    const lock = await acquireMutationLockOnHandle(await open(legacyPath, "r"));
    try {
      await installHostMutationPolicy(candidate, { fd: lock.fd });
    } finally {
      await lock.release();
    }
  }
  const databaseBefore = await apply(candidateRelease, candidate, {
    artifact,
    digest,
    attestationBundle,
    sourceRef: validationSourceRef,
  });
  const mutationAfter = await lstat(mutationPath);
  const mutationDirectory = await lstat("/run/latex-renderer-mutation");
  if (
    mutationBefore.dev !== mutationAfter.dev ||
    mutationBefore.ino !== mutationAfter.ino ||
    mutationAfter.uid !== 0 ||
    mutationAfter.nlink !== 1 ||
    (mutationAfter.mode & 0o7777) !== 0o440 ||
    mutationDirectory.uid !== 0 ||
    (mutationDirectory.mode & 0o7777) !== 0o750
  )
    throw new Error(
      "Application upgrade did not preserve the host mutation lock",
    );
  run("/usr/sbin/runuser", [
    "-u",
    "latex-renderer-update",
    "--",
    "/usr/local/bin/node",
    "--input-type=module",
    "-e",
    `import assert from "node:assert/strict";
     import {open} from "node:fs/promises";
     import {acquireMutationLock} from ${JSON.stringify("file:///opt/latex-renderer/updater/bootstrap-v1/mutation-lock.mjs")};
     await assert.rejects(open(${JSON.stringify(mutationPath)}, "r+"), {code: "EACCES"});
     const lock = await acquireMutationLock();
     await lock.release();`,
  ]);
  await verifyCompactController();
  const {
    rendererOutputSettings,
    readRendererOutputState,
    rendererOutputDiskLocation,
    rendererScopedDiskLocation,
    rendererOutputReportedState,
    rendererOutputStatus,
  } = await importCurrent("deploy/scripts/renderer-output-settings.mjs");
  const { assertRendererOutputDisk } = await importCurrent(
    "apps/renderer-worker/dist/renderer-output.js",
  );
  const outputEnvironment = parseEnv(await readFile(environmentPath, "utf8"));
  const state = readRendererOutputState();
  if (!state)
    throw new Error("The upgraded host did not record output storage");
  const { outputDisk, configuredMode, maxOutputBytes, maxOutputFileCount } =
    rendererOutputSettings(outputEnvironment);
  const disk =
    rendererScopedDiskLocation(state) ??
    rendererOutputDiskLocation(state, outputEnvironment.STORAGE_ROOT);
  if (state.configuredMode !== configuredMode)
    throw new Error(
      "The upgraded host recorded the wrong configured output mode",
    );
  if (state.lastVerification?.source !== "host")
    throw new Error("The upgraded host did not record output preparation");
  if (outputDisk && disk) {
    assertRendererOutputDisk(
      { ...outputDisk, ...disk },
      {
        maxOutputBytes,
        maxOutputFileCount,
        seccompProfile: outputEnvironment.RENDERER_SECCOMP_PROFILE,
      },
    );
    if (state.lastVerification.result !== "pending")
      throw new Error(
        "The upgraded host did not record pending Worker verification",
      );
  } else if (
    state.backend !== "monitored" ||
    state.lastVerification.result !== "monitoring" ||
    !state.fallbackReason
  )
    throw new Error("The upgraded host reported an unexpected output backend");
  // Imports and resolved source paths cannot expose a silent CLI no-op.
  // Exercise the actual current alias used by configure-host-access and both
  // checked hosting modes, without changing this standalone host's config.
  const planCli =
    "/opt/latex-renderer/current/deploy/scripts/validate-production-profile.mjs";
  const hostPlan = JSON.parse(
    execFileSync(
      "/usr/local/bin/node",
      [planCli, "/etc/latex-renderer/renderer.env", "--plan"],
      { encoding: "utf8", timeout: 30_000 },
    ),
  );
  for (const deploymentMode of ["cloudflare", "standalone"]) {
    const result = execFileSync(
      "/usr/local/bin/node",
      [
        planCli,
        "--plan-field",
        "deploymentMode",
        JSON.stringify({ ...hostPlan, deploymentMode }),
      ],
      { encoding: "utf8", timeout: 30_000 },
    );
    if (result !== `${deploymentMode}\n`)
      throw new Error("Production plan CLI was not executed through current");
  }
  if (
    !(await readFile(tmpfilesPath)).equals(
      await readFile(
        join(candidate, "deploy/tmpfiles.d/latex-renderer-image-manager.conf"),
      ),
    )
  )
    throw new Error(
      "Application upgrade did not migrate legacy tmpfiles policy",
    );
  run("/usr/bin/systemd-tmpfiles", ["--create", tmpfilesPath]);
  const controllerIdentity = ["-u", "-g"].map((option) =>
    Number(
      execFileSync("id", [option, "latex-renderer-update"], {
        encoding: "utf8",
      }).trim(),
    ),
  );
  for (const [suffix, mode] of [
    ["", 0o750],
    ["/operations", 0o750],
    ["/staging", 0o700],
  ]) {
    const info = await lstat(`/var/lib/latex-renderer/update-manager${suffix}`);
    if (
      !info.isDirectory() ||
      info.uid !== controllerIdentity[0] ||
      info.gid !== controllerIdentity[1] ||
      (info.mode & 0o777) !== mode
    )
      throw new Error(
        "OS tmpfiles pass reverted controller directory ownership/mode",
      );
  }
  const firstManaged =
    installedApply &&
    managedRelease(candidateRelease.version) &&
    !managedRelease(previousRelease.version);
  let barrierPassed = false;
  if (firstManaged) {
    const { state } = await verifySelectedUpdater(slots, candidateRelease);
    if (state.candidate)
      throw new Error("Standalone Updater was nominated again");
  } else {
    // The direct deployment lanes and later installed updates nominate
    // a different target. Require the full delayed-commit rehearsal there.
    try {
      await verifyActivationCommitBarrier(slots, candidateRelease);
      barrierPassed = true;
    } finally {
      console.log(
        JSON.stringify({
          event: "ci.updater_activation_rehearsal",
          baseline: variant,
          outcome: barrierPassed ? "passed" : "failed",
        }),
      );
    }
  }
  if (variant === "previous-stable" && !barrierPassed)
    throw new Error("The previous stable lane requires a nomination rehearsal");
  const active = await slots.state(),
    installed = await slots.verify(active.current);
  if (
    active.pending ||
    installed.envelope.version !== tag.slice(1) ||
    installed.envelope.commit !== commit ||
    !active.previous
  )
    throw new Error("Independent Updater cutover did not finish");
  await verifyInstalledEnvelope(candidate, installed);
  const verifyCandidateController = async () => {
    const state = await waitForInstalledController(await installedController());
    verifyControllerIdentity(state, candidateRelease, active.current);
    if (firstManaged) {
      const switched = state.policyEvents?.some(
        (event) => event.cause === "preflight",
      );
      assert.equal(state.policy.mode, switched ? "automatic" : "notify");
    }
  };
  await checkRecovery(previousRelease, databaseBefore);
  await verifyCandidateController();
  if (fixture) {
    const schema = await expectedSchema(candidate);
    await verifyPredecessorFixture(fixture, schema);
    const liveRelease = JSON.parse(
      await readFile(
        "/opt/latex-renderer/current/.latex-renderer-release.json",
        "utf8",
      ),
    );
    if (liveRelease.tag !== tag || liveRelease.commit !== commit)
      throw new Error(
        "Installed application differs from the verified candidate",
      );
    console.log(
      JSON.stringify({
        event: "ci.predecessor_update.passed",
        baselineTag,
        tag,
        commit,
        digest,
        schema,
      }),
    );
  }
  const { updaterStatus } = await import(
    pathToFileURL(join(installed.root, "deploy/scripts/updater-status.mjs"))
  );
  if (
    (await updaterStatus({ slots, runningRoot: installed.root })).status !==
    "ready"
  )
    throw new Error("Committed controller is not reported ready");
  const owners = execFileSync(
    "/usr/bin/sqlite3",
    [
      "/var/lib/latex-renderer/renderer.sqlite3",
      "SELECT count(*) FROM users WHERE role='owner' AND status='active';",
    ],
    { encoding: "utf8" },
  ).trim();
  if (owners !== "1") throw new Error("Owner did not survive migration");
  run("/usr/local/bin/node", [
    join(candidate, "deploy/ci/mutation-worker-lifecycle-e2e.mjs"),
  ]);
  const { verifyCredentialStartup } = await import(
    pathToFileURL(
      join(candidate, "deploy/ci/credential-startup-regression.mjs"),
    )
  );
  await verifyCredentialStartup(candidate, root, firstManaged);
  // Real systemd regression: stopping Internal API propagates to its required
  // Standalone Gateway. Exercise the installed settings CLI, not only mocks or
  // auth endpoints, and restore the reviewed limits before the rendering smoke.
  // This entry has already checked its disposable GitHub-hosted run/boot marker.
  const { importServerSetupReview } = await importCurrent(
    "packages/server-setup-core/src/index.mjs",
  );
  const { serverSetupChangeReview } = await importCurrent(
    "deploy/scripts/authentication-change.mjs",
  );
  const originalReview = importServerSetupReview(
    await readFile(environmentPath, "utf8"),
  );
  const originalQueue = originalReview.runtime.limits.maxQueueLength;
  if (
    originalReview.deployment.authentication.deployment.mode !== "standalone" ||
    !Number.isSafeInteger(originalQueue + 1)
  )
    throw new Error("Unexpected settings cutover fixture profile");
  // Match the wizard's root-controlled /etc input boundary, not the unrelated
  // release-build staging tree. Do not repair parent permissions to pass review.
  settingsRoot = await mkdtemp("/etc/latex-renderer/ci/settings-");
  async function applyExistingSettings(contents, model) {
    const { maxQueueLength } = model.runtime.limits;
    const { envelope } = serverSetupChangeReview(contents, model);
    const modelPath = join(settingsRoot, "existing-settings-model.json");
    await writeFile(modelPath, JSON.stringify(model), { mode: 0o600 });
    const reviewed = JSON.parse(
      execFileSync(
        "/usr/local/bin/node",
        [
          "/opt/latex-renderer/current/deploy/scripts/configure-authentication.mjs",
          "--setup-review",
          modelPath,
        ],
        { encoding: "utf8", timeout: 30_000, maxBuffer: 128 * 1024 },
      ),
    );
    if (JSON.stringify(reviewed) !== JSON.stringify(envelope))
      throw new Error(
        "Installed settings review differs from the verified Core",
      );
    console.log(
      JSON.stringify({ event: "settings.review.passed", maxQueueLength }),
    );
    const reviewedPath = join(settingsRoot, "existing-settings-review.json");
    await writeFile(reviewedPath, JSON.stringify(envelope), { mode: 0o600 });
    try {
      run("/usr/local/bin/node", [
        "/opt/latex-renderer/current/deploy/scripts/configure-authentication.mjs",
        "--setup-apply",
        reviewedPath,
      ]);
    } catch (error) {
      // The tool reports only a phase. Record non-secret facts about its inputs.
      const describe = async (path) => {
        try {
          const info = await lstat(path);
          return {
            uid: info.uid,
            mode: (info.mode & 0o7777).toString(8),
            directory: info.isDirectory(),
          };
        } catch (statError) {
          return { error: statError.code };
        }
      };
      const now = await readFile(environmentPath, "utf8");
      let again;
      try {
        again = serverSetupChangeReview(now, model).envelope;
      } catch (reviewError) {
        again = {
          error:
            reviewError instanceof Error
              ? reviewError.message.slice(0, 200)
              : "unknown",
        };
      }
      console.log(
        JSON.stringify({
          event: "ci.settings_apply_diagnostic",
          environmentChanged: now !== contents,
          stale:
            again?.baseSha256 !== envelope.baseSha256 ||
            again?.candidateSha256 !== envelope.candidateSha256,
          reviewError: again?.error ?? null,
          etc: await describe("/etc/latex-renderer"),
          transaction: await describe(
            "/etc/latex-renderer/authentication-transaction",
          ),
          installationJournal: await describe(
            "/etc/latex-renderer/installation-transaction/journal.json",
          ),
        }),
      );
      throw error;
    }
  }
  for (const maxQueueLength of [originalQueue + 1, originalQueue]) {
    const contents = await readFile(environmentPath, "utf8");
    const review = importServerSetupReview(contents);
    const model = {
      ...review,
      runtime: {
        ...review.runtime,
        limits: { ...review.runtime.limits, maxQueueLength },
      },
    };
    await applyExistingSettings(contents, model);
    await maintenance.pause();
    const gateway = execFileSync(
      "/usr/bin/systemctl",
      [
        "show",
        "--property=ActiveState",
        "--value",
        "latex-renderer-standalone-gateway.service",
      ],
      { encoding: "utf8", timeout: 30_000, maxBuffer: 8192 },
    ).trim();
    const health = JSON.parse(
      execFileSync(
        "/usr/bin/curl",
        [
          "--fail",
          "--silent",
          "--show-error",
          "--max-time",
          "10",
          "http://127.0.0.1:3105/health",
        ],
        { encoding: "utf8", timeout: 15_000, maxBuffer: 8192 },
      ),
    );
    if (gateway !== "active" || health.status !== "ok")
      throw new Error(
        "Settings cutover left the Standalone Gateway unavailable",
      );
    const passive = JSON.parse(
      run(
        "/usr/bin/curl",
        [
          "--fail",
          "--silent",
          "--show-error",
          "--max-time",
          "10",
          "--unix-socket",
          "/run/latex-renderer-status/status.sock",
          "http://localhost/health/status",
        ],
        { encoding: "utf8", stdio: "pipe" },
      ),
    );
    if (passive.api !== true || passive.rendering !== true)
      throw new Error("Settings cutover left passive health unavailable");
  }
  if (
    JSON.stringify(
      importServerSetupReview(await readFile(environmentPath, "utf8")),
    ) !== JSON.stringify(originalReview)
  )
    throw new Error("Settings cutover did not restore the original review");
  run("/usr/bin/env", smokeArgs);
  const { readWorkerOutputState } = await importCurrent(
    "deploy/scripts/worker-health.mjs",
  );
  const output = rendererOutputStatus(
    rendererOutputReportedState(outputEnvironment, readWorkerOutputState()),
  );
  if (
    output.backend !== state.backend ||
    output.lastVerification.source !== "worker" ||
    output.lastVerification.result !== (disk ? "verified" : "monitoring") ||
    output.protection !== (disk ? "full" : "monitoring-only")
  )
    throw new Error(
      "The upgraded Worker did not verify the prepared output backend",
    );
  // Exercise the first-install branch with real rootless Docker and the
  // candidate's exact immutable Runtime, without touching live manager state.
  const inventoryParent = join(root, "inventory-parent");
  const inventoryGid = Number(
    execFileSync("/usr/bin/id", ["-g", "latex-renderer"], {
      encoding: "utf8",
      timeout: 5000,
    }).trim(),
  );
  await mkdir(inventoryParent, { mode: 0o2770 });
  await chown(inventoryParent, 0, inventoryGid);
  await chmod(inventoryParent, 0o2770);
  const inventoryRoot = join(inventoryParent, "environment");
  const initialEnvironment = await readFile(environmentPath, "utf8");
  const initialImage = /^RENDERER_IMAGE=(sha256:[a-f0-9]{64})$/m.exec(
    initialEnvironment,
  )?.[1];
  if (!initialImage)
    throw new Error(
      "Missing immutable Runtime for initial inventory acceptance",
    );
  const runRestrictedInventory = () =>
    restoreInitialInventory(run, [
      "--quiet",
      "--wait",
      "--pipe",
      "--collect",
      "--service-type=exec",
      `--unit=latex-renderer-ci-inventory-${randomBytes(6).toString("hex")}`,
      "--property=RestrictSUIDSGID=true",
      "--property=ProtectSystem=strict",
      `--property=ReadWritePaths=${inventoryParent}`,
      "--property=TimeoutStartSec=10min",
      "--property=RuntimeMaxSec=10min",
      "--property=TimeoutStopSec=30s",
      // Start from an absent manager state inside the writable fixture. The
      // manager records its initial policy there and creates its Docker config
      // under the same root, never in the live manager state.
      `--setenv=IMAGE_MANAGER_STATE_ROOT=${join(inventoryParent, "manager")}`,
      `--setenv=IMAGE_MANAGER_STATE_FILE=${join(inventoryParent, "manager", "state.json")}`,
      `--setenv=RENDERER_ENV_FILE=${environmentPath}`,
      `--setenv=RENDERER_ENVIRONMENT_ROOT=${inventoryRoot}`,
      `--setenv=TMPDIR=${join(inventoryParent, "tmp")}`,
      "/bin/sh",
      join(candidate, "deploy/scripts/restore-managed-runtime.sh"),
    ]);
  runRestrictedInventory();
  const { requireInitialRuntimeInventory } = await import(
    pathToFileURL(
      join(candidate, "deploy/scripts/server-setup-initial-host.mjs"),
    )
  );
  await requireInitialRuntimeInventory(inventoryRoot, initialImage, {
    uid: 0,
    gid: inventoryGid,
  });
  for (const path of [inventoryRoot, join(inventoryParent, "tmp")]) {
    if (((await lstat(path)).mode & 0o7777) !== 0o750)
      throw new Error("Initial inventory retained inherited setgid");
  }
  // Same interrupted 2700 directory observed on affected hosts; retry through
  // the actual restricted service without re-bootstrap or changing parent SGID.
  await chmod(inventoryRoot, 0o2700);
  runRestrictedInventory();
  await requireInitialRuntimeInventory(inventoryRoot, initialImage, {
    uid: 0,
    gid: inventoryGid,
  });
  if (((await lstat(inventoryParent)).mode & 0o7777) !== 0o2770)
    throw new Error("Inventory fixture altered required shared parent mode");
  const { DocumentRequirementInventory } = await importCurrent(
    "packages/renderer-core/dist/document-requirements.js",
  );
  const inventory = new DocumentRequirementInventory(
    inventoryRoot,
    initialImage,
  );
  const packages = await inventory.check(
    ["amsmath", "tikz", "luatexja"].map((name) => ({ kind: "package", name })),
  );
  if (packages.items.some((item) => item.state !== "installed"))
    throw new Error(
      `Initial package inventory is incomplete: ${JSON.stringify(packages)}`,
    );
  if ((await readFile(environmentPath, "utf8")) !== initialEnvironment)
    throw new Error("Initial inventory generation changed Runtime selection");
  console.log(
    JSON.stringify({
      event: "initial.runtime_inventory.passed",
      immutableRuntime: true,
      packages: true,
      fonts: true,
      permissions: true,
    }),
  );
  // Negative fixture: a separate slot, never a signed/published artifact.
  // Startup must restore the prior controller when this entry cannot start.
  const broken = join(root, "broken-updater-fixture");
  const startupNonce = randomBytes(24).toString("hex");
  const startupMarker = `/var/lib/latex-renderer/update-manager/ci-startup-${startupNonce}.json`;
  run("/usr/bin/rsync", ["-a", `${installed.root}/`, `${broken}/`]);
  await writeFile(
    join(broken, "deploy/updater-files.json"),
    JSON.stringify(Object.keys(installed.envelope.files)),
  );
  await writeFile(
    join(broken, "deploy/scripts/update-manager.mjs"),
    brokenUpdaterSource(startupMarker, startupNonce),
  );
  const brokenId = await slots.stage(
    broken,
    await updaterEnvelope(broken, {
      version: tag.slice(1),
      commit,
    }),
  );
  await slots.nominate(brokenId);
  let failure = null;
  try {
    await retryCiMutation(() =>
      run(
        "/usr/bin/python3",
        [
          "-I",
          "-B",
          "-S",
          "/usr/local/libexec/privileged-runtime.py",
          "updater-activate",
        ],
        { stdio: "pipe" },
      ),
    );
  } catch (error) {
    failure = error;
  }
  let startupEvidence = null;
  try {
    startupEvidence = JSON.parse(await readFile(startupMarker, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  } finally {
    await rm(startupMarker, { force: true });
    await rm(`${startupMarker}.partial`, { force: true });
  }
  assertStartupRecovery({
    failure,
    marker: startupEvidence,
    nonce: startupNonce,
    brokenRoot: join(slots.root, "slots", brokenId),
    state: await slots.state(),
    before: active,
  });
  run("/bin/sh", [
    "/opt/latex-renderer/current/deploy/scripts/wait-update-manager-socket.sh",
  ]);
  // Simulate a stopped process after journal/current switch, before health commit.
  run("/usr/bin/systemctl", ["stop", "latex-renderer-update-manager.service"]);
  await slots.nominate(active.previous);
  await slots.begin();
  run("/usr/bin/python3", [
    "-I",
    "-B",
    "-S",
    "/usr/local/libexec/privileged-runtime.py",
    "updater-recover",
  ]);
  run("/usr/bin/systemctl", ["start", "latex-renderer-update-manager.service"]);
  assert.deepEqual(
    await slots.state(),
    active,
    "Interrupted activation was not recovered",
  );
  run("/bin/sh", [
    "/opt/latex-renderer/current/deploy/scripts/wait-update-manager-socket.sh",
  ]);
  await verifyCandidateController();
  if ((await readFile(sentinel, "utf8")) !== data)
    throw new Error("Recovery touched application data");
  if (compactOrigin) {
    // The compact-origin update and independent cutover were exercised above.
    const { verifyGatewayFailureRecovery } = await import(
      pathToFileURL(join(candidate, "deploy/ci/gateway-failure-recovery.mjs"))
    );
    await verifyGatewayFailureRecovery(maintenance);
    maintenance.resumeIdle();
    // The separate HTTP off/on acceptance starts from classic mode; preserve
    // the candidate Runtime/configuration and restore only these idle keys.
    const keys = new Set([
      "HTTP_IDLE_ENABLED",
      "HTTP_IDLE_TIMEOUT_SECONDS",
      "WORKER_IDLE_ENABLED",
      "WORKER_IDLE_TIMEOUT_SECONDS",
      "RENDERER_RUNTIME_MODE",
      "MANAGER_IDLE_TIMEOUT_SECONDS",
    ]);
    const path = "/etc/latex-renderer/renderer.env";
    const current = await readFile(path, "utf8");
    await writeFile(
      path,
      current
        .split("\n")
        .filter((line) => !keys.has(line.split("=", 1)[0]))
        .join("\n") +
        "\n" +
        originalIdleLines.join("\n") +
        "\n",
    );
    await retryCiMutation(() =>
      run(
        "/usr/local/bin/node",
        [
          "/opt/latex-renderer/current/deploy/scripts/http-services.mjs",
          "reconcile",
        ],
        { stdio: "pipe" },
      ),
    );
  }
  await maintenance.pause();
  await completeDeferredRuntimeRebuild();
  const { verifyHttpApplicationIdle } = await import(
    pathToFileURL(join(candidate, "deploy/ci/http-application-idle.mjs"))
  );
  maintenance.resumeIdle();
  await verifyHttpApplicationIdle();
  const { verifyCompactApplicationIdle } = await import(
    pathToFileURL(join(candidate, "deploy/ci/compact-application-idle.mjs"))
  );
  await verifyCompactApplicationIdle(async (keepPreviewRuntimes) => {
    const contents = await readFile(environmentPath, "utf8");
    const review = importServerSetupReview(contents);
    await applyExistingSettings(contents, {
      ...review,
      operator: { ...review.operator, keepPreviewRuntimes },
    });
    assert.equal(
      importServerSetupReview(await readFile(environmentPath, "utf8")).operator
        ?.keepPreviewRuntimes,
      keepPreviewRuntimes,
    );
  });
  await maintenance.pause();
  run("/usr/bin/env", smokeArgs);
  // Historical controllers require Node 24 exactly. Migrate their controller
  // first, then test the same candidate after switching the disposable host to
  // Node 26. This is CI-only, after all historical rollback/recovery checks.
  console.log(
    JSON.stringify({ event: "ci.node_migration", stage: "switch-runtime" }),
  );
  const switchRuntime = async (version) => {
    run("/usr/bin/install", [
      "-o",
      "root",
      "-g",
      "root",
      "-m",
      "0755",
      "/usr/local/bin/latex-renderer-ci-node" + version.split(".")[0],
      "/usr/local/bin/.latex-renderer-ci-node.next",
    ]);
    await rename(
      "/usr/local/bin/.latex-renderer-ci-node.next",
      "/usr/local/bin/node",
    );
    await registerCiRuntime(version);
    if (firstManaged) {
      // Legacy units bind a private tool generation. Refresh it while the
      // candidate and its controller are still selected and idle.
      await runUpdatePreflight(run);
      await maintenance.pause();
      const record = JSON.parse(
        await readFile(
          join(slots.root, "host-mutation-v1/preflight.json"),
          "utf8",
        ),
      );
      assert.equal(record.phase, "complete");
      assert.match(
        record.tools,
        /^\/opt\/latex-renderer\/legacy-tools\/[a-f0-9]{64}$/,
      );
      const node = join(record.tools, "node");
      const info = await lstat(node);
      assert(info.isFile() && info.uid === 0 && (info.mode & 0o7777) === 0o755);
      const registration = JSON.parse(
        await readFile(
          "/usr/local/libexec/latex-renderer-runtime.json",
          "utf8",
        ),
      );
      assert.equal(
        createHash("sha256")
          .update(await readFile(node))
          .digest("hex"),
        registration.node.sha256,
      );
      await verifyCandidateController();
      return node;
    }
    return "/usr/local/bin/node";
  };
  const managerNode = await switchRuntime("26.13.0");
  if (
    run("/usr/local/bin/node", ["-p", 'process.versions.node.split(".")[0]'], {
      encoding: "utf8",
      stdio: "pipe",
    }).trim() !== "26"
  )
    throw new Error("Candidate runtime did not switch to Node 26 LTS");
  run("/usr/local/bin/node", [
    "/opt/latex-renderer/current/deploy/scripts/http-services.mjs",
    "restart",
    "latex-renderer-api.service",
    "latex-renderer-web.service",
    "latex-renderer-admin-api.service",
    "latex-renderer-internal-api.service",
    "latex-renderer-remote-mcp.service",
    "latex-renderer-worker.service",
    "latex-renderer-standalone-gateway.service",
    "latex-renderer-image-manager.service",
    "latex-renderer-update-manager.service",
  ]);
  console.log(
    JSON.stringify({ event: "ci.node_migration", stage: "services-restarted" }),
  );
  run("/bin/sh", [
    "/opt/latex-renderer/current/deploy/scripts/wait-update-manager-socket.sh",
  ]);
  run("/usr/local/bin/node", [
    "/opt/latex-renderer/current/deploy/scripts/http-services.mjs",
    "ready",
    "latex-renderer-worker.service",
    "latex-renderer-image-manager.service",
    "latex-renderer-update-manager.service",
  ]);
  await verifyCandidateController();
  const verifyManagerExecutables = async (imageNode) => {
    for (const [name, node] of [
      ["image-manager", imageNode],
      ["update-manager", "/usr/local/bin/node"],
    ]) {
      const pid = run(
        "/usr/bin/systemctl",
        [
          "show",
          `latex-renderer-${name}.service`,
          "--property=MainPID",
          "--value",
        ],
        { encoding: "utf8", stdio: "pipe" },
      ).trim();
      assert.match(pid, /^[1-9]\d*$/);
      assert.equal(await realpath(`/proc/${pid}/exe`), node);
    }
  };
  await verifyManagerExecutables(managerNode);
  await runCiProcessGroup("/usr/bin/env", smokeArgs);
  if (process.env.CI_UPDATE_BASELINE === "installed") {
    // Preserve the original single-update recovery/activation assertions above
    // before making a second recovery point for the same-source deployment.
    // The same signed source is deliberately rebuilt. CMS signing generates
    // fresh bytes; immutable publication must retain the first copy while the
    // deployment verifies the bytes actually served from that copy.
    const publishedRoot = `/opt/latex-renderer/releases/v${tag.slice(1)}-${commit.slice(0, 12)}`;
    const before = await readFile(
      join(publishedRoot, "client-dist/mcpb.json"),
      "utf8",
    );
    const publishedMcpb = JSON.parse(before);
    const publishedSignature = mcpbSignatureDigest(
      await readFile(
        join(
          publishedRoot,
          "client-dist",
          `latex-renderer-local-${tag.slice(1)}.mcpb`,
        ),
      ),
    );
    const rebuiltMcpb = await deploy(
      candidate,
      { version: tag.slice(1), tag, commit },
      false,
      helper,
      publishedRoot,
    );
    if (
      rebuiltMcpb.sha256 === publishedMcpb.sha256 ||
      rebuiltMcpb.signatureDigest === publishedSignature
    )
      throw new Error(
        "Publication reuse must exercise distinct CMS signatures",
      );
    if (
      (await readFile(join(publishedRoot, "client-dist/mcpb.json"), "utf8")) !==
      before
    )
      throw new Error("Rebuilt deployment changed an immutable publication");
    console.log(
      JSON.stringify({
        event: "ci.immutable_publication_reused",
        tag,
        commit,
        digest,
        distinctSignature: true,
        ...rebuiltMcpb.privateHandoff,
      }),
    );

    const manifestPath = join(publishedRoot, ".latex-renderer-release.json");
    const manifestBytes = await readFile(manifestPath);
    const manifest = JSON.parse(manifestBytes);
    const baselineManifest = JSON.parse(
      await readFile(
        join(baselineRoot, ".latex-renderer-release.json"),
        "utf8",
      ),
    );
    const schemaFixture =
      !manifest.rollbackCompatible ||
      !baselineManifest.rollbackCompatible ||
      !baselineManifest.supportedNodeMajors?.includes(26);
    const { policyReady, verifyHostMutationLayout } = await import(
      pathToFileURL(
        join(installed.root, "deploy/scripts/host-mutation-boot.mjs"),
      )
    );
    const bootstrapLock = join(slots.root, "bootstrap-v1/mutation-lock.mjs");
    const bootstrapBefore = await readFile(bootstrapLock);
    const controllerUnit =
      "/etc/systemd/system/latex-renderer-update-manager.service";
    const controllerBefore = await readFile(controllerUnit);
    const markerBefore = await lstat(policyReady);
    const beforeRollback = await slots.state();
    const policyPath = join(slots.root, "host-policy-verified.json");
    const policyBefore = await readFile(policyPath);
    const rollback = (from, to, stdio = ["pipe", "inherit", "inherit"]) =>
      run("/usr/local/libexec/latex-renderer-update-helper", [], {
        stdio,
        input:
          JSON.stringify({
            verb: "rollback-locked",
            lockProtocol: 2,
            expectedReleaseId: basename(from),
            releaseId: basename(to),
          }) + "\n",
      });
    const current = "/opt/latex-renderer/current";
    const verifyRollback = async (expected) => {
      assert.equal(await realpath(current), expected);
      const afterRollback = await slots.state();
      assert.deepEqual(afterRollback, beforeRollback);
      assert.equal(afterRollback.candidate, null);
      assert.equal(afterRollback.pending, null);
      await verifyHostMutationLayout();
      const rolledBackLock = await lstat(mutationPath);
      assert.equal(rolledBackLock.dev, mutationAfter.dev);
      assert.equal(rolledBackLock.ino, mutationAfter.ino);
      assert.equal((await lstat(policyReady)).ino, markerBefore.ino);
      assert.deepEqual(await readFile(policyPath), policyBefore);
      assert.deepEqual(await readFile(manifestPath), manifestBytes);
      assert.deepEqual(await readFile(bootstrapLock), bootstrapBefore);
      assert.deepEqual(await readFile(controllerUnit), controllerBefore);
      assert.equal(await readFile(sentinel, "utf8"), data);
    };
    let from = publishedRoot;
    let rollbackRoot = baselineRoot;
    if (!manifest.rollbackCompatible) {
      assert.throws(
        () => rollback(publishedRoot, baselineRoot, "pipe"),
        schemaRollbackRefused,
      );
      await verifyRollback(publishedRoot);
    }
    if (schemaFixture) {
      const options = {
        root,
        candidate,
        publishedRoot,
        journalRoot: "/opt/latex-renderer/update-staging/release-publications",
      };
      const { acquireMutationLock } = await import(
        pathToFileURL(bootstrapLock)
      );
      const lock = await retryCiMutation(acquireMutationLock);
      try {
        rollbackRoot = await publishRollbackFixture({
          ...options,
          baselineRoot,
        });
        if (!manifest.rollbackCompatible) {
          from = await publishRollbackFixture(options);
          const link = join(root, "compatible-current");
          await symlink(from, link);
          assert.equal(await realpath(current), publishedRoot);
          await rename(link, current);
        }
      } finally {
        await lock.release();
      }
    }
    // The helper checks the active application's schema on each request.
    // Return directly to the unchanged publication under test.
    rollback(from, rollbackRoot);
    await maintenance.pause();
    await verifyRollback(rollbackRoot);
    rollback(rollbackRoot, publishedRoot);
    await maintenance.deployed(true);
    await verifyRollback(publishedRoot);
    console.log(
      JSON.stringify({
        event: "ci.application_rollback.passed",
        outcome: "round-trip",
        schemaFixture,
        schemaRefusal: !manifest.rollbackCompatible,
      }),
    );
  }
  if (fixture) {
    if (!firstRecovery)
      throw new Error("Missing first recovery point identity");
    const restoredNode = await switchRuntime("24.15.0");
    const { recovered } = await verifyUpdateRecoveryPoint(firstRecovery);
    if (firstManaged)
      await (
        await installedController()
      )("/v1/policy", { channel: "stable", mode: "notify" });
    await restorePredecessor({
      maintenance,
      run,
      root,
      recovered,
      baseline,
      baselineRoot,
      baselineUpdater,
      slots,
      host: predecessorHost,
      managedIngress,
      fixture,
      passwordFile: password,
      sentinel,
      data,
    });
    const { state } = await verifySelectedUpdater(slots, baseline);
    const controller = await waitForInstalledController(
      await installedController(),
    );
    verifyControllerIdentity(
      controller,
      { ...baseline, tag: baselineTag },
      state.current,
    );
    if (firstManaged) assert.equal(controller.policy.mode, "notify");
    await verifyManagerExecutables(restoredNode);
  }
  maintenance.resume();
  console.log(
    JSON.stringify({
      node24To26Migration: true,
      event: "release.update_e2e.passed",
      releasePublicationEnospc: true,
      mutationWorkerLifecycle: true,
      validationOnly: Boolean(validationSourceRef),
      sourceRef: validationSourceRef ?? `refs/tags/${tag}`,
      baselineTag,
      installedBaselineUpdater: useInstalledUpdater,
      installedControllerApply: predecessor || legacy,
      transitionTag,
      predecessorRestored: predecessor,
      compactOriginUpdate: compactOrigin,
      baselineBeforeHttps: true,
      architecture: process.arch,
      tag,
      commit,
      digest,
      standalone: true,
      ownerPreserved: true,
      storagePreserved: true,
      pdfPng: true,
      updaterRecovery: true,
      baseline: variant,
      updaterActivationRehearsal: barrierPassed ? "passed" : "skipped",
      updaterActivationCommitBarrier: barrierPassed,
      updaterActivationCleanup: barrierPassed,
      updaterStartupFailureRecovery: true,
      tmpfilesMigration: true,
      fullRecoveryPoint: true,
      settingsCutover: true,
      gatewayReady: true,
      initialRuntimeInventory: true,
      restrictedInitialInventory: true,
      interruptedInventoryRecovery: true,
      credentialStartup: true,
      httpApplicationIdle: true,
      compactApplicationIdle: true,
    }),
  );
}

try {
  await withRestoration(runUpdate, maintenance.resume);
} catch (error) {
  await recordUpdateFailure(error);
  throw error;
} finally {
  if (settingsRoot) await rm(settingsRoot, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
}
