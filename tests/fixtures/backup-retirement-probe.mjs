import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";
import process from "node:process";
import { withBackupLeaseState } from "../../deploy/scripts/backup-source-protection.mjs";
import {
  backupIsRunning,
  backupRecords,
  readWorkRecords,
} from "../../deploy/scripts/management-work.mjs";
import "./host-readings.mjs";

const directory = process.env.BACKUP_SOURCE_COORDINATION_DIR;

// Each flock opens the directory afresh. Sharing must succeed and only
// contention (75) counts as evidence that an exclusive attempt was blocked.
function checkRunLock(phase, mode, expected) {
  const result = childProcess.spawnSync(
    "/usr/bin/flock",
    [
      mode,
      "--nonblock",
      "--conflict-exit-code",
      "75",
      directory,
      "/usr/bin/true",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 2000 },
  );
  assert.equal(
    result.status,
    expected,
    `${phase} ${mode}: ${result.error ?? result.stderr}`,
  );
}

async function observe(phase) {
  const copying = phase === "copy";
  const scanned = await withBackupLeaseState(directory, async (state) => {
    checkRunLock(phase, "--shared", 0);
    checkRunLock(
      phase,
      "--exclusive",
      ["upload", "cleanup"].includes(phase) ? 0 : 75,
    );
    assert.equal(state.hasActiveLease, copying);
    assert.ok(state.protectedIds instanceof Set);
    assert.equal(state.protectedIds.size > 0, copying);
    const entries = await fs.readdir(directory);
    assert.equal(
      entries.some((name) => name.startsWith("lease-")),
      copying,
    );
    const { backup } = readWorkRecords(backupRecords(directory));
    const observation = [phase, backup?.state, backupIsRunning(directory)];
    await fs.appendFile(
      join(directory, "observations"),
      JSON.stringify(observation) + "\n",
    );
    return true;
  });
  assert.equal(scanned, true);
}

const [, , mode, ...args] = process.argv;
if (mode === "age") {
  await observe("encryption");
  // Only the local readableBackupPath stand-in is on the fixture's PATH for age.
  childProcess.execFileSync("age", args, { stdio: "ignore" });
} else if (mode === "upload") {
  assert.ok((await fs.stat(args[0])).size > 0);
  await observe("upload");
} else {
  assert.equal(mode, "--create-only");
  const { spawn } = childProcess;
  childProcess.spawn = (command, args, options) =>
    command === "age"
      ? spawn(process.execPath, [import.meta.filename, "age", ...args], options)
      : spawn(command, args, options);
  const { link, mkdir, mkdtemp, rm } = fs;
  fs.mkdtemp = async (prefix, options) => {
    if (basename(prefix) === "latex-renderer-backup-")
      await observe("preflight");
    return mkdtemp(prefix, options);
  };
  fs.mkdir = async (path, options) => {
    if (basename(path) === "fonts") await observe("copy");
    return mkdir(path, options);
  };
  fs.link = async (from, to) => {
    if (basename(to).endsWith(".tar.age")) await observe("publication");
    return link(from, to);
  };
  fs.rm = async (path, options) => {
    if (basename(path).startsWith("latex-renderer-backup-"))
      await observe("cleanup");
    return rm(path, options);
  };
  syncBuiltinESMExports();
}
