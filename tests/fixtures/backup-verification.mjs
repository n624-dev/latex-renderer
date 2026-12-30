import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs/promises";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import "./host-readings.mjs";

// Keep the real verify-latest selection, lock, restore test and receipt writer.
// Substitute only the installed state path and privileged host lookups.
const receipt = join(process.env.CREDENTIALS_DIRECTORY, "latest.json");
const retention = import.meta
  .resolve("../../deploy/scripts/backup-retention.mjs");
registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    if (url === retention) {
      const installed =
        '"/var/lib/latex-renderer-backup-verification/latest.json"';
      const source = result.source.toString();
      assert.ok(source.includes(installed));
      result.source = source.replace(installed, () => JSON.stringify(receipt));
    }
    return result;
  },
});
if (process.argv[2] === "verify-latest") {
  process.geteuid = () => 0;
  const { execFileSync } = childProcess;
  childProcess.execFileSync = (file, args, options) => {
    if (file === "/usr/bin/getent")
      throw Object.assign(new Error("No backup group"), { status: 2 });
    assert.equal(file, "/proc/self/exe");
    assert.equal(
      args[0],
      join(process.cwd(), "deploy/scripts/restore-test.mjs"),
    );
    assert.deepEqual(options.env, {
      PATH: "/usr/bin:/bin",
      BACKUP_AGE_IDENTITY_FILE: join(
        process.env.CREDENTIALS_DIRECTORY,
        "age-identity",
      ),
    });
    assert.deepEqual(options.stdio, ["inherit", "pipe", "inherit"]);
    assert.ok(options.maxBuffer > 0 && options.maxBuffer <= 1024 * 1024);
    const report = execFileSync(file, args, {
      ...options,
      env: { ...options.env, TMPDIR: process.env.TMPDIR },
    });
    if (process.env.FAIL_CHILD_AFTER_REPORT === "1") {
      // Model execFileSync rejecting after the verifier printed its report.
      // Use text so a leaked error or cause is visible in the parent log.
      const stdout = report.toString();
      assert.equal(JSON.parse(stdout).event, "restore_test.completed");
      process.stderr.write("Injected verifier cleanup failure\n");
      throw Object.assign(new Error("Verifier exited with status 1"), {
        status: 1,
        stdout,
        output: [null, stdout, null],
      });
    }
    return report;
  };
  if (process.env.FAIL_ARCHIVE_CLOSE === "1") {
    const { open } = fs;
    fs.open = async (path, ...args) => {
      const handle = await open(path, ...args);
      if (typeof path === "string" && path.endsWith(".tar.age")) {
        const close = handle.close.bind(handle);
        handle.close = async () => {
          await close();
          throw new Error("Injected archive close failure");
        };
      }
      return handle;
    };
  }
  if (process.env.FAIL_RECEIPT_RENAME === "1") {
    const { rename } = fs;
    fs.rename = async (from, to) => {
      if (to === receipt)
        throw Object.assign(
          new Error("ENOSPC publishing verification receipt"),
          { code: "ENOSPC" },
        );
      return rename(from, to);
    };
  }
}
if (process.env.FAIL_BACKUP_LINK) {
  const code = process.env.FAIL_BACKUP_LINK;
  const { link } = fs;
  fs.link = async (from, to) => {
    if (basename(from).startsWith(".pending-lease-")) {
      assert.equal(dirname(from), process.env.BACKUP_SOURCE_COORDINATION_DIR);
      assert.equal(
        to,
        join(dirname(from), basename(from).slice(".pending-".length)),
      );
      assert.equal((await fs.stat(from)).size, 0);
      return link(from, to);
    }
    assert.equal(process.env.INVOCATION_ID, undefined);
    assert.equal(basename(from), "encrypted.age");
    assert.equal(dirname(to), process.env.BACKUP_DIRECTORY);
    assert.ok((await fs.stat(from)).size > 0);
    throw Object.assign(new Error(`${code} publishing backup`), {
      code,
      syscall: "link",
    });
  };
}
syncBuiltinESMExports();
