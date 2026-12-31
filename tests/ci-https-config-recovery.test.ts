import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeAll, expect, it, vi } from "vitest";
import { standaloneEnvironment } from "../deploy/ci/standalone-fixture.mjs";
import { rehearsalJournal } from "../deploy/ci/test-hosts/ingress-fixture.mjs";
import { reviewedPair } from "../deploy/ci/test-hosts/https-pair.mjs";
import {
  observeConfigRecovery,
  recoveryEvidence,
  recoveryIntent,
  requireHistoricalAccess,
  requireRejectedWorker,
  requireSampleInstallation,
  serviceProbe,
  requireRetainedDecision,
  stageConfigRecovery,
} from "../deploy/ci/test-hosts/https-config-recovery.mjs";
import { ingressReloadHost } from "../deploy/scripts/ingress-reload-host.mjs";
import {
  ingressReload,
  validateIngressReloadJournal,
} from "../deploy/scripts/ingress-reload.mjs";
import { disableIngressRecord } from "../packages/server-setup-core/src/ingress-management.mjs";
import {
  handoff,
  old,
  previous,
  reloadFixture,
} from "./fixtures/ingress-reload-host.js";
import { ingressService } from "../deploy/scripts/ingress-installation.mjs";
import {
  custom,
  fragment,
  online,
  snapshot,
  unit,
} from "./fixtures/online-ingress.js";
import { ingressTlsFixture } from "./fixtures/server-ingress.js";

const digest = (value: number | object) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

let tls: ReturnType<typeof ingressTlsFixture>;
beforeAll(() => {
  tls = ingressTlsFixture();
  return tls.cleanup;
});
const { config, record } = snapshot(custom);

it("preserves the live service checks and records only fixed probe names", () => {
  const { io, properties } = online();
  properties.InvocationID = Array(16).fill(1);
  properties.ControlPID = 0;
  const stages: string[] = [];
  const run = serviceProbe(io.run.bind(io), (name: string) =>
    stages.push(name),
  );
  const inspect = () => ingressService(run, config.path, false);
  expect(inspect()).toEqual({ pid: 123, invocation: "01".repeat(16) });
  properties.NeedDaemonReload = true;
  expect(inspect()).toBe(false);
  expect(stages.at(-1)).toBe("config-service-reload");
  properties.NeedDaemonReload = false;
  properties.ExecStartEx = [["private"]];
  expect(inspect()).toBe(false);
  expect(stages.at(-1)).toBe("config-service-start");
  expect(stages.join(" ")).not.toContain("private");
});

it("checks the live B pair before recording and the historical pair only after recovery", () => {
  const live = snapshot({
    ...custom,
    publicOrigin: "https://latex-renderer-ci.test:8443",
  });
  const pair = reviewedPair(live.ingress, old);
  requireSampleInstallation(live, 901, false);
  expect(() => requireSampleInstallation(live, 901, true)).toThrow();
  expect(() => requireSampleInstallation(live, 902, false)).toThrow();
  expect(() =>
    requireSampleInstallation(snapshot(custom), 901, false),
  ).toThrow();
  live.config.contents = pair.before.nginx;
  expect(() => requireSampleInstallation(live, 901, false)).toThrow();
  live.record.contents = pair.before.ingressManagement;
  requireSampleInstallation(live, 901, true);
  expect(() => requireSampleInstallation(live, 901, false)).toThrow();
  live.service.active = false;
  expect(() => requireSampleInstallation(live, 901, true)).toThrow();
});

it("only derives a new intent from the unused in-memory fixture and frozen pair", () => {
  const { journal } = rehearsalJournal(
    standaloneEnvironment(readFileSync(".env.example", "utf8")),
    901,
    "certificate",
    "key",
  );
  const pair = reviewedPair(journal.ingress, old);
  const worker = digest(123);
  const intent = recoveryIntent(journal, pair, worker);
  expect(intent).toEqual({
    ...journal,
    phase: "recording",
    previousGeneration: worker,
  });
  expect(journal.phase).toBe("committed");
  expect(() => recoveryIntent(intent, pair, worker)).toThrow();
  expect(() => recoveryIntent(journal, pair, "0".repeat(64))).toThrow();
  expect(() =>
    recoveryIntent(journal, { ...pair, before: pair.after }, worker),
  ).toThrow();
});

it("has no local seed or completion entry", async () => {
  const seed = vi.fn();
  await expect(
    stageConfigRecovery({
      target: {},
      slot: "",
      historical: "",
      journal: {},
      seed,
    }),
  ).rejects.toThrow("preparation failed");
  await expect(observeConfigRecovery("refs/heads/test", {})).rejects.toThrow(
    "evidence incomplete",
  );
  expect(seed).not.toHaveBeenCalled();
});

it("requires the unchanged historical refusal and observer on this boot", () => {
  const boot = "b".repeat(32);
  const expected = {
    boot,
    architecture: "amd64",
    commit: "a".repeat(40),
    archive: "sha256:" + digest(1),
    slot: digest(2),
  };
  const prefix = [
    { phase: "paused" },
    { phase: "ready" },
    {
      ...expected,
      phase: "applied",
      digest: expected.archive,
      mode: "classic",
      baseline: { tag: "v1.7.4" },
      policy: "complete",
      data: true,
      render: true,
    },
  ];
  const helper = {
    phase: "ingress-helper",
    boot,
    image: "debian",
    controller: "strict",
    runtime: "registered",
    updateRefusal: "rollback-incompatible",
    rollback: false,
    selected: true,
    candidate: true,
    proc: true,
    cgroup: true,
  };
  const observer = {
    phase: "ingress-observer",
    boot,
    profile: "completion-copy",
    proc: true,
    cgroup: true,
  };
  const records = [...prefix, helper, observer];
  requireHistoricalAccess(records, expected);
  for (const other of [
    records.slice(1),
    [...records, observer],
    [...prefix, observer, helper],
    [...prefix, { ...helper, updateRefusal: "host-unproven" }, observer],
    [...prefix, { ...helper, rollback: true }, observer],
    [...prefix, helper, { ...observer, boot: "a".repeat(32) }],
  ])
    expect(() => requireHistoricalAccess(other, expected)).toThrow();
  expect(() =>
    requireHistoricalAccess(records, { ...expected, slot: digest(3) }),
  ).toThrow();
});

// Keep the fixture's file map across new observers. Only persistence, procfs,
// commands and sockets are substitutes. Both recovery branches run unchanged.
async function recording(fault = "") {
  const f = reloadFixture(tls, false, fault);
  const journal = validateIngressReloadJournal({
    ...(await f.published()),
    phase: "recording",
  });
  f.state.journal = journal;
  f.files.set(record.path, journal.after.ingressManagement);
  const writes: string[] = [];
  const store = {
    journal: f.source.journal,
    saveJournal(value: unknown) {
      f.state.journal = value;
    },
    async replace(
      pair: { nginx?: string; ingressManagement?: string },
      guard: () => Promise<void>,
    ) {
      await guard();
      if (pair.nginx !== undefined) f.files.set(config.path, pair.nginx);
      if (pair.ingressManagement !== undefined)
        f.files.set(record.path, pair.ingressManagement);
      writes.push(...Object.keys(pair));
      if (writes.length === control.interrupt) throw new Error("interrupted");
    },
    clear: vi.fn(() => {
      f.state.journal = null;
    }),
  };
  const control = { interrupt: 0 };
  function recover(stopped = false) {
    Object.assign(
      f.properties,
      stopped
        ? { ActiveState: "inactive", SubState: "dead", MainPID: 0 }
        : { ActiveState: "active", SubState: "running", MainPID: 123 },
    );
    return ingressReload(store, {
      ...ingressReloadHost(f.source),
      lock: <T>(action: () => Promise<T>) => action(),
    }).recover(stopped);
  }
  f.request.mockImplementation(() => handoff(f));
  return { f, journal, store, writes, control, recover };
}

it("observes rejection of the unchanged worker and refuses an unrelated failure", async () => {
  const { f, journal } = await recording();
  await requireRejectedWorker(f.host, journal);
  expect(f.request).not.toHaveBeenCalled();
  expect(f.transport.connect).not.toHaveBeenCalled();
  await expect(
    requireRejectedWorker(
      { ...f.host, probe: vi.fn().mockRejectedValue(new Error("other")) },
      journal,
    ),
  ).rejects.toThrow();
  f.state.worker = "125";
  await expect(requireRejectedWorker(f.host, journal)).rejects.toThrow();
});

it("recovers both renamed files after a bad live challenge and proves the historical handoff", async () => {
  const { f, writes, store, recover } = await recording("wrong echo");
  f.state.worker = "125";
  await expect(recover()).resolves.toBe("restored");
  expect(writes).toEqual(["ingressManagement", "nginx"]);
  expect(f.files.get(config.path)).toBe(old);
  expect(f.files.get(record.path)).toBe(previous);
  expect(f.request).toHaveBeenCalledExactlyOnceWith(["reload", unit]);
  expect(f.state.worker).toBe("126");
  expect(f.transport.tlsConnect).toHaveBeenCalledTimes(7);
  expect(store.clear).toHaveBeenCalledOnce();
  await expect(recover()).resolves.toBe("idle");
  expect(f.request).toHaveBeenCalledOnce();
});

it.each([0, 1, 2])(
  "reopens after %i restoration renames without signalling while stopped",
  async (interrupt) => {
    const { f, control, writes, store, recover } = await recording();
    control.interrupt = interrupt;
    if (interrupt) {
      await expect(recover(true)).rejects.toThrow("interrupted");
      expect(f.state.journal).toMatchObject({
        phase: interrupt === 1 ? "restoring-record" : "restoring",
      });
    }
    await expect(recover(true)).resolves.toBe("pending-health");
    await expect(recover(true)).resolves.toBe("pending-health");
    expect(writes).toEqual(["ingressManagement", "nginx"]);
    expect(f.files.get(config.path)).toBe(old);
    expect(f.files.get(record.path)).toBe(previous);
    expect(f.state.journal).toMatchObject({ phase: "restoring" });
    expect(f.request).not.toHaveBeenCalled();
    expect(f.transport.connect).not.toHaveBeenCalled();
    expect(store.clear).not.toHaveBeenCalled();
    f.state.worker = "130";
    await expect(recover()).resolves.toBe("restored");
    expect(f.state.worker).toBe("131");
    expect(f.transport.tlsConnect).toHaveBeenCalledTimes(4);
    expect(f.state.journal).toBeNull();
    await expect(recover()).resolves.toBe("idle");
    expect(f.request).toHaveBeenCalledOnce();
  },
);

it.each(["tls", "health", "denial", "fallback"])(
  "keeps the rollback intent on %s failure",
  async (fault) => {
    const { f, store, recover } = await recording(fault);
    await recover(true);
    await expect(recover()).rejects.toThrow();
    expect(f.state.journal).toMatchObject({ phase: "rollback-reloading" });
    expect(store.clear).not.toHaveBeenCalled();
    expect(f.files.get(config.path)).toBe(old);
    expect(f.files.get(record.path)).toBe(previous);
  },
);

it("requires a fresh handoff on transaction retry after an interrupted response", async () => {
  const { f, recover } = await recording();
  await recover(true);
  f.state.onRequest = () => {
    throw new Error("lost response");
  };
  await expect(recover()).rejects.toThrow();
  expect(f.state.journal).toMatchObject({ phase: "rollback-reloading" });
  f.state.onRequest = undefined;
  await expect(recover()).resolves.toBe("restored");
  expect(f.request).toHaveBeenCalledTimes(2);
  expect(f.state.worker).toBe("126");
});

it("never rolls back a durable commit on a failing health check", async () => {
  const { f, recover, journal, writes } = await recording("tls");
  const committed = { ...journal, phase: "committed" };
  f.state.journal = committed;
  await expect(recover(true)).resolves.toBe("pending-health");
  f.state.worker = "125";
  await expect(recover()).rejects.toThrow();
  expect(f.state.journal).toBe(committed);
  expect(writes).toEqual([]);
  expect(f.request).not.toHaveBeenCalled();
});

it.each([
  "config",
  "record",
  "missing",
  "disabled",
  "unit",
  "override",
  "unsafe read",
])("preserves %s drift during restoration", async (change) => {
  const { f, control, writes, recover } = await recording();
  control.interrupt = 1;
  await expect(recover(true)).rejects.toThrow("interrupted");
  if (change === "config") f.files.set(config.path, old + " ");
  if (change === "record") f.files.set(record.path, previous + " ");
  if (change === "missing") f.files.set(record.path, null);
  if (change === "disabled")
    f.files.set(record.path, disableIngressRecord(previous, "d".repeat(64)));
  if (change === "unit") f.files.set(fragment, "changed");
  if (change === "override") f.state.override = true;
  if (change === "unsafe read") f.files.delete(config.path);
  const files = new Map(f.files);
  const saved = f.state.journal;
  for (const stopped of [true, false]) {
    await expect(recover(stopped)).rejects.toThrow();
    expect(f.state.journal).toBe(saved);
    expect(f.files).toEqual(files);
    expect(writes).toEqual(["ingressManagement"]);
    expect(f.request).not.toHaveBeenCalled();
  }
});

it("leaves operator changes intact before the first recovery write", async () => {
  const { f, recover, writes, journal } = await recording();
  for (const value of [
    null,
    disableIngressRecord(journal.after.ingressManagement, "d".repeat(64)),
  ]) {
    f.files.set(record.path, value);
    await expect(recover(true)).rejects.toThrow();
    expect(f.files.get(record.path)).toBe(value);
    expect(f.state.journal).toBe(journal);
  }
  expect(writes).toEqual([]);
  expect(f.request).not.toHaveBeenCalled();
});

it("only accepts the canonical restored envelope for the same interrupted pair", async () => {
  const { journal } = await recording();
  const worker: unknown = journal.previousGeneration;
  assert(typeof worker === "string");
  const pending = {
    worker: worker,
    journal: digest(journal),
  };
  const saved = { ...journal, phase: "restoring" };
  const envelope = {
    journal: saved,
    sha256: digest(saved),
    continuity: { version: 1, decision: "restored", proof: "a".repeat(64) },
  };
  const bytes = JSON.stringify(envelope) + "\n";
  expect(requireRetainedDecision(bytes, pending)).toMatch(/^[a-f0-9]{64}$/);
  for (const change of [
    { sha256: digest(journal) },
    { journal },
    { continuity: undefined },
    { continuity: { ...envelope.continuity, decision: "committed" } },
    { extra: true },
  ])
    expect(() =>
      requireRetainedDecision(
        JSON.stringify({ ...envelope, ...change }) + "\n",
        pending,
      ),
    ).toThrow();
  expect(() =>
    requireRetainedDecision(bytes, { ...pending, journal: "b".repeat(64) }),
  ).toThrow();
});

it.each(["amd64", "arm64"])(
  "binds %s evidence to one re-created lock and a live replacement in the same service",
  (architecture) => {
    const id = (n: number) => digest(n);
    const pending = {
      architecture,
      phase: "recording",
      failure: "unchanged-worker",
      recoveryOnly: true,
      published: false,
      qualified: false,
      commit: "a".repeat(40),
      archive: "sha256:" + id(1),
      slot: id(2),
      application: id(3),
      boot: "a".repeat(32),
      lock: id(4),
      master: id(5),
      worker: id(6),
      files: id(7),
      peer: id(8),
      config: id(9),
      record: id(10),
      oldConfig: id(11),
      oldRecord: id(12),
      journal: id(13),
      privateKey: "secret",
    };
    const started = {
      boot: "b".repeat(32),
      lock: id(14),
      master: id(15),
      worker: id(16),
      files: id(17),
      peer: id(8),
      config: id(11),
      record: id(12),
      journal: id(18),
    };
    const finished = {
      ...started,
      worker: id(19),
      journal: null,
      application: id(3),
      routes: true,
      scheduled: true,
    };
    const result = recoveryEvidence(pending, started, finished);
    expect(result).toMatchObject({
      architecture,
      recoveryOnly: true,
      qualified: false,
      published: false,
      applicationRollbackProven: false,
    });
    expect(JSON.stringify(result)).not.toContain("secret");
    for (const change of [
      { boot: pending.boot },
      { lock: pending.lock },
      { master: pending.master },
      { worker: pending.worker },
      { worker: started.worker },
      { files: id(20) },
      { peer: id(21) },
      { config: pending.config },
      { record: pending.record },
      { application: id(22) },
      { journal: started.journal },
      { routes: false },
      { scheduled: false },
    ])
      expect(() =>
        recoveryEvidence(pending, started, { ...finished, ...change }),
      ).toThrow();
    for (const change of [
      { qualified: true },
      { published: true },
      { boot: started.boot },
      { lock: started.lock },
      { worker: "" },
      { journal: started.journal },
      { oldRecord: pending.record },
    ])
      expect(() =>
        recoveryEvidence({ ...pending, ...change }, started, finished),
      ).toThrow();
  },
);
