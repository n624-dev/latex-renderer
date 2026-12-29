import { beforeAll, expect, it, vi } from "vitest";
import { defined } from "./helpers/assert-defined.js";
import { ingressReloadHost } from "../deploy/scripts/ingress-reload-host.mjs";
import { ingressReload } from "../deploy/scripts/ingress-reload.mjs";
import {
  decodeIngressManagementRecord,
  generateManagedIngressFiles,
} from "../packages/server-setup-core/src/ingress-management.mjs";
import { SERVER_INGRESS_TLS_PATHS } from "../packages/server-setup-core/src/ingress-nginx.mjs";
import {
  client,
  custom,
  fragment,
  snapshot,
  unit,
} from "./fixtures/online-ingress.js";
import { ingressTlsFixture } from "./fixtures/server-ingress.js";
import {
  handoff,
  old,
  previous,
  reloadFixture,
} from "./fixtures/ingress-reload-host.js";

let tls: ReturnType<typeof ingressTlsFixture>;
beforeAll(() => {
  tls = ingressTlsFixture();
  return tls.cleanup;
});

const { certificate, privateKey } = SERVER_INGRESS_TLS_PATHS;
const { config, record } = snapshot(custom);
const next = generateManagedIngressFiles(custom);

function fixture(automatic = false, fault = "") {
  return reloadFixture(tls, automatic, fault);
}

it("waits only for the initial worker and rejects a changed invocation", async () => {
  for (const fault of [
    "ready",
    "timeout",
    "changed",
    "unreadable",
    "ordinary",
  ]) {
    const f = fixture();
    const host = ingressReloadHost({
      ...f.source,
      postStart: fault !== "ordinary",
    });
    const read = f.source.proc.readFileSync;
    const original = defined(read.getMockImplementation());
    read.mockImplementation((path) => {
      if (path.endsWith("/children")) {
        if (fault === "unreadable") throw new Error("unavailable");
        if (fault === "timeout" || !f.state.now) return "";
      }
      return original(path);
    });
    if (fault === "changed")
      f.state.onWait = () => {
        f.properties.InvocationID = Array<number>(16).fill(8);
      };
    if (fault === "ready") {
      await expect(host.inspect()).resolves.toHaveProperty("generationSha256");
      read.mockReturnValueOnce("");
      await expect(host.inspect()).rejects.toThrow();
    } else await expect(host.inspect()).rejects.toThrow();
    expect(f.state.now).toBe(
      fault === "timeout"
        ? 2000
        : ["ready", "changed"].includes(fault)
          ? 100
          : 0,
    );
    expect(f.request).not.toHaveBeenCalled();
  }
});

it("binds the generation to both exact start ticks, independently of the file on disk", async () => {
  const f = fixture();
  const first = await f.host.inspect();
  expect(first).toMatchObject({
    service: { unit, active: true },
    config: { contents: old },
    record: { contents: previous },
  });
  expect(first.generationSha256).toMatch(/^[0-9a-f]{64}$/);
  expect(first.tlsSha256).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(first)).not.toMatch(/BEGIN |DATABASE_PATH|PRIVATE KEY/);
  await f.published();
  expect((await f.host.inspect()).generationSha256).toBe(
    first.generationSha256,
  );
  f.state.workerStart = "9007199254740994";
  await expect(f.host.inspect()).rejects.toThrow();
  const other = ingressReloadHost(f.source);
  const changed = await other.inspect();
  expect(changed.generationSha256).not.toBe(first.generationSha256);
  f.state.masterStart = "9007199254740993";
  await expect(other.inspect()).rejects.toThrow();
  expect(
    (await ingressReloadHost(f.source).inspect()).generationSha256,
  ).not.toBe(changed.generationSha256);
});

it("separates a stopped boot inspection from live evidence and reload", async () => {
  const f = fixture();
  await expect(f.host.inspect(true)).rejects.toThrow();
  Object.assign(f.properties, {
    ActiveState: "inactive",
    SubState: "dead",
    MainPID: 0,
  });
  const offline = await f.host.inspect(true);
  expect(offline.service.active).toBe(false);
  expect(offline).not.toHaveProperty("generationSha256");
  expect(f.source.proc.readFileSync).not.toHaveBeenCalled();
  await expect(f.host.reload(unit)).rejects.toThrow();
  await expect(f.host.inspect()).rejects.toThrow();
  f.properties.ControlPID = 123;
  await expect(f.host.inspect(true)).rejects.toThrow();
  expect(f.request).not.toHaveBeenCalled();
});

it("uses the private LAN listener and validates only installed LAN inputs", async () => {
  const f = fixture(true);
  const evidence = await f.host.inspect();
  expect(evidence.tlsSha256).toMatch(/^[0-9a-f]{64}$/);
  expect(evidence).not.toHaveProperty("coverage");
  expect(
    f.slots.some(({ path }) => path === privateKey || path === certificate),
  ).toBe(false);
  f.files.set(client, (f.files.get(client) ?? "") + " ");
  await expect(f.host.inspect()).rejects.toThrow();
});

it.each([
  { worker: "" },
  { worker: "124 125" },
  { worker: "123" },
  { uid: 0 },
  { parent: 1 },
  { title: "worker process is shutting down" },
  { masterStart: "unknown" },
  { workerStart: "1" },
  { listener: "777" },
  { duplicate: true },
  { override: true },
])("rejects ambiguous process or policy evidence %j", async (change) => {
  const f = fixture();
  Object.assign(f.state, change);
  await expect(f.host.inspect()).rejects.toThrow();
  expect(f.request).not.toHaveBeenCalled();
});

it("rejects worker PID reuse during the listener check", async () => {
  const f = fixture();
  f.source.proc.closeSync.mockImplementationOnce(() => {
    f.state.workerStart = "9007199254740994";
  });
  await expect(f.host.inspect()).rejects.toThrow();
});

it("does not expose malformed TLS material or errors from the privileged reader", async () => {
  const f = fixture();
  f.files.set(privateKey, "secret-key-text");
  await expect(f.host.inspect()).rejects.toThrow(
    /^Cannot verify ingress installation$/,
  );
  f.source.read = () => {
    throw new Error("secret-key-text");
  };
  await expect(f.host.inspect()).rejects.toThrow(
    /^Cannot verify ingress installation$/,
  );
});

it.each([
  "override",
  "fragment",
  "reload",
  "invocation",
  "worker",
  "certificate",
  "record",
  "manual",
  "journal",
])(
  "vetoes %s drift after the transaction's final inspection",
  async (fault) => {
    const f = fixture();
    await f.published();
    if (fault === "override") f.properties.DropInPaths = ["override.conf"];
    if (fault === "fragment") f.files.set(fragment, "changed");
    if (fault === "reload") f.state.replaceCommandAt = f.state.reloadChecks + 3;
    if (fault === "invocation")
      f.properties.InvocationID = Array<number>(16).fill(8);
    if (fault === "worker") f.state.worker = "125";
    if (fault === "certificate")
      f.files.set(certificate, tls.certificate.toString() + "\n");
    if (fault === "record") f.files.set(record.path, null);
    if (fault === "manual") f.state.override = true;
    if (fault === "journal") f.state.journal = null;
    await expect(f.host.reload(unit)).rejects.toThrow();
    expect(f.request).not.toHaveBeenCalled();
  },
);

it("only supplies the reviewed worker after the old generation drains", async () => {
  const f = fixture();
  await f.published();
  const worker = () => f.host.routeWorker(custom, "1.13.0");
  expect(await worker()).toBeNull();
  f.state.worker = "124 125";
  expect(await worker()).toBeNull();
  f.state.worker = "125";
  expect(await worker()).toEqual({
    worker: 125,
    uid: 900,
    generationSha256: (await f.host.inspect()).generationSha256,
  });
  await expect(f.host.routeWorker(custom, "1.7.2")).rejects.toThrow();
});

it("requires one guarded reload intent for the exact dedicated unit", async () => {
  const f = fixture();
  await f.host.inspect();
  await expect(f.host.reload(unit)).rejects.toThrow();
  await f.published();
  await expect(f.host.reload("nginx.service")).rejects.toThrow();
  await f.host.inspect();
  await expect(f.host.reload(unit)).resolves.toBeUndefined();
  await expect(f.host.reload(unit)).rejects.toThrow();
  expect(f.request).toHaveBeenCalledExactlyOnceWith(["reload", unit]);
});

function reloadStore(f: ReturnType<typeof fixture>) {
  const writes: string[] = [];
  const store = {
    journal: f.source.journal,
    saveJournal(value: unknown) {
      f.state.journal = value;
    },
    async replace(
      entries: { nginx?: string; ingressManagement?: string },
      guard: () => Promise<void>,
    ) {
      await guard();
      if (entries.nginx) {
        writes.push(entries.nginx);
        f.files.set(config.path, entries.nginx);
      } else if (entries.ingressManagement)
        f.files.set(record.path, entries.ingressManagement);
    },
    clear: vi.fn(() => {
      f.state.journal = null;
    }),
  };
  return { store, writes };
}

function onlineTransaction(
  f: ReturnType<typeof fixture>,
  loaded = new Map<number, string>(),
) {
  const host = ingressReloadHost(f.source);
  const probe = vi.fn(
    async (review: unknown, challenge: string, version: string) => {
      const worker = await host.routeWorker(review, version);
      if (!worker) throw new Error("Probed too soon");
      return {
        challenge,
        generationSha256: worker.generationSha256,
        routesVerified: true,
        configSha256: loaded.get(worker.worker),
      };
    },
  );
  const { store, writes } = reloadStore(f);
  const transaction = ingressReload(store, {
    ...host,
    lock: <T>(run: () => Promise<T>) => run(),
    checkCandidate: vi.fn(),
    probe,
  });
  return { transaction, store, probe, writes, host };
}

it("cannot finalize management from a successful signal and a new worker", async () => {
  const f = fixture();
  const { transaction, store, writes } = onlineTransaction(f);
  const replacements = vi.spyOn(store, "replace");
  f.request.mockImplementation(() => {
    f.state.worker = String(Number(f.state.worker) + 1);
    return "";
  });
  await expect(transaction.apply()).rejects.toThrow("Unverified serving");
  expect(writes).toEqual([next.nginx, old]);
  expect(replacements.mock.calls.map(([entries]) => entries)).toEqual([
    { nginx: next.nginx },
    { nginx: old },
  ]);
  expect(f.request).toHaveBeenCalledTimes(2);
  expect(f.state.journal).toMatchObject({ phase: "rollback-reloading" });
  expect(store.clear).not.toHaveBeenCalled();
});

const candidateHash = decodeIngressManagementRecord(
  next.ingressManagement,
).configSha256;
const originalHash = decodeIngressManagementRecord(previous).configSha256;

const challenge = "a154dd44-1364-41c3-9862-a2159b1aa008";
const retry = "315a0189-a636-479b-91b4-de01078753c1";

it.each([false, true])(
  "proves only the canonical serving template (automatic LAN %s)",
  async (automatic) => {
    const f = fixture(automatic);
    const { ingress, after } = await f.published();
    f.state.worker = "125";
    const { generationSha256 } = await f.host.inspect();
    await expect(
      f.host.probe(ingress, challenge, "1.13.0"),
    ).resolves.toStrictEqual({
      challenge,
      generationSha256,
      routesVerified: true,
      configSha256: decodeIngressManagementRecord(after.ingressManagement)
        .configSha256,
    });
    expect(f.transport.requests).toHaveLength(4);
    expect(
      JSON.stringify(f.transport.requests.map(({ headers }) => headers)),
    ).not.toContain(challenge);
    expect(f.transport.tlsConnect).toHaveBeenCalledTimes(automatic ? 0 : 4);
    expect(f.request).not.toHaveBeenCalled();
    await expect(f.host.probe(ingress, challenge, "1.13.0")).rejects.toThrow();
    expect(f.transport.requests).toHaveLength(4);
  },
);

it.each([
  "missing echo",
  "duplicate echo",
  "wrong echo",
  "other template",
  "denial",
])(
  "withholds loaded proof for %s despite a matching installation",
  async (fault) => {
    const f = fixture(false, fault);
    const { ingress } = await f.published();
    f.state.worker = "125";
    await expect(f.host.probe(ingress, challenge, "1.13.0")).rejects.toThrow(
      "Cannot verify loaded ingress template",
    );
    expect(f.transport.requests).toHaveLength(fault === "denial" ? 4 : 3);
  },
);

it("rejects an earlier worker echo on a fresh transaction challenge", async () => {
  const f = fixture(false, "replay");
  await f.published();
  f.state.worker = "125";
  await expect(
    f.host.probe(custom, challenge, "1.13.0"),
  ).resolves.toMatchObject({ configSha256: candidateHash });
  await expect(f.host.probe(custom, retry, "1.13.0")).rejects.toThrow();
  expect(f.transport.requests).toHaveLength(7);
});

it("rejects unsupported or mismatched inputs before connecting", async () => {
  const f = fixture();
  await f.published();
  await expect(f.host.probe(custom, challenge, "1.13.0")).rejects.toThrow();
  f.state.worker = "125";
  await expect(f.host.probe(custom, retry, "1.11.0-rc.2")).rejects.toThrow();
  await expect(f.host.probe(custom, candidateHash, "1.13.0")).rejects.toThrow();
  await expect(
    f.host.probe({ ...custom, listenAddress: "127.0.0.2" }, retry, "1.13.0"),
  ).rejects.toThrow();
  expect(f.transport.connect).not.toHaveBeenCalled();
});

it("rejects a substituted journal digest before sending any proof material", async () => {
  const f = fixture();
  const { after } = await f.published();
  f.state.worker = "125";
  after.ingressManagement = after.ingressManagement.replace(
    candidateHash,
    originalHash,
  );
  await expect(f.host.probe(custom, challenge, "1.13.0")).rejects.toThrow();
  expect(f.transport.connect).not.toHaveBeenCalled();
});

it.each(["worker", "config", "record", "phase", "TLS", "override", "deadline"])(
  "rejects %s drift after the echo, through the last denial",
  async (change) => {
    const f = fixture();
    const journal = await f.published();
    journal.phase = "recording";
    f.state.worker = "125";
    f.state.onRequest = (count) => {
      if (count !== 4) return;
      if (change === "worker") f.state.worker = "126";
      if (change === "config") f.files.set(config.path, next.nginx + "# edit");
      // Either record is individually valid in the recording phase.
      if (change === "record") f.files.set(record.path, next.ingressManagement);
      if (change === "phase") journal.phase = "reloading";
      if (change === "TLS")
        f.files.set(certificate, tls.certificate.toString() + "\n");
      if (change === "override") f.state.override = true;
      if (change === "deadline") f.state.now += 12000;
    };
    await expect(f.host.probe(custom, challenge, "1.13.0")).rejects.toThrow(
      "Cannot verify loaded ingress template",
    );
    expect(f.transport.requests).toHaveLength(4);
  },
);

async function interruptedRollback(fault = "", automatic = false) {
  const f = fixture(automatic, fault);
  const journal = await f.published();
  f.files.set(config.path, journal.before.nginx);
  f.state.journal = {
    ...journal,
    phase: "rollback-reloading",
    rollbackGeneration: journal.previousGeneration,
  };
  f.state.worker = "125";
  const { store } = reloadStore(f);
  const recover = () =>
    ingressReload(store, {
      ...ingressReloadHost(f.source),
      lock: <T>(run: () => Promise<T>) => run(),
      checkLanBridge: () => ({ coverage: "verified" }),
    }).recover();
  return { f, store, recover, journal };
}

it.each([false, true])(
  "reacquires the historical handoff after interruption (LAN %s)",
  async (automatic) => {
    const { f, store, recover } = await interruptedRollback("", automatic);
    f.request.mockImplementation(() => handoff(f));
    f.state.onRequest = () => {
      throw new Error("interrupted");
    };
    await expect(recover()).rejects.toThrow();
    expect(f.state.worker).toBe("126");
    expect(store.clear).not.toHaveBeenCalled();
    f.state.onRequest = undefined;
    await expect(recover()).resolves.toBe("restored");
    expect(f.request.mock.calls).toEqual([
      [["reload", unit]],
      [["reload", unit]],
    ]);
    expect(f.state.worker).toBe("127");
    const routes = f.transport.requests.slice(-4);
    expect(routes.map(({ path }) => path)).toEqual([
      "/api/v1/health",
      "/api/v1/fonts",
      "/api/v1/health",
      "/mcp/relay/local-operation",
    ]);
    for (const { headers } of routes)
      expect(headers["X-Latex-Renderer-Template"]).toBeUndefined();
    expect(store.clear).toHaveBeenCalledOnce();
    await expect(recover()).resolves.toBe("idle");
  },
);

it("does not signal a master already processing a change", async () => {
  const { f, store, recover } = await interruptedRollback();
  f.state.busy = true;
  await expect(recover()).rejects.toThrow("Dedicated ingress reload failed");
  expect(f.request).not.toHaveBeenCalled();
  expect(store.clear).not.toHaveBeenCalled();
});

it.each([
  "respawn",
  "no reads",
  "idle overlap",
  "master",
  "inode",
  "namespace",
  "ctime",
  "device",
  "TLS",
  "journal",
  "worker",
  "denial",
])("keeps recovery evidence on historical %s failure", async (fault) => {
  const { f, store, recover, journal } = await interruptedRollback(fault);
  f.request.mockImplementation(() => {
    handoff(f);
    if (fault === "respawn") f.state.onWait?.();
    if (fault === "no reads") f.state.reads -= 65536n;
    if (fault === "idle overlap") f.state.busy = false;
    if (fault === "master") f.state.masterStart = "9007199254740991";
    if (fault === "inode") f.state.file.ino++;
    if (fault === "namespace") f.state.privateMount = true;
    return "";
  });
  f.state.onRequest = (count) => {
    if (count !== 4) return;
    if (fault === "ctime") f.state.file.ctimeNs++;
    if (fault === "device") f.state.file.dev++;
    if (fault === "TLS")
      f.files.set(certificate, tls.certificate.toString() + "\n");
    if (fault === "journal")
      f.state.journal = {
        ...journal,
        phase: "rollback-reloading",
        rollbackGeneration: "f".repeat(64),
      };
    if (fault === "worker") f.state.worker = "127";
  };
  await expect(recover()).rejects.toThrow();
  expect(store.clear).not.toHaveBeenCalled();
  expect(f.state.journal).toMatchObject({ phase: "rollback-reloading" });
  expect(f.request).toHaveBeenCalledOnce();
  expect(f.transport.requests).toHaveLength(
    ["ctime", "device", "TLS", "journal", "worker", "denial"].includes(fault)
      ? 4
      : 0,
  );
});

it.each(["trusted", "missing echo"])(
  "runs the injected transaction with %s proof",
  async (fault) => {
    const f = fixture(false, fault);
    const { store } = reloadStore(f);
    const transaction = ingressReload(store, {
      ...f.host,
      lock: <T>(run: () => Promise<T>) => run(),
      checkCandidate: vi.fn(),
    });
    f.request.mockImplementation(() => {
      f.state.worker = String(Number(f.state.worker) + 1);
      return "";
    });
    if (fault === "trusted") {
      await expect(transaction.apply()).resolves.toBe("committed");
      expect(f.files.get(record.path)).toBe(next.ingressManagement);
      expect(store.clear).toHaveBeenCalledOnce();
      expect(f.transport.requests).toHaveLength(4);
    } else {
      await expect(transaction.apply()).rejects.toThrow(
        "Cannot verify loaded ingress template",
      );
      expect(f.files.get(config.path)).toBe(old);
      expect(f.files.get(record.path)).toBe(previous);
      expect(f.state.journal).toMatchObject({ phase: "rollback-reloading" });
      await expect(transaction.recover()).rejects.toThrow(
        "Cannot verify loaded ingress template",
      );
      expect(f.transport.requests).toHaveLength(3);
      expect(store.clear).not.toHaveBeenCalled();
      f.request.mockImplementation(() => handoff(f));
      await expect(transaction.recover()).resolves.toBe("restored");
      expect(f.transport.requests).toHaveLength(7);
      expect(store.clear).toHaveBeenCalledOnce();
      await expect(
        f.host.probe(custom, retry, "1.11.0-rc.2"),
      ).rejects.toThrow();
    }
  },
);

it.each(["commit", "rollback", "lost signal acknowledgement"])(
  "waits for the delayed worker and verified drain during %s",
  async (outcome) => {
    const f = fixture();
    const loaded = new Map([
      [125, outcome === "commit" ? candidateHash : originalHash],
      [126, originalHash],
    ]);
    const { transaction, probe, writes } = onlineTransaction(f, loaded);
    const waits: string[] = [];
    f.request.mockImplementation(() => {
      const oldWorker = f.state.worker;
      const replacement = String(Number(oldWorker) + 1);
      f.state.onWait = () => {
        waits.push(f.state.worker);
        if (f.state.worker === oldWorker) {
          f.state.worker += " " + replacement;
          f.state.draining = oldWorker;
        } else f.state.worker = replacement;
      };
      if (outcome === "lost signal acknowledgement" && oldWorker === "124") {
        f.state.worker = "124 125";
        throw new Error("lost");
      }
      if (oldWorker === "125") {
        f.state.reads += 65536n;
        f.state.busy = true;
        f.state.onWait = () => {
          waits.push(f.state.worker);
          f.state.worker = f.state.worker === "125" ? "125 126" : "126";
          f.state.busy = f.state.worker === "125 126";
        };
      }
      return "";
    });
    if (outcome === "commit") {
      await expect(transaction.apply()).resolves.toBe("committed");
      expect(waits).toEqual(["124", "124 125"]);
      expect(writes).toEqual([next.nginx]);
      expect(f.files.get(record.path)).toBe(next.ingressManagement);
    } else {
      await expect(transaction.apply()).rejects.toThrow(
        outcome === "rollback"
          ? "Unverified serving"
          : "Dedicated ingress reload failed",
      );
      expect(waits).toEqual([
        ...(outcome === "rollback" ? ["124"] : []),
        "124 125",
        "125",
        "125 126",
      ]);
      expect(writes).toEqual([next.nginx, old]);
      expect(f.files.get(record.path)).toBe(previous);
    }
    expect(probe).toHaveBeenCalledTimes(outcome === "rollback" ? 2 : 1);
    expect(f.state.journal).toBeNull();
  },
);

it("bounds unchanged workers in both directions and resumes a delayed rollback after restart", async () => {
  const f = fixture();
  const { transaction, probe, host } = onlineTransaction(f);
  await expect(transaction.apply()).rejects.toThrow("not replaced");
  expect(f.state.now).toBe(20000);
  expect(f.request).toHaveBeenCalledTimes(2);
  expect(probe).not.toHaveBeenCalled();
  expect(f.state.journal).toMatchObject({ phase: "rollback-reloading" });
  expect(await host.routeWorker(custom, "1.11.0-rc.2")).toBeNull();
  const restarted = onlineTransaction(f, new Map([[126, originalHash]]));
  f.state.onWait = () => {
    f.state.worker = f.state.worker === "124" ? "124 125" : "125";
  };
  f.request.mockImplementation(() => handoff(f));
  await expect(restarted.transaction.recover()).resolves.toBe("restored");
  expect(f.request).toHaveBeenCalledTimes(3);
  expect(restarted.probe).toHaveBeenCalledOnce();
  expect(f.state.journal).toBeNull();
});

it("retains a timed out overlap without polling systemd and resumes forward on restart", async () => {
  const f = fixture();
  await f.published();
  f.state.worker = "124 125";
  const first = onlineTransaction(f);
  const checks = f.state.reloadChecks;
  await expect(first.transaction.recover()).rejects.toThrow();
  expect(f.state.reloadChecks - checks).toBe(1);
  expect(f.state.now).toBe(10000);
  expect(first.probe).not.toHaveBeenCalled();
  expect(f.state.journal).toMatchObject({ phase: "reloading" });
  const restarted = onlineTransaction(f, new Map([[125, candidateHash]]));
  f.state.onWait = () => {
    f.state.worker = "125";
  };
  await expect(restarted.transaction.recover()).resolves.toBe("committed");
  expect(f.request).not.toHaveBeenCalled();
});

it("settles overlap that begins between the two pre-rollback readings", async () => {
  const f = fixture();
  await f.published();
  const read = f.source.journal;
  let reads = 0;
  f.source.journal = () => {
    if (++reads === 2) f.state.worker = "124 125";
    return read();
  };
  f.state.onWait = () => {
    f.state.worker = "125";
  };
  const settled = await f.host.inspect(false, "settle");
  expect(settled.generationSha256).toBe(
    (await f.host.inspect()).generationSha256,
  );
  expect(f.source.pause).toHaveBeenCalledOnce();
});

it("keeps the rollback intent through a stuck drain and verifies the survivor on restart", async () => {
  const f = fixture();
  const first = onlineTransaction(f);
  f.request.mockImplementation(() => {
    f.state.worker = f.state.worker === "124" ? "125" : "125 126";
    if (f.state.worker === "125 126") {
      f.state.reads += 65536n;
      f.state.busy = true;
    }
    return "";
  });
  await expect(first.transaction.apply()).rejects.toThrow("transition");
  expect(first.probe).toHaveBeenCalledOnce();
  expect(f.state.journal).toMatchObject({ phase: "rollback-reloading" });
  expect(f.state.now).toBe(10000);
  f.state.onWait = () => {
    f.state.worker = "126";
    f.state.busy = false;
  };
  f.request.mockImplementation(() => handoff(f));
  const restarted = onlineTransaction(f, new Map([[127, originalHash]]));
  await expect(restarted.transaction.recover()).resolves.toBe("restored");
  expect(restarted.probe).toHaveBeenCalledOnce();
  expect(f.request).toHaveBeenCalledTimes(3);
});

it.each([
  { worker: "124 124" },
  { worker: "124 125 126" },
  { worker: "125 126" },
  { worker: "124 125", parent: 1 },
  { worker: "124 125", title: "other child" },
  { worker: "124 125", listener: "999" },
  { worker: "124 125", override: true },
])("does not retry unverified overlap %j", async (fault) => {
  const f = fixture();
  await f.published();
  Object.assign(f.state, fault);
  const { transaction, probe } = onlineTransaction(f);
  await expect(transaction.recover()).rejects.toThrow();
  expect(f.source.pause).not.toHaveBeenCalled();
  expect(probe).not.toHaveBeenCalled();
  expect(f.request).not.toHaveBeenCalled();
  expect(f.state.journal).toMatchObject({ phase: "reloading" });
});

it.each(["master", "pid reuse", "journal", "unit", "worker", "deadline"])(
  "fails closed on %s changes during the transition",
  async (fault) => {
    const f = fixture();
    await f.published();
    f.state.worker = "124 125";
    f.state.onWait = () => {
      f.state.worker = "125";
      if (fault === "master") f.state.masterStart = "9007199254740991";
      if (fault === "pid reuse") f.state.workerStart = "9007199254740994";
      if (fault === "journal") f.state.journal = null;
      if (fault === "unit") f.properties.DropInPaths = ["override.conf"];
      if (fault === "worker") f.state.worker = "126";
      if (fault === "deadline") f.state.now += 12000;
    };
    await expect(f.host.inspect(false, "replace")).rejects.toThrow();
    expect(f.source.pause).toHaveBeenCalledOnce();
    expect(f.request).not.toHaveBeenCalled();
  },
);

it("passes a shrinking command timeout and stops even if the runner returns late", async () => {
  const f = fixture();
  const run = f.source.run.bind(f.source);
  f.source.run = (...args) => {
    const result = run(...args);
    f.state.now += 4500;
    return result;
  };
  await expect(f.host.inspect()).rejects.toThrow();
  expect(f.state.commands).toEqual([5000, 5000, 3000]);
  expect(f.request).not.toHaveBeenCalled();
});
