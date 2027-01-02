// Only inside prepareServingPredecessor's installA callback, after
// transition's fenced retry has restored the historical slot and verifier.
import assert from "node:assert/strict";
import {
  cp,
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  stageHostRuntime,
  replaceHostRuntimeLink,
} from "../../scripts/host-runtime-generation.mjs";
import { tryAcquireHostRuntimeActivation } from "../../scripts/refresh-host-runtime.mjs";
import { ingressRuntimeChecks } from "../../scripts/ingress-runtime-checks.mjs";
import { acquireMutationLock } from "../../scripts/mutation-lock.mjs";
import { assertInstallationSettled } from "../../scripts/release-retention.mjs";
import {
  buildFileDigest,
  buildTreeDigest,
} from "../../scripts/release-build-digest.mjs";
import { verifyPublishedRelease } from "../../scripts/release-publication.mjs";
import { readTrustedBuildReceipt } from "../../scripts/release-assembly.mjs";
import { runtimeGuard } from "../../scripts/server-host-commands.mjs";
import {
  setupRuntimeUnits,
  setupManagerUnits,
} from "../../scripts/server-setup-units.mjs";
import { RecoveryStore } from "../../scripts/update-recovery.mjs";
import { UpdaterSlots } from "../../scripts/updater-slots.mjs";
import {
  applyWithInstalledController,
  installedController,
  retryHostJob,
  verifyInstalledEnvelope,
  verifySelectedUpdater,
} from "../installed-update-apply.mjs";
import { transitionBaselineTag } from "../update-baseline.mjs";
import { standaloneSmokeArgs } from "../standalone-fixture.mjs";
import { baseline, ready, rehearsalSmoke } from "./transition.mjs";
import { verifyRuntime } from "./https-pair-guest.mjs";
import { requireRegularVerifier } from "./https-builds-guest.mjs";
import {
  checkImageManagerNode,
  checkPackagePolicy,
  checkServingPackage,
  servingPackage,
  checkTransfer,
  freshPoint,
  requireBootstrapInputs,
  requireExactUpdater,
  verifyGeneration,
  verifyTrial,
} from "./https-bootstrap.mjs";

const app = "/opt/latex-renderer";
const runtime = app + "/host-runtime";
const library = "/usr/lib/n624-latex";
const server = library + "/server";
const node = "/usr/local/bin/node";
const shim = "/usr/local/bin/corepack";
const corepack = "corepack/dist/corepack.js";
const recovery = new RecoveryStore("/var/lib/latex-renderer-update-recovery");
const slots = new UpdaterSlots(app + "/updater", 0);
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const absent = (path) => assert.rejects(lstat(path), { code: "ENOENT" });
const releasePath = (release) =>
  app + "/releases/" + release.tag + "-" + release.commit.slice(0, 12);

async function scope(context, a, output) {
  assert(
    process.getuid() === 0 &&
      process.argv[1] ===
        "/home/runner/work/transition/deploy/ci/update-e2e.mjs",
  );
  const arch = output("/usr/bin/dpkg", "--print-architecture");
  requireBootstrapInputs(context, a, process.env, arch);
  assert.equal(arch, process.arch === "x64" ? "amd64" : process.arch);
  assert.equal(baseline.tag, transitionBaselineTag("earliest"));
  assert.equal(context.historical, releasePath(baseline));
  assert.match(
    context.root,
    /^\/opt\/latex-renderer\/update-staging\/bootstrap-[a-zA-Z0-9]{6}$/,
  );
  assert((await lstat("/.dockerenv")).isFile());
  assert.match(await readFile("/etc/os-release", "utf8"), /^ID=debian$/m);
  assert.equal((await readFile("/proc/1/comm", "utf8")).trim(), "systemd");
  const marker = "/etc/latex-renderer-ci-host.json";
  const info = await lstat(marker);
  assert(
    info.isFile() &&
      info.uid === 0 &&
      info.nlink === 1 &&
      (info.mode & 0o7777) === 0o600,
  );
  assert.deepEqual(await json(marker), {
    runId: process.env.GITHUB_RUN_ID,
    bootId: (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim(),
  });
  const unit = "latex-renderer-updater-activate.service";
  const barrier =
    "/run/systemd/system/" + unit + ".d/90-ci-explicit-activation.conf";
  assert.equal(
    await readFile(barrier, "utf8"),
    "[Unit]\nConditionPathExists=!" + marker + "\n",
  );
  assert(
    output("/usr/bin/systemctl", "show", unit, "-p", "DropInPaths", "--value")
      .split(" ")
      .includes(barrier),
  );
  assert.equal(
    output("/usr/bin/systemctl", "show", unit, "-p", "ActiveState", "--value"),
    "inactive",
  );
  return arch;
}

async function packageInputs({ target, run, stage }, a, arch, output) {
  const version = target.version.replace("-rc.", "~rc.");
  const deb = servingPackage(target.version, arch);
  const dir = await lstat("/ci-native");
  assert(dir.isDirectory() && dir.uid === 0 && (dir.mode & 0o7777) === 0o700);
  await stage("https-deb-file");
  await checkServingPackage(await lstat(deb), stage);
  await stage("https-deb-match");
  const digest = await buildFileDigest(deb);
  assert.equal(digest, process.env.CI_NATIVE_PACKAGE_SHA256);
  await stage("https-dpkg");
  assert.equal(
    output(
      "/usr/bin/dpkg-query",
      "-W",
      "-f=${Status} ${Version} ${Architecture}",
      "n624-latex",
    ),
    "install ok installed " + version + " " + arch,
  );
  await stage("https-extract");
  const extracted = join(dirname(a.source), "bootstrap-package");
  await absent(extracted);
  run("/usr/bin/dpkg-deb", ["--extract", deb, extracted], { timeout: 60000 });
  await stage("https-payload");
  for (const path of [library + "/server", library + "/runtime"])
    assert.equal(
      await buildTreeDigest(path),
      await buildTreeDigest(extracted + path),
    );
  await stage("https-launcher");
  const launcher = await buildFileDigest("/usr/bin/n624-latex");
  assert.equal(
    launcher,
    await buildFileDigest(extracted + "/usr/bin/n624-latex"),
  );
  assert.equal(
    launcher,
    await buildFileDigest(join(target.source, "deploy/apt/launcher.sh")),
  );
  await stage("https-policy");
  const { policy, verifier } = await checkPackagePolicy(server, target, a);
  await stage("https-verifier");
  assert.equal(
    await requireRegularVerifier(),
    verifier[output("/usr/bin/uname", "-m")],
  );
  assert.equal(
    await buildFileDigest(runtimeGuard),
    await buildFileDigest(server + "/deploy/scripts/privileged-runtime.py"),
  );
  assert.equal(await buildFileDigest(deb), digest);
  return {
    policy,
    deb,
    digest,
    node: await buildFileDigest(extracted + library + "/runtime/bin/node"),
    corepack: await buildTreeDigest(extracted + library + "/runtime/corepack"),
  };
}

async function settled(target) {
  const policy = app + "/updater/host-mutation-v1";
  const record = await json(policy + "/preflight.json");
  assert(
    record.phase === "complete" &&
      record.policyVersion === 1 &&
      record.package === target.version,
  );
  for (const name of ["ready", "host-tools-v1-ready"])
    assert.equal(await readFile(join(policy, name), "utf8"), "1\n");
  for (const path of [
    policy + "/intent.json",
    policy + "/completing",
    app + "/updater/host-policy-bootstrap.json",
    app + "/updater/host-policy-installer.json",
    recovery.root + "/operation.json",
  ])
    await absent(path);
  return record;
}

async function locked(target, a, slot, action) {
  const lock = await acquireMutationLock();
  let activation;
  try {
    const { checks } = ingressRuntimeChecks(lock);
    async function idle() {
      await checks.heldMutationIdentity("self", lock.fd);
      await checks.authenticationChangeStatus();
      await assertInstallationSettled(undefined, { primaryFd: lock.fd });
      await settled(target);
      assert.equal(await realpath(app + "/current"), releasePath(a));
      const state = await slots.state();
      assert(
        state.current === slot &&
          state.pending === null &&
          state.candidate === null,
      );
    }
    await idle();
    const admit = async () => {
      activation = await tryAcquireHostRuntimeActivation(
        runtime,
        "/var/lib/latex-renderer/renderer.sqlite3",
      );
      assert(activation, "Host runtime activation busy");
      await idle();
    };
    return await action(idle, admit);
  } finally {
    try {
      await activation?.release();
    } finally {
      await lock.release();
    }
  }
}

// Reproduce the direct managed layout with the working, guard-verified
// Node 24 tools. Keep that fallback for boot while trying the APT generation.
// Never adopt a partial runtime or replace unknown launchers.
async function beginTrial({ target, run }, a, slot, inputs) {
  const guard = (verb) =>
    run("/usr/bin/python3", ["-I", "-B", "-S", runtimeGuard, verb], {
      timeout: 30000,
    });
  return locked(target, a, slot, async (idle, admit) => {
    await absent(runtime);
    guard("setup-check");
    const registration = await json(
      "/usr/local/libexec/latex-renderer-runtime.json",
    );
    const original = "/usr/local/libexec/ci-corepack";
    assert.equal(registration.node.path, node);
    assert.equal(registration.node.version, process.versions.node);
    assert.equal(
      registration.node.source,
      "actions/setup-node@" + process.versions.node,
    );
    assert.equal(registration.corepack.path, original);
    assert.equal(registration.corepack.version, inputs.policy.corepack.version);
    assert.equal(
      registration.corepack.source,
      "sha512-" + inputs.policy.corepack.sha512,
    );
    const prior = await buildFileDigest(
      "/usr/local/bin/latex-renderer-ci-node24",
    );
    assert.equal(registration.node.sha256, prior);
    const originalTools = await buildTreeDigest(original);
    const unchanged = async () => {
      assert.equal(await realpath(node), node);
      assert.equal(await buildFileDigest(node), prior);
      assert.equal(await readlink(shim), original + "/dist/corepack.js");
      assert.equal(await buildTreeDigest(original), originalTools);
    };
    await unchanged();
    assert.equal(
      await buildFileDigest(library + "/runtime/bin/node"),
      inputs.node,
    );
    assert.equal(
      await buildTreeDigest(library + "/runtime/corepack"),
      inputs.corepack,
    );
    await mkdir(runtime, { mode: 0o755 });
    const generation = await stageHostRuntime({
      root: runtime,
      library: library + "/runtime",
      nodeVersion: inputs.policy.version,
      corepackVersion: inputs.policy.corepack.version,
      beforeChange: idle,
    });
    await mkdir(runtime + "/bin");
    await cp(node, runtime + "/bin/node");
    await cp(original, runtime + "/corepack", { recursive: true });
    await admit();
    await unchanged();
    assert.equal(await buildFileDigest(runtime + "/bin/node"), prior);
    assert.equal(await buildTreeDigest(runtime + "/corepack"), originalTools);
    await verifyGeneration(runtime, generation, inputs);
    for (const name of ["confirmed", "active"])
      await replaceHostRuntimeLink(join(runtime, name), ".");
    await replaceHostRuntimeLink(shim, join(runtime, "active", corepack));
    await replaceHostRuntimeLink(node, runtime + "/active/bin/node");
    guard("setup-check");
    await idle();
    await replaceHostRuntimeLink(runtime + "/active", generation);
    guard("setup-check");
    guard("corepack-check");
    return generation;
  });
}

async function migrate(context, a, slot, inputs, output) {
  const { run, maintenance, target } = context;
  const generation = await beginTrial(context, a, slot, inputs);
  await context.stage("https-rebind");
  // Only the public preflight can republish the private legacy unit bindings.
  await retryHostJob((options) =>
    run("/usr/bin/n624-latex", ["server", "update-preflight"], options),
  );
  await maintenance.pause();
  const { tools, release } = await settled(target);
  assert.equal(release, releasePath(a));
  assert.match(tools, /^\/opt\/latex-renderer\/legacy-tools\/[a-f0-9]{64}$/);
  assert.equal(await buildFileDigest(tools + "/node"), inputs.node);
  await context.stage("https-restart");
  const services = app + "/current/deploy/scripts/http-services.mjs";
  const units = [
    ...setupRuntimeUnits.filter((unit) => unit.endsWith(".service")),
    ...setupManagerUnits,
  ];
  run(node, [services, "restart", ...units]);
  await context.stage("https-manager-socket");
  run("/bin/sh", [
    app + "/current/deploy/scripts/wait-update-manager-socket.sh",
  ]);
  await context.stage("https-units-ready");
  run(node, [services, "ready", ...units]);
  const check = async () => {
    await context.stage("https-controller");
    assert.equal(await ready(slots, a, a), slot);
    const pids = [];
    for (const unit of setupManagerUnits) {
      const image = unit === "latex-renderer-image-manager.service";
      await context.stage(image ? "https-image-node" : "https-update-node");
      const pid = output(
        "/usr/bin/systemctl",
        "show",
        unit,
        "-p",
        "MainPID",
        "--value",
      );
      assert.match(pid, /^[1-9]\d*$/);
      const exe = "/proc/" + pid + "/exe";
      if (image) await checkImageManagerNode("/proc/" + pid, tools);
      else
        assert.equal(
          await realpath(exe),
          join(runtime, generation, "bin/node"),
        );
      assert.equal(await buildFileDigest(exe), inputs.node);
      pids.push(pid);
    }
    return pids;
  };
  await context.stage("https-trial-check");
  await verifyTrial(runtime, dirname(node), generation, inputs);
  const started = await check();
  await context.stage("https-trial-lock");
  await locked(target, a, slot, async (idle, admit) => {
    await admit();
    const current = await check();
    await context.stage("https-manager-pids");
    assert.deepEqual(current, started);
    await context.stage("https-confirm");
    await idle();
    await verifyTrial(runtime, dirname(node), generation, inputs);
    await replaceHostRuntimeLink(runtime + "/confirmed", generation);
    await verifyRuntime(runtime, { ...inputs, generation });
    const confirmed = await check();
    await context.stage("https-manager-pids");
    assert.deepEqual(confirmed, started);
  });
  // Worker admission needs matching selectors and a shared activation lock.
  // Submit the real Job only after confirmation and release of both locks.
  await rehearsalSmoke(run, context.stage, "https-trial-smoke");
  await context.stage("https-post-smoke");
  await verifyRuntime(runtime, { ...inputs, generation });
  const afterSmoke = await check();
  await context.stage("https-manager-pids");
  assert.deepEqual(afterSmoke, started);
}

export async function installA(context, a) {
  const {
    root,
    run,
    stage,
    maintenance,
    target,
    completeDeferredRuntimeRebuild,
  } = context;
  const output = (file, ...args) =>
    run(file, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 30000,
    }).trim();
  const arch = await scope(context, a, output);
  await stage("https-bootstrap");
  assert.equal(process.versions.node.split(".")[0], "24");
  await absent(runtime);
  await stage("https-preflight");
  const preflight = await settled(target);
  await stage("https-historical");
  assert.equal(preflight.release, context.historical);
  assert.deepEqual(await slots.state(), preflight.slot);
  assert.equal(await realpath(app + "/current"), context.historical);
  await stage("https-deb");
  const inputs = await packageInputs(context, a, arch, output);
  await stage("https-maintenance");
  await maintenance.pause();
  await stage("https-transfer");
  await checkTransfer(root, a);
  await stage("https-dispatch");
  await applyWithInstalledController({
    run,
    slots,
    from: baseline,
    release: a,
    packagedReady: async (slot) => {
      await stage("https-updater");
      assert.equal(await ready(slots, baseline, a), slot);
      const call = await installedController();
      await requireExactUpdater(baseline, a, slot, await call("/v1/state"));
      await settled(target);
      await stage("https-apply");
    },
  });
  await stage("https-deployed");
  await maintenance.deployed(true);
  const slot = await ready(slots, a, a);
  await stage("https-publication");
  const installed = await realpath(app + "/current");
  assert.equal(installed, releasePath(a));
  await verifyPublishedRelease(installed, basename(installed));
  const receipt = await readTrustedBuildReceipt(installed, basename(installed));
  assert.equal("sha256:" + receipt.archiveSha256, a.digest);
  const { updater } = await verifySelectedUpdater(slots, a);
  await verifyInstalledEnvelope(a.source, updater);
  await stage("https-runtime");
  await completeDeferredRuntimeRebuild();
  run("/usr/bin/env", standaloneSmokeArgs);
  await maintenance.pause();
  await stage("https-trial");
  await migrate(context, a, slot, inputs, output);
  await stage("https-host-recheck");
  await scope(context, a, output);
  await settled(target);
  await stage("https-inventory");
  const before = await recovery.points();
  assert.deepEqual(before[0]?.release, {
    version: baseline.version,
    commit: baseline.commit,
  });
  await locked(target, a, slot, async () =>
    assert.equal(await ready(slots, a, a), slot),
  );
  // The first managed hop checks restoration of the historical policy.
  // End that test before serving A or resuming any refresh triggers.
  await stage("https-notify");
  const call = await installedController();
  const notify = { channel: "stable", mode: "notify" };
  assert.deepEqual(await call("/v1/policy", notify), notify);
  await stage("https-point-create");
  const result = run(
    "/usr/bin/python3",
    ["-I", "-B", "-S", runtimeGuard, "recovery-point", "create"],
    {
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        LANG: "C.UTF-8",
        NODE_USE_SYSTEM_CA: "1",
      },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 15 * 60_000,
    },
  );
  await settled(target);
  await stage("https-point-check");
  const point = freshPoint(before, await recovery.points(), result, a);
  await stage("https-serving");
  return point;
}
