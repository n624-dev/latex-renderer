import { execFileSync } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { totalmem } from "node:os";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  readdirSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { isMainModule } from "./is-main-module.mjs";
import {
  inspectScopedRendererStorage,
  rendererScopedPool,
  rendererScopedRoot,
  rendererScopedProfile,
  btrfsOutputProfile,
  btrfsProfileIdentity,
  verifyScopedRendererStorage,
} from "./scoped-renderer-storage.mjs";
import {
  rendererOutputBlockSize,
  rendererOutputPool,
  rendererOutputSettings,
  rendererOutputVolume,
  rendererOutputLock,
  rendererOutputStatePath,
  rendererOutputAllocationPath,
  rendererOutputProjectName,
  readRendererOutputState,
  readRendererOutputAllocations,
  rendererOutputStatus,
  rendererOutputRuntimeState,
  rendererOutputProfile,
  rendererOutputFilesystem,
  unavailableRendererOutput,
  isScopedOutput,
  verifyRendererOutputQuota,
  tmpfsOutputPreflight,
} from "./renderer-output-settings.mjs";

const project = "1847";
const worker = "latex-render-worker";
const backingRoot = "/var/lib/latex-renderer-output-volume";
const tools = ["/usr/sbin/mkfs.ext4", "/usr/sbin/setquota"];

function run(command, args, cwd, timeout = 120_000) {
  return execFileSync(command, args, {
    encoding: "utf8",
    timeout,
    env: { ...process.env, LC_ALL: "C" },
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function sealedDirectory(path, mode, prohibited = 0o022) {
  try {
    mkdirSync(path, { mode });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const info = lstatSync(path);
  if (
    !info.isDirectory() ||
    info.uid !== 0 ||
    info.mode & prohibited ||
    realpathSync(path) !== path
  )
    throw new Error(`Untrusted output volume directory: ${path}`);
}

function mappedWorkerUid(environment, workerUid) {
  const uid = Number(environment.RENDERER_CONTAINER_UID ?? "10000");
  const [base, count] =
    readFileSync("/etc/subuid", "utf8")
      .split("\n")
      .map((line) => line.split(":"))
      .find(([user]) => user === worker || user === workerUid)
      ?.slice(1)
      .map(Number) ?? [];
  if (
    !Number.isSafeInteger(uid) ||
    uid < 1 ||
    !Number.isSafeInteger(base) ||
    base < 1 ||
    !Number.isSafeInteger(count) ||
    uid > count
  )
    throw new Error("Renderer output volume requires a mapped container UID");
  return base + uid - 1;
}

function installQuotaTools(installTools) {
  if (
    !installTools ||
    tools.every((path) => {
      try {
        accessSync(path);
        return true;
      } catch {
        return false;
      }
    })
  )
    return;
  run("/usr/bin/apt-get", ["update"], undefined, 45_000);
  run(
    "/usr/bin/apt-get",
    ["install", "-y", "--no-install-recommends", "e2fsprogs", "quota"],
    undefined,
    45_000,
  );
}

function mountedOutput() {
  try {
    return run(
      "/usr/bin/findmnt",
      [
        "--mountpoint",
        rendererOutputVolume,
        "--noheadings",
        "--output",
        "SOURCE",
      ],
      undefined,
      2000,
    );
  } catch (error) {
    if (error.status !== 1) throw error;
  }
}

function availableLoop() {
  const current = mountedOutput();
  if (current === undefined)
    run("/usr/sbin/losetup", ["--find"], undefined, 2000);
  return current;
}

export function rendererLoopMinimumBytes(limits, current) {
  const fixed = 64 * 1024 ** 2;
  // Creation doubles the inode limit, and each inode takes 256 bytes.
  const content =
    limits.blocks * rendererOutputBlockSize + limits.inodes * 1024;
  // The fixed part covers the smallest journal and the blocks ext4 withholds
  // from unprivileged writers. The journal grows to 1/32 of the volume, up to
  // 1 GiB. Group descriptors, their copies and the bitmaps need the rest.
  let bytes =
    fixed + content + Math.min(content / 24, 1.25 * 1024 ** 3) + content / 4096;
  if (current) {
    if (current.files < limits.inodes && current.files > 0) {
      // Growth adds whole groups, each with the inode count set on creation.
      // The last existing group can be shorter than the others.
      const groupBytes = 8 * rendererOutputBlockSize ** 2;
      const groups = Math.ceil(current.size / groupBytes);
      bytes = Math.max(
        bytes,
        fixed +
          Math.ceil((limits.inodes * groups) / current.files) * groupBytes,
      );
    }
    // Added space receives inode tables at the density set on creation.
    bytes *= 1 + (current.files * 256) / (current.blocks * current.bsize);
  }
  bytes = Math.ceil(bytes);
  if (!Number.isSafeInteger(bytes))
    throw new Error("Output volume size exceeds supported limits");
  return bytes;
}

function backingFile(path) {
  const info = lstatSync(path);
  if (!info.isFile() || info.uid !== 0 || info.nlink !== 1 || info.mode & 0o077)
    throw new Error("Untrusted renderer output backing file");
  return info;
}

function allocateBacking(path, bytes, allocated = 0) {
  // A failed fallocate can leave the host without free space.
  const { bavail, bsize } = statfsSync(backingRoot);
  if (bavail * bsize < bytes - allocated)
    throw new Error(
      `The managed output volume needs ${Math.ceil((bytes - allocated) / 1024 ** 2)} MiB of free space in ${backingRoot}`,
    );
  run("/usr/bin/fallocate", ["-l", String(bytes), path]);
}

function mountOutputLoop(image) {
  run("/usr/bin/mount", [
    "-t",
    "ext4",
    "-o",
    "loop,prjquota,nodev,nosuid,noexec",
    image,
    rendererOutputVolume,
  ]);
}

function verifyOutputLoop(image, mounted) {
  if (
    !/^\/dev\/loop\d+$/.test(mounted ?? "") ||
    run("/usr/sbin/losetup", [
      "--list",
      "--noheadings",
      "--output",
      "BACK-FILE",
      mounted,
    ]) !== image
  )
    throw new Error("Unexpected renderer output mount");
}

function remountRetiredOutputLoop() {
  const image = join(backingRoot, "output.ext4");
  backingFile(image);
  sealedDirectory(backingRoot, 0o700);
  const mounted = availableLoop();
  if (mounted === undefined) {
    prepareOutputLock();
    mountOutputLoop(image);
  }
  verifyOutputLoop(image, mounted ?? mountedOutput());
}

function prepareLoop(environment, limits, ensureQuotaTools) {
  // Check devices before reserving backing space, including container hosts
  // where loop-control exists but the caller cannot use it.
  const current = availableLoop();
  ensureQuotaTools();
  prepareOutputLock();
  sealedDirectory(backingRoot, 0o700);
  const image = join(backingRoot, "output.ext4");
  if (current === undefined) {
    let info;
    try {
      info = lstatSync(image);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (info === undefined) {
      const pending = `${image}.new`;
      const bytes = rendererLoopMinimumBytes(limits);
      try {
        rmSync(pending, { force: true });
        writeFileSync(pending, "", { flag: "wx", mode: 0o600 });
        allocateBacking(pending, bytes);
        run("/usr/sbin/mkfs.ext4", [
          "-q",
          "-F",
          "-b",
          String(rendererOutputBlockSize),
          "-m",
          "0",
          "-N",
          String(Math.max(4096, 2 * limits.inodes)),
          "-O",
          "project,quota",
          "-E",
          "quotatype=prjquota,nodiscard",
          pending,
        ]);
        const prepared = openSync(
          pending,
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        try {
          fsyncSync(prepared);
        } finally {
          closeSync(prepared);
        }
        renameSync(pending, image);
        syncParent(image);
      } finally {
        rmSync(pending, { force: true });
      }
    } else backingFile(image);
    try {
      mountOutputLoop(image);
    } catch (error) {
      if (info === undefined && mountedOutput() === undefined)
        rmSync(image, { force: true });
      throw error;
    }
  }
  const mounted = current ?? mountedOutput();
  verifyOutputLoop(image, mounted);
  chmodSync(rendererOutputVolume, 0o755);
  sealedDirectory(rendererOutputPool, 0o700, 0o007);
  confirmPreparedPoolIdle(rendererOutputPool);

  const capacity = statfsSync(rendererOutputVolume);
  if (
    capacity.blocks * capacity.bsize <
      limits.blocks * rendererOutputBlockSize ||
    capacity.files < limits.inodes
  ) {
    const info = backingFile(image);
    const bytes = rendererLoopMinimumBytes(limits, {
      ...capacity,
      size: info.size,
    });
    if (bytes > info.size) allocateBacking(image, bytes, info.size);
    // Retrying after a process or host stop also completes a partially grown image.
    run("/usr/sbin/losetup", ["--set-capacity", mounted]);
    run("/usr/sbin/resize2fs", [mounted]);
    const grown = statfsSync(rendererOutputVolume);
    if (
      grown.files < limits.inodes ||
      grown.blocks * grown.bsize < limits.blocks * rendererOutputBlockSize
    )
      throw new Error(
        "The managed output volume cannot accommodate the requested capacity",
      );
  }

  assignQuota(
    rendererOutputPool,
    rendererOutputVolume,
    "ext4",
    Number(project),
    limits,
    environment,
  );
  return {
    backend: "ext4-loop",
    filesystem: "ext4",
    inode: String(lstatSync(rendererOutputPool, { bigint: true }).ino),
    byteLimitEffective: true,
    fileCountLimitEffective: true,
  };
}

function assignQuota(path, mount, filesystem, id, limits, environment, cwd) {
  const blockSize = Number(statfsSync(path).bsize);
  const bytes =
    Math.ceil((limits.blocks * rendererOutputBlockSize) / blockSize) *
    blockSize;
  run("/usr/bin/chattr", ["-p", String(id), "+P", cwd ? "." : path], cwd);
  run("/usr/sbin/setquota", [
    ...(filesystem === "xfs" ? ["-F", "xfs"] : []),
    "-P",
    String(id),
    "0",
    String(bytes / 1024),
    "0",
    String(limits.inodes),
    mount,
  ]);
  const result = verifyRendererOutputQuota(
    path,
    { ...limits, filesystem, project: id },
    false,
  );
  if (!result.byteLimitEffective || !result.fileCountLimitEffective)
    throw new Error(
      "The filesystem did not establish both configured project limits",
    );
  allowOutputWriters(path, environment, cwd);
}

function allowOutputWriters(path, environment, cwd) {
  const workerUid = run("/usr/bin/id", ["-u", worker]);
  const mapped = mappedWorkerUid(environment, workerUid);
  run(
    "/usr/bin/setfacl",
    [
      "--set",
      `u::rwx,u:${workerUid}:rwx,u:${mapped}:rwx,g::---,m::rwx,o::---`,
      cwd ? "." : path,
    ],
    cwd,
  );
  run(
    "/usr/bin/setfacl",
    [
      "-d",
      "--set",
      `u::rwx,u:${workerUid}:rwx,u:${mapped}:rwx,g::---,m::rwx,o::---`,
      cwd ? "." : path,
    ],
    cwd,
  );
}

function confirmPreparedPoolIdle(pool) {
  if (!readdirSync(pool).some((name) => /^latex-render-.*-g\d+$/.test(name)))
    return;
  const uid = run("/usr/bin/id", ["-u", worker], undefined, 2000);
  if (!/^\d+$/.test(uid))
    throw new Error("Cannot identify the renderer worker account");
  const socket = `/run/user/${uid}/docker.sock`;
  if (!lstatSync(socket, { throwIfNoEntry: false })) return;
  const active = run(
    "/usr/sbin/runuser",
    [
      "-u",
      worker,
      "--",
      "/usr/bin/docker",
      "--host",
      `unix://${socket}`,
      "ps",
      "-a",
      "--format",
      "{{.Names}}",
    ],
    undefined,
    5000,
  );
  if (active.split("\n").some((name) => /^latex-render-.*-g\d+$/.test(name)))
    throw new Error(
      "Renderer output settings cannot change while a renderer workspace is in use",
    );
}

function storageMount(storage) {
  const { filesystems } = JSON.parse(
    run("/usr/bin/findmnt", [
      "--json",
      "--target",
      storage,
      "--output",
      "TARGET,FSTYPE,OPTIONS",
    ]),
  );
  return filesystems?.[0];
}

function projectQuotasEnabled(volume) {
  if (!volume || !["ext4", "xfs"].includes(volume.fstype)) return false;
  if (
    volume.options
      .split(",")
      .some((flag) => flag === "prjquota" || flag === "pquota")
  )
    return true;
  try {
    return /^project quota .* is on$/m.test(
      run("/usr/sbin/quotaon", ["-p", "-P", volume.target]),
    );
  } catch {
    return false;
  }
}

export function reviewRendererOutput(
  environment,
  recorded = readRendererOutputState(),
) {
  const { configuredMode } = rendererOutputSettings(environment);
  if (recorded?.profile === rendererOutputProfile(environment)) return recorded;
  const { STORAGE_ROOT: storage } = environment;
  if (isScopedOutput(configuredMode)) {
    try {
      inspectScopedRendererStorage(configuredMode);
    } catch (error) {
      return unavailableRendererOutput(
        configuredMode,
        outputErrorReason(error),
      );
    }
  }
  if (configuredMode === "ext4-volume" || configuredMode === "project-quota") {
    try {
      if (configuredMode === "ext4-volume") availableLoop();
      else if (!projectQuotasEnabled(storageMount(storage)))
        throw new Error(
          "Storage does not have enabled ext4 or XFS project quotas",
        );
    } catch (error) {
      return unavailableRendererOutput(
        configuredMode,
        outputErrorReason(error),
      );
    }
  }
  if (configuredMode !== "auto")
    return rendererOutputRuntimeState(environment, null);
  try {
    if (
      !readdirSync("/dev").some((name) =>
        /^loop(?:-control|\d+)$/.test(name),
      ) &&
      !projectQuotasEnabled(storageMount(storage))
    )
      return {
        backend: "monitored",
        configuredMode,
        filesystem: rendererOutputFilesystem(storage),
        reasonCode: "no-automatic-backend",
        fallbackReason:
          "Loop devices and enabled storage project quotas are unavailable.",
      };
  } catch {
    /* Review can precede creation of the storage mount. */
  }
  return null;
}

function outputErrorReason(error) {
  const message = error instanceof Error ? error.message : String(error);
  return (error?.stderr?.trim() || message).split("\n")[0].slice(0, 240);
}

function prepareProject(
  environment,
  limits,
  previous,
  ensureQuotaTools,
  remember,
) {
  const storage = environment.STORAGE_ROOT ?? "/var/lib/latex-renderer/storage";
  if (
    !storage.startsWith("/") ||
    resolve(storage) !== storage ||
    realpathSync(storage) !== storage
  )
    throw new Error("The existing storage path is not a canonical directory");
  const volume = storageMount(storage);
  if (!projectQuotasEnabled(volume))
    throw new Error("Storage does not have enabled ext4 or XFS project quotas");
  ensureQuotaTools();
  prepareOutputLock();

  const parent = volume.target === storage ? storage : dirname(storage);
  const pool = join(parent, rendererOutputProjectName);
  const backend = `${volume.fstype}-project`;
  const flags =
    constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW;
  const parentFd = openSync(parent, flags);
  let fd;
  try {
    const pinned = `/proc/${process.pid}/fd/${parentFd}`;
    if (
      realpathSync(pinned) !== parent ||
      fstatSync(parentFd).dev !== statSync(storage).dev
    )
      throw new Error("The output directory must use the storage filesystem");
    const directory = join(pinned, basename(pool));
    try {
      mkdirSync(directory, { mode: 0o700 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    fd = openSync(directory, flags);
    const info = fstatSync(fd, { bigint: true });
    const inode = String(info.ino);
    const cwd = `/proc/${process.pid}/fd/${fd}`;
    if (
      info.uid !== 0n ||
      (info.mode & 7n) !== 0n ||
      info.dev !== fstatSync(parentFd, { bigint: true }).dev ||
      realpathSync(cwd) !== pool
    )
      throw new Error("The storage quota directory is not sealed");
    const existing =
      previous?.backend === backend &&
      previous.pool === pool &&
      previous.inode === inode &&
      Number.isSafeInteger(previous.project) &&
      previous.project >= 1_000_000_000 &&
      previous.project < 2_000_000_000;
    confirmPreparedPoolIdle(cwd);
    let id;
    if (existing) {
      id = previous.project;
      const identity = run("/usr/bin/lsattr", ["-p", "-d", "."], cwd).split(
        /\s+/,
      )[0];
      if (
        Number(identity) !== id &&
        !(Number(identity) === 0 && readdirSync(cwd).length === 0)
      )
        throw new Error("The output project identifier changed");
    } else {
      if (readdirSync(cwd).length !== 0)
        throw new Error("The output quota directory is already in use");
      const inherited = run("/usr/bin/lsattr", ["-p", "-d", "."], pinned).split(
        /\s+/,
      )[0];
      if (Number(inherited) !== 0)
        throw new Error(
          "The output directory parent belongs to an existing project",
        );
      const report = run("/usr/sbin/repquota", [
        "-P",
        "-n",
        "-v",
        "-O",
        "csv",
        volume.target,
      ]);
      const projects = new Set(
        report
          .split("\n")
          .map((line) => Number(/^\s*"?#?(\d+)"?,/.exec(line)?.[1])),
      );
      do {
        id = randomInt(1_000_000_000, 2_000_000_000);
      } while (projects.has(id));
    }
    remember({ backend, pool, project: id, inode });
    assignQuota(
      cwd,
      volume.target,
      volume.fstype,
      id,
      limits,
      environment,
      cwd,
    );
    if (realpathSync(cwd) !== pool)
      throw new Error("The output quota directory moved");
    return {
      backend,
      pool,
      project: id,
      inode,
      filesystem: volume.fstype,
      byteLimitEffective: true,
      fileCountLimitEffective: true,
    };
  } finally {
    if (fd !== undefined) closeSync(fd);
    closeSync(parentFd);
  }
}

function prepareOutputLock() {
  sealedDirectory(rendererOutputVolume, 0o755);
  chmodSync(rendererOutputVolume, 0o755);
}

function prepareScopedOutput(
  mode,
  environment,
  { maxOutputBytes, maxOutputFileCount },
) {
  const storage = resolve(
    environment.STORAGE_ROOT ?? "/var/lib/latex-renderer/storage",
  );
  if (
    storage === rendererScopedRoot ||
    storage.startsWith(rendererScopedRoot + "/") ||
    rendererScopedRoot.startsWith(storage + "/")
  )
    throw new Error(
      "Render output workspace must be separate from saved document storage",
    );
  const scoped = inspectScopedRendererStorage(mode);
  const flags =
    constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW;
  const root = openSync(rendererScopedRoot, flags);
  let namespace, work;
  try {
    const pinned = `/proc/${process.pid}/fd/${root}`;
    const identity = fstatSync(root, { bigint: true });
    if (
      String(identity.dev) !== scoped.device ||
      String(identity.ino) !== scoped.inode ||
      realpathSync(pinned) !== rendererScopedRoot
    )
      throw new Error("The prepared renderer storage moved");
    prepareOutputLock();
    const location = join(pinned, basename(dirname(rendererScopedPool)));
    try {
      mkdirSync(location, { mode: 0o755 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    namespace = openSync(location, flags);
    const owned = `/proc/${process.pid}/fd/${namespace}`;
    const marker = join(owned, ".workspace");
    const owner = fstatSync(namespace, { bigint: true });
    if (
      owner.uid !== 0n ||
      owner.mode & 0o022n ||
      owner.dev !== identity.dev ||
      realpathSync(owned) !== dirname(rendererScopedPool)
    )
      throw new Error("The renderer workspace parent is not sealed");
    if (
      !lstatSync(marker, { throwIfNoEntry: false }) &&
      readdirSync(owned).length === 0
    ) {
      chmodSync(owned, 0o755);
      writeFileSync(marker, "renderer output\n", {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
      fsyncSync(namespace);
      fsyncSync(root);
    }
    const registration = lstatSync(marker);
    if (
      !registration.isFile() ||
      registration.nlink !== 1 ||
      registration.uid !== 0 ||
      registration.mode & 0o077 ||
      registration.size !== 16 ||
      readFileSync(marker, "utf8") !== "renderer output\n"
    )
      throw new Error("The renderer workspace is not registered");
    const directory = join(owned, "work");
    try {
      mkdirSync(directory, { mode: 0o700 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    work = openSync(directory, flags);
    const cwd = `/proc/${process.pid}/fd/${work}`;
    scoped.workspaceInode = String(fstatSync(work, { bigint: true }).ino);
    const protection = verifyScopedRendererStorage(
      scoped,
      maxOutputBytes,
      maxOutputFileCount,
    );
    confirmPreparedPoolIdle(cwd);
    allowOutputWriters(cwd, environment, cwd);
    if (scoped.filesystem === "btrfs") {
      const source =
        environment.RENDERER_SECCOMP_PROFILE ??
        "/etc/latex-renderer/seccomp.json";
      scoped.baseProfileHash = btrfsProfileIdentity(source);
      const profile = btrfsOutputProfile(
        JSON.parse(readFileSync(source, "utf8")),
      );
      recordOutputBackend(profile, rendererScopedProfile);
      scoped.outputProfileHash = btrfsProfileIdentity(rendererScopedProfile);
    }
    return {
      backend: mode,
      pool: rendererScopedPool,
      filesystem: scoped.filesystem,
      scoped,
      ...protection,
    };
  } finally {
    if (work !== undefined) closeSync(work);
    if (namespace !== undefined) closeSync(namespace);
    closeSync(root);
  }
}

export function selectRendererOutputBackend(
  configuredMode,
  backends,
  unavailable,
) {
  const order =
    configuredMode === "auto"
      ? ["ext4-volume", "project-quota", "zfs-quota", "btrfs-quota"]
      : [configuredMode];
  const reasons = [];
  for (const mode of order) {
    const prepare = backends[mode];
    if (!prepare) {
      const state = unavailableRendererOutput(mode);
      if (configuredMode !== "auto") return state;
      reasons.push(state.fallbackReason);
      continue;
    }
    try {
      const state = prepare();
      if (
        configuredMode === "auto" &&
        (isScopedOutput(state.backend) ||
          !(state.byteLimitEffective && state.fileCountLimitEffective))
      )
        throw new Error(
          "Both output limits must be verified for automatic selection",
        );
      return {
        ...state,
        configuredMode,
        ...(reasons.length && {
          reasonCode: "automatic-alternative",
          fallbackReason: reasons.join(" · "),
        }),
      };
    } catch (error) {
      const reason = outputErrorReason(error);
      unavailable(reason);
      if (configuredMode !== "auto")
        return unavailableRendererOutput(mode, reason);
      reasons.push(`${mode}: ${reason}`);
    }
  }
  return {
    ...backends.monitoring(),
    configuredMode,
    reasonCode: "no-automatic-backend",
    fallbackReason: reasons.join(" · "),
  };
}

function recordOutputBackend(state, statePath) {
  const pending = `${statePath}.${randomUUID()}.new`;
  try {
    writeFileSync(pending, JSON.stringify(state) + "\n", {
      flag: "wx",
      mode: 0o644,
      flush: true,
    });
    chmodSync(pending, 0o644);
    renameSync(pending, statePath);
    syncParent(statePath);
  } finally {
    rmSync(pending, { force: true });
  }
}

function syncParent(path) {
  const parent = openSync(
    dirname(path),
    constants.O_RDONLY | constants.O_DIRECTORY,
  );
  try {
    fsyncSync(parent);
  } finally {
    closeSync(parent);
  }
}

export function prepareRendererOutput(
  environment,
  {
    statePath = rendererOutputStatePath,
    installTools = false,
    logger = console,
  } = {},
) {
  const settings = rendererOutputSettings(environment);
  const { outputDisk, configuredMode } = settings;
  const previous = readRendererOutputState(statePath);
  const saved =
    statePath === rendererOutputStatePath
      ? readRendererOutputAllocations()
      : null;
  let projectAllocation =
    saved?.projectAllocation ?? previous?.projectAllocation;
  const rememberProject = (allocation) => {
    if (statePath === rendererOutputStatePath)
      recordOutputBackend(
        { ...saved, projectAllocation: allocation },
        rendererOutputAllocationPath,
      );
    projectAllocation = allocation;
  };
  let attempted = false;
  const ensureQuotaTools = () => {
    if (attempted) return;
    attempted = true;
    installQuotaTools(installTools);
  };
  const requireRootless = () => {
    if (environment.ALLOW_ROOTFUL_DOCKER === "true")
      throw new Error("Managed output quotas require rootless Docker");
  };
  const scoped = (mode) => () => {
    requireRootless();
    // These backends cap shared allocations, with no synchronous job-level
    // object and byte pair. Auto leaves operator storage untouched.
    if (configuredMode === "auto")
      throw new Error(
        "This quota does not guarantee both per-job limits and requires explicit selection",
      );
    return prepareScopedOutput(mode, environment, settings);
  };
  let state = selectRendererOutputBackend(
    configuredMode,
    {
      "ext4-volume": () => {
        requireRootless();
        return prepareLoop(environment, outputDisk, ensureQuotaTools);
      },
      "project-quota": () => {
        requireRootless();
        return prepareProject(
          environment,
          outputDisk,
          projectAllocation ?? previous,
          ensureQuotaTools,
          rememberProject,
        );
      },
      "zfs-quota": scoped("zfs-quota"),
      "btrfs-quota": scoped("btrfs-quota"),
      "external-storage": scoped("external-storage"),
      tmpfs: () => ({ backend: "tmpfs", filesystem: "tmpfs" }),
      monitoring: () => ({
        backend: "monitored",
        filesystem: rendererOutputFilesystem(
          environment.STORAGE_ROOT ?? "/var/lib/latex-renderer/storage",
        ),
      }),
    },
    (reason) => logger.warn(`Renderer output preparation: ${reason}`),
  );
  if (state.backend.endsWith("-project"))
    state.projectAllocation = {
      backend: state.backend,
      pool: state.pool,
      inode: state.inode,
      project: state.project,
    };
  else state.projectAllocation = projectAllocation;
  if (state.backend === "ext4-loop")
    state.loopAllocation = { backend: state.backend, inode: state.inode };
  else if (previous?.loopAllocation || previous?.backend === "ext4-loop")
    state.loopAllocation = previous.loopAllocation ?? {
      backend: previous.backend,
      inode: previous.inode,
    };
  else state.loopAllocation = saved?.loopAllocation;
  if (
    statePath === rendererOutputStatePath &&
    state.backend !== "ext4-loop" &&
    state.loopAllocation
  ) {
    try {
      remountRetiredOutputLoop();
    } catch (error) {
      logger.warn(
        `Previous renderer output cleanup deferred: ${outputErrorReason(error)}`,
      );
    }
  }
  if (isScopedOutput(state.backend))
    state.scopedAllocation = {
      backend: state.backend,
      pool: state.pool,
      scoped: state.scoped,
    };
  else if (previous?.scopedAllocation || isScopedOutput(previous?.backend))
    state.scopedAllocation = previous.scopedAllocation ?? {
      backend: previous.backend,
      pool: previous.pool,
      scoped: previous.scoped,
    };
  else state.scopedAllocation = saved?.scopedAllocation;
  const verified = state.byteLimitEffective || state.fileCountLimitEffective;
  Object.assign(state, {
    profile: rendererOutputProfile(environment),
    byteLimitEffective: state.byteLimitEffective ?? false,
    fileCountLimitEffective: state.fileCountLimitEffective ?? false,
    lastVerification: {
      result: verified
        ? "pending"
        : state.backend === "unavailable"
          ? "failed"
          : state.backend === "monitored" || isScopedOutput(state.backend)
            ? "monitoring"
            : "pending",
      at: new Date().toISOString(),
      source: "host",
    },
  });
  try {
    if (
      statePath === rendererOutputStatePath &&
      (state.projectAllocation ||
        state.loopAllocation ||
        state.scopedAllocation)
    ) {
      const { loopAllocation, projectAllocation, scopedAllocation } = state;
      recordOutputBackend(
        { loopAllocation, projectAllocation, scopedAllocation },
        rendererOutputAllocationPath,
      );
    }
    recordOutputBackend(state, statePath);
  } catch (error) {
    if (configuredMode !== "auto") throw error;
    logger.warn(
      `Could not record renderer output verification: ${outputErrorReason(error)}`,
    );
  }
  const status = rendererOutputStatus(state);
  logger.log(`Renderer output: ${status.label}`);
  if (status.warning) logger.warn(status.warning);
  if (status.fallbackReason) logger.warn(status.fallbackReason);
  if (state.backend === "tmpfs") {
    const warning = tmpfsOutputPreflight(
      environment,
      Math.min(totalmem(), process.constrainedMemory() || Infinity),
    );
    if (warning) logger.warn(warning);
  }
  return state;
}

export function withRendererOutputPreparation(action) {
  const flags =
    constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW;
  sealedDirectory(rendererOutputLock, 0o755);
  chmodSync(rendererOutputLock, 0o755);
  const handles = [];
  try {
    for (const path of [rendererOutputLock, rendererOutputVolume]) {
      let fd;
      try {
        fd = openSync(path, flags);
      } catch (error) {
        if (path === rendererOutputVolume && error.code === "ENOENT") continue;
        throw error;
      }
      handles.push(fd);
      const info = fstatSync(fd);
      if (info.uid !== 0 || info.mode & 0o022 || realpathSync(path) !== path)
        throw new Error("Untrusted renderer output lock directory");
      execFileSync("/usr/bin/flock", ["--exclusive", "--timeout", "10", "3"], {
        stdio: ["ignore", "ignore", "ignore", fd],
        timeout: 11_000,
      });
    }
    return action();
  } finally {
    for (const fd of handles.reverse()) closeSync(fd);
  }
}

export function prepareRendererOutputIfChanged(environment) {
  const recorded = readRendererOutputState();
  const prepared =
    recorded?.profile === rendererOutputProfile(environment)
      ? recorded
      : withRendererOutputPreparation(() => prepareRendererOutput(environment));
  if (prepared.backend === "unavailable" && prepared.configuredMode !== "auto")
    throw new Error("The configured renderer output backend is unavailable");
}

if (isMainModule(import.meta.url)) {
  try {
    if (process.getuid() !== 0) throw new Error("Root is required");
    process.umask(0o077);
    let environment = {};
    try {
      environment = parseEnv(
        readFileSync("/etc/latex-renderer/renderer.env", "utf8"),
      );
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    withRendererOutputPreparation(() =>
      prepareRendererOutput(environment, {
        installTools: process.argv.includes("--install-tools"),
      }),
    );
  } catch (error) {
    console.error(`Renderer output preflight failed: ${error.message}`);
    process.exitCode = 1;
  }
}
