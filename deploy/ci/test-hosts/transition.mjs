import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFile,
  lstat,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  applyWithInstalledController,
  checkAutomaticPolicy,
  installedController,
  phaseTimeLeft,
  retryHostJob,
  verifyControllerIdentity,
  verifySelectedUpdater,
  waitForInstalledController,
} from "../installed-update-apply.mjs";
import {
  capturePredecessorHost,
  expectedSchema,
  readPredecessorFixture,
  readRecoveryDatabase,
  restorePredecessor,
  verifyPredecessorFixture,
  verifyUpdateRecoveryPoint,
} from "../predecessor-recovery.mjs";
import {
  maintenancePause,
  restoreHost,
  withRestoration,
} from "../host-maintenance.mjs";
import { standaloneSmokeArgs } from "../standalone-fixture.mjs";
import { transitionBaselineTag } from "../update-baseline.mjs";
import { retryCiMutation } from "../retry-ci-mutation.mjs";
import { stage } from "./transition-stage.mjs";
import { prepareUnregisteredRuntime } from "../host-runtime.mjs";
import {
  listBackupArchives,
  verificationReceiptPath,
} from "../../scripts/backup-retention.mjs";
import { UpdaterSlots } from "../../scripts/updater-slots.mjs";
import { RecoveryStore } from "../../scripts/update-recovery.mjs";
import {
  requireRegularVerifier,
  servingBinding,
} from "./https-builds-guest.mjs";

const app = "/opt/latex-renderer";
const current = app + "/current";
const policy = app + "/updater/host-mutation-v1/preflight.json";
const cli = "/usr/bin/n624-latex";
const manager = "latex-renderer-update-manager.service";
const listener = "latex-renderer-update-manager.socket";
const timer = "latex-renderer-update-refresh.timer";
const recovery = "latex-renderer-updater-recovery.service";
const image = "latex-renderer-image-manager.service";
const local = "/usr/local/bin/gh";
const system = "/usr/bin/gh";
const sentinel = "/var/lib/latex-renderer/storage/update-e2e-sentinel";
export { stage };

// Keep the installed smoke script and its cleanup trap intact. Only the
// script's fixed checkpoints may leave either dedicated guest.
const smokeChecks = new Map([
  ["Production smoke check: local-credentials-cleanup", "credentials-cleanup"],
  ["Production smoke check: local-credentials-create", "credentials-create"],
  ["Production smoke check: client-login", "login"],
  ["Production smoke check: render-and-preview", "render"],
  ["Production smoke check: artifact-verification", "artifacts"],
  ["Production smoke check: job-cleanup", "job-cleanup"],
  ["Production smoke credential revocation failed", "revocation"],
]);

export async function rehearsalSmoke(run, mark, phase) {
  assert(["https-trial-smoke", "config-smoke"].includes(phase));
  await mark(phase);
  try {
    run("/usr/bin/env", standaloneSmokeArgs, {
      stdio: ["ignore", "ignore", "pipe"],
      encoding: "utf8",
    });
    return;
  } catch (error) {
    if (typeof error?.stderr === "string") {
      const line = error.stderr
        .split(/\r?\n/)
        .findLast((line) => smokeChecks.has(line));
      if (line) await mark(phase + "-" + smokeChecks.get(line));
    }
  }
  // The child error can contain credentials. Never attach it to the report.
  throw new Error("Installed rehearsal smoke failed");
}
const mode = process.env.TRANSITION_MODE;
const tag = transitionBaselineTag();
export const baseline = {
  tag,
  version: tag.slice(1),
  ...(tag === transitionBaselineTag("earliest")
    ? {
        commit: "9cffd2e562f564c2e256123cdddd612b3cf60b6a",
        digest:
          "sha256:e47c99612a7ed8035b81f286504f0c02383610992c1cd88499867ab2e872bbeb",
      }
    : {
        commit: "5b3d6773d831a720e6380b3192e5d8bd619f19f5",
        digest:
          "sha256:ba0c6f878c717f496325bb73dc4e7fe0ddf9ef87c6f6fa6736d89e94cff14ef6",
      }),
};
const baselineRoot =
  app + "/releases/" + baseline.tag + "-" + baseline.commit.slice(0, 12);
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const output = (cmd, ...args) =>
  execFileSync(cmd, args, { timeout: 60_000, encoding: "utf8" }).trim();
const show = (unit, key) =>
  output("/usr/bin/systemctl", "show", "-p", key, "--value", unit);
const active = (unit) => show(unit, "ActiveState") === "active";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function verifyAdvisoryRefresh(state, started, finished) {
  const during = (time) => time >= started && time <= finished;
  if (state.securityCatalog) {
    const { commit, digest } = state.securityCatalog;
    assert.match(commit, /^[0-9a-f]{40}$/);
    assert.match(digest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(state.securityCheck.checkpointDigest, digest);
    assert(during(Date.parse(state.securityCheck.checkedAt)));
  } else {
    // Until the first catalog is published, a refresh only records its absence.
    assert(during(state.advisoryPublicationAbsentAt));
  }
}

function units() {
  return [manager, listener, timer].map((unit) => ({
    unit,
    active: active(unit),
    enabled: show(unit, "UnitFileState"),
  }));
}

async function evidence(target, phase, slot, checks) {
  const record = await json(policy);
  const line = JSON.stringify({
    phase,
    mode,
    boot: show("stage0-record.service", "InvocationID"),
    architecture: output("/usr/bin/dpkg", "--print-architecture"),
    commit: target.commit,
    digest: target.digest,
    baseline,
    slot,
    policy: record.phase,
    units: units(),
    ...checks,
  });
  assert(line.length < 3000);
  await appendFile("/var/lib/transition.jsonl", line + "\n");
  console.log(line);
}

async function snapshot() {
  return {
    current: await realpath(current),
    units: units(),
    slot: await json(app + "/updater/state.json"),
    invocation: show(manager, "InvocationID"),
    policy: (await (await installedController())("/v1/state")).policy,
  };
}

// Across APT even an active-to-active restart matters. Across boots these
// identities are expected to change, so retain only the transport summary.
export function rendererUnits(command = output) {
  const list = (verb) =>
    command(
      "/usr/bin/systemctl",
      verb,
      "--all",
      "--plain",
      "--no-legend",
      "--no-pager",
      "latex-renderer-*",
    )
      .split("\n")
      .filter(Boolean);
  const files = list("list-unit-files").sort();
  const names = [
    ...new Set(
      [...files, ...list("list-units")]
        .map((line) => line.trim().split(/\s+/)[0])
        // Each quota query is a short-lived instance for one Worker connection.
        .filter(
          (name) =>
            !name.includes("@.") &&
            !name.startsWith("latex-renderer-output-quota@"),
        ),
    ),
  ].sort();
  assert(
    names.includes(manager) && names.includes(image) && names.includes(timer),
  );
  const states = command(
    "/usr/bin/systemctl",
    "show",
    "--all",
    "--property=Id,LoadState,UnitFileState,ActiveState,SubState,InvocationID",
    ...names,
  );
  return { files, states };
}

async function hostPolicy() {
  const files = {};
  async function capture(path) {
    const info = await lstat(path);
    if (info.isDirectory()) {
      for (const name of await readdir(path)) await capture(join(path, name));
    } else {
      files[path] = [
        info.uid,
        info.gid,
        info.mode,
        info.isSymbolicLink()
          ? await readlink(path)
          : hash(await readFile(path)),
      ];
    }
  }
  await capture(dirname(policy));
  await capture("/etc/sudoers.d/latex-renderer-update");
  await capture("/etc/tmpfiles.d/latex-renderer-image-manager.conf");
  await capture(local);
  for (const [directory, match] of [
    [app + "/updater", /^(?:host-policy-|preflight-policy\.json$)/],
    ["/etc/systemd/system", /^latex-renderer-/],
    [
      "/usr/local/libexec",
      /^(latex-renderer-|privileged-runtime\.py$|install-github-cli\.py$)/,
    ],
    ["/etc/latex-renderer", /\.(env|json)$/],
  ]) {
    for (const name of await readdir(directory)) {
      if (match.test(name)) await capture(join(directory, name));
    }
  }
  return files;
}

async function passiveSnapshot() {
  return {
    host: await snapshot(),
    units: rendererUnits(),
    files: await hostPolicy(),
  };
}

export async function verifyPassiveInstall(
  maintenance,
  capture,
  install,
  probe,
) {
  return withRestoration(async () => {
    await maintenance.pause();
    return maintenance.withRefresh(async () => {
      const initial = await capture();
      await install(initial.host);
      assert.deepEqual(await capture(), initial);
      await probe();
      assert.deepEqual(await capture(), initial);
      return initial.host;
    });
  }, maintenance.resume);
}

export async function preparePackage(run, target) {
  const version = target.version.replace("-rc.", "~rc.");
  await writeFile(
    "/etc/apt/sources.list.d/transition.list",
    "deb [signed-by=/repo/transition.gpg] file:/repo ./\n",
    { flag: "wx" },
  );
  run("/usr/bin/apt-get", ["update", "--error-on=any"]);
  return () => {
    run("/usr/bin/apt-get", [
      "install",
      "--no-install-recommends",
      "-y",
      "n624-latex=" + version,
    ]);
    assert.equal(
      output("/usr/bin/dpkg-query", "-W", "-f=${Version}", "n624-latex"),
      version,
    );
  };
}

async function installPackage(run, target, maintenance) {
  const install = await preparePackage(run, target);
  const before = await verifyPassiveInstall(
    maintenance,
    passiveSnapshot,
    (host) => {
      assert.equal(host.current, baselineRoot);
      assert.equal(host.policy.mode, "automatic");
      assert.equal(active(listener), mode === "compact");
      assert(active(manager) && active(timer));
      assert.equal(show(timer, "UnitFileState"), "enabled");
      install();
    },
    async () => {
      await stage("lock-contention");
      const busy = spawnSync(
        "/usr/bin/flock",
        [
          "--timeout",
          "120",
          "--conflict-exit-code",
          "200",
          "/run/latex-renderer-mutation/mutation.lock",
          cli,
          "server",
          "update-preflight",
        ],
        { timeout: 150_000, encoding: "utf8" },
      );
      assert.equal(busy.status, 75);
      assert.match(busy.stderr, /Host operation in progress/);
      await assert.rejects(lstat(policy), { code: "ENOENT" });
    },
  );
  // The interrupted preflight must record the real active transport.
  assert.deepEqual(await snapshot(), before);
  return before;
}

export async function pauseTransition({
  run,
  slots,
  target,
  httpsBuilds,
  fixture,
  data,
  maintenance,
  baseline: published,
}) {
  const serving = servingBinding(httpsBuilds, process.env);
  const { state } = await verifySelectedUpdater(slots, baseline);
  await stage("installed-latest");
  await checkAutomaticPolicy(run, published, "up-to-date");
  const stable = target.version.split("-rc.")[0];
  await stage("managed-latest");
  await checkAutomaticPolicy(
    run,
    { ...target, tag: "v" + stable, version: stable },
    "unavailable",
  );
  await stage("apt-install");
  const before = await installPackage(run, target, maintenance);
  const unregistered = tag === transitionBaselineTag("latest");
  const registration = "/usr/local/libexec/latex-renderer-runtime.json";
  if (unregistered) {
    await prepareUnregisteredRuntime();
    await assert.rejects(lstat(registration), { code: "ENOENT" });
    await assert.rejects(lstat(app + "/host-runtime"), { code: "ENOENT" });
  }
  await stage("fence");
  if (serving) await requireRegularVerifier();
  else {
    await rename(local, system);
    if (mode === "classic") await symlink(system, local);
  }
  // Stop the public process after its durable fence, before the first
  // policy publication. No installed file or production code path changes.
  await retryHostJob((options) =>
    run(
      "/usr/bin/python3",
      [
        "-I",
        "-B",
        "-S",
        "-c",
        `
import json, pathlib, subprocess, sys, time
record = pathlib.Path("${policy}")
with subprocess.Popen(["${cli}", "server", "update-preflight"]) as child:
    deadline = time.monotonic() + ${unregistered ? 450 : 90}
    fenced = False
    while child.poll() is None and time.monotonic() < deadline:
        if record.exists() and json.loads(record.read_bytes())["phase"] == "fenced":
            fenced = True
            child.kill()
            break
        time.sleep(.01)
    status = child.wait(timeout=30)
    if not fenced and status == 75:
        sys.exit(75)
    assert fenced and status == -9
`,
      ],
      { ...options, timeout: unregistered ? 510_000 : 150_000 },
    ),
  );
  assert.equal((await json(policy)).phase, "fenced");
  if (unregistered) {
    const pins = await json("/usr/lib/n624-latex/server/node-runtime.json");
    const { node, corepack } = await json(registration);
    assert.equal(node.version, pins.version);
    assert.equal(
      node.source,
      "sha256-" + pins.sha256[output("/usr/bin/dpkg", "--print-architecture")],
    );
    assert.equal(node.path, "/usr/local/bin/node");
    assert.equal(node.sha256, hash(await readFile(node.path)));
    assert.equal(corepack.path, "/usr/local/lib/node_modules/corepack");
    assert.equal(corepack.source, "sha512-" + pins.corepack.sha512);
    assert.equal(corepack.version, pins.corepack.version);
  }
  await writeFile(
    "/etc/latex-renderer/ci/transition.json",
    JSON.stringify({
      before,
      serving,
      data,
      schema: fixture.schema,
      fixtureHash: hash(JSON.stringify(fixture)),
    }),
    { mode: 0o600, flag: "wx" },
  );
  await evidence(target, "paused", state.current, {
    passiveInstall: true,
    lockBusy: true,
    installedLatest: "up-to-date",
    managedLatest: "unavailable",
    before: before.units,
    version: output("/usr/bin/dpkg-query", "-W", "-f=${Version}", "n624-latex"),
    verifier: serving ? "regular" : mode === "classic" ? "symlink" : "system",
    serving,
  });
}

export async function ready(slots, installed, target) {
  const { state } = await verifySelectedUpdater(slots, target);
  const info = await waitForInstalledController(await installedController());
  verifyControllerIdentity(info, installed, state.current, {
    expectedUpdater: target,
  });
  const applied = installed.version === target.version;
  assert.equal(info.policy.mode, applied ? "automatic" : "notify");
  if (applied)
    assert.deepEqual(
      info.policyEvents.map((event) => event.cause),
      ["preflight", "restore"],
    );
  assert.equal(info.activeOperationId, null);
  assert.equal(info.persistenceError, null);
  assert.equal(active(listener), mode === "compact");
  assert(active(recovery));
  assert(show(manager, "Requires").split(" ").includes(recovery));
  for (const [unit, verb] of [
    [manager, "updater-controller"],
    [recovery, "updater-recover"],
  ])
    assert(
      show(unit, "ExecStart").includes("-I -B -S") &&
        show(unit, "ExecStart").includes(verb),
    );
  const pid = show(manager, "MainPID");
  assert.equal(
    await realpath("/proc/" + pid + "/cwd"),
    app + "/updater/slots/" + state.current,
  );
  assert.equal(
    (await lstat("/proc/" + pid)).uid,
    Number(output("/usr/bin/id", "-u", "latex-renderer-update")),
  );
  const argv = (await readFile("/proc/" + pid + "/cmdline", "utf8")).split(
    "\0",
  );
  assert(
    argv.includes("/usr/local/libexec/latex-renderer-updater-slot-entry.mjs"),
  );
  const executable = await realpath("/proc/" + pid + "/exe");
  assert.equal(executable, await realpath(argv[0]));
  assert(
    executable === "/usr/local/bin/node" ||
      executable.startsWith(app + "/host-runtime/"),
  );
  assert.equal((await json(policy)).phase, "complete");
  return state.current;
}

export async function rollbackRequest(call, refusal) {
  // A maintenance timer may hold the mutation lock. A refusal starts nothing.
  const { id } = await retryCiMutation(
    () => {
      assert(
        phaseTimeLeft() > 90_000,
        "Too little phase time to start rollback",
      );
      return call("/v1/rollback", {}, 202);
    },
    { wait: () => delay(2000) },
  );
  const deadline =
    Date.now() + Math.min(refusal ? 75_000 : 15 * 60_000, phaseTimeLeft());
  let op;
  while (Date.now() < deadline) {
    op = await call("/v1/operations/" + id + "?includeLog=0");
    if (
      op.status !== "running" &&
      !(await call("/v1/state")).activeOperationId
    ) {
      assert.equal(op.status, refusal ? "failed" : "succeeded");
      if (refusal) assert.match(op.error, refusal);
      return;
    }
    await delay(250);
  }
  throw new Error(
    `Timed out waiting for rollback ${id} (status: ${op?.status})`,
  );
}

async function rollbackApplication(target, restore) {
  const call = await installedController();
  const before = await snapshot();
  const manifest = await json(
    join(target.source, ".latex-renderer-release.json"),
  );
  // Schema admission precedes the target verifier check. An incompatible
  // release must take the full recovery route with every verifier layout.
  const reason = manifest.rollbackCompatible
    ? /requires a supported.*gh/
    : /schema rollback-compatible/;
  const saved = local + ".saved";
  await rename(local, saved);
  try {
    for (const link of [false, true]) {
      if (link) await symlink(system, local);
      await rollbackRequest(call, reason);
      assert.deepEqual(await snapshot(), before);
    }
  } finally {
    await rename(saved, local);
  }
  if (manifest.rollbackCompatible) {
    await rollbackRequest(call, null);
    return "application";
  }
  await rollbackRequest(call, reason);
  assert.deepEqual(await snapshot(), before);
  // Full recovery bypasses the controller's manual rollback policy switch.
  await call("/v1/policy", { channel: "stable", mode: "notify" });
  await stage("full-recovery");
  await restore();
  return "full-recovery";
}

const refreshUnit = "latex-renderer-image-refresh.service";
const imageRoot = "/var/lib/latex-renderer-image-manager";

// Both historical refresh clients log the terminal status before throwing.
// The manager's global lastApplyError can still belong to an earlier job.
export async function failedRefresh(
  prior,
  started,
  finished,
  read = json,
  command = output,
) {
  const { lastOperationId: id } = await read(imageRoot + "/state.json");
  if (
    typeof id !== "string" ||
    id === prior ||
    !/^imgop_[0-9]+_[a-z0-9]+$/.test(id)
  )
    return;
  const op = await read(join(imageRoot, "operations", id + ".json"));
  const since = Date.parse(op.startedAt);
  const until = Date.parse(op.finishedAt);
  if (
    op.id !== id ||
    op.type !== "refresh" ||
    op.status !== "failed" ||
    !(started <= since && since <= until && until <= finished) ||
    typeof op.error !== "string" ||
    !op.error
  )
    return;
  const invocation = command(
    "/usr/bin/systemctl",
    "show",
    "-p",
    "InvocationID",
    "--value",
    refreshUnit,
  );
  if (!/^[a-f0-9]{32}$/.test(invocation)) return;
  const lines = command(
    "/usr/bin/journalctl",
    "-b",
    "--no-pager",
    "-n",
    "40",
    "-o",
    "cat",
    "_SYSTEMD_UNIT=" + refreshUnit,
    "_SYSTEMD_INVOCATION_ID=" + invocation,
  ).split("\n");
  const terminal = JSON.stringify({
    event: "image_refresh.status",
    operationId: id,
    status: "failed",
  });
  if (lines.includes(terminal) && lines.includes("Error: " + op.error))
    return { since, until, message: op.error };
}

async function verifyLegacyServices(run) {
  const tools = (await json(policy)).tools;
  const saved = local + ".saved";
  await rename(local, saved);
  try {
    run("/usr/bin/systemctl", ["start", image]);
    const pid = show(image, "MainPID");
    const seen = await lstat("/proc/" + pid + "/root" + local);
    const pinned = await lstat(join(tools, "gh"));
    assert.equal(seen.dev, pinned.dev);
    assert.equal(seen.ino, pinned.ino);
    const path = imageRoot + "/state.json";
    const token = (
      await readFile("/etc/latex-renderer/secrets/image-manager-token", "utf8")
    ).trim();
    const response = await globalThis.fetch(
      "http://127.0.0.1:3110/v1/update-policy",
      {
        method: "POST",
        signal: globalThis.AbortSignal.timeout(30_000),
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ securityAutoUpdateEnabled: true }),
      },
    );
    assert.equal(response.status, 200);
    const prior = (await json(path)).lastOperationId;
    const started = Date.now();
    try {
      run("/usr/bin/systemctl", ["start", refreshUnit]);
    } catch (error) {
      if (error.status === 1)
        error.relay = await failedRefresh(prior, started, Date.now()).catch(
          () => undefined,
        );
      throw error;
    }
    verifyAdvisoryRefresh(await json(path), started, Date.now());
  } finally {
    await rename(saved, local);
  }
  await stage("backup");
  await verifyBackup(run);
}

export async function verifyBackup(run, automatic = false) {
  const directory = "/var/lib/latex-renderer/backups";
  const before = await listBackupArchives(directory);
  const started = Date.now();
  const create = "latex-renderer-backup.service";
  run("/usr/bin/systemctl", ["start", create]);
  assert.equal(show(create, "Result"), "success");
  const after = await listBackupArchives(directory);
  const verify = "latex-renderer-backup-verify.service";
  if (automatic) {
    // A manual start would hide a missing or broken OnSuccess link.
    assert(show(create, "OnSuccess").split(/\s+/).includes(verify));
    const deadline = Date.now() + 10 * 60_000;
    for (;;) {
      const state = show(verify, "ActiveState");
      assert.notEqual(state, "failed");
      if (state === "inactive") {
        const receipt = await json(verificationReceiptPath).catch((error) => {
          if (error.code !== "ENOENT") throw error;
          return null;
        });
        if (Date.parse(receipt?.verifiedAt) >= started) break;
      }
      assert(Date.now() < deadline, "Automatic verification did not finish");
      await delay(500);
    }
  } else {
    // After recovery the predecessor still requires a manual start.
    run("/usr/bin/systemctl", ["start", verify]);
  }
  assert.equal(show(verify, "Result"), "success");
  const receipt = await json(verificationReceiptPath);
  verifyNewBackup(before, after, started, receipt);
  return receipt;
}

// Exercise both the predecessor backup during Apply and the installed
// dependency after cutover on the compact v1.7.8 transition.
const idleBackup =
  mode === "compact" && tag === transitionBaselineTag("latest");

export async function idleDatabase(run, options = {}) {
  const maintenance = maintenancePause(options.control ?? execFileSync, {
    limitMs: 60_000,
    ...options,
  });
  const state = (unit) =>
    run("/usr/bin/systemctl", ["show", "-p", "ActiveState", "--value", unit], {
      timeout: 30_000,
      stdio: "pipe",
      encoding: "utf8",
    }).trim();
  const consumers = [
    "worker",
    "api",
    "internal-api",
    "admin-api",
    "remote-mcp",
    "standalone-gateway",
  ];
  const running = (unit) => state(unit) === "active";
  const sockets = consumers
    .map((name) => `latex-renderer-${name}.socket`)
    .filter(running);
  const services = consumers.map((name) => `latex-renderer-${name}.service`);
  const activeServices = services.filter(running);
  const backup = "latex-renderer-backup-control.socket";
  try {
    if (state(backup) === "active") maintenance.stop([backup]);
    await maintenance.pause();
    // Reconciliation may wake the Worker before it finishes.
    maintenance.stop(
      [...sockets, ...services],
      [...sockets, ...activeServices],
    );
    for (const unit of [...sockets, ...services])
      assert.equal(
        state(unit),
        "inactive",
        `Database consumer still running: ${unit}`,
      );
    // Let SQLite perform last-close cleanup under the application identity.
    // Never unlink live sidecars to manufacture an idle database.
    run(
      "/usr/sbin/runuser",
      [
        "-u",
        "latex-renderer",
        "--",
        "/usr/bin/python3",
        "-I",
        "-B",
        "-S",
        "-c",
        `
from pathlib import Path
import sqlite3
path = "/var/lib/latex-renderer/renderer.sqlite3"
db = sqlite3.connect("file:" + path + "?mode=rw", uri=True)
assert db.execute("PRAGMA journal_mode").fetchone() == ("wal",)
assert db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone() == (0, 0, 0)
db.close()
for suffix in ("-wal", "-shm"):
    assert not Path(path + suffix).exists(), suffix
`,
      ],
      { timeout: 30_000 },
    );
    return maintenance.resume;
  } catch (error) {
    restoreHost(maintenance.resume, error);
    throw error;
  }
}

async function verifyIdleBackup(run) {
  await stage("idle-backup");
  const reader = "latex-renderer-sqlite-wal-reader.service";
  assert.match(show(reader, "StartLimitIntervalUSec"), /^0s?$/);
  for (let i = 0; i < 6; i++) {
    run("/usr/bin/python3", [
      "-I",
      "-B",
      "-S",
      "-c",
      String.raw`
import json, socket
with socket.socket(socket.AF_UNIX) as client:
    client.settimeout(15)
    client.connect("/run/latex-renderer-backup-control.sock")
    client.sendall(b"status\n")
    assert "backup" in json.loads(client.makefile().readline())
`,
    ]);
    const deadline = Date.now() + 15_000;
    while (show(reader, "ActiveState") !== "inactive") {
      assert(Date.now() < deadline, "Reader did not return to idle");
      await delay(100);
    }
  }
  const resume = await idleDatabase(run);
  await withRestoration(() => verifyBackup(run, true), resume);
}

// Use the installed client and the actual socket policy. Never grant the
// application account access to the host lock just to test contention.
// Node prints AggregateError.errors and cause on uncaught failures. Keep
// command arguments, stderr and session data out of both printed paths.
export class FontCheckError extends Error {
  #original;

  constructor(message, original) {
    super(message);
    this.#original = original;
  }

  original() {
    return this.#original;
  }

  static combined(inspection, web) {
    return new AggregateError(
      [inspection, web],
      "Font inspection and Web validation failed",
      { cause: web },
    );
  }
}

// This function is embedded in the unprivileged client. The lease callback
// must stay synchronous until the parent proves all four conflicts.
export function waitForBackupAck(read, now, pause) {
  const ack = Buffer.alloc(1);
  const deadline = now() + 15000;
  for (;;) {
    assert(now() < deadline, "Backup exclusion acknowledgement timeout");
    try {
      assert.equal(read(ack), 1, "Missing backup exclusion acknowledgement");
      assert.equal(ack[0], 0x31);
      return;
    } catch (error) {
      if (!["EAGAIN", "EWOULDBLOCK", "EINTR"].includes(error.code)) throw error;
      pause();
    }
  }
}

export function verifyRetirementBackup(run, slot, archive = "") {
  const client = String.raw`
import assert from "node:assert/strict";
import { open } from "node:fs/promises";
import { readSync, writeSync } from "node:fs";
import { createBackupControls } from "./apps/admin-api/dist/routes/backups.js";
import { installedBackup, confirmedBackup } from "./apps/admin-api/dist/services/font-backup.js";
import { RendererDatabase, lockdownGeneration } from "./packages/database/dist/index.js";
import { backupCoordinationDirectory as directory, backupRecords, readWorkRecords } from "./deploy/scripts/management-work.mjs";
import { withExclusiveBackupRun } from "./deploy/scripts/backup-run-lock.mjs";
import { withBackupLeaseState } from "./deploy/scripts/backup-source-protection.mjs";
${waitForBackupAck}

assert(process.getuid() > 0);
const db = new RendererDatabase("/var/lib/latex-renderer/renderer.sqlite3", { readonly: true });
const handle = await open(directory, "r");
try {
  const host = await installedBackup(directory, db.raw.location(), "/var/lib/latex-renderer/storage");
  assert(host?.current() && host.verificationDrained());
  const records = readWorkRecords(backupRecords(directory), host.uid);
  if (process.argv[2]) assert.equal(records.backup?.archiveReady?.archive, process.argv[2]);
  assert.equal(records.backup?.archiveReady?.readersExited, true, "The installed launcher must leave only the coordinator before upload");
  assert.equal(records.backupFailure, undefined);
  const pin = { handle, rootUid: 0, gid: process.getgid() };
  assert.equal(await withExclusiveBackupRun(directory, pin, async current => {
    let guard;
    try {
      const status = await createBackupControls(0).status(value => { guard = value });
      assert(guard.current());
      const check = confirmedBackup(directory, host, lockdownGeneration(db), process.argv[1], status);
      assert(check?.(), "Automatic verification must match this deployment and work record");
      return await withBackupLeaseState(directory, (state, held) => {
        assert.equal(state.hasActiveLease, false);
        const wait = new Int32Array(new SharedArrayBuffer(4));
        assert.equal(writeSync(1, "held\n"), 5);
        waitForBackupAck(buf => readSync(0, buf), () => performance.now(), () => Atomics.wait(wait, 0, 0, 10));
        return current() && held() && guard.current() && host.current() && host.verificationDrained() && !!check();
      });
    } finally {
      guard?.release();
    }
  }), true);
} finally {
  await handle.close();
  db.close();
}
`;
  try {
    run(
      "/usr/bin/python3",
      [
        "-I",
        "-B",
        "-S",
        "-c",
        String.raw`
import fcntl, os, pwd, select, subprocess, sys
account = pwd.getpwnam("latex-renderer")
reader, writer = os.pipe()
os.set_blocking(reader, False)
with os.fdopen(reader, "rb") as ack, os.fdopen(writer, "wb", buffering=0) as signal, subprocess.Popen(
    ["/usr/local/bin/node", "--input-type=module", "--eval", *sys.argv[1:]],
    cwd="/opt/latex-renderer/current", user=account.pw_uid, group=account.pw_gid,
    extra_groups=[], env={"PATH": "/usr/local/bin:/usr/bin:/bin"},
    stdin=ack, stdout=subprocess.PIPE,
) as child:
    try:
        assert select.select([child.stdout], [], [], 45)[0], "Backup exclusion readiness timeout"
        assert os.read(child.stdout.fileno(), 5) == b"held\n"
        for index, path in enumerate(("/run/latex-renderer-backup-coordination",
                     "/run/latex-renderer-backup-coordination/snapshot.lock",
                     "/run/latex-renderer-mutation/mutation.lock",
                     "/var/lib/latex-renderer-backup-verification"), 1):
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
            try:
                fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
                raise AssertionError("Uncontested backup lock " + str(index))
            except BlockingIOError:
                pass
            finally:
                os.close(fd)
        assert signal.write(b"1") == 1
        child.communicate(timeout=15)
        assert child.returncode == 0
    finally:
        if child.poll() is None:
            child.kill()
`,
        client,
        slot,
        archive,
      ],
      { timeout: 90000, stdio: "pipe" },
    );
  } catch (error) {
    const detail = String(error.stderr ?? "");
    const reason = detail.match(
      /Uncontested backup lock [1-4]|Backup exclusion (?:readiness|acknowledgement) timeout|Missing backup exclusion acknowledgement|EAGAIN/,
    )?.[0];
    throw new FontCheckError(
      reason ?? "Backup exclusion or guard verification failed",
      error,
    );
  }
  console.log("Backup exclusion verified at all four locks");
}

export function verifyNewBackup(before, after, started, receipt) {
  const previous = new Set(before.map(({ name }) => name));
  const created = after.filter(({ name }) => !previous.has(name));
  assert.equal(created.length, 1);
  assert.equal(receipt.archive, created[0].name);
  assert(Date.parse(receipt.verifiedAt) >= started);
}

export async function resumeTransition({
  root,
  run,
  target,
  httpsBuilds,
  maintenance,
  completeDeferredRuntimeRebuild,
}) {
  const slots = new UpdaterSlots(app + "/updater", 0);
  const { before, data, schema, fixtureHash, serving } = await json(
    "/etc/latex-renderer/ci/transition.json",
  );
  assert.deepEqual(servingBinding(httpsBuilds, process.env), serving);
  if (serving) assert.equal(process.env.TRANSITION_PHASE, "apply");
  assert.equal(await readFile(sentinel, "utf8"), data);
  if (process.env.TRANSITION_PHASE === "recovered") {
    await stage("final-boot");
    const slot = await ready(slots, baseline, target);
    assert.equal(await realpath(current), baselineRoot);
    run("/usr/bin/env", standaloneSmokeArgs);
    await evidence(target, "recovered", slot, {
      recovery: true,
      notify: true,
      render: true,
    });
    return;
  }
  assert.equal(process.env.TRANSITION_PHASE, "apply");
  await stage("fenced-boot");
  assert.equal((await json(policy)).phase, "fenced");
  for (const unit of [manager, listener, timer]) {
    assert(!active(unit));
    assert(
      output("/usr/bin/systemctl", "cat", unit).includes(
        "latex-renderer-preflight-paused",
      ),
    );
  }
  // The v1.7.4 provider owns the two /run lock paths even on a fenced boot.
  run("/usr/bin/systemctl", ["start", "latex-renderer-host-mutation.service"]);
  await stage("preflight-retry");
  await retryHostJob((options) =>
    run(cli, ["server", "update-preflight"], options),
  );
  // recovery-allowed defers this oneshot until preflight is complete.
  run("/usr/bin/systemctl", ["start", recovery]);
  assert.deepEqual(units(), before.units);
  assert.deepEqual(await slots.state(), before.slot);
  // Preflight published a regular verifier here, whichever layout it found.
  const installed = await lstat(local);
  assert(
    installed.isFile() &&
      installed.uid === 0 &&
      (installed.mode & 0o777) === 0o755,
  );
  const config = await json(
    "/usr/lib/n624-latex/server/deploy/scripts/preflight.json",
  );
  assert.equal(
    hash(await readFile(local)),
    config.verifier[output("/usr/bin/uname", "-m")],
  );
  const fixture = readPredecessorFixture(schema);
  assert.equal(hash(JSON.stringify(fixture)), fixtureHash);
  if (serving) {
    const { servePredecessor } = await import("./https-serving-guest.mjs");
    const result = await servePredecessor({
      root,
      run,
      stage,
      target,
      httpsBuilds,
      maintenance,
      historical: baselineRoot,
      fixture,
      data,
      completeDeferredRuntimeRebuild,
    });
    return evidence(target, "serving-a", result.slot, {
      serving,
      result,
      notify: true,
      render: true,
      routesVerified: true,
      recoveryVerified: true,
      listenerStopped: true,
    });
  }
  const databaseBefore = readRecoveryDatabase(undefined, fixture.job.id);
  let host, resumeTriggers;
  await stage("bootstrap");
  await maintenance.pause();
  await withRestoration(
    () =>
      applyWithInstalledController({
        run,
        slots,
        from: baseline,
        release: target,
        packagedReady: async (slot) => {
          assert.equal(await ready(slots, baseline, target), slot);
          maintenance.resume();
          host = await capturePredecessorHost({
            root,
            run,
            baselineSource: baselineRoot,
          });
          await stage("controller-apply");
          await evidence(target, "ready", slot, {
            notify: true,
            restoredUnits: true,
          });
          await maintenance.pause();
          if (idleBackup) resumeTriggers = await idleDatabase(run);
        },
      }),
    () => resumeTriggers?.(),
  );
  await maintenance.deployed(true);
  await stage("runtime-rebuild");
  await completeDeferredRuntimeRebuild();
  await stage("candidate-smoke");
  const slot = await ready(slots, target, target);
  const configRecovery = process.env.HTTPS_CONFIG_RECOVERY === "true";
  if (configRecovery) await stage("config-fixture");
  await verifyPredecessorFixture(fixture, await expectedSchema(target.source));
  assert.equal(await readFile(sentinel, "utf8"), data);
  if (configRecovery) await rehearsalSmoke(run, stage, "config-smoke");
  else run("/usr/bin/env", standaloneSmokeArgs);
  // Recovery restores the predecessor's Manager state. Keep only the
  // candidate's public identity in the already bounded applied record.
  let fontRuntime;
  if (
    target.sourceRef &&
    process.env.INGRESS_REHEARSAL === "false" &&
    mode === "classic" &&
    tag === transitionBaselineTag("earliest") &&
    /^ID=debian$/m.test(await readFile("/etc/os-release", "utf8"))
  ) {
    const { captureRuntime } = await import("./font-images.mjs");
    fontRuntime = await captureRuntime(imageRoot, target.source);
  }
  if (configRecovery) await stage("config-resume");
  maintenance.resume();
  if (configRecovery) await stage("config-applied");
  await evidence(target, "applied", slot, {
    data: true,
    render: true,
    fontRuntime,
  });
  if (configRecovery) await stage("config-pause");
  await maintenance.pause();
  if (process.env.INGRESS_REHEARSAL === "true") {
    assert(
      target.sourceRef &&
        process.env.GITHUB_WORKFLOW_REF?.includes(
          "/server-update-validation.yml@refs/heads/",
        ),
    );
    let control;
    if (
      mode === "classic" &&
      tag === transitionBaselineTag("earliest") &&
      process.env.HOSTNAME_ACCEPTANCE === "false" &&
      /^ID=debian$/m.test(await readFile("/etc/os-release", "utf8"))
    ) {
      await stage("https-pair");
      const { rehearsePair } = await import("./https-pair-guest.mjs");
      control = await rehearsePair(target, slot, baselineRoot, stage);
    }
    await stage("ingress-fixture");
    const { rehearseIngress } = await import("./ingress-fixture.mjs");
    if (configRecovery) {
      await stage("config-context");
      assert(control);
      const { recoveryContext } = await import("./https-recovery-guest.mjs");
      return rehearseIngress(
        baselineRoot,
        stage,
        fixture.owner.id,
        recoveryContext(target, slot, baselineRoot, control),
      );
    }
    return rehearseIngress(baselineRoot, stage, fixture.owner.id);
  }
  if (idleBackup) {
    await verifyIdleBackup(run);
    if (target.sourceRef) verifyRetirementBackup(run, slot);
  }
  await stage("recovery-point");
  const store = new RecoveryStore("/var/lib/latex-renderer-update-recovery");
  const { recovered, retained } = await verifyUpdateRecoveryPoint({
    root,
    recovery: store,
    release: baseline,
    databaseBefore,
    data,
    run,
  });
  await stage("recovery-journal");
  // Scheduled maintenance can hold the host lock for a moment.
  const guarded = (...args) =>
    retryHostJob(() => output(cli, "server", "recovery", ...args), {
      recovery: true,
    });
  const status = async () => JSON.parse(await guarded("status"));
  const checked = await status();
  assert(
    !checked.pending && checked.points.some(({ id }) => id === retained.id),
  );
  // Rehearse the documented review of an interrupted recovery journal on
  // the verified point. Never acknowledge a real pending operation.
  await writeFile(
    join(store.root, "operation.json"),
    JSON.stringify({
      format: 1,
      owner: { pid: 1, boot: "previous-boot", start: "1" },
      pointId: retained.id,
      units: [],
    }),
    { flag: "wx", mode: 0o600 },
  );
  assert((await status()).pending);
  await guarded("acknowledge", retained.id);
  assert.equal((await status()).pending, false);
  await stage("rollback");
  const route = await rollbackApplication(target, () =>
    restorePredecessor({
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
      passwordFile: "/etc/latex-renderer/ci/password",
      sentinel,
      data,
    }),
  );
  await verifyPredecessorFixture(fixture, schema);
  assert.equal(await realpath(current), baselineRoot);
  assert.equal(await ready(slots, baseline, target), slot);
  await stage("advisory");
  await maintenance.pause();
  await verifyLegacyServices(run);
  maintenance.resume();
  await evidence(target, "restored", slot, {
    route,
    verifiedRecovery: true,
    advisory: true,
    backup: true,
  });
}
