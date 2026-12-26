import { execFileSync } from "node:child_process";
import { fileURLToPath, URL } from "node:url";
import { isMainModule } from "./is-main-module.mjs";
import { withScopedContainerEngine } from "./on-demand-engine.mjs";

function validateRecoveryRequest(mode, action, image) {
  if (
    !["classic", "compact"].includes(mode) ||
    (action === "restore"
      ? image !== undefined
      : !["confirm", "replace"].includes(action) ||
        typeof image !== "string" ||
        !/^sha256:[a-f0-9]{64}$/.test(image))
  )
    throw new Error("Invalid privileged Runtime recovery request");
}

/**
 * @param {string} release
 * @param {number} workerUid
 * @param {string} mode
 * @param {string} action
 * @param {string} [image]
 * @returns {string[]}
 */
export function setupRuntimeRecoveryArgs(
  release,
  workerUid,
  mode,
  action,
  image,
) {
  validateRecoveryRequest(mode, action, image);
  if (
    typeof release !== "string" ||
    !/^\/opt\/latex-renderer\/(?:current|releases\/[A-Za-z0-9][A-Za-z0-9._-]*)$/.test(
      release,
    ) ||
    !Number.isSafeInteger(workerUid) ||
    workerUid < 1 ||
    workerUid >= 2 ** 32 - 1
  )
    throw new Error("Invalid Runtime recovery release or worker UID");
  const userManager = `user@${workerUid}.service`;
  return [
    "--pipe",
    "--wait",
    "--collect",
    "--quiet",
    "--service-type=exec",
    "--property=PartOf=latex-renderer-authentication-recovery.service",
    `--property=Requires=${userManager}`,
    "--property=Wants=network-online.target",
    `--property=After=${userManager} network-online.target`,
    "--property=Group=latex-renderer",
    // Match the Image Manager's runuser-based Docker access.
    "--property=NoNewPrivileges=no",
    "--property=ProtectHome=tmpfs",
    `--property=BindReadOnlyPaths=/run/user/${workerUid}`,
    "--property=PrivateTmp=yes",
    "--property=PrivateDevices=yes",
    "--property=ProtectSystem=strict",
    "--property=ProtectKernelTunables=yes",
    "--property=ProtectKernelModules=yes",
    "--property=ProtectControlGroups=yes",
    "--property=RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6",
    "--property=ReadWritePaths=/etc/latex-renderer /run/latex-renderer /var/lib/latex-renderer /var/lib/latex-renderer-image-manager",
    "--property=UMask=0077",
    "--property=JobTimeoutSec=1min",
    `--property=RuntimeMaxSec=${action === "replace" ? "65min" : "5min"}`,
    "--setenv=NODE_USE_SYSTEM_CA=1",
    "/usr/local/bin/node",
    `${release}/deploy/scripts/setup-runtime-recovery.mjs`,
    mode,
    action,
    ...(image ? [image] : []),
  ];
}

export function setupRuntimeEnvironment(release) {
  return {
    IMAGE_MANAGER_REPO_ROOT: release,
    LATEX_RENDERER_RESTORE_LOCK_HELD: "1",
  };
}

export function runSetupRecoveryCommand(command, args, options) {
  const guarded = globalThis[Symbol.for("latex-renderer.runRecovery")];
  if (guarded) {
    if (command === "/usr/local/bin/node") return guarded(args, options);
    if (
      command === "/bin/sh" ||
      (command === "/usr/bin/systemd-run" &&
        args.includes("/usr/local/bin/node"))
    )
      return guarded(args, options, command);
    return guarded.execSystem(command, args, options);
  }
  // Interactive setup has no boot preload. Re-enter the guard with the
  // selected release and fixed verbs, including shell-launched restores.
  const release = fileURLToPath(new URL("../..", import.meta.url)).replace(
    /\/$/,
    "",
  );
  const scripts = release + "/deploy/scripts/";
  if (
    command === "/usr/bin/systemd-run" &&
    args.includes("/usr/local/bin/node")
  ) {
    const index = args.indexOf("/usr/local/bin/node");
    const [, entry, mode, action, image, ...extra] = args.slice(index);
    validateRecoveryRequest(mode, action, image);
    if (entry !== scripts + "setup-runtime-recovery.mjs" || extra.length)
      throw new Error("Unsupported transient setup request");
    // The transient guard may need the first lock for the confirmed runtime.
    args = [
      ...args.slice(0, index),
      "--property=ReadWritePaths=/opt/latex-renderer/generation-locks",
      "/usr/bin/env",
      "-i",
      "PATH=/usr/bin:/usr/sbin:/bin:/sbin",
      "/usr/bin/python3",
      "-I",
      "-B",
      "-S",
      "/usr/local/libexec/privileged-runtime.py",
      "setup",
      "runtime",
      release,
      ...args.slice(index + 2),
    ];
  } else if (
    command === "/usr/local/bin/node" ||
    (command === "/bin/sh" &&
      args[0] === scripts + "restore-managed-runtime.sh")
  ) {
    let request;
    if (command === "/bin/sh") request = ["restore", release, ...args.slice(1)];
    else if (
      args[0] === scripts + "image-manager.mjs" &&
      args[1] === "--prepare-initial-runtime"
    )
      request = ["image", release, ...args.slice(2)];
    else if (
      args[0] === scripts + "prepare-renderer-output.mjs" &&
      args[1] === "--install-tools" &&
      args.length === 2
    )
      request = ["output", release];
    else throw new Error("Unsupported setup command");
    command = "/usr/bin/python3";
    args = [
      "-I",
      "-B",
      "-S",
      "/usr/local/libexec/privileged-runtime.py",
      "setup",
      ...request,
    ];
  }
  return execFileSync(command, args, { ...options, shell: false });
}

/**
 * @param {string} mode
 * @param {string} action
 * @param {string | undefined} image
 * @param {{
 *   exec?: (command: string, args: string[], options: import("node:child_process").ExecFileSyncOptions) => void,
 *   withEngine?: typeof withScopedContainerEngine,
 * }} [dependencies]
 */
export async function recoverSetupRuntime(
  mode,
  action,
  image,
  {
    exec = runSetupRecoveryCommand,
    withEngine = withScopedContainerEngine,
  } = {},
) {
  validateRecoveryRequest(mode, action, image);
  // The parent validates the journal's runtime mode. Before renderer.env
  // exists, compact recovery must supply both required activation settings.
  const values = {
    RENDERER_RUNTIME_MODE: mode,
    ...(mode === "compact"
      ? { HTTP_IDLE_ENABLED: "true", WORKER_IDLE_ENABLED: "true" }
      : {}),
  };
  // The parent launches this wrapper from the already selected release.
  const release = fileURLToPath(new URL("../..", import.meta.url)).replace(
    /\/$/,
    "",
  );
  const run = (command, args) =>
    exec(command, args, {
      shell: false,
      stdio: ["ignore", "inherit", "inherit"],
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        LANG: "C.UTF-8",
        NODE_USE_SYSTEM_CA: "1",
        ...setupRuntimeEnvironment(release),
        ...values,
      },
    });
  await withEngine(() => {
    run("/bin/sh", [`${release}/deploy/scripts/wait-rootless-docker.sh`]);
    if (action === "replace")
      run("/usr/local/bin/node", [
        `${release}/deploy/scripts/image-manager.mjs`,
        "--prepare-initial-runtime",
        image,
      ]);
    else
      run("/bin/sh", [
        `${release}/deploy/scripts/restore-managed-runtime.sh`,
        ...(action === "restore"
          ? ["--cold", "--defer-rebuild"]
          : ["--confirm-initial-image", image]),
      ]);
  }, values);
}

if (isMainModule(import.meta.url)) {
  const [mode, action, image, extra] = process.argv.slice(2);
  if (process.geteuid?.() !== 0 || extra !== undefined)
    throw new Error("Invalid privileged Runtime recovery request");
  try {
    await recoverSetupRuntime(mode, action, image);
  } catch (error) {
    if (error.status !== 79 || action !== "confirm") throw error;
    process.exitCode = 79;
  }
}
