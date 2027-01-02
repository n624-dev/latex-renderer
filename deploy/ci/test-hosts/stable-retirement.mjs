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
import { URL } from "node:url";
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

export async function checkFontRetirement(run, slot, owner, target, record) {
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
  const fixture = await readFile(
    new URL("./stable-fonts.mjs", import.meta.url),
    "utf8",
  );
  const inputs = {};
  for (const name of ["Axis.ttf", "Features.otf"])
    inputs[name] = await readFile(
      "tests/fixtures/managed-fonts/" + name,
      "base64",
    );
  run(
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
    ],
    {
      cwd: current,
      timeout: 600000,
      input: JSON.stringify(inputs),
      stdio: ["pipe", "inherit", "inherit"],
    },
  );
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
