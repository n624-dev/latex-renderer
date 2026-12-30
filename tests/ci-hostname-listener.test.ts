import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startPair } from "../deploy/ci/test-hosts/hostname-fixture.mjs";
import {
  setupIngressUnit,
  setupRuntimeUnits,
} from "../deploy/scripts/server-setup-units.mjs";

const { show, write } = vi.hoisted(() => ({
  show: vi.fn<(command: string, args: string[]) => string>(),
  write: vi.fn(),
}));
vi.mock("node:child_process", async (load) => ({
  ...(await load<typeof import("node:child_process")>()),
  execFileSync: show,
}));
vi.mock("node:fs/promises", async (load) => ({
  ...(await load<typeof import("node:fs/promises")>()),
  lstat: () => ({ isFile: () => true, uid: 0, mode: 0o600 }),
  readFile: (path: string) =>
    path.endsWith("/boot_id") ? "boot\n" : '{"runId":"123","bootId":"boot"}',
  writeFile: write,
}));

const web = "latex-renderer-web.service";
const legacy = "latex-renderer-admin-web.service";
const owner = "user_" + "a".repeat(32);
const run = vi.fn();
const stage = vi.fn();

beforeEach(() => {
  vi.spyOn(process, "getuid").mockReturnValue(0);
  vi.stubEnv("GITHUB_RUN_ID", "123");
  vi.stubEnv("HOSTNAME_BRIDGE", "172.17.0.2 172.17.0.1");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it.each([
  [legacy, true],
  [legacy, false],
  [web, true],
  [web, false],
] as const)(
  "restarts only the installed Web role %s (running %s)",
  async (service, running) => {
    const socket = service.replace(".service", ".socket");
    show.mockImplementation((command, args) => {
      expect(command).toBe("/usr/bin/systemctl");
      expect(args[0]).toBe("show");
      const unit = args.at(-1);
      const active = unit === socket || (unit === service && running);
      return [
        "LoadState=loaded",
        "ActiveState=" + (active ? "active" : "inactive"),
        "UnitFileState=" + (unit === socket ? "enabled" : "disabled"),
        "SubState=" + (active ? (running ? "running" : "listening") : "dead"),
      ].join("\n");
    });
    await startPair(owner, run, stage);
    expect(run).toHaveBeenCalledExactlyOnceWith(
      "/usr/bin/systemctl",
      "restart",
      ...setupRuntimeUnits.map((unit) => (unit === web ? service : unit)),
      setupIngressUnit,
    );
    expect(write).toHaveBeenCalledExactlyOnceWith(
      "/run/hostname-acceptance.json",
      expect.stringContaining(owner),
      { flag: "wx", mode: 0o600 },
    );
    expect(run).toHaveBeenCalledBefore(write);
    expect(stage).toHaveBeenLastCalledWith("hostname-marker");
  },
);

it("rejects a malformed owner before looking up or restarting units", async () => {
  await expect(startPair("invalid", run, stage)).rejects.toThrow();
  expect(show).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it("stops before publishing the marker on selection or restart failure", async () => {
  const failure = new Error("private diagnostic");
  show.mockImplementationOnce(() => {
    throw failure;
  });
  await expect(startPair(owner, run, stage)).rejects.toBe(failure);
  expect(run).not.toHaveBeenCalled();
  expect(stage.mock.calls).toEqual([["hostname-web-selection"]]);
  stage.mockClear();
  show.mockReturnValue("LoadState=loaded\nActiveState=active");
  run.mockImplementationOnce(() => {
    throw failure;
  });
  await expect(startPair(owner, run, stage)).rejects.toBe(failure);
  expect(stage.mock.calls).toEqual([
    ["hostname-web-selection"],
    ["hostname-restart"],
  ]);
  expect(write).not.toHaveBeenCalled();
});
