#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import * as filesystem from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import {
  acquireMutationLock,
  acquireMutationLockOnHandle,
  guardHostMutation,
  HOST_MUTATION_DIRECTORY,
  openHostMutationLockForPath,
} from "./mutation-lock.mjs";
import { openBackupFile } from "./backup-boundary.mjs";
import { readFreeFilesystemBytes } from "./disk-space.mjs";
import { backupTimer, readBackupSchedule } from "./backup-schedule.mjs";
import {
  backupCoordinationDirectory,
  cleanupIsRunning,
  createStartCheck,
  imageOperationIsRunning,
  waitForStart,
  backupRecords,
  processIdentity,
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

function state(unit, metadata) {
  let text;
  try {
    text = systemctl(
      unit === backup
        ? [
            "show",
            "--property=ActiveState,Result,InvocationID,OnSuccess",
            backup,
          ]
        : [
            "show",
            "--timestamp=us",
            "--property=ActiveState,Result,InvocationID,InactiveExitTimestamp,LoadState",
            verify,
          ],
    );
    if (unit === backup)
      metadata.enabled =
        /^OnSuccess=(.*)$/m.exec(text)?.[1].split(/\s+/).includes(verify) ??
        false;
    else {
      const load = /^LoadState=(.+)$/m.exec(text)?.[1];
      if (load) metadata.loaded = load === "loaded";
      // The unit starts before credential setup or any ExecStartPre marker.
      const stamp =
        /^InactiveExitTimestamp=\w+ (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(?:\.(\d{1,6}))? UTC$/m.exec(
          text,
        );
      if (stamp)
        metadata.started =
          Date.parse(stamp[1] + "T" + stamp[2] + "Z") +
          Number((stamp[3] ?? "").padEnd(6, "0")) / 1000;
    }
  } catch {
    // Older host policies allow only the original read-only queries.
    try {
      text = systemctl([
        "show",
        "--property=ActiveState,Result,InvocationID",
        unit,
      ]);
    } catch {
      text = systemctl(["show", "--property=ActiveState,Result", unit]);
    }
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

function backupUnits() {
  const metadata = {};
  const createState = state(backup, metadata);
  let verifyState;
  try {
    verifyState = state(verify, metadata);
  } catch {
    verifyState = { active: "unknown", result: "unknown" };
  }
  return { create: createState, verify: verifyState, metadata };
}

async function latestArchive(directory, fs = filesystem) {
  const archives = await listBackupArchives(directory, fs, {
    publication: true,
  });
  return archives.sort((a, b) => b.name.localeCompare(a.name))[0];
}

async function missingKey(fs) {
  const identity = "/etc/latex-renderer/secrets/backup-age-identity";
  try {
    await fs.lstat(identity);
  } catch (error) {
    if (error.code === "ENOENT")
      return (
        await fs.lstat(dirname(identity)).catch(() => null)
      )?.isDirectory();
  }
  return false;
}

// Only the successful receipt and the current oneshot can establish an
// outcome. A failed credential setup may leave no process or audit files.
async function verificationStatus(
  { create: creation, verify: unit, metadata },
  latest,
  receipt,
  fs = filesystem,
  retirement = false,
) {
  if (await missingKey(fs)) return { automaticVerification: "no_key" };
  const unknown = { automaticVerification: "unknown" };
  // Legacy policies can return the raw unit result, but cannot establish
  // which archive it belongs to or whether automatic starts are enabled.
  if (
    metadata.enabled === undefined ||
    metadata.loaded === undefined ||
    creation.active === "unknown" ||
    unit.active === "unknown"
  )
    return unknown;
  const automatic = metadata.enabled && metadata.loaded;
  const mode = {
    automaticVerification: automatic ? "after_backup" : "disabled",
  };
  // The private reader already holds exclusive creation access. A live
  // oneshot may now be sending the self-contained archive.
  if ((!retirement && inProgress(creation)) || inProgress(unit) || !latest)
    return mode;
  const verified =
    receipt?.archive === latest.name &&
    Date.parse(receipt.verifiedAt) >= latest.modifiedAt.getTime();
  if (
    unit.active === "failed" ||
    (unit.active === "inactive" && unit.result !== "success")
  ) {
    if (!Number.isFinite(metadata.started) || unit.result === "unknown")
      return unknown;
    // A matching receipt also proves earlier publication, even if a host
    // update has since reset ownership (and ctime) on the archive.
    if (
      verified
        ? metadata.started > latest.modifiedAt.getTime() &&
          metadata.started >= Date.parse(receipt.verifiedAt)
        : metadata.started > latest.publishedAt
    )
      return { ...mode, verificationOutcome: "failed" };
  }
  if (verified) return { ...mode, verificationOutcome: "succeeded" };
  // ExecStartPost can fail after publication. Leave that failure on the
  // creation unit and let the existing scheduled check pick up the archive.
  return automatic ? { automaticVerification: "waiting" } : mode;
}

// The setup page needs the same outcome without contacting the control
// socket, pruning audit history or opening the live database.
export async function backupSummary(directory) {
  const units = backupUnits();
  const latest = await latestArchive(directory);
  const receipt = await readVerificationReceipt(verificationReceiptPath);
  const status = await verificationStatus(units, latest, receipt);
  return {
    latest: latest
      ? { archive: latest.name, modifiedAt: latest.modifiedAt.toISOString() }
      : null,
    verified: status.verificationOutcome === "succeeded",
    ...status,
  };
}

// systemd clears a successful oneshot's InvocationID when it becomes idle.
// Only pair receipts bearing the same ID, never infer a result from idle.
async function backupOperations(fs, directory, current, retirement) {
  const entries = await fs.readdir(directory).catch(() => []);
  const groups = new Map();
  const parent = retirement
    ? await fs.lstat(directory).catch(() => null)
    : null;
  let trusted =
    parent?.isDirectory() && parent.uid === 0 && !(parent.mode & 0o022);
  for (const name of entries) {
    const match = /^audit-(create|verify)-([a-f0-9]{32})-([a-z-]+)$/.exec(name);
    if (!match) continue;
    const [, type, invocation, result] = match;
    const id = `backup_${type}_${invocation}`;
    const path = join(directory, name);
    const info = await fs.lstat(path).catch(() => null);
    if (
      !info?.isFile() ||
      info.uid !== 0 ||
      info.nlink !== 1 ||
      info.mode & 0o022
    )
      trusted = false;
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
  const last = {};
  for (const group of [...groups.values()].sort((a, b) =>
    (b.startedAt ?? "").localeCompare(a.startedAt ?? ""),
  )) {
    const { id, type, invocation, startedAt, finishedAt, status } = group;
    const active = current[type];
    const running = active.invocationId === invocation && inProgress(active);
    // A later success, even without its start, supersedes older errors.
    // Only skip a pending start when it belongs to the live invocation.
    if (finishedAt || !running || (retirement && type === "create")) {
      const at = finishedAt ?? startedAt;
      if (!last[type] || last[type].at < at) last[type] = { at, group };
      else if (last[type].at === at) last[type].group = undefined;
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
  function paired(latest) {
    if (
      latest?.startedAt &&
      latest.finishedAt >= latest.startedAt &&
      !latest.ambiguous
    )
      return latest;
  }
  const creation = last.create?.group;
  // A running service has no result marker yet. Accept its root start
  // marker only for the live invocation. The API also requires archiveReady.
  const latestCreate =
    retirement &&
    creation?.startedAt &&
    !creation.finishedAt &&
    inProgress(current.create) &&
    creation.invocation === current.create.invocationId
      ? creation
      : paired(creation);
  const latestVerify = paired(last.verify?.group);
  // The display history can omit orphan markers and truncate old entries.
  // Keep the unambiguous pair IDs on the private socket only.
  return {
    operations,
    latestCreate,
    ...(trusted &&
      latestCreate &&
      latestVerify && {
        latestPairIds: { create: latestCreate.id, verify: latestVerify.id },
      }),
  };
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
    retirement = false,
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
  const units = backupUnits();
  const { create: createState, verify: verifyState } = units;
  const {
    operations: auditOperations,
    latestCreate,
    latestPairIds,
  } = await backupOperations(fs, dirname(receiptPath), units, retirement);
  const runs = nextRuns(coordinationDirectory);
  const latestVerification = await readVerificationReceipt(receiptPath, { fs });
  const latest =
    directory && (retirement || !inProgress(createState))
      ? await latestArchive(directory, fs).catch(() => undefined)
      : undefined;
  const status = {
    ...(directory &&
      (await verificationStatus(
        units,
        latest,
        latestVerification,
        fs,
        retirement,
      ))),
    backup: createState,
    verification: verifyState,
    nextRuns: runs,
    auditOperations,
    latestVerification,
  };
  if (action === "status") {
    if (latestPairIds) status.latestPairIds = latestPairIds;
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

// Only the privileged socket process can open the mutation lock. Keep both
// locks here until the caller closes its write side after commit or rollback.
// The caller holds creation, so neither acquisition may wait for verification.
export async function withRetirementStatus(
  use,
  {
    admit = acquireMutationLock,
    lock = exclusive,
    read = () => handleBackupRequest("status\n", { retirement: true }),
  } = {},
) {
  const host = await admit();
  try {
    const state = await lock(dirname(verificationReceiptPath));
    try {
      await use({ ...(await read()), holder: processIdentity() });
    } finally {
      await state.release();
    }
  } finally {
    await host.release();
  }
}

export async function serveBackupRequest(stream, reply, retirementOptions) {
  let message = "";
  const input = stream.iterator();
  for await (const chunk of input) {
    message += chunk.toString("utf8");
    if (Buffer.byteLength(message) > maxRequestBytes)
      throw new Error("Invalid backup request");
    if (message === "status retirement\n") {
      return await withRetirementStatus(async (status) => {
        reply(status);
        if (!(await input.next()).done)
          throw new Error("Invalid backup request");
      }, retirementOptions);
    }
    if (message.includes("\n")) break;
  }
  reply(await handleBackupRequest(message));
}

async function admission() {
  const handle = await openHostMutationLockForPath(HOST_MUTATION_DIRECTORY, 0);
  return guardHostMutation(
    await acquireMutationLockOnHandle(handle, { shared: true }),
  );
}

async function exclusive(directory) {
  return acquireMutationLockOnHandle(await filesystem.open(directory, "r"));
}

async function resourceCheck() {
  const environment = parseEnv(
    await filesystem.readFile("/etc/latex-renderer/renderer.env", "utf8"),
  );
  const databasePath = process.env.DATABASE_PATH;
  return createStartCheck({
    environment,
    databasePath,
    storagePath: environment.STORAGE_ROOT ?? dirname(databasePath),
    otherWork: () =>
      imageOperationIsRunning(environment.IMAGE_MANAGER_STATE_ROOT) ||
      cleanupIsRunning(),
  });
}

const verificationLimitMs = 30 * 60_000;
const verificationTimeout = "Backup verification timed out";

// A start during a pre-update backup joins the same oneshot. Never sleep
// with admission, retention or creation locked. Select after the wait.
export async function runVerification(
  verifyArchive,
  {
    directory = process.env.BACKUP_DIRECTORY,
    admit = admission,
    lock = exclusive,
    resources = resourceCheck,
    now = () => globalThis.performance.now(),
    sleep,
  } = {},
) {
  if (!directory || !isAbsolute(directory))
    throw new Error("Backup verification is not configured");
  let check;
  const { outcome } = await waitForStart({
    work: "backup_verification",
    now,
    sleep,
    async check(work) {
      let host, state, creation, deadline;
      // Admission can already hold the host lock while checking for a restore.
      const watchdog = globalThis.setTimeout(() => {
        console.error(verificationTimeout);
        process.exit(1);
      }, verificationLimitMs);
      try {
        try {
          host = await admit();
          // Give verification its full budget once admission completes.
          watchdog.refresh();
          deadline = now() + verificationLimitMs;
          check ??= await resources();
          const load = check(work);
          if (load.reasons.length) return load;
          state = await lock(dirname(verificationReceiptPath));
          creation = await lock(backupCoordinationDirectory);
        } catch (error) {
          if (error.code === "MUTATION_LOCK_BUSY")
            return { reasons: ["management_work_active"] };
          throw error;
        }
        const archive = await latestArchive(directory);
        if (!archive) throw new Error("Create a completed backup first");
        await creation.release();
        creation = undefined;
        await verifyArchive(archive.name, () => {
          const ms = Math.floor(deadline - now());
          if (ms <= 0)
            throw Object.assign(new Error(verificationTimeout), {
              code: "ETIMEDOUT",
            });
          return ms;
        });
        return { reasons: [] };
      } finally {
        await Promise.all([
          creation?.release(),
          state?.release(),
          host?.release(),
        ]).finally(() => globalThis.clearTimeout(watchdog));
      }
    },
    onWait({ reasons }) {
      console.error(
        JSON.stringify({ event: "backup.verification_waiting", reasons }),
      );
      return true;
    },
  });
  if (outcome !== "ready")
    throw new Error("Backup verification admission timed out");
}

async function verifyLatest(archive, remaining) {
  const directory = process.env.BACKUP_DIRECTORY;
  const credentials = process.env.CREDENTIALS_DIRECTORY;
  if (
    !directory ||
    !credentials ||
    !isAbsolute(directory) ||
    !isAbsolute(credentials)
  )
    throw new Error("Backup verification is not configured");
  const handle = await openBackupFile(directory, archive);
  let report;
  let failure;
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
        // The JS watchdog cannot run while the checked child is synchronous.
        timeout: remaining(),
        killSignal: "SIGKILL",
      },
    );
  } catch (error) {
    // execFileSync errors carry stdout, even if the child failed during cleanup.
    failure =
      error.code === "ETIMEDOUT"
        ? verificationTimeout
        : "Backup verification failed";
  } finally {
    await handle.close();
  }
  if (failure) throw new Error(failure);
  await writeBackupState(
    verificationReceiptPath,
    {
      archive,
      verifiedAt: new Date().toISOString(),
    },
    filesystem,
    remaining,
  );
  process.stdout.write(report);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  if (process.geteuid() !== 0 || process.argv.length !== 3)
    throw new Error("Invalid backup control invocation");
  if (process.argv[2] === "verify-latest") await runVerification(verifyLatest);
  else if (process.argv[2] === "request") {
    try {
      await serveBackupRequest(process.stdin, (value) =>
        console.log(JSON.stringify(value)),
      );
    } catch (error) {
      console.error(error);
      console.log('{"error":"BACKUP_CONTROL_FAILED"}');
      process.exitCode = 1;
    }
  } else throw new Error("Unknown backup control operation");
}
