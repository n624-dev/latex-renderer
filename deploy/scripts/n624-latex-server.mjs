#!/usr/bin/env node
import { isMainModule } from "./is-main-module.mjs";
import { serverArchive } from "./release-build-policy.mjs";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  statfs,
  symlink,
} from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { basename, dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { parseArgs } from "node:util";
import { acquireInheritedMutationLockForPath } from "./inherited-mutation-lock.mjs";
import { withHostMutationLock } from "./mutation-lock.mjs";
import { selectSetupVersion } from "./n624-setup-version.mjs";
import {
  readRendererOutputState,
  rendererOutputModeHelp,
  rendererOutputStatus,
  tmpfsOutputWarning,
} from "./renderer-output-settings.mjs";
import {
  publishedInitialResult,
  runPublishedInitial,
  runServerConfigCommand,
} from "./server-config-cli.mjs";
import {
  assertFreshInstallationBinding,
  freshInstallationBinding,
  installationStore,
  readSetupMachineId,
} from "./server-install-files.mjs";
import { isReleaseCandidate } from "./release-version.mjs";

const root = "/opt/latex-renderer";
const current = join(root, "current");
const recovery = "/usr/local/libexec/privileged-runtime.py";
const localNode = "/usr/local/bin/node";
const scriptRoot = fileURLToPath(new URL("../../", import.meta.url));
const bootstrapRoot = "/usr/lib/n624-latex/server";
const environment = {
  PATH: "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
  TERM: process.env.TERM ?? "dumb",
  LANG: "C.UTF-8",
  NODE_USE_SYSTEM_CA: "1",
};
const settings = "/etc/latex-renderer/renderer.env";
const database = "/var/lib/latex-renderer/renderer.sqlite3";
const preparationJournal = join(
  root,
  "update-staging",
  "n624-initial-setup.json",
);
const initialJournal =
  "/etc/latex-renderer/installation-transaction/journal.json";

function run(executable, args, options = {}) {
  return execFileSync(executable, args, {
    env: environment,
    stdio: "inherit",
    ...options,
  });
}
function read(executable, args) {
  return run(executable, args, {
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
  }).trim();
}
function installedPackageVersion() {
  return read("/usr/bin/dpkg-query", ["-W", "-f=${Version}", "n624-latex"]);
}
async function optional(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
async function controlled(file) {
  const path = await realpath(file);
  const info = await lstat(path);
  if (!info.isFile() || info.uid !== 0 || info.mode & 0o022)
    throw new Error(`Untrusted system file: ${file}`);
  for (let parent = dirname(path); parent !== "/"; parent = dirname(parent)) {
    const info = await lstat(parent);
    if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022)
      throw new Error(`Untrusted system directory: ${parent}`);
  }
  return path;
}
async function secureDirectory(path, mode) {
  const parent = dirname(path);
  const parentInfo = await lstat(parent);
  if (
    !parentInfo.isDirectory() ||
    parentInfo.uid !== 0 ||
    parentInfo.mode & 0o022 ||
    (await realpath(parent)) !== parent
  )
    throw new Error(`Untrusted setup parent directory: ${parent}`);
  await mkdir(path, { mode }).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  const directory = await open(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    const info = await directory.stat();
    if (info.uid !== 0 || info.mode & 0o022)
      throw new Error(`Untrusted setup directory: ${path}`);
    // The non-root build identity and services need the declared access even
    // when the user starts setup with a restrictive umask.
    if ((info.mode & 0o7777) !== mode) await directory.chmod(mode);
  } finally {
    await directory.close();
  }
}

async function installedRelease() {
  const selected = scriptRoot.replace(/\/$/, "");
  if (selected.startsWith(root + "/releases/")) return selected;
  const link = await optional(current);
  if (!link) return undefined;
  // A concurrent first setup may have published current after package dispatch.
  if (selected === bootstrapRoot)
    throw new Error(
      "The installed release changed. Retry through the guarded server launcher.",
    );
  if (!link.isSymbolicLink() || link.uid !== 0)
    throw new Error("Invalid current release link");
  const path = await realpath(current);
  if (
    !/^\/opt\/latex-renderer\/releases\/v[0-9][a-z0-9.-]+-[a-f0-9]{12}$/.test(
      path,
    )
  )
    throw new Error("Invalid current release target");
  await controlled(join(path, "deploy/scripts/server-setup.mjs"));
  return path;
}

export async function freshPreflight(report) {
  const os = await readFile("/etc/os-release", "utf8");
  const id = /^ID="?([a-z]+)"?$/m.exec(os)?.[1];
  const version = /^VERSION_ID="?([0-9.]+)"?$/m.exec(os)?.[1];
  if (
    !(id === "debian" && ["12", "13"].includes(version)) &&
    !(id === "ubuntu" && ["24.04", "26.04"].includes(version))
  )
    throw new Error(
      "Server setup supports Debian 12/13 and Ubuntu 24.04/26.04",
    );
  if (
    !["x64", "arm64"].includes(process.arch) ||
    !(await optional("/run/systemd/system"))
  )
    throw new Error("Server setup requires systemd on amd64 or arm64");
  if (report)
    Object.assign(report, {
      os: id + " " + version + " (" + process.arch + ")",
      systemd: true,
    });
  for (const path of ["/opt", "/var/lib"]) {
    const { bsize, bavail } = await statfs(path, { bigint: true });
    if (report) report[path] = Number(bsize * bavail);
    if (bsize * bavail < 5n * 1024n ** 3n)
      throw new Error(`Server setup requires at least 5 GiB free on ${path}`);
  }
  const missing = [];
  for (const [name, paths] of [
    [
      "Docker Engine with rootless extras",
      ["/usr/bin/docker", "/usr/bin/dockerd-rootless-setuptool.sh"],
    ],
    ["Nginx", ["/usr/sbin/nginx"]],
  ]) {
    for (const path of paths) {
      if (!(await optional(path))) {
        missing.push(name);
        break;
      }
      await controlled(path);
    }
  }
  if (report) {
    report.Docker = !missing.some((name) => name.startsWith("Docker"));
    report.Nginx = !missing.includes("Nginx");
  }
  return missing;
}

async function writeState(path, state) {
  const temporary = `${path}.next`;
  const previous = await optional(temporary);
  if (previous) {
    if (!previous.isFile() || previous.uid !== 0 || previous.mode & 0o077)
      throw new Error("Invalid interrupted setup state");
    await rm(temporary);
  }
  const file = await open(temporary, "wx", 0o600);
  try {
    await file.writeFile(JSON.stringify(state) + "\n");
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temporary, path);
  const dir = await open(dirname(path), "r");
  try {
    await dir.sync();
  } finally {
    await dir.close();
  }
}

async function readState(path) {
  if (!(await optional(path))) return undefined;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    if (
      !info.isFile() ||
      info.uid !== 0 ||
      info.nlink !== 1 ||
      info.mode & 0o077 ||
      info.size > 8192
    )
      throw new Error("Invalid server setup state");
    return JSON.parse(await file.readFile({ encoding: "utf8" }));
  } finally {
    await file.close();
  }
}

async function setupCommand(args, options) {
  const guard =
    scriptRoot.replace(/\/$/, "") === bootstrapRoot
      ? join(bootstrapRoot, "deploy/scripts/privileged-runtime.py")
      : recovery;
  return run(
    "/usr/bin/python3",
    ["-I", "-B", "-S", await controlled(guard), ...args],
    options,
  );
}

async function ensureLocalRuntime() {
  const target = join(root, "host-runtime");
  if (
    (await optional(localNode)) &&
    (await optional("/usr/local/bin/corepack"))
  ) {
    const node = await controlled(localNode);
    const corepack = await controlled("/usr/local/bin/corepack");
    if (
      node === join(target, "bin/node") ||
      corepack === join(target, "corepack/dist/corepack.js")
    ) {
      await secureDirectory(target, 0o755);
      await secureDirectory(join(target, "bin"), 0o755);
    }
    await setupCommand(["setup-check"]);
    return;
  }
  const library = "/usr/lib/n624-latex/runtime";
  await secureDirectory(target, 0o755);
  await secureDirectory(join(target, "bin"), 0o755);
  await controlled(join(library, "bin/node"));
  await controlled(join(library, "corepack/dist/corepack.js"));
  for (const file of ["bin/node", "corepack"]) {
    // Retain an existing trusted copy on a retry. The server runtime remains
    // independent of whether the APT client is subsequently removed.
    if (!(await optional(join(target, file)))) {
      const stage = await mkdtemp(join(target, ".copy-"));
      try {
        await cp(join(library, file), join(stage, "payload"), {
          recursive: true,
        });
        if (file === "corepack") {
          // Publish the matching receipt before the package. A retry retains
          // both together, even if the APT client has since been upgraded.
          const metadata = await controlled(
            join(bootstrapRoot, "node-runtime.json"),
          );
          const receipt = JSON.parse(await readFile(metadata, "utf8"));
          const manifest = await controlled(
            join(stage, "payload/package.json"),
          );
          const copied = JSON.parse(await readFile(manifest, "utf8"));
          if (
            copied.name !== "corepack" ||
            copied.version !== receipt.corepack.version
          )
            throw new Error(
              "The copied Corepack package differs from the APT runtime",
            );
          await writeState(join(target, "node-runtime.json"), receipt);
        }
        await rename(join(stage, "payload"), join(target, file));
      } finally {
        await rm(stage, { recursive: true, force: true });
      }
    }
  }
  for (const [path, relative] of [
    [localNode, "bin/node"],
    ["/usr/local/bin/corepack", "corepack/dist/corepack.js"],
  ]) {
    if (!(await optional(path)))
      await symlink(await controlled(join(target, relative)), path);
  }
  await setupCommand(["setup-check"]);
}

async function downloadSetupRelease(version, stage, quiet) {
  if (!quiet) {
    const { downloadPublishedRelease } = await import("./managed-release.mjs");
    return downloadPublishedRelease(version, stage);
  }

  // The downloader inherits stdio for its verifier. Keep that output
  // out of the config command's JSON by returning the result on a separate fd.
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { writeFileSync } from "node:fs";
       const [moduleUrl, version, stage] = process.argv.slice(1);
       const { downloadPublishedRelease } = await import(moduleUrl);
       const release = await downloadPublishedRelease(version, stage);
       writeFileSync(3, JSON.stringify(release));`,
      "--",
      new URL("./managed-release.mjs", import.meta.url).href,
      version,
      stage,
    ],
    { env: environment, stdio: ["ignore", "ignore", "ignore", "pipe"] },
  );
  const [[code], result] = await Promise.all([
    once(child, "close"),
    text(child.stdio[3]),
  ]);
  if (code !== 0) throw new Error("Published release download failed");
  return JSON.parse(result);
}

async function initialise(identity, version, quiet = false, verifyFiles) {
  const prepareRun = (executable, args, options = {}) =>
    run(executable, args, {
      ...(quiet ? { stdio: "ignore" } : {}),
      ...options,
    });
  // The signed release is extracted and built before selecting a current slot.
  // The build uses a transient identity, just as in the Updater.
  await secureDirectory(root, 0o755);
  await secureDirectory(join(root, "update-staging"), 0o711);
  await secureDirectory(join(root, "releases"), 0o755);
  const staging = join(root, "update-staging");
  const lock = await acquireInheritedMutationLockForPath(
    join(staging, "n624-initial-setup.lock"),
  );
  const journal = join(staging, "n624-initial-setup.json");
  let work;
  try {
    if (
      (await optional(current)) ||
      (await optional(settings)) ||
      (await optional(database))
    )
      throw new Error(
        "Installation state changed while acquiring the setup lock. Rerun setup.",
      );
    const previous = await readState(journal);
    if (
      previous &&
      (previous.version !== version || previous.user !== identity.deployUser)
    )
      throw new Error(
        "Rerun setup with the original release package and deployment account",
      );
    const device = (await lstat(staging)).dev;
    for (const name of await readdir(staging)) {
      if (!/^n624-initial-[A-Za-z0-9]{6}$/.test(name)) continue;
      const path = join(staging, name);
      const entry = await lstat(path);
      if (
        !entry.isDirectory() ||
        entry.uid !== 0 ||
        entry.dev !== device ||
        entry.mode & 0o022
      )
        throw new Error("Unsafe interrupted setup directory");
      await rm(path, { recursive: true });
    }
    await writeState(journal, { version, user: identity.deployUser });
    work = await mkdtemp(join(staging, "n624-initial-"));
    prepareRun("/usr/bin/python3", [
      "-I",
      "-B",
      "-S",
      await controlled(
        join(bootstrapRoot, "deploy/scripts/install-github-cli.py"),
      ),
    ]);
    const release = await downloadSetupRelease(version, work, quiet);
    const script = (name) => join(release.source, "deploy/scripts", name);
    if (
      !(await optional(
        script(quiet ? "server-setup-operations.mjs" : "n624-latex-server.mjs"),
      ))
    ) {
      throw new Error(
        "The published release does not support this setup command. Install its matching APT package.",
      );
    }
    const helper = await import(
      pathToFileURL(script("update-manager-helper.mjs")).href
    );
    const manifest = await helper.verifyExtractedRelease(
      { ...release, tag: `v${release.version}` },
      release.source,
    );
    await ensureLocalRuntime();

    await verifyFiles?.();
    prepareRun("/bin/sh", [script("install-host.sh")], {
      env: { ...environment, SUDO_USER: identity.deployUser },
      stdio: [
        ...(quiet
          ? ["ignore", "ignore", "ignore"]
          : ["inherit", "inherit", "inherit"]),
        lock.fd,
      ],
    });
    prepareRun("/bin/sh", [script("configure-rootless-docker.sh")], {
      stdio: [
        ...(quiet
          ? ["ignore", "ignore", "ignore"]
          : ["inherit", "inherit", "inherit"]),
        lock.fd,
      ],
    });

    const assembly = await helper.buildBootstrapRelease(
      work,
      release.source,
      manifest.packageManager,
      identity,
      lock.fd,
      {
        quiet,
        artifact: join(work, serverArchive(release.version)),
      },
    );
    const { publishRelease } = await import(
      pathToFileURL(script("release-publication.mjs")).href
    );
    const id = `v${release.version}-${manifest.commit.slice(0, 12)}`;
    const gid = Number(
      read("/usr/bin/getent", ["group", "latex-renderer"]).split(":")[2],
    );
    if (!Number.isSafeInteger(gid) || gid <= 0)
      throw new Error("Invalid application group");
    await publishRelease({
      source: assembly,
      releaseId: id,
      releasesRoot: join(root, "releases"),
      journalRoot: join(staging, "release-publications"),
      gid,
    });
    const path = join(root, "releases", id);
    await symlink(path, current);
    const directory = await open(root, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
    return path;
  } finally {
    try {
      if (work) await rm(work, { recursive: true, force: true });
    } finally {
      await lock.release();
    }
  }
}

async function prepareInitialApplication(
  release,
  { announce = false, rendererImage } = {},
) {
  const options = announce ? {} : { stdio: "ignore" };
  await setupCommand(["setup", "docker", release], options);
  await setupCommand(["setup", "prepare", release], options);
  if (rendererImage) return rendererImage;
  if (announce)
    console.log(
      "Preparing and validating the first TeX Runtime. This can take several minutes.",
    );
  const proxyEnvironment = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(?:HTTPS?|FTP|ALL|NO)_PROXY$|^(?:https?|ftp|all|no)_proxy$/.test(key),
    ),
  );
  const image = (
    await setupCommand(["setup", "image", release], {
      env: { ...environment, ...proxyEnvironment },
      stdio: ["ignore", "pipe", announce ? "inherit" : "ignore"],
      encoding: "utf8",
    })
  ).trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(image))
    throw new Error("Invalid prepared TeX Runtime identity");
  return image;
}

async function finishSetup(release, quiet = false) {
  if (
    (await optional(settings)) &&
    (await optional(database)) &&
    !(await optional(initialJournal))
  ) {
    const launcherInstaller = join(
      release,
      "deploy/scripts/install-n624-latex.sh",
    );
    if (await optional(launcherInstaller)) {
      await setupCommand(
        ["setup", "install-launcher", release],
        quiet ? { stdio: "ignore" } : {},
      );
    }
    await rm(preparationJournal, {
      force: true,
    });
  }
}

function deploymentIdentity(deployUser) {
  if (
    !deployUser ||
    !/^[a-z_][a-z0-9_-]{0,31}$/.test(deployUser) ||
    deployUser === "root"
  )
    throw new Error("Select a prepared non-root deployment account");
  const uid = read("/usr/bin/id", ["-u", deployUser]);
  const gid = read("/usr/bin/id", ["-g", deployUser]);
  if (!/^[1-9]\d*$/.test(uid) || !/^[1-9]\d*$/.test(gid))
    throw new Error("Invalid deployment account");
  return { uid, gid, deployUser };
}

const configContext = {
  authorized: process.platform === "linux" && process.geteuid?.() === 0,
  invokingUid: /^\d+$/.test(process.env.SUDO_UID ?? "")
    ? Number(process.env.SUDO_UID)
    : 0,
  async state() {
    return {
      release: await installedRelease(),
      configured: Boolean(await optional(settings)),
      hasDb: Boolean(await optional(database)),
      installationPending: Boolean(await optional(initialJournal)),
      preparation: (await readState(preparationJournal)) ?? null,
    };
  },
  // Provisioning can publish current during a config apply. Continue in a
  // new guarded process so the original package process never imports it.
  async applyPublished(release, request) {
    let output;
    try {
      output = await setupCommand(["setup", "apply-published", release], {
        input: JSON.stringify(request),
        stdio: ["pipe", "pipe", "inherit"],
        encoding: "utf8",
      });
    } catch (error) {
      if (await optional(initialJournal)) error.setupCode = "RECOVERY_REQUIRED";
      throw error;
    }
    return publishedInitialResult(JSON.parse(output));
  },
  async installed(release) {
    if (
      release !== scriptRoot.replace(/\/$/, "") &&
      release !== process.env.LATEX_RENDERER_PREPARED_RELEASE
    )
      throw new Error("Expected a guarded application release");
    return import(
      pathToFileURL(
        await controlled(
          join(release, "deploy/scripts/server-setup-operations.mjs"),
        ),
      ).href
    );
  },
  async initialState(state, values, credentials) {
    const identity = deploymentIdentity(credentials.deploymentUser);
    let version = state.release
      ? basename(state.release).slice(1, -13)
      : undefined;
    const explicit = values["release-candidate"];
    if (!version) {
      if (scriptRoot.replace(/\/$/, "") !== bootstrapRoot)
        throw new Error(
          "Install the n624-latex APT package for fresh-host provisioning",
        );
      version = selectSetupVersion(installedPackageVersion(), explicit);
    } else if (explicit !== undefined && explicit !== "v" + version) {
      throw new Error("Resume setup with the staged release");
    }
    if (
      state.preparation &&
      (state.preparation.version !== version ||
        state.preparation.user !== identity.deployUser)
    )
      throw new Error(
        "Resume setup with the original release and deployment account",
      );
    return { ...state, ...identity, version };
  },
  machineIdentity: readSetupMachineId,
  async freshInstallationBinding(candidate, { deployUser }) {
    let gid;
    try {
      const group = run("/usr/bin/getent", ["group", "latex-renderer"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      gid = Number(group.split(":")[2]);
      if (!Number.isSafeInteger(gid) || gid <= 0)
        throw new Error("Invalid application group");
    } catch (error) {
      if (error.status !== 2) throw error;
    }
    return freshInstallationBinding(
      installationStore(gid),
      candidate,
      deployUser,
    );
  },
  async prepare(state, initialState, candidate, reviewedBinding) {
    let release = state.release;
    const latest = await this.state();
    if (JSON.stringify(latest) !== JSON.stringify(state))
      throw Object.assign(new Error("Host changed"), {
        code: "STALE_APPROVAL",
      });
    if (!release) {
      if ((await freshPreflight()).length)
        throw new Error("Initial prerequisites are missing");
      release = await initialise(
        initialState,
        initialState.version,
        true,
        async () => {
          const actual = await this.freshInstallationBinding(
            candidate,
            initialState,
          );
          assertFreshInstallationBinding(reviewedBinding, actual);
        },
      );
    }
    const image = candidate.runtime.rendererImage;
    const rendererImage = await prepareInitialApplication(release, {
      rendererImage: image === `sha256:${"0".repeat(64)}` ? undefined : image,
    });
    return {
      release,
      candidate: {
        ...candidate,
        runtime: { ...candidate.runtime, rendererImage },
      },
    };
  },
  finish: (release) => finishSetup(release, true),
};

async function main() {
  const args = process.argv.slice(2);
  const published = process.env.LATEX_RENDERER_PREPARED_RELEASE;
  if (published && args.length === 0 && configContext.authorized) {
    const api = await configContext.installed(published);
    const request = JSON.parse(await text(process.stdin));
    const result = await runPublishedInitial(
      configContext,
      api,
      published,
      request,
    );
    process.stdout.write(JSON.stringify(result));
    return;
  }
  const usage =
    "Usage: n624-latex server setup [--web|--cui] [--ingress|--candidate vX.Y.Z-rc.N] [--plan] | server ai --help | server config --help | server auth --help | server restore --help | server recovery status | server recovery acknowledge POINT_ID";
  const ai = args[0] === "ai" || args[0] === "chatgpt";
  const aiUsage =
    "Usage: n624-latex server ai --skip | --status | --stop | --retire-key | --connect GATEWAY_HTTPS_ORIGIN [--rotate-agent-key]";
  if (ai && args.length === 2 && args[1] === "--help") {
    if (args[0] === "chatgpt") process.exitCode = 1;
    console.log(aiUsage);
    return;
  }
  if (args.join(" ") === "setup --help") {
    console.log(
      [usage, "", ...rendererOutputModeHelp, tmpfsOutputWarning].join("\n"),
    );
    return;
  }
  if (args[0] === "config" || args[0] === "auth") {
    process.exitCode = await runServerConfigCommand(args, configContext, {
      input: process.stdin,
      output: (value, text) =>
        process.stdout.write(text ?? JSON.stringify(value) + "\n"),
    });
    return;
  }
  if (process.platform !== "linux" || process.geteuid?.() !== 0)
    throw new Error(
      "Run server commands from the system installation with sudo on Debian or Ubuntu",
    );
  if (args[0] === "restore") {
    if (!(await installedRelease()))
      throw new Error("Complete Renderer setup first.");
    const { restoreCommand } = await import("./restore-command.mjs");
    process.exitCode = await restoreCommand(args.slice(1), (message) =>
      console.log(message),
    );
    return;
  }
  if (
    args[0] === "recovery" &&
    ((args.length === 2 && args[1] === "status") ||
      (args.length === 3 && args[1] === "acknowledge"))
  ) {
    run("/usr/bin/python3", [
      "-I",
      "-B",
      "-S",
      await controlled(recovery),
      "recovery-point",
      ...args.slice(1),
    ]);
    return;
  }
  if (ai) {
    const unit = "latex-renderer-public-mcp-agent.service";
    const action = args[1];
    if (args.length === 2 && args[1] === "--skip") {
      console.log("AI connections skipped. You can enable them later.");
      return;
    }
    if (args.length === 2 && action === "--status") {
      run("/usr/bin/systemctl", [
        "show",
        unit,
        "--property=LoadState,ActiveState,UnitFileState",
      ]);
      return;
    }
    const stop = args.length === 2 && action === "--stop";
    const retire = args.length === 2 && action === "--retire-key";
    const origin = args[2];
    const rotate = args.length === 4 && args[3] === "--rotate-agent-key";
    if (
      !stop &&
      !retire &&
      ((args.length !== 3 && !rotate) || action !== "--connect" || !origin)
    )
      throw new Error(aiUsage);
    return withHostMutationLock(async () => {
      if (!stop) {
        const release = await installedRelease();
        if (!release) throw new Error("Complete Renderer setup first.");
        await setupCommand([
          "setup",
          "agent",
          release,
          action,
          ...(retire ? [] : [origin]),
          ...(rotate ? ["--rotate-agent-key"] : []),
        ]);
      }
      if (stop || retire) run("/usr/bin/systemctl", ["disable", "--now", unit]);
    });
  }
  if (args[0] !== "setup") throw new Error(usage);
  const { values, tokens } = parseArgs({
    args: args.slice(1),
    options: {
      web: { type: "boolean" },
      cui: { type: "boolean" },
      ingress: { type: "boolean" },
      plan: { type: "boolean" },
      candidate: { type: "string" },
    },
    tokens: true,
  });
  const { plan, ingress: external, web, cui: shell, candidate } = values;
  if (
    (web && shell) ||
    (external && candidate !== undefined) ||
    tokens.filter(
      (token) => token.kind === "option" && token.name === "candidate",
    ).length > 1
  )
    throw new Error(usage);
  let release = await installedRelease();
  const pending = Boolean(await optional(initialJournal));
  const configured = Boolean(await optional(settings));
  const hasDb = Boolean(await optional(database));
  let scope = external ? "--ingress" : configured ? "--existing" : "--initial";
  if (!release && (configured || hasDb || external || pending))
    throw new Error(
      "Found an existing installation without a valid release. Inspect recovery state first.",
    );
  if (!configured && hasDb && !pending)
    throw new Error(
      "Found an existing database. Inspect recovery state before setup.",
    );
  if (external && !configured)
    throw new Error("HTTPS reconfiguration requires an existing installation");
  if (pending && release) {
    const { ServerInstallStore } = await import(
      pathToFileURL(
        await controlled(
          join(release, "deploy/scripts/server-install-store.mjs"),
        ),
      ).href
    );
    const names = [
      "environment",
      "certificate",
      "privateKey",
      "nginx",
      "oidcSecret",
      "updateEnv",
      "lanConfig",
      "lanInvitation",
    ];
    const journal = await new ServerInstallStore(
      dirname(initialJournal),
      Object.fromEntries(names.map((name) => [name, null])),
    ).journal();
    if (journal) {
      scope = journal.kind === "initial" ? "--initial" : "--ingress";
      if (external && scope !== "--ingress")
        throw new Error(
          "Complete initial setup recovery before changing HTTPS",
        );
    }
  }
  let version;
  if (!release) {
    if (scriptRoot.replace(/\/$/, "") !== bootstrapRoot)
      throw new Error(
        "Install the n624-latex APT package for fresh-host provisioning",
      );
    version = selectSetupVersion(installedPackageVersion(), candidate);
  } else if (scope === "--initial") {
    const stagedVersion = basename(release).slice(1, -13);
    if (isReleaseCandidate(stagedVersion) || candidate !== undefined) {
      version = selectSetupVersion(installedPackageVersion(), candidate);
      if (version !== stagedVersion)
        throw new Error(
          `Resume initial setup with the staged release v${stagedVersion}`,
        );
    }
  } else if (candidate !== undefined) {
    throw new Error("--candidate applies only to initial setup");
  }
  const missing = release ? [] : await freshPreflight();
  if (plan) {
    console.log(
      release
        ? `Open the managed setup wizard (${scope.slice(2)})`
        : `Prepare verified release v${version}, dedicated users, rootless Docker and local services`,
    );
    if (missing.length)
      console.log(`Prerequisites: install ${missing.join(", ")}`);
    const api = release ? await configContext.installed(release) : null;
    const output =
      (await api?.setupHostOutputStatus?.()) ??
      rendererOutputStatus(readRendererOutputState());
    console.log(JSON.stringify({ output }, null, 2));
    if (output.warning) console.log(output.warning);
    if (output.backend !== "tmpfs") console.log(tmpfsOutputWarning);
    return;
  }
  if (missing.length)
    throw new Error(
      `Install the missing prerequisites (${missing.join(", ")}), then rerun n624-latex server setup`,
    );
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error(
      "Server setup uses an interactive terminal. Use --plan to inspect the mode.",
    );
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  let frontend;
  try {
    frontend = web
      ? "--web"
      : shell
        ? "--cui"
        : (
              await prompt.question(
                "Setup interface: 1 terminal / 2 browser [1]: ",
              )
            ).trim() === "2"
          ? "--web"
          : "--cui";
    if (!release) {
      const identity = deploymentIdentity(process.env.SUDO_USER);
      console.log(
        `Prepare signed application v${version}, required system packages, service Node.js paths, dedicated users and rootless Docker.`,
      );
      if (
        (await prompt.question("Type PREPARE to apply: ")).trim() !== "PREPARE"
      )
        return;
      release = await initialise(identity, version);
      scope = "--initial";
    }
  } finally {
    prompt.close();
  }
  const env = {
    ...environment,
    LC_MESSAGES: process.env.LC_MESSAGES ?? "C",
    UPDATE_DEPLOY_USER: process.env.SUDO_USER ?? "",
    // Only for the audit log.
    SUDO_UID: process.env.SUDO_UID ?? "",
  };
  if (scope === "--initial" && !pending)
    env.N624_INITIAL_RUNTIME = await prepareInitialApplication(release, {
      announce: true,
    });
  await setupCommand(["setup", "wizard", release, frontend, scope], { env });
  await finishSetup(release);
}

if (isMainModule(import.meta.url))
  try {
    await main();
  } catch (error) {
    console.error(`n624-latex: ${error.message}`);
    process.exitCode =
      Number.isInteger(error.status) && error.status > 0 && error.status <= 255
        ? error.status
        : 1;
  }
