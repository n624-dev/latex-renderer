// Dedicated disposable guest only. No Apply, reload or activation entry.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { lstat, readFile, readlink, realpath, rm } from "node:fs/promises";
import { request } from "node:http";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { basename, dirname, join } from "node:path";
import { connect as tlsConnect } from "node:tls";
import { classifyIngressManagement } from "../../../packages/server-setup-core/src/ingress-management.mjs";
import { validateServerIngressTls } from "../../../packages/server-setup-core/src/ingress-tls.mjs";
import { ingressModules } from "../../apt/server-files.mjs";
import { runtimeEnvironment } from "../../scripts/environment.mjs";
import {
  HTTP_SERVICE_PORTS,
  httpActivationEnabled,
  httpSocketUnit,
} from "../../scripts/http-services.mjs";
import {
  ingressIdentity,
  ownedSocket,
  socketInode,
} from "../../scripts/ingress-candidate-host.mjs";
import {
  ingressInstallationEvidence,
  ingressService,
} from "../../scripts/ingress-installation.mjs";
import { validateInstallationLanFiles } from "../../scripts/ingress-lan-configuration.mjs";
import {
  legacyFileIdentity,
  checkMasterSignals,
} from "../../scripts/ingress-legacy-reload.mjs";
import { ingressCommandRunner } from "../../scripts/ingress-reload-entry.mjs";
import { ingressRuntimeChecks } from "../../scripts/ingress-runtime-checks.mjs";
import {
  servingPeerFingerprint,
  verifyServingRoutes,
} from "../../scripts/ingress-serving-routes.mjs";
import { serving } from "../../scripts/ingress-worker-evidence.mjs";
import {
  acquireMutationLock,
  applicationRuntimeGroup,
} from "../../scripts/mutation-lock.mjs";
import {
  buildFileDigest,
  buildTreeDigest,
} from "../../scripts/release-build-digest.mjs";
import { isHostRuntimeGeneration } from "../../scripts/host-runtime-generation.mjs";
import { verifyPublishedRelease } from "../../scripts/release-publication.mjs";
import { installationStore } from "../../scripts/server-install-files.mjs";
import { installationSnapshotDigest } from "../../scripts/server-install-transaction.mjs";
import { setupIngressUnit } from "../../scripts/server-setup-units.mjs";
import { RecoveryStore } from "../../scripts/update-recovery.mjs";
import {
  installedController,
  phaseTimeLeft,
  verifyControllerIdentity,
} from "../installed-update-apply.mjs";
import {
  expectedSchema,
  readRecoveryDatabase,
  verifyPredecessorFixture,
  verifyUpdateRecoveryPoint,
} from "../predecessor-recovery.mjs";
import { managedIngressFixtureEnvironment } from "../retained-ingress-fixture.mjs";
import { ciCertificate, ciPrivateKey } from "../standalone-fixture.mjs";
import { servingPackage } from "./https-bootstrap.mjs";
import { fixtureRuntimeUnits } from "./ingress-fixture.mjs";
import { checkMembers } from "./ingress-access.mjs";
import {
  installedRelease,
  requirePairGuest,
  verifyPackageRuntime,
  verifyRuntime,
} from "./https-pair-guest.mjs";
import { reviewedPair, sha256 } from "./https-pair.mjs";
import { withStagedPredecessor } from "./https-predecessor.mjs";

const app = "/opt/latex-renderer";
const text = (path) => readFile(path, "utf8");
const run = (file, args, timeout = 10000) =>
  execFileSync(file, args, {
    timeout: Math.min(timeout, phaseTimeLeft()),
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", LANG: "C" },
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
const ctl = (...args) => run("/usr/bin/systemctl", args, 120000);
const show = (unit, key) => ctl("show", "-p", key, "--value", unit);

export function requirePredecessorGuest(env, target, architecture, native) {
  requirePairGuest(env, target.sourceRef, architecture);
  assert(
    architecture === native &&
      env.CI_ARCHITECTURE === architecture &&
      env.HOST_LABEL === "debian" &&
      env.HTTPS_PREDECESSOR_GUEST === "true" &&
      target.sourceRef === "refs/heads/test/v1.13-hosts" &&
      env.GITHUB_SHA === target.commit,
  );
  assert.match(env.GITHUB_RUN_ATTEMPT, /^[1-9]\d*$/);
  assert.match(env.HTTPS_PREDECESSOR_ID, /^[1-9]\d*$/);
  assert.match(env.HTTPS_BUILDS_DIGEST, /^sha256:[a-f0-9]{64}$/);
}

async function guest(root, target) {
  assert(
    process.getuid() === 0 &&
      process.argv[1] ===
        "/home/runner/work/transition/deploy/ci/update-e2e.mjs",
  );
  assert.match(
    root,
    /^\/opt\/latex-renderer\/update-staging\/bootstrap-[a-zA-Z0-9]{6}$/,
  );
  assert((await lstat("/.dockerenv")).isFile());
  assert.match(await text("/etc/os-release"), /^ID=debian$/m);
  assert.equal((await text("/proc/1/comm")).trim(), "systemd");
  const arch = run("/usr/bin/dpkg", ["--print-architecture"]);
  requirePredecessorGuest(
    process.env,
    target,
    arch,
    process.arch === "x64" ? "amd64" : process.arch,
  );
  const marker = "/etc/latex-renderer-ci-host.json";
  const info = await lstat(marker);
  assert(
    info.isFile() &&
      info.uid === 0 &&
      info.nlink === 1 &&
      (info.mode & 0o7777) === 0o600,
  );
  assert.deepEqual(JSON.parse(await text(marker)), {
    runId: process.env.GITHUB_RUN_ID,
    bootId: (await text("/proc/sys/kernel/random/boot_id")).trim(),
  });
  const activation = "latex-renderer-updater-activate.service";
  const barrier =
    "/run/systemd/system/" + activation + ".d/90-ci-explicit-activation.conf";
  assert.equal(
    await text(barrier),
    "[Unit]\nConditionPathExists=!" + marker + "\n",
  );
  assert(show(activation, "DropInPaths").split(" ").includes(barrier));
  assert.equal(show(activation, "ActiveState"), "inactive");
  return arch;
}

// The native package comes from B's checkout. It cannot establish A's identity.
async function snapshot(
  { target, historical },
  a,
  slot,
  setup,
  arch,
  recovery,
  deb,
) {
  const { installed, state, ledger } = await installedRelease(
    setup,
    a,
    slot,
    historical,
  );
  await verifyPublishedRelease(installed, basename(installed));
  assert.equal(
    "sha256:" + (await buildFileDigest(join(installed, "package.json"))),
    a.packageDigest,
  );
  const version = target.version.replace("-rc.", "~rc.");
  assert((await lstat(deb)).isFile());
  assert.equal(
    run("/usr/bin/dpkg-deb", [
      "--show",
      "--showformat=${Package} ${Version} ${Architecture}",
      deb,
    ]),
    "n624-latex " + version + " " + arch,
  );
  assert.equal(
    run("/usr/bin/dpkg-query", [
      "-W",
      "-f=${Status} ${Version} ${Architecture}",
      "n624-latex",
    ]),
    "install ok installed " + version + " " + arch,
  );
  const guard = "deploy/scripts/privileged-runtime.py";
  for (const path of [...ingressModules, guard]) {
    const expected = await buildFileDigest(join(a.source, path));
    for (const dir of [target.source, installed, "/usr/lib/n624-latex/server"])
      assert.equal(await buildFileDigest(join(dir, path)), expected);
    if (path === guard)
      assert.equal(
        await buildFileDigest("/usr/local/libexec/privileged-runtime.py"),
        expected,
      );
  }
  const call = await installedController();
  const controller = await call("/v1/state");
  verifyControllerIdentity(controller, a, slot);
  assert.equal(controller.policy.mode, "notify");
  assert(
    controller.activeOperationId === null &&
      controller.persistenceError === null,
  );
  return {
    installed,
    state,
    ledger,
    ...(await predecessorProcess(slot)),
    nativePackage: await buildFileDigest(deb),
    points: await recovery.points(),
  };
}

export async function predecessorProcess(slot) {
  const pid = show("latex-renderer-update-manager.service", "MainPID");
  assert.match(pid, /^[1-9]\d*$/);
  assert.equal(
    await realpath("/proc/" + pid + "/cwd"),
    app + "/updater/slots/" + slot,
  );
  assert.equal(
    (await lstat("/proc/" + pid)).uid,
    Number(run("/usr/bin/id", ["-u", "latex-renderer-update"])),
  );
  const argv = (await text("/proc/" + pid + "/cmdline")).split("\0");
  assert(
    argv.includes("/usr/local/libexec/latex-renderer-updater-slot-entry.mjs"),
  );
  const executable = await realpath("/proc/" + pid + "/exe");
  assert.equal(executable, await realpath(argv[0]));
  const root = app + "/host-runtime";
  const generation = await readlink(root + "/active");
  assert(isHostRuntimeGeneration(generation));
  assert.equal(executable, join(root, generation, "bin/node"));
  assert.equal(executable, await realpath("/usr/local/bin/node"));
  const runtime = {
    generation,
    node: await buildFileDigest("/usr/lib/n624-latex/runtime/bin/node"),
    corepack: await buildTreeDigest("/usr/lib/n624-latex/runtime/corepack"),
  };
  await verifyRuntime(root, runtime);
  assert.equal(await buildFileDigest("/proc/" + pid + "/exe"), runtime.node);
  for (const name of ["update-refresh", "update-recovery-gc"])
    assert.equal(
      show("latex-renderer-" + name + ".timer", "ActiveState"),
      "inactive",
    );
  return { pid, runtime };
}

// Never adopt an earlier attempt, clean a stale temporary file or undo an
// operator edit. Only the guest itself can be discarded on partial setup.
export async function seedOldIngress(setup, idle, original, files) {
  const expected = {
    certificate: null,
    privateKey: null,
    nginx: null,
    ingressManagement: null,
    environment: original,
    lanConfig: null,
    lanInvitation: null,
  };
  const confirm = async (writing) => {
    await idle();
    for (const [name, value] of Object.entries(expected)) {
      const slot = setup.slot(name);
      assert((await setup.read(slot)) === value);
      if (name !== writing)
        assert(
          (await setup.read({
            ...slot,
            path: slot.path + ".server-setup-tmp",
          })) === null,
        );
    }
  };
  await confirm();
  for (const name of [
    "certificate",
    "privateKey",
    "nginx",
    "ingressManagement",
    "environment",
  ]) {
    assert(typeof files[name] === "string" && files[name]);
    await setup.write(
      setup.slot(name),
      files[name],
      () => confirm(name),
      undefined,
      { exclusive: true },
    );
    expected[name] = files[name];
    await confirm();
  }
  return () => confirm();
}

const execute = ingressCommandRunner();
const query = (file, args) => execute(file, args, { timeout: 5000 });

export { guest as checkPredecessorHost, query, show };

export function ingressFiles(proc, setup, pid) {
  return ["nginx", "certificate", "privateKey", "ingressManagement"].map(
    (name) => legacyFileIdentity(proc, pid, setup.slot(name).path),
  );
}

const gateway = "latex-renderer-standalone-gateway.service";
const gatewayUnit = httpSocketUnit(gateway);

export async function gatewayListener(
  proc,
  uid,
  pid,
  stage,
  activated,
  property,
) {
  await stage("https-gateway-owner");
  assert(Number.isSafeInteger(uid) && uid > 0);
  assert.match(pid, /^[1-9]\d*$/);
  assert(Number(pid) > 1);
  assert.equal(proc.lstatSync("/proc/" + pid).uid, uid);
  await stage("https-gateway-unit");
  assert.equal(typeof activated, "boolean");
  assert.equal(property(gatewayUnit, "LoadState"), "loaded");
  assert.equal(
    property(gatewayUnit, "ActiveState"),
    activated ? "active" : "inactive",
  );
  if (activated) {
    assert(
      ["listening", "running"].includes(property(gatewayUnit, "SubState")),
    );
    assert.equal(property(gatewayUnit, "Triggers"), gateway);
  }
  // A socket passed by systemd retains its creator's UID. Select it from
  // the checked policy before reading TCP, never by retrying another UID.
  const owner = activated ? 0 : uid;
  const plan = {
    host: "127.0.0.1",
    port: HTTP_SERVICE_PORTS[gateway],
    uniqueListener: true,
  };
  await stage("https-gateway-proc");
  const inode = socketInode(proc, plan, owner);
  await stage(activated ? "https-gateway-activation-tcp" : "https-gateway-tcp");
  assert(inode);
  if (activated) {
    await stage("https-gateway-systemd-fd");
    assert.equal(ownedSocket(proc, plan, owner, "1"), inode);
  }
  await stage("https-gateway-fd");
  assert.equal(ownedSocket(proc, plan, owner, pid), inode);
  assert.equal(property(gateway, "MainPID"), pid);
  assert.equal(proc.lstatSync("/proc/" + pid).uid, uid);
  return inode;
}

// Use the same authorized socket and leaf check for both template generations.
export function fixtureTransport(io, certificate, fingerprint) {
  return {
    ...io,
    tlsConnect: (options) => io.tlsConnect({ ...options, ca: certificate }),
    request(options) {
      assert.equal(servingPeerFingerprint(options), fingerprint);
      return io.request(options);
    },
  };
}

export async function verifyOldRoutes(
  {
    setup,
    identity,
    installation,
    account,
    certificate,
    fingerprint,
    confirm,
    beforeStart,
  },
  io,
) {
  assert.deepEqual(classifyIngressManagement(installation), {
    status: "managed",
    templateVersion: "1.11.0-rc.2",
  });
  const { proc } = io;
  const sample = () => {
    const { pid } = identity;
    checkMasterSignals(proc, pid, false);
    const workers = serving(
      proc,
      { evidence: installation, identity, account },
      false,
    );
    assert.equal(workers.length, 1);
    const [worker] = workers;
    const cgroup = checkMembers(proc, pid, worker.worker);
    assert.deepEqual(ingressFiles(proc, setup, pid), beforeStart);
    return { worker, cgroup };
  };
  const first = sample();
  const generationSha256 = installationSnapshotDigest(first.worker);
  const result = await verifyServingRoutes(
    installation.ingress,
    "1.11.0-rc.2",
    {
      ...fixtureTransport(io, certificate, fingerprint),
      async routeWorker() {
        await confirm();
        assert.deepEqual(sample(), first);
        const { worker, uid } = first.worker;
        return { worker, uid, generationSha256 };
      },
    },
  );
  assert.deepEqual(result, { generationSha256, routesVerified: true });
  assert.deepEqual(sample(), first);
  return { generationSha256, check: () => assert.deepEqual(sample(), first) };
}

export function requireRecoveryPoint(points, retained, a, schema) {
  const point = points[0];
  assert(
    point &&
      retained &&
      point.id === retained.id &&
      point.archive.sha256 === retained.sha256 &&
      point.storageIncluded === true &&
      point.applicationSchemaVersion === schema &&
      point.release.version === a.version &&
      point.release.commit === a.commit,
  );
}

async function prepare(context, a, slot, arch, retained, lock) {
  const { fixture, data } = context;
  const gid = applicationRuntimeGroup();
  const setup = installationStore(gid);
  const { checks } = ingressRuntimeChecks(lock);
  const recovery = new RecoveryStore("/var/lib/latex-renderer-update-recovery");
  for (const path of [recovery.root, join(recovery.root, "points")]) {
    const info = await lstat(path);
    assert(
      info.isDirectory() && info.uid === 0 && (info.mode & 0o7777) === 0o700,
    );
    assert.equal(await realpath(path), path);
  }
  const idle = async () => {
    await checks.heldMutationIdentity("self", lock.fd);
    await checks.authenticationChangeStatus();
    await setup.checkSetupJournals();
    const policy = app + "/updater/host-mutation-v1";
    const preflight = JSON.parse(
      await setup.read({
        path: policy + "/preflight.json",
        mode: 0o600,
        gid: 0,
        maximum: 4 * 1024 ** 2,
      }),
    );
    assert(preflight.policyVersion === 1 && preflight.phase === "complete");
    for (const path of [
      policy + "/intent.json",
      policy + "/completing",
      recovery.root + "/operation.json",
    ])
      await assert.rejects(lstat(path), { code: "ENOENT" });
  };
  await idle();
  const deb = servingPackage(context.target.version, arch);
  const capture = () => snapshot(context, a, slot, setup, arch, recovery, deb);
  await context.stage("https-snapshot");
  const before = await capture();
  const policy = await verifyPackageRuntime(
    a.source,
    deb,
    join(dirname(a.source), "package"),
  );
  assert.equal(
    before.runtime.generation,
    "node-" + policy.version + "-corepack-" + policy.corepack.version,
  );
  const schema = await expectedSchema(a.source);
  const checkData = async () => {
    await verifyPredecessorFixture(fixture, schema);
    assert(
      (await text("/var/lib/latex-renderer/storage/update-e2e-sentinel")) ===
        data,
    );
  };
  await checkData();
  requireRecoveryPoint(before.points, retained, a, schema);
  await context.stage("https-decrypt");
  const { recovered } = await verifyUpdateRecoveryPoint({
    root: dirname(a.source),
    recovery,
    release: a,
    retained,
    databaseBefore: readRecoveryDatabase(undefined, fixture.job.id),
    data,
    run: execFileSync,
  });
  let restored;
  try {
    await context.stage("https-recovery");
    const { rehearseEncryptedRestore } =
      await import("./https-encrypted-restore.mjs");
    restored = await rehearseEncryptedRestore(context, {
      recovered,
      point: before.points[0],
      schema,
      async recheck() {
        await idle();
        assert.deepEqual(await capture(), before);
      },
    });
  } finally {
    await rm(recovered, { recursive: true });
  }
  await context.stage("https-serving");
  const original = await setup.read(setup.slot("environment"));
  assert(original && !/^\s*INGRESS_/m.test(original));
  const environment = managedIngressFixtureEnvironment(original, ":8443");
  const ingress = validateInstallationLanFiles({ environment });
  assert(
    ingress.publicOrigin === "https://latex-renderer-ci.test:8443" &&
      ingress.accessScope === "local" &&
      ingress.listenAddress === "127.0.0.1" &&
      ingress.tlsProvider === "custom",
  );
  const pair = reviewedPair(
    ingress,
    await text(
      join(a.source, "tests/fixtures/ingress-v1.11.0-rc.2-custom.conf"),
    ),
  );
  await context.stage("https-tls");
  const certificate = await setup.read({
    path: ciCertificate,
    mode: 0o644,
    gid: 0,
    maximum: 524288,
  });
  const privateKey = await setup.read({
    path: ciPrivateKey,
    mode: 0o600,
    gid: 0,
    maximum: 16384,
  });
  const { fingerprint256 } = validateServerIngressTls(
    ingress,
    Buffer.from(certificate),
    Buffer.from(privateKey),
  );
  assert.equal(show(setupIngressUnit, "ActiveState"), "inactive");
  assert(ingressService(query, setup.slot("nginx").path, true));
  const shipped = await text(
    join(a.source, "deploy/systemd", setupIngressUnit),
  );
  assert(
    (await setup.read({
      path: "/etc/systemd/system/" + setupIngressUnit,
      mode: 0o644,
      gid: 0,
      maximum: 65536,
    })) === shipped,
  );
  await assert.rejects(lstat("/var/lib/latex-renderer/ingress"), {
    code: "ENOENT",
  });
  await context.stage("https-seed");
  const confirm = await seedOldIngress(setup, idle, original, {
    certificate,
    privateKey,
    ...pair.before,
    environment,
  });
  run("/usr/sbin/runuser", [
    "-u",
    "latex-renderer",
    "--",
    "/usr/bin/mkdir",
    "-m",
    "0750",
    "/var/lib/latex-renderer/ingress",
  ]);
  await context.stage("https-services");
  ctl("restart", ...fixtureRuntimeUnits());
  await confirm();
  assert(ingressService(query, setup.slot("nginx").path, true));
  await context.stage("https-gateway");
  const activated = httpActivationEnabled({
    source: before.installed,
    values: runtimeEnvironment(environment),
  });
  const pid = show(gateway, "MainPID");
  assert.match(pid, /^[1-9]\d*$/);
  const account = ingressIdentity(query, gid);
  assert(Number.isSafeInteger(account.uid) && account.uid > 0);
  const gatewaySocket = async () => {
    await context.stage("https-gateway-pid");
    assert.equal(show(gateway, "MainPID"), pid);
    await context.stage("https-gateway-cwd");
    assert.equal(await realpath("/proc/" + pid + "/cwd"), before.installed);
    await context.stage("https-gateway-exe");
    assert.equal(
      await buildFileDigest("/proc/" + pid + "/exe"),
      before.runtime.node,
    );
    return gatewayListener(
      fs,
      account.uid,
      pid,
      context.stage,
      activated,
      show,
    );
  };
  const inode = await gatewaySocket();
  await context.stage("https-ingress-files");
  const beforeStart = ingressFiles(fs, setup, "self");
  await context.stage("https-ingress-confirm");
  await confirm();
  await context.stage("https-listener");
  context.startingIngress();
  ctl("start", setupIngressUnit);
  const inspect = () =>
    ingressInstallationEvidence(false, { run: query }, false);
  const { identity, installation } = await inspect();
  assert.deepEqual(installation.ingress, ingress);
  await context.stage("https-routes");
  const worker = await verifyOldRoutes(
    {
      setup,
      identity,
      installation,
      account,
      certificate,
      fingerprint: fingerprint256,
      confirm,
      beforeStart,
    },
    { proc: fs, interfaces: networkInterfaces, connect, tlsConnect, request },
  );
  await context.stage("https-recheck");
  await checkData();
  assert.deepEqual(await capture(), before);
  const current = await gatewaySocket();
  await context.stage("https-gateway-inode");
  assert.equal(current, inode);
  await context.stage("https-recheck");
  assert.deepEqual((await inspect()).identity, identity);
  await confirm();
  worker.check();
  // Keep the serving artifact closed to additional fields.
  console.log("https-encrypted-restore", JSON.stringify(restored));
  return {
    architecture: arch,
    commit: a.commit,
    digest: a.digest,
    slot,
    nativePackage: before.nativePackage,
    runtime: before.runtime,
    worker: worker.generationSha256,
    oldConfig: sha256(pair.before.nginx),
    oldRecord: sha256(pair.before.ingressManagement),
    recovery: retained.id,
    ciphertext: retained.sha256,
    schema,
    prerequisitesOnly: true,
    published: false,
    qualified: false,
  };
}

// The dedicated driver owns maintenance, listener cleanup and the activation barrier.
// installA must complete the real installed hop, smoke and guarded backup.
// Its result only selects the point to verify. It cannot attest success.
export async function prepareServingPredecessor(context, installA) {
  try {
    const arch = await guest(context.root, context.target);
    return await withStagedPredecessor(
      context,
      installA,
      async (a, slot, retained) => {
        assert.equal(await guest(context.root, context.target), arch);
        const lock = await acquireMutationLock();
        try {
          return await prepare(context, a, slot, arch, retained, lock);
        } finally {
          await lock.release();
        }
      },
    );
  } catch {
    throw new Error("Disposable HTTPS predecessor preparation failed");
  }
}
