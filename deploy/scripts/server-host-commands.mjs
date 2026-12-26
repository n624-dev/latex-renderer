import { execFile } from "node:child_process";
import { URL } from "node:url";
import { promisify } from "node:util";
import { controlled } from "./server-setup-preflight.mjs";
import { withHostMutationLock } from "./mutation-lock.mjs";

const execute = promisify(execFile);
const unit = "latex-renderer-public-mcp-agent.service";
export const runtimeGuard = "/usr/local/libexec/privileged-runtime.py";

async function guardArguments(...args) {
  if (process.geteuid?.() !== 0) throw new Error("Root required");
  return ["-I", "-B", "-S", await controlled(runtimeGuard), ...args];
}

async function runHostCommand(file, args) {
  if (process.geteuid?.() !== 0) throw new Error("Root required");
  const operation = execute(file, args, {
    env: {
      PATH: "/usr/local/bin:/usr/bin:/bin",
      LANG: "C.UTF-8",
      NODE_USE_SYSTEM_CA: "1",
    },
    timeout: 120_000,
    maxBuffer: 1024 * 1024,
  });
  operation.child.stdin?.end();
  try {
    return (await operation).stdout;
  } catch {
    throw new Error("Host operation failed");
  }
}

async function privileged(...args) {
  return runHostCommand("/usr/bin/python3", await guardArguments(...args));
}

export async function runRecoveryPoint(args, run = runHostCommand) {
  return run(
    "/usr/bin/python3",
    await guardArguments("recovery-point", ...args),
  );
}

export function httpsOrigin(input) {
  const url = URL.parse(input);
  if (url?.protocol !== "https:" || url.origin !== input)
    throw new Error("Invalid relay origin");
  return url.origin;
}

function agentFlags(action, origin) {
  switch (action) {
    case "register":
    case "rotate":
      return [
        "--connect",
        httpsOrigin(origin),
        ...(action === "rotate" ? ["--rotate-agent-key"] : []),
      ];
    case "stop":
      return ["--stop"];
    case "retire":
      return ["--retire-key"];
    case "status":
      return ["--status"];
    default:
      throw new Error("Unknown agent action");
  }
}

// The CLI inherits stdio. Setup sessions capture the same operations privately.
export async function runAgentCommand(
  flags,
  { systemctl, agent, mutate = withHostMutationLock },
  usage = "Unknown agent action",
) {
  const [action, origin] = flags;
  if (flags.length === 1) {
    if (action === "--status")
      return systemctl(
        "show",
        unit,
        "--property=LoadState,ActiveState,UnitFileState",
      );
    if (action === "--stop" || action === "--retire-key")
      return mutate(async () => {
        if (action === "--retire-key") await agent(action);
        return systemctl("disable", "--now", unit);
      });
  }
  const rotate = flags.length === 3 && flags[2] === "--rotate-agent-key";
  if ((flags.length !== 2 && !rotate) || action !== "--connect" || !origin)
    throw new Error(usage);
  return mutate(() => agent(...flags));
}

export async function startAgent(restart = false, enabled = true) {
  // A stopped or retired agent must also start at boot again.
  if (restart && !enabled)
    await runHostCommand("/usr/bin/systemctl", ["enable", unit]);
  await runHostCommand(
    "/usr/bin/systemctl",
    restart ? ["restart", unit] : ["enable", "--now", unit],
  );
}

function agentState(output) {
  return Object.fromEntries(
    output
      .split("\n")
      .filter((line) =>
        /^(LoadState|ActiveState|UnitFileState)=[a-z-]+$/.test(line),
      )
      .map((line) => line.split("=")),
  );
}

// The terminal keeps the installed CLI's guarded release selection.
export async function setupAgent(action, origin) {
  const output = await privileged(
    "setup-server",
    "ai",
    ...agentFlags(action, origin),
  );
  if (action === "status") return agentState(output);
}

// A dashboard session binds key changes to the release it already verified.
export async function setupDashboardAgent(action, origin, release) {
  const output = await runAgentCommand(agentFlags(action, origin), {
    // setupAction holds the lock across registration checks and service restart.
    mutate: (change) => change(),
    systemctl: (...args) => runHostCommand("/usr/bin/systemctl", args),
    agent: (...args) => privileged("setup", "agent", release, ...args),
  });
  if (action === "status") return agentState(output);
}

export async function setupUpdateRecovery() {
  const { pending, points, bytes } = JSON.parse(
    await runRecoveryPoint(["status"]),
  );
  if (
    typeof pending !== "boolean" ||
    !Array.isArray(points) ||
    !Number.isSafeInteger(bytes)
  )
    throw new Error("Invalid recovery status");
  return {
    pending,
    bytes,
    points: points.map(({ id, createdAt, archive }) => {
      if (
        !/^rp-[0-9]{13}-[a-f0-9]{12}$/.test(id) ||
        !Number.isSafeInteger(createdAt) ||
        !Number.isSafeInteger(archive?.bytes)
      )
        throw new Error("Invalid recovery point");
      return { id, createdAt, archive: { bytes: archive.bytes } };
    }),
  };
}
