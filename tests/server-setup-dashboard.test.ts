import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  setupAction,
  setupPoints,
} from "../deploy/scripts/server-setup-dashboard.mjs";
import {
  runAgentCommand,
  setupAgent,
  setupUpdateRecovery,
} from "../deploy/scripts/server-host-commands.mjs";

const host = vi.hoisted(() => ({
  commands: [] as string[][],
  registered: true,
  failKeyChange: false,
  pending: true,
  restore: "",
  lock: vi.fn(),
  release: vi.fn(async () => {}),
  idle: vi.fn(),
}));
const origin = "https://relay.example";
const release = "/opt/latex-renderer/releases/v1.12.0-abcdefabcdef";
const point = "rp-1765455123000-123456abcdef";
const guard = ["-I", "-B", "-S", "/usr/local/libexec/privileged-runtime.py"];
const unit = "latex-renderer-public-mcp-agent.service";
const agent = [...guard, "setup", "agent", release];
const disable = ["disable", "--now", unit];
const enable = ["enable", "--now", unit];

vi.mock("../deploy/scripts/mutation-lock.mjs", async (original) => {
  const actual =
    await original<typeof import("../deploy/scripts/mutation-lock.mjs")>();
  return {
    ...actual,
    async withHostMutationLock(change: () => Promise<unknown>) {
      host.lock();
      const lock = await actual.guardHostMutation({ release: host.release });
      try {
        return await change();
      } finally {
        await lock.release();
      }
    },
  };
});
vi.mock("../deploy/scripts/server-setup-operations.mjs", () => ({
  requireSetupIdle: host.idle,
}));
vi.mock("../deploy/scripts/server-setup-initial-host.mjs", () => ({
  controlledServerSetupRelease: () => release,
}));
vi.mock("../deploy/scripts/update-recovery-host.mjs", () => ({
  pendingUpdatePoint: () => (host.pending ? { id: point } : null),
  maintenance: [],
  timers: [],
  writers: [],
}));
vi.mock("../deploy/scripts/server-setup-preflight.mjs", () => ({
  controlled: (path: string) => path,
}));
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  lstat: (path: string) =>
    (
      path.startsWith("/var/lib/latex-renderer-restore/")
        ? path === "/var/lib/latex-renderer-restore/" + host.restore
        : host.registered
    )
      ? Promise.resolve({ uid: 0, mode: 0o600, size: 100, isFile: () => true })
      : Promise.reject(Object.assign(new Error("Absent"), { code: "ENOENT" })),
  realpath: (path: string) => Promise.resolve(path),
  readFile: () =>
    Promise.resolve(
      "RENDERER_RELAY_GATEWAY_ORIGIN=" + origin + "\nKEY=private-value",
    ),
}));
vi.mock("node:child_process", async (original) => {
  const { promisify } = await import("node:util");
  const execFile = Object.assign(vi.fn(), {
    [promisify.custom]: (file: string, args: string[]) => {
      expect(file).toBe(
        args[0] === "-I" ? "/usr/bin/python3" : "/usr/bin/systemctl",
      );
      host.commands.push(args);
      const stdout = args.includes("recovery-point")
        ? JSON.stringify({
            pending: true,
            bytes: 12,
            points: [
              {
                id: point,
                createdAt: 42,
                archive: { bytes: 10, secret: "private-value" },
              },
            ],
          })
        : "LoadState=loaded\nActiveState=active\nUnitFileState=enabled\nSecret=private-value\n";
      const result =
        host.failKeyChange && args.includes("agent")
          ? Promise.reject(new Error("private-value"))
          : Promise.resolve({ stdout });
      return Object.assign(result, { child: { stdin: { end: vi.fn() } } });
    },
  });
  return {
    ...(await original<typeof import("node:child_process")>()),
    execFile,
  };
});

describe.skipIf(!process.geteuid)("guarded setup operations", () => {
  beforeEach(() => {
    if (process.geteuid) vi.spyOn(process, "geteuid").mockReturnValue(0);
    host.commands.length = 0;
    host.registered = true;
    host.failKeyChange = false;
    host.pending = true;
    host.restore = "";
    host.lock.mockClear();
    host.release.mockClear();
    host.idle.mockReset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const actions: [string, string[][]][] = [
    ["register", [[...agent, "--connect", origin], enable]],
    [
      "rotate",
      [
        [...agent, "--connect", origin, "--rotate-agent-key"],
        ["restart", unit],
      ],
    ],
    ["start", [enable]],
    ["stop", [disable]],
    ["retire", [[...agent, "--retire-key"], disable]],
  ];
  it.each(actions)(
    "checks the current registration before %s",
    async (action, expected) => {
      host.registered = action !== "register";
      await setupAction(action, origin);
      expect(host.lock).toHaveBeenCalledOnce();
      expect(host.release).toHaveBeenCalledOnce();
      expect(host.idle).toHaveBeenCalledOnce();
      expect(host.commands).toEqual([
        ["show", unit, "--property=LoadState,ActiveState,UnitFileState"],
        ...expected,
      ]);
    },
  );

  it.each(["pending.json", "resume.json"])(
    "blocks dashboard and terminal agent changes during %s but allows status",
    async (journal) => {
      host.restore = journal;
      const systemctl = vi.fn();
      const change = vi.fn();
      const command = (...flags: string[]) =>
        runAgentCommand(flags, { systemctl, agent: change });
      await command("--status");
      expect(systemctl).toHaveBeenCalledExactlyOnceWith(
        "show",
        unit,
        "--property=LoadState,ActiveState,UnitFileState",
      );
      expect(host.lock).not.toHaveBeenCalled();
      systemctl.mockClear();
      const busy = { code: "MUTATION_LOCK_BUSY" };
      for (const [action] of actions)
        await expect(setupAction(action, origin)).rejects.toMatchObject(busy);
      for (const flags of [
        ["--connect", origin],
        ["--connect", origin, "--rotate-agent-key"],
        ["--stop"],
        ["--retire-key"],
      ])
        await expect(command(...flags)).rejects.toMatchObject(busy);
      expect(host.commands).toEqual([]);
      expect(change).not.toHaveBeenCalled();
      expect(systemctl).not.toHaveBeenCalled();
      expect(host.release).toHaveBeenCalledTimes(actions.length + 4);
    },
  );

  it("holds one lock through key retirement and service disable", async () => {
    const change = vi.fn();
    const systemctl = vi.fn(() => {
      expect(change).toHaveBeenCalledWith("--retire-key");
      expect(host.release).not.toHaveBeenCalled();
    });
    await runAgentCommand(["--retire-key"], { systemctl, agent: change });
    expect(systemctl).toHaveBeenCalledWith(...disable);
    expect(host.lock).toHaveBeenCalledOnce();
    expect(host.release).toHaveBeenCalledOnce();
  });

  it("rejects untrusted input and requires root before invoking the guard", async () => {
    host.registered = false;
    await expect(
      setupAction("register", "https://name:private-value@relay.example"),
    ).rejects.toThrow(/^Invalid relay origin$/);
    expect(host.commands).toHaveLength(1);
    expect(host.commands[0]?.[0]).toBe("show");
    host.commands.length = 0;
    if (process.geteuid) vi.mocked(process.geteuid).mockReturnValue(1000);
    await expect(setupAction("register", origin)).rejects.toThrow("Root");
    await expect(setupPoints()).rejects.toThrow("Root");
    expect(host.commands).toEqual([]);
  });

  it("rejects stale approvals and stops after failed key retirement", async () => {
    await expect(setupAction("stop", "https://stale.example")).rejects.toThrow(
      "Registration changed",
    );
    host.failKeyChange = true;
    await expect(setupAction("retire", origin)).rejects.toThrow(
      /^Host operation failed$/,
    );
    expect(host.commands).not.toContainEqual(disable);
    host.commands.length = 0;
    host.idle.mockRejectedValueOnce(new Error("Busy"));
    await expect(setupAction("rotate", origin)).rejects.toThrow("Busy");
    expect(host.commands).toEqual([]);
  });

  it("keeps terminal registration separate from starting the unit and filters status", async () => {
    await setupAgent("register", origin);
    expect(await setupAgent("status")).toEqual({
      LoadState: "loaded",
      ActiveState: "active",
      UnitFileState: "enabled",
    });
    expect(host.commands).toEqual([
      [...guard, "setup-server", "ai", "--connect", origin],
      [...guard, "setup-server", "ai", "--status"],
    ]);
  });

  it("shares the validated recovery status and checks pending identity before acknowledgement", async () => {
    expect(await setupUpdateRecovery()).toEqual({
      pending: true,
      bytes: 12,
      points: [{ id: point, createdAt: 42, archive: { bytes: 10 } }],
    });
    expect(await setupPoints()).toEqual({
      pending: { id: point },
      bytes: 12,
      points: [{ id: point, createdAt: 42, bytes: 10 }],
    });
    await setupAction("acknowledge", point);
    host.pending = false;
    await expect(setupAction("acknowledge", point)).rejects.toThrow(
      "Point changed",
    );
    await expect(setupPoints()).rejects.toThrow("Recovery state changed");
    const status = [...guard, "recovery-point", "status"];
    expect(host.commands).toEqual([
      status,
      status,
      [...guard, "recovery-point", "acknowledge", point],
      status,
    ]);
  });
});
