import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import {
  acquireMutationLockOnHandle,
  applicationRuntimeGroup,
  checkRuntimeParent,
  HOST_MUTATION_DIRECTORY,
  HOST_SOCKET_DIRECTORY,
  openHostMutationLockForPath,
  prepareRuntimeMutationLockForPath,
  sameInode,
} from "./mutation-lock.mjs";

export const policyRoot = "/opt/latex-renderer/updater/host-mutation-v1";
export const policyLayoutReady = join(policyRoot, "layout-ready");
export const policyReady = join(policyRoot, "ready");
export const hostToolsReady = join(policyRoot, "host-tools-v1-ready");
export const hostToolDirectory = "/usr/local/libexec";
export const hostToolNames = ["privileged-runtime.py", "install-github-cli.py"];
const bootstrapFiles = [
  ...hostToolNames,
  ...["slot-entry", "activation", "transport"].map(
    (name) => "latex-renderer-updater-" + name + ".mjs",
  ),
].map((name) => join(hostToolDirectory, name));
export const policyReadyContents = "1\n";
const entry = fileURLToPath(import.meta.url);
const bits = { bigint: true };
const noFollow = constants.O_NOFOLLOW | constants.O_NONBLOCK;

export async function withHostMutationPolicyLock(
  action,
  root = policyRoot,
  uid = 0,
) {
  const path = join(root, "provision.lock");
  let lock;
  for (let attempts = 0; !lock; attempts++) {
    const handle = await open(
      path,
      constants.O_RDWR | constants.O_CREAT | noFollow,
      0o600,
    );
    const info = await handle.stat(bits);
    if (
      !info.isFile() ||
      info.uid !== BigInt(uid) ||
      info.nlink !== 1n ||
      (info.mode & 0o7777n) !== 0o600n ||
      !sameInode(info, await lstat(path, bits))
    ) {
      await handle.close();
      throw new Error("Invalid host mutation provisioning lock");
    }
    try {
      lock = await acquireMutationLockOnHandle(handle);
    } catch (error) {
      if (error.code !== "MUTATION_LOCK_BUSY" || attempts === 299) throw error;
      await delay(100);
    }
  }
  try {
    return await action();
  } finally {
    await lock.release();
  }
}

export async function optionalStat(path) {
  return lstat(path, bits).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
}

export async function readHostMutationReady(marker = policyReady, rootUid = 0) {
  const handle = await open(marker, constants.O_RDONLY | noFollow).catch(
    (error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    },
  );
  if (!handle) return false;
  try {
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.uid !== rootUid ||
      info.nlink !== 1 ||
      (info.mode & 0o7777) !== 0o644 ||
      info.size !== policyReadyContents.length ||
      (await handle.readFile("utf8")) !== policyReadyContents
    )
      throw new Error("Invalid host mutation policy marker");
    await handle.sync();
    // A restart can observe the marker rename before the writer syncs it.
    const parent = await open(
      dirname(marker),
      constants.O_RDONLY | constants.O_DIRECTORY | noFollow,
    );
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
    return true;
  } finally {
    await handle.close();
  }
}

export async function readHostMutationLayoutReady(
  layout = policyLayoutReady,
  complete = policyReady,
  rootUid = 0,
) {
  return (
    (await readHostMutationReady(layout, rootUid)) ||
    readHostMutationReady(complete, rootUid)
  );
}

export async function verifyHostMutationLayout({
  directory = HOST_MUTATION_DIRECTORY,
  socketDirectory = HOST_SOCKET_DIRECTORY,
  rootUid = 0,
  gid = applicationRuntimeGroup(),
} = {}) {
  const handle = await openHostMutationLockForPath(directory, rootUid);
  try {
    const socket = await lstat(socketDirectory, bits);
    const primary = await handle.stat(bits);
    const compat = await lstat(join(socketDirectory, "mutation.lock"), bits);
    if (
      !socket.isDirectory() ||
      socket.uid !== BigInt(rootUid) ||
      socket.gid !== BigInt(gid) ||
      (socket.mode & 0o7777n) !== 0o1770n ||
      primary.gid !== socket.gid ||
      !sameInode(primary, compat)
    )
      throw new Error("Invalid live host mutation layout");
  } finally {
    await handle.close();
  }
}

export async function verifyPolicyDirectory(directory, uid = 0) {
  if (resolve(directory) !== directory)
    throw new Error("Invalid host mutation policy directory");
  // Check parents first so an untrusted writer cannot replace a checked child.
  if (directory !== "/") await verifyPolicyDirectory(dirname(directory), uid);
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== uid || info.mode & 0o022)
    throw new Error("Invalid host mutation policy directory");
}

export const unsetEnvironment =
  "UnsetEnvironment=LD_PRELOAD LD_LIBRARY_PATH LD_AUDIT LD_DEBUG LD_DEBUG_OUTPUT LD_BIND_NOW LD_BIND_NOT LD_DYNAMIC_WEAK LD_HWCAP_MASK LD_ORIGIN_PATH LD_PROFILE LD_SHOW_AUXV LD_TRACE_LOADED_OBJECTS LD_USE_LOAD_BIAS GLIBC_TUNABLES GCONV_PATH MALLOC_CHECK_ MALLOC_PERTURB_ MALLOC_TRACE MALLOC_ARENA_MAX MALLOC_ARENA_TEST MALLOC_MMAP_MAX_ MALLOC_MMAP_THRESHOLD_ MALLOC_TOP_PAD_ MALLOC_TRIM_THRESHOLD_ BASH_ENV ENV PYTHONHOME PYTHONPATH PYTHONSTARTUP PYTHONUSERBASE PYTHONINSPECT PYTHONWARNINGS PYTHONBREAKPOINT PYTHONPLATLIBDIR PYTHONPYCACHEPREFIX NODE_OPTIONS NODE_PATH";

export async function checkPolicyVersion(root = policyRoot) {
  const version = join(root, "policy-version");
  if (
    (await optionalStat(version)) &&
    (await readFile(version, "utf8")) !== policyReadyContents
  )
    throw new Error("Use an Updater compatible with the installed host policy");
}

// One verified image and one write-ahead undo record cover all host publishers.
// Keep both outside the boot module tree and independent of application slots.
export async function hostPolicyJournal(root = policyRoot, uid = 0) {
  const directory = dirname(root);
  const verified = join(directory, "host-policy-verified.json");
  // The controller can check installer admission without reading root-only
  // undo data. Preflight deliberately starts the controller before commit.
  const installer = join(directory, "host-policy-installer.json");
  const preflight = join(directory, "host-policy-pending.json");
  // Bootstrap retains undo through authenticated startup. Unlike an unfinished
  // installer, it permits the pending controller to verify the published tools.
  const bootstrap = join(directory, "host-policy-bootstrap.json");
  const owners = new Map([
    [bootstrap, "bootstrap"],
    [installer, "installer"],
    [preflight, "preflight"],
  ]);
  let pending;
  for (const path of owners.keys()) {
    if (!(await optionalStat(path))) continue;
    if (pending) throw new Error("Conflicting host policy transactions");
    pending = path;
  }
  const sync = async (path) => {
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_DIRECTORY | noFollow,
    );
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  };
  const capture = async (path) => {
    await verifyPolicyDirectory(dirname(path), uid);
    const file = await open(path, constants.O_RDONLY | noFollow).catch(
      (error) => {
        if (error.code !== "ENOENT") throw error;
        return null;
      },
    );
    try {
      if (!file) return null;
      const info = await file.stat();
      if (
        !info.isFile() ||
        info.nlink !== 1 ||
        info.uid !== uid ||
        info.mode & 0o022
      )
        throw new Error("Expected a sealed host policy entry");
      const bytes = await file.readFile();
      await file.sync();
      if (!sameInode(info, await lstat(path)))
        throw new Error("Host policy identity changed");
      return { mode: info.mode & 0o777, data: bytes.toString("base64") };
    } finally {
      await file?.close();
      await sync(dirname(path));
    }
  };
  const read = async (path) => {
    const entry = await capture(path);
    return entry && JSON.parse(Buffer.from(entry.data, "base64"));
  };
  const write = async (path, data, mode, arm) => {
    const temporary = join(dirname(path), ".host-" + randomUUID());
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(data);
      await handle.chmod(mode);
      await handle.sync();
      // Only publish a bootstrap intent once its durable private copy is
      // supervised. Earlier interruptions leave no admission barrier.
      if (arm) {
        await sync(directory);
        await arm();
      }
      await rename(temporary, path);
      await sync(dirname(path));
    } finally {
      await handle.close();
      await rm(temporary, { force: true });
    }
  };
  const save = async (path, value) => {
    if (value) await write(path, JSON.stringify(value), 0o600);
    else {
      await rm(path, { force: true });
      await sync(directory);
    }
  };
  const reconcile = async (path, entry, publish = write) => {
    const matches = async () => {
      const current = await capture(path);
      return current?.data === entry?.data && current?.mode === entry?.mode;
    };
    if (!(await matches())) {
      if (entry)
        await publish(path, Buffer.from(entry.data, "base64"), entry.mode);
      else await rm(path, { force: true });
      if (!(await matches()))
        throw new Error("Check the installed host policy");
    }
  };
  let transaction = pending ? await read(pending) : null;
  if (
    pending &&
    (transaction?.owner !== owners.get(pending) ||
      (pending === bootstrap) !== Object.hasOwn(transaction, "activation"))
  )
    throw new Error("Invalid host policy transaction owner");
  const validate = () => {
    const { activation, before, after } = transaction;
    const image = (files) =>
      files &&
      Object.keys(files).length === bootstrapFiles.length &&
      bootstrapFiles.every((path) => {
        const entry = files[path];
        return (
          entry?.mode === (path.endsWith(".py") ? 0o755 : 0o644) &&
          typeof entry.data === "string" &&
          entry.data.length &&
          Buffer.from(entry.data, "base64").toString("base64") === entry.data
        );
      });
    if (
      transaction.schemaVersion !== 1 ||
      typeof activation?.compact !== "boolean" ||
      ![activation.previous, activation.target].every(
        (id) => typeof id === "string" && /^[a-f0-9]{64}$/.test(id),
      ) ||
      !image(before) ||
      !image(after)
    )
      throw new Error("Invalid Updater bootstrap transaction");
  };
  if (pending === bootstrap) validate();
  const updateVerified = async (entries) => {
    const installed = pending === bootstrap ? await read(verified) : null;
    const image = installed ? { ...installed, ...entries } : entries;
    if (JSON.stringify(image) !== JSON.stringify(installed))
      await save(verified, image);
  };
  const restore = async ({ retain = false } = {}) => {
    if (!transaction) return;
    for (const [path, entry] of Object.entries(transaction.before).reverse())
      await reconcile(path, entry);
    if (retain) return;
    // Boot may have restored a finished switch after image publication.
    if (pending === bootstrap) await updateVerified(transaction.before);
    else await save(verified, transaction.previous);
    await save(pending, null);
    transaction = null;
  };
  return {
    get owner() {
      return transaction?.owner;
    },
    get activation() {
      return transaction?.activation;
    },
    restore,
    async begin(owner, paths, activation, arm) {
      if (transaction) throw new Error("Resume the pending host policy first");
      pending = activation
        ? bootstrap
        : owner === "installer"
          ? installer
          : preflight;
      const previous = await read(verified);
      if (activation) {
        const before = Object.fromEntries(
          bootstrapFiles.map((path) => [path, previous?.[path]]),
        );
        transaction = {
          schemaVersion: 1,
          owner,
          activation,
          before,
          after: { ...before },
        };
        validate();
        await write(pending, JSON.stringify(transaction), 0o600, arm);
        return;
      }
      const before = { ...previous };
      for (const path of paths)
        if (!Object.hasOwn(before, path)) before[path] = await capture(path);
      transaction = {
        owner,
        activation,
        previous,
        before,
        after: { ...previous },
      };
      await save(pending, transaction);
    },
    async publish(path, bytes, mode = 0o644, publish = write) {
      if (!Object.hasOwn(transaction.before, path))
        transaction.before[path] = await capture(path);
      const entry = { mode, data: Buffer.from(bytes).toString("base64") };
      transaction.after[path] = entry;
      await save(pending, transaction);
      await reconcile(path, entry, publish);
    },
    async commit() {
      if (!transaction) return;
      for (const [path, entry] of Object.entries(transaction.after))
        await reconcile(path, entry);
      await updateVerified(transaction.after);
      await save(pending, null);
      transaction = null;
    },
  };
}

export async function readHostToolBundle(path) {
  const { default: tools } = await import(pathToFileURL(path));
  for (const name of hostToolNames) {
    if (typeof tools?.[name] !== "string" || !tools[name].length)
      throw new Error("Incomplete Updater host tool bundle");
  }
  return tools;
}

async function installedHostToolsMatch(rootUid = 0) {
  try {
    await verifyPolicyDirectory(hostToolDirectory, rootUid);
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
  // The completion marker survives slot changes. Compare the installed files
  // with the verified running slot, including after a rollback.
  const tools = await readHostToolBundle(
    join(dirname(entry), "host-tools.mjs"),
  );
  const expectedTools = [
    ...hostToolNames.map((name) => ({
      name,
      mode: 0o755,
      expected: Buffer.from(tools[name]),
    })),
    {
      name: "latex-renderer-updater-slot-entry.mjs",
      mode: 0o644,
      expected: await readFile(join(dirname(entry), "updater-slot-entry.mjs")),
    },
  ];
  for (const { name, mode, expected } of expectedTools) {
    const handle = await open(
      join(hostToolDirectory, name),
      constants.O_RDONLY | noFollow,
    ).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!handle) return false;
    try {
      const info = await handle.stat();
      if (
        !info.isFile() ||
        info.uid !== rootUid ||
        info.nlink !== 1 ||
        (info.mode & 0o7777) !== mode
      )
        throw new Error("Expected a sealed installed host tool");
      if (
        info.size !== expected.length ||
        !(await handle.readFile()).equals(expected)
      )
        return false;
    } finally {
      await handle.close();
    }
  }
  return true;
}

export async function ensureHostMutationReady(prepare, paths) {
  const marker = paths?.marker ?? policyReady;
  const tools = paths?.toolsMarker ?? hostToolsReady;
  const directory = dirname(dirname(marker));
  const ready = async () =>
    !(await optionalStat(join(directory, "host-policy-installer.json"))) &&
    (await readHostMutationReady(marker, paths?.rootUid)) &&
    (await readHostMutationReady(tools, paths?.rootUid)) &&
    (await installedHostToolsMatch(paths?.rootUid)) &&
    (!paths?.checkVerifier || (await paths.checkVerifier()));
  if (!(await ready())) {
    // Manual activation already holds admission and has its own publisher.
    if (await optionalStat(join(directory, "host-policy-bootstrap.json")))
      throw new Error("Check the published Updater host policy");
    await prepare();
    if (!(await ready()))
      throw new Error("Host mutation preparation did not record completion");
  }
  await verifyHostMutationLayout(paths);
}

export async function openSocketDirectory(path, { rootUid, gid, updaterUid }) {
  await checkRuntimeParent(path, rootUid);
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | noFollow,
  );
  try {
    const info = await handle.stat(bits);
    if (
      !sameInode(info, await lstat(path, bits)) ||
      ![rootUid, updaterUid].some(
        (uid) => BigInt(uid ?? rootUid) === info.uid,
      ) ||
      ![0, gid].some((id) => BigInt(id) === info.gid) ||
      ![0o700n, 0o750n, 0o770n, 0o1770n].includes(info.mode & 0o7777n)
    )
      throw new Error("Invalid compatibility directory");
    return { handle, info };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export function bindLock(source, target) {
  execFileSync(
    "/usr/bin/mount",
    ["--bind", "--no-canonicalize", source, target],
    {
      timeout: 5_000,
    },
  );
}

export function isMutationLockPlaceholder(info, uid) {
  return (
    info.isFile() &&
    info.uid === uid &&
    (info.mode & 0o7777n) === 0n &&
    info.nlink === 1n
  );
}

export async function bindLockEntry(
  source,
  target,
  identity,
  bind = bindLock,
  replaced,
) {
  let current = await optionalStat(target);
  if (current && sameInode(current, identity)) return;
  if (replaced && (!current || !sameInode(current, replaced)))
    throw new Error("Mutation lock mount point identity changed");
  if (current && !replaced && !isMutationLockPlaceholder(current, identity.uid))
    throw new Error("Invalid mutation lock mount point");
  if (!current) {
    const placeholder = await open(target, "wx", 0);
    await placeholder.close();
  }
  bind(source, target);
  current = await lstat(target, bits);
  if (!sameInode(current, identity))
    throw new Error("Mutation lock mount identity changed");
}

export async function provisionHostMutationBoot({
  directory,
  socketDirectory,
  rootUid,
  gid,
  updaterUid,
  ready,
  bind,
}) {
  const socket = await openSocketDirectory(socketDirectory, {
    rootUid,
    gid,
    updaterUid,
  });
  try {
    await socket.handle.chown(rootUid, gid);
    if (!ready) {
      // A predecessor can still own boot recovery while installation is staged.
      await socket.handle.chmod(0o770);
      return;
    }
    await socket.handle.chmod(0o750);
    await prepareRuntimeMutationLockForPath(directory, {
      rootUid,
      gid,
      updaterUid,
    });
    const handle = await openHostMutationLockForPath(directory, rootUid);
    try {
      await bindLockEntry(
        join(directory, "mutation.lock"),
        join(socketDirectory, "mutation.lock"),
        await handle.stat(bits),
        bind,
      );
      await socket.handle.chmod(0o1770);
    } finally {
      await handle.close();
    }
  } finally {
    await socket.handle.close();
  }
}

// The guarded preload supplies the same module manifest to direct children.
// Legacy boot launchers continue to use the existing Node invocation.
export const recoveryProtocol = 2;
const guardedRecovery = globalThis[Symbol.for("latex-renderer.runRecovery")];
const runRecovery =
  guardedRecovery ??
  ((args, options) => execFileSync(process.execPath, args, options));

export async function recoverHostApplication(
  root,
  finishIngress = false,
  configuration = "/etc/latex-renderer",
) {
  const journal = await optionalStat(
    join(configuration, "installation-transaction/journal.json"),
  );
  if (journal) {
    const { createInitialServerSetupHost, supportsRecoveryRoot } = await import(
      pathToFileURL(join(root, "deploy/scripts/server-setup-initial-host.mjs"))
    );
    if (supportsRecoveryRoot !== true)
      throw new Error(
        "Incompatible setup host cannot pin the selected recovery release",
      );
    const host = await createInitialServerSetupHost("auto", {
      bootRecovery: !finishIngress,
      recoveryRoot: resolve(root),
    });
    const result = finishIngress
      ? await host.recover(false, true)
      : await host.recover(true);
    // Consumers need a provisioned database before they can start.
    if (!finishIngress && result.awaitingCredentials)
      throw new Error("Initial credentials required");
  } else if (!finishIngress) {
    runRecovery(
      [
        join(root, "deploy/scripts/configure-authentication.mjs"),
        "--recover-before-start",
      ],
      {
        timeout: 55_000,
        stdio: "ignore",
        env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8" },
      },
    );
  }
}

export async function recoverSelectedApplication(
  root,
  ready,
  { configuration = "/etc/latex-renderer", finish = false } = {},
) {
  const installation = await optionalStat(
    join(configuration, "installation-transaction/journal.json"),
  );
  if (guardedRecovery || (!ready && installation)) {
    // Published boot modules can spawn unverified grandchildren, even when
    // their own entry was preloaded. They also reselect current for setup
    // journals when invoked through the pre-migration recovery entry.
    const boot = await import(
      pathToFileURL(join(root, "deploy/scripts/host-mutation-boot.mjs"))
    );
    if (boot.recoveryProtocol !== recoveryProtocol)
      throw new Error(
        "Incompatible release does not support verified recovery of the selected generation",
      );
  }
  if (finish && !installation) {
    // Authentication and ingress both queue the same completion service.
    if (
      await optionalStat(
        join(configuration, "authentication-transaction/journal.json"),
      )
    )
      runRecovery(
        [
          join(root, "deploy/scripts/configure-authentication.mjs"),
          "--recover-activation",
        ],
        { stdio: "inherit" },
      );
    return;
  }
  // The released setup preparer uses its own runtime layout. Keep its full
  // entry until the boot provider has switched the host to the prepared lock.
  const entry = join(root, "deploy/scripts/server-setup-recovery.mjs");
  if (!ready && (await optionalStat(entry))) {
    runRecovery([entry, ...(finish ? ["--finish-ingress-activation"] : [])], {
      stdio: "inherit",
      timeout: 55_000,
    });
  } else await recoverHostApplication(root, finish, configuration);
}

export async function selectedBootRelease(action, argument, queued) {
  const root = action === "finish" ? (argument ?? queued) : argument;
  if (
    !/^\/opt\/latex-renderer\/releases\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(
      root,
    ) ||
    (action === "finish" && queued !== undefined && queued !== root)
  )
    throw new Error("Invalid or missing selected release for boot recovery");
  return root;
}

if (process.argv[1] && entry === (await realpath(process.argv[1]))) {
  const action = process.argv[2];
  if (
    process.getuid() !== 0 ||
    (process.argv.length !== 3 &&
      (action === "provision" || process.argv.length !== 4)) ||
    !["provision", "auth", "finish"].includes(action)
  )
    throw new Error("Invalid host mutation boot entry");
  if (action === "provision") {
    await withHostMutationPolicyLock(async () =>
      provisionHostMutationBoot({
        directory: HOST_MUTATION_DIRECTORY,
        socketDirectory: HOST_SOCKET_DIRECTORY,
        rootUid: 0,
        gid: applicationRuntimeGroup(),
        updaterUid: Number(
          execFileSync("/usr/bin/id", ["-u", "latex-renderer-update"], {
            encoding: "utf8",
            timeout: 5_000,
          }).trim(),
        ),
        ready: await readHostMutationLayoutReady(),
      }),
    );
  } else {
    // The previous shell can still invoke this module between the two
    // atomic publications. The guard is installed first and supplies argv[3].
    if (!guardedRecovery && process.argv.length === 3) {
      const python = "/usr/bin/python3";
      process.execve(
        python,
        [
          python,
          "-I",
          "-B",
          "-S",
          join(hostToolDirectory, "privileged-runtime.py"),
          "host-boot",
          action,
        ],
        process.env,
      );
    }
    const root = await selectedBootRelease(
      action,
      process.argv[3],
      process.env.LATEX_RENDERER_RECOVERY_RELEASE,
    );
    const info = await lstat(root);
    if (
      (await realpath(root)) !== root ||
      !info.isDirectory() ||
      info.uid !== 0 ||
      info.mode & 0o022
    )
      throw new Error("Invalid release for boot recovery");
    await recoverSelectedApplication(
      root,
      await readHostMutationLayoutReady(),
      {
        finish: action === "finish",
      },
    );
  }
}
