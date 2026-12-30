#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import * as filesystem from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { openBackupFile } from "./backup-boundary.mjs";
import { readFreeFilesystemBytes } from "./disk-space.mjs";
import { backupTimer, readBackupSchedule } from "./backup-schedule.mjs";
import {
  backupRecords,
  readWorkRecords,
  requestWaitingBackup,
  waitingWork,
} from "./management-work.mjs";
import {
  backupRequestPath,
  backupRetentionCandidates,
  backupRetentionNeedsConfirmation,
  backupRetentionPreviewToken,
  isBackupRetentionProposal,
  listBackupArchives,
  planBackupRetention,
  readLastRetentionRun,
  readLiveBackupRetentionPolicy,
  readVerificationReceipt,
  retentionStatePath,
  runPostBackupRetention,
  verificationReceiptPath,
  withBackupStateLock,
  writeBackupState,
} from "./backup-retention.mjs";

const backup = "latex-renderer-backup.service";
const verify = "latex-renderer-backup-verify.service";
const inProgress = (state) =>
  ["activating", "active", "deactivating"].includes(state.active);

function systemctl(args) {
  return execFileSync("/usr/bin/systemctl", args, {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    timeout: 5000,
  });
}

function nextStart(timer) {
  let text;
  try {
    text = systemctl([
      "show",
      "--property=LoadState,UnitFileState,ActiveState,NextElapseUSecRealtime",
      timer,
    ]);
  } catch (error) {
    // Some versions exit nonzero after reporting a missing unit.
    if (/^LoadState=(not-found|masked)$/m.test(error.stdout ?? "")) return null;
    return undefined;
  }
  if (
    /^LoadState=(not-found|masked)$/m.test(text) ||
    /^UnitFileState=(disabled|masked|masked-runtime)$/m.test(text) ||
    /^ActiveState=(inactive|failed)$/m.test(text)
  )
    return null;
  if (!/^LoadState=loaded$/m.test(text) || !/^ActiveState=active$/m.test(text))
    return undefined;
  const value = /^NextElapseUSecRealtime=(.*)$/m.exec(text)?.[1];
  if (!value || value === "n/a") return undefined;
  // systemctl formats realtime timestamps in the caller's time zone.
  const match = /^[A-Z][a-z]{2} (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) UTC$/.exec(
    value,
  );
  if (!match) return undefined;
  const stamp = `${match[1]}T${match[2]}.000Z`;
  const date = new Date(stamp);
  return Number.isFinite(date.getTime()) && date.toISOString() === stamp
    ? stamp
    : undefined;
}

function nextRuns(coordinationDirectory) {
  const cleanup = "latex-renderer-cleanup.service";
  const waiting = new Set();
  try {
    const jobs = systemctl([
      "list-jobs",
      "--no-legend",
      "--plain",
      backup,
      verify,
      cleanup,
    ]);
    for (const line of jobs.split("\n")) {
      const [, unit, type, state] = line.trim().split(/\s+/);
      if (type === "start" && state === "waiting") waiting.add(unit);
    }
  } catch {
    // Older hosts may not support filtering jobs by unit.
  }
  for (const { work } of waitingWork({ coordinationDirectory })) {
    if (work === "backup") waiting.add(backup);
    if (work === "cleanup_follow_up") waiting.add(cleanup);
  }
  const read = (unit, timer) =>
    waiting.has(unit) ? "waiting" : nextStart(timer);
  return {
    backup: read(backup, backupTimer),
    verification: read(verify, "latex-renderer-backup-verify.timer"),
    cleanup: read(cleanup, "latex-renderer-cleanup.timer"),
  };
}

function state(unit) {
  let text;
  try {
    text = systemctl([
      "show",
      "--property=ActiveState,Result,InvocationID",
      unit,
    ]);
  } catch {
    // An older host accepts only the original status properties.
    text = systemctl(["show", "--property=ActiveState,Result", unit]);
  }
  const active =
    /^ActiveState=(active|activating|deactivating|failed|inactive)$/m.exec(
      text,
    )?.[1];
  const result = /^Result=([a-z-]{1,32})$/m.exec(text)?.[1];
  const invocationId = /^InvocationID=([a-f0-9]{32})$/m.exec(text)?.[1];
  return {
    active: active ?? "unknown",
    result: result ?? "unknown",
    invocationId,
  };
}

// systemd clears a successful oneshot's InvocationID when it becomes idle.
// Only pair receipts bearing the same ID, never infer a result from idle.
async function backupOperations(fs, directory, current) {
  const entries = await fs.readdir(directory).catch(() => []);
  const groups = new Map();
  for (const name of entries) {
    const match = /^audit-(create|verify)-([a-f0-9]{32})-([a-z-]+)$/.exec(name);
    if (!match) continue;
    const [, type, invocation, result] = match;
    const id = `backup_${type}_${invocation}`;
    const path = join(directory, name);
    const info = await fs.lstat(path).catch(() => null);
    if (!info?.isFile()) continue;
    const group = groups.get(id) ?? { id, type, invocation, files: [] };
    groups.set(id, group);
    group.files.push(path);
    if (result === "start") group.startedAt = info.mtime.toISOString();
    else {
      if (group.finishedAt) group.ambiguous = true;
      group.finishedAt = info.mtime.toISOString();
      group.result = result;
      group.status = result === "success" ? "succeeded" : "failed";
    }
  }
  const operations = [];
  let latestCreate;
  for (const group of [...groups.values()].sort((a, b) =>
    (b.startedAt ?? "").localeCompare(a.startedAt ?? ""),
  )) {
    const { id, type, invocation, startedAt, finishedAt, status } = group;
    const active = current[type];
    const running = active.invocationId === invocation && inProgress(active);
    // A later success, even without its start, supersedes older errors.
    // Only skip a pending start when it belongs to the live invocation.
    if (type === "create" && (finishedAt || !running)) {
      const at = finishedAt ?? startedAt;
      if (!latestCreate || latestCreate.at < at) latestCreate = { at, group };
      else if (latestCreate.at === at) latestCreate.group = undefined;
    }
    if (!startedAt) continue;
    if (operations.length < 50 || running)
      operations.push({
        id,
        type,
        startedAt,
        finishedAt,
        // A crash can leave a start without a result.
        status: status ?? (running ? "running" : "unconfirmed"),
      });
    else for (const path of group.files) await fs.unlink(path).catch(() => {});
  }
  const latest = latestCreate?.group;
  const paired =
    latest?.startedAt &&
    latest.finishedAt >= latest.startedAt &&
    !latest.ambiguous;
  return { operations, latestCreate: paired ? latest : undefined };
}

const failureReasons = new Set([
  "insufficient_space",
  "data_growth",
  "timeout",
  "mismatch",
  "key",
  "conflict",
  "other",
]);

async function backupFailure(fs, directory, current, latest) {
  const failed =
    current.active === "failed" ||
    (current.active === "inactive" &&
      !["success", "unknown"].includes(current.result));
  if (failed) {
    // Never attach an older invocation's detail to a new service failure.
    if (
      latest?.result === "success" &&
      current.invocationId === latest.invocation
    )
      return;
    if (current.result === "timeout") return "timeout";
    if (
      !latest ||
      current.invocationId !== latest.invocation ||
      current.result !== latest.result
    )
      return "other";
  } else if (!inProgress(current) || latest?.status !== "failed") return;
  if (latest.result === "timeout") return "timeout";
  if (latest.result !== "exit-code") return "other";

  // The installed backup account writes the operating record. Only root's
  // paired receipts establish an outcome. The record can refine it at most.
  const passwd = await fs.readFile("/etc/passwd", "utf8").catch(() => "");
  const uid = /^latex-renderer-backup:[^:\n]*:(\d+):/m.exec(passwd)?.[1];
  if (!uid) return "other";
  const saved = readWorkRecords(
    backupRecords(directory),
    Number(uid),
  ).backupFailure;
  return saved?.invocationId === latest.invocation &&
    Object.keys(saved).length === 2 &&
    failureReasons.has(saved.reason)
    ? saved.reason
    : "other";
}

const maxRequestBytes = 512;
const defaultMinFreeStorageBytes = 5 * 1024 ** 3;

function parseRetentionOptions(input) {
  if (input === undefined)
    return { minFreeStorageBytes: defaultMinFreeStorageBytes };
  const options = JSON.parse(input);
  if (
    !options ||
    typeof options !== "object" ||
    Array.isArray(options) ||
    Object.keys(options).some(
      (key) => key !== "minFreeStorageBytes" && key !== "proposedPolicy",
    ) ||
    (Object.hasOwn(options, "minFreeStorageBytes") &&
      (!Number.isSafeInteger(options.minFreeStorageBytes) ||
        options.minFreeStorageBytes < 0)) ||
    (Object.hasOwn(options, "proposedPolicy") &&
      !isBackupRetentionProposal(options.proposedPolicy))
  )
    throw new Error("Invalid backup retention options");
  return { minFreeStorageBytes: defaultMinFreeStorageBytes, ...options };
}

export async function handleBackupRequest(
  message,
  {
    directory = process.env.BACKUP_DIRECTORY,
    databasePath = process.env.DATABASE_PATH,
    receiptPath = verificationReceiptPath,
    fs = filesystem,
    statfs = fs.statfs,
    now = new Date(),
    log = console.error,
    writeState = writeBackupState,
    backupSchedule = readBackupSchedule,
    readPolicy = readLiveBackupRetentionPolicy,
    startWaiting = requestWaitingBackup,
    coordinationDirectory,
  } = {},
) {
  const match = /^(status|create|verify|retention|prune)(?: ([ -~]+))?\n$/.exec(
    message,
  );
  if (
    !match ||
    match[0] !== message ||
    Buffer.byteLength(message) > maxRequestBytes ||
    (match[2] !== undefined && match[1] !== "retention")
  )
    throw new Error("Invalid backup request");
  const [, action, input] = match;
  if (action === "retention" || action === "prune") {
    if (
      !directory ||
      directory !== resolve(directory) ||
      !databasePath ||
      databasePath !== resolve(databasePath)
    )
      throw new Error("Backup retention is not configured");
    const statePath = retentionStatePath(receiptPath);
    if (action === "prune")
      return await runPostBackupRetention({
        databasePath,
        directory,
        receiptPath,
        statePath,
        now,
        log,
        fs,
        writeState,
        lockTimeoutSeconds: 5,
        confirming: true,
      });
    const { minFreeStorageBytes, proposedPolicy } =
      parseRetentionOptions(input);
    const { policy, warning } = readPolicy(databasePath);
    const [archives, freeBytes, latestVerification, lastRun, schedule] =
      await Promise.all([
        listBackupArchives(directory, fs),
        readFreeFilesystemBytes(directory, statfs),
        readVerificationReceipt(receiptPath, { fs }),
        readLastRetentionRun(statePath, { fs }),
        backupSchedule(),
      ]);
    archives.sort((left, right) => right.name.localeCompare(left.name));
    const planOptions = {
      archives,
      now,
      latestVerifiedArchive: latestVerification?.archive,
    };
    const plan = planBackupRetention({ ...planOptions, policy });
    if (warning) plan.warnings.push(warning);
    const proposedPlan = proposedPolicy
      ? planBackupRetention({ ...planOptions, policy: proposedPolicy })
      : null;
    const confirmationRequired = backupRetentionNeedsConfirmation(
      policy,
      lastRun,
    );
    const publicPolicy = policy && { ...policy };
    const publicRun = lastRun && { ...lastRun };
    if (publicPolicy) delete publicPolicy.previewToken;
    if (publicRun) delete publicRun.activePolicy;
    const latest = archives[0];
    return {
      archives: archives.map(({ name, bytes }) => ({ name, bytes })),
      latestBackup: latest
        ? { archive: latest.name, modifiedAt: latest.modifiedAt.toISOString() }
        : null,
      freeBytes: Number(freeBytes),
      latestVerification,
      schedule,
      policy: publicPolicy,
      lastRun: publicRun,
      confirmationRequired,
      candidates: backupRetentionCandidates({
        archives,
        freeBytes,
        minFreeStorageBytes,
        schedule,
      }),
      plan,
      proposedPlan,
      previewToken:
        proposedPlan &&
        backupRetentionPreviewToken(proposedPolicy, proposedPlan),
    };
  }

  if (action === "create") {
    systemctl(["--no-block", "start", backup]);
    // The start has no effect on a scheduled backup that already waits. One that
    // has not recorded its wait yet reads the time of this request afterwards.
    try {
      await writeState(backupRequestPath(receiptPath), {
        requestedAt: new Date().toISOString(),
      });
    } catch (error) {
      log(error);
    }
    startWaiting();
  }
  if (action === "verify") systemctl(["--no-block", "start", verify]);
  const createState = state(backup),
    verifyState = state(verify);
  const { operations: auditOperations, latestCreate } = await backupOperations(
    fs,
    dirname(receiptPath),
    {
      create: createState,
      verify: verifyState,
    },
  );
  const runs = nextRuns(coordinationDirectory);
  const status = {
    backup: createState,
    verification: verifyState,
    nextRuns: runs,
    auditOperations,
    latestVerification: await readVerificationReceipt(receiptPath, { fs }),
  };
  if (action === "status") {
    const reason = await backupFailure(
      fs,
      coordinationDirectory,
      createState,
      latestCreate,
    );
    if (reason) status.backupFailure = reason;
    const next =
      runs.backup === "waiting" ? nextStart(backupTimer) : runs.backup;
    if (next && Date.parse(next) > now.getTime()) status.nextBackupAt = next;
  }
  return status;
}

async function request() {
  let message = "";
  for await (const chunk of process.stdin) {
    message += chunk.toString("utf8");
    if (Buffer.byteLength(message) > maxRequestBytes)
      throw new Error("Invalid backup request");
    if (message.includes("\n")) break;
  }
  console.log(JSON.stringify(await handleBackupRequest(message)));
}

async function verifyLatest() {
  const directory = process.env.BACKUP_DIRECTORY;
  const credentials = process.env.CREDENTIALS_DIRECTORY;
  if (
    !directory ||
    !credentials ||
    !isAbsolute(directory) ||
    !isAbsolute(credentials)
  )
    throw new Error("Backup verification is not configured");
  const names = (await listBackupArchives(directory))
    .map(({ name }) => name)
    .sort();
  const archive = names.at(-1);
  if (!archive) throw new Error("Create a completed backup first");
  const handle = await openBackupFile(directory, archive);
  let report;
  try {
    report = execFileSync(
      "/proc/self/exe",
      [
        join(process.cwd(), "deploy/scripts/restore-test.mjs"),
        `/proc/${process.pid}/fd/${handle.fd}`,
      ],
      {
        env: {
          PATH: "/usr/bin:/bin",
          BACKUP_AGE_IDENTITY_FILE: join(credentials, "age-identity"),
        },
        stdio: ["inherit", "pipe", "inherit"],
        maxBuffer: 1024 * 1024,
      },
    );
  } catch {
    // execFileSync errors carry stdout, even if the child failed during cleanup.
    throw new Error("Backup verification failed");
  } finally {
    await handle.close();
  }
  await writeBackupState(verificationReceiptPath, {
    archive,
    verifiedAt: new Date().toISOString(),
  });
  process.stdout.write(report);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  if (process.geteuid() !== 0 || process.argv.length !== 3)
    throw new Error("Invalid backup control invocation");
  if (process.argv[2] === "verify-latest")
    await withBackupStateLock(verificationReceiptPath, verifyLatest);
  else if (process.argv[2] === "request") {
    try {
      await request();
    } catch (error) {
      console.error(error);
      console.log('{"error":"BACKUP_CONTROL_FAILED"}');
      process.exitCode = 1;
    }
  } else throw new Error("Unknown backup control operation");
}
