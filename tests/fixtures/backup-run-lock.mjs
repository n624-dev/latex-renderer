import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import promises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { sameInode } from "../../deploy/scripts/mutation-lock.mjs";
import { UpdaterSlots } from "../../deploy/scripts/updater-slots.mjs";
import "./host-readings.mjs";

const root = process.env.TMPDIR;
const directory = process.env.BACKUP_SOURCE_COORDINATION_DIR;
const marker = (name) => join(root, name);
const [, , action, archive] = process.argv;

async function hold(start, end) {
  fs.writeFileSync(marker(start), "");
  const deadline = Date.now() + 15_000;
  while (!fs.existsSync(marker("finish"))) {
    assert.ok(Date.now() < deadline);
    await delay(20);
  }
  fs.writeFileSync(marker(end), "");
}

if (action === "encrypt") {
  assert.ok(sameInode(fs.statSync(directory), fs.fstatSync(4)));
  await hold("encrypting", "encrypted");
} else if (action === "upload") {
  assert.ok(fs.statSync(archive).size > 0);
  assert.match(archive, /\.tar\.age$/);
  assert.equal(process.argv.length, 4);
  assert.equal(process.env.STORAGE_ROOT, root);
  assert.equal(process.env.DATABASE_PATH, marker("renderer.sqlite3"));
  assert.equal(process.env.INVOCATION_ID, undefined);
  if (process.env.UPLOAD_MODE) await hold("uploading", "uploaded");
  if (process.env.UPLOAD_MODE === "failure") process.exitCode = 1;
} else {
  assert.equal(action, "--create-only");
  // Keep the real state reader, including its checks on the directory and
  // file. Never read the test runner's own installation.
  const state = UpdaterSlots.prototype.state;
  UpdaterSlots.prototype.state = function () {
    assert.equal(this.root, "/opt/latex-renderer/updater");
    assert.equal(this.uid, 0);
    return state.call(new UpdaterSlots(marker("updater")));
  };
  const { readFile, open } = promises;
  promises.open = (path, ...args) => {
    // Never enter the host's retention state on a simulated sender failure.
    if (path === "/var/lib/latex-renderer-backup-verification")
      return open(marker("absent-verification"), ...args);
    return open(path, ...args);
  };
  promises.readFile = async (path, ...args) => {
    const group = "/sys/fs/cgroup/system.slice/latex-renderer-backup.service/";
    if (path === group + "cgroup.stat") return "nr_descendants 0\n";
    if (path === group + "cgroup.procs")
      return process.env.EXTRA_MEMBER
        ? `${process.ppid}\n${process.pid}\n`
        : `${process.pid}\n`;
    return readFile(path, ...args);
  };
  const { readFileSync, renameSync } = fs;
  let runFd;
  function observe(name) {
    assert.ok(sameInode(fs.statSync(directory), fs.fstatSync(runFd)));
    assert.match(
      readFileSync(`/proc/self/fdinfo/${runFd}`, "utf8"),
      /FLOCK\s+ADVISORY\s+READ/,
    );
    fs.appendFileSync(marker("commands"), name + "\n");
  }
  let previous;
  fs.renameSync = (from, to) => {
    renameSync(from, to);
    if (!directory || to !== join(directory, "management-backup.json")) return;
    // A failure-only update can carry an unchanged running publication.
    // Observe actual transitions, after the rename, without vetoing a write.
    try {
      const { backup } = JSON.parse(readFileSync(to, "utf8"));
      if (JSON.stringify(previous) === JSON.stringify(backup)) return;
      previous = backup;
      if (backup.state === "finished")
        fs.appendFileSync(marker("commands"), "finished\n");
      else if (backup.state === "running")
        observe(backup.archiveReady ? "published" : "running");
    } catch (error) {
      // saveWorkRecord deliberately catches filesystem errors.
      process.stderr.write(String(error));
      process.exitCode = 1;
    }
  };
  fs.readFileSync = (path, ...args) => {
    if (path === "/var/lib/latex-renderer-backup-verification/requested.json")
      return "{}";
    return readFileSync(path, ...args);
  };
  const { spawn } = childProcess;
  childProcess.spawn = (command, args, options) => {
    if (command === "/usr/bin/flock") {
      const child = spawn(command, args, options);
      if (args[0] === "--shared")
        child.once("close", (code) => {
          if (code === 75) fs.writeFileSync(marker("contended"), "");
          if (code === 0) runFd = options.stdio[3];
        });
      return child;
    }
    if (directory) {
      const inherited = options.stdio.slice(3);
      if (command === process.execPath && args.includes("upload")) {
        assert.equal(inherited.length, 0);
        fs.appendFileSync(marker("commands"), "upload\n");
        return spawn(command, args, options);
      }
      // age already has the private staging lock on descriptor 3.
      assert.equal(inherited.length, command === "age" ? 2 : 1);
      assert.equal(inherited.at(-1), runFd);
      observe(command);
      if (command === "age" && process.env.HOLD_ENCRYPTION)
        return spawn(
          process.execPath,
          [import.meta.filename, "encrypt"],
          options,
        );
    }
    return spawn(command, args, options);
  };
  syncBuiltinESMExports();
}
