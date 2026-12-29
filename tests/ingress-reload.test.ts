import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  ingressReload,
  validateIngressReloadJournal,
} from "../deploy/scripts/ingress-reload.mjs";
import {
  decodeIngressManagementRecord,
  disableIngressRecord,
  generateManagedIngressFiles,
  matchingIngressRecord,
} from "../packages/server-setup-core/src/ingress-management.mjs";

const custom = {
  format: 1,
  mode: "standalone",
  publicOrigin: "https://localhost:8443",
  accessScope: "local",
  tlsProvider: "custom",
  listenAddress: "127.0.0.1",
};
const automatic = {
  ...custom,
  publicOrigin: "https://10-0-0-2.lan.example",
  accessScope: "lan",
  tlsProvider: "automatic",
  listenAddress: "10.0.0.2",
  allowedNetworks: ["10.0.0.0/24"],
  lanHttps: {
    format: 1,
    issuerId: "local",
    termsAccepted: true,
    provider: {
      format: 1,
      provider: "akebi-local-acme",
      serverOrigin: "https://ca.example",
      lanDomain: "lan.example",
      address: "10.0.0.2",
      port: 443,
      keylessFallback: false,
    },
  },
};
type Files = { nginx: string; ingressManagement: string };
type Journal = {
  phase: string;
  rollbackGeneration?: string;
  before: Files;
  after: Files;
};
const unit = "latex-renderer-ingress.service";
const oldGeneration = "a".repeat(64);

function fixture(ingress = custom) {
  const nginx = readFileSync(
    new URL(
      `./fixtures/ingress-v1.11.0-rc.2-${ingress.tlsProvider}.conf`,
      import.meta.url,
    ),
    "utf8",
  );
  const ingressManagement = matchingIngressRecord(ingress, nginx);
  if (!ingressManagement) throw new Error("Unrecognized fixture");
  const before = { nginx, ingressManagement };
  const after = generateManagedIngressFiles(ingress);
  const state = {
    files: { ...before },
    journal: null as Journal | null,
    serving: before,
    generation: oldGeneration,
    tls: "b".repeat(64),
    active: true,
    manual: false,
    trusted: true,
    coverage: "verified",
    proof: {} as Record<string, unknown>,
    hook: undefined as ((event: string) => void) | undefined,
    crash: "",
    offline: false,
  };
  const events: string[] = [];
  let locked = false;
  function available() {
    expect(locked).toBe(true);
    if (state.offline) throw new Error("Interrupted");
  }
  function event(name: string) {
    available();
    events.push(name);
    state.hook?.(name);
    // Simulate loss of the entire process, including error handling.
    if (state.crash === name) {
      state.offline = true;
      throw new Error("Interrupted");
    }
  }
  const store = {
    journal() {
      available();
      return structuredClone(state.journal);
    },
    saveJournal(value: Journal) {
      event("saving:" + value.phase);
      state.journal = structuredClone(value);
      event(value.phase);
    },
    async replace(files: Partial<Files>, check: () => Promise<void>) {
      const slot = files.nginx === undefined ? "ingressManagement" : "nginx";
      expect(Object.keys(files)).toEqual([slot]);
      const name = (files[slot] === before[slot] ? "old:" : "new:") + slot;
      event("staged:" + name);
      await check();
      Object.assign(state.files, files);
      event(name);
    },
    clear() {
      event("clearing");
      state.journal = null;
      event("cleared");
    },
  };
  const host = {
    async lock<T>(operation: () => Promise<T>) {
      expect(locked).toBe(false);
      locked = true;
      try {
        return await operation();
      } finally {
        locked = false;
      }
    },
    inspect() {
      available();
      const path = "/etc/latex-renderer/ingress-nginx.conf";
      const file = { uid: 0, type: "regular", nlink: 1, parentsVerified: true };
      return {
        ingress,
        environment: "unrelated-secret",
        privateKey: "private-pem",
        tlsSha256: state.tls,
        generationSha256: state.generation,
        rendererGid: 901,
        manualOverride: state.manual,
        service: {
          unit,
          configPath: path,
          verified: state.trusted,
          active: state.active,
        },
        config: {
          ...file,
          path,
          gid: 901,
          mode: 0o640,
          contents: state.files.nginx,
        },
        record: {
          ...file,
          path: "/etc/latex-renderer/ingress-management.json",
          gid: 0,
          mode: 0o600,
          contents: state.files.ingressManagement,
        },
      };
    },
    checkCandidate() {
      expect(state.journal?.before).toEqual(before);
      expect(state.files).toEqual(before);
      event("candidate");
    },
    checkLanBridge() {
      event("bridge");
      return { coverage: state.coverage };
    },
    reload(name: string) {
      expect(name).toBe(unit);
      const old = state.files.nginx === before.nginx;
      state.serving = old ? before : after;
      state.generation = (
        old ? (state.generation === "d".repeat(64) ? "e" : "d") : "c"
      ).repeat(64);
      event(old ? "reload:old" : "reload:new");
    },
    probe(_review: unknown, challenge: string, template: string) {
      const old = state.serving === before;
      expect(template).toBe(
        state.journal?.phase === "rollback-reloading"
          ? "1.11.0-rc.2"
          : "1.13.0",
      );
      event(old ? "probe:old" : "probe:new");
      return {
        challenge,
        generationSha256: state.generation,
        configSha256: decodeIngressManagementRecord(
          state.serving.ingressManagement,
        ).configSha256,
        routesVerified: true,
        ...(old ? {} : state.proof),
      };
    },
  };
  const open = () => ingressReload(store, host);
  async function interrupt(at: string) {
    state.crash = at;
    await expect(open().apply()).rejects.toThrow("Interrupted");
    expect(state.offline).toBe(true);
    state.crash = "";
    state.offline = false;
    events.length = 0;
  }
  return { open, interrupt, events, state, before, after };
}

it("checks both LAN paths, reloads only ingress and records success last", async () => {
  const { open, state, events, after } = fixture(automatic);
  await expect(open().apply()).resolves.toBe("committed");
  expect(
    events.filter(
      (event) => !event.includes("saving:") && !event.includes("staged:"),
    ),
  ).toEqual([
    "prepared",
    "candidate",
    "bridge",
    "publishing",
    "new:nginx",
    "reloading",
    "reload:new",
    "bridge",
    "probe:new",
    "recording",
    "new:ingressManagement",
    "committed",
    "clearing",
    "cleared",
  ]);
  expect(state.files).toEqual(after);
  events.length = 0;
  await expect(open().apply()).resolves.toBe("unchanged");
  expect(events).toEqual([]);
});

it.each([
  "disabled",
  "unmanaged",
  "inactive",
  "override",
  "untrusted",
  "missing TLS",
])("rejects %s before staging", async (fault) => {
  const { open, state, events } = fixture();
  if (fault === "disabled")
    state.files.ingressManagement = disableIngressRecord(
      state.files.ingressManagement,
      oldGeneration,
    );
  if (fault === "unmanaged") state.files.nginx += "# edit";
  if (fault === "inactive") state.active = false;
  if (fault === "override") state.manual = true;
  if (fault === "untrusted") state.trusted = false;
  if (fault === "missing TLS") state.tls = "";
  await expect(open().apply()).rejects.toThrow();
  expect(events).toEqual([]);
});

it.each(["candidate", "bridge", "staged:new:nginx"])(
  "leaves the running service alone on failure at %s",
  async (at) => {
    const { open, state, events, before } = fixture(automatic);
    if (at === "bridge") state.coverage = "unverified";
    else
      state.hook = (name) => {
        if (name === at) throw new Error("failed");
      };
    await expect(open().apply()).rejects.toThrow();
    expect(state.files).toEqual(before);
    expect(state.journal).toBeNull();
    expect(events).not.toContain("new:nginx");
    expect(events).not.toContain("reload:old");
  },
);

it.each(["config", "policy", "tls", "worker", "unit", "origin"])(
  "rechecks %s at the last instant before publication",
  async (change) => {
    const review = { ...custom };
    const { open, state, events } = fixture(review);
    state.hook = (name) => {
      if (name !== "publishing") return;
      if (change === "config") state.files.nginx += "# edit";
      if (change === "policy") state.manual = true;
      if (change === "tls") state.tls = "1".repeat(64);
      if (change === "worker") state.generation = "2".repeat(64);
      if (change === "unit") state.trusted = false;
      if (change === "origin") review.publicOrigin = "https://localhost:8444";
    };
    await expect(open().apply()).rejects.toThrow("outside transaction");
    expect(state.journal?.phase).toBe("publishing");
    expect(events.at(-1)).toBe("publishing");
  },
);

it.each([
  { routesVerified: false },
  { generationSha256: oldGeneration },
  { configSha256: "f".repeat(64) },
  { challenge: "cached" },
  { generationSha256: "e".repeat(64) },
])(
  "restores and verifies the old generation on insufficient proof %j",
  async (proof) => {
    const { open, state, events, before } = fixture();
    state.proof = proof;
    await expect(open().apply()).rejects.toThrow();
    expect(events).not.toContain("new:ingressManagement");
    expect(events.slice(-7)).toEqual([
      "old:nginx",
      "saving:rollback-reloading",
      "rollback-reloading",
      "reload:old",
      "probe:old",
      "clearing",
      "cleared",
    ]);
    expect(state.files).toEqual(before);
    expect(state.serving).toBe(before);
  },
);

it.each([
  ["prepared", "unchanged"],
  ["candidate", "unchanged"],
  ["publishing", "unchanged"],
  ["staged:new:nginx", "unchanged"],
  ["new:nginx", "restored"],
  ["reloading", "restored"],
  ["reload:new", "committed"],
  ["probe:new", "committed"],
  ["recording", "committed"],
  ["staged:new:ingressManagement", "committed"],
  ["new:ingressManagement", "committed"],
  ["committed", "committed"],
  ["clearing", "committed"],
  ["cleared", "idle"],
])(
  "recovers after interruption at %s and then becomes idle",
  async (at, result) => {
    const { open, interrupt, events, state, before, after } = fixture();
    await interrupt(at);
    if (state.journal) await expect(open().apply()).rejects.toThrow("Recover");
    await expect(open().recover()).resolves.toBe(result);
    const expected =
      result === "committed" || result === "idle" ? after : before;
    expect(state.files).toEqual(expected);
    expect(state.serving).toEqual(expected);
    if (result === "unchanged") expect(events).toEqual(["clearing", "cleared"]);
    if (result === "committed") expect(events).toContain("probe:new");
    if (result === "restored") expect(events).toContain("probe:old");
    events.length = 0;
    await expect(open().recover()).resolves.toBe("idle");
    expect(events).toEqual([]);
  },
);

it.each([
  "new:nginx",
  "saving:reloading",
  "reloading",
  "reload:new",
  "new:ingressManagement",
  "saving:committed",
])(
  "rolls back failed writes or reload at %s even after a rename",
  async (at) => {
    const { open, state, before, events } = fixture();
    state.hook = (name) => {
      if (name === at) throw new Error("I/O failure");
    };
    await expect(open().apply()).rejects.toThrow("I/O failure");
    expect(state.files).toEqual(before);
    expect(state.journal).toBeNull();
    expect(events).toContain("probe:old");
  },
);

it.each([
  "restoring-record",
  "old:ingressManagement",
  "restoring",
  "old:nginx",
  "saving:rollback-reloading",
  "rollback-reloading",
  "reload:old",
  "probe:old",
])(
  "resumes interrupted rollback at %s without publishing again",
  async (at) => {
    const { open, interrupt, state, before, events } = fixture();
    state.hook = (name) => {
      if (name === "new:ingressManagement")
        throw new Error("lost acknowledgement");
    };
    await interrupt(at);
    await expect(open().recover()).resolves.toBe("restored");
    expect(events).not.toContain("reload:new");
    expect(events.filter((name) => name === "reload:old")).toHaveLength(1);
    expect(events).toContain("probe:old");
    expect(state.files).toEqual(before);
    await expect(open().recover()).resolves.toBe("idle");
  },
);

it("keeps rollback evidence until the previous service passes a fresh probe", async () => {
  const { open, state, before } = fixture();
  state.proof = { routesVerified: false };
  state.hook = (name) => {
    if (name === "probe:old") throw new Error("old service unavailable");
  };
  await expect(open().apply()).rejects.toThrow("old service unavailable");
  expect(state.files).toEqual(before);
  expect(state.journal).toMatchObject({
    phase: "rollback-reloading",
    rollbackGeneration: "c".repeat(64),
  });
  state.hook = undefined;
  await expect(open().recover()).resolves.toBe("restored");
});

it("rejects a forward signal without replacement before requesting proof", async () => {
  const { open, state, events, before } = fixture();
  state.hook = (name) => {
    if (name === "reload:new") state.generation = oldGeneration;
  };
  await expect(open().apply()).rejects.toThrow("not replaced");
  expect(events).not.toContain("probe:new");
  expect(events).toContain("probe:old");
  expect(state.files).toEqual(before);
  expect(state.journal).toBeNull();
});

it("keeps the rollback binding when a successful signal leaves the same worker", async () => {
  const { open, state, events, before } = fixture();
  state.proof = { routesVerified: false };
  state.hook = (name) => {
    if (name === "reload:old") state.generation = "c".repeat(64);
  };
  await expect(open().apply()).rejects.toThrow("not replaced");
  const saved = structuredClone(state.journal);
  expect(saved).toMatchObject({
    phase: "rollback-reloading",
    rollbackGeneration: "c".repeat(64),
  });
  await expect(open().recover()).rejects.toThrow("not replaced");
  expect(state.files).toEqual(before);
  expect(state.journal).toEqual(saved);
  expect(events).not.toContain("probe:old");
  events.length = 0;
  state.generation = "f".repeat(64);
  await expect(open().recover()).resolves.toBe("restored");
  expect(events).toEqual([
    "saving:rollback-reloading",
    "rollback-reloading",
    "reload:old",
    "probe:old",
    "clearing",
    "cleared",
  ]);
});

it("vetoes worker drift while persisting the rollback signal intent", async () => {
  const { open, state, events, after } = fixture();
  state.proof = { routesVerified: false };
  state.hook = (name) => {
    if (name === "rollback-reloading") state.generation = "e".repeat(64);
  };
  await expect(open().apply()).rejects.toThrow("outside transaction");
  expect(state.journal?.rollbackGeneration).toBe("c".repeat(64));
  expect(events).not.toContain("reload:old");
  expect(events).not.toContain("probe:old");
  // Rebinding must still reject a worker serving the candidate after reload.
  state.hook = (name) => {
    if (name === "reload:old") state.serving = after;
  };
  await expect(open().recover()).rejects.toThrow("Unverified serving");
  expect(state.journal?.rollbackGeneration).toBe("e".repeat(64));
  expect(events).not.toContain("clearing");
  events.length = 0;
  state.hook = undefined;
  await expect(open().recover()).resolves.toBe("restored");
  expect(events.indexOf("reload:old")).toBeGreaterThan(-1);
  expect(events.indexOf("probe:old")).toBeGreaterThan(
    events.indexOf("reload:old"),
  );
});

it("retains a durable commit when its acknowledgement fails", async () => {
  const { open, state, events, after } = fixture();
  state.hook = (name) => {
    if (name === "committed") throw new Error("lost acknowledgement");
  };
  await expect(open().apply()).rejects.toThrow("lost acknowledgement");
  expect(state.files).toEqual(after);
  expect(state.journal?.phase).toBe("committed");
  await expect(open().recover()).resolves.toBe("committed");
  expect(events).not.toContain("reload:old");
});

it.each(["reload:new", "new:ingressManagement", "committed"])(
  "separates stopped boot repair at %s from later health checks",
  async (at) => {
    const { open, interrupt, events, state, before, after } = fixture();
    await interrupt(at);
    await expect(open().recover(true)).rejects.toThrow();
    state.active = false;
    await expect(open().recover(true)).resolves.toBe("pending-health");
    await expect(open().recover(true)).resolves.toBe("pending-health");
    expect(events.some((name) => /^(probe|reload|bridge)/.test(name))).toBe(
      false,
    );
    expect(state.files).toEqual(at === "committed" ? after : before);
    state.active = true;
    await expect(open().recover()).resolves.toBe(
      at === "committed" ? "committed" : "restored",
    );
    expect(state.journal).toBeNull();
  },
);

it.each(["reload:new", "new:ingressManagement", "committed"])(
  "requires fresh proof on recovery at %s and respects durable commit",
  async (at) => {
    const { open, interrupt, state, before, after } = fixture();
    await interrupt(at);
    state.proof = { challenge: "stale" };
    if (at === "committed") {
      await expect(open().recover()).rejects.toThrow("Unverified");
      expect(state.files).toEqual(after);
      expect(state.journal?.phase).toBe("committed");
    } else {
      await expect(open().recover()).resolves.toBe("restored");
      expect(state.files).toEqual(before);
    }
  },
);

it.each([
  "staged:new:ingressManagement",
  "staged:old:nginx",
  "probe:old",
  "committed",
])("preserves external record changes and the journal at %s", async (at) => {
  const { open, state, events } = fixture();
  if (at.includes("old")) state.proof = { routesVerified: false };
  state.hook = (name) => {
    if (name === at) state.files.ingressManagement = "operator edit";
  };
  await expect(open().apply()).rejects.toThrow("outside transaction");
  const saved = structuredClone(state.journal);
  expect(saved).not.toBeNull();
  events.length = 0;
  await expect(open().recover()).rejects.toThrow("outside transaction");
  expect(events).toEqual([]);
  expect(state.journal).toEqual(saved);
  expect(state.files.ingressManagement).toBe("operator edit");
});

it("rejects even known bytes when the phase rules them out", async () => {
  const { open, interrupt, events, state, after } = fixture();
  await interrupt("prepared");
  state.files = after;
  await expect(open().recover()).rejects.toThrow("outside transaction");
  expect(events).toEqual([]);
  expect(state.journal?.phase).toBe("prepared");
});

it("does not claim a concurrent replacement when the bridge vetoed publication", async () => {
  const { open, state, events, after } = fixture(automatic);
  state.hook = (name) => {
    if (name === "bridge") {
      state.files.nginx = after.nginx;
      state.coverage = "unverified";
    }
  };
  await expect(open().apply()).rejects.toThrow("outside transaction");
  await expect(open().recover()).rejects.toThrow("outside transaction");
  expect(state.files.nginx).toBe(after.nginx);
  expect(events.at(-1)).toBe("bridge");
  expect(state.journal?.phase).toBe("prepared");
});

it("leaves a post-reload configuration edit untouched across recovery", async () => {
  const { open, state, events, before } = fixture();
  state.hook = (name) => {
    if (name === "probe:new") state.files.nginx = "# maintained locally";
  };
  await expect(open().apply()).rejects.toThrow("outside transaction");
  await expect(open().recover()).rejects.toThrow("outside transaction");
  expect(state.files).toEqual({ ...before, nginx: "# maintained locally" });
  expect(state.journal?.phase).toBe("reloading");
  expect(events.at(-1)).toBe("probe:new");
});

it("keeps unrelated secrets out and rejects malformed or substituted snapshots", async () => {
  const { open, interrupt, state, events, before, after } = fixture();
  await interrupt("new:nginx");
  const saved = state.journal;
  if (!saved) throw new Error("Missing journal");
  expect(JSON.stringify(saved)).not.toMatch(/private-pem|unrelated-secret/);
  for (const patch of [
    { format: 2 },
    { kind: "ingress" },
    { phase: "constructor" },
    { previousGeneration: ["a".repeat(64)] },
    { rollbackGeneration: oldGeneration },
    { phase: "rollback-reloading" },
    { phase: "rollback-reloading", rollbackGeneration: "invalid" },
    { tlsSha256: null },
    { units: [unit] },
    { before: { ...before, privateKey: "bad" } },
    { before: { ...before, nginx: before.nginx + "# edit" } },
    { before: { ...before, ingressManagement: after.ingressManagement } },
    { after: before },
    { after: { ...after, nginx: after.nginx + "# edit" } },
  ]) {
    state.journal = { ...saved, ...patch };
    expect(() => validateIngressReloadJournal(state.journal)).toThrow();
    await expect(open().recover()).rejects.toThrow();
    expect(state.journal).toEqual({ ...saved, ...patch });
  }
  expect(events).toEqual([]);
});
