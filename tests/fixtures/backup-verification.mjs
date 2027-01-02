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
const control = import.meta.resolve("../../deploy/scripts/backup-control.mjs");
const retention = import.meta
  .resolve("../../deploy/scripts/backup-retention.mjs");
registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    if (url === control) {
      // No installed mutation lock, resource profile or creation directory.
      result.source = result.source.toString().replace(
        "runVerification(verifyLatest)",
        `runVerification(verifyLatest, {
            admit: async () => guardHostMutation(await exclusive(process.env.TMPDIR), process.env.TMPDIR, true),
            resources: () => () => ({reasons: []}),
            lock: path => exclusive(path === backupCoordinationDirectory ? process.env.BACKUP_DIRECTORY : path),
            now: () => Number(process.env.VERIFY_ELAPSED_MS ?? 0),
          })`,
      );
    }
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
  if (process.env.STALL_GUARD === "1") {
    const { mock } = await import("node:test");
    mock.timers.enable({ apis: ["setTimeout"] });
    const { lstat } = fs;
    fs.lstat = async (path, ...args) => {
      if (path !== join(process.env.TMPDIR, "pending.json"))
        return lstat(path, ...args);
      // The real guard has the host lock but cannot finish the restore check.
      await fs.writeFile(join(process.env.TMPDIR, "guard-started"), "");
      mock.timers.tick(30 * 60_000);
      throw new Error("Admission had no watchdog");
    };
  }
  const { execFileSync } = childProcess;
  childProcess.execFileSync = (file, args, options) => {
    if (file === "/usr/bin/getent") {
      // The check passed, but the deadline expires while saving the receipt.
      if (process.env.EXPIRE_RECEIPT) process.env.VERIFY_ELAPSED_MS = "1800000";
      throw Object.assign(new Error("No backup group"), { status: 2 });
    }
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
    assert.ok(options.timeout > 0 && options.timeout <= 30 * 60_000);
    assert.equal(options.killSignal, "SIGKILL");
    if (process.env.STALL_VERIFIER === "1") {
      // Stall after printing a report, before successful cleanup and exit.
      assert.equal(options.timeout, 1500);
      return execFileSync(
        file,
        [
          "-e",
          `
        process.on("SIGTERM", () => {});
        require("node:fs").writeFileSync(process.argv[1], String(process.pid));
        console.log(JSON.stringify({event:"restore_test.completed"}));
        setTimeout(() => process.exit(0), 6000);
      `,
          join(process.env.TMPDIR, "child.pid"),
        ],
        options,
      );
    }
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
  if (
    process.env.FAIL_ARCHIVE_CLOSE === "1" ||
    process.env.STALL_VERIFIER === "1"
  ) {
    const { open } = fs;
    fs.open = async (path, ...args) => {
      const handle = await open(path, ...args);
      if (typeof path === "string" && path.endsWith(".tar.age")) {
        if (process.env.STALL_VERIFIER === "1") {
          // Leave 1.5 seconds on the real synchronous child timeout.
          process.env.VERIFY_ELAPSED_MS = "1798500";
          return handle;
        }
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
