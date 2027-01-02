import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  candidateFixture as fixture,
  review,
  type Context,
} from "./fixtures/ingress-candidate.js";
import { renderIngressCandidate } from "../packages/server-setup-core/src/ingress-nginx.mjs";

const root = "/run/latex-renderer-ingress-candidate-50000";
const hanging = () => new Promise<never>(() => {});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it.each([false, true])(
  "runs only the generated candidate under the service identity (IPv6 %s)",
  async (ipv6) => {
    const f = fixture();
    f.state.ipv6 = ipv6;
    const probe = vi.fn(({ host, port, signal }: Context) => {
      expect(host).toBe(ipv6 ? "::1" : "127.0.0.1");
      expect(port).toBe(50000);
      expect(signal.aborted).toBe(false);
      expect(f.entry(root)).toMatchObject({ uid: 0, gid: 902, mode: 0o750 });
      expect(f.entry(root + "/nginx.conf")).toMatchObject({
        uid: 0,
        gid: 902,
        mode: 0o640,
        text: renderIngressCandidate(
          ipv6
            ? {
                ...review,
                listenAddress: "fd00::2",
                allowedNetworks: ["fd00::/64"],
              }
            : review,
          50000,
        ),
      });
      expect(f.entry(root + "/client")).toMatchObject({
        uid: 901,
        gid: 902,
        mode: 0o700,
      });
      return "done";
    });
    const result = f.run(probe);
    await vi.advanceTimersByTimeAsync(100);
    await expect(result).resolves.toBe("done");
    expect(probe.mock.calls[0]?.[0].signal.aborted).toBe(true);
    const prefix = [
      "--no-new-privs",
      "--pdeathsig",
      "KILL",
      "--",
      "/usr/sbin/nginx",
    ];
    const args = [
      "-p",
      root + "/",
      "-e",
      "stderr",
      "-c",
      root + "/nginx.conf",
      "-g",
      "daemon off; master_process off;",
    ];
    const options = {
      uid: 901,
      gid: 902,
      cwd: root,
      env: { PATH: "/usr/bin:/bin", LANG: "C" },
      stdio: "ignore",
    };
    expect(f.start.mock.calls).toEqual([
      ["/usr/bin/setpriv", [...prefix, "-t", ...args], options],
      ["/usr/bin/setpriv", [...prefix, ...args], options],
    ]);
    expect(f.syntax.kill).not.toHaveBeenCalled();
    expect(f.server.kill.mock.calls).toEqual([["SIGTERM"]]);
    expect(f.entries.size).toBe(0);
    expect(f.signals.eventNames()).toEqual([]);
  },
);

it.each([
  ["directory", "collision"],
  ["partial", "full"],
  ["root", "non-root ingress identity"],
  ["spawn", "spawn failed"],
  ["syntax", "syntax check failed"],
  ["syntax timeout", "timed out"],
  ["foreign listener", "timed out"],
  ["early exit", "Candidate exited"],
  ["callback", "probe failed"],
  ["deadline", "timed out"],
  ["signal", "interrupted"],
  ["abort", "interrupted"],
  ["changed socket", "listener changed"],
  ["exit during callback", "Candidate exited"],
] as const)("fails closed and cleans up on %s", async (failure, reason) => {
  const f = fixture();
  const abort = new AbortController();
  if (failure === "directory") f.create(root, true, 0o700);
  if (failure === "partial")
    f.io.writeFileSync.mockImplementationOnce(() => {
      throw new Error("full");
    });
  if (failure === "root") f.state.uid = 0;
  if (failure === "spawn")
    f.start.mockImplementationOnce(() => {
      throw new Error("spawn failed");
    });
  if (failure === "syntax") f.state.syntaxCode = 1;
  if (failure === "syntax timeout") f.state.syntaxCode = null;
  if (failure === "foreign listener") f.state.socket = "99";
  if (failure === "early exit") setTimeout(() => f.server.finish(1), 20);
  if (failure === "deadline") f.server.ignoreTerm = true;
  const probe = vi.fn(() => {
    if (failure === "callback") throw new Error("probe failed");
    if (failure === "signal") f.signals.emit("SIGTERM");
    if (failure === "abort") abort.abort();
    if (failure === "exit during callback") f.server.finish(0);
    if (failure === "changed socket") {
      f.state.socket = f.state.inode = "88";
      return true;
    }
    return hanging();
  });
  const rejected = expect(f.run(probe, abort.signal)).rejects.toThrow(reason);
  await vi.advanceTimersByTimeAsync(20000);
  await rejected;
  expect(f.entries.size).toBe(failure === "directory" ? 1 : 0);
  expect(f.signals.eventNames()).toEqual([]);
  if (["directory", "partial", "root"].includes(failure))
    expect(f.start).not.toHaveBeenCalled();
  if (["syntax", "syntax timeout"].includes(failure))
    expect(f.start).toHaveBeenCalledTimes(1);
  if (failure === "syntax timeout")
    expect(f.syntax.kill).toHaveBeenCalledWith("SIGTERM");
  if (["foreign listener", "early exit"].includes(failure))
    expect(probe).not.toHaveBeenCalled();
  if (failure === "deadline")
    expect(f.server.kill.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
});

it("leaves a substituted entry untouched and reports incomplete cleanup", async () => {
  const f = fixture();
  const rejected = expect(
    f.run(() => {
      f.entries.delete(root + "/proxy");
      f.create(root + "/proxy", false, 0o777);
    }),
  ).rejects.toThrow("cleanup failed");
  await vi.advanceTimersByTimeAsync(100);
  await rejected;
  expect([...f.entries.keys()]).toEqual([root, root + "/proxy"]);
});

it("checks only the automatic LAN HTTP backend", async () => {
  const f = fixture();
  const input = {
    ...review,
    tlsProvider: "automatic",
    publicOrigin: "https://10-0-0-2.lan.example",
    lanHttps: {
      format: 1,
      issuerId: "local",
      termsAccepted: true,
      provider: {
        format: 1,
        provider: "akebi-local-acme",
        serverOrigin: "https://ca.example",
        lanDomain: "lan.example",
        address: review.listenAddress,
        port: 443,
        keylessFallback: false,
      },
    },
  };
  const result = f.run(
    () => {
      const config = f.entry(root + "/nginx.conf").text;
      expect(config).toBe(renderIngressCandidate(input, 50000));
      expect(config).toContain("listen 127.0.0.1:50000;");
      expect(config).not.toMatch(/ssl_certificate|ca\.example/);
    },
    undefined,
    input,
  );
  await vi.advanceTimersByTimeAsync(100);
  await result;
  expect(f.start).toHaveBeenCalledTimes(2);
  expect(f.entries.size).toBe(0);
});

it("does not enter a replaced candidate directory", async () => {
  const f = fixture();
  const rejected = expect(
    f.run(() => {
      f.entries.delete(root);
      f.create(root, false, 0o777);
    }),
  ).rejects.toThrow("directory changed");
  await vi.advanceTimersByTimeAsync(100);
  await rejected;
  expect(f.entries.has(root + "/nginx.conf")).toBe(true);
  expect(f.server.kill).toHaveBeenCalledWith("SIGTERM");
});

it("does not remove the working directory until exit is confirmed", async () => {
  const f = fixture();
  f.server.kill.mockImplementation(() => {});
  const unref = vi.fn();
  Object.assign(f.server, { unref });
  const rejected = expect(f.run(() => true)).rejects.toThrow(
    "termination unconfirmed",
  );
  await vi.advanceTimersByTimeAsync(3000);
  await rejected;
  expect(unref).toHaveBeenCalledOnce();
  expect(f.entries.has(root + "/nginx.conf")).toBe(true);
  expect(f.signals.eventNames()).toEqual([]);
});

it("rejects an interrupted request before creating paths or children", async () => {
  const f = fixture();
  await expect(f.run(hanging, AbortSignal.abort())).rejects.toThrow();
  expect(f.entries.size).toBe(0);
  expect(f.start).not.toHaveBeenCalled();
});
