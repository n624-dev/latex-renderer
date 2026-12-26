import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { execute, secret, gateway } = vi.hoisted(() => ({
  gateway: { pending: false },
  execute:
    vi.fn<
      (cmd: string, args: string[], options: { timeout: number }) => string
    >(),
  secret: ["private-test-secret", 123456].join("-"),
}));
vi.mock("node:child_process", () => ({ execFileSync: execute }));
vi.mock("node:fs", () => ({
  lstatSync: () => ({ isFile: () => true, size: 30, nlink: 1 }),
  readdirSync: (path: string) =>
    path === "/proc"
      ? ["234", "235"]
      : path.endsWith("/fd")
        ? ["4"]
        : ["token"],
  readlinkSync: () => "/run/latex-renderer-mutation/mutation.lock",
  readFileSync: (path: string) =>
    path === "/proc/234/fdinfo/4"
      ? "lock:\t1: FLOCK  ADVISORY  WRITE 999 00:01:42 0 EOF"
      : path.endsWith("/comm")
        ? "node"
        : path.endsWith("/token")
          ? secret
          : '{"runId":"123"}',
}));
vi.mock("node:fs/promises", () => ({
  lstat: () => ({ uid: 0, mode: 0o600, isFile: () => true }),
  readFile: (path: string) => {
    if (path.endsWith("operation.json"))
      return gateway.pending
        ? Promise.resolve('{"pointId":"rp-1234567890123-0123456789ab"}')
        : Promise.reject(
            Object.assign(new Error("removed"), { code: "ENOENT" }),
          );
    if (path.endsWith("renderer.env"))
      return "PUBLIC_ORIGIN=https://localhost\nRENDERER_RUNTIME_MODE=compact";
    return path.endsWith("boot_id")
      ? "boot"
      : '{"runId":"123","bootId":"boot"}';
  },
  writeFile: vi.fn(),
}));
vi.mock("node:sqlite", () => ({
  DatabaseSync: function () {
    throw new Error("offline");
  },
}));
vi.mock("../deploy/scripts/http-services.mjs", () => ({
  httpServiceStatus: (unit: string) => {
    if (unit.endsWith("gateway.service")) return { operational: true };
    throw new Error("after reconcile");
  },
}));

vi.mock("../deploy/scripts/update-recovery-host.mjs", () => ({}));
vi.mock("../deploy/scripts/inherited-mutation-lock.mjs", () => ({}));

beforeEach(() => {
  vi.spyOn(process, "getuid").mockReturnValue(0);
  vi.stubEnv("GITHUB_ACTIONS", "true");
  vi.stubEnv("GITHUB_RUN_ID", "123");
  vi.stubEnv("RUNNER_ENVIRONMENT", "github-hosted");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  execute.mockReset();
});

it("allows a 61 second HTTP service reconciliation, including restoration", async () => {
  const { verifyHttpApplicationIdle } =
    await import("../deploy/ci/http-application-idle.mjs");
  vi.stubGlobal("fetch", () =>
    Promise.resolve({ status: 201, json: () => ({ client_id: "client" }) }),
  );
  execute.mockImplementation((_cmd, args, { timeout }) => {
    expect(args[1]).toBe("reconcile");
    if (timeout < 61_000) throw new Error("ETIMEDOUT");
    expect(timeout).toBe(16 * 60_000);
    return "";
  });
  await expect(verifyHttpApplicationIdle()).rejects.toThrow("after reconcile");
  expect(execute).toHaveBeenCalledTimes(2);
});

it("records timestamped maintenance and bounded lock evidence without secrets", async () => {
  const report = vi.spyOn(console, "log").mockImplementation(() => {});
  execute.mockImplementation((cmd: string, args: string[]) => {
    if (cmd.endsWith("journalctl"))
      return (
        "x".repeat(40_000) +
        "\n2026-12-24T04:00:00+0000 host node[234]: busy " +
        secret +
        " Bearer hidden github_pat_privatevalue\n"
      );
    if (args[0] === "list-timers") return "latex-renderer-cleanup.timer";
    return "";
  });
  await import("../deploy/ci/update-diagnostics.mjs");
  const journals = execute.mock.calls.filter(([cmd]) =>
    cmd.endsWith("journalctl"),
  );
  expect(journals.length).toBeGreaterThan(0);
  for (const [, args, options] of journals) {
    expect(args.join(" ")).toContain("--output=short-iso");
    expect(options.timeout).toBeGreaterThan(0);
  }
  const units = journals.flatMap(([, args]) => args);
  for (const name of [
    "update-recovery-gc",
    "cleanup",
    "image-refresh",
    "update-refresh",
    "engine-idle",
    "backup",
  ])
    for (const type of ["service", "timer"])
      expect(units).toContain(`latex-renderer-${name}.${type}`);
  expect(units).toContain("latex-renderer-image-manager.socket");
  expect(units).toContain("latex-renderer-internal-api.service");
  const log = report.mock.calls[0]?.[0] as string;
  expect(log).toContain("latex-renderer-cleanup.timer");
  expect(log).toContain("mutation.lock");
  expect(log).toContain('"pid":"234","command":"node"');
  expect(log).not.toContain('"pid":"235"');
  expect(log).toContain("2026-12-24T04:00:00+0000 host node[234]: busy");
  expect(log).not.toMatch(/private-test-secret|hidden|privatevalue|x{10}/);
  expect(log.length).toBeLessThan(128 * 1024);
});

it("drains the lock holder before gateway failure and again before acknowledgement", async () => {
  const { verifyGatewayFailureRecovery } =
    await import("../deploy/ci/gateway-failure-recovery.mjs");
  const { maintenancePause, withRestoration } =
    await import("../deploy/ci/host-maintenance.mjs");
  vi.spyOn(console, "log").mockImplementation(() => {});
  const timers = [
    "update-refresh",
    "image-refresh",
    "image-operation-watchdog",
    "image-log-cleanup",
  ].map((name) => "latex-renderer-" + name + ".timer");
  let running = true,
    locked = true;
  const maintenance = maintenancePause(
    (_cmd: string, [verb, ...args]: string[]) => {
      if (verb === "show") return "enabled";
      if (verb === "stop" || verb === "start") {
        expect(args).toEqual(timers);
        running = verb === "start";
      }
      if (verb === "list-units" && running) return timers.join("\n");
      if (verb === "list-jobs" && locked)
        return "42 latex-renderer-image-refresh.service start running";
      return "";
    },
    {
      wait: () => {
        locked = false;
        return Promise.resolve();
      },
    },
  );
  execute.mockImplementation((cmd, args) => {
    if (cmd.endsWith("systemctl")) return "active";
    if (locked || running)
      throw Object.assign(new Error("busy"), { status: 75 });
    if (args.includes("--fail")) {
      running = locked = gateway.pending = true;
      throw Object.assign(new Error("expected"), { status: 77 });
    }
    expect(args).toContain("acknowledge");
    gateway.pending = false;
    return "";
  });
  await withRestoration(
    () => verifyGatewayFailureRecovery(maintenance),
    maintenance.resume,
  );
  expect(running).toBe(true);
  expect(gateway.pending).toBe(false);
  expect(execute).toHaveBeenCalledTimes(3);
});

it.each(["write", "reconcile"])(
  "retains HTTP acceptance and restoration errors on failed %s",
  async (stage) => {
    const { verifyHttpApplicationIdle } =
      await import("../deploy/ci/http-application-idle.mjs");
    const { writeFile } = await import("node:fs/promises");
    vi.stubGlobal("fetch", () =>
      Promise.resolve({ status: 201, json: () => ({ client_id: "client" }) }),
    );
    const restore = new Error("restore failed");
    if (stage === "write")
      vi.mocked(writeFile)
        .mockResolvedValueOnce()
        .mockRejectedValueOnce(restore);
    else
      execute.mockReturnValueOnce("").mockImplementationOnce(() => {
        throw restore;
      });
    await expect(verifyHttpApplicationIdle()).rejects.toMatchObject({
      name: "AggregateError",
      errors: [new Error("after reconcile"), restore],
      cause: restore,
    });
    expect(execute).toHaveBeenCalledTimes(stage === "write" ? 1 : 2);
  },
);
