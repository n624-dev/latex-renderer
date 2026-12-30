import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { sameInode } from "../../deploy/scripts/mutation-lock.mjs";
import "./host-readings.mjs";

const root = process.env.TMPDIR;
const directory = process.env.BACKUP_SOURCE_COORDINATION_DIR;
const marker = (name) => join(root, name);
const [, , action, archive] = process.argv;

if (action === "upload") {
  assert.ok(fs.statSync(archive).size > 0);
  if (directory) {
    assert.ok(sameInode(fs.statSync(directory), fs.fstatSync(3)));
    // An external program can close extra descriptors before doing its work.
    if (process.env.UPLOAD_MODE === "close") fs.closeSync(3);
  }
  if (process.env.UPLOAD_MODE) {
    fs.writeFileSync(marker("uploading"), "");
    const deadline = Date.now() + 15_000;
    while (!fs.existsSync(marker("finish"))) {
      assert.ok(Date.now() < deadline);
      await delay(20);
    }
    fs.writeFileSync(marker("uploaded"), "");
  }
} else {
  assert.equal(action, "--create-only");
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
  fs.renameSync = (from, to) => {
    if (directory && to === join(directory, "management-backup.json")) {
      const { state } = JSON.parse(readFileSync(from, "utf8")).backup;
      if (state !== "waiting") observe(state);
    }
    return renameSync(from, to);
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
      // age already has the private staging lock on descriptor 3.
      assert.equal(inherited.length, command === "age" ? 2 : 1);
      assert.equal(inherited.at(-1), runFd);
      observe(command);
    }
    return spawn(command, args, options);
  };
  syncBuiltinESMExports();
}
