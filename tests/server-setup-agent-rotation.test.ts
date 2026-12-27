import { expect, it, vi } from "vitest";
import { setupAction } from "../deploy/scripts/server-setup-dashboard.mjs";

const execute = vi.hoisted(() =>
  vi.fn<(file: string, args: string[]) => string>(),
);
vi.mock("../deploy/scripts/mutation-lock.mjs", async (original) => ({
  ...(await original<typeof import("../deploy/scripts/mutation-lock.mjs")>()),
  withHostMutationLock: (change: () => Promise<unknown>) => change(),
}));
vi.mock("node:child_process", async (original) => {
  const { promisify } = await import("node:util");
  return {
    ...(await original<typeof import("node:child_process")>()),
    execFile: Object.assign(vi.fn(), {
      [promisify.custom]: (file: string, args: string[]) =>
        Object.assign(Promise.resolve({ stdout: execute(file, args) }), {
          child: { stdin: { end: vi.fn() } },
        }),
    }),
  };
});
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  lstat: (path: string) =>
    Promise.resolve({
      uid: 0,
      isFile: () => true,
      isDirectory: () =>
        ["/usr", "/usr/local", "/usr/local/libexec"].includes(path),
      mode: 0o600,
      size: 64,
    }),
  realpath: (file: string) => Promise.resolve(file),
  readFile: () =>
    Promise.resolve("RENDERER_RELAY_GATEWAY_ORIGIN=https://relay.example\n"),
}));
vi.mock("../deploy/scripts/server-setup-operations.mjs", () => ({
  requireSetupIdle: () => Promise.resolve(),
}));
vi.mock("../deploy/scripts/server-setup-initial-host.mjs", () => ({
  controlledServerSetupRelease: () => Promise.resolve("/release"),
}));

it.skipIf(!process.geteuid).each(["stop", "retire"])(
  "enables the agent at boot and restarts it with the replacement key after %s",
  async (action) => {
    const origin = "https://relay.example";
    const unit = "latex-renderer-public-mcp-agent.service";
    const commands: string[][] = [];
    vi.spyOn(process, "geteuid").mockReturnValue(0);
    let enabled = true;
    execute.mockImplementation((file, args) => {
      if (file === "/usr/bin/python3") {
        commands.push(args.slice(args.indexOf("setup")));
        return "";
      }
      expect(file).toBe("/usr/bin/systemctl");
      expect(args).toContain(unit);
      if (args[0] === "show")
        return (
          "LoadState=loaded\n" +
          (enabled
            ? "ActiveState=active\nUnitFileState=enabled\n"
            : "ActiveState=inactive\nUnitFileState=disabled\n")
        );
      commands.push(args.filter((value) => value !== unit));
      if (args[0] === "disable") enabled = false;
      if (args[0] === "enable") enabled = true;
      return "";
    });
    await setupAction(action, origin);
    await setupAction("rotate", origin);
    expect(commands).toEqual([
      ...(action === "retire"
        ? [["setup", "agent", "/release", "--retire-key"]]
        : []),
      ["disable", "--now"],
      ["setup", "agent", "/release", "--connect", origin, "--rotate-agent-key"],
      ["enable"],
      ["restart"],
    ]);
  },
);
