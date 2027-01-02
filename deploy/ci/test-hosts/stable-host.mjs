import { gettyState } from "../current-stable.mjs";
// Disposable systemd guests only. Called after update-e2e verifies the host,
// candidate provenance and immutable published Stable (including its seed).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFile,
  cp,
  lstat,
  mkdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { parseEnv } from "node:util";
import { sourceRef, workflowRef } from "../https-builds-policy.mjs";
import { serverArchive } from "../../scripts/release-build-policy.mjs";
import { readTrustedBuildReceipt } from "../../scripts/release-assembly.mjs";
import { buildFileDigest } from "../../scripts/release-build-digest.mjs";
import { replaceHostRuntimeLink } from "../../scripts/host-runtime-generation.mjs";
import { serverToolchainStatus } from "../../scripts/server-toolchain-status.mjs";
import { readWorkerHealth } from "../../scripts/worker-health.mjs";
import {
  parseEnvironmentFile,
  validateProfileValues,
} from "../../scripts/validate-production-profile.mjs";
import {
  FontCheckError,
  preparePackage,
  stage,
  rollbackRequest,
} from "./transition.mjs";
import {
  capturePredecessorHost,
  restorePredecessor,
  verifyUpdateRecoveryPoint,
  verifyPredecessorFixture,
} from "../predecessor-recovery.mjs";
import {
  installedController,
  verifyControllerIdentity,
  waitForInstalledController,
  verifySelectedUpdater,
} from "../installed-update-apply.mjs";
import { verifyPublishedRelease } from "../../scripts/release-publication.mjs";
import { workerFailures } from "./stable-font-diagnostic.mjs";
import { checkFontRetirement } from "./stable-retirement.mjs";
import { checkWebFonts } from "./stable-web-fonts.mjs";

export { FontCheckError };

const app = "/opt/latex-renderer";
const envFile = "/etc/latex-renderer/renderer.env";
const profile = () => readFile(envFile, "utf8");
const worker = "latex-renderer-worker.service";
const ctl = (...args) =>
  execFileSync("/usr/bin/systemctl", args, {
    timeout: 30000,
    encoding: "utf8",
  }).trim();
const show = (unit, key) => ctl("show", "-p", key, "--value", unit);

// No font input, host mounts or output from the loader crosses this boundary.
const readerProbe = `
export LC_ALL=C PATH=/usr/bin:/bin
finish() { printf '%s\\n' "$1"; exit 0; }
reader=/opt/renderer/woff2-reader
pin=$reader.pin
test -x /opt/renderer && test ! -L "$reader" || finish reader-unverified
test -e "$reader" || finish reader-missing
test -f "$reader" || finish reader-unverified
test -x "$reader" || finish reader-noexec
test -r "$reader" || finish reader-unreadable
test -f "$pin" && test ! -L "$pin" || finish pin-missing
test -r "$pin" || finish pin-unreadable
size=$(stat -c %s "$pin") && test "$size" -le 401 || finish pin-invalid
value=$(cat "$pin") || finish pin-unreadable
digest=$(sha256sum "$reader") || finish hash-failed
case "$value" in *" \${digest%% *}") ;; *) finish hash-mismatch ;; esac
libs=$(ldd -r "$reader" 2>&1)
status=$?
case "$libs" in
  *"not found"*) finish libs-missing ;;
  *"undefined symbol"*) finish libs-failed ;;
esac
test "$status" = 0 || finish libs-failed
case "$libs" in *libwoff2dec.so*) finish ok ;; *) finish libs-unverified ;; esac
`;

export function probeWorkerReader(uid, env, run) {
  const socket = "unix:///run/user/" + uid + "/docker.sock";
  const user = env.RENDERER_CONTAINER_UID ?? "10000";
  const group = env.RENDERER_CONTAINER_GID ?? "10000";
  const image = env.RENDERER_IMAGE;
  if (
    !Number.isSafeInteger(uid) ||
    uid <= 0 ||
    env.DOCKER_HOST !== socket ||
    env.DOCKER_CONTEXT !== undefined ||
    env.RENDERER_APPARMOR_PROFILE ||
    env.RENDERER_SECCOMP_PROFILE !== "/etc/latex-renderer/seccomp.json" ||
    ![user, group].every(
      (id) => /^[1-9]\d*$/.test(id) && Number(id) <= 2147483647,
    ) ||
    !/^sha256:[a-f0-9]{64}$/.test(image)
  )
    return "worker-unverified";
  try {
    const result = run(
      "/usr/sbin/runuser",
      [
        "-u",
        "latex-render-worker",
        "--",
        "/usr/bin/env",
        "-i",
        "PATH=/usr/bin:/bin",
        "DOCKER_HOST=" + socket,
        "/usr/bin/docker",
        "run",
        "--rm",
        "--pull=never",
        "--no-healthcheck",
        "--network=none",
        "--read-only",
        "--log-driver=none",
        "--ipc=none",
        "--cgroupns=private",
        "--user",
        user + ":" + group,
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--security-opt=seccomp=/etc/latex-renderer/seccomp.json",
        "--pids-limit=32",
        "--cpus=1",
        "--memory=128m",
        "--memory-swap=128m",
        "--ulimit=fsize=0:0",
        "--ulimit=nofile=256:256",
        "--entrypoint=/usr/bin/timeout",
        image,
        "--signal=KILL",
        "3",
        "/bin/sh",
        "-c",
        readerProbe,
      ],
      { encoding: "utf8", stdio: "pipe", timeout: 6000, maxBuffer: 4096 },
    );
    const codes = [
      "reader-missing",
      "reader-noexec",
      "reader-unreadable",
      "pin-missing",
      "pin-unreadable",
      "pin-invalid",
      "hash-failed",
      "hash-mismatch",
      "libs-missing",
      "libs-failed",
      "libs-unverified",
      "ok",
    ];
    return codes.find((code) => result === code + "\n") ?? "probe-invalid";
  } catch {
    return "probe-failed";
  }
}

async function workerReader({ workerPid, workerUid }, image) {
  try {
    const settings = (
      await readFile("/proc/" + workerPid + "/environ", "utf8")
    ).split("\0");
    const env = Object.fromEntries(
      settings
        .filter((item) => item.includes("="))
        .map((item) => {
          const at = item.indexOf("=");
          return [item.slice(0, at), item.slice(at + 1)];
        }),
    );
    // Worker refreshes the image at claim time. Avoid diagnosing a stale startup ID.
    const contents = await profile();
    parseEnvironmentFile(contents);
    if (
      show(worker, "MainPID") !== workerPid ||
      parseEnv(contents).RENDERER_IMAGE !== image ||
      env.RENDERER_IMAGE !== image
    )
      return "worker-unverified";
    return probeWorkerReader(workerUid, env, execFileSync);
  } catch {
    return "worker-unverified";
  }
}

function checkStableSettings(contents, mode) {
  parseEnvironmentFile(contents); // Reject duplicate keys before parsing the timeout.
  const settings = parseEnv(contents);
  assert.equal(settings.RENDERER_JOB_TIMEOUT_SECONDS, "180");
  assert.equal(settings.RENDERER_RUNTIME_MODE, mode);
  if (mode === "compact") {
    assert.equal(settings.WORKER_IDLE_ENABLED, "true");
    assert.equal(settings.HTTP_IDLE_ENABLED, "true");
  }
}

// Type=simple can report active before chdir and exec. The product reader
// checks the heartbeat's PID against MainPID, its freshness and stopping flag.
export async function waitForWorker(
  pid,
  {
    health = readWorkerHealth,
    mainPid = () => show(worker, "MainPID"),
    now = () => performance.now(),
    pause = (ms) => delay(ms),
  } = {},
) {
  assert.match(pid, /^[1-9]\d*$/);
  const deadline = now() + 30000;
  let polls = 0;
  let last = "unavailable";
  while (now() < deadline) {
    const { state, operational, reason } = health();
    polls++;
    assert.equal(mainPid(), pid, "Worker changed during startup");
    last = reason ?? state;
    const remaining = deadline - now();
    if (remaining <= 0) break;
    if (state === "running" && operational) return polls;
    if (state !== "unavailable" || reason === "service_failed")
      throw new Error("Worker not running: " + last);
    await pause(Math.min(250, remaining));
  }
  throw new Error(
    "Worker heartbeat timeout for MainPID " + pid + " (" + last + ")",
  );
}

async function installed(release, slot, mode) {
  const id = release.tag + "-" + release.commit.slice(0, 12);
  const root = await realpath(app + "/current");
  assert.equal(root, join(app, "releases", id));
  const manifest = ".latex-renderer-release.json";
  const bytes = await readFile(join(root, manifest));
  assert(bytes.equals(await readFile(join(release.source, manifest))));
  const identity = JSON.parse(bytes);
  for (const key of ["version", "tag", "commit"])
    assert.equal(identity[key], release[key]);
  const receipt = await readTrustedBuildReceipt(root, id);
  const digest = "sha256:" + receipt.archiveSha256;
  assert.equal(digest, release.digest);
  checkStableSettings(await profile(), mode);
  assert.equal(
    show("latex-renderer-update-manager.socket", "ActiveState"),
    mode === "compact" ? "active" : "inactive",
  );
  ctl("start", worker);
  const pid = show(worker, "MainPID");
  const heartbeatPolls = await waitForWorker(pid);
  console.log("stable-host Worker heartbeat", { pid, heartbeatPolls });
  const proc = "/proc/" + pid;
  assert.equal(await realpath(proc + "/cwd"), root);
  assert.equal(
    await realpath(proc + "/exe"),
    await realpath("/usr/local/bin/node"),
  );
  const argv = (await readFile(proc + "/cmdline", "utf8")).split("\0");
  assert(
    argv[1] === "apps/renderer-worker/dist/index.js",
    "Unexpected Worker entry point",
  );
  assert.equal(show(worker, "User"), "latex-render-worker");
  const workerUid = Number(
    execFileSync("/usr/bin/id", ["-u", "latex-render-worker"], {
      encoding: "utf8",
      timeout: 3000,
    }),
  );
  assert(Number.isSafeInteger(workerUid) && workerUid > 0);
  const status = await readFile(proc + "/status", "utf8");
  const ids = /^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)$/m.exec(status);
  assert(
    ids && ids.slice(1).every((id) => Number(id) === workerUid),
    "Worker UID mismatch",
  );
  const settings = (await readFile(proc + "/environ", "utf8")).split("\0");
  assert(
    settings.includes("RENDERER_JOB_TIMEOUT_SECONDS=180"),
    "Worker timeout mismatch",
  );
  assert(
    settings.includes("RENDERER_RUNTIME_MODE=" + mode),
    "Worker runtime mode mismatch",
  );
  assert.equal(
    show(worker, "MainPID"),
    pid,
    "Worker changed during inspection",
  );
  assert.equal(await realpath(app + "/current"), root);
  return {
    tag: identity.tag,
    commit: identity.commit,
    digest,
    slot,
    workerPid: pid,
    workerUid,
    heartbeatPolls,
    timeoutSeconds: 180,
  };
}

// Before the first installation only, put the pinned runner tools in the
// direct managed layout. Independent launchers never enable the path unit.
async function managedTools(run) {
  const root = app + "/host-runtime";
  await assert.rejects(lstat(app + "/current"), { code: "ENOENT" });
  const guard = ["-I", "-B", "-S", "/usr/local/libexec/privileged-runtime.py"];
  run("/usr/bin/python3", [...guard, "setup-check"]);
  await mkdir(root);
  await mkdir(root + "/bin");
  await cp("/usr/local/bin/node", root + "/bin/node");
  assert.equal(
    await buildFileDigest(root + "/bin/node"),
    await buildFileDigest("/usr/local/bin/latex-renderer-ci-node24"),
  );
  await cp("/usr/local/libexec/ci-corepack", root + "/corepack", {
    recursive: true,
  });
  await replaceHostRuntimeLink("/usr/local/bin/node", root + "/bin/node");
  await replaceHostRuntimeLink(
    "/usr/local/bin/corepack",
    root + "/corepack/dist/corepack.js",
  );
  for (const verb of ["setup-check", "corepack-check"])
    run("/usr/bin/python3", [...guard, verb]);
}

// Keep the running standalone ingress. Exercise the installed Cloudflare
// update script on a private directory (sed -i replaces the file by rename).
async function prepareCloudflareProfile(run, original) {
  const dir = "/run/ci-cloudflare";
  await mkdir(dir, { mode: 0o700 });
  const path = dir + "/renderer.env";
  const text =
    original
      .replace(/^DEPLOYMENT_MODE=standalone$/m, "DEPLOYMENT_MODE=cloudflare")
      .replace(/^AUTH_MODE=password$/m, "AUTH_MODE=cloudflare-access")
      .replace(/^ADMIN_API_URL=.*\n/m, "")
      .replace(/^CLIENT_DIST_ROOT=.*\n/m, "") +
    "\nCLOUDFLARE_ACCESS_ISSUER=https://access.example.test\nCLOUDFLARE_ADMIN_AUDIENCE=offline_admin_fixture\nCLOUDFLARE_REMOTE_MCP_AUDIENCE=offline_remote_fixture\n";
  const check = (contents) => {
    const values = parseEnvironmentFile(contents);
    const plan = validateProfileValues(values);
    assert.equal(plan.deploymentMode, "cloudflare");
    assert.equal(plan.authMode, "cloudflare-access");
    assert(!Object.hasOwn(parseEnv(contents), "ADMIN_API_URL"));
    return plan;
  };
  const before = check(text);
  await writeFile(path, text, { flag: "wx", mode: 0o640 });
  run("/usr/bin/chown", ["root:latex-renderer", path]);
  return async () => {
    assert((await readFile(path, "utf8")) === text);
    run("/usr/bin/unshare", [
      "--net",
      "--mount",
      "--propagation",
      "private",
      "/bin/sh",
      "-ec",
      'mount --bind "$1" /etc/latex-renderer; exec /opt/latex-renderer/current/deploy/scripts/configure-host-access.sh',
      "offline",
      dir,
    ]);
    const after = await readFile(path, "utf8");
    assert.deepEqual(check(after), before);
    assert.equal(
      parseEnv(after).CLIENT_DIST_ROOT,
      app + "/current/client-dist",
    );
    return "offline-profile-admin-url-absent";
  };
}

async function watchDpkg(run, maintenance, target) {
  const path = "latex-renderer-host-runtime-refresh.path";
  const service = "latex-renderer-host-runtime-refresh.service";
  const timer = "latex-renderer-host-runtime-refresh.timer";
  assert(maintenance.paused(path) && maintenance.paused(timer));
  assert.equal(show(path, "UnitFileState"), "enabled");
  assert.equal(show(path, "ActiveState"), "inactive");
  assert(show(path, "Triggers").split(" ").includes(service));
  assert.match(ctl("cat", path), /^PathChanged=\/var\/lib\/dpkg\/status$/m);
  assert.match(
    show(service, "ExecStart"),
    /privileged-runtime\.py runtime-refresh/,
  );
  assert.match(show(service, "StartLimitIntervalUSec"), /^0s?$/);
  // Install the signed native package while maintenance is paused. Only dpkg
  // selection changes can trigger the subsequent probes, never the retry timer.
  const install = await preparePackage(run, target);
  install();
  const tools = await serverToolchainStatus({
    nodePath: "/usr/local/bin/node",
  });
  assert.equal(tools.node.source, "managed-copy");
  assert.equal(tools.corepack.source, "managed-copy");
  assert(tools.apt);
  const status = "/var/lib/dpkg/status";
  const change = async (selection) => {
    const prior = await buildFileDigest(status);
    run("/usr/bin/dpkg", ["--set-selections"], {
      input: "n624-latex " + selection + "\n",
      stdio: ["pipe", "ignore", "inherit"],
      timeout: 15000,
    });
    assert.notEqual(await buildFileDigest(status), prior);
  };
  const last = () => {
    const stamp = show(service, "ExecMainStartTimestampMonotonic");
    assert.match(stamp, /^\d+$/);
    return Number(stamp);
  };
  const check = async (prior) => {
    const deadline = Date.now() + 60000;
    for (;;) {
      assert.equal(show(path, "ActiveState"), "active");
      assert.equal(show(timer, "ActiveState"), "inactive");
      const state = show(service, "ActiveState");
      assert.notEqual(state, "failed");
      const stamp = last();
      if (
        state === "inactive" &&
        stamp > prior &&
        show(path, "SubState") === "waiting"
      ) {
        await delay(500);
        if (last() !== stamp || show(path, "SubState") !== "waiting") continue;
        assert.equal(show(service, "Result"), "success");
        assert.equal(show(service, "ExecMainStatus"), "0");
        return stamp;
      }
      assert(
        Date.now() < deadline,
        "No fresh completed runtime refresh after dpkg",
      );
      await delay(100);
    }
  };
  maintenance.resume([path]);
  const initial = last();
  for (let i = 0; i < 8; i++) await change(i % 2 ? "install" : "hold");
  const burst = await check(initial);
  await change("hold");
  const followUp = await check(burst);
  await change("install");
  const restored = await check(followUp);
  await maintenance.pause();
  return {
    changes: 10,
    initial,
    burst,
    followUp,
    restored,
    node: tools.node.version,
    apt: tools.apt.nodeVersion,
    status: tools.apt.status,
  };
}

export async function stableHostChecks({ run, target, baseline, maintenance }) {
  const {
    HOST_LABEL: image,
    CI_ARCHITECTURE: arch,
    TRANSITION_MODE: mode,
  } = process.env;
  const cell = [image, arch, mode].join("-");
  assert(["debian-amd64-classic", "ubuntu-arm64-compact"].includes(cell));
  assert.equal(process.env.GITHUB_WORKFLOW_REF, workflowRef);
  assert.equal(process.env.INGRESS_REHEARSAL, "false");
  assert.equal(target.sourceRef, sourceRef);
  assert.equal(target.commit, process.env.GITHUB_SHA);
  assert.match(target.tag, /^v1\.13\.0-rc\.[1-9]\d*$/);
  assert.equal(baseline.commit, "84f1bcb17285e93b6c914054f87de7f823bcaeb5");
  assert.notEqual(target.commit, baseline.commit);
  assert.equal(process.arch, arch === "amd64" ? "x64" : arch);
  assert(
    (await readFile("/etc/os-release", "utf8"))
      .split("\n")
      .includes("ID=" + image),
  );
  baseline.digest =
    "sha256:" +
    (await buildFileDigest(
      join(dirname(baseline.source), serverArchive(baseline.version)),
    ));
  const initialGetty = await gettyState(run, "before-deploy");
  await stage("stable-managed-tools");
  await managedTools(run);
  await stage("stable-seed-deploy");
  async function record(phase, fields) {
    const line = JSON.stringify({ phase, cell, ...fields });
    assert(line.length < 2048);
    await appendFile("/var/lib/transition.jsonl", line + "\n");
    console.log(line);
  }
  let updateCloudflare;
  let host, baselineRoot, webFailure, imageId;
  return {
    initialGetty,
    async configureBaseline() {
      await stage("stable-timeout");
      const settings = (await profile()).replace(
        /^RENDERER_JOB_TIMEOUT_SECONDS=\d+$/m,
        "RENDERER_JOB_TIMEOUT_SECONDS=180",
      );
      await writeFile(envFile, settings);
      ctl("restart", worker);
    },
    async beforeApply(slot, root) {
      await stage("stable-source");
      // Compact reconciliation changes the mode after the first smoke run.
      if (mode === "compact") ctl("restart", worker);
      await record("stable-source", await installed(baseline, slot, mode));
      await stage("stable-recovery-snapshot");
      baselineRoot = await realpath(app + "/current");
      host = await capturePredecessorHost({
        root,
        run,
        baselineSource: baselineRoot,
      });
      assert(host.walReader, "Stable baseline must ship the WAL reader");
      // Include triggers that CI paused, without firing them during Apply.
      for (const unit of ctl(
        "list-unit-files",
        "--no-legend",
        "--plain",
        "latex-renderer-*",
      )
        .split("\n")
        .map((line) => line.trim().split(/\s+/)[0])) {
        if (maintenance.paused(unit) && !host.activeUnits.includes(unit))
          host.activeUnits.push(unit);
      }
      if (image === "ubuntu")
        updateCloudflare = await prepareCloudflareProfile(run, await profile());
      await stage("stable-owner-apply");
    },
    async afterApply(slot, login, retained) {
      await stage("stable-target");
      imageId = parseEnv(await profile()).RENDERER_IMAGE;
      assert.match(imageId, /^sha256:[a-f0-9]{64}$/);
      await record("stable-target", {
        imageId,
        ...(await installed(target, slot, mode)),
        recoveryPoint: retained.id,
        ciphertext: retained.sha256,
      });
      if (image === "ubuntu") {
        await stage("stable-cloudflare-offline");
        await record("stable-cloudflare", { result: await updateCloudflare() });
      }
      await stage("stable-dpkg");
      await record("stable-dpkg", await watchDpkg(run, maintenance, target));
      await stage("stable-restart");
      const releaseId = target.tag + "-" + target.commit.slice(0, 12);
      const published = join(app, "releases", releaseId);
      await verifyPublishedRelease(published, releaseId);
      const previousPid = show(worker, "MainPID");
      ctl("restart", worker, "latex-renderer-admin-api.service");
      const restarted = await installed(target, slot, mode);
      assert.notEqual(restarted.workerPid, previousPid);
      const inspectionCodes = workerFailures();
      let inspectionFailure;
      try {
        await record(
          "stable-retirement",
          await checkFontRetirement(
            run,
            slot,
            login.fixture.owner.id,
            target,
            record,
            cell,
          ),
        );
      } catch (error) {
        const codes = inspectionCodes();
        await record("stable-font-worker-failed", { codes }).catch(() =>
          console.log("stable-font-worker-failed", codes),
        );
        // An early reader failure predates the backup and clock override.
        // Still exercise the independent, normally started Web services.
        if (
          (await readFile("/run/transition-stage", "utf8")) !==
          "stable-font-worker"
        )
          throw error;
        inspectionFailure = new FontCheckError("Font inspection failed", error);
      }
      const reader = await workerReader(restarted, imageId);
      console.log("stable-font-woff2", reader);
      try {
        await checkWebFonts({
          login,
          slot,
          target,
          record,
          ctl,
          show,
          reader,
          imageId,
          workerUid: restarted.workerUid,
          verifyReader: () => workerReader(restarted, imageId),
        });
      } catch (error) {
        webFailure = new FontCheckError("Web font validation failed", error);
      }
      if (inspectionFailure) await stage("stable-font-worker");
      if (inspectionFailure && webFailure)
        throw FontCheckError.combined(inspectionFailure, webFailure);
      if (inspectionFailure) throw inspectionFailure;
      // Preserve the independent recovery proof even on Web failure. Never
      // restore while a temporary service override could affect the old app.
      if (
        webFailure &&
        ["admin-api", "internal-api", "remote-mcp"].some((service) =>
          /ci-google-fonts|ci-font-clock|ci-font-agent/.test(
            show("latex-renderer-" + service + ".service", "DropInPaths"),
          ),
        )
      )
        throw webFailure;
      await stage("stable-publication");
      await verifyPublishedRelease(published, releaseId);
      await record("stable-restart", {
        ...restarted,
        previousPid,
        publicationVerified: true,
      });
    },
    async restore({
      root,
      slots,
      slot,
      fixture,
      passwordFile,
      sentinel,
      data,
      recovery,
      databaseBefore,
      retained,
    }) {
      await stage("stable-rollback-refusal");
      await maintenance.pause();
      const current = await realpath(app + "/current");
      const manifest = JSON.parse(
        await readFile(join(current, ".latex-renderer-release.json"), "utf8"),
      );
      assert.equal(manifest.commit, target.commit);
      assert.equal(manifest.rollbackCompatible, false);
      const call = await installedController();
      const state = await slots.state();
      assert.equal(state.current, slot);
      await rollbackRequest(call, /schema rollback-compatible/);
      assert.equal(await realpath(app + "/current"), current);
      assert.deepEqual(await slots.state(), state);
      await call("/v1/policy", { channel: "stable", mode: "notify" });
      await stage("stable-full-recovery");
      const { recovered } = await verifyUpdateRecoveryPoint({
        root,
        recovery,
        release: baseline,
        databaseBefore,
        data,
        run,
        retained,
      });
      const reader = await restorePredecessor({
        run,
        root,
        recovered,
        baseline,
        baselineRoot,
        maintenance,
        retainedUpdater: target,
        slots,
        host,
        fixture,
        passwordFile,
        sentinel,
        data,
      });
      await stage("stable-restored");
      await verifyPredecessorFixture(fixture, fixture.schema);
      const { state: restored } = await verifySelectedUpdater(slots, target);
      assert.equal(restored.current, slot);
      const live = await waitForInstalledController(
        await installedController(),
      );
      verifyControllerIdentity(live, baseline, slot, {
        expectedUpdater: target,
      });
      assert.equal(live.activeOperationId, null);
      assert.equal(live.persistenceError, null);
      assert.equal(live.policy.mode, "notify");
      const application = await installed(baseline, slot, mode);
      maintenance.resume();
      await record("stable-restored", {
        ...application,
        updaterCommit: target.commit,
        recoveryPoint: retained.id,
        ciphertext: retained.sha256,
        reader,
        route: "full-recovery",
        schemaRefused: true,
        ownerLogin: true,
        render: true,
      });
      if (webFailure) {
        await stage("stable-font-web-failed");
        throw webFailure;
      }
    },
  };
}
