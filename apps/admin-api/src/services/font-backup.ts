import { execFile } from "node:child_process";
import {
  lstatSync,
  readFileSync,
  realpathSync,
  type BigIntStats,
} from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual, parseEnv, promisify } from "node:util";
import { z } from "zod";
import { archivePattern } from "../../../../deploy/scripts/backup-retention.mjs";
import {
  backupCoordinationDirectory,
  backupRecords,
  readWorkRecords,
} from "../../../../deploy/scripts/management-work.mjs";

const service = "latex-renderer-backup.service";
const slice = "/sys/fs/cgroup/system.slice";
const currentRelease = "/opt/latex-renderer/current";
const archives = "/var/lib/latex-renderer/backups";

// Creation checks its children before starting the uploader. Only the
// verification unit must still be empty at the time of retirement.
export function verificationDrained(parent = slice) {
  if (!lstatSync(join(parent, "cgroup.events")).isFile()) return false;
  const group = join(parent, "latex-renderer-backup-verify.service");
  if (!lstatSync(group, { throwIfNoEntry: false })) return true;
  return /^populated 0$/m.test(
    readFileSync(join(group, "cgroup.events"), "utf8"),
  );
}

export function coordinatedBackupUnit(stdout: string, directory: string) {
  const commands = stdout
    .split("\n")
    .filter((line) => line.startsWith("ExecStart="));
  const exec = commands[0];
  const writers = [
    "/usr/local/bin/node deploy/scripts/backup.mjs --create-only",
    "/usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py backup --create-only",
  ];
  if (
    !/^LoadState=loaded$/m.test(stdout) ||
    !/^NeedDaemonReload=no$/m.test(stdout) ||
    !/^User=latex-renderer-backup$/m.test(stdout) ||
    !/^Group=latex-renderer$/m.test(stdout) ||
    !/^Slice=system\.slice$/m.test(stdout) ||
    !/^KillMode=control-group$/m.test(stdout) ||
    !stdout.split("\n").includes("WorkingDirectory=" + currentRelease) ||
    !/^Environment=(.*)$/m
      .exec(stdout)?.[1]
      ?.split(" ")
      .includes("BACKUP_SOURCE_COORDINATION_DIR=" + directory) ||
    commands.length !== 1 ||
    !exec ||
    exec.split("argv[]=").length !== 2 ||
    !writers.some((command) => {
      const executable = command.slice(0, command.indexOf(" "));
      return exec.startsWith(
        `ExecStart={ path=${executable} ; argv[]=${command} ;`,
      );
    })
  )
    return false;

  return true;
}

export async function installedBackup(
  directory: string,
  database: string | null,
  storage: string,
) {
  if (directory !== backupCoordinationDirectory) return;
  // A service environment file can override Environment= in the unit.
  const profile = "/etc/latex-renderer/backup.env";
  const info = lstatSync(profile, { bigint: true });
  if (
    !info.isFile() ||
    info.uid !== 0n ||
    info.nlink !== 1n ||
    info.mode & 0o022n ||
    info.size > 65536n
  )
    return;
  const settings = parseEnv(readFileSync(profile, "utf8"));
  if (
    settings.DATABASE_PATH !== database ||
    settings.STORAGE_ROOT !== storage ||
    settings.BACKUP_DIRECTORY !== archives ||
    (settings.BACKUP_SOURCE_COORDINATION_DIR !== undefined &&
      settings.BACKUP_SOURCE_COORDINATION_DIR !== directory)
  )
    return;
  const rows = readFileSync("/etc/passwd", "utf8")
    .split("\n")
    .map((line) => line.split(":"));
  const accounts = rows.filter((row) => row[0] === "latex-renderer-backup");
  const uid = Number(accounts[0]?.[2]);
  if (
    accounts.length !== 1 ||
    accounts[0]?.[6] !== "/usr/sbin/nologin" ||
    !Number.isSafeInteger(uid) ||
    uid <= 0 ||
    uid === process.geteuid?.() ||
    rows.filter((row) => Number(row[2]) === uid).length !== 1
  )
    return;
  // Check the effective unit, including the installed legacy launch override.
  const { stdout } = await promisify(execFile)(
    "/usr/bin/systemctl",
    [
      "show",
      "--property=LoadState,NeedDaemonReload,User,Group,WorkingDirectory,Slice,KillMode,Environment,ExecStart",
      service,
    ],
    { timeout: 5000, encoding: "utf8" },
  );
  if (!coordinatedBackupUnit(stdout, directory)) return;

  const release = process.cwd();
  // A rollback can select the same release directory a second time.
  const selected = lstatSync(currentRelease, { bigint: true });
  if (selected.uid !== 0n) return;
  const identity = () => {
    const info = lstatSync(release, { bigint: true });
    const link = lstatSync(currentRelease, { bigint: true });
    if (
      !info.isDirectory() ||
      info.uid !== 0n ||
      info.mode & 0o022n ||
      link.dev !== selected.dev ||
      link.ino !== selected.ino ||
      link.ctimeNs !== selected.ctimeNs ||
      realpathSync(currentRelease) !== release
    )
      return;
    return [String(info.dev), String(info.ino), String(info.ctimeNs)];
  };
  const initial = identity();
  if (!initial) return;
  return {
    uid,
    release: initial,
    deployedAt: Number(selected.ctimeMs),
    archives,
    verificationDrained,
    current: () => {
      const named = lstatSync(profile, { bigint: true });
      return (
        named.dev === info.dev &&
        named.ino === info.ino &&
        named.ctimeNs === info.ctimeNs &&
        isDeepStrictEqual(initial, identity())
      );
    },
  };
}

const idle = z.object({
  active: z.literal("inactive"),
  result: z.literal("success"),
  invocationId: z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .optional(),
});
const timestamp = z.iso.datetime({ precision: 3 });
const statusSchema = z.object({
  backup: z.object({
    active: z.enum([
      "activating",
      "active",
      "deactivating",
      "inactive",
      "failed",
    ]),
    invocationId: idle.shape.invocationId,
  }),
  verification: idle,
  verificationOutcome: z.literal("succeeded"),
  latestVerification: z.object({
    archive: z.string().regex(archivePattern),
    verifiedAt: timestamp,
  }),
  latestPairIds: z.object({
    create: z.string().regex(/^backup_create_[a-f0-9]{32}$/),
    verify: z.string().regex(/^backup_verify_[a-f0-9]{32}$/),
  }),
  auditOperations: z.array(
    z.object({
      id: z.string(),
      type: z.enum(["create", "verify"]),
      status: z.string(),
      startedAt: timestamp,
      finishedAt: timestamp.optional(),
    }),
  ),
});

export function confirmedBackup(
  directory: string,
  host: NonNullable<Awaited<ReturnType<typeof installedBackup>>>,
  generation: string,
  slot: string,
  status: unknown,
) {
  const parsed = statusSchema.safeParse(status);
  if (!parsed.success) return;
  const { latestVerification, latestPairIds, auditOperations } = parsed.data;
  const { archive, verifiedAt } = latestVerification;
  const create = auditOperations.find(
    (op) => op.type === "create" && op.id === latestPairIds.create,
  );
  const verify = auditOperations.find(
    (op) => op.type === "verify" && op.id === latestPairIds.verify,
  );
  if (
    !create ||
    !verify ||
    host.deployedAt > Date.parse(create.startedAt) ||
    verify.status !== "succeeded" ||
    !verify.finishedAt ||
    (parsed.data.backup.invocationId &&
      create.id !== "backup_create_" + parsed.data.backup.invocationId) ||
    (parsed.data.verification.invocationId &&
      verify.id !== "backup_verify_" + parsed.data.verification.invocationId) ||
    verify.startedAt > verifiedAt ||
    verifiedAt > verify.finishedAt ||
    Date.parse(verify.finishedAt) > Date.now()
  )
    return;

  const path = backupRecords(directory);
  const record = lstatSync(path, { bigint: true });
  const { backup } = readWorkRecords(path, host.uid);
  const saved = backup?.archiveReady;
  const running = ["active", "activating", "deactivating"].includes(
    parsed.data.backup.active,
  );
  const pin = lstatSync(directory, { bigint: true });
  if (
    !saved ||
    !timestamp.safeParse(saved.readyAt).success ||
    !Object.is(saved.readersExited, true) ||
    create.startedAt > saved.readyAt ||
    saved.readyAt > verifiedAt ||
    (running
      ? !parsed.data.backup.invocationId ||
        create.status !== "running" ||
        create.finishedAt !== undefined
      : !["succeeded", "failed"].includes(create.status) ||
        !create.finishedAt ||
        saved.readyAt > create.finishedAt ||
        Date.parse(create.finishedAt) > Date.now()) ||
    create.id.slice("backup_create_".length) !== saved.invocationId ||
    saved.archive !== archive ||
    saved.generation !== generation ||
    saved.slotId !== slot ||
    !isDeepStrictEqual(saved.directory, [String(pin.dev), String(pin.ino)]) ||
    !isDeepStrictEqual(saved.release, host.release) ||
    Number(record.ctimeMs) < Date.parse(create.startedAt) ||
    (create.finishedAt &&
      Number(record.ctimeMs) > Date.parse(create.finishedAt))
  )
    return;
  const file = join(host.archives, archive);
  const published = lstatSync(file, { bigint: true });
  if (
    !published.isFile() ||
    published.nlink !== 1n ||
    published.uid !== BigInt(host.uid) ||
    published.mode & 0o022n ||
    published.size <= 0n ||
    !isDeepStrictEqual(
      saved.published,
      [
        published.dev,
        published.ino,
        published.size,
        published.ctimeNs,
        published.mtimeNs,
      ].map(String),
    ) ||
    Number(published.ctimeMs) > Date.parse(verifiedAt) ||
    published.ctimeNs > record.ctimeNs ||
    Number(published.mtimeMs) < Date.parse(create.startedAt)
  )
    return;
  return (): BigIntStats | undefined => {
    const now = lstatSync(file, { bigint: true });
    if (
      now.dev === published.dev &&
      now.ino === published.ino &&
      now.ctimeNs === published.ctimeNs &&
      now.mtimeNs === published.mtimeNs &&
      now.size === published.size
    )
      return record;
  };
}
