import * as fs from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  handleBackupRequest,
  runVerification,
  serveBackupRequest,
  withRetirementStatus,
} from "../deploy/scripts/backup-control.mjs";
import { readFileSync } from "node:fs";
import {
  acquireMutationLockOnHandle,
  guardHostMutation,
} from "../deploy/scripts/mutation-lock.mjs";
import {
  createStartCheck,
  scheduledWork,
} from "../deploy/scripts/management-work.mjs";
import { hostResources } from "./helpers/host-resources.js";
import { backupMarkers, watchBackup } from "./fixtures/backup-failure.js";
import {
  deliveryMessage,
  mailBody,
} from "../apps/admin-api/src/services/notification-transport.js";
import { displayLocales } from "@latex-renderer/shared/locale";
import { adminCatalog } from "../apps/admin-web/src/admin-messages.js";
import { adminCliCatalog } from "../apps/admin-cli/src/messages.js";

const first = "latex-renderer-2030-01-01T00-00-00.000Z.tar.age";
const second = first.replace("01-01", "01-02");
const idle = { active: "inactive", result: "success" };
const service = "latex-renderer-backup-verify.service";
const command = vi.hoisted(() =>
  vi.fn<(file: string, args: string[]) => string>(),
);
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFileSync: command,
}));

async function fixture() {
  const directory = await fs.mkdtemp(join(tmpdir(), "backup-check-"));
  onTestFinished(() => fs.rm(directory, { recursive: true, force: true }));
  const receiptPath = join(directory, "latest.json");
  const archive = join(directory, first);
  await fs.writeFile(archive, "complete");
  await fs.utimes(archive, new Date("2030-01-01"), new Date("2030-01-01"));
  await fs.writeFile(join(directory, second + ".partial"), "");
  const host = {
    key: true,
    loaded: "loaded",
    onSuccess: service,
    creation: "inactive",
    invocation: "",
    creationResult: "success",
    publishedAt: Date.parse("2030-01-01"),
    verification: "inactive",
    result: "success",
    started: "2030-01-01 00:00:02.000000",
  };
  command.mockReset().mockImplementation((_file, args) => {
    if (args[0] !== "show") return "";
    if (args.at(-1) === service)
      return (
        "LoadState=" +
        host.loaded +
        "\nActiveState=" +
        host.verification +
        "\nResult=" +
        host.result +
        "\nInactiveExitTimestamp=Tue " +
        host.started +
        " UTC\n"
      );
    return (
      "ActiveState=" +
      host.creation +
      "\nInvocationID=" +
      host.invocation +
      "\nResult=" +
      host.creationResult +
      "\nOnSuccess=" +
      host.onSuccess +
      "\n"
    );
  });
  const status = (action = "status", retirement = false) =>
    handleBackupRequest(action + "\n", {
      retirement,
      coordinationDirectory: directory,
      directory,
      receiptPath,
      fs: {
        ...fs,
        lstat: (async (...args: Parameters<typeof fs.lstat>) => {
          const file = args[0];
          if (file === "/etc/latex-renderer/secrets")
            return fs.lstat(directory);
          if (file === "/etc/latex-renderer/secrets/backup-age-identity")
            return fs.lstat(host.key ? archive : join(directory, "missing"));
          return Object.assign(await fs.lstat(...args), {
            uid: 0,
            ctimeMs: host.publishedAt,
          });
        }) as typeof fs.lstat,
      },
    });
  const receipt = (verifiedAt = "2030-01-01T00:00:01.000Z") =>
    fs.writeFile(receiptPath, JSON.stringify({ archive: first, verifiedAt }), {
      mode: 0o640,
    });
  return { host, directory, status, receipt };
}

it("holds restore and verification exclusion while retirement uses the fresh status", async () => {
  const events: string[] = [];
  const take = (name: string) => {
    events.push(name);
    return Promise.resolve({
      release: () => {
        events.push("release " + name);
        return Promise.resolve();
      },
    });
  };
  const options = {
    admit: () => take("host"),
    lock: () => take("verification"),
    read: () => {
      events.push("read");
      return Promise.resolve({ checked: true });
    },
  };
  await expect(
    withRetirementStatus((status) => {
      expect(status).toMatchObject({
        checked: true,
        holder: { pid: process.pid },
      });
      expect(events).toEqual(["host", "verification", "read"]);
      return Promise.reject(new Error("rollback"));
    }, options),
  ).rejects.toThrow("rollback");
  expect(events.slice(3)).toEqual(["release verification", "release host"]);
  events.length = 0;
  const use = vi.fn();
  await expect(
    withRetirementStatus(use, {
      ...options,
      lock: () => Promise.reject(new Error("busy")),
    }),
  ).rejects.toThrow("busy");
  expect(events).toEqual(["host", "release host"]);
  await expect(
    withRetirementStatus(use, {
      ...options,
      admit: () => Promise.reject(new Error("restore")),
    }),
  ).rejects.toThrow("restore");
  expect(use).not.toHaveBeenCalled();
});

it("holds only the private retirement request until the client closes its write side", async () => {
  const release = vi.fn(() => Promise.resolve());
  const take = vi.fn(() => Promise.resolve({ release }));
  const read = vi.fn(() => Promise.resolve({ checked: true }));
  const options = { admit: take, lock: take, read };
  for (const message of [
    "status retirement extra\n",
    "status retirement\ncreate\n",
    "create retirement\n",
    "status retirement",
  ]) {
    const stream = new PassThrough();
    stream.end(message);
    await expect(serveBackupRequest(stream, vi.fn(), options)).rejects.toThrow(
      "Invalid backup request",
    );
  }
  await expect(handleBackupRequest("status retirement\n")).rejects.toThrow(
    "Invalid backup request",
  );
  expect(take).not.toHaveBeenCalled();
  const client = new PassThrough();
  const reply = vi.fn();
  const done = serveBackupRequest(client, reply, options);
  try {
    client.write("status reti");
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(take).not.toHaveBeenCalled();
    client.write("rement\n");
    await vi.waitFor(() => expect(reply).toHaveBeenCalledOnce());
    expect(take).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalled();
  } finally {
    client.end();
    await done;
  }
  expect(release).toHaveBeenCalledTimes(2);
});

it("matches a verified local archive during upload only on the locked status path", async () => {
  const { host, directory, status, receipt } = await fixture();
  const mark = backupMarkers(directory);
  const create = "c".repeat(32);
  const verify = "d".repeat(32);
  host.creation = "activating";
  host.invocation = create;
  await mark(create, "start", 10);
  await mark(verify, "start", 20, "verify");
  await mark(verify, "success", 30, "verify");
  await receipt();
  expect(await status()).not.toHaveProperty("verificationOutcome");
  const verified = {
    verificationOutcome: "succeeded",
    latestPairIds: {
      create: "backup_create_" + create,
      verify: "backup_verify_" + verify,
    },
  };
  expect(await status("status", true)).toMatchObject(verified);
  host.invocation = "e".repeat(32);
  expect(await status("status", true)).not.toHaveProperty("latestPairIds");
  host.invocation = create;
  host.creation = "failed";
  host.creationResult = "exit-code";
  await mark(create, "exit-code", 40);
  expect(await status()).toMatchObject({
    backup: { active: "failed", result: "exit-code" },
    backupFailure: "other",
    verificationOutcome: "succeeded",
  });
  expect(await status("status", true)).toMatchObject(verified);
  await fs.writeFile(join(directory, second), "newer");
  expect(await status("status", true)).not.toHaveProperty(
    "verificationOutcome",
    "succeeded",
  );
});

it("keeps ambiguous and orphan outcomes out of the paired creation and verification IDs", async () => {
  const { directory, status, receipt } = await fixture();
  await receipt();
  const mark = backupMarkers(directory);
  const create = "c".repeat(32);
  const verify = "d".repeat(32);
  await mark(create, "start", 10);
  await mark(create, "success", 20);
  await mark(verify, "start", 30, "verify");
  await mark(verify, "success", 40, "verify");
  expect(await status()).not.toHaveProperty("latestPairIds");
  expect(await status("status", true)).toMatchObject({
    verificationOutcome: "succeeded",
    latestPairIds: {
      create: "backup_create_" + create,
      verify: "backup_verify_" + verify,
    },
  });
  await mark(verify, "exit-code", 41, "verify");
  expect(await status("status", true)).not.toHaveProperty("latestPairIds");
  await fs.unlink(join(directory, `audit-verify-${verify}-exit-code`));
  await mark("b".repeat(32), "success", 50);
  expect(await status("status", true)).not.toHaveProperty("latestPairIds");
});

it("uses the same oneshot after scheduled, manual and pre-update creation without a timer, audit dependency or decryption access", () => {
  const read = (name: string) =>
    readFileSync("deploy/systemd/latex-renderer-" + name, "utf8");
  const backup = read("backup.service");
  expect(read("backup.timer")).toContain("OnCalendar=");
  expect(read("backup.timer")).not.toContain("Unit=");
  expect(backup).toContain("OnSuccess=" + service);
  expect(backup).not.toMatch(
    /age-identity|Requires=.*backup-verify|OnFailure=.*backup-verify/,
  );
  expect(backup).toContain("ExecStartPost=!/usr/bin/python3");
  expect(backup).toContain("backup --retention-only");
  expect(read("backup-verify.service")).toContain(
    "ConditionPathExists=/etc/latex-renderer/secrets/backup-age-identity",
  );
  expect(read("backup-verify.service")).toContain(
    "LoadCredential=age-identity:",
  );
  expect(read("backup-verify.service")).toContain("KillMode=control-group");
  expect(read("backup-verify.service")).toContain("KillSignal=SIGKILL");
  expect(read("backup-control.socket")).not.toMatch(/Wants=.*backup/);
  // A failed unit must not wake the Admin API just to retry verification.
  expect(read("cleanup.service")).not.toMatch(
    /is-failed[^\n]*latex-renderer-backup(?:-verify)?\.service/,
  );
  expect(read("public-mcp-gateway-backup.service")).not.toContain("OnSuccess=");
  const prepare = readFileSync("deploy/scripts/prepare-host.sh", "utf8");
  expect(prepare).toContain(
    'if [ -e "$target" ] || [ -L "$target" ]; then continue; fi',
  );
  expect(prepare).not.toMatch(/systemctl .*backup.*timer/);
});

it("finds an unchecked archive without audit markers on restart and after the key returns, and retries a lost start only on a scheduled poll", async () => {
  const { host, status, receipt } = await fixture();
  host.key = false;
  expect(await status()).toMatchObject({ automaticVerification: "no_key" });
  const { restart, verifyLatest, sent } = watchBackup(status);
  await restart()(true);
  expect(verifyLatest).not.toHaveBeenCalled();
  host.key = true;
  await receipt("2029-12-31T23:59:59.000Z");
  expect(await status()).toMatchObject({ automaticVerification: "waiting" });
  const poll = restart();
  await poll();
  expect(verifyLatest).not.toHaveBeenCalled();
  verifyLatest.mockRejectedValueOnce(new Error("systemctl timed out"));
  await poll(true);
  await restart()(true);
  expect(verifyLatest).toHaveBeenCalledTimes(2);
  expect(sent).toEqual({ webhook: [], smtp: [] });
  await receipt();
  await restart()(true);
  expect(verifyLatest).toHaveBeenCalledTimes(2);
  expect(await status()).toMatchObject({ verificationOutcome: "succeeded" });
});

it("checks a published archive after ExecStartPost fails without resolving the cleanup incident", async () => {
  const { host, status, receipt } = await fixture();
  host.creation = "failed";
  host.creationResult = "exit-code";
  expect(await status()).toMatchObject({
    backupFailure: "other",
    automaticVerification: "waiting",
  });
  const { restart, verifyLatest, store, sent } = watchBackup(status);
  await restart()(true);
  expect(verifyLatest).toHaveBeenCalledOnce();
  expect(store.hasOpen("backup_failed")).toBe(true);
  await receipt();
  await restart()(true);
  expect(verifyLatest).toHaveBeenCalledOnce();
  expect(store.hasOpen("backup_failed")).toBe(true);
  expect(store.hasOpen("backup_verification_failed")).toBe(false);
  for (const channel of Object.values(sent))
    expect(channel.map((event) => event.state)).toEqual(["opened"]);
});

it.each([
  "2029-12-31 23:59:59.999999",
  "2030-01-01 00:00:00.000500",
  "2030-01-01 00:00:00.000750",
])(
  "rechecks the next archive when verification started at %s and failed after publication",
  async (started) => {
    const { host, status } = await fixture();
    host.verification = "activating";
    host.started = started;
    host.publishedAt += 0.75; // encrypted bytes written, then linked into place
    const { restart, verifyLatest, store } = watchBackup(status);
    const poll = restart();
    await poll(true);
    expect(verifyLatest).not.toHaveBeenCalled();
    host.verification = "failed";
    host.result = "exit-code";
    expect(await status()).toMatchObject({ automaticVerification: "waiting" });
    expect(await status()).not.toHaveProperty("verificationOutcome");
    await poll(true);
    expect(verifyLatest).toHaveBeenCalledOnce();
    expect(store.hasOpen("backup_verification_failed")).toBe(false);
    host.started = "2030-01-01 00:00:00.000900";
    await restart()(true);
    expect(store.hasOpen("backup_verification_failed")).toBe(true);
    expect(verifyLatest).toHaveBeenCalledOnce();
  },
);

it("keeps manual retries available with automatic starts cleared, even after a cleanup failure", async () => {
  const { host, status, receipt } = await fixture();
  host.onSuccess = "other.service";
  host.creation = "failed";
  host.creationResult = "exit-code";
  const { restart, verifyLatest, store } = watchBackup(status);
  await restart()(true);
  expect(await status()).toMatchObject({ automaticVerification: "disabled" });
  expect(verifyLatest).not.toHaveBeenCalled();
  await receipt();
  await status("verify");
  expect(command.mock.calls.map(([, args]) => args)).toContainEqual([
    "--no-block",
    "start",
    service,
  ]);
  host.verification = "failed";
  host.result = "exit-code";
  await restart()(true);
  expect(store.hasOpen("backup_verification_failed")).toBe(true);
  host.started = "n/a";
  expect(await status()).toMatchObject({ automaticVerification: "unknown" });
  expect(await status()).not.toHaveProperty("verificationOutcome");
  await restart()(true);
  expect(store.hasOpen("backup_verification_failed")).toBe(true);
  expect(verifyLatest).not.toHaveBeenCalled();
});

it("honors a cleared OnSuccess, a mask, running creation and a joined manual verification", async () => {
  const { host, status, receipt } = await fixture();
  const { restart, verifyLatest } = watchBackup(status);
  const poll = restart();
  host.onSuccess = "";
  await poll(true);
  host.onSuccess = service;
  host.loaded = "masked";
  expect(await status()).toMatchObject({ automaticVerification: "disabled" });
  await poll(true);
  host.loaded = "loaded";
  host.creation = "activating";
  await poll(true);
  host.creation = "inactive";
  host.verification = "activating";
  await poll(true);
  await receipt();
  host.verification = "inactive";
  await poll(true);
  expect(verifyLatest).not.toHaveBeenCalled();
  expect(await status()).toMatchObject({
    automaticVerification: "after_backup",
    verificationOutcome: "succeeded",
  });
});

it("detects credential failure before ExecStart even after success, ignores a previous failure during retry and resolves on a new receipt", async () => {
  const { host, status, receipt } = await fixture();
  await receipt();
  host.result = "exit-code";
  host.verification = "failed";
  host.started = "2029-12-31 23:59:59.000000";
  expect(await status()).toMatchObject({ verificationOutcome: "succeeded" });
  host.started = "2030-01-01 00:00:01.500000";
  host.publishedAt += 5000; // later chown during prepare-host
  expect(await status()).toMatchObject({ verificationOutcome: "failed" });
  const { restart, store, verifyLatest } = watchBackup(
    status,
    new Date("2030-01-01T01:00:00Z"),
  );
  const poll = restart();
  await poll(true);
  expect(store.hasOpen("backup_verification_failed")).toBe(true);
  expect(verifyLatest).not.toHaveBeenCalled();
  host.verification = "activating";
  expect(await status()).not.toHaveProperty("verificationOutcome");
  await poll(true);
  expect(store.hasOpen("backup_verification_failed")).toBe(true);
  host.verification = "inactive";
  host.result = "success";
  await restart()(true);
  expect(store.hasOpen("backup_verification_failed")).toBe(true);
  await receipt("2030-01-01T02:00:00.000Z");
  await poll(true);
  expect(store.hasOpen("backup_verification_failed")).toBe(false);
});

function useVerificationClock() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

it("drops all locks and timers between retries for an update, resource pressure and creation, then checks the latest once", async () => {
  const { directory } = await fixture();
  useVerificationClock();
  let elapsed = 0;
  let held = 0;
  const busy = () =>
    Object.assign(new Error("busy"), { code: "MUTATION_LOCK_BUSY" });
  const acquire = () => {
    held++;
    return Promise.resolve({
      release: () => {
        expect(vi.getTimerCount()).toBe(1);
        held--;
        return Promise.resolve();
      },
    });
  };
  const check = createStartCheck({
    now: () => elapsed,
    environment: { RENDERER_MIN_AVAILABLE_MEMORY_BYTES: String(6 * 1024 ** 3) },
    databasePath: join(directory, "absent"),
    read: () => hostResources((elapsed === 30000 ? 4 : 8) * 1024 ** 3),
  });
  const verify = vi.fn((archive: string) => {
    expect(held).toBe(2);
    expect(archive).toBe(second);
    return Promise.resolve();
  });
  await runVerification(verify, {
    directory,
    now: () => elapsed,
    admit: () => (elapsed === 0 ? Promise.reject(busy()) : acquire()),
    lock: () =>
      elapsed === 60000 && held === 2 ? Promise.reject(busy()) : acquire(),
    resources: () => Promise.resolve(() => check("backup_verification")),
    sleep: async (ms) => {
      expect(held).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      elapsed += ms;
      if (elapsed === 90000)
        await fs.writeFile(join(directory, second), "latest");
    },
  });
  expect(held).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(verify).toHaveBeenCalledOnce();
});

it.each([0, 29 * 60_000])(
  "budgets for waiting, admission, verification and startup after %i ms of waits",
  async (wait) => {
    using log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { directory } = await fixture();
    const unit = readFileSync("deploy/systemd/" + service, "utf8");
    const outerMinutes = Number(/^TimeoutStartSec=(\d+)min$/m.exec(unit)?.[1]);
    expect(outerMinutes).toBe(100);
    const waitLimit = scheduledWork.backup_verification.waitMs;
    expect(waitLimit).toBe(30 * 60_000);
    const startupMargin = 10 * 60_000;
    useVerificationClock();
    using timers = vi.spyOn(globalThis, "setTimeout");
    let admissionLimit = 0;
    using exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("Watchdog fired");
    });
    const admissionMs = 5000;
    let held = 0;
    const acquire = () => {
      held++;
      return Promise.resolve({
        release: () => {
          held--;
          return Promise.resolve();
        },
      });
    };
    await expect(
      runVerification(
        (archive, remaining) => {
          expect(archive).toBe(first);
          expect(held).toBe(2);
          expect(performance.now()).toBe(wait + admissionMs);
          const verificationMs = remaining();
          expect(verificationMs).toBe(30 * 60_000);
          expect(outerMinutes * 60_000).toBe(
            waitLimit + admissionLimit + verificationMs + startupMargin,
          );
          vi.advanceTimersByTime(verificationMs - 1);
          expect(remaining()).toBe(1);
          expect(exit).not.toHaveBeenCalled();
          expect(() => vi.advanceTimersByTime(1)).toThrow("Watchdog fired");
          expect(exit).toHaveBeenCalledExactlyOnceWith(1);
          remaining();
          return Promise.resolve();
        },
        {
          directory,
          sleep: (ms) => {
            expect(held).toBe(0);
            expect(vi.getTimerCount()).toBe(0);
            vi.advanceTimersByTime(ms);
            return Promise.resolve();
          },
          admit: () => {
            expect(vi.getTimerCount()).toBe(1);
            admissionLimit = Number(timers.mock.calls.at(-1)?.[1]);
            expect(admissionLimit).toBe(30 * 60_000);
            if (performance.now() === wait) vi.advanceTimersByTime(admissionMs);
            return acquire();
          },
          lock: acquire,
          resources: () =>
            Promise.resolve(() => ({
              reasons:
                performance.now() < wait ? ["management_work_active"] : [],
            })),
        },
      ),
    ).rejects.toThrow("Backup verification timed out");
    expect(log).toHaveBeenCalledTimes(wait / 30_000 + 1);
    expect(vi.getTimerCount()).toBe(0);
    expect(held).toBe(0);
  },
);

it.runIf(process.platform === "linux").each(["STALL_GUARD", "STALL_VERIFIER"])(
  "stops %s, drops its locks and keeps the old receipt and a separate failure incident",
  async (fault) => {
    const { directory, host, receipt, status } = await fixture();
    const archives = join(directory, "archives");
    const admission = join(directory, "admission");
    await fs.mkdir(archives);
    await fs.copyFile(join(directory, first), join(archives, first));
    await fs.mkdir(admission);
    await receipt();
    const previous = await fs.readFile(join(directory, "latest.json"), "utf8");
    const result = spawnSync(
      process.execPath,
      [
        "--import=./tests/fixtures/backup-verification.mjs",
        "deploy/scripts/backup-control.mjs",
        "verify-latest",
      ],
      {
        env: {
          BACKUP_DIRECTORY: archives,
          CREDENTIALS_DIRECTORY: directory,
          TMPDIR: admission,
          [fault]: "1",
        },
        encoding: "utf8",
        timeout: 10_000,
        killSignal: "SIGKILL",
      },
    );
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("Backup verification timed out");
    expect(result.stdout + result.stderr).not.toContain(
      "restore_test.completed",
    );
    if (fault === "STALL_GUARD") {
      expect(await fs.readdir(admission)).toEqual(["guard-started"]);
    } else {
      const pid = Number(
        await fs.readFile(join(admission, "child.pid"), "utf8"),
      );
      expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
    }
    expect(await fs.readFile(join(directory, "latest.json"), "utf8")).toBe(
      previous,
    );
    expect(
      (await fs.readdir(directory)).filter((name) => name.endsWith(".part")),
    ).toEqual([]);
    for (const path of [admission, directory, archives]) {
      const lock = await acquireMutationLockOnHandle(await fs.open(path, "r"));
      await lock.release();
    }
    host.verification = "failed";
    host.result = "exit-code";
    const { restart, store, verifyLatest, sent } = watchBackup(
      status,
      new Date("2030-01-01T01:00:00Z"),
    );
    await restart()(true);
    expect(verifyLatest).not.toHaveBeenCalled();
    expect(store.hasOpen("backup_failed")).toBe(false);
    expect(store.hasOpen("backup_verification_failed")).toBe(true);
    for (const deliveries of Object.values(sent))
      expect(deliveries).toMatchObject([
        { state: "opened", verification: true },
      ]);
  },
);

it.runIf(process.platform === "linux")(
  "releases admission while waiting for updates and restore, then excludes retention until the check fails",
  async () => {
    const { directory } = await fixture();
    const lock = async (path: string, shared = false) =>
      acquireMutationLockOnHandle(await fs.open(join(directory, path), "r"), {
        shared,
      });
    for (const file of ["host", "state", "creation"])
      await fs.writeFile(join(directory, file), "");
    const updater = await lock("host");
    const pending = join(directory, "pending.json");
    await fs.writeFile(pending, "");
    const check = vi.fn(async () => {
      for (const name of ["host", "state"])
        await expect(lock(name)).rejects.toMatchObject({
          code: "MUTATION_LOCK_BUSY",
        });
      await (await lock("creation")).release();
      throw new Error("check failed");
    });
    const sleep = vi
      .fn(async () => {
        // The restore guard must release its shared lock before the retry delay.
        await (await lock("host")).release();
        await fs.unlink(pending);
      })
      .mockImplementationOnce(() => updater.release());
    try {
      await expect(
        runVerification(check, {
          directory,
          admit: async () =>
            guardHostMutation(await lock("host", true), directory, true),
          lock: (path) =>
            lock(path.endsWith("backup-coordination") ? "creation" : "state"),
          resources: () => Promise.resolve(() => ({ reasons: [] })),
          sleep,
        }),
      ).rejects.toThrow("check failed");
      expect(sleep).toHaveBeenCalledTimes(2);
      expect(check).toHaveBeenCalledOnce();
      for (const name of ["host", "state"]) await (await lock(name)).release();
    } finally {
      await updater.release();
    }
  },
);

it("fails the verifier alone at the wait limit", async () => {
  using log = vi.spyOn(console, "error").mockImplementation(() => {});
  let elapsed = 0;
  const verify = vi.fn<() => Promise<void>>();
  await expect(
    runVerification(verify, {
      directory: "/unused",
      now: () => elapsed,
      sleep: (ms) => {
        elapsed += ms;
        return Promise.resolve();
      },
      admit: () =>
        Promise.reject(
          Object.assign(new Error("busy"), { code: "MUTATION_LOCK_BUSY" }),
        ),
    }),
  ).rejects.toThrow("timed out");
  expect(log).toHaveBeenCalledTimes(60);
  expect(elapsed).toBe(1800000);
  expect(verify).not.toHaveBeenCalled();
});

it.each(["creation", "verification"])(
  "resolves only the successful backup operation when %s recovers first",
  async (firstSuccess) => {
    const value: Record<string, unknown> = {
      backup: idle,
      automaticVerification: "no_key",
      verificationOutcome: "failed",
    };
    const { store, owner, sent, restart } = watchBackup(() =>
      Promise.resolve(value),
    );
    const poll = restart();
    await poll();
    // The monitor also observes the missing Worker heartbeat in this fixture.
    const worker = store.open("worker_unavailable");
    if (!worker) throw new Error("Expected an independent Worker incident");
    const seen = store.markSeen(owner, worker.id);
    expect(store.list(owner)).toEqual([seen]);
    expect(sent).toStrictEqual({ webhook: [], smtp: [] });
    value.automaticVerification = "after_backup";
    await poll();
    const verification = store.open("backup_verification_failed");
    if (!verification) throw new Error("Missing verification incident");
    expect(store.hasOpen("backup_failed")).toBe(false);
    value.backup = { active: "failed", result: "exit-code" };
    value.backupFailure = "mismatch";
    await poll();
    const creation = store.open("backup_failed");
    if (!creation) throw new Error("Missing creation incident");
    expect(creation.backupFailure).toBe("mismatch");
    expect(creation.id).not.toBe(verification.id);
    expect(store.list(owner)).toEqual([creation, verification, seen]);
    // Neither an unknown outcome nor moving the key off-host resolves a failure.
    delete value.verificationOutcome;
    await poll();
    value.automaticVerification = "no_key";
    await poll();
    expect(store.list(owner)).toEqual([creation, verification, seen]);
    value.automaticVerification = "after_backup";
    if (firstSuccess === "creation") value.backup = idle;
    else value.verificationOutcome = "succeeded";
    await poll();
    expect(store.list(owner)).toEqual([
      firstSuccess === "creation" ? verification : creation,
      seen,
    ]);
    value.backup = idle;
    value.verificationOutcome = "succeeded";
    const resumed = restart();
    await resumed();
    await resumed();
    expect(store.list(owner)).toEqual([seen]);
    for (const incident of [creation, verification])
      expect(store.get(owner, incident.id).closedAt).toBeTruthy();
    for (const events of Object.values(sent)) {
      expect(
        events.filter((e) => !e.verification).map((e) => [e.id, e.state]),
      ).toEqual([
        [creation.id, "opened"],
        [creation.id, "resolved"],
      ]);
      const checks = events.filter((e) => e.verification);
      expect(checks.map((e) => e.state)).toEqual(["opened", "resolved"]);
      expect(checks.map((e) => e.id)).toEqual([
        verification.id,
        verification.id,
      ]);
      for (const event of checks) {
        expect(event).not.toHaveProperty("backupFailure");
        for (const locale of displayLocales) {
          const labels = adminCatalog(locale);
          const message = deliveryMessage(
            event,
            "https://example.test",
            locale,
          );
          expect(message).toMatchObject({
            kind: "backup_failed",
            verification: true,
          });
          expect(mailBody(message, locale)).toContain(
            labels.backup_verification_failed,
          );
          expect(adminCliCatalog(locale)).toMatchObject({
            lastVerification: labels.lastVerification,
            unknown: labels.unknown,
            disabled: labels.disabled,
            backupAutomatic: labels.backupAutomatic,
            backupNoKey: labels.backupNoKey,
            backup_verification_failed: labels.backup_verification_failed,
          });
        }
      }
    }
  },
);
