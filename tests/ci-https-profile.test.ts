import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import {
  checkCallerFiles,
  checkControllerSandbox,
  checkServingCaller,
  observeRefusal,
} from "../deploy/ci/test-hosts/https-profile.mjs";
import { stageLegacyUnitPolicy } from "../deploy/scripts/host-mutation-policy.mjs";

const unit = "latex-renderer-update-manager.service";
const fragment = "/etc/systemd/system/" + unit;
const helper = "/usr/local/libexec/latex-renderer-update-helper";
const guard = "/usr/local/libexec/privileged-runtime.py";
const serial = "/opt/latex-renderer/update-staging/update-helper.lock";
const invocation = "d".repeat(32);

it("requires the installed classic controller with only the reviewed guest overrides", () => {
  const properties = {
    MainPID: "49",
    ControlPID: "0",
    InvocationID: invocation,
    LoadState: "loaded",
    ActiveState: "active",
    SubState: "running",
    FragmentPath: fragment,
    NeedDaemonReload: "no",
    Transient: "no",
    User: "latex-renderer-update",
    Group: "latex-renderer",
    ProtectSystem: "strict",
    NoNewPrivileges: "no",
    ReadWritePaths:
      "/var/lib/latex-renderer/update-manager /run/latex-renderer /opt/latex-renderer/generation-locks",
    DropInPaths:
      fragment +
      ".d/30-host-mutation.conf " +
      fragment +
      ".d/90-ci-system-ca.conf " +
      fragment +
      ".d/zz-host-policy.conf",
    BindPaths: "",
    BindReadOnlyPaths: "",
  };
  function inspect(change: Partial<typeof properties>) {
    const values: Record<string, string> = { ...properties, ...change };
    return checkControllerSandbox(
      (key: string) => values[key] ?? "missing",
      "49",
    );
  }
  expect(inspect({})).toBe(invocation);
  for (const change of [
    { MainPID: "50" },
    { ControlPID: "50" },
    { InvocationID: "0".repeat(32) },
    { User: "root" },
    { Group: "root" },
    { ProtectSystem: "full" },
    { NoNewPrivileges: "yes" },
    { NeedDaemonReload: "yes" },
    { Transient: "yes" },
    {
      DropInPaths: properties.DropInPaths + " /run/zzz-ci-release-fixture.conf",
    },
    { BindReadOnlyPaths: "/fixture/helper:" + helper },
    { ReadWritePaths: properties.ReadWritePaths + " /run" },
    {
      ReadWritePaths: properties.ReadWritePaths.replace(
        "/run/latex-renderer",
        "/etc/latex-renderer",
      ),
    },
  ])
    expect(() => inspect(change)).toThrow();
});

it("binds the launcher, guard, policy, unit and both lock files to the controller view", async () => {
  const source = (path: string) => readFileSync("deploy/" + path, "utf8");
  const files = new Map([
    [fragment, source("systemd/" + unit)],
    [
      fragment + ".d/90-ci-system-ca.conf",
      "[Service]\nEnvironment=NODE_USE_SYSTEM_CA=1\n",
    ],
    [helper, source("scripts/update-manager-helper-launcher.sh")],
    [guard, source("scripts/privileged-runtime.py")],
    [
      "/usr/local/libexec/latex-renderer-updater-slot-entry.mjs",
      source("scripts/updater-slot-entry.mjs"),
    ],
    [
      "/etc/sudoers.d/latex-renderer-update",
      source("sudoers.d/latex-renderer-update"),
    ],
    ["/run/latex-renderer-mutation/mutation.lock", ""],
    [serial, ""],
  ]);
  await stageLegacyUnitPolicy((name: string, bytes: string) => {
    if (name.startsWith(unit + ".d/"))
      files.set("/etc/systemd/system/" + name, bytes);
  });
  const paths = [...files.keys()];
  function check(changed?: string, substitute = false) {
    const store = {
      read({ path }: { path: string }) {
        const bytes = files.get(path);
        if (changed !== path || substitute) return bytes;
        return path === helper
          ? bytes?.replace(guard, "/fixture/installed.py")
          : null;
      },
    };
    const proc = {
      lstatSync(path: string) {
        const name = path.replace(/^\/proc\/49\/root/, "");
        const ino =
          substitute && name === changed && path !== name
            ? 100
            : paths.indexOf(name) + 1;
        return {
          dev: 1n,
          ino: BigInt(ino),
          ctimeNs: 1n,
          nlink: 1n,
          isFile: () => true,
        };
      },
    };
    return checkCallerFiles(process.cwd(), store, proc, "49", 801);
  }
  await expect(check()).resolves.toHaveLength(paths.length);
  for (const path of paths) await expect(check(path)).rejects.toThrow();
  await expect(check(helper, true)).rejects.toThrow();
  await expect(check(guard, true)).rejects.toThrow();
});

afterEach(() => {
  vi.useRealTimers();
});

it("accepts only one fresh, generation-bound refusal and no switch across the GET", async () => {
  const now = 1800000000000;
  vi.useFakeTimers({ now });
  const before = {
    pid: "49",
    invocation,
    generation: "a".repeat(64),
    files: ["1:2:3"],
  };
  const status = {
    policy: "managed",
    eligibility: "host-unproven",
    recovery: "none",
  };
  function sample(change = {}, after = before, elapsed = 0) {
    const capture = vi
      .fn()
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(after);
    const call = vi.fn((path: string) => {
      expect(path).toMatch(/^\/v1\/ingress-status\?nonce=[a-f0-9]{32}$/);
      vi.advanceTimersByTime(elapsed);
      return {
        version: 1,
        nonce: path.split("=")[1],
        checkedAt: now,
        generation: before.generation,
        status,
        ...change,
      };
    });
    return { call, capture, result: observeRefusal(capture, call) };
  }
  const observation = sample();
  await expect(observation.result).resolves.toEqual({
    prerequisitesOnly: true,
    refusal: "host-unproven",
    published: false,
    qualified: false,
  });
  expect(observation.call).toHaveBeenCalledTimes(1);
  expect(observation.call.mock.calls[0]).toHaveLength(1);
  expect(observation.capture).toHaveBeenCalledTimes(2);
  for (const change of [
    { nonce: "stale" },
    { checkedAt: now - 1 },
    { checkedAt: now + 1 },
    { generation: "b".repeat(64) },
    { qualified: true },
    { status: { ...status, recovery: "reload-pending" } },
    ...["runtime-unconfirmed", "unsupported-sandbox", "verified", null].map(
      (eligibility) => ({ status: { ...status, eligibility } }),
    ),
  ])
    await expect(sample(change).result).rejects.toThrow();
  for (const change of [
    { pid: "50" },
    { invocation: "e".repeat(32) },
    { files: ["1:2:4"] },
  ])
    await expect(sample({}, { ...before, ...change }).result).rejects.toThrow();
  await expect(sample({}, before, 1001).result).rejects.toThrow();
});

it("refuses a checkout before opening the controller socket", async () => {
  await expect(checkServingCaller({}, {})).rejects.toThrow(
    "Disposable HTTPS caller unverified",
  );
});
