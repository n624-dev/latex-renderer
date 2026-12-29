import {
  environmentIngressGeneration,
  ingressGeneration,
} from "../packages/server-setup-core/src/ingress-generation.mjs";
import {
  observeInstallation,
  statusArguments,
} from "../deploy/scripts/ingress-status-host.mjs";
import { ingressStatusRelay } from "../deploy/scripts/privileged-process-output.mjs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { produceIngressStatus } from "../deploy/scripts/ingress-status.mjs";
import { ServerInstallStore } from "../deploy/scripts/server-install-store.mjs";
import { disableIngressRecord } from "../packages/server-setup-core/src/ingress-management.mjs";
import {
  isHttpsManagement,
  unavailableHttps,
} from "../packages/server-setup-core/src/https-management.mjs";
import { readHttpsManagement } from "../apps/admin-api/src/services/https-management.js";
import {
  custom,
  lan,
  online,
  snapshot,
  fragment,
} from "./fixtures/online-ingress.js";

const generation = ingressGeneration(custom);
const changed = "b".repeat(64);
const managed = {
  policy: "managed",
  eligibility: "host-unproven",
  recovery: "none",
};
const now = 1_800_000_000_000;
const current = () => Promise.resolve(generation);
const pending = vi.fn<ServerInstallStore["pendingTransaction"]>();
function envelope(nonce: string) {
  return { version: 1, nonce, generation, checkedAt: now, status: managed };
}

beforeEach(() => {
  vi.useFakeTimers({ now });
  vi.spyOn(
    ServerInstallStore.prototype,
    "pendingTransaction",
  ).mockImplementation(pending.mockReset().mockResolvedValue("none"));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function fixture(reason: string, ingress: typeof custom | typeof lan = custom) {
  const generation = ingressGeneration(ingress);
  const current = () => Promise.resolve(generation);
  const { io, files, properties, slots } = online(ingress);
  properties.ControlPID = 0;
  properties.InvocationID = Array<number>(16).fill(1);
  const host = {
    ...io,
    manualOverride: false,
    generation: vi.fn(current),
    qualification: vi.fn((nonce: string) => ({
      nonce,
      generation,
      checkedAt: now,
      reason,
    })),
  };
  const read = (nonce: string) => produceIngressStatus(host, nonce);
  return {
    host,
    files,
    properties,
    slots,
    source: { generation: current, read },
  };
}

it.each([custom, lan])(
  "uses protected $tlsProvider installation evidence and exports only the refusal",
  async (ingress) => {
    for (const eligibility of [
      "host-unproven",
      "unsupported-sandbox",
      "runtime-unconfirmed",
    ]) {
      const { source } = fixture(eligibility, ingress);
      const nonce = "c".repeat(32);
      const status = { ...managed, eligibility };
      expect(await source.read(nonce)).toBe(
        JSON.stringify({
          ...envelope(nonce),
          generation: ingressGeneration(ingress),
          status,
        }),
      );
      expect(await readHttpsManagement(source)).toEqual(status);
    }
  },
);

it("distinguishes missing consent, opt-out and drift without mistaking independent proxies for setup", async () => {
  const { record, config } = snapshot(custom);
  const missing = fixture("management-unconfirmed");
  missing.files.set(record.path, null);
  expect(await readHttpsManagement(missing.source)).toEqual({
    policy: "confirmation-required",
    eligibility: "management-unconfirmed",
    recovery: "none",
  });
  missing.files.set(config.path, null);
  expect(await readHttpsManagement(missing.source)).toEqual(unavailableHttps);
  const disabled = fixture("disabled");
  disabled.files.set(
    record.path,
    disableIngressRecord(record.contents, changed),
  );
  expect(await readHttpsManagement(disabled.source)).toEqual({
    policy: "disabled",
    eligibility: "disabled",
    recovery: "none",
  });
  const drift = fixture("configuration-changed");
  drift.files.set(config.path, "# operator change\n");
  expect(await readHttpsManagement(drift.source)).toEqual({
    policy: "unmanaged",
    eligibility: "configuration-changed",
    recovery: "none",
  });
  drift.files.set(record.path, snapshot(lan).record.contents);
  expect(await readHttpsManagement(drift.source)).toEqual(unavailableHttps);
  drift.files.set(record.path, "private record");
  expect(await readHttpsManagement(drift.source)).toEqual(unavailableHttps);
});

it.each([
  "disabled",
  "management-unconfirmed",
  "configuration-changed",
  "eligible",
  "verified",
  "no-dedicated-config",
  "unsafe-files",
  "",
])("rejects a conflicting or unsupported refusal %s", async (reason) => {
  expect(await readHttpsManagement(fixture(reason).source)).toEqual(
    unavailableHttps,
  );
});

it.each([
  "override",
  "unit",
  "invocation",
  "missing",
  "stale",
  "future",
  "replay",
  "generation",
  "qualification",
  "journal",
  "file",
  "error",
])("discards the entire sample on %s", async (fault) => {
  const { host, source, properties, files } = fixture("host-unproven");
  if (fault === "override") host.manualOverride = true;
  if (fault === "unit") properties.DropInPaths = ["/private/file"];
  if (fault === "generation")
    host.generation
      .mockResolvedValueOnce(generation)
      .mockResolvedValueOnce(changed);
  if (fault === "journal")
    pending
      .mockResolvedValueOnce("none")
      .mockResolvedValueOnce("reload-pending");
  host.qualification.mockImplementation((nonce) => {
    if (fault === "invocation")
      properties.InvocationID = Array<number>(16).fill(2);
    if (fault === "file") files.set(snapshot(custom).record.path, null);
    if (fault === "error") throw new Error("/private/key");
    return {
      nonce: fault === "replay" ? "old" : nonce,
      generation: fault === "qualification" ? changed : generation,
      checkedAt: now + (fault === "stale" ? -1 : fault === "future" ? 1 : 0),
      reason: fault === "missing" ? "" : "host-unproven",
    };
  });
  expect(await source.read("c".repeat(32))).toBeNull();
});

it.each(["setup-pending", "reload-pending"] as const)(
  "withholds policy and qualification during %s",
  async (recovery) => {
    pending.mockResolvedValue(recovery);
    const { host, source, slots } = fixture("host-unproven");
    expect(await readHttpsManagement(source)).toEqual({
      ...unavailableHttps,
      recovery,
    });
    expect(slots).toEqual([]);
    expect(host.qualification).not.toHaveBeenCalled();
  },
);

it("rejects stale, future, replayed, oversized, extended, malformed and cross-generation reports", async () => {
  expect(await readHttpsManagement()).toEqual(unavailableHttps);
  let old = "";
  const source = {
    generation: current,
    read(nonce: string) {
      old = JSON.stringify(envelope(nonce));
      return Promise.resolve(old);
    },
  };
  expect(await readHttpsManagement(source)).toEqual(managed);
  for (const alter of [
    () => old,
    () => null,
    () => "x".repeat(513),
    () => "{",
    (v: ReturnType<typeof envelope>) =>
      JSON.stringify(v).replace('{"version"', '{"version":2,"version"'),
    ...[
      { version: 2 },
      { checkedAt: now - 1 },
      { checkedAt: now + 1 },
      { checkedAt: "today" },
      { generation: changed },
      { extra: "/private/key" },
      { status: { ...managed, eligibility: "eligible" } },
      { status: { ...managed, recovery: "setup-pending" } },
      { status: { ...managed, path: "/private/file" } },
    ].map(
      (fields) => (v: ReturnType<typeof envelope>) =>
        JSON.stringify({ ...v, ...fields }),
    ),
  ]) {
    const read = (nonce: string) => Promise.resolve(alter(envelope(nonce)));
    expect(await readHttpsManagement({ generation: current, read })).toEqual(
      unavailableHttps,
    );
  }
  const drift = vi
    .fn(current)
    .mockResolvedValueOnce(generation)
    .mockResolvedValueOnce(changed);
  expect(await readHttpsManagement({ ...source, generation: drift })).toEqual(
    unavailableHttps,
  );
  expect(
    await readHttpsManagement({
      ...source,
      generation: () => Promise.reject(new Error("/private")),
    }),
  ).toEqual(unavailableHttps);
  expect(isHttpsManagement(Object.create(managed))).toBe(false);
});

it("aborts a hung transport and never serves the preceding observation", async () => {
  const { source } = fixture("host-unproven");
  expect(await readHttpsManagement(source)).toEqual(managed);
  const abort = vi.fn();
  const result = readHttpsManagement({
    generation: current,
    read(_nonce, signal) {
      signal.addEventListener("abort", abort);
      return new Promise<never>(() => {});
    },
  });
  await vi.advanceTimersByTimeAsync(1000);
  expect(await result).toEqual(unavailableHttps);
  expect(abort).toHaveBeenCalledOnce();
});

it.each([custom, lan])(
  "binds the packaged $tlsProvider observer to Admin's own generation",
  async (ingress) => {
    const { files, properties, env, io } = online(ingress);
    properties.ControlPID = 0;
    properties.InvocationID = Array<number>(16).fill(1);
    vi.spyOn(ServerInstallStore.prototype, "read").mockImplementation(
      io.read.bind(io),
    );
    const admin: Record<string, string> = Object.fromEntries(
      env
        .trim()
        .split("\n")
        .map(
          (line) =>
            [
              line.slice(0, line.indexOf("=")),
              line.slice(line.indexOf("=") + 1),
            ] as const,
        ),
    );
    const run = (file: string, args: string[]) =>
      io.run(file, statusArguments(file, args));
    const sample = {
      nonce: "d".repeat(32),
      checkedAt: now,
      reason: "host-unproven",
      recovery: "none",
      shippedUnit: files.get(fragment),
    };
    const source = () => {
      const relay = ingressStatusRelay(
        () => false,
        () => Promise.resolve(true),
        ({ nonce, verb }) => {
          expect(verb).toBe("ingress-status");
          return observeInstallation({ ...sample, nonce }, run);
        },
      );
      return {
        generation: () => Promise.resolve(environmentIngressGeneration(admin)),
        read: (nonce: string) =>
          relay({
            method: "GET",
            url: "/v1/ingress-status?nonce=" + nonce,
            headers: {},
          }),
      };
    };
    expect(await readHttpsManagement(source())).toEqual(managed);
    expect(
      await observeInstallation({ ...sample, shippedUnit: "wrong" }, run),
    ).toBeNull();
    expect(
      await observeInstallation({ ...sample, recovery: "reload-pending" }, run),
    ).toBeNull();
    admin.PUBLIC_ORIGIN = "https://different.example";
    expect(await readHttpsManagement(source())).toEqual(unavailableHttps);
    admin.DEPLOYMENT_MODE = "cloudflare";
    expect(await readHttpsManagement(source())).toEqual(unavailableHttps);
    for (const [file, ...args] of [
      ["/usr/bin/systemctl", "reload", "latex-renderer-ingress.service"],
      ["/usr/bin/getent", "passwd", "root"],
      ["/usr/bin/busctl", "call"],
      ["/usr/bin/id", "-u", "latex-renderer"],
      ["/usr/bin/flock", "--exclusive", "3"],
    ])
      expect(() => statusArguments(file, args)).toThrow();
  },
);
