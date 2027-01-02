import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, onTestFinished, vi } from "vitest";
import { handleBackupRequest } from "../deploy/scripts/backup-control.mjs";
import { watchBackup } from "./fixtures/backup-failure.js";

const command = vi.hoisted(() =>
  vi.fn<(file: string, args: string[]) => string>(),
);
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFileSync: command,
}));

it("keeps the previous host policy inconclusive until the installed entry changes", async () => {
  const directory = await fs.mkdtemp(join(tmpdir(), "backup-policy-"));
  onTestFinished(() => fs.rm(directory, { recursive: true, force: true }));
  const archive = "latex-renderer-2030-01-01T00-00-00.000Z.tar.age";
  const receiptPath = join(directory, "latest.json");
  const file = join(directory, archive);
  await fs.writeFile(file, "complete");
  await fs.writeFile(
    receiptPath,
    JSON.stringify({ archive, verifiedAt: "2030-01-01T00:00:01.000Z" }),
    { mode: 0o640 },
  );
  const verify = "latex-renderer-backup-verify.service";
  const backup = "latex-renderer-backup.service";
  let old = true;
  let key = true;
  const manual = vi.fn();
  command.mockImplementation((_file, args) => {
    const [verb, property, unit] = args;
    // Exact backup request allowlist in v1.12.2 updater-slot-entry.mjs.
    if (args.length === 3 && (unit === backup || unit === verify)) {
      if (verb === "--no-block" && property === "start") {
        manual(unit);
        return "";
      }
      if (
        verb === "show" &&
        [
          "--property=ActiveState,Result",
          "--property=ActiveState,Result,InvocationID",
        ].includes(property ?? "")
      )
        return unit === verify
          ? "ActiveState=failed\nResult=exit-code\n"
          : "ActiveState=inactive\nResult=success\n";
    }
    if (!old) {
      if (
        args.join(" ") ===
        "show --property=ActiveState,Result,InvocationID,OnSuccess " + backup
      )
        return (
          "ActiveState=inactive\nResult=success\nOnSuccess=" + verify + "\n"
        );
      if (
        args.join(" ") ===
        "show --timestamp=us --property=ActiveState,Result,InvocationID,InactiveExitTimestamp,LoadState " +
          verify
      )
        return "ActiveState=failed\nResult=exit-code\nLoadState=loaded\nInactiveExitTimestamp=Tue 2030-01-01 00:00:02.000001 UTC\n";
    }
    throw new Error("Expected a supported host command and arguments");
  });
  const status = (action = "status") =>
    handleBackupRequest(action + "\n", {
      directory,
      receiptPath,
      fs: {
        ...fs,
        lstat: (async (...args: Parameters<typeof fs.lstat>) => {
          if (args[0] === "/etc/latex-renderer/secrets")
            return fs.lstat(directory);
          if (args[0] === "/etc/latex-renderer/secrets/backup-age-identity")
            return fs.lstat(key ? file : join(directory, "absent"));
          return Object.assign(await fs.lstat(...args), {
            uid: 0,
            mtime: new Date("2030-01-01"),
            mtimeMs: Date.parse("2030-01-01"),
            ctimeMs: Date.parse("2030-01-01"),
          });
        }) as typeof fs.lstat,
      },
    });
  expect(await status()).toMatchObject({
    automaticVerification: "unknown",
    latestVerification: { archive },
    verification: { active: "failed" },
  });
  expect(await status()).not.toHaveProperty("verificationOutcome");
  expect(await status()).toMatchObject({
    nextRuns: { verification: undefined },
  });
  const { restart, store, verifyLatest } = watchBackup(status);
  await restart()(true);
  expect(store.hasOpen("backup_verification_failed")).toBe(false);
  await status("verify");
  expect(manual).toHaveBeenCalledExactlyOnceWith(verify);
  old = false;
  await restart()(true);
  expect(store.hasOpen("backup_verification_failed")).toBe(true);
  old = true;
  await restart()(true);
  expect(store.hasOpen("backup_verification_failed")).toBe(true);
  await fs.unlink(receiptPath);
  await restart()(true);
  key = false;
  expect(await status()).toMatchObject({ automaticVerification: "no_key" });
  await restart()(true);
  expect(verifyLatest).not.toHaveBeenCalled();
});
