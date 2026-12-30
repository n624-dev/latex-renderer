import { X509Certificate } from "node:crypto";
import { rootCertificates } from "node:tls";
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { verifyReturnDestination } from "../deploy/scripts/public-address-return-health.mjs";
import { installationDestinationObserver } from "../deploy/scripts/public-address-return-observer.mjs";
import {
  servingPeerFingerprint,
  verifyServingRoutes,
} from "../deploy/scripts/ingress-serving-routes.mjs";
import { remoteMcpChallenge } from "../deploy/scripts/check-remote-mcp.mjs";
import { standaloneTemplateVersion } from "../packages/server-setup-core/src/public-routing-nginx.mjs";
import { generateManagedIngressFiles } from "../packages/server-setup-core/src/ingress-management.mjs";
import { installation, pendingReturn } from "./fixtures/installation-return.js";
import {
  account,
  installationTransport,
} from "./fixtures/installation-destination.js";
import { custom } from "./fixtures/online-ingress.js";
import { certificate } from "./fixtures/return-destination.js";

const origin = "https://new.example.test:8443";
const review = { ...custom, publicOrigin: origin };

async function fixture(fault = "") {
  const base = installation();
  Object.assign(base.after, generateManagedIngressFiles(review), {
    certificate,
  });
  Object.assign(base.before, { certificate });
  const journal = {
    ...(await pendingReturn(base)),
    phase: "committed" as const,
  };
  const setup = {
    journal: vi.fn(() => Promise.resolve(journal)),
    snapshotFiles: vi.fn(() => Promise.resolve(journal.after)),
    slot: (name: string) => ({
      path: "/fixture/" + name,
      mode: 0o640,
      gid: 901,
      maximum: 65536,
    }),
  };
  const lock = vi.fn<() => Promise<void>>(() => Promise.resolve());
  const t = installationTransport(origin, setup.slot("nginx").path, fault);
  const observer = installationDestinationObserver(
    setup,
    lock,
    account,
    t.attest,
    t.io,
  );
  const scope = observer.open(journal);
  const verify = () =>
    verifyServingRoutes(
      review,
      standaloneTemplateVersion,
      scope.serving(origin),
    );
  const abort = new AbortController();
  const read = (path = "/auth/config", options: RequestInit = {}) =>
    scope.request(origin + path, {
      signal: abort.signal,
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
      ...options,
    });
  function closed() {
    for (const socket of t.sockets) expect(socket.destroy).toHaveBeenCalled();
    expect(t.io.proc.closeSync).toHaveBeenCalledTimes(
      t.opened.mock.calls.length,
    );
  }
  return {
    ...t,
    setup,
    journal,
    observer,
    scope,
    read,
    verify,
    abort,
    closed,
    lock,
  };
}

it.each([
  ["nginx", "routes-nginx"],
  ["management", "routes-management"],
  ["unit", "routes-unit"],
  ["lock", "routes-lock"],
  ["members", "routes-sample-members"],
  ["journal read", "routes-journal-read"],
  ["journal", "routes-journal-match"],
  ["snapshot read", "routes-snapshot-read"],
  ["snapshot", "routes-snapshot-match"],
  ["resample", "routes-stability"],
  ["pin", "routes-pin"],
  ["peer", "routes-health-socket"],
  ["tls", "routes-health-tls"],
  ["leaf-read", "routes-health-leaf-read"],
  ["leaf-match", "routes-health-leaf-match"],
  ["leaf-mismatch", "routes-health-leaf-match"],
  ["peer-expectation", "routes-health-peer-match"],
  ["peer-socket", "routes-health-peer-read"],
  ["send", "routes-health-send"],
  ["end-error", "routes-health-end-error"],
  ["call-error", "routes-health-call-error"],
  ["upgrade", "routes-health-upgrade"],
  ["body-error", "routes-health-body-error"],
  ["body-aborted", "routes-health-body-aborted"],
  ["oversized route", "routes-health-oversize"],
  ["incomplete", "routes-health-incomplete"],
  ["trailers", "routes-health-trailers"],
  ["health", "routes-health-response"],
  ["stale", "routes-gateway-response"],
  ["missing HSTS", "routes-host-response"],
  ["missing echo", "routes-template"],
  ["denial", "routes-relay-response"],
])(
  "identifies %s without accepting or disclosing rejected route evidence",
  async (fault, expected) => {
    const f = await fixture(fault);
    if (fault === "nginx") f.journal.after.nginx += "private";
    if (fault === "management") f.journal.after.ingressManagement += "private";
    if (fault === "unit") f.journal.units = [];
    if (fault === "lock") f.lock.mockRejectedValueOnce(new Error("private"));
    if (fault === "members") f.controls.members += "125\n";
    if (fault === "journal read")
      f.setup.journal.mockRejectedValueOnce(new Error("private"));
    if (fault === "journal")
      f.setup.journal.mockResolvedValueOnce({
        ...f.journal,
        id: "c".repeat(48),
      });
    if (fault === "snapshot read")
      f.setup.snapshotFiles.mockRejectedValueOnce(new Error("private"));
    if (fault === "snapshot")
      f.setup.snapshotFiles.mockResolvedValueOnce({
        ...f.journal.after,
        privateKey: "private",
      });
    if (fault === "resample")
      f.setup.snapshotFiles.mockImplementationOnce(() => {
        f.controls.directory++;
        return Promise.resolve(f.journal.after);
      });
    if (fault === "pin")
      f.lock
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined)
        .mockImplementationOnce(() => {
          f.controls.directory++;
          return Promise.resolve();
        });
    const send = vi.spyOn(f.io, "request");
    const journal = structuredClone(f.journal);
    let observer = f.observer;
    if (fault.startsWith("leaf-")) {
      const connect = f.io.tlsConnect.getMockImplementation();
      if (!connect) throw new Error("Missing TLS fixture");
      f.io.tlsConnect.mockImplementationOnce((options) => {
        const socket = connect(options);
        socket.getPeerX509Certificate.mockReset().mockImplementation(() => {
          if (fault === "leaf-read") throw new Error("private");
          return fault === "leaf-mismatch"
            ? new X509Certificate(rootCertificates[1] ?? "")
            : undefined;
        });
        return socket;
      });
    }
    if (fault === "peer-expectation") {
      // The locked observer has a different pin from the health journal.
      Object.assign(f.journal.after, { certificate: rootCertificates[1] });
      observer = { ...f.observer, open: () => f.observer.open(f.journal) };
    }
    if (fault === "peer-socket") {
      const io = f.scope.serving(origin) as {
        request(
          options: { createConnection(): object },
          mark?: (step: string) => void,
        ): unknown;
      };
      const request = io.request.bind(io);
      io.request = (options, mark) => {
        options.createConnection = () => ({
          authorized: true,
          getPeerX509Certificate: () => new X509Certificate(certificate),
        });
        return request(options, mark);
      };
      observer = { ...f.observer, open: () => f.scope };
    }
    if (
      [
        "send",
        "end-error",
        "call-error",
        "upgrade",
        "body-error",
        "body-aborted",
        "oversized route",
        "incomplete",
        "trailers",
      ].includes(fault)
    )
      send.mockImplementationOnce(() => {
        if (fault === "send") throw new Error("private");
        const call = new EventEmitter();
        return Object.assign(call, {
          destroy: f.destroy,
          end() {
            if (fault === "end-error") throw new Error("private");
            if (fault === "call-error")
              call.emit("error", new Error("private"));
            else if (fault === "upgrade")
              call.emit("upgrade", {}, { destroy: vi.fn() });
            else {
              const response = Object.assign(new EventEmitter(), {
                complete: fault !== "incomplete",
                rawTrailers: fault === "trailers" ? ["private", "private"] : [],
              });
              call.emit("response", response);
              if (fault === "body-error")
                response.emit("error", new Error("private"));
              if (fault === "body-aborted") response.emit("aborted");
              if (fault === "oversized route")
                response.emit("data", Buffer.alloc(16385));
              response.emit("end");
            }
          },
        });
      });
    const stages: string[] = [];
    await expect(
      verifyReturnDestination(
        journal,
        {
          observer,
          ownerSha256: "f".repeat(64),
          confirm: undefined,
        },
        { wall: Date.now(), monotonic: performance.now() },
        f.lock,
        (name) => stages.push(name),
      ),
    ).rejects.toThrow();
    expect(stages.at(-1)).toBe(expected);
    if (fault.startsWith("leaf-") || fault.startsWith("peer-"))
      expect(send).not.toHaveBeenCalled();
    expect(stages.join(" ")).not.toContain("private");
    expect(stages).not.toContain("config");
    expect(f.wire).not.toHaveBeenCalled();
    f.closed();
  },
);

it("rejects caller-supplied TLS evidence and expires the observation after dispatch", async () => {
  const f = await fixture();
  const send = vi.spyOn(f.io, "request");
  const peer = new X509Certificate(certificate);
  const read = vi.fn(() => peer);
  expect(() => {
    servingPeerFingerprint({
      createConnection: () => ({
        authorized: true,
        getPeerX509Certificate: read,
      }),
      fingerprint: peer.fingerprint256,
    });
  }).toThrow();
  expect(read).not.toHaveBeenCalled();
  await f.verify();
  expect(send).toHaveBeenCalledTimes(4);
  for (const [options] of send.mock.calls)
    expect(() => {
      servingPeerFingerprint(options);
    }).toThrow();
  f.closed();
});

it("uses the selected listener with verified destination SNI for every fresh request", async () => {
  const f = await fixture();
  await expect(f.read()).rejects.toThrow();
  expect(() => f.scope.serving("https://other.example")).toThrow();
  await f.verify();
  const response = await f.read();
  expect(response.status).toBe(200);
  expect(response.url).toBe(origin + "/auth/config");
  expect(await response.json()).toMatchObject({ publicOrigin: origin });
  const challenge = remoteMcpChallenge();
  expect((await f.read("/mcp", challenge)).status).toBe(401);
  expect(f.wire).toHaveBeenCalledWith("/mcp", "POST", challenge.body);
  expect(f.io.connect).toHaveBeenCalledTimes(6);
  expect(f.io.tlsConnect).toHaveBeenCalledTimes(6);
  for (const [options] of f.io.connect.mock.calls)
    expect(options).toMatchObject({
      host: "127.0.0.1",
      localAddress: "127.0.0.1",
      port: 8443,
    });
  for (const [options] of f.io.tlsConnect.mock.calls)
    expect(options).toMatchObject({
      host: "new.example.test",
      servername: "new.example.test",
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
    });
  expect(f.attest).not.toHaveBeenCalled();
  f.closed();
});

it("rejects an upstream HSTS layer on passive health", async () => {
  const f = await fixture("passive HSTS");
  await f.verify();
  await expect(f.read("/health/rendering")).rejects.toThrow();
  f.closed();
});

it("refuses arbitrary requests, redirects, credentials and changed MCP messages before connecting", async () => {
  const f = await fixture();
  await f.verify();
  for (const path of [
    "/auth/config?token=x",
    "/auth/oidc/start",
    "/login/",
    "/oauth/register",
    "/admin/v1/../v1/me",
  ])
    await expect(f.read(path)).rejects.toThrow();
  for (const options of [
    { headers: { Cookie: "private" } },
    { headers: { Authorization: "private" } },
    { credentials: "include" },
    { redirect: "follow" },
    { method: "POST" },
  ] satisfies RequestInit[])
    await expect(f.read("/auth/config", options)).rejects.toThrow();
  await expect(
    f.read("/mcp", { ...remoteMcpChallenge(), body: "{}" }),
  ).rejects.toThrow();
  await expect(
    f.scope.request("https://other.example/auth/config", {
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
      signal: f.abort.signal,
    }),
  ).rejects.toThrow();
  expect(f.io.connect).toHaveBeenCalledTimes(4);
  f.closed();
});

it.each([
  "overlap",
  "reload",
  "group",
  "binary",
  "duplicate",
  "uid",
  "mount",
  "title",
  "interface",
  "peer",
  "descriptor",
  "tls",
])(
  "rejects uncertain %s evidence before sending an application request",
  async (fault) => {
    const f = await fixture(fault);
    if (fault === "overlap") f.controls.members += "125\n";
    if (fault === "reload") f.state.busy = true;
    if (fault === "group") f.controls.group = "/other.service";
    if (fault === "binary") f.controls.binary++;
    if (fault === "duplicate") f.state.duplicate = true;
    if (fault === "uid") f.state.uid++;
    if (fault === "mount") f.state.privateMount = true;
    if (fault === "title") f.state.title = "worker process is shutting down";
    await expect(f.verify()).rejects.toThrow();
    expect(f.wire).not.toHaveBeenCalled();
    f.closed();
  },
);

it.each(["lock", "journal", "files", "worker", "master", "group", "inode"])(
  "pins %s across the route and application probes",
  async (fault) => {
    const f = await fixture();
    await f.verify();
    if (fault === "lock") f.lock.mockRejectedValueOnce(new Error("lost"));
    if (fault === "journal") f.journal.id = "b".repeat(47) + "c";
    if (fault === "files")
      f.setup.snapshotFiles.mockResolvedValueOnce({
        ...f.journal.after,
        privateKey: "edited",
      });
    if (fault === "worker") f.state.workerStart = "9007199254740994";
    if (fault === "master") f.state.masterStart = "9007199254740991";
    if (fault === "group") f.controls.directory++;
    if (fault === "inode") f.state.file.ino++;
    await expect(f.read()).rejects.toThrow();
    expect(f.io.connect).toHaveBeenCalledTimes(4);
    f.closed();
  },
);

it.each([
  "later leaf",
  "reversed HSTS",
  "extra HSTS",
  "changed HSTS",
  "cookie",
  "session",
  "duplicate",
  "encoding",
  "utf8",
  "oversize",
  "partial",
  "trailer",
  "hang",
  "change",
])(
  "closes the checked sockets on %s during HTTPS observation",
  async (fault) => {
    const f = await fixture(fault);
    await f.verify();
    if (fault === "hang")
      f.controls.onRequest.mockImplementationOnce(() => f.abort.abort());
    if (fault === "change")
      f.controls.onRequest.mockImplementationOnce(() => {
        f.state.workerStart = "9007199254740994";
      });
    await expect(f.read()).rejects.toThrow();
    if (fault === "later leaf") expect(f.wire).not.toHaveBeenCalled();
    if (fault === "hang" || fault === "oversize")
      expect(f.destroy).toHaveBeenCalledOnce();
    f.closed();
  },
);
