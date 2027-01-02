import { once } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runIngressRuntime } from "../deploy/scripts/ingress-runtime.mjs";
import { validateServerIngressReview } from "../packages/server-setup-core/src/index.mjs";
import { renderIngressCandidate } from "../packages/server-setup-core/src/ingress-nginx.mjs";
import { candidateFixture, review } from "./fixtures/ingress-candidate.js";
import { ingressRuntimeHost } from "./fixtures/ingress-runtime.js";
import { lan } from "./fixtures/online-ingress.js";

type Host = Parameters<typeof runIngressRuntime>[2];
type Candidate = NonNullable<Host["candidate"]>;
type Runtime = Parameters<Parameters<typeof runIngressRuntime>[3]>[0];
type Check = NonNullable<Runtime["checkIngressCandidate"]>;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function fixture(automatic = false) {
  const f = candidateFixture();
  const { host } = ingressRuntimeHost();
  const binding = { automatic, uid: 901, gid: 902 };
  const input = validateServerIngressReview(automatic ? lan : review);
  const probe = vi.fn<Candidate["probe"]>(() => Promise.resolve());
  const candidate = {
    io: f.io as unknown as Candidate["io"],
    review: input,
    signals: f.signals,
    checkRuntimeParent: vi.fn(() => Promise.resolve()),
    probe,
  };
  const trusted = { ...host, spawn: f.start, candidate };
  const directory = () =>
    `/run/latex-renderer-ingress-candidate-${f.state.port}`;
  const run = (
    action: (check: Check, runtime: Runtime) => Promise<void> = (check) =>
      check(input),
  ) =>
    runIngressRuntime("apply", binding, trusted, (runtime) => {
      const { port, checkIngressCandidate } = runtime;
      if (!port || !checkIngressCandidate) throw new Error("Missing candidate");
      f.state.port = port();
      return Promise.resolve({
        async apply() {
          await action(checkIngressCandidate, runtime);
          return "committed";
        },
        recover: () => Promise.reject(new Error("Unexpected recovery")),
      });
    });
  return { ...f, trusted, binding, input, probe, directory, run };
}

it.each([false, true])(
  "restricts both launches to the pinned plan (automatic %s)",
  async (automatic) => {
    const f = fixture(automatic);
    let saved: Check | undefined;
    let config = "";
    f.probe.mockImplementation((_, target) => {
      config = f.entry(f.directory() + "/nginx.conf").text;
      f.entry(f.directory() + "/nginx.pid").text = "99999";
      target.assertOwned();
      return Promise.resolve();
    });
    const result = f.run(async (check, runtime) => {
      saved = check;
      f.binding.uid = 0;
      const work = check(f.input);
      expect(() => check(f.input)).toThrow();
      await work;
      expect(() => check(f.input)).toThrow();
      for (const [file, args, options] of f.start.mock.calls)
        expect(() => runtime.spawn(file, args, options as object)).toThrow();
    });
    await vi.advanceTimersByTimeAsync(100);
    await expect(result).resolves.toBe("committed");
    expect(() => saved?.(f.input)).toThrow();
    expect(
      f.trusted.candidate.checkRuntimeParent,
    ).toHaveBeenCalledExactlyOnceWith(f.directory(), 0);
    expect(config).toBe(renderIngressCandidate(f.input, f.state.port));
    expect(config).not.toContain("-----BEGIN");
    expect(f.probe).toHaveBeenCalledExactlyOnceWith(
      f.input,
      expect.objectContaining({
        host: "127.0.0.1",
        port: f.state.port,
      }),
    );
    expect(f.probe.mock.calls[0]?.[1].signal.aborted).toBe(true);
    expect(f.start).toHaveBeenCalledTimes(2);
    const cwd = f.directory();
    for (const [
      index,
      [file, args, settings],
    ] of f.start.mock.calls.entries()) {
      expect(file).toBe("/usr/bin/setpriv");
      expect(args).toEqual([
        "--no-new-privs",
        "--pdeathsig",
        "KILL",
        "--",
        "/usr/sbin/nginx",
        ...(index === 0 ? ["-t"] : []),
        "-p",
        cwd + "/",
        "-e",
        "stderr",
        "-c",
        cwd + "/nginx.conf",
        "-g",
        "daemon off; master_process off;",
      ]);
      expect(settings).toEqual({
        uid: 901,
        gid: 902,
        cwd,
        env: { PATH: "/usr/bin:/bin", LANG: "C" },
        stdio: "ignore",
      });
    }
    expect(f.syntax.kill).not.toHaveBeenCalled();
    expect(f.server.kill.mock.calls).toEqual([["SIGTERM"]]);
    expect(f.entries.size).toBe(0);
    expect(f.signals.eventNames()).toEqual([]);
  },
);

it.each(["recover-stopped", "recover-online"])(
  "does not give %s the candidate interface",
  async (operation) => {
    const f = fixture();
    const stopped = operation === "recover-stopped";
    await expect(
      runIngressRuntime(
        operation,
        stopped ? undefined : { automatic: false },
        f.trusted,
        (runtime) => {
          expect(runtime.checkIngressCandidate).toBeUndefined();
          expect(runtime.port).toBeUndefined();
          return Promise.resolve({
            recover: () => Promise.resolve("idle"),
            apply: vi.fn(),
          });
        },
      ),
    ).resolves.toBe("idle");
    expect(f.start).not.toHaveBeenCalled();
    expect(f.entries.size).toBe(0);
  },
);

it.each(["skip", "review", "port", "aborted", "lock"])(
  "denies %s before staging",
  async (fault) => {
    const f = fixture();
    await expect(
      f.run(async (check) => {
        if (fault === "skip") return;
        if (fault === "lock") f.trusted.handle.fd = -1;
        if (fault === "aborted") return check(review, AbortSignal.abort());
        await check(
          fault === "port"
            ? { ...review, port: 50000 }
            : fault === "review"
              ? lan
              : review,
        );
      }),
    ).rejects.toThrow(/^Ingress operation failed$/);
    expect(f.entries.size).toBe(0);
    expect(f.start).not.toHaveBeenCalled();
  },
);

it.each(["collision", "unknown inode", "symlink", "replaced", "extra"])(
  "preserves unowned paths on %s",
  async (fault) => {
    const f = fixture();
    const stat = f.io.lstatSync;
    f.io.lstatSync = (path) => {
      if (fault === "unknown inode") throw new Error("unreadable");
      if (fault === "symlink" && path === f.directory() + "/nginx.conf")
        return { ...stat(path), isFile: () => false, isDirectory: () => false };
      return stat(path);
    };
    if (fault === "replaced")
      f.start.mockImplementationOnce(() => {
        const path = f.directory() + "/nginx.conf";
        f.entries.delete(path);
        f.create(path, false, 0o640);
        queueMicrotask(() => f.syntax.finish(0));
        return f.syntax;
      });
    if (fault === "extra")
      f.probe.mockImplementationOnce(() => {
        f.create(f.directory() + "/other", false, 0o600);
        return Promise.resolve();
      });
    const result = expect(
      f.run((check) => {
        if (fault === "collision") f.create(f.directory(), true, 0o700);
        return check(review);
      }),
    ).rejects.toThrow(/^Ingress operation failed$/);
    await vi.advanceTimersByTimeAsync(100);
    await result;
    const root = f.directory();
    expect([...f.entries.keys()]).toEqual(
      fault === "extra"
        ? [root, root + "/other"]
        : ["symlink", "replaced"].includes(fault)
          ? [root, root + "/nginx.conf"]
          : [root],
    );
    expect(f.start).toHaveBeenCalledTimes(
      fault === "extra" ? 2 : fault === "replaced" ? 1 : 0,
    );
  },
);

it.each(["denied", "duplicate", "foreign", "secret"])(
  "rejects %s evidence without leaking host errors",
  async (fault) => {
    const f = fixture();
    const sensitive = new Error("-----BEGIN PRIVATE KEY-----");
    if (fault === "denied")
      f.io.readdirSync = () => {
        throw sensitive;
      };
    if (fault === "duplicate") f.state.duplicate = true;
    if (fault === "foreign") f.state.socket = "88";
    if (fault === "secret") f.probe.mockRejectedValueOnce(sensitive);
    let reason: unknown;
    const result = expect(
      f.run(async (check) => {
        try {
          await check(review);
        } catch (error) {
          reason = error;
        }
      }),
    ).rejects.toThrow(/^Ingress operation failed$/);
    await vi.advanceTimersByTimeAsync(6000);
    await result;
    expect(reason).toEqual(new Error("Ingress candidate failed"));
    expect(reason).not.toHaveProperty("cause");
    expect(f.probe).toHaveBeenCalledTimes(fault === "secret" ? 1 : 0);
    expect(f.server.kill.mock.calls).toEqual([["SIGTERM"]]);
    expect(f.entries.size).toBe(0);
  },
);

it.each(["cancel", "return", "throw"])(
  "drains the candidate on %s even if the probe never settles",
  async (fault) => {
    const f = fixture();
    const abort = new AbortController();
    f.server.ignoreTerm = true;
    f.probe.mockImplementation(() => {
      f.signals.emit("probing");
      return new Promise<never>(() => {});
    });
    const result = expect(
      f.run(async (check) => {
        const ready = once(f.signals, "probing");
        const work = check(review, abort.signal);
        await ready;
        if (fault === "throw") throw new Error("revoked");
        if (fault === "cancel") {
          abort.abort();
          await work;
        }
      }),
    ).rejects.toThrow(/^Ingress operation failed$/);
    await vi.advanceTimersByTimeAsync(100);
    expect(f.server.kill.mock.calls).toEqual([["SIGTERM"]]);
    expect(f.entries.size).toBe(8);
    await vi.advanceTimersByTimeAsync(1000);
    await result;
    expect(f.server.kill.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
    expect(f.entries.size).toBe(0);
    expect(f.signals.eventNames()).toEqual([]);
  },
);

it("reaps the syntax child on revocation without starting a listener", async () => {
  const f = fixture();
  f.state.syntaxCode = null;
  const result = expect(
    f.run(async (check) => {
      void check(review);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }),
  ).rejects.toThrow(/^Ingress operation failed$/);
  await vi.advanceTimersByTimeAsync(100);
  await result;
  expect(f.start).toHaveBeenCalledTimes(1);
  expect(f.syntax.kill.mock.calls).toEqual([["SIGTERM"]]);
  expect(f.entries.size).toBe(0);
});

it("revokes a pending parent check without later creating the directory", async () => {
  const f = fixture();
  let resume = () => {};
  f.trusted.candidate.checkRuntimeParent.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        resume = resolve;
      }),
  );
  const result = expect(
    f.run(async (check) => {
      void check(review);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }),
  ).rejects.toThrow(/^Ingress operation failed$/);
  await vi.advanceTimersByTimeAsync(100);
  await result;
  expect(f.trusted.candidate.checkRuntimeParent).toHaveBeenCalledOnce();
  resume();
  await vi.advanceTimersByTimeAsync(100);
  expect(f.entries.size).toBe(0);
  expect(f.start).not.toHaveBeenCalled();
});

it.each(["changed", "unconfirmed", "exited"])(
  "checks child ownership before escalation on %s",
  async (fault) => {
    const f = fixture();
    const unref = vi.fn();
    Object.assign(f.server, { unref });
    f.server.kill.mockImplementation(() => {
      if (fault === "changed") f.server.pid++;
      if (fault === "exited") setTimeout(() => f.server.finish(0), 500);
    });
    const work = f.run();
    const result =
      fault === "exited"
        ? expect(work).resolves.toBe("committed")
        : expect(work).rejects.toThrow(/^Ingress operation failed$/);
    await vi.advanceTimersByTimeAsync(3000);
    await result;
    expect(f.server.kill.mock.calls).toEqual(
      fault === "unconfirmed" ? [["SIGTERM"], ["SIGKILL"]] : [["SIGTERM"]],
    );
    expect(unref).toHaveBeenCalledTimes(fault === "exited" ? 0 : 1);
    expect(f.entries.size).toBe(fault === "exited" ? 0 : 8);
  },
);
