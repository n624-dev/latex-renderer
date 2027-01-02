import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { validPasswordPepper } from "../../packages/auth/src/password-kdf.mjs";
import {
  importServerSetupDeploymentReview,
  parseEnvironmentFile,
  productionAuthenticationPlan,
} from "../../packages/server-setup-core/src/index.mjs";
import {
  installationJournal,
  installationStore,
  oidcSecretSlot,
} from "./server-install-files.mjs";
import { readSecureIngressFile } from "./server-ingress.mjs";
import { ownerPasswordPepperPath } from "./server-setup-provision-owner.mjs";
import {
  chmod,
  chown,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
} from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import {
  applicationDatabaseIdentity,
  prepareApplicationDatabase,
} from "./application-database-file.mjs";
import { readBackupApplicationIdentity } from "./backup-boundary.mjs";
import { httpSocketUnit } from "./http-services.mjs";
import {
  acquireInheritedMutationLock,
  inheritedMutationStdio,
} from "./inherited-mutation-lock.mjs";
import {
  timers,
  writers,
  maintenance,
  rawSystemctl,
  restoreUnits,
} from "./update-recovery-host.mjs";
import { RESTORE_STATE as state, restoreInProgress } from "./mutation-lock.mjs";
import { ServerInstallStore } from "./server-install-store.mjs";
import { optional, requireRestore } from "./restore-preview.mjs";

export async function restorePending() {
  return Boolean(
    (await restoreInProgress(state, true)) ||
    (await optional(state + ".stage")),
  );
}
const data = "/var/lib/latex-renderer";
const config = "/etc/latex-renderer";
const identity = join(config, "secrets/backup-age-identity");
const release = join(import.meta.dirname, "../..");
const services = [...writers, "latex-renderer-public-mcp-agent.service"];
const listeners = [
  "latex-renderer-status.socket",
  "latex-renderer-backup-control.socket",
  ...writers.map(httpSocketUnit).filter(Boolean),
];
const units = [
  ...timers,
  "latex-renderer-cleanup-follow-up.timer",
  ...listeners,
  ...services,
];
const renewal = "latex-renderer-lan-renew.service";
const busy = [
  renewal,
  ...maintenance,
  "latex-renderer-backup-verify.service",
  "latex-renderer-worker-reconcile.service",
];
const reader = "latex-renderer-sqlite-wal-reader.service";
// A timer can fire as soon as it starts. Gate the work it triggers separately
// from the timer, socket and application units that recovery must start.
const background = new Set([
  ...busy,
  "latex-renderer-backup-control@.service",
  ...timers.map((unit) => unit.replace(/\.timer$/, ".service")),
]);
const guarded = new Set([...background, ...units, reader]);
const pending = [
  "/var/lib/latex-renderer-update-recovery/operation.json",
  "/opt/latex-renderer/updater/host-policy-bootstrap.json",
  "/opt/latex-renderer/updater/host-policy-pending.json",
  "/opt/latex-renderer/updater/host-policy-installer.json",
  join(config, "authentication-transaction/journal.json"),
];

async function controlled(path, privateFile = false) {
  const info = await lstat(path);
  requireRestore(
    info.isFile() &&
      info.uid === 0 &&
      !(info.mode & (privateFile ? 0o077 : 0o022)) &&
      (await realpath(path)) === path,
  );
  return path;
}

// The conditions are persistent before the first stop. If the machine reboots
// with half a tree installed, even a socket or timer cannot start a writer.
const stopCondition =
  "[Unit]\nConditionPathExists=!" + state + "/pending.json\n";
export function restoreCondition(unit) {
  return background.has(unit)
    ? stopCondition + "ConditionPathExists=!" + state + "/resume.json\n"
    : stopCondition;
}

async function conditions(enabled) {
  const directory = "/etc/systemd/system";
  const store = new ServerInstallStore(directory, {});
  for (const unit of guarded) {
    const parent = join(directory, unit + ".d");
    const slot = {
      path: join(parent, "95-latex-renderer-restore.conf"),
      gid: 0,
      mode: 0o644,
      maximum: 512,
    };
    const content = restoreCondition(unit);
    const existing = await store.read(slot, { allowMissingParents: true });
    // Accept the previous pending-only format on an interrupted restore.
    requireRestore(
      existing === null || existing === content || existing === stopCondition,
    );
    if (enabled && existing !== content) {
      await mkdir(parent, { recursive: true, mode: 0o755 });
      await store.sync(directory);
      await store.write(slot, content);
    } else if (!enabled && existing !== null) await store.write(slot, null);
  }
}

export function restoreServices(run = rawSystemctl, guard = conditions) {
  let protectedUnits = false;
  async function protect() {
    if (protectedUnits) return;
    await guard(true);
    run("daemon-reload");
    protectedUnits = true;
  }
  function status(unit) {
    const properties = run("show", "--property=ActiveState,Job", unit);
    const value = /^ActiveState=(\w+)$/m.exec(properties)?.[1];
    requireRestore(
      [
        "inactive",
        "active",
        "activating",
        "deactivating",
        "failed",
        "reloading",
      ].includes(value),
      "RESTORE_BUSY",
    );
    return { value, queued: /^Job=[1-9]\d*$/m.test(properties) };
  }
  function active(unit) {
    const { value, queued } = status(unit);
    return !["inactive", "failed"].includes(value) || queued;
  }
  function available() {
    requireRestore(!busy.some(active), "RESTORE_BUSY");
  }
  function assertStopped() {
    available();
    requireRestore(
      ![...units, reader].some(active) &&
        !run(
          "list-units",
          "--no-legend",
          "--plain",
          "--state=active,activating,deactivating",
          "latex-renderer-backup-control@*.service",
          "latex-renderer-status@*.service",
        ).trim(),
      "RESTORE_BUSY",
    );
  }
  return {
    units,
    available,
    assertStopped,
    // Renewal is a timer job, not a long-lived writer. Wait for it to
    // finish instead of saving a one-shot that can never stay active.
    active: () => units.filter((unit) => unit !== renewal && active(unit)),
    protect,
    async stop() {
      await protect();
      available();
      for (const unit of units) if (active(unit)) run("stop", unit);
      available();
      if (active(reader)) run("stop", reader);
      assertStopped();
    },
    async resume(original) {
      // Older journals may include an in-flight renewal. Its timer owns
      // the next invocation. Never run maintenance inside recovery.
      const restart = original.filter((unit) => unit !== renewal);
      available();
      await restoreUnits(restart, run);
      for (const unit of restart) {
        const { value, queued } = status(unit);
        requireRestore(value === "active" && !queued, "RESTORE_RECOVER");
      }
    },
    async complete() {
      protectedUnits = false;
      await guard(false);
      run("daemon-reload");
    },
  };
}

async function prepare(database, storage) {
  const { uid, gid } = applicationDatabaseIdentity();
  requireRestore(uid > 0 && gid > 0);
  await prepareApplicationDatabase(database, { uid, gid });
  // Only newly created private staging paths reach the ACL installer.
  async function own(path) {
    const info = await lstat(path);
    requireRestore(info.isDirectory() || (info.isFile() && info.nlink === 1));
    await chown(path, uid, gid);
    await chmod(path, info.isDirectory() ? 0o2770 : 0o660);
    if (info.isDirectory())
      for (const name of await readdir(path)) await own(join(path, name));
  }
  await own(storage);
  execFileSync(
    "/bin/sh",
    [
      join(import.meta.dirname, "configure-renderer-storage-acl.sh"),
      storage,
      join(config, "renderer.env"),
    ],
    {
      timeout: 15 * 60_000,
      stdio: inheritedMutationStdio(["ignore", "pipe", "pipe"]),
    },
  );
}

export async function requireRestoreJournalsIdle() {
  try {
    await installationJournal.checkSetupJournals();
  } catch {
    requireRestore(false, "RESTORE_BUSY");
  }
}

export async function requireUpdateIdle() {
  await requireRestoreJournalsIdle();
  for (const path of pending)
    requireRestore(!(await optional(path)), "RESTORE_BUSY");
  const updater = "/opt/latex-renderer/updater/state.json";
  if (await optional(updater))
    requireRestore(
      JSON.parse(await readFile(await controlled(updater), "utf8")).pending ===
        null,
      "RESTORE_BUSY",
    );
}

// Both installed units set explicit files. EnvironmentFile takes precedence,
// so never certify a different file or fall back to a credential directory.
export async function restoreAuthentication(contents, readCredential) {
  const plan = productionAuthenticationPlan(parseEnvironmentFile(contents));
  const { authentication } = importServerSetupDeploymentReview(contents);
  const digest = createHash("sha256").update(JSON.stringify(authentication));
  const credential = async (key, path) => {
    const override = contents
      .split("\n")
      .find((line) => line.startsWith(key + "="));
    requireRestore(override === undefined || override === key + "=" + path);
    const bytes = await readCredential(path);
    requireRestore(
      Buffer.isBuffer(bytes) && bytes.length >= 16 && bytes.length <= 16 * 1024,
    );
    return bytes;
  };
  if (plan.passwordEnabled) {
    const pepper = await credential(
      "AUTH_PASSWORD_PEPPER_FILE",
      ownerPasswordPepperPath,
    );
    requireRestore(validPasswordPepper(pepper));
    digest.update(JSON.stringify(["password", pepper.length])).update(pepper);
  }
  if (plan.oidcEnabled) {
    const bytes = await credential(
      "OIDC_CLIENT_SECRET_FILE",
      oidcSecretSlot(join(config, "renderer.env")).path,
    );
    const secret = bytes.toString("utf8").trim();
    requireRestore(secret.length >= 16 && secret.length <= 4096);
    digest.update(JSON.stringify(["oidc", secret]));
  }
  return { plan, binding: digest.digest("hex") };
}

async function readAuthentication() {
  const { gid } = applicationDatabaseIdentity();
  requireRestore(Number.isSafeInteger(gid) && gid > 0);
  const store = installationStore(gid);
  const contents = await store.read(store.slot("environment"));
  requireRestore(contents);
  return restoreAuthentication(contents, async (path) => {
    await store.parents(path);
    return readSecureIngressFile(path, {
      uid: 0,
      gid,
      mode: 0o440,
      maximumBytes: 16 * 1024,
    });
  });
}

export function restoreHost() {
  requireRestore(process.geteuid?.() === 0 && process.platform === "linux");
  const control = restoreServices();
  return {
    ...control,
    state,
    data,
    identity,
    readAuthentication,
    prepare,
    lock: () => acquireInheritedMutationLock({ restore: true }),
    checkJournals: requireRestoreJournalsIdle,
    async preflight() {
      requireRestore(
        (await realpath("/opt/latex-renderer/current")) === release,
      );
      await requireUpdateIdle();
      control.available();
      await controlled(identity, true);
      const environment = async (name) =>
        parseEnv(await readFile(await controlled(join(config, name)), "utf8"));
      const runtime = await environment("renderer.env");
      const backup = await environment("backup.env");
      for (const env of [runtime, backup]) {
        requireRestore(
          env.DATABASE_PATH === join(data, "renderer.sqlite3") &&
            env.STORAGE_ROOT === join(data, "storage"),
        );
      }
      this.backups = backup.BACKUP_DIRECTORY;
      requireRestore(
        this.backups &&
          (await realpath(this.backups)) === this.backups &&
          !this.backups.startsWith(join(data, "storage") + "/"),
      );
      this.reserve = Math.max(
        Number(runtime.MIN_FREE_STORAGE_BYTES ?? 5 * 1024 ** 3),
        Number(runtime.BACKUP_TEMPORARY_RESERVE_BYTES ?? 0),
        Number(runtime.BACKUP_DESTINATION_RESERVE_BYTES ?? 0),
      );
      requireRestore(Number.isSafeInteger(this.reserve) && this.reserve >= 0);
      this.release = readBackupApplicationIdentity(
        JSON.parse(
          await readFile(join(release, ".latex-renderer-release.json"), "utf8"),
        ),
      );
      this.version = (await readdir(join(release, "deploy/migrations"))).filter(
        (name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name),
      ).length;
    },
  };
}
