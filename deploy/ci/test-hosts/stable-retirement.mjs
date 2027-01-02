import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { URL, fileURLToPath } from "node:url";
import {
  canDiagnose,
  diagnose,
  readerEvidence,
} from "./stable-font-diagnostic.mjs";
import { monitor, scheduledRefresh } from "./stable-weekly.mjs";
import {
  readVerificationReceipt,
  verificationReceiptPath,
} from "../../scripts/backup-retention.mjs";
import { buildFileDigest } from "../../scripts/release-build-digest.mjs";
import {
  readSetupDatabase,
  setupDatabasePath,
} from "../../scripts/server-setup-state.mjs";
import { stage, verifyBackup, verifyRetirementBackup } from "./transition.mjs";

const current = "/opt/latex-renderer/current";
const admin = "latex-renderer-admin-api.service";
const cleanup = "latex-renderer-cleanup.service";
const old = "updop_ci_1";
const file = (hash) => "/var/lib/latex-renderer/storage/fonts/" + hash;

// On failure ask only the Worker's existing rootless daemon for lifecycle
// events of the fixed reader. Never emit a container command or its stderr.
function readerEvents(run, uid, since) {
  try {
    const events = run(
      "/usr/sbin/runuser",
      [
        "-u",
        "latex-render-worker",
        "--",
        "/usr/bin/env",
        "-i",
        "PATH=/usr/bin:/bin",
        "DOCKER_HOST=unix:///run/user/" + uid + "/docker.sock",
        "/usr/bin/docker",
        "events",
        "--since",
        String(since),
        "--until",
        String(Math.floor(Date.now() / 1000) + 1),
        "--filter",
        "type=container",
        "--filter",
        "label=latex-renderer.font-inspection",
        "--format",
        '{{.Action}} {{index .Actor.Attributes "exitCode"}}',
      ],
      { encoding: "utf8", stdio: "pipe", timeout: 5000, maxBuffer: 16384 },
    )
      .split("\n")
      .map((line) => line.trim())
      .filter((line) =>
        /^(create|start|die [0-9]{1,3}|destroy|oom)$/.test(line),
      );
    return readerEvidence(events);
  } catch {
    return { events: null };
  }
}
const read = (query) =>
  readSetupDatabase(setupDatabasePath, (db) => db.prepare(query).all());
const registrations = () =>
  read(
    "SELECT o.id,o.role,f.id AS font,f.sha256 FROM font_update_operations o " +
      "JOIN font_update_registrations r ON r.operation_id=o.id JOIN font_versions f ON f.id=r.font_id " +
      "WHERE o.status='succeeded' AND f.state='ready' ORDER BY o.revision",
  );
const sealed = () =>
  read(
    "SELECT operation_id,font_id,sha256,retired_at FROM font_generation_retirements JOIN font_retired_registrations USING(operation_id)",
  );

// Supply just this observer's two clock readings. Record the first UTC
// sample in the past and advance the second monotonic reading, so the guest
// need not have 30 days of uptime. The seal uses the real retirement date.
const clock = String.raw`import assert from "node:assert/strict";
import { FontGenerationRetention } from "/opt/latex-renderer/current/packages/database/dist/index.js";
assert(process.getuid() > 0);
const observe = FontGenerationRetention.prototype.observe;
FontGenerationRetention.prototype.observe = function () {
  if (this.id === "updop_ci_1") {
    const wait = 30 * 86400000;
    const first = !this.observation;
    this.now = () => ({
      utc: Date.now() - (first ? wait : 0),
      monotonic: process.hrtime.bigint() + (first ? 0n : BigInt(wait) * 1000000n)
    });
  }
  return observe.call(this);
};
`;

async function waitFor(test, reason) {
  const deadline = Date.now() + 180000;
  while (!test()) {
    assert(Date.now() < deadline, reason);
    await delay(1000);
  }
}

async function observe(ctl, show) {
  const dir = "/run/systemd/system/" + admin + ".d";
  const hook = "/run/ci-font-clock.mjs";
  const path = dir + "/90-ci-font-clock.conf";
  await mkdir(dir, { recursive: true });
  await writeFile(hook, clock, { flag: "wx", mode: 0o644 });
  await writeFile(
    path,
    "[Service]\nEnvironment=NODE_OPTIONS=--import=" + hook + "\n",
    { flag: "wx" },
  );
  try {
    ctl("daemon-reload");
    ctl("restart", admin);
    const pid = show(admin, "MainPID");
    assert.match(pid, /^[1-9]\d*$/);
    assert.equal(
      await realpath("/proc/" + pid + "/cwd"),
      await realpath(current),
    );
    const first = () =>
      read(
        "SELECT unreferenced_since FROM font_generation_retention WHERE operation_id='updop_ci_1'",
      )[0];
    await waitFor(
      () =>
        Date.parse(first()?.unreferenced_since) <= Date.now() - 30 * 86400000,
      "Missing first Admin API clock observation",
    );
    assert.deepEqual(sealed(), []);
    await waitFor(
      () => sealed().length === 1,
      "Admin API did not retire the unreferenced generation",
    );
    assert.equal(show(admin, "MainPID"), pid);
  } finally {
    await rm(path);
    ctl("daemon-reload");
    ctl("restart", admin);
    await rm(hook);
  }
}

export async function checkFontRetirement(
  run,
  slot,
  owner,
  target,
  record,
  cell,
) {
  const ctl = (...args) =>
    run("/usr/bin/systemctl", args, {
      encoding: "utf8",
      stdio: "pipe",
      timeout: 90000,
    }).trim();
  const show = (unit, key) => ctl("show", "-p", key, "--value", unit);
  const backup = "latex-renderer-backup.service";
  const verify = "latex-renderer-backup-verify.service";
  for (const unit of [admin, cleanup, backup]) {
    assert.equal(
      show(unit, "User"),
      unit === backup ? "latex-renderer-backup" : "latex-renderer",
    );
    assert.equal(show(unit, "Group"), "latex-renderer");
    assert.equal(show(unit, "ProtectSystem"), "strict");
  }
  assert.equal(show(verify, "Group"), "latex-renderer-backup");
  assert.equal(show(verify, "ProtectSystem"), "strict");
  const permissions = () =>
    run(
      "/usr/bin/stat",
      [
        "-c",
        "%F %U:%G %a",
        "/var/lib/latex-renderer/storage",
        "/var/lib/latex-renderer/backups",
        "/run/latex-renderer-backup-coordination",
        "/var/lib/latex-renderer-backup-verification",
      ],
      { encoding: "utf8", stdio: "pipe", env: { LC_ALL: "C" } },
    )
      .trim()
      .split("\n");
  const directories = permissions();
  assert.deepEqual(directories, [
    "directory latex-renderer:latex-renderer 2770",
    "directory latex-renderer-backup:latex-renderer 750",
    "directory root:latex-renderer 2770",
    "directory root:latex-renderer-backup 750",
  ]);
  await stage("stable-font-worker");
  const worker = "latex-renderer-worker.service";
  ctl("start", worker);
  const pid = show(worker, "MainPID");
  assert.match(pid, /^[1-9]\d*$/);
  const args = [
    "-I",
    "-B",
    "-S",
    fileURLToPath(new URL("./stable-font-access.py", import.meta.url)),
    pid,
  ];
  const inspectAccess = () =>
    JSON.parse(
      run("/usr/bin/python3", args, {
        encoding: "utf8",
        stdio: "pipe",
        timeout: 15000,
      }),
    );
  const access = inspectAccess();
  const diagnostic = process.env.DIAGNOSE_FONT_503;
  await record("stable-font-access", {
    ...access,
    diagnosticRequested: diagnostic === "true",
  });
  assert.equal(access.pid, Number(pid));
  assert.equal(access.rootless, true);
  assert.equal(access.seccomp, true);
  assert.equal(access.apparmor, false);
  assert.equal(access.timeout, 180);
  const fixture = (
    await Promise.all(
      ["./stable-font-operation.mjs", "./stable-fonts.mjs"].map((file) =>
        readFile(new URL(file, import.meta.url), "utf8"),
      ),
    )
  ).join("\n");
  const inputs = {};
  for (const name of ["Axis.ttf", "Features.otf"])
    inputs[name] = await readFile(
      "tests/fixtures/managed-fonts/" + name,
      "base64",
    );
  const input = JSON.stringify(inputs);
  const execute = (mode) => {
    let output;
    try {
      output = run(
        "/usr/sbin/runuser",
        [
          "-u",
          "latex-renderer",
          "--",
          "/usr/bin/env",
          "-i",
          "PATH=/usr/local/bin:/usr/bin:/bin",
          "/usr/local/bin/node",
          "--input-type=module",
          "--eval",
          fixture,
          owner,
          "stable-host",
          mode,
        ],
        {
          cwd: current,
          timeout: mode === "inspect" ? 185000 : 600000,
          input,
          encoding: "utf8",
          stdio: ["pipe", "pipe", "inherit"],
        },
      );
    } catch {
      throw new Error("Installed font " + mode + " failed");
    }
    return JSON.parse(output);
  };
  const original = await buildFileDigest(
    "tests/fixtures/managed-fonts/Axis.ttf",
  );
  const attempt = async () => {
    assert.equal(show(worker, "MainPID"), pid);
    let result;
    const probe = await monitor("retirement", () => {
      result = execute("inspect");
    }).catch(() => null);
    assert.equal(show(worker, "MainPID"), pid);
    if (
      !result ||
      !probe ||
      probe.worker !== access.worker ||
      probe.original !== original ||
      probe.worker !== result.worker ||
      probe.original !== result.original ||
      probe.error !== result.error ||
      probe.output !== result.output
    )
      return {
        status: result?.status ?? null,
        error: "unverified",
        peerError: probe?.error ?? null,
      };
    return { ...probe, status: result.status };
  };
  const since = Math.floor(Date.now() / 1000);
  const probe = await attempt();
  if (probe.status !== 200 || probe.output !== original) {
    const observed = inspectAccess();
    await record("stable-font-handoff", {
      ...probe,
      registered: false,
      ...readerEvents(run, access.worker, since),
      daemonMapping: observed.daemonMapping,
    });
    if (canDiagnose(diagnostic, cell, observed, original, probe)) {
      assert.deepEqual(
        { ...access, daemonMapping: observed.daemonMapping },
        observed,
      );
      await diagnose({
        args,
        access: observed,
        first: probe,
        target,
        attempt,
        record,
      });
    }
    throw new Error(
      "Installed Worker inspection failed without temporary access",
    );
  }
  const observed = inspectAccess();
  assert.deepEqual(
    { ...access, daemonMapping: observed.daemonMapping },
    observed,
  );
  assert.equal(observed.daemonMapping, "matched");
  let operations;
  try {
    operations = execute("register");
    assert.equal(show(worker, "MainPID"), pid);
    assert.equal(operations.loaded, 3);
    assert.equal(operations.extracted, original);
  } finally {
    await record("stable-font-handoff", {
      ...probe,
      operations,
      registered: !!operations,
      daemonMapping: observed.daemonMapping,
      ...(!operations && readerEvents(run, access.worker, since)),
    });
  }
  const rows = registrations();
  assert.deepEqual(
    rows.map((r) => r.role),
    ["retained", "last_good", "active"],
  );
  const [candidate, ...protectedRows] = rows;
  assert.equal(candidate.id, old);
  assert.equal(
    candidate.sha256,
    await buildFileDigest("tests/fixtures/managed-fonts/Axis.ttf"),
  );
  assert(protectedRows.every((r) => r.sha256 !== candidate.sha256));
  for (const row of rows)
    assert.equal(await buildFileDigest(file(row.sha256)), row.sha256);
  assert.deepEqual(sealed(), []);
  assert.deepEqual(
    read(
      "SELECT font_id FROM job_fonts UNION SELECT font_id FROM revision_fonts",
    ),
    [],
  );
  console.log("stable-host retained font", candidate.font, candidate.sha256);
  // Retirement also checks idleFontUpdateState, which requires at least one
  // real scheduled event. The maintenance pause can predate the first tick.
  await stage("stable-retirement-refresh");
  const refresh = await scheduledRefresh(slot, target, show);
  await stage("stable-backup-auto-verify");
  const receipt = await verifyBackup(run, true);
  const { archive, verifiedAt } = receipt;
  const confirm = async () => {
    assert.deepEqual(await readVerificationReceipt(verificationReceiptPath), {
      archive,
      verifiedAt,
    });
    verifyRetirementBackup(run, slot, archive);
  };
  await stage("stable-backup-exclusion");
  await confirm();
  assert.deepEqual(registrations(), rows);
  assert.deepEqual(sealed(), []);
  const ciphertext = "/var/lib/latex-renderer/backups/" + archive;
  const digest = await buildFileDigest(ciphertext);
  await record("stable-backup", {
    refresh,
    archive,
    verifiedAt,
    digest,
    slot,
    readersExited: true,
    directories,
    sha256: candidate.sha256,
  });
  await stage("stable-admin-retirement");
  await observe(ctl, show);
  const [{ operation_id, font_id, sha256, retired_at }] = sealed();
  assert.equal(operation_id, old);
  assert.equal(font_id, candidate.font);
  assert.equal(sha256, candidate.sha256);
  assert(Date.parse(retired_at) >= Date.parse(verifiedAt));
  assert.equal(
    read("SELECT state FROM font_versions WHERE state='deleting'").length,
    1,
  );
  assert.equal(await buildFileDigest(file(sha256)), sha256);
  await stage("stable-font-cleanup");
  ctl("start", cleanup);
  await waitFor(
    () => show(cleanup, "ActiveState") === "inactive",
    "Cleanup did not finish",
  );
  assert.equal(show(cleanup, "Result"), "success");
  assert.deepEqual(
    read("SELECT id FROM font_versions ORDER BY id").map((r) => r.id),
    protectedRows.map((r) => r.font).sort(),
  );
  await assert.rejects(lstat(file(sha256)), { code: "ENOENT" });
  assert.deepEqual(registrations(), protectedRows);
  for (const row of protectedRows)
    assert.equal(await buildFileDigest(file(row.sha256)), row.sha256);
  await stage("stable-archive-recheck");
  await confirm();
  assert.deepEqual(permissions(), directories);
  assert.equal(await buildFileDigest(ciphertext), digest);
  // After collection the only copy of these bytes in the backup path must
  // still be recoverable from this exact verified ciphertext.
  const extract = (member) =>
    run(
      "/bin/bash",
      [
        "-euo",
        "pipefail",
        "-c",
        'age -d -i /etc/latex-renderer/secrets/backup-age-identity "$1" | tar -xOf - -- "$2"',
        "extract",
        ciphertext,
        member,
      ],
      {
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 1024 * 1024,
        timeout: 60000,
      },
    );
  const manifest = JSON.parse(extract("manifest.json").toString());
  assert.equal(manifest.application.commit, target.commit);
  assert.equal(manifest.application.version, target.version);
  assert(
    manifest.fonts.some(
      (f) => f.sha256 === sha256 && f.storagePath === "fonts/" + sha256,
    ),
  );
  assert.equal(
    createHash("sha256")
      .update(extract("fonts/" + sha256))
      .digest("hex"),
    sha256,
  );
  return {
    archive,
    verifiedAt,
    digest,
    retired_at,
    sha256,
    removed: true,
    preserved: protectedRows.length,
    archiveRecovered: true,
  };
}
