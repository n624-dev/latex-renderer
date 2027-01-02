import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import {
  chmod,
  lchown,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  acquireMutationLockOnHandle,
  applicationRuntimeGroup,
  checkRuntimeParent,
  HOST_MUTATION_DIRECTORY,
  HOST_SOCKET_DIRECTORY,
  openHostMutationLockForPath,
  sameInode,
  restrictMutationAccess,
} from "./mutation-lock.mjs";
import {
  bindLockEntry,
  checkPolicyVersion,
  unsetEnvironment,
  hostPolicyJournal,
  hostToolDirectory,
  hostToolNames,
  hostToolsReady,
  openSocketDirectory,
  optionalStat,
  policyLayoutReady,
  policyReady,
  policyReadyContents,
  policyRoot,
  provisionHostMutationBoot,
  readHostToolBundle,
  verifyHostMutationLayout,
  verifyPolicyDirectory,
  withHostMutationPolicyLock,
} from "./host-mutation-boot.mjs";
import {
  findLegacyMutationHolder,
  heldMutationIdentity,
  requireDrainedMutationReaders,
  verifyDirectMutationLocks,
} from "./legacy-mutation-holder.mjs";
import { UpdaterSlots, updaterEnvelope } from "./updater-slots.mjs";
import { githubCliEnvironment, resolveGitHubCli } from "./github-cli.mjs";
import { installUpdaterBootstrap } from "./install-updater-bootstrap.mjs";

const bits = { bigint: true };
const noFollow = constants.O_NOFOLLOW | constants.O_NONBLOCK;
const source = dirname(fileURLToPath(import.meta.url));
const updater = "latex-renderer-update";
const unit = "latex-renderer-host-mutation.service";
const guard = "/usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py";
const systemctl = (...args) =>
  execFileSync("/usr/bin/systemctl", args, {
    encoding: "utf8",
    timeout: 30_000,
  });

export function ensureUpdaterAccount(
  gid,
  {
    lookup = () => {
      try {
        return execFileSync("/usr/bin/getent", ["passwd", updater], {
          encoding: "utf8",
          timeout: 5_000,
        });
      } catch (error) {
        if (error.status === 2) return null;
        throw error;
      }
    },
    create,
  } = {},
) {
  let passwd = lookup();
  if (passwd === null && create) {
    create();
    passwd = lookup();
  }
  const [name, , uid, group, , home, shell] = (passwd ?? "").trim().split(":");
  if (
    name !== updater ||
    !/^\d+$/.test(uid ?? "") ||
    !Number.isSafeInteger(Number(uid)) ||
    Number(uid) <= 0 ||
    group !== String(gid) ||
    home !== "/var/lib/latex-renderer/update-manager" ||
    shell !== "/usr/sbin/nologin"
  )
    throw new Error("Prepared Updater account required");
  return Number(uid);
}

export function createUpdaterAccount() {
  return ensureUpdaterAccount(applicationRuntimeGroup(), {
    create: () =>
      execFileSync(
        "/usr/sbin/useradd",
        [
          "--system",
          "--gid",
          "latex-renderer",
          "--home-dir",
          "/var/lib/latex-renderer/update-manager",
          "--shell",
          "/usr/sbin/nologin",
          updater,
        ],
        { timeout: 10_000 },
      ),
  });
}

async function policyDirectory(directory, uid = 0) {
  await verifyPolicyDirectory(dirname(directory), uid);
  try {
    await mkdir(directory, { mode: 0o755 });
    const parent = await open(
      dirname(directory),
      constants.O_RDONLY | constants.O_DIRECTORY | noFollow,
    );
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const parent = await open(dirname(directory), constants.O_RDONLY | constants.O_DIRECTORY | noFollow);
    try { await parent.sync(); } finally { await parent.close(); }
  }
  await verifyPolicyDirectory(directory, uid);
}

const socketServices = [
  "authentication-recovery",
  "image-manager",
  "update-manager",
  "updater-recovery",
];

export async function stageHostMutationBoot(write) {
  await write(
    unit,
    `[Unit]
Description=Prepare LaTeX Renderer runtime coordination
After=local-fs.target systemd-tmpfiles-setup.service
RequiresMountsFor=/opt/latex-renderer/updater

[Service]
Type=oneshot
RemainAfterExit=yes
${unsetEnvironment}
ExecStart=${guard} host-boot provision
ExecStartPost=${guard} mutation-permissions
`,
  );
  const overrides = new Map([
    ["authentication-recovery", "host-boot auth"],
    ["host-runtime-recovery", "runtime-refresh --recover"],
    ["host-runtime-refresh", "runtime-refresh"],
  ]);
  const start = (action) =>
    `${unsetEnvironment}\nExecStart=\nExecStart=${guard} ${action}\n`;
  for (const name of new Set([...socketServices, ...overrides.keys()])) {
    const runtime = socketServices.includes(name) ? "RuntimeDirectory=\n" : "";
    const action = overrides.get(name);
    const locks = action ? "ReadWritePaths=/opt/latex-renderer/generation-locks\n" : "";
    await write(
      `latex-renderer-${name}.service.d/30-host-mutation.conf`,
      `[Unit]\nRequires=${unit}\nAfter=${unit}\n[Service]\n${runtime}${locks}${action ? start(action) : ""}`,
    );
  }
  // Preserve LATEX_RENDERER_RECOVERY_RELEASE from the queued unit.
  await write(
    "latex-renderer-authentication-recovery-finish.service.d/30-host-mutation.conf",
    `[Service]\n${start("host-boot finish")}`,
  );
}

// The package renders these alongside the normal boot overrides. Every command
// of a legacy unit receives the same immutable directory from PID 1.
export async function stageLegacyUnitPolicy(write) {
  await stageHostMutationBoot(write);
  const reset = (name, ...commands) =>
    [name + "=", ...commands.map(command => name + "=" + command)].join("\n");
  const start = command => reset("ExecStart", guard + " " + command);
  const tools = [
    "BindReadOnlyPaths=@TOOLS@:/usr/local/bin",
    "Environment=LATEX_RENDERER_TOOL_GENERATION=@TOOLS@",
  ];
  const commands = {
    "update-manager": [
      "NotifyAccess=exec", "FileDescriptorStoreMax=4", "InaccessiblePaths=-/run/systemd/notify",
      reset("ExecStartPre", "+" + guard + " updater-prepare"),
      reset("ExecStart", "!" + guard + " updater-controller"),
    ],
    "updater-recovery": [
      ...tools, "ExecCondition=" + guard + " recovery-allowed", start("updater-recover"),
    ],
    "updater-activate": [
      start("updater-activation"),
      reset("ExecStopPost", guard + " updater-recover", guard + " updater-resume"),
    ],
    "update-recovery-gc": [start("recovery-point gc")],
    "backup-control@": [...tools, start("backup request")],
    "backup-verify": [...tools, start("backup verify-latest")],
    "update-refresh": [...tools, reset("ExecStart", "!" + guard + " legacy-unit run-update-refresh")],
    backup: [...tools, reset("ExecStart", "!" + guard + " backup --create-only"),
      reset("ExecStartPost", "!" + guard + " backup --retention-only")],
    "image-manager": [
      ...tools,
      reset("ExecStartPre", guard + " legacy-unit wait-rootless-docker", guard + " legacy-unit restore-managed-runtime"),
      start("legacy-unit start-image-manager"),
      reset("ExecStartPost", guard + " legacy-unit wait-image-manager-http"),
    ],
    "image-refresh": [...tools, start("legacy-unit run-image-refresh")],
    "image-operation-watchdog": [...tools, start("legacy-unit watch-image-manager-operation")],
    "engine-idle": [...tools, start("legacy-unit idle-container-engine")],
    output: [...tools, start("legacy-unit prepare-renderer-output")],
    "authentication-recovery": tools,
    "authentication-recovery-finish": tools,
  };
  for (const [name, directives] of Object.entries(commands))
    await write(`latex-renderer-${name}.service.d/zz-host-policy.conf`,
      ["[Service]", unsetEnvironment, "ReadWritePaths=/opt/latex-renderer/generation-locks", ...directives, ""].join("\n"));
}

export async function acquireRootControllerMutationLock({
  socketDirectory = HOST_SOCKET_DIRECTORY, directory: protectedDirectory = HOST_MUTATION_DIRECTORY,
  rootUid = 0, gid = applicationRuntimeGroup(),
} = {}) {
  const directory = await lstat(socketDirectory, bits);
  if ((directory.mode & 0o7777n) === 0o1770n) {
    const paths = { directory: protectedDirectory, socketDirectory, rootUid, gid };
    await verifyHostMutationLayout(paths);
    const lock = await acquireMutationLockOnHandle(await openHostMutationLockForPath(protectedDirectory, rootUid));
    try {
      await verifyHostMutationLayout(paths);
      return lock;
    } catch (error) {
      await lock.release();
      throw error;
    }
  }
  if (
    !directory.isDirectory() ||
    directory.uid !== 0n ||
    directory.mode & 0o022n
  )
    throw new Error("Root-controller mutation directory must be root managed");
  const path = join(socketDirectory, "mutation.lock");
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_CREAT | noFollow,
    0o440,
  );
  try {
    const info = await handle.stat(bits);
    if (
      !info.isFile() ||
      info.uid !== 0n ||
      info.nlink !== 1n ||
      !sameInode(info, await lstat(path, bits))
    )
      throw new Error("Invalid root-controller mutation lock");
  } catch (error) {
    await handle.close();
    throw error;
  }
  return acquireMutationLockOnHandle(handle);
}

export async function adoptLegacyMutationLock({
  directory,
  socketDirectory,
  rootUid,
  gid,
  updaterUid,
  getHolder,
  bind,
  replaced,
}) {
  await checkRuntimeParent(directory, rootUid);
  const socket = await openSocketDirectory(socketDirectory, {
    rootUid,
    gid,
    updaterUid,
  });
  const path = join(socketDirectory, "mutation.lock");
  let mounted = false;
  try {
    // Seal the source name before matching it to an independently identified
    // live holder. No path-derived identity can authorize adoption.
    await socket.handle.chown(rootUid, gid);
    await socket.handle.chmod(0o750);

    const handle = await open(path, constants.O_RDONLY | noFollow);
    try {
      const info = await handle.stat(bits);
      const holder = await getHolder();
      if (
        !info.isFile() ||
        info.nlink !== 1n ||
        ![rootUid, updaterUid].some((uid) => BigInt(uid) === info.uid) ||
        !holder ||
        !sameInode(info, holder) ||
        !sameInode(info, await lstat(path, bits))
      )
        throw new Error(
          "Legacy mutation lock differs from its live descriptor",
        );

      await policyDirectory(directory, rootUid);
      const protectedDirectory = await open(
        directory,
        constants.O_RDONLY | constants.O_DIRECTORY | noFollow,
      );
      const provisioning = await acquireMutationLockOnHandle(protectedDirectory);
      try {
        const parent = await protectedDirectory.stat(bits);
        if (parent.uid !== BigInt(rootUid) || parent.mode & 0o022n)
          throw new Error("Invalid protected mutation directory");
        await protectedDirectory.chown(rootUid, gid);
        if (replaced) {
          await protectedDirectory.chmod(0o700);
          await requireDrainedMutationReaders(replaced);
        }
        await handle.chown(rootUid, gid);
        restrictMutationAccess(handle, updaterUid);
        await bindLockEntry(
          path,
          join(directory, "mutation.lock"),
          await handle.stat(bits),
          bind,
          replaced,
        );
      } finally {
        await protectedDirectory.chmod(0o750);
        await provisioning.release();
      }
      mounted = true;
    } finally {
      await handle.close();
    }
  } finally {
    if (mounted) await socket.handle.chmod(0o1770);
    else {
      await socket.handle.chown(
        Number(socket.info.uid),
        Number(socket.info.gid),
      );
      await socket.handle.chmod(Number(socket.info.mode & 0o7777n));
    }
    await socket.handle.close();
  }
  const verified = await openHostMutationLockForPath(directory, rootUid);
  await verified.close();
}

export async function installHostMutationPolicy(
  release,
  { activation = false, direct = false, rollback = false, fd } = {},
) {
  if (process.getuid() !== 0)
    throw new Error("Host mutation policy installation requires root");
  // The deployment driver, setup or pending controller's helper owns
  // mutation. Re-entering it here would wait on the caller. An interrupted
  // installer's undo image can replace the guard before installHostTools.
  if (direct) await verifyDirectMutationLocks(HOST_MUTATION_DIRECTORY, HOST_SOCKET_DIRECTORY);
  if (fd !== undefined) {
    const held = await heldMutationIdentity("self", fd);
    if (!held || !sameInode(held, await lstat(join(HOST_SOCKET_DIRECTORY, "mutation.lock"), bits)))
      throw new Error("Missing root controller mutation lock");
  }
  const { ServerInstallStore, installationJournalSlots } = await import("./server-install-store.mjs");
  const installation = new ServerInstallStore(
    "/etc/latex-renderer/installation-transaction", installationJournalSlots,
  );
  await installation.checkSetupJournals();
  const gid = applicationRuntimeGroup();
  const updaterUid = ensureUpdaterAccount(gid);
  const slots = new UpdaterSlots("/opt/latex-renderer/updater", 0);
  await slots.initialize();
  await policyDirectory(policyRoot);
  await policyDirectory("/opt/latex-renderer/generation-locks");
  await chmod("/opt/latex-renderer/generation-locks", 0o755);
  return withHostMutationPolicyLock(async () => {
    const version = join(policyRoot, "policy-version");
    await checkPolicyVersion();
    const preflight = join(policyRoot, "preflight.json");
    if ((await optionalStat(preflight) && JSON.parse(await readFile(preflight, "utf8")).phase !== "complete") ||
        await optionalStat(join(policyRoot, "intent.json")) || await optionalStat(join(policyRoot, "completing")))
      throw new Error("Complete update preflight before installing host policy");
    const journal = await hostPolicyJournal();
    if (journal.activation) throw new Error("Finish Updater bootstrap first");
    if (journal.owner === "preflight") throw new Error("Complete host policy preflight first");
    await installation.checkSetupJournals();
    if (journal.owner) {
      await journal.restore();
      systemctl("daemon-reload");
    }
    const atomic = slots.atomic.bind(slots);
    await journal.begin("installer", []);
    slots.atomic = (path, bytes, mode) => journal.publish(path, bytes, mode, atomic);
    try {
      if (rollback && await optionalStat(join(slots.root, "host-policy-verified.json"))) {
        await verifyHostMutationLayout({ gid });
        await journal.commit();
        systemctl("daemon-reload");
        return join(slots.root, "bootstrap-v1");
      }
      const bootstrap = await installUpdaterBootstrap(
        release,
        slots,
        async () => {
          await installHostTools(slots, release);
          if (activation) {
            const stage = await mkdtemp(join(slots.root, ".gh-check-"));
            try {
              await ensureActivationVerifier(await githubCliEnvironment(stage));
            } finally {
              await rm(stage, { recursive: true, force: true });
            }
          }
          await prepareHostMutationPolicy(slots, {
            activation,
            direct,
            fd,
            gid,
            updaterUid,
          });
          await verifyHostMutationLayout({ gid });
          execFileSync("/usr/bin/python3", [
            "-I", "-B", "-S", join(hostToolDirectory, "privileged-runtime.py"), "mutation-permissions",
          ], { timeout: 10_000 });
          // Boot must be able to provision the protected lock before the frozen
          // accessor starts using it. Candidate health also needs the final marker.
          await slots.atomic(policyLayoutReady, policyReadyContents);
        },
      );
      systemctl("daemon-reload");
      await slots.atomic(version, policyReadyContents);
      await slots.atomic(hostToolsReady, policyReadyContents);
      await slots.atomic(policyReady, policyReadyContents);
      await journal.commit();
      return bootstrap;
    } catch (error) {
      await journal.restore();
      systemctl("daemon-reload");
      throw error;
    }
  });
}

/**
 * @param {NodeJS.ProcessEnv} environment
 * @param {(file: string, args: string[], options: import("node:child_process").ExecFileSyncOptions) => void} [run]
 */
export async function ensureActivationVerifier(environment, run = execFileSync) {
  let candidate;
  try {
    candidate = await resolveGitHubCli(environment);
  } catch {
    run("/usr/bin/python3", [
      "-I", "-B", "-S", "/usr/local/libexec/install-github-cli.py",
    ], { env: environment, timeout: 180_000 });
    candidate = await resolveGitHubCli(environment);
  }
  await candidate.close();
}

async function installHostTools(slots, release) {
  await policyDirectory(hostToolDirectory);
  const scripts = join(release, "deploy/scripts");
  const checked = async (name) => {
    const path = join(scripts, name);
    const info = await lstat(path);
    if (!info.isFile() || info.uid !== 0 || info.mode & 0o022 || (await realpath(path)) !== path)
      throw new Error("Expected sealed host tool source");
    return path;
  };
  // A standalone Updater carries the same tools in its verified v1 module.
  const bundled = dirname(release) === join(slots.root, "slots")
    ? await readHostToolBundle(await checked("host-tools.mjs"))
    : null;
  // Fresh setup, standalone activation and retries publish the entry before
  // the matching guard and the host tools completion record.
  const entry = await checked("updater-slot-entry.mjs");
  if ((await lstat(entry)).nlink !== 1)
    throw new Error("Expected a dedicated Updater host entry");
  await slots.atomic(join(hostToolDirectory, "latex-renderer-updater-slot-entry.mjs"), await readFile(entry));
  for (const name of ["activation", "transport"]) {
    const input = await checked("updater-" + name + ".mjs");
    if ((await lstat(input)).nlink !== 1) throw new Error("Expected a dedicated transport adapter");
    execFileSync("/proc/self/exe", ["--check", input]);
    await slots.atomic(join(hostToolDirectory, "latex-renderer-updater-" + name + ".mjs"), await readFile(input));
  }
  if (!bundled)
    await slots.atomic(join(hostToolDirectory, "latex-renderer-update-helper"),
      await readFile(await checked("update-manager-helper-launcher.sh")), 0o755);
  for (const name of hostToolNames) {
    const bytes = bundled ? bundled[name] : await readFile(await checked(name));
    await slots.atomic(join(hostToolDirectory, name), bytes, 0o755);
  }
}

async function prepareHostMutationPolicy(
  slots,
  { activation, direct, fd, gid, updaterUid },
) {
  for (const name of ["mutation-lock.mjs", "host-mutation-boot.mjs"]) {
    const input = join(source, name);
    const info = await lstat(input);
    if (!info.isFile() || info.uid !== 0 || info.mode & 0o022)
      throw new Error("Unsealed host mutation boot source");
    await slots.atomic(join(policyRoot, name), await readFile(input));
  }
  // Keep earlier unit definitions on the same entry until daemon-reload.
  const legacy = join(policyRoot, "host-mutation-boot.sh");
  if (await optionalStat(legacy))
    await slots.atomic(legacy, `#!/bin/sh\nexec ${guard} host-boot "$@"\n`, 0o755);
  await stageHostMutationBoot(async (name, contents) => {
    const path = join("/etc/systemd/system", name);
    await policyDirectory(dirname(path));
    await slots.atomic(path, contents);
  });

  // Earlier installations supplied the socket through tmpfiles. Boot
  // preparation now precedes all socket and recovery consumers.
  const previousPolicy = "/etc/tmpfiles.d/latex-renderer-host-mutation.conf";
  if (await optionalStat(previousPolicy))
    await slots.atomic(
      previousPolicy,
      "# Runtime is prepared by latex-renderer-host-mutation.service.\n",
    );

  const directory = HOST_MUTATION_DIRECTORY;
  const socketDirectory = HOST_SOCKET_DIRECTORY;
  const paths = { directory, socketDirectory, rootUid: 0, gid, updaterUid };
  const lock = await optionalStat(join(directory, "mutation.lock"));
  const directLocks = direct
    ? await verifyDirectMutationLocks(directory, socketDirectory)
    : null;
  if (
    directLocks?.legacy &&
    (!directLocks.protectedLock || (directLocks.legacy.mode & 0o7777n) !== 0n)
  ) {
    // Adopt the held legacy inode. Any distinct protected inode stays locked
    // for callers that opened it before the bind mount.
    await adoptLegacyMutationLock({
      ...paths,
      getHolder: () =>
        heldMutationIdentity("self", directLocks.protectedLock ? 8 : 9),
      replaced: directLocks.protectedLock ?? undefined,
    });
  } else if (
    !direct &&
    (!lock || (lock.mode & 0o7777n) === 0n) &&
    ((await optionalStat(join(socketDirectory, "mutation.lock"))) ||
      fd !== undefined ||
      ((await optionalStat("/etc/latex-renderer/renderer.env")) &&
        (await optionalStat("/opt/latex-renderer/current"))))
  ) {
    await adoptLegacyMutationLock({
      ...paths,
      getHolder: async () => {
        if (fd !== undefined) return heldMutationIdentity("self", fd);
        const pid = activation
          ? ""
          : systemctl(
              "show",
              "latex-renderer-update-manager.service",
              "--property=MainPID",
              "--value",
            ).trim();
        return findLegacyMutationHolder(/^[1-9]\d*$/.test(pid) ? pid : null, {
          activation,
        });
      },
    });
  } else {
    await provisionHostMutationBoot({ ...paths, ready: true });
  }

  const socket = join(socketDirectory, "update-manager.sock");
  const socketInfo = await optionalStat(socket);
  if (socketInfo?.isSocket() && socketInfo.uid === 0n)
    await lchown(socket, updaterUid, gid);
}

export async function preparePendingHostMutation(
  slots,
  runningRoot,
  install = installHostMutationPolicy,
) {
  const state = await slots.state();
  if (
    !state.pending ||
    (await slots.verify(state.current)).root !== runningRoot
  )
    throw new Error(
      "Host mutation preparation requires a pending Updater activation",
    );
  await install(runningRoot, { activation: true });
}

// A staged modern release already declares its complete independently hashed
// controller. The historical minimal selection is only for releases without
// that metadata; using it for modern code omits required controller imports.
// Kept here so the Updater file selection stays within its 64-entry limit.
/**
 * @param {string} source
 * @param {{ version: string, commit: string }} manifest
 * @returns {Promise<import("./updater-slots.mjs").UpdaterEnvelope>}
 */
export async function installedUpdaterEnvelope(source, manifest) {
  let bytes;
  try {
    bytes = await readFile(
      join(source, ".latex-renderer-updater.json"),
      "utf8",
    );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return updaterEnvelope(source, manifest, true);
  }
  const envelope = JSON.parse(bytes);
  if (
    envelope.version !== manifest.version ||
    envelope.commit !== manifest.commit
  )
    throw new Error("Installed Updater envelope differs from release metadata");
  return envelope; // UpdaterSlots.stage verifies the full envelope and payload.
}
