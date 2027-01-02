import assert from "node:assert/strict";
import childProcess, { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";

const scenario = process.env.GROWTH_SCENARIO;
// Commit after re-estimation, outside the snapshot writer's file limit.
if (scenario === "twice" && basename(process.argv[1]) === "backup.mjs") {
  const { spawn } = childProcess;
  let writers = 0;
  childProcess.spawn = (file, ...args) => {
    if (file === "/usr/bin/prlimit" && ++writers === 2) {
      const db = new DatabaseSync(process.env.DATABASE_PATH);
      try {
        db.exec("INSERT INTO retained_history VALUES (zeroblob(24*1024*1024))");
      } finally {
        db.close();
      }
    }
    return spawn(file, ...args);
  };
  syncBuiltinESMExports();
}

// Observe the real prlimit child before it opens the DB on each attempt.
if (basename(process.argv[1]) === "backup-snapshot.mjs") {
  const [, , source, snapshot] = process.argv;
  const coordination = process.env.BACKUP_SOURCE_COORDINATION_DIR;
  const attempts = join(dirname(source), "attempts");
  const retry = existsSync(attempts);
  const limits = readFileSync("/proc/self/limits", "utf8");
  const [, soft, hard] = /^Max file size\s+(\d+)\s+(\d+)/m.exec(limits);
  appendFileSync(attempts, soft + "\n");
  assert.equal(soft, hard);
  assert.match(limits, /^Max core file size\s+0\s+0\s/m);
  assert.deepEqual(readdirSync(dirname(snapshot)), []);
  assert.deepEqual(readdirSync(process.env.BACKUP_DIRECTORY), [
    "existing.tar.age",
  ]);
  assert.deepEqual(readdirSync(coordination).sort(), [
    "management-backup.json",
    "snapshot.lock",
  ]);
  const record = JSON.parse(
    readFileSync(join(coordination, "management-backup.json"), "utf8"),
  );
  assert.equal(record.backup.state, "running");
  assert.equal(record.backup.process.pid, process.ppid);
  assert.equal(
    spawnSync("/usr/bin/flock", [
      "-n",
      join(coordination, "snapshot.lock"),
      "true",
    ]).status,
    1,
  );

  if (scenario === "stderr" || (retry && scenario === "other")) {
    writeFileSync(snapshot, "");
    truncateSync(snapshot, Number(soft));
    process.stderr.write(
      "SIGXFSZ: EFBIG, SQLITE_FULL, No space left on device\n",
    );
    process.exit(1);
  }
  if (scenario === "ioerr") {
    writeFileSync(snapshot, "");
    truncateSync(snapshot, Number(soft));
    const prepare = DatabaseSync.prototype.prepare;
    DatabaseSync.prototype.prepare = function (sql) {
      if (sql === "VACUUM INTO ?")
        throw Object.assign(new Error("Unrelated I/O error"), {
          code: "ERR_SQLITE_ERROR",
          errcode: 10,
        });
      return prepare.call(this, sql);
    };
  }
  if (scenario === "short" || scenario === "unchanged") {
    writeFileSync(snapshot, "partial");
    if (scenario === "unchanged") truncateSync(snapshot, Number(soft));
    // Simulate the snapshot writer reporting the limit. The real writer
    // exercises kernel delivery in the success and repeated-growth cases.
    process.exit(74);
  }
}
