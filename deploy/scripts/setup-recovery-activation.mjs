import { execFileSync } from "node:child_process";

export function queueSetupRecoveryActivation(
  kind,
  run = execFileSync,
  source = "/opt/latex-renderer/current",
) {
  const command = {
    authentication: ["configure-authentication.mjs", "--recover-activation"],
    ingress: ["server-setup-recovery.mjs", "--finish-ingress-activation"],
  }[kind];
  if (!Array.isArray(command)) throw new Error("Invalid setup recovery target");
  // The guard is a Requires/After dependency of consumers. A blocking start
  // here would wait for the guard that is still running this very command.
  run(
    "/usr/bin/systemd-run",
    [
      "--unit=latex-renderer-authentication-recovery-finish",
      "--no-block",
      "--collect",
      "--property=After=latex-renderer-authentication-recovery.service",
      "--property=Requires=latex-renderer-authentication-recovery.service",
      "--setenv=NODE_USE_SYSTEM_CA=1",
      "/usr/local/bin/node",
      `${source}/deploy/scripts/${command[0]}`,
      command[1],
    ],
    { timeout: 10_000, stdio: "ignore" },
  );
}
