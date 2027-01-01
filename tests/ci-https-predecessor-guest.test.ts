import { X509Certificate } from "node:crypto";
import { endianness } from "node:os";
import { expect, it, vi } from "vitest";
import {
  fixtureTransport,
  gatewayListener,
  ingressFiles,
  prepareServingPredecessor,
  requirePredecessorGuest,
  requireRecoveryPoint,
  seedOldIngress,
  verifyOldRoutes,
} from "../deploy/ci/test-hosts/https-predecessor-guest.mjs";
import { installationStore } from "../deploy/scripts/server-install-files.mjs";
import { disableIngressRecord } from "../packages/server-setup-core/src/ingress-management.mjs";
import {
  account,
  installationTransport,
} from "./fixtures/installation-destination.js";
import { custom, snapshot } from "./fixtures/online-ingress.js";
import { certificate } from "./fixtures/return-destination.js";
import { old, previous } from "./fixtures/ingress-reload-host.js";

const target = {
  sourceRef: "refs/heads/test/v1.13-hosts",
  commit: "b".repeat(40),
};
const env = {
  GITHUB_ACTIONS: "true",
  RUNNER_ENVIRONMENT: "github-hosted",
  GITHUB_RUN_ID: "10",
  GITHUB_RUN_ATTEMPT: "2",
  GITHUB_SHA: target.commit,
  GITHUB_WORKFLOW_REF:
    "n624-dev/latex-renderer/.github/workflows/server-update-validation.yml@" +
    target.sourceRef,
  CI_UPDATE_BASELINE: "transition",
  TRANSITION_BASELINE: "earliest",
  TRANSITION_PHASE: "apply",
  TRANSITION_MODE: "classic",
  INGRESS_REHEARSAL: "true",
  HOSTNAME_ACCEPTANCE: "false",
  HOST_LABEL: "debian",
  HTTPS_PREDECESSOR_GUEST: "true",
  HTTPS_PREDECESSOR_ID: "42",
  HTTPS_BUILDS_DIGEST: "sha256:" + "a".repeat(64),
};
it.each(["amd64", "arm64"])(
  "requires a separate native %s apply guest",
  (arch) => {
    const branch = { ...env, CI_ARCHITECTURE: arch };
    requirePredecessorGuest(branch, target, arch, arch);
    for (const change of [
      { HTTPS_PREDECESSOR_GUEST: undefined },
      { HOST_LABEL: "ubuntu" },
      { CI_ARCHITECTURE: "other" },
      { HTTPS_BUILDS_DIGEST: "" },
      { HTTPS_PREDECESSOR_ID: "0" },
      { GITHUB_SHA: "a".repeat(40) },
      { HOSTNAME_ACCEPTANCE: "true" },
      { TRANSITION_PHASE: "pause" },
      { TRANSITION_MODE: "compact" },
      { INGRESS_REHEARSAL: "false" },
      { GITHUB_WORKFLOW_REF: "release" },
    ])
      expect(() =>
        requirePredecessorGuest({ ...branch, ...change }, target, arch, arch),
      ).toThrow();
    expect(() =>
      requirePredecessorGuest(branch, target, arch, "other"),
    ).toThrow();
  },
);
it("rejects this checkout before invoking an installer", async () => {
  const install = vi.fn();
  await expect(prepareServingPredecessor({ target }, install)).rejects.toThrow(
    "Disposable HTTPS predecessor preparation failed",
  );
  expect(install).not.toHaveBeenCalled();
});

it("requires the latest checked ciphertext to cover A's schema and storage", () => {
  const a = { version: "older", commit: "a".repeat(40) };
  const retained = {
    id: "rp-1000000000000-123456789abc",
    sha256: "c".repeat(64),
  };
  const point = {
    id: retained.id,
    archive: { sha256: retained.sha256 },
    release: a,
    storageIncluded: true,
    applicationSchemaVersion: 5,
  };
  requireRecoveryPoint([point], retained, a, 5);
  for (const change of [
    { id: "other" },
    { release: { ...a, commit: target.commit } },
    { release: { ...a, version: "newer" } },
    { applicationSchemaVersion: 4 },
    { storageIncluded: false },
    { archive: { sha256: "d".repeat(64) } },
  ])
    expect(() =>
      requireRecoveryPoint([{ ...point, ...change }, point], retained, a, 5),
    ).toThrow();
  expect(() => requireRecoveryPoint([], retained, a, 5)).toThrow();
});

const original = "original";
const files = {
  certificate,
  privateKey: "opaque test value",
  nginx: old,
  ingressManagement: previous,
  environment: "reviewed",
};
function store() {
  const values = new Map([["environment", original]]);
  const idle = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const write = vi.fn(
    async (
      { path }: { path: string },
      value: string,
      confirm: () => Promise<void>,
      _unlink: undefined,
      options: { exclusive: boolean },
    ) => {
      expect(options.exclusive).toBe(true);
      await confirm();
      values.set(path, value);
    },
  );
  const setup = {
    slot: (path: string) => ({ path }),
    read: ({ path }: { path: string }) =>
      Promise.resolve(values.get(path) ?? null),
    write,
  };
  return {
    values,
    idle,
    write,
    seed: () => seedOldIngress(setup, idle, original, files),
  };
}
it.each([
  "nginx",
  "ingressManagement",
  "privateKey",
  "certificate",
  "environment",
  "lanConfig",
  "lanInvitation",
  "environment.server-setup-tmp",
  "nginx.server-setup-tmp",
])("preserves existing %s without any writes", async (name) => {
  const f = store();
  f.values.set(name, "operator");
  await expect(f.seed()).rejects.toThrow();
  expect(f.write).not.toHaveBeenCalled();
  expect(f.values.get(name)).toBe("operator");
});
it("stops on pending recovery or edits at the rename boundary and never adopts partial setup", async () => {
  const f = store();
  f.idle.mockRejectedValueOnce(new Error("pending recovery"));
  await expect(f.seed()).rejects.toThrow("pending recovery");
  expect(f.write).not.toHaveBeenCalled();
  f.idle.mockImplementation(() => {
    if (f.values.has("certificate"))
      f.values.set("ingressManagement", "operator");
    return Promise.resolve();
  });
  await expect(f.seed()).rejects.toThrow();
  await expect(f.seed()).rejects.toThrow();
  expect(f.values.get("ingressManagement")).toBe("operator");
  expect(f.values.get("environment")).toBe(original);
  expect(f.write).toHaveBeenCalledTimes(1);
});
it("writes the old pair before changing the environment and detects later opt-out", async () => {
  const f = store();
  const confirm = await f.seed();
  expect(f.write.mock.calls.map(([slot]) => slot.path)).toEqual(
    Object.keys(files),
  );
  expect(Object.fromEntries(f.values)).toEqual(files);
  const disabled = disableIngressRecord(previous, "d".repeat(64));
  f.values.set("ingressManagement", disabled);
  await expect(confirm()).rejects.toThrow();
  expect(f.values.get("ingressManagement")).toBe(disabled);
});

it.each([true, false])(
  "pins the gateway listener and process with socket activation %s",
  async (activated) => {
    const address = endianness() === "LE" ? "0100007F" : "7F000001";
    const owner = activated ? 0 : account.uid;
    const row = `0: ${address}:0C21 remote 0A queue timer retry ${owner} 0 888\n`;
    const gateway = "latex-renderer-standalone-gateway.service";
    const tcp = activated
      ? "https-gateway-activation-tcp"
      : "https-gateway-tcp";
    const stages: string[] = [];
    const check = (
      first: string,
      second = first,
      descriptor = "888",
      fault = "",
    ) => {
      stages.length = 0;
      const tables = activated ? [first, first, second] : [first, second];
      const proc = {
        lstatSync(path: string) {
          expect(path).toBe("/proc/123");
          return { uid: fault === "user" ? 0 : account.uid };
        },
        openSync: (path: string) => {
          expect(path).toBe("/proc/net/tcp");
          if (fault === "proc") throw new Error("unavailable");
          return 1;
        },
        closeSync: vi.fn(),
        readSync(_fd: number, buffer: Buffer, offset: number) {
          if (offset) return 0;
          const table = tables.shift();
          if (table === undefined) throw new Error("Unexpected socket scan");
          return buffer.write("header\n" + table);
        },
        readdirSync: (path: string) => {
          if (activated && path === "/proc/1/fd") return ["9"];
          expect(path).toBe("/proc/123/fd");
          return ["5"];
        },
        readlinkSync: (path: string) => {
          if (activated && path === "/proc/1/fd/9")
            return fault === "systemd" ? "socket:[777]" : "socket:[888]";
          expect(path).toBe("/proc/123/fd/5");
          return "socket:[" + descriptor + "]";
        },
      };
      const socket: Record<string, string> = {
        LoadState: "loaded",
        ActiveState: activated !== (fault === "state") ? "active" : "inactive",
        SubState: "running",
        Triggers: fault === "trigger" ? "wrong.service" : gateway,
      };
      return gatewayListener(
        proc,
        account.uid,
        "123",
        (name: string) => stages.push(name),
        activated,
        (unit: string, key: string) => {
          if (unit === gateway && key === "MainPID")
            return fault === "pid" ? "456" : "123";
          expect(unit).toBe("latex-renderer-standalone-gateway.socket");
          return socket[key];
        },
      );
    };
    await expect(check(row)).resolves.toBe("888");
    expect(stages).toEqual([
      "https-gateway-owner",
      "https-gateway-unit",
      "https-gateway-proc",
      tcp,
      ...(activated ? ["https-gateway-systemd-fd"] : []),
      "https-gateway-fd",
    ]);
    for (const invalid of [
      "",
      row + row,
      row.replace(
        "retry " + String(owner),
        activated ? "retry 900" : "retry 0",
      ),
      row.replace("0C21", "0C22"),
    ]) {
      await expect(check(invalid)).rejects.toThrow();
      expect(stages.at(-1)).toBe(tcp);
    }
    for (const [fault, step] of [
      ["user", "owner"],
      ["state", "unit"],
      ["proc", "proc"],
      ["pid", "fd"],
      ["trigger", "unit"],
      ["systemd", "systemd-fd"],
    ] as const) {
      if (!activated && (fault === "trigger" || fault === "systemd")) continue;
      await expect(check(row, row, "888", fault)).rejects.toThrow();
      expect(stages.at(-1)).toBe("https-gateway-" + step);
    }
    await expect(check(row, row, "777")).rejects.toThrow();
    expect(stages.at(-1)).toBe("https-gateway-fd");
    await expect(
      check(row, row.replace("888", "777"), "777"),
    ).rejects.toThrow();
    expect(stages.at(-1)).toBe("https-gateway-fd");
  },
);

function routes(fault = "") {
  const setup = installationStore(account.gid);
  const t = installationTransport(
    custom.publicOrigin,
    setup.slot("nginx").path,
    fault,
  );
  const installation = snapshot(custom);
  installation.config.contents = old;
  installation.record.contents = previous;
  const beforeStart = ingressFiles(t.io.proc, setup, "self");
  const confirm = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const verify = () =>
    verifyOldRoutes(
      {
        setup,
        installation,
        account,
        identity: { pid: 123, invocation: "a".repeat(32) },
        certificate,
        confirm,
        beforeStart,
        fingerprint:
          fault === "leaf"
            ? "wrong"
            : new X509Certificate(certificate).fingerprint256,
      },
      t.io,
    );
  return { ...t, installation, verify, confirm };
}
it("rejects a caller-supplied socket even with the expected fixture leaf", () => {
  const leaf = new X509Certificate(certificate);
  const options = {
    createConnection: () => ({
      authorized: true,
      getPeerX509Certificate: () => leaf,
    }),
  };
  type Request = (input: typeof options) => void;
  const request = vi.fn<Request>();
  const transport = fixtureTransport(
    { request },
    certificate,
    leaf.fingerprint256,
  ) as { request: Request };
  expect(() => transport.request(options)).toThrow();
  expect(request).not.toHaveBeenCalled();
});

it("pins the same old worker and guest leaf on four fresh requests", async () => {
  const t = routes();
  const worker = await t.verify();
  expect(worker.generationSha256).toMatch(/^[0-9a-f]{64}$/);
  expect(t.io.tlsConnect).toHaveBeenCalledTimes(4);
  for (const socket of t.io.tlsConnect.mock.results) {
    expect(socket.type).toBe("return");
    if (socket.type === "return")
      expect(socket.value.getPeerX509Certificate).toHaveBeenCalledTimes(1);
  }
  expect(t.io.tlsConnect).toHaveBeenCalledWith(
    expect.objectContaining({
      ca: certificate,
      servername: "localhost",
      rejectUnauthorized: true,
    }),
  );
  t.state.workerStart = "9007199254740994";
  expect(() => worker.check()).toThrow();
});
it.each([
  "tls",
  "leaf",
  "peer",
  "interface",
  "health",
  "fallback",
  "redirect",
  "denial",
  "descriptor",
])("rejects %s failure without returning a worker", async (fault) => {
  const t = routes(fault);
  await expect(t.verify()).rejects.toThrow();
  for (const socket of t.sockets) expect(socket.destroy).toHaveBeenCalled();
});
it("rejects unmanaged bytes before connecting and a worker or record change mid-probe", async () => {
  const swapped = routes();
  swapped.state.file.ctimeNs++;
  await expect(swapped.verify()).rejects.toThrow();
  expect(swapped.io.connect).not.toHaveBeenCalled();
  const t = routes();
  t.installation.config.contents += " ";
  await expect(t.verify()).rejects.toThrow();
  expect(t.io.connect).not.toHaveBeenCalled();
  for (const drift of ["worker", "record", "mount", "cgroup"]) {
    const f = routes();
    f.confirm.mockImplementation(() => {
      if (f.io.tlsConnect.mock.calls.length) {
        if (drift === "worker") f.state.workerStart = "9007199254740994";
        if (drift === "record") throw new Error("edited");
        if (drift === "mount") f.state.privateMount = true;
        if (drift === "cgroup") f.controls.directory++;
      }
      return Promise.resolve();
    });
    await expect(f.verify()).rejects.toThrow();
  }
});
