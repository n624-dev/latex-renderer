import { spawn } from "node:child_process";
import {
  lstat,
  mkdtemp,
  readFile,
  realpath,
  rm,
  statfs,
} from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { runCapture } from "./command-output.mjs";
import { workerIdRange } from "./worker-subordinate-ids.mjs";
import { nativeBaseIdentities } from "./ghcr-base-publication.mjs";

const account = "latex-render-builder";
const home = "/var/lib/latex-render-builder";
const store = home + "/.local/share/docker";
const digest = /^sha256:[a-f0-9]{64}$/;

export function requireBuilderPath(info, uid, socket = false) {
  if (
    info.uid !== uid ||
    (socket
      ? !info.isSocket() || info.mode & 7
      : !info.isDirectory() || info.mode & 0o077)
  )
    throw new Error("Unsafe Runtime builder ownership or permissions");
}

export function requireBuildSpace(volumes) {
  const reserved = new Map();
  for (const { fs, gib } of volumes) {
    const needed = (reserved.get(fs.fsid) ?? 0) + gib;
    reserved.set(fs.fsid, needed);
    if (!(fs.bavail * fs.bsize >= needed * 1024 ** 3))
      throw new Error("Insufficient free space for Runtime build and transfer");
  }
}

export async function builderEndpoint(worker = "latex-render-worker") {
  const passwd = async (name) =>
    (await runCapture("/usr/bin/getent", ["--", "passwd", name]))
      .trim()
      .split(":");
  const [, , uidText, gidText, , directory] = await passwd(account);
  const [, , workerUid, , , workerHome] = await passwd(worker);
  const uid = Number(uidText);
  if (
    !Number.isSafeInteger(uid) ||
    uid <= 0 ||
    uid === Number(workerUid) ||
    directory !== home ||
    workerHome !== "/var/lib/latex-render-worker"
  )
    throw new Error("Dedicated Runtime builder account required");
  const provider = (await readFile("/etc/nsswitch.conf", "utf8"))
    .match(/^subid\s*:\s*([^#\r\n]+)/m)?.[1]
    .trim();
  if (provider && provider !== "files")
    throw new Error("File-based subordinate IDs required");
  for (const kind of ["uid", "gid"]) {
    const records = await readFile("/etc/sub" + kind, "utf8");
    const reserved = kind === "uid" ? uidText : gidText;
    // Include real account IDs to catch a worker namespace mapping the builder.
    if (
      workerIdRange(
        records + "\nreserved:" + reserved + ":1\n",
        [account, uidText],
        { minimum: 100000, maximum: 600100000 },
      ) ||
      workerIdRange(
        records + "\nreserved:" + reserved + ":1\n",
        [worker, workerUid],
        { minimum: 100000, maximum: 600100000 },
      )
    )
      throw new Error("Separate subordinate ID ranges required");
  }
  const runtime = "/run/user/" + uid;
  const socket = runtime + "/docker.sock";
  for (const path of [home, runtime, socket, store]) {
    if ((await realpath(path)) !== path)
      throw new Error("Unsafe Runtime builder path");
    const info = await lstat(path);
    if (path === store) {
      if (info.uid !== uid || !info.isDirectory() || info.mode & 0o022)
        throw new Error("Unsafe Runtime content store");
    } else requireBuilderPath(info, uid, path === socket);
  }
  const endpoint = {
    DOCKER_HOST: "unix://" + socket,
    XDG_RUNTIME_DIR: runtime,
  };
  const client = await mkdtemp(
    "/var/lib/latex-renderer-image-manager/operations/docker-client-",
  );
  try {
    const options = {
      timeoutMs: 15000,
      env: {
        ...endpoint,
        PATH: "/usr/local/bin:/usr/bin:/bin",
        HOME: client,
        DOCKER_CONFIG: client,
      },
    };
    const info = JSON.parse(
      await runCapture(
        "/usr/bin/docker",
        ["info", "--format", "{{json .}}"],
        options,
      ),
    );
    if (
      !info.SecurityOptions?.some((value) =>
        value.split(",").includes("name=rootless"),
      ) ||
      info.DockerRootDir !== store
    )
      throw new Error("Dedicated rootless Runtime builder required");
    await runCapture("/usr/bin/docker", ["buildx", "version"], options);
    return endpoint;
  } finally {
    await rm(client, { recursive: true, force: true });
  }
}

export async function preflightBuilder(worker) {
  const endpoint = await builderEndpoint(worker);
  const volumes = [];
  for (const [path, gib] of [
    [store, 32],
    ["/var/lib/latex-render-worker/.local/share/docker", 16],
  ]) {
    const { dev } = await lstat(path);
    if ((await realpath(path)) !== path)
      throw new Error("Unexpected Docker store path");
    volumes.push({ fs: { ...(await statfs(path)), fsid: dev }, gib });
  }
  requireBuildSpace(volumes);
  return endpoint;
}

// Resolve the selected registry content independently. A worker may fabricate
// RepoDigests, including aliases that would change advisory applicability.
export async function verifyBuilderBase(base, registry, architecture) {
  if (base.localBuild || !digest.test(base.digest))
    throw new Error("Manager builds require a published Base digest");
  const native = await nativeBaseIdentities(
    base.digest,
    architecture,
    registry,
  );
  const ids = [native.index, native.manifest, native.config].filter(Boolean);
  if (
    !ids.includes(base.imageId) ||
    (base.nativeDigests &&
      (base.nativeDigests.length !== 2 ||
        base.nativeDigests[0] !== native.manifest ||
        base.nativeDigests[1] !== native.config))
  )
    throw new Error("Builder Base does not match the selected native identity");
  for (const alias of base.digests ?? []) {
    if (ids.includes(alias)) continue;
    if (
      !digest.test(alias) ||
      (await nativeBaseIdentities(alias, architecture, registry)).manifest !==
        native.manifest
    )
      throw new Error("Unverified Base alias");
  }
  return [native.manifest, native.config];
}

function completion(child) {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error("Runtime transfer failed")),
    );
  });
}

// Only the save stream crosses the account boundary. Never pass a file name,
// a builder credential, or a writable descriptor into the worker's namespace.
export async function handOverRuntime(id, env, workerArgs) {
  if (!digest.test(id)) throw new Error("Immutable Runtime required");
  const signal = globalThis.AbortSignal.timeout(30 * 60_000);
  const save = spawn("/usr/bin/docker", ["image", "save", "--", id], {
    signal,
    env,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const load = spawn("/usr/sbin/runuser", workerArgs, {
    signal,
    stdio: ["pipe", "ignore", "ignore"],
  });
  const pending = [
    completion(save),
    completion(load),
    pipeline(save.stdout, load.stdin, { signal }),
  ];
  try {
    await Promise.all(pending);
  } catch (error) {
    save.kill("SIGKILL");
    load.kill("SIGKILL");
    await Promise.allSettled(pending);
    throw error;
  }
}
