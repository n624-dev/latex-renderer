import { lstat, opendir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  rendererOutputFilesystem,
  rendererOutputPool,
  type RendererOutputPool,
} from "../../../deploy/scripts/renderer-output-settings.mjs";
import { verifyScopedRendererWorkspace } from "../../../deploy/scripts/scoped-renderer-storage.mjs";
import type { WorkerConfig } from "./config.js";
import {
  clearRendererOutputAttempt,
  dockerStopVerified,
  removeEmptyOutputDirectory,
  runDocker,
} from "./docker.js";

const attemptName =
  /^latex-render-(?:job_[a-f0-9]{32}(?:-p[1-9][0-9]{0,2}(?:v[1-9][0-9]*)?)?|inspect_[a-f0-9]{32}-inspect|probe_[a-f0-9]{32}|output-probe)-g[0-9]+$/;

export async function recoverOutputPools(
  config: WorkerConfig,
  {
    list = runDocker,
    stop = dockerStopVerified,
    clear = clearRendererOutputAttempt,
    activeOnly = false,
  }: {
    list?: typeof runDocker;
    stop?: typeof dockerStopVerified;
    clear?: typeof clearRendererOutputAttempt;
    activeOnly?: boolean;
  } = {},
): Promise<void> {
  const candidates = [];
  const errors: unknown[] = [];
  for (const allocation of config.outputPools ?? []) {
    if (
      activeOnly &&
      allocation.pool !== (config.outputDisk?.pool ?? rendererOutputPool)
    )
      continue;
    try {
      candidates.push(...(await outputAttempts(allocation)));
    } catch (error) {
      errors.push(error);
    }
  }
  if (!candidates.length) {
    if (errors.length)
      throw new AggregateError(
        errors,
        "Some renderer output pools could not be opened for recovery",
      );
    return;
  }
  // A successful inventory is required even for empty dirs. A client exit or
  // an unreachable daemon cannot prove that a mount has been released.
  const active = async (filters: string[]) =>
    new Set(
      (await list(["ps", "-a", "--format", "{{.Names}}", ...filters]))
        .trim()
        .split(/\s+/)
        .filter(Boolean),
    );
  const cleaners = await active([
    "--filter",
    "label=latex-renderer.output-cleanup=1",
  ]);
  for (const name of cleaners) if (attemptName.test(name)) await stop(name);
  let containers = await active([]);
  const legacyProbe = "latex-render-output-probe-g0";
  if (containers.has(legacyProbe)) {
    // Older workers used the same probe name but mounted the whole pool.
    await stop(legacyProbe);
    containers = await active([]);
    if (containers.has(legacyProbe))
      throw new Error(
        "The previous renderer probe still owns its output mount",
      );
  }
  const deadline = Date.now() + 15_000;
  for (const candidate of candidates) {
    const { name, path, filesystem, device, inode } = candidate;
    if (containers.has(name) || Date.now() >= deadline) {
      errors.push(
        new Error(
          "An output attempt is still in use or awaits another recovery pass",
        ),
      );
      continue;
    }
    const current = await lstat(path, { bigint: true }).catch(
      (error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      },
    );
    if (!current) continue;
    if (
      !current.isDirectory() ||
      current.dev !== device ||
      current.ino !== inode ||
      (await realpath(path)) !== path
    ) {
      errors.push(new Error("An output attempt changed during recovery"));
      continue;
    }
    try {
      if (!removeEmptyOutputDirectory(path))
        await clear(config, name, path, filesystem === "btrfs");
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length)
    throw new AggregateError(
      errors,
      "Some renderer output attempts could not be recovered",
    );
}

async function outputAttempts(allocation: RendererOutputPool) {
  const { pool, filesystem, inode, scoped } = allocation;
  let root;
  try {
    root = await lstat(pool, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  if (
    !root.isDirectory() ||
    root.uid !== 0n ||
    (root.mode & 7n) !== 0n ||
    (await realpath(pool)) !== pool ||
    (inode !== undefined && String(root.ino) !== inode) ||
    rendererOutputFilesystem(pool) !== filesystem
  )
    throw new Error("Renderer output pool identity changed");
  if (scoped) verifyScopedRendererWorkspace(scoped, undefined, false);
  const mounts = (await readFile("/proc/self/mountinfo", "utf8"))
    .split("\n")
    .map((line) => {
      const [mount, fs] = line.split(" - ");
      return {
        path: mount
          ?.split(" ")[4]
          ?.replace(/\\([0-7]{3})/g, (_, octal: string) =>
            String.fromCharCode(Number.parseInt(octal, 8)),
          ),
        source: fs?.split(" ")[1],
      };
    });
  if (
    pool === rendererOutputPool &&
    !mounts.some(
      ({ path, source }) =>
        path === pool.slice(0, -"/work".length) &&
        /^\/dev\/loop[0-9]+$/.test(source ?? ""),
    )
  )
    throw new Error("Renderer output loop volume is not mounted");
  const nestedMounts = new Set(
    mounts
      .map((entry) => entry.path)
      .filter(
        (path): path is string =>
          path !== undefined && path.startsWith(pool + "/"),
      ),
  );
  const attempts = [];
  for await (const entry of await opendir(pool)) {
    if (!entry.isDirectory() || !attemptName.test(entry.name)) continue;
    const path = join(pool, entry.name);
    if (
      [...nestedMounts].some(
        (mount) => mount === path || mount.startsWith(path + "/"),
      )
    )
      continue;
    const info = await lstat(path, { bigint: true });
    if (info.isDirectory() && info.dev === root.dev)
      attempts.push({
        name: entry.name,
        path,
        filesystem,
        device: info.dev,
        inode: info.ino,
      });
    if (attempts.length >= 16) break;
  }
  return attempts;
}
