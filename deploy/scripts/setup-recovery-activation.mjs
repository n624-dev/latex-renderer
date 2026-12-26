import { execFileSync } from "node:child_process";

export function queueSetupRecoveryActivation(kind, run = execFileSync, source) {
  const command = {
    authentication: ["configure-authentication.mjs", "--recover-activation"],
    ingress: ["server-setup-recovery.mjs", "--finish-ingress-activation"],
  }[kind];
  if (!Array.isArray(command)) throw new Error("Invalid setup recovery target");
  if (
    !/^\/opt\/latex-renderer\/releases\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(
      source,
    )
  )
    throw new Error("Expected the selected release for setup recovery");
  // The guard is a Requires/After dependency of consumers. A blocking start
  // here would wait for the guard that is still running this very command.
  const guarded = globalThis[Symbol.for("latex-renderer.runRecovery")];
  if (guarded) return guarded.queueFinish(source);
  run(
    "/usr/bin/systemd-run",
    [
      "--unit=latex-renderer-authentication-recovery-finish",
      "--no-block",
      "--collect",
      "--property=After=latex-renderer-authentication-recovery.service",
      "--property=Requires=latex-renderer-authentication-recovery.service",
      "--setenv=NODE_USE_SYSTEM_CA=1",
      `--setenv=LATEX_RENDERER_RECOVERY_RELEASE=${source}`,
      "/usr/local/bin/node",
      `${source}/deploy/scripts/${command[0]}`,
      command[1],
    ],
    { timeout: 10_000, stdio: "ignore" },
  );
}
