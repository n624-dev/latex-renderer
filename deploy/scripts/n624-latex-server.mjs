#!/usr/bin/env node
import {
  runRecoveryPoint,
  runAgentCommand,
  runtimeGuard,
} from "./server-host-commands.mjs";
import {
  outputHelp,
  outputWarning,
  serverLanguage,
} from "./server-config-help.mjs";
import { formatTerminal as format } from "../../packages/server-setup-core/src/terminal-messages.mjs";
import { wrapTerminal } from "../../packages/server-setup-core/src/text-view.mjs";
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
  symlink,
} from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { basename, dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { parseArgs } from "node:util";
import {
  withHostMutationLock,
  prepareRuntimeMutationLockForPath,
  HOST_MUTATION_DIRECTORY,
  applicationRuntimeGroup,
} from "./mutation-lock.mjs";
import { acquireInheritedMutationLockForPath } from "./inherited-mutation-lock.mjs";
import {
  inspectFreshHost,
  controlled,
  optional,
} from "./server-setup-preflight.mjs";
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
  installationJournal,
  readSetupMachineId,
} from "./server-install-files.mjs";
import { installationJournalSlots } from "./server-install-store.mjs";
import { isReleaseCandidate } from "./release-version.mjs";

const root = "/opt/latex-renderer";
const current = join(root, "current");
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

async function installedRelease(requireCurrent = false) {
  const selected = scriptRoot.replace(/\/$/, "");
  if (!requireCurrent && selected.startsWith(root + "/releases/"))
    return selected;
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
    (requireCurrent && path !== selected) ||
    !/^\/opt\/latex-renderer\/releases\/v[0-9][a-z0-9.-]+-[a-f0-9]{12}$/.test(
      path,
    )
  )
    throw new Error("Invalid current release target");
  await controlled(join(path, "deploy/scripts/server-setup.mjs"));
  return path;
}

export { freshPreflight } from "./server-setup-preflight.mjs";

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
      : runtimeGuard;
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
  await installationJournal.checkSetupJournals();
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
    await installationJournal.checkSetupJournals();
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
    await installationJournal.checkSetupJournals();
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
    await installationJournal.checkSetupJournals();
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
  await installationJournal.checkSetupJournals();
  // Hold the lock for the Docker step only. The preparer and
  // initial image manager each acquire the mutation lock themselves.
  await prepareRuntimeMutationLockForPath(HOST_MUTATION_DIRECTORY, {
    rootUid: 0,
    gid: applicationRuntimeGroup(),
  });
  await withHostMutationLock(async () => {
    await installationJournal.checkSetupJournals();
    await setupCommand(["setup", "docker", release], options);
  });
  await setupCommand(["setup", "prepare", release], options);
  await installationJournal.checkSetupJournals();
  if (rendererImage) return rendererImage;
  if (announce) {
    const { english, t } = serverLanguage();
    console.log(
      english
        ? "Preparing and validating the first TeX Runtime. This can take several minutes."
        : t.runtime,
    );
  }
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

export async function finishSetup(release, quiet = false) {
  if (
    (await optional(settings)) &&
    (await optional(database)) &&
    !(await installationJournal.checkSetupJournals({ allowSetup: true }))
  ) {
    await withHostMutationLock(async () => {
      await installationJournal.checkSetupJournals();
      if (!(await optional(settings)) || !(await optional(database))) return;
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

async function installedModule(release, name) {
  if (
    release !== scriptRoot.replace(/\/$/, "") &&
    release !== process.env.LATEX_RENDERER_PREPARED_RELEASE
  )
    throw new Error("Expected a guarded application release");
  const path = join(release, "deploy/scripts", name);
  if ((await controlled(path)) !== path)
    throw new Error("Expected a module in the guarded application release");
  return import(pathToFileURL(path).href);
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
      installationPending: await installationJournal.checkSetupJournals({
        allowSetup: true,
      }),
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
  async ingress(release) {
    const { ingressPolicy } = await installedModule(
      release,
      "ingress-management-host.mjs",
    );
    return ingressPolicy();
  },
  installed: (release) =>
    installedModule(release, "server-setup-operations.mjs"),
  async hostname(release, operation) {
    if (
      process.env.LATEX_RENDERER_PREPARED_RELEASE !== undefined ||
      !release ||
      release !== (await installedRelease(true))
    )
      throw new Error("Expected the current application release");
    const { runHostnameTerminal } = await installedModule(
      release,
      "public-address-return-terminal.mjs",
    );
    return runHostnameTerminal(operation);
  },
  async authenticationReturn(release, messages) {
    // Never use the package's prepared-release continuation for recovery.
    if (
      process.env.LATEX_RENDERER_PREPARED_RELEASE !== undefined ||
      release !== (await installedRelease(true))
    )
      throw new Error("Expected the current application release");
    const { runAuthenticationReturnTerminal } = await installedModule(
      release,
      "authentication-return-terminal.mjs",
    );
    return runAuthenticationReturnTerminal(messages);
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
      if ((await inspectFreshHost()).length)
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

// Keep the wizard on the same guarded release, installation checks and
// approval contract as server config ingress-policy. Never accept argv.
export async function setupIngressPolicy(operation, action, approval) {
  const args = ["config", "ingress-policy", operation];
  if (action !== undefined) args.push(action);
  if (approval !== undefined) args.push("--approval", approval);
  let result;
  await runServerConfigCommand(args, configContext, {
    output(value) {
      result = value;
    },
  });
  if (!result.ok)
    throw Object.assign(new Error("Ingress policy unavailable"), {
      setupCode: result.error.code,
      audit: result.audit,
    });
  return result;
}

function serverError(error, { english, t, setup: s }) {
  const message = error.message;
  if (english || !message) return message;
  if (message.startsWith(t.usage + ":"))
    return wrapTerminal(
      message.replaceAll(" | server ", "\n  server "),
      process.stderr.columns,
    );
  const status = "server config status";
  const setup = "sudo n624-latex server setup";
  const existing = format(t.state, { command: status });
  const changed = [s.SETTINGS_CHANGED, format(t.run, { command: setup })].join(
    "\n",
  );
  const privilege = format(t.sudo, { command: "n624-latex server" });
  if (String(error.code).startsWith("ERR_PARSE_ARGS_"))
    return format(t.checkHelp, { command: "server setup --help" });
  if (message.startsWith("Server setup requires at least 5 GiB free on "))
    return format(t.space, {
      path: message.slice(
        "Server setup requires at least 5 GiB free on ".length,
      ),
    });
  if (
    message.startsWith("Untrusted setup") ||
    message.startsWith("Untrusted system")
  )
    return format(t.untrusted, {
      path: message.slice(message.indexOf(":") + 1).trim(),
    });
  if (
    message.startsWith("Found an existing") ||
    message.includes("setup state") ||
    message.includes("interrupted setup directory")
  )
    return existing;
  if (message.startsWith("Resume") || message.startsWith("Rerun setup")) {
    const version = message.match(/v[0-9].*$/)?.[0];
    return version ? format(t.staged, { version }) : t.resumeRelease;
  }
  if (message.includes("--candidate")) {
    const option = message.match(/--candidate v[\w.-]+/)?.[0];
    if (option) return format(t.rc, { option });
    return message.includes("matching RC")
      ? format(t.package, { package: "n624-latex (RC)" })
      : format(t.initial, { option: "--candidate" });
  }
  if (message.includes("deployment account")) return t.account;
  if (message.includes("APT package"))
    return format(t.package, { package: "n624-latex (APT)" });
  if (
    message.includes("Invalid current release") ||
    message.includes("guarded application release")
  )
    return format(t.mismatch, { component: "n624-latex" });
  return (
    new Map([
      [
        "Run server commands from the system installation with sudo on Debian or Ubuntu",
        privilege,
      ],
      [
        "Complete Renderer setup first.",
        format(t.setupFirst, { command: setup }),
      ],
      [
        "HTTPS reconfiguration requires an existing installation",
        format(t.setupFirst, { command: setup }),
      ],
      [
        "Complete initial setup recovery before changing HTTPS",
        format(t.recovery, { status, recover: "server config recover" }),
      ],
      [
        "Server setup uses an interactive terminal. Use --plan to inspect the mode.",
        format(t.terminal, { option: "--plan" }),
      ],
      [
        "Server setup supports Debian 12/13 and Ubuntu 24.04/26.04",
        format(t.platform, {
          requirements: "Debian 12/13, Ubuntu 24.04/26.04",
        }),
      ],
      [
        "Server setup requires systemd on amd64 or arm64",
        format(t.platform, { requirements: "systemd (amd64, arm64)" }),
      ],
      ["Root required", privilege],
      ["Host operation failed", format(t.operationFailed, { command: status })],
      ["Invalid relay origin", s.relayOrigin],
      ["Invalid recovery point", format(t.invalidId, { field: "POINT_ID" })],
      [
        "Invalid recovery status",
        format(t.operationFailed, { command: "server recovery status" }),
      ],
      [
        "Invalid application group",
        format(t.invalidId, { field: "GID (latex-renderer)" }),
      ],
      [
        "Invalid prepared TeX Runtime identity",
        format(t.invalidId, { field: "TeX Runtime ID" }),
      ],
      [
        "The installed release changed. Retry through the guarded server launcher.",
        changed,
      ],
      ["Published release download failed", t.releaseFailed],
      [
        "Unexpected Debian package version",
        format(t.mismatch, { component: "n624-latex (Debian)" }),
      ],
      [
        "The copied Corepack package differs from the APT runtime",
        format(t.mismatch, { component: "Corepack (APT)" }),
      ],
      [
        "Installation state changed while acquiring the setup lock. Rerun setup.",
        changed,
      ],
    ]).get(message) ?? message
  );
}

/** @param {string} scope */
export async function pendingSetupScope(Store, scope, external) {
  const journal = await new Store(
    dirname(initialJournal),
    installationJournalSlots,
  ).journal();
  if (!journal) return scope;
  if (journal.kind === "ingress") return "--ingress";
  if (external)
    throw new Error("Complete initial setup recovery before changing HTTPS");
  return "--initial";
}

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
  if (args[0] === "config" || args[0] === "auth") {
    process.exitCode = await runServerConfigCommand(args, configContext, {
      input: process.stdin,
      terminal: process.stderr,
      output: (value, text) =>
        process.stdout.write(text ?? JSON.stringify(value) + "\n"),
    });
    return;
  }
  const language = serverLanguage();
  const { english, t, setup: s } = language;
  const help = (lines) =>
    console.log(
      english
        ? lines.join("\n")
        : wrapTerminal(
            lines.join("\n").replaceAll(" | server ", "\n  server "),
            process.stdout.columns,
          ),
    );
  const usage =
    t.usage +
    ": n624-latex server setup [--web|--cui] [--ingress|--candidate vX.Y.Z-rc.N] [--plan] | server ai --help | server config --help | server auth --help | server notifications --help | server ticket-keys --help | server restore --help | server recovery status | server recovery acknowledge POINT_ID";
  const ai = args[0] === "ai" || args[0] === "chatgpt";
  const aiUsage =
    t.usage +
    ": n624-latex server ai --skip | --status | --stop | --retire-key | --connect GATEWAY_HTTPS_ORIGIN [--rotate-agent-key] | server ai https status|enable|disable [--approval ID] [--json]";
  if (ai && args.length === 3 && args[1] === "https" && args[2] === "--help") {
    help(
      english
        ? [aiUsage, t.approvalHelp]
        : [
            aiUsage,
            format(t.relay, {
              status: "status",
              enable: "enable",
              disable: "disable",
            }),
            format(t.approval, { option: "--approval ID" }),
            t.approvalHelp,
          ],
    );
    return;
  }
  if (ai && args.length === 2 && args[1] === "--help") {
    if (args[0] === "chatgpt") process.exitCode = 1;
    help(
      english
        ? [aiUsage]
        : [
            aiUsage,
            format(t.agentConnect, {
              status: "--status",
              connect: "--connect",
              rotate: "--rotate-agent-key",
            }),
            format(t.agentStop, {
              stop: "--stop",
              retire: "--retire-key",
              skip: "--skip",
            }),
          ],
    );
    return;
  }
  if (args.join(" ") === "notifications --help") {
    help([
      "n624-latex server notifications status | set webhook|smtp --stdin | test webhook|smtp | disable webhook|smtp --yes",
      ...(english
        ? []
        : [
            format(t.delivery, {
              stdin: "--stdin",
              test: "test",
              disable: "disable --yes",
            }),
            s.deliveryHelp,
          ]),
    ]);
    return;
  }
  if (args.join(" ") === "setup --help") {
    help(
      english
        ? [usage, "", ...rendererOutputModeHelp, tmpfsOutputWarning]
        : [
            usage,
            "",
            format(t.interfaceHelp, {
              web: "--web",
              cui: "--cui",
              plan: "--plan",
            }),
            format(t.ingress, { option: "--ingress" }),
            format(t.initial, { option: "--candidate" }),
            format(t.ack, {
              status: "server recovery status",
              command: "server recovery acknowledge POINT_ID",
            }),
            t.ackEffect,
            "",
            ...outputHelp(language),
          ],
    );
    return;
  }
  if (process.platform !== "linux" || process.geteuid?.() !== 0)
    throw new Error(
      "Run server commands from the system installation with sudo on Debian or Ubuntu",
    );
  const https = ai && args[1] === "https";
  if (
    https ||
    ["restore", "ticket-keys", "notifications"].includes(args[0] ?? "")
  ) {
    const release = await installedRelease();
    if (!release) {
      const { terminalSetupText } = await import("./setup-messages.mjs");
      if (https && args.includes("--json")) {
        console.log(
          JSON.stringify({
            error: "hostNotReady",
            message: terminalSetupText("hostNotReady"),
          }),
        );
        process.exitCode = 4;
        return;
      }
      throw new Error(
        terminalSetupText(
          args[0] === "restore" ? "restoreSetupRequired" : "hostNotReady",
        ),
      );
    }
    if (https) {
      const { relayCommand } = await installedModule(
        release,
        "relay-https-command.mjs",
      );
      process.exitCode = await relayCommand(args.slice(2), (message) =>
        console.log(message),
      );
      return;
    }
    if (args[0] === "notifications") {
      const { notificationCommand } = await installedModule(
        release,
        "setup-notifications.mjs",
      );
      process.exitCode = await notificationCommand(args.slice(1));
      return;
    }
    if (args[0] === "ticket-keys") {
      const { ticketCommand } = await installedModule(
        release,
        "ticket-key-command.mjs",
      );
      process.exitCode = await ticketCommand(args.slice(1), (message) =>
        console.log(message),
      );
      return;
    }
    const { restoreCommand } = await installedModule(
      release,
      "restore-command.mjs",
    );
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
    await runRecoveryPoint(args.slice(1), run);
    return;
  }
  if (ai) {
    if (args.length === 2 && args[1] === "--skip") {
      console.log(
        english
          ? "AI connections skipped. You can enable them later."
          : t.skipped,
      );
      return;
    }
    await runAgentCommand(
      args.slice(1),
      {
        systemctl: (...flags) => run("/usr/bin/systemctl", flags),
        agent: async (...flags) => {
          const release = await installedRelease();
          if (!release) throw new Error("Complete Renderer setup first.");
          const { requireSetupIdle } = await installedModule(
            release,
            "server-setup-operations.mjs",
          );
          await requireSetupIdle();
          await setupCommand(["setup", "agent", release, ...flags]);
        },
      },
      aiUsage,
    );
    return;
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
  const pending = await installationJournal.checkSetupJournals({
    allowSetup: true,
  });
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
    const { ServerInstallStore } = await installedModule(
      release,
      "server-install-store.mjs",
    );
    scope = await pendingSetupScope(ServerInstallStore, scope, external);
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
  const interactive = !plan && process.stdin.isTTY && process.stdout.isTTY;
  let print;
  if (interactive && !web && !release) {
    const { terminalSetupText: t } = await import("./setup-messages.mjs");
    print = (line) => console.log(line);
    print(t("initialChecks"));
  }
  const missing = release ? [] : await inspectFreshHost({ print });
  if (plan) {
    console.log(
      !english
        ? release
          ? format(t.wizard, { scope: scope.slice(2) })
          : format(t.prepare, { version: "v" + version })
        : release
          ? `Open the managed setup wizard (${scope.slice(2)})`
          : `Prepare verified release v${version}, dedicated users, rootless Docker and local services`,
    );
    if (missing.length)
      console.log(
        english
          ? `Prerequisites: install ${missing.join(", ")}`
          : format(t.install, { packages: missing.join(", ") }),
      );
    const api = release ? await configContext.installed(release) : null;
    const output =
      (await api?.setupHostOutputStatus?.()) ??
      rendererOutputStatus(readRendererOutputState());
    console.log(JSON.stringify({ output }, null, 2));
    if (output.warning)
      console.log(
        english
          ? output.warning
          : wrapTerminal(
              outputWarning(output, language),
              process.stdout.columns,
            ),
      );
    if (output.backend !== "tmpfs")
      console.log(english ? tmpfsOutputWarning : s.outputTmpfsWarning);
    return;
  }
  if (missing.length)
    throw new Error(
      !english
        ? [
            format(t.install, { packages: missing.join(", ") }),
            format(t.run, { command: "n624-latex server setup" }),
          ].join("\n")
        : `Install the missing prerequisites (${missing.join(", ")}), then rerun n624-latex server setup`,
    );
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error(
      "Server setup uses an interactive terminal. Use --plan to inspect the mode.",
    );
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const controller = new globalThis.AbortController();
  prompt.on("close", () => controller.abort());
  prompt.on("SIGINT", () => controller.abort());
  const question = (label) =>
    prompt.question(label, { signal: controller.signal });
  let frontend;
  try {
    frontend = web
      ? "--web"
      : shell
        ? "--cui"
        : (
              await question(
                !english
                  ? t.interface + " [1] "
                  : "Setup interface: 1 terminal / 2 browser [1]: ",
              )
            ).trim() === "2"
          ? "--web"
          : "--cui";
    if (!release) {
      const identity = deploymentIdentity(process.env.SUDO_USER);
      console.log(
        !english
          ? format(t.prepare, { version: "v" + version })
          : `Prepare signed application v${version}, required system packages, service Node.js paths, dedicated users and rootless Docker.`,
      );
      if (
        (
          await question(
            english
              ? "Type PREPARE to apply: "
              : format(t.confirmSetup, { word: "PREPARE" }) + " ",
          )
        ).trim() !== "PREPARE"
      )
        return;
      release = await initialise(identity, version);
      scope = "--initial";
    }
  } catch (error) {
    if (controller.signal.aborted && error.name === "AbortError") return;
    throw error;
  } finally {
    prompt.close();
  }
  const env = {
    ...environment,
    ...(frontend === "--cui"
      ? {
          N624_SETUP_LOCALE:
            process.env.N624_SETUP_LOCALE ??
            process.env.LC_ALL ??
            process.env.LC_MESSAGES ??
            process.env.LANG ??
            "",
        }
      : {}),
    UPDATE_DEPLOY_USER: process.env.SUDO_USER ?? "",
    // Only for the audit log.
    SUDO_UID: process.env.SUDO_UID ?? "",
  };
  if (scope === "--initial" && !pending)
    env.N624_INITIAL_RUNTIME = await prepareInitialApplication(release, {
      announce: true,
    });
  await setupCommand(["setup", "wizard", release, frontend, scope], { env });
  // The terminal wizard knows whether setup completed or the operator only opened the menu.
  if (frontend === "--web") await finishSetup(release);
}

if (isMainModule(import.meta.url))
  try {
    await main();
  } catch (error) {
    const language = serverLanguage();
    const line = `n624-latex: ${serverError(error, language)}`;
    console.error(
      language.english ? line : wrapTerminal(line, process.stderr.columns),
    );
    process.exitCode =
      Number.isInteger(error.status) && error.status > 0 && error.status <= 255
        ? error.status
        : 1;
  }
