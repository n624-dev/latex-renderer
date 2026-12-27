import { fileURLToPath, URL } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, statfsSync } from "node:fs";
import { dirname, join, relative } from "node:path";

export const rendererScopedRoot = "/var/lib/latex-renderer/output-storage";
export const rendererScopedPool = join(
  rendererScopedRoot,
  ".latex-renderer-output",
  "work",
);
export const rendererScopedProfile =
  "/var/lib/latex-renderer-output-btrfs.json";

const blockingActions = [
  "SCMP_ACT_ERRNO",
  "SCMP_ACT_KILL",
  "SCMP_ACT_KILL_PROCESS",
  "SCMP_ACT_KILL_THREAD",
  "SCMP_ACT_TRAP",
];

export function btrfsOutputProfile(profile) {
  if (
    !blockingActions.includes(profile?.defaultAction) ||
    !Array.isArray(profile.syscalls)
  )
    throw new Error(
      "Btrfs output requires a renderer profile that denies unmatched system calls",
    );
  return {
    ...profile,
    syscalls: profile.syscalls.flatMap((rule) => {
      if (
        !rule.names.includes("ioctl") ||
        blockingActions.includes(rule.action)
      )
        return [rule];
      if (rule.action !== "SCMP_ACT_ALLOW")
        throw new Error("Unsupported renderer ioctl rule for Btrfs output");
      const { args = [], names, ...rest } = rule;
      if (args.some(({ index }) => index === 1))
        throw new Error(
          "Btrfs output requires a renderer profile without custom ioctl request rules",
        );
      const otherNames = names.filter((name) => name !== "ioctl");
      // Linux ioctl requests store the subsystem in bits 8–15. Allow only
      // requests with a type different from the Btrfs type (0x94).
      return [
        ...(otherNames.length ? [{ ...rule, names: otherNames }] : []),
        ...Array.from({ length: 8 }, (_, bit) => {
          const mask = 1 << (8 + bit);
          return {
            ...rest,
            names: ["ioctl"],
            args: [
              ...args,
              {
                index: 1,
                value: mask,
                valueTwo: (0x9400 & mask) ^ mask,
                op: "SCMP_CMP_MASKED_EQ",
              },
            ],
          };
        }),
      ];
    }),
  };
}

export function btrfsProfileIdentity(path) {
  const info = lstatSync(path);
  if (
    !info.isFile() ||
    info.size > 1024 * 1024 ||
    info.uid !== 0 ||
    info.mode & 0o022
  )
    throw new Error("The renderer system call profile is not sealed");
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function verifyBtrfsOutputProfile(storage, basePath) {
  if (
    storage.filesystem === "btrfs" &&
    (btrfsProfileIdentity(basePath) !== storage.baseProfileHash ||
      btrfsProfileIdentity(rendererScopedProfile) !== storage.outputProfileHash)
  )
    throw new Error(
      "The Btrfs renderer profile changed. Re-run output preparation.",
    );
}

const filesystemTypes = {
  [0xef53]: "ext4",
  [0x58465342]: "xfs",
  [0x9123683e]: "btrfs",
  [0x2fc12fc1]: "zfs",
  [0x1021994]: "tmpfs",
  [0x794c7630]: "overlay",
  [0x6969]: "nfs",
};

export function filesystemMagic(stat) {
  return BigInt.asUintN(32, stat.type).toString(16);
}

function filesystemType(stats) {
  const magic = filesystemMagic(stats);
  return filesystemTypes[Number.parseInt(magic, 16)] ?? `0x${magic}`;
}

export function rendererOutputFilesystem(path) {
  try {
    return filesystemType(statfsSync(path, { bigint: true }));
  } catch {
    return null;
  }
}

function command(file, args) {
  return execFileSync(file, args, {
    encoding: "utf8",
    timeout: 2000,
    maxBuffer: 64 * 1024,
    env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C" },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

const uuidPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
const positive = (value) =>
  /^[1-9]\d*$/.test(value ?? "") ? BigInt(value) : null;
const minimum = (...values) =>
  values
    .filter((value) => value !== null)
    .reduce(
      (result, value) => (result === null || value < result ? value : result),
      null,
    );

export function btrfsOutputLimit({ uuid, subvolume }, read = readFileSync) {
  if (!uuidPattern.test(uuid) || !positive(subvolume))
    throw new Error("Invalid Btrfs output identity");
  const base = `/sys/fs/btrfs/${uuid}`;
  const readValue = (name) => read(join(base, name), "utf8").trim();
  if (
    readValue("quota_override") !== "0" ||
    readValue("qgroups/enabled") !== "1" ||
    readValue("qgroups/inconsistent") !== "0"
  )
    throw new Error(
      "Btrfs output quotas are disabled, overridden or inconsistent",
    );
  let mode;
  try {
    mode = readValue("qgroups/mode");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    mode = "qgroup";
  }
  if (mode !== "qgroup" && mode !== "squota")
    throw new Error("Unknown Btrfs quota mode");
  const group = `qgroups/0_${subvolume}`;
  const flags = BigInt(readValue(`${group}/limit_flags`));
  const referenced =
    flags & 1n ? positive(readValue(`${group}/max_referenced`)) : null;
  const exclusive =
    mode === "squota" && flags & 2n
      ? positive(readValue(`${group}/max_exclusive`))
      : null;
  const bytes = minimum(referenced, exclusive);
  if (bytes === null)
    throw new Error(
      "Btrfs output subvolume has no active referenced or simple quota limit",
    );
  return {
    bytes,
    accounting: mode === "squota" ? "btrfs-simple" : "btrfs-referenced",
  };
}

export function zfsOutputLimits(properties) {
  const quota = minimum(
    positive(properties.quota),
    positive(properties.refquota),
  );
  return {
    bytes: quota,
    projectBytes: positive(properties.projectquota),
    projectObjects: positive(properties.projectobjquota),
  };
}

function mountEntry(path) {
  const decode = (value) =>
    value.replace(/\\([0-7]{3})/g, (_, octal) =>
      String.fromCharCode(Number.parseInt(octal, 8)),
    );
  return readFileSync("/proc/self/mountinfo", "utf8")
    .split("\n")
    .reduce((best, line) => {
      const [mount, filesystem] = line.split(" - ");
      if (!filesystem) return best;
      const [, , , root, target, access] = mount.split(" ").map(decode);
      const [, source, options] = filesystem.split(" ");
      if (path !== target && !(target === "/" || path.startsWith(target + "/")))
        return best;
      if (best && best.target.length > target.length) return best;
      return {
        root,
        target,
        source: decode(source),
        options: [...access.split(","), ...options.split(",")],
        location: join(root, relative(target, path)),
      };
    }, null);
}

function inheritedProject(path) {
  const [id, flags] = command("/usr/bin/lsattr", ["-pd", "--", path]).split(
    /\s+/,
  );
  if (!/^\d+$/.test(id) || !flags)
    throw new Error("The output project inheritance could not be read");
  return flags.includes("P") ? id : null;
}

export function projectIdentity(path) {
  const id = inheritedProject(path);
  return positive(id) ? id : null;
}

const quotaReader = fileURLToPath(
  new URL("./renderer-project-quota.py", import.meta.url),
);

export const PROJECT_LIMITS_DELAYED = "ERR_PROJECT_LIMITS_DELAYED";

export function readProjectHardLimits(pool, project) {
  const path = realpathSync(pool);
  const info = lstatSync(path, { bigint: true });
  const mount = mountEntry(path);
  if (!mount || mount.options.includes("ro"))
    throw new Error(
      "The renderer output project mount is read-only or unavailable",
    );
  let quota;
  try {
    const guarded = globalThis[Symbol.for("latex-renderer.runRecovery")];
    const reader = guarded
      ? ["-I", "-B", "-S", "-c", guarded.source(quotaReader).toString()]
      : ["-I", "-B", "-S", quotaReader];
    const local = process.getuid() === 0;
    const query = () =>
      command("/usr/bin/python3", [
        ...reader,
        ...(local ? ["read", path] : ["client"]),
      ]);
    // A disconnected socket can return EOF before the service writes its
    // reply. Require a fresh, complete answer. Never retry a negative verdict.
    let response;
    try {
      response = query();
    } catch (error) {
      if (
        local ||
        !/^(?:\[Errno 104\] Connection reset by peer|timed out)\s*$/.test(
          String(error?.stderr ?? ""),
        )
      )
        throw error;
      response = "";
    }
    quota = JSON.parse(!local && !response ? query() : response);
  } catch (error) {
    // A busy host can delay the reader. That says nothing about the limits, so
    // let callers tell it apart from a refused or changed quota.
    const delayed =
      error?.code === "ETIMEDOUT" ||
      /^timed out\s*$/m.test(String(error?.stderr ?? ""));
    throw Object.assign(
      new Error("The renderer output project hard limits could not be read", {
        cause: error,
      }),
      delayed ? { code: PROJECT_LIMITS_DELAYED } : {},
    );
  }
  if (
    quota?.enforced !== true ||
    quota.device !== String(info.dev) ||
    quota.inode !== String(info.ino) ||
    quota.project !== String(project)
  )
    throw new Error("Renderer output project identity or enforcement changed");
  return {
    bytes: positive(quota.hardBytes),
    files: positive(quota.hardInodes),
  };
}

function checkDirectory(path) {
  let info;
  try {
    info = lstatSync(path, { bigint: true });
  } catch (error) {
    if (error.code === "ENOENT")
      throw new Error(`Prepare an output storage directory at ${path}`, {
        cause: error,
      });
    throw error;
  }
  if (
    !info.isDirectory() ||
    info.uid !== 0n ||
    info.mode & 0o022n ||
    realpathSync(path) !== path
  )
    throw new Error(
      "Output storage must be an existing canonical, root-owned directory without group or other write access",
    );
  return info;
}

function checkOperatorDirectory(root) {
  const marker = lstatSync(join(root, ".renderer-storage"), {
    throwIfNoEntry: false,
  });
  if (
    !marker?.isFile() ||
    marker.uid !== 0 ||
    marker.nlink !== 1 ||
    marker.mode & 0o022
  )
    throw new Error(
      "An external directory without a visible mount or quota needs a root-owned .renderer-storage marker",
    );
}

// Preparation inspects the operator's storage. Only its reserved workspace
// is writable by the renderer; dataset, subvolume and quota settings are read-only.
export function inspectScopedRendererStorage(mode, root = rendererScopedRoot) {
  const info = checkDirectory(root);
  const stats = statfsSync(root, { bigint: true });
  const filesystem = filesystemType(stats);
  if (
    (mode === "zfs-quota" && filesystem !== "zfs") ||
    (mode === "btrfs-quota" && filesystem !== "btrfs")
  )
    throw new Error(
      `Prepare a dedicated ${mode === "zfs-quota" ? "ZFS" : "Btrfs"} output directory at ${root}`,
    );
  const mount = mountEntry(root);
  if (!mount) throw new Error("Could not identify the output storage mount");
  if (mount.options.includes("ro"))
    throw new Error("Output storage is read-only");
  const filesystemId = { location: mount.location, source: mount.source };
  const location = {
    device: String(info.dev),
    inode: String(info.ino),
    filesystem,
    filesystemId,
    magic: filesystemMagic(stats),
    operatorStorage: mode === "external-storage",
  };
  let quota = { kind: "none" };
  try {
    if (filesystem === "zfs") {
      if (!/^[A-Za-z0-9][A-Za-z0-9_.:/%-]*$/.test(mount.source))
        throw new Error("The ZFS dataset name is unavailable");
      const get = (property) =>
        command("/usr/sbin/zfs", [
          "get",
          "-Hp",
          "-o",
          "value",
          property,
          mount.source,
        ]);
      const optional = (operation) => {
        try {
          return operation();
        } catch {
          return null;
        }
      };
      const project = optional(() => projectIdentity(root));
      const limits = zfsOutputLimits({
        quota: get("quota"),
        refquota: get("refquota"),
        projectquota: project
          ? optional(() => get(`projectquota@${project}`))
          : null,
        projectobjquota: project
          ? optional(() => get(`projectobjquota@${project}`))
          : null,
      });
      const datasetBytes =
        mount.target === root && mount.root === "/"
          ? (limits.bytes?.toString() ?? null)
          : null;
      if (
        project &&
        (limits.projectBytes !== null || limits.projectObjects !== null)
      )
        quota = {
          kind: "zfs-project",
          project,
          bytes: limits.projectBytes?.toString() ?? null,
          objects: limits.projectObjects?.toString() ?? null,
          datasetBytes,
        };
      else if (datasetBytes !== null)
        quota = { kind: "zfs-dataset", bytes: datasetBytes };
      else
        throw new Error(
          "No ZFS project or dedicated dataset quota could be verified",
        );
    } else if (filesystem === "btrfs") {
      if (info.ino !== 256n)
        throw new Error(
          "Btrfs output storage must be a dedicated subvolume root",
        );
      const uuid = command("/usr/bin/findmnt", [
        "-n",
        "-o",
        "UUID",
        "--target",
        root,
      ]);
      const subvolume = command("/usr/bin/btrfs", [
        "inspect-internal",
        "rootid",
        root,
      ]);
      btrfsOutputLimit({ uuid, subvolume });
      quota = { kind: "btrfs", uuid, subvolume };
    } else if (["ext4", "xfs"].includes(filesystem)) {
      const dedicated =
        mount.target === root &&
        mount.root === "/" &&
        String(lstatSync(dirname(root), { bigint: true }).dev) !==
          location.device &&
        mount.source.startsWith("/dev/");
      const project = inheritedProject(root);
      if (dedicated && project === null) {
        quota = { kind: "filesystem-capacity" };
      } else if (project && projectIsEnforced(mount)) {
        const parent = statfsSync(dirname(root), { bigint: true });
        // These counters identify a quota directory during preparation.
        // The Worker reads the hard fields separately to verify protection.
        if (
          dedicated ||
          stats.blocks < parent.blocks ||
          stats.files < parent.files
        )
          quota = { kind: "project", project };
      }
    }
  } catch (error) {
    if (mode !== "external-storage") throw error;
  }
  const directoryConfirmed =
    mode === "external-storage" &&
    quota.kind === "none" &&
    mount.target !== root;
  if (directoryConfirmed) checkOperatorDirectory(root);
  return { ...location, quota, directoryConfirmed };
}

function projectIsEnforced(mount) {
  return (
    mount.options.some((flag) => flag === "prjquota" || flag === "pquota") &&
    !mount.options.some(
      (flag) => flag === "pqnoenforce" || flag === "prjqnoenforce",
    )
  );
}

export function verifyScopedRendererWorkspace(
  storage,
  root = rendererScopedRoot,
  currentDevice = true,
) {
  const info = checkDirectory(root);
  const mount = mountEntry(root);
  const stats = statfsSync(root, { bigint: true });
  if (
    (currentDevice && String(info.dev) !== storage.device) ||
    String(info.ino) !== storage.inode ||
    filesystemType(stats) !== storage.filesystem ||
    mount?.location !== storage.filesystemId.location ||
    mount.source !== storage.filesystemId.source ||
    mount.options.includes("ro")
  )
    throw new Error("The prepared renderer storage mount changed");
  if (storage.directoryConfirmed) checkOperatorDirectory(root);
  const pool =
    root === rendererScopedRoot
      ? rendererScopedPool
      : join(root, ".latex-renderer-output", "work");
  const workspace = lstatSync(pool, { bigint: true });
  if (
    !workspace.isDirectory() ||
    workspace.uid !== 0n ||
    (workspace.mode & 7n) !== 0n ||
    realpathSync(pool) !== pool ||
    workspace.dev !== info.dev ||
    String(workspace.ino) !== storage.workspaceInode
  )
    throw new Error("The prepared renderer workspace changed");
  return { pool, mount, stats };
}

export function verifyScopedRendererStorage(
  storage,
  maximumBytes,
  maximumFiles,
  root = rendererScopedRoot,
) {
  const { pool, mount, stats } = verifyScopedRendererWorkspace(storage, root);
  try {
    return scopedOutputEffectiveness(
      readLimits(storage.quota, root, pool, mount, stats),
      maximumBytes,
      maximumFiles,
    );
  } catch (error) {
    if (!storage.operatorStorage) throw error;
    return {
      ...scopedOutputEffectiveness(
        { bytes: null, files: null, objects: null, accounting: null },
        maximumBytes,
        maximumFiles,
      ),
      limitWarning:
        error instanceof Error
          ? error.message
          : "The shared storage limits could not be verified.",
      ...(error?.code === PROJECT_LIMITS_DELAYED
        ? { limitsDelayed: true }
        : {}),
    };
  }
}

function readLimits(quota, root, pool, mount, stats) {
  const capacity = stats.blocks * stats.bsize;
  let bytes = null,
    files = null,
    objects = null,
    accounting = null;
  switch (quota.kind) {
    case "zfs-project": {
      if (
        projectIdentity(root) !== quota.project ||
        projectIdentity(pool) !== quota.project
      )
        throw new Error("ZFS output project inheritance changed");
      bytes = positive(quota.bytes);
      objects = positive(quota.objects);
      if (
        (bytes !== null && stats.blocks !== bytes / stats.bsize) ||
        (objects !== null && stats.files !== objects)
      )
        throw new Error(
          "ZFS project limits no longer match the kernel counters",
        );
      accounting = "zfs-project-async";
      const datasetBytes = positive(quota.datasetBytes);
      if (datasetBytes !== null) {
        // The control directory exposes the dataset view without the project
        // projection. Use it only when it is available on this installation.
        try {
          const dataset = statfsSync(join(root, ".zfs"), { bigint: true });
          if (
            filesystemType(dataset) === "zfs" &&
            dataset.blocks * dataset.bsize <= datasetBytes
          ) {
            bytes = datasetBytes;
            accounting = "zfs-dataset";
          }
        } catch (error) {
          if (error.code !== "ENOENT" && error.code !== "EACCES") throw error;
        }
      }
      break;
    }
    case "zfs-dataset":
      bytes = positive(quota.bytes);
      if (bytes === null || capacity > bytes)
        throw new Error(
          "ZFS dataset no longer reports the prepared allocation ceiling",
        );
      accounting = "zfs-dataset";
      break;
    case "btrfs":
      ({ bytes, accounting } = btrfsOutputLimit(quota));
      break;
    case "project": {
      if (
        !projectIsEnforced(mount) ||
        projectIdentity(pool) !== quota.project ||
        projectIdentity(root) !== quota.project
      )
        throw new Error(
          "Output project quota inheritance or enforcement changed",
        );
      ({ bytes, files } = readProjectHardLimits(pool, quota.project));
      break;
    }
    case "filesystem-capacity":
      if (inheritedProject(root) !== null || inheritedProject(pool) !== null)
        throw new Error(
          "Project quotas can change the reported output filesystem capacity",
        );
      bytes = capacity;
      if (filesystemType(stats) === "ext4") files = stats.files;
      accounting = "filesystem-capacity";
      break;
  }
  return { bytes, files, objects, accounting };
}

export function scopedOutputEffectiveness(
  { bytes, files, objects, accounting },
  maximumBytes,
  maximumFiles,
) {
  return {
    // ZFS project counters are asynchronous. Report their configured ceilings
    // separately from limits the worker can rely on while a job is writing.
    byteLimitEffective:
      bytes !== null &&
      bytes > 0n &&
      bytes <= BigInt(maximumBytes) &&
      accounting !== "zfs-project-async",
    fileCountLimitEffective:
      files !== null && files > 0n && files <= BigInt(maximumFiles),
    byteLimitScope: bytes !== null ? "shared-storage" : null,
    fileCountLimitScope: files !== null ? "shared-inode-budget" : null,
    storageByteLimit: bytes?.toString() ?? null,
    storageObjectLimit: (objects ?? files)?.toString() ?? null,
    accounting,
    limitWarning:
      accounting === "zfs-project-async"
        ? "ZFS project byte and object limits are enforced asynchronously. Live output monitoring is active."
        : bytes === null && files === null
          ? "No output limit could be verified for the prepared storage. Live output monitoring is active."
          : bytes !== null && bytes > BigInt(maximumBytes)
            ? "The shared storage allocation limit exceeds the configured output allowance. Live output monitoring is active."
            : null,
  };
}
