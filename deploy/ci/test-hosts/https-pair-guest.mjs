// Called from the verified Apply phase before the historical ingress rehearsal.
// Never retarget the installed controller, runtime, service or current link.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
} from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { basename, join } from "node:path";
import { ingressModules } from "../../apt/server-files.mjs";
import { stageHostRuntime } from "../../scripts/host-runtime-generation.mjs";
import { validateInstallationLanFiles } from "../../scripts/ingress-lan-configuration.mjs";
import { ingressRuntimeChecks } from "../../scripts/ingress-runtime-checks.mjs";
import {
  acquireMutationLock,
  applicationRuntimeGroup,
} from "../../scripts/mutation-lock.mjs";
import { readTrustedBuildReceipt } from "../../scripts/release-assembly.mjs";
import {
  buildFileDigest,
  buildTreeDigest,
} from "../../scripts/release-build-digest.mjs";
import { verifyPublishedRelease } from "../../scripts/release-publication.mjs";
import { validateLedger } from "../../scripts/release-retention.mjs";
import { installationStore } from "../../scripts/server-install-files.mjs";
import { UpdaterSlots } from "../../scripts/updater-slots.mjs";
import {
  phaseTimeLeft,
  verifyInstalledEnvelope,
  verifySelectedUpdater,
} from "../installed-update-apply.mjs";
import { managedIngressFixtureEnvironment } from "../retained-ingress-fixture.mjs";
import {
  checkPair,
  controlPins,
  provisionControls,
  reviewedPair,
  sha256,
  verifyControls,
} from "./https-pair.mjs";

const root = "/opt/ci-https-pair";
const app = "/opt/latex-renderer";
const library = "/usr/lib/n624-latex";
const driver = "/home/runner/work/transition/deploy/ci";
const text = (path) => readFile(path, "utf8");
const command = (file, args, input) =>
  execFileSync(file, args, {
    cwd: "/",
    env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" },
    stdio: [input ? "pipe" : "ignore", "pipe", "ignore"],
    input,
    encoding: "utf8",
    timeout: 30000,
    maxBuffer: 128 * 1024,
    killSignal: "SIGKILL",
  }).trim();

export function requirePairGuest(env, sourceRef, architecture) {
  assert(
    env.GITHUB_ACTIONS === "true" &&
      env.RUNNER_ENVIRONMENT === "github-hosted" &&
      /^[1-9]\d*$/.test(env.GITHUB_RUN_ID) &&
      env.GITHUB_WORKFLOW_REF ===
        "n624-dev/latex-renderer/.github/workflows/server-update-validation.yml@" +
          sourceRef &&
      /^refs\/heads\/[A-Za-z0-9_./-]+$/.test(sourceRef) &&
      env.CI_UPDATE_BASELINE === "transition" &&
      env.TRANSITION_BASELINE === "earliest" &&
      env.TRANSITION_MODE === "classic" &&
      env.TRANSITION_PHASE === "apply" &&
      env.INGRESS_REHEARSAL === "true" &&
      env.HOSTNAME_ACCEPTANCE === "false" &&
      ["amd64", "arm64"].includes(architecture),
  );
}

async function installedState(setup, checks, lock, target, slot, historical) {
  await checks.heldMutationIdentity("self", lock.fd);
  await checks.authenticationChangeStatus();
  await setup.checkSetupJournals();
  for (const key of ["nginx", "ingressManagement", "lanConfig"])
    assert((await setup.read(setup.slot(key))) === null);
  return installedRelease(setup, target, slot, historical);
}

export async function installedRelease(setup, target, slot, historical) {
  const installed = await realpath(app + "/current");
  const ledger = validateLedger(
    JSON.parse(
      await setup.read({
        path: app + "/update-staging/release-retention.json",
        mode: 0o600,
        gid: 0,
        maximum: 65536,
      }),
    ),
  );
  assert.equal(
    installed,
    app + "/releases/" + target.tag + "-" + target.commit.slice(0, 12),
  );
  assert(
    ledger.deleting.length === 0 &&
      ledger.successful[0].id === basename(installed) &&
      ledger.successful[1].id === ledger.previous &&
      app + "/releases/" + ledger.previous === historical,
  );
  const { state, updater } = await verifySelectedUpdater(
    new UpdaterSlots(app + "/updater", 0),
    target,
  );
  assert(state.current === slot && state.candidate === null);
  await verifyInstalledEnvelope(target.source, updater);
  const receipt = await readTrustedBuildReceipt(installed, basename(installed));
  assert.equal("sha256:" + receipt.archiveSha256, target.digest);
  assert(
    (await readFile(installed + "/.latex-renderer-release.json")).equals(
      await readFile(join(target.source, ".latex-renderer-release.json")),
    ),
  );
  return { installed, state, ledger };
}

export async function verifyRuntime(runtime, { generation, node, corepack }) {
  for (const selector of ["active", "confirmed"]) {
    const path = join(runtime, selector);
    assert.equal(await readlink(path), generation);
    assert.equal(await realpath(path), join(runtime, generation));
    assert.equal(await buildFileDigest(join(path, "bin/node")), node);
    assert.equal(await buildTreeDigest(join(path, "corepack")), corepack);
  }
}

export async function verifyPackageRuntime(source, deb, unpacked) {
  // Bind installed bytes before the version probes. Extraction never executes
  // maintainer scripts or touches the package database.
  command("/usr/bin/dpkg-deb", ["--extract", deb, unpacked]);
  assert.equal(
    await buildTreeDigest(library + "/runtime"),
    await buildTreeDigest(unpacked + library + "/runtime"),
  );
  const policy = await text(join(source, "deploy/apt/node-runtime.json"));
  assert(policy === (await text(library + "/server/node-runtime.json")));
  return JSON.parse(policy);
}

async function managedRuntime(source, deb) {
  const runtime = root + "/host-runtime";
  const { version, corepack } = await verifyPackageRuntime(
    source,
    deb,
    root + "/package",
  );
  await mkdir(runtime);
  const generation = await stageHostRuntime({
    root: runtime,
    library: library + "/runtime",
    nodeVersion: version,
    corepackVersion: corepack.version,
  });
  for (const selector of ["active", "confirmed"])
    await symlink(generation, join(runtime, selector));
  const node = join(runtime, generation, "bin/node");
  const digest = await buildFileDigest(library + "/runtime/bin/node");
  const tools = await buildTreeDigest(library + "/runtime/corepack");
  const identity = { generation, node: digest, corepack: tools };
  const verify = () => verifyRuntime(runtime, identity);
  await verify();
  return { node, verify, identity };
}

async function oldConfiguration(setup, source) {
  const original = await setup.read(setup.slot("environment"));
  assert(original && !/^\s*INGRESS_/m.test(original));
  const ingress = validateInstallationLanFiles({
    environment: managedIngressFixtureEnvironment(original, ":8443"),
  });
  const pair = reviewedPair(
    ingress,
    await text(join(source, "tests/fixtures/ingress-v1.11.0-rc.2-custom.conf")),
  );
  const slots = {};
  for (const [key, value] of Object.entries(pair.before)) {
    const slot = setup.slot(key);
    slots[key] = { ...slot, path: join(root, basename(slot.path)) };
    const absent = async () => assert((await setup.read(slots[key])) === null);
    await absent();
    await setup.write(slots[key], value, absent, undefined, {
      exclusive: true,
    });
  }
  const verify = async () =>
    checkPair(pair, {
      nginx: await setup.read(slots.nginx),
      ingressManagement: await setup.read(slots.ingressManagement),
    });
  await verify();
  return { ingress, pair, verify };
}

// Execute each checked reader with the managed executable. Only the public
// review and Nginx text enter the child. No service, key or journal is needed.
export function checkReader(node, directory, { ingress, pair }) {
  const output = command(
    node,
    [
      "--input-type=module",
      "-e",
      String.raw`
    import { readFileSync } from "node:fs";
    import { pathToFileURL } from "node:url";
    const {matchingIngressRecord,generateManagedIngressFiles} =
      await import(pathToFileURL(process.argv[1]));
    const {ingress,nginx} = JSON.parse(readFileSync(0,"utf8"));
    console.log(JSON.stringify({record:matchingIngressRecord(ingress,nginx),after:generateManagedIngressFiles(ingress)}));
  `,
      join(directory, "packages/server-setup-core/src/ingress-management.mjs"),
    ],
    JSON.stringify({ ingress, nginx: pair.before.nginx }),
  );
  const result = JSON.parse(output);
  assert.equal(result.record, pair.before.ingressManagement);
  assert.deepEqual(result.after, pair.after);
}

async function provision(target, slot, historical, architecture, lock, stage) {
  const setup = installationStore(applicationRuntimeGroup());
  const { checks } = ingressRuntimeChecks(lock);
  const snapshot = () =>
    installedState(setup, checks, lock, target, slot, historical);
  const before = await snapshot();
  await verifyPublishedRelease(before.installed, basename(before.installed));
  const pins = await controlPins(target);
  const debVersion = target.version.replace("-rc.", "~rc.");
  const deb = "/repo/n624-latex_" + debVersion + "_" + architecture + ".deb";
  assert.equal(
    command("/usr/bin/dpkg-query", [
      "-W",
      "-f=${Version} ${Architecture}",
      "n624-latex",
    ]),
    debVersion + " " + architecture,
  );
  const packageDigest = await buildFileDigest(deb);
  const [previous, selected] = pins;
  assert.equal(previous.slot, slot);
  const guard = "deploy/scripts/privileged-runtime.py";
  for (const path of [...ingressModules, guard])
    assert(
      (await readFile(join(library, "server", path))).equals(
        previous.contents.get(path),
      ),
    );
  assert(
    (await readFile("/usr/local/libexec/privileged-runtime.py")).equals(
      previous.contents.get(guard),
    ),
  );
  await stage("https-pair-runtime");
  const runtime = await managedRuntime(target.source, deb);
  await stage("https-pair-template");
  const custom = await oldConfiguration(setup, target.source);
  await stage("https-pair-controls");
  const controls = await provisionControls(
    root,
    pins,
    before.installed,
    target.source,
  );
  await stage("https-pair-readers");
  for (const pin of pins)
    checkReader(runtime.node, join(root, "releases", pin.id), custom);
  await stage("https-pair-guard");
  const checked = JSON.parse(
    command("/usr/bin/python3", [
      "-I",
      "-B",
      "-S",
      driver + "/test-hosts/https_pair_guard.py",
      previous.id,
      selected.id,
      previous.slot,
      selected.slot,
    ]),
  );
  assert.deepEqual(checked, {
    node: runtime.identity.node,
    guardSha256: sha256(previous.contents.get(guard)),
    slots: [previous.slot, selected.slot],
    guard: "compatible",
  });
  await stage("https-pair-recheck");
  await runtime.verify();
  await custom.verify();
  assert.deepEqual(await verifyControls(root, pins), controls);
  assert.deepEqual(await snapshot(), before);
  return {
    phase: "https-control-pair",
    prerequisitesOnly: true,
    architecture,
    commit: target.commit,
    digest: target.digest,
    packageDigest,
    ...controls,
    runtime: runtime.identity,
    oldConfig: sha256(custom.pair.before.nginx),
    oldRecord: sha256(custom.pair.before.ingressManagement),
    candidateConfig: sha256(custom.pair.after.nginx),
    guard: checked.guard,
    published: false,
    qualified: false,
  };
}

export async function rehearsePair(target, slot, historical, stage) {
  try {
    const started = performance.now();
    const architecture = command("/usr/bin/dpkg", ["--print-architecture"]);
    requirePairGuest(process.env, target.sourceRef, architecture);
    assert(
      process.getuid() === 0 &&
        process.argv[1] === driver + "/update-e2e.mjs" &&
        (await lstat("/.dockerenv")).isFile() &&
        /^ID=debian$/m.test(await text("/etc/os-release")),
    );
    assert.equal(architecture, process.arch === "x64" ? "amd64" : process.arch);
    const marker = JSON.parse(await text("/etc/latex-renderer-ci-host.json"));
    assert(
      marker.runId === process.env.GITHUB_RUN_ID &&
        marker.bootId ===
          (await text("/proc/sys/kernel/random/boot_id")).trim(),
    );
    assert.equal(
      "sha256:" + (await buildFileDigest(target.artifact)),
      target.digest,
    );
    assert(phaseTimeLeft() >= 180000);
    const lock = await acquireMutationLock();
    let record;
    try {
      await mkdir(root, { mode: 0o700 });
      try {
        record = await provision(
          target,
          slot,
          historical,
          architecture,
          lock,
          stage,
        );
      } finally {
        await rm(root, { recursive: true });
      }
    } finally {
      await lock.release();
    }
    // Keep the historical transition JSONL and its acceptance contract intact.
    const line = JSON.stringify(record);
    assert(line.length <= 2048 && performance.now() - started <= 180000);
    console.log(line);
    return record;
  } catch {
    throw new Error("Disposable HTTPS control pair failed");
  }
}
