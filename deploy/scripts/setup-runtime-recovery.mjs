import { execFileSync } from "node:child_process";
import { URL } from "node:url";
import { isMainModule } from "./is-main-module.mjs";
import { withScopedContainerEngine } from "./on-demand-engine.mjs";

export function setupRuntimeRecoveryArgs(release, workerUid, mode, action, image) {
  const userManager = `user@${workerUid}.service`;
  return [
    "--pipe", "--wait", "--collect", "--quiet", "--service-type=exec",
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
    "/usr/local/bin/node", `${release}/deploy/scripts/setup-runtime-recovery.mjs`, mode, action,
    ...(image ? [image] : []),
  ];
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
export async function recoverSetupRuntime(mode, action, image, {
  exec = execFileSync, withEngine = withScopedContainerEngine,
} = {}) {
  // The parent validates the journal's runtime mode. Before renderer.env
  // exists, compact recovery must supply both required activation settings.
  const values = {
    RENDERER_RUNTIME_MODE: mode,
    ...(mode === "compact" ? { HTTP_IDLE_ENABLED: "true", WORKER_IDLE_ENABLED: "true" } : {}),
  };
  const run = (command, args) => exec(command, args, {
    stdio: ["ignore", "inherit", "inherit"],
    env: {
      PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8", NODE_USE_SYSTEM_CA: "1",
      LATEX_RENDERER_RESTORE_LOCK_HELD: "1", ...values,
    },
  });
  await withEngine(() => {
    run("/bin/sh", [new URL("./wait-rootless-docker.sh", import.meta.url).pathname]);
    if (action === "replace")
      run("/usr/local/bin/node", [new URL("./image-manager.mjs", import.meta.url).pathname, "--prepare-initial-runtime", image]);
    else
      run("/bin/sh", [new URL("./restore-managed-runtime.sh", import.meta.url).pathname,
        ...(action === "restore" ? ["--cold"] : ["--confirm-initial-image", image])]);
  }, values);
}

if (isMainModule(import.meta.url)) {
  const [mode, action, image, extra] = process.argv.slice(2);
  if (process.geteuid?.() !== 0 || !["classic", "compact"].includes(mode) || extra !== undefined ||
      (action === "restore" ? image !== undefined :
        !["confirm", "replace"].includes(action) || !/^sha256:[a-f0-9]{64}$/.test(image ?? "")))
    throw new Error("Invalid privileged Runtime recovery request");
  try {
    await recoverSetupRuntime(mode, action, image);
  } catch (error) {
    if (error.status !== 79 || action !== "confirm") throw error;
    process.exitCode = 79;
  }
}
