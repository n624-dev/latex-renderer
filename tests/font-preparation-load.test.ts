import { loadRuntime, reader, start } from "./helpers/font-load-reader.js";
import * as recovery from "../apps/renderer-worker/src/font-recovery.js";
import {
  fontPreparationLoadUnderLease,
  type PreparationLoadClaim,
} from "../apps/renderer-worker/src/font-preparation-load.js";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { serialize } from "node:v8";
import { join } from "node:path";
import { localFontPreparationScopes } from "../packages/contracts/src/index.js";
import { RendererDatabase } from "@latex-renderer/database";
import {
  acquirePreparationLoad,
  fontSupplyGeneration,
  inspectionFrame,
  preparationCandidate,
  presentPreparationLease,
  readRemotePreparationCommit,
  readLocalPreparationCommit,
  type PreparationWorkerGrant,
  startPreparationApi,
  type PreparationGrant,
  type PreparationRequest,
} from "@latex-renderer/database/font-handoff";
import { sha256Hex } from "@latex-renderer/shared";
import { expect, it, onTestFinished, vi } from "vitest";
import { fontInspectionSchema } from "../packages/contracts/src/font-supply.js";
import {
  prepareDurableFonts,
  type Observations,
} from "../packages/renderer-core/src/durable-font-preparation.js";
import type { PreparationLoadCheck } from "../packages/renderer-core/src/font-preparation-load.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import { defined } from "./helpers/assert-defined.js";
import { blob, registration } from "./helpers/font-evidence.js";
import { record } from "./helpers/font-review.js";

async function fixture(
  collection = false,
  engine: "lualatex" | "xelatex" = "lualatex",
) {
  const storageRoot = mkdtempSync(join(tmpdir(), "preparation-load-"));
  const db = new RendererDatabase(join(storageRoot, "renderer.db"));
  onTestFinished(() => {
    db.close();
    rmSync(storageRoot, { recursive: true, force: true });
  });
  db.migrate();
  const actor = { type: "user", id: "alice", userId: "alice" };
  db.users.insertInvitation({
    id: "alice",
    displayName: "Alice",
    role: "user",
    createdBy: "test",
    timestamp: "date",
  });
  const directory = join(storageRoot, "fonts");
  mkdirSync(directory);
  const prior = registration();
  if (collection) {
    const faces = fontInspectionSchema.shape.faces.parse(
      JSON.parse(prior.faces),
    );
    prior.filename = "Pair.ttc";
    prior.faces = JSON.stringify([
      ...faces,
      {
        ...defined(faces[0]),
        index: 1,
        family: "Second",
        postScriptName: "Second-Regular",
      },
    ]);
  }
  db.fonts.reserve(prior);
  db.fonts.finish(prior.id, "ready");
  writeFileSync(join(directory, prior.sha256), "output");
  const selected = [{ id: prior.id, output: blob("output") }];
  const texts = [
    "Licence\n",
    "Declaration for " + prior.id,
    "Notice",
    "Zulu",
    "Alpha",
  ];
  const blobs = new Map(
    texts.map((text) => [sha256Hex(text), Buffer.from(text)]),
  );
  // Deliberately reverse filename order. The two registrations share evidence.
  const faces = fontInspectionSchema.shape.faces.parse(JSON.parse(prior.faces));
  const reviews = ["Zulu", "Alpha"].map((name) => {
    const { entry } = record(false);
    entry.filename = name + ".ttf";
    entry.source.itemId = name.toLowerCase();
    entry.original = entry.source.artifact = blob(name);
    entry.engines = ["lualatex", "xelatex"];
    Object.assign(defined(entry.faces[0]), {
      family: name,
      postScriptName: name,
    });
    defined(entry.license).rights.subsetPdf = "allow";
    const inspection = fontInspectionSchema.parse({
      original: entry.original,
      output: entry.original,
      filename: entry.filename,
      unpack: null,
      faces: [{ ...defined(faces[0]), ...entry.faces[0] }],
    });
    return {
      entry,
      inspection,
      archive: false,
      output: entry.original,
      chargedBytes: 8192,
    };
  });
  const runtimeDigest = "sha256:" + sha256Hex("runtime");
  const state: Observations = {
    actor,
    selected,
    administrator: false,
    scopes: new Set([
      "render:create",
      "render:project:read",
      "render:fonts:read",
      "render:fonts:write",
    ]),
    phase: "preparation",
    origin: "document",
    inputDigest: sha256Hex("document"),
    runtimeDigest,
    scope: "private",
    thirdParty: false,
    outputs: ["pdf"],
    enabledSources: ["github-releases"],
    report: {
      engine,
      truncated: false,
      unavailable: [],
      selectionIssues: [],
      candidates: [],
      items: reviews.map(({ entry }, i) => ({
        path: "main.tex",
        line: i + 1,
        command: "\\setmainfont",
        name: defined(entry.faces[0]).family,
        status: "missing",
        runtime: "not_found",
        candidates: [],
      })),
    },
    local: {
      runtimeDigest,
      requests: new Map(
        reviews.map(({ entry }, index) => [
          index,
          { catalogue: { complete: true, entries: [entry] } },
        ]),
      ),
    },
    reviewed: (pin) =>
      reviews.find(({ entry }) => entry.source.itemId === pin.itemId),
  };
  const files = reviews.map(({ inspection }) => ({
    inspection,
    member: null,
    frame: Buffer.from(
      inspectionFrame("ttf", inspection.output, inspection.faces),
    ),
  }));
  const controller = new AbortController();
  const approval = {
    preparationId: "prepare",
    actor: { ...actor },
    selected: structuredClone(selected),
    planDigest: "",
    expiresAt: Date.now() + 60000,
  };
  const check = vi.fn<PreparationLoadCheck["check"]>(() => Promise.resolve());
  const loadCheck: PreparationLoadCheck = { current: () => approval, check };
  const owner = {
    db,
    storageRoot,
    maxUserStorageBytes: 1024 ** 2,
    current: () => state,
    inspect: () => Promise.resolve({ files, blobs }),
    loadCheck,
  };
  const preview = await prepareDurableFonts(
    "prepare",
    owner,
    controller.signal,
  );
  if (typeof preview === "string") throw new Error(preview);
  approval.planDigest = preview.digest;
  const confirm = () => preview.confirm(actor, preview.digest);
  const rows = () =>
    db.raw
      .prepare(
        "SELECT * FROM font_versions WHERE state='staging' ORDER BY filename DESC",
      )
      .all();
  return {
    db,
    storageRoot,
    outputs: [
      { filename: prior.filename, output: blob("output"), faces },
      ...reviews.map(({ inspection: { filename, output, faces } }) => ({
        filename,
        output,
        faces,
      })),
    ],
    directory,
    prior,
    selected,
    state,
    controller,
    owner,
    approval,
    check,
    loadCheck,
    confirm,
    rows,
    files,
    blobs,
    reviews,
  };
}

it("hands off only the synchronized suffix once, preserving the original selection and charges", async () => {
  const f = await fixture();
  const stage = vi.spyOn(RendererFontStore.prototype, "stagePreparation");
  onTestFinished(() => {
    stage.mockRestore();
  });
  expect(await f.confirm()).toBe("attempted");
  expect(f.check).toHaveBeenCalledOnce();
  const [batch, signal, recheck] = defined(f.check.mock.calls[0]);
  const rows = f.rows();
  expect(rows).toHaveLength(2);
  expect(batch.registrationDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(batch).toMatchObject({
    ...f.approval,
    added: rows.map((row) => ({
      id: row.id,
      output: { sha256: row.sha256, size: row.size },
      faceIndices: [0],
    })),
  });
  expect(signal.aborted).toBe(true);
  await expect(recheck()).rejects.toThrow();
  const result = defined(stage.mock.results[0]);
  if (result.type !== "return") throw new Error("Missing handoff");
  const handoff = await result.value;
  await expect(handoff(f.loadCheck)).rejects.toThrow();
  expect(await f.confirm()).toBe("blocked");
  expect(f.check).toHaveBeenCalledOnce();
  expect(f.db.fonts.pendingBytes()).toBe(
    rows.reduce((sum, row) => sum + Number(row.charged_bytes), 0),
  );
  expect(f.db.fonts.list("alice").map((row) => row.id)).toEqual([f.prior.id]);
  for (const table of [
    "job_fonts",
    "revision_fonts",
    "font_update_registrations",
  ])
    expect(f.db.raw.prepare("SELECT * FROM " + table).all()).toEqual([]);
});

it.each([
  "revoked",
  "owner",
  "selection",
  "digest",
  "expired",
  "partial",
  "write",
  "file",
  "prior",
  "row",
  "stop",
  "cancel",
])("withholds the whole selection on %s", async (fault) => {
  const f = await fixture();
  if (fault === "partial") f.files.pop();
  // Leave an invalid destination for the second output after the first sync.
  if (fault === "write")
    writeFileSync(join(f.directory, sha256Hex("Alpha")), "alpha");
  if (fault === "owner") f.approval.actor.userId = "other";
  if (fault === "selection") f.approval.selected = [];
  if (fault === "digest") f.approval.planDigest = sha256Hex("other");
  if (fault === "expired") f.approval.expiresAt = Date.now();
  f.loadCheck.current = () => {
    if (fault === "revoked") return;
    if (fault === "file")
      writeFileSync(join(f.directory, sha256Hex("Notice")), "notice");
    if (fault === "prior")
      writeFileSync(join(f.directory, f.prior.sha256), "OUTPUT");
    if (fault === "row")
      f.db.raw.exec(
        "UPDATE font_versions SET expires_at='2099-01-01T00:00:00.000Z' WHERE state='staging'",
      );
    if (fault === "stop")
      f.db.settings.upsert(
        "lockdown_generation",
        "stopped",
        "operator",
        "date",
      );
    if (fault === "cancel") f.controller.abort();
    return f.approval;
  };
  expect(await f.confirm()).toBe(fault === "cancel" ? "cancelled" : "failed");
  expect(f.check).not.toHaveBeenCalled();
  if (fault === "write")
    expect(
      f.db.raw
        .prepare("SELECT id FROM font_versions WHERE state=?")
        .all("deleting"),
    ).toHaveLength(2);
  expect(await f.confirm()).toBe("blocked");
});

it.each(["selection", "file", "order", "withdrawal", "deadline", "stop"])(
  "invalidates an in-flight check on %s change",
  async (fault) => {
    const f = await fixture();
    f.check.mockImplementation(async (batch, _signal, recheck) => {
      if (fault === "selection") f.state.selected = [];
      if (fault === "file")
        writeFileSync(join(f.directory, sha256Hex("Alpha")), "alpha");
      if (fault === "deadline") f.approval.expiresAt++;
      if (fault === "stop")
        f.db.settings.upsert("lockdown_generation", "new", "operator", "date");
      if (fault === "withdrawal") f.loadCheck.current = () => undefined;
      if (fault === "order") batch.added.reverse();
      else await expect(recheck()).rejects.toThrow();
    });
    expect(await f.confirm()).toBe("failed");
    expect(f.check).toHaveBeenCalledOnce();
    expect(f.rows()).toHaveLength(2);
  },
);

function loadClaim(
  f: Awaited<ReturnType<typeof fixture>>,
  config: Parameters<typeof recovery.fontLeaseId>[0],
  journal: Parameters<typeof recovery.fontLeaseId>[1],
  engine: PreparationLoadClaim["engine"],
): PreparationLoadClaim {
  return {
    ...structuredClone(f.approval),
    outputs: structuredClone(f.outputs),
    engine,
    runtimeDigest: config.image,
    workerId: config.workerId,
    leaseId: defined(recovery.fontLeaseId(config, journal)),
  };
}

// Exercise the actual claim, store continuation, lease, journal and B16
// exchange. Only the prior inspection and isolated reader are fixtures.
async function workerFixture(engine: "lualatex" | "xelatex" = "lualatex") {
  const f = await fixture(engine === "lualatex", engine);
  const { config, env, cleanup } = loadRuntime(
    f.storageRoot,
    f.state.runtimeDigest,
  );
  const revoked = new AbortController();
  const inspections = structuredClone(f.outputs);
  const journalPath = join(f.storageRoot, ".font-inspection");
  const run = async (
    arrange?: (context: {
      approved: PreparationLoadClaim;
      bind: () => PreparationLoadCheck;
      worker: PreparationLoadCheck;
      withdraw: () => void;
    }) => void,
  ) => {
    let result: Awaited<ReturnType<typeof f.confirm>> | undefined;
    await recovery.withFontLease(config, async (journal) => {
      const approved = loadClaim(f, config, journal, engine);
      let live = true;
      const bind = () =>
        fontPreparationLoadUnderLease(
          f.db,
          config,
          journal,
          approved,
          () => (live ? approved : undefined),
          revoked.signal,
        );
      const worker = bind();
      f.loadCheck.current = () => worker.current();
      f.check.mockImplementation((...args) => worker.check(...args));
      arrange?.({
        approved,
        worker,
        bind,
        withdraw: () => {
          live = false;
        },
      });
      result = await f.confirm();
      expect(await f.confirm()).toBe("blocked");
    });
    return result;
  };
  return {
    ...f,
    approved: { engine },
    inspections,
    cleanup,
    env,
    journalPath,
    run,
    revoked,
  };
}

it.each(["lualatex", "xelatex"] as const)(
  "loads the original selection then every private face once with %s and discards the cache",
  async (engine) => {
    const f = await workerFixture(engine);
    const peer = reader(f);
    const result = await f.run(({ worker, bind }) => {
      f.check.mockImplementation(async (...args) => {
        await worker.check(...args);
        await expect(worker.check(...args)).rejects.toThrow();
        await expect(bind().check(...args)).rejects.toThrow();
      });
    });
    expect(result).toBe("attempted");
    expect(peer.writes[0]).toEqual(Buffer.from("outputZuluAlpha"));
    expect(peer.writes[1]).toHaveLength(32);
    expect(start).toHaveBeenCalledOnce();
    expect(f.cleanup).toHaveBeenCalledOnce();
    expect(existsSync(f.journalPath)).toBe(false);
    expect(f.rows()).toHaveLength(2);
    expect(f.db.fonts.list("alice").map(({ id }) => id)).toEqual([f.prior.id]);
    for (const table of [
      "job_fonts",
      "revision_fonts",
      "font_update_registrations",
      "font_update_operations",
    ])
      expect(f.db.raw.prepare("SELECT * FROM " + table).all()).toEqual([]);
  },
);

it.each([
  "copy",
  "recheck",
  "signal",
  "order",
  "digest",
  "index",
  "actor",
  "selection",
  "plan",
  "engine",
  "face",
])("refuses a substituted %s before running a private load", async (fault) => {
  const f = await workerFixture(fault === "engine" ? "xelatex" : "lualatex");
  const result = await f.run(({ approved, bind }) => {
    if (fault === "actor") approved.actor.id = "other";
    if (fault === "selection") approved.selected = [];
    if (fault === "plan") approved.planDigest = sha256Hex("another plan");
    if (fault === "engine") approved.engine = "lualatex";
    if (fault === "face")
      defined(defined(approved.outputs[0]).faces[1]).weight = 500;
    const worker = bind();
    f.loadCheck.current = () => worker.current();
    f.check.mockImplementation((batch, signal, recheck) => {
      if (fault === "order") batch.added.reverse();
      if (fault === "digest")
        batch.registrationDigest = sha256Hex("another registration");
      if (fault === "index") defined(batch.added[0]).faceIndices = [1];
      return worker.check(
        fault === "copy" ? structuredClone(batch) : batch,
        fault === "signal" ? new AbortController().signal : signal,
        fault === "recheck" ? () => Promise.resolve() : recheck,
      );
    });
  });
  expect(result).toBe("failed");
  expect(start).not.toHaveBeenCalled();
});

const loadFaults = [
  "lease",
  "runtime",
  "registration",
  "prior",
  "output",
  "evidence",
];

function invalidateLoad(
  f: Awaited<ReturnType<typeof fixture>> & { env: string },
  fault: string,
) {
  if (fault === "lease")
    vi.spyOn(recovery, "fontLeaseId").mockReturnValue(undefined);
  if (fault === "runtime") writeFileSync(f.env, "RENDERER_IMAGE=other");
  if (fault === "registration")
    f.db.raw.exec(
      "UPDATE font_versions SET expires_at='2099-01-01T00:00:00.000Z' WHERE state='staging'",
    );
  if (fault === "prior")
    writeFileSync(join(f.directory, f.prior.sha256), "OUTPUT");
  if (fault === "output")
    writeFileSync(join(f.directory, sha256Hex("Alpha")), "alpha");
  if (fault === "evidence")
    writeFileSync(join(f.directory, sha256Hex("Notice")), "notice");
}

it.each(["selection", "deadline", "withdraw", ...loadFaults])(
  "withholds the private challenge on loss or substitution of %s",
  async (fault) => {
    const f = await workerFixture();
    let peer: ReturnType<typeof reader> | undefined;
    const result = await f.run(({ approved, withdraw }) => {
      peer = reader(f, {
        beforeWarm() {
          if (fault === "selection") f.state.selected = [];
          if (fault === "deadline")
            vi.spyOn(Date, "now").mockReturnValue(approved.expiresAt);
          if (fault === "withdraw") withdraw();
          invalidateLoad(f, fault);
        },
      });
    });
    expect(result).toBe("failed");
    expect(defined(peer).writes).toHaveLength(1);
    expect(defined(peer).kill).toHaveBeenCalledOnce();
    expect(f.cleanup).toHaveBeenCalledOnce();
    expect(existsSync(f.journalPath)).toBe(false);
  },
);

it.each([
  "missing",
  "face",
  "partial collection",
  "cache",
  "cancel",
  "revoke",
  "stale",
  "cleanup",
])(
  "rejects a stale or incomplete private load after warmup (%s)",
  async (fault) => {
    const f = await workerFixture();
    const peer = reader(f, {
      changeCache: fault === "cache",
      afterToken() {
        if (fault === "cancel") f.controller.abort();
        if (fault === "revoke") f.revoked.abort();
        if (fault === "stale")
          writeFileSync(join(f.directory, sha256Hex("Zulu")), "zulu");
      },
    });
    if (fault === "missing") peer.observed.pop();
    if (fault === "partial collection") defined(peer.observed[0]).faces.pop();
    if (fault === "face")
      defined(defined(peer.observed[0]).faces[1]).weight = 500;
    if (fault === "cleanup")
      f.cleanup.mockRejectedValue(new Error("removal failed"));
    expect(await f.run()).toBe(fault === "cancel" ? "cancelled" : "failed");
    expect(peer.writes).toHaveLength(2);
    expect(f.cleanup).toHaveBeenCalledOnce();
    expect(existsSync(f.journalPath)).toBe(fault === "cleanup");
    expect(f.rows()).toHaveLength(2);
  },
);

it("rejects a previous receipt for the same ordered files and cache", async () => {
  const first = await workerFixture();
  const prior = reader(first);
  expect(await first.run()).toBe("attempted");
  const second = await workerFixture();
  const replay = reader(second, { replay: defined(prior.writes[1]) });
  expect(await second.run()).toBe("failed");
  expect(replay.writes[1]).toHaveLength(32);
  expect(replay.writes[1]).not.toEqual(prior.writes[1]);
});

it.each([
  "17 files",
  "over 32 MiB",
  "33 faces",
  "XeLaTeX collection",
  "wrong lease",
])(
  "rejects the whole combined approval before reading outputs (%s)",
  async (fault) => {
    const f = await workerFixture();
    let refused = false;
    const result = await f.run(({ approved, bind, withdraw }) => {
      const first = defined(approved.outputs[0]);
      if (fault === "17 files")
        approved.outputs = Array.from({ length: 17 }, () => first);
      if (fault === "over 32 MiB") first.output.size = 32 * 1024 ** 2;
      if (fault === "33 faces")
        first.faces = Array.from({ length: 31 }, (_, index) => ({
          ...defined(first.faces[0]),
          index,
          family: "Example" + String(index),
          postScriptName: "Example" + String(index),
        }));
      if (fault === "XeLaTeX collection") approved.engine = "xelatex";
      if (fault === "wrong lease") approved.leaseId = "other";
      expect(bind).toThrow();
      refused = true;
      withdraw();
    });
    expect(refused).toBe(true);
    expect(result).toBe("failed");
    expect(start).not.toHaveBeenCalled();
  },
);

async function approvalFixture(collection = false) {
  const f = await fixture(collection);
  const { db, storageRoot, approval } = f;
  const worker = new RendererDatabase(join(storageRoot, "renderer.db"));
  onTestFinished(() => worker.close());
  const now = new Date().toISOString();
  const expires = new Date(approval.expiresAt).toISOString();
  const sessionHash = sha256Hex("alice session");
  db.browserAuth.insertSession({
    token_hash: sessionHash,
    user_id: "alice",
    user_security_version: 1,
    auth_mode: "password",
    identity_id: null,
    csrf_hash: sha256Hex("csrf"),
    created_at: now,
    last_seen_at: now,
    revoked_at: null,
    idle_expires_at: expires,
    absolute_expires_at: expires,
  });
  const grant: PreparationGrant = {
    apiId: "api-a",
    connectionId: "connection-1",
    operationId: "operation",
    userId: "alice",
    securityVersion: 1,
    credential: { type: "user", sessionHash },
    preparationId: approval.preparationId,
    planDigest: approval.planDigest,
    generation: fontSupplyGeneration(db),
    deadline: approval.expiresAt,
    reviewExpiresAt: approval.expiresAt - 10000,
    workerId: "worker",
    leaseId: "lease-1",
    runtimeDigest: f.state.runtimeDigest,
  };
  db.raw.exec(`CREATE TABLE completions (id TEXT PRIMARY KEY);
    CREATE TRIGGER observe_commit AFTER UPDATE OF state ON font_preparation_approvals
      WHEN NEW.state='consumed' BEGIN INSERT INTO completions VALUES (NEW.preparation_hash); END;`);
  const records = () => worker.raw.prepare("SELECT * FROM completions").all();
  const receipt = () =>
    defined(
      worker.raw.prepare("SELECT * FROM font_preparation_approvals").get(),
    );
  const acquire = (
    request: PreparationRequest,
    live = structuredClone(grant),
    connection = worker,
  ) =>
    acquirePreparationLoad(
      connection,
      request,
      () => live,
      new AbortController().signal,
    );
  return { ...f, worker, grant, records, receipt, acquire };
}

// Hold the response outside the original call so assertions cannot be
// swallowed by the preparation policy's conversion of errors to 'failed'.
async function pendingApproval(
  source?: Awaited<ReturnType<typeof approvalFixture>>,
) {
  const f = source ?? (await approvalFixture());
  const check = startPreparationApi(f.db, f.storageRoot, f.grant.apiId);
  type Dispatch = {
    request: PreparationRequest;
    reply: (result: string) => void;
    lost: () => void;
  };
  let issue: (value: Dispatch) => void;
  const issued = new Promise<Dispatch>((resolve) => {
    issue = resolve;
  });
  f.check.mockImplementation((batch, signal, recheck) =>
    check(
      batch,
      signal,
      recheck,
      () => f.grant,
      (request) =>
        new Promise<string>((reply, reject) =>
          issue({
            request,
            reply,
            lost: () => reject(new Error("No response")),
          }),
        ),
    ),
  );
  const confirmation = f.confirm();
  const dispatch = await Promise.race([issued, confirmation]);
  if (typeof dispatch === "string") throw new Error("No approval: " + dispatch);
  return { ...f, ...dispatch, confirmation };
}

it("reserves one inspection across contenders and consumes only its reply on the original API", async () => {
  const f = await pendingApproval();
  const { request, grant, worker } = f;
  startPreparationApi(worker, f.storageRoot, "api-b");
  expect(f.receipt()).toMatchObject({
    state: "pending",
    deadline: grant.reviewExpiresAt,
  });
  for (const field of [
    "apiId",
    "connectionId",
    "operationId",
    "leaseId",
    "workerId",
    "runtimeDigest",
    "userId",
    "planDigest",
    "generation",
  ] as const)
    expect(() => f.acquire(request, { ...grant, [field]: "other" })).toThrow();
  const changed = structuredClone(request);
  changed.batch.added.reverse();
  expect(() => f.acquire(changed)).toThrow();
  const copy = join(f.storageRoot, "copy.db");
  f.db.raw.prepare("VACUUM INTO ?").run(copy);
  const restored = new RendererDatabase(copy);
  try {
    expect(() => f.acquire(request, grant, restored)).toThrow();
    expect(() =>
      f.acquire(
        request,
        { ...grant, generation: fontSupplyGeneration(restored) },
        restored,
      ),
    ).toThrow();
  } finally {
    restored.close();
  }
  expect(() => f.acquire({ ...request, epoch: "old" })).toThrow();
  const inspect = f.acquire(request);
  expect(() => f.acquire(request, grant, f.db)).toThrow();
  const result = await inspect((recheck) => {
    recheck();
    return Promise.resolve();
  });
  expect(f.records()).toEqual([]);
  expect(f.receipt().state).toBe("inspected");
  await expect(inspect(() => Promise.resolve())).rejects.toThrow();
  f.reply(result);
  expect(await f.confirmation).toBe("attempted");
  expect(f.receipt()).toMatchObject({ state: "consumed", result_hash: null });
  expect(f.records()).toEqual([{ id: sha256Hex("prepare") }]);
  expect(() => f.acquire(request)).toThrow();
  expect(await f.confirm()).toBe("blocked");
  expect(f.rows()).toHaveLength(2);
  expect(f.worker.fonts.pendingBytes()).toBe(
    f.rows().reduce((sum, row) => sum + Number(row.charged_bytes), 0),
  );
});

it.each([
  "restart",
  "cancel",
  "permission",
  "session",
  "connection",
  "lease",
  "registration",
  "reply",
  "rollback",
])("rejects a submitted result on %s before commit", async (fault) => {
  const f = await pendingApproval();
  const result = await f.acquire(f.request)(() => Promise.resolve());
  if (fault === "restart")
    startPreparationApi(f.worker, f.storageRoot, f.grant.apiId);
  if (fault === "cancel") f.controller.abort();
  if (fault === "permission") f.state.scopes = new Set();
  if (fault === "session")
    f.worker.raw.exec("UPDATE web_sessions SET revoked_at='now'");
  if (fault === "connection") f.grant.connectionId = "other";
  if (fault === "lease") f.grant.leaseId = "next";
  if (fault === "registration") {
    expect(() =>
      f.worker.raw.exec(
        "UPDATE font_versions SET charged_bytes=charged_bytes+1 WHERE state='staging'",
      ),
    ).toThrow("Font version is immutable");
    const changed = f.worker.raw
      .prepare(
        "UPDATE font_versions SET expires_at='2099-01-01T00:00:00.000Z' WHERE state='staging'",
      )
      .run();
    expect(changed.changes).toBe(2);
  }
  if (fault === "rollback")
    f.db.raw.exec(`CREATE TEMP TRIGGER interrupt AFTER INSERT ON completions
      BEGIN SELECT RAISE(ABORT,'failed commit'); END`);
  f.reply(fault === "reply" ? "old response" : result);
  expect(await f.confirmation).toBe(
    fault === "cancel" ? "cancelled" : "failed",
  );
  expect(f.records()).toEqual([]);
  expect(f.receipt().state).toBe("revoked");
  expect(() => f.acquire(f.request)).toThrow();
});

it("discards the inspection even if an old Worker ignores a failed lease check", async () => {
  const f = await pendingApproval();
  const live = structuredClone(f.grant);
  const inspect = f.acquire(f.request, live);
  let refused = false;
  const run = (recheck: () => void) => {
    live.leaseId = "replacement";
    try {
      recheck();
    } catch {
      refused = true;
    }
    live.leaseId = f.grant.leaseId;
    return Promise.resolve();
  };
  await expect(inspect(run)).rejects.toThrow();
  expect(refused).toBe(true);
  expect(f.receipt().state).toBe("running");
  f.controller.abort();
  expect(await f.confirmation).toBe("cancelled");
  expect(f.records()).toEqual([]);
});

it.each(["before claim", "before inspection", "before submission"])(
  "rechecks a live session %s",
  async (stage) => {
    const f = await pendingApproval();
    const revoke = () =>
      f.db.raw.exec("UPDATE web_sessions SET revoked_at='now'");
    const run = vi.fn(() => Promise.resolve());
    if (stage === "before claim") {
      revoke();
      expect(() => f.acquire(f.request)).toThrow();
    } else {
      const inspect = f.acquire(f.request);
      if (stage === "before inspection") revoke();
      else
        run.mockImplementation(() => {
          revoke();
          return Promise.resolve();
        });
      await expect(inspect(run)).rejects.toThrow();
      expect(run).toHaveBeenCalledTimes(stage === "before inspection" ? 0 : 1);
    }
    f.reply("no result");
    expect(await f.confirmation).toBe("failed");
    expect(f.records()).toEqual([]);
  },
);

it.each(["expired", "restart", "renew", "withdrawal"])(
  "fences an acquired Worker on %s and caps heartbeats at the review",
  async (fault) => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const f = await pendingApproval();
    const inspect = f.acquire(f.request);
    const initial = Number(f.receipt().expires_at);
    expect(initial).toBe(Date.now() + 15000);
    if (fault === "expired") vi.setSystemTime(initial);
    if (fault === "withdrawal") f.loadCheck.current = () => undefined;
    if (fault === "restart")
      startPreparationApi(f.worker, f.storageRoot, f.grant.apiId);
    if (fault === "renew") {
      vi.advanceTimersByTime(40000);
      expect(f.receipt().expires_at).toBe(f.grant.reviewExpiresAt);
      vi.setSystemTime(f.grant.reviewExpiresAt);
    }
    vi.advanceTimersByTime(5000);
    await expect(inspect(() => Promise.resolve())).rejects.toThrow();
    expect(await f.confirmation).toBe("failed");
    expect(f.records()).toEqual([]);
    expect(f.receipt().state).toBe("revoked");
    if (fault === "expired") expect(f.receipt().expires_at).toBe(initial);
  },
);

// Resolve both Worker approvals from fixture state before the API issues
// anything. Only the request and the opaque reply cross the simulated link.
function approvalWorker(
  f: Awaited<ReturnType<typeof approvalFixture>>,
  runtime: ReturnType<typeof loadRuntime>,
  journal: Parameters<typeof recovery.fontLeaseId>[1],
) {
  const { config } = runtime;
  const approved = loadClaim(f, config, journal, "lualatex");
  f.grant.leaseId = approved.leaseId;
  const live = structuredClone(f.grant);
  const revoked = new AbortController();
  const currentGrant = vi.fn<() => PreparationGrant | undefined>(() => live);
  const current = vi.fn<() => PreparationLoadClaim | undefined>(() => approved);
  const inspect = async (request: PreparationRequest) =>
    fontPreparationLoadUnderLease(
      f.worker,
      config,
      journal,
      approved,
      current,
      revoked.signal,
    ).inspect(request, new AbortController().signal, currentGrant);
  return {
    ...f,
    ...runtime,
    live,
    approved,
    currentGrant,
    current,
    revoked,
    inspect,
    inspections: structuredClone(f.outputs),
    journalPath: join(f.storageRoot, ".font-inspection"),
  };
}

function withApprovalWorker(
  run: (
    f: ReturnType<typeof approvalWorker>,
    scenario: string,
  ) => Promise<void>,
) {
  return async (scenario: string) => {
    const f = await approvalFixture(true);
    const runtime = loadRuntime(f.storageRoot, f.state.runtimeDigest);
    await recovery.withFontLease(runtime.config, (journal) =>
      run(approvalWorker(f, runtime, journal), scenario),
    );
  };
}

it.each([
  "worker",
  "lease",
  "plan",
  "order",
  "face",
  "grant",
  "session",
  "runtime",
])(
  "leaves the approval pending on a Worker mismatch before acquisition (%s)",
  withApprovalWorker(async (f, fault) => {
    // Even a grant matching the issuer must name this exact Worker lease.
    if (fault === "worker") f.grant.workerId = f.live.workerId = "another";
    if (fault === "lease") f.grant.leaseId = f.live.leaseId = "another";
    const p = await pendingApproval(f);
    if (fault === "plan") f.approved.planDigest = sha256Hex("other");
    if (fault === "order")
      f.approved.outputs = [...f.approved.outputs].reverse();
    if (fault === "face")
      defined(defined(f.approved.outputs[0]).faces[1]).weight = 500;
    if (fault === "grant") f.currentGrant.mockReturnValue(undefined);
    if (fault === "session")
      f.db.raw.exec("UPDATE web_sessions SET revoked_at='now'");
    if (fault === "runtime") writeFileSync(f.env, "RENDERER_IMAGE=other");
    await expect(f.inspect(p.request)).rejects.toThrow();
    expect(f.receipt().state).toBe("pending");
    expect(start).not.toHaveBeenCalled();
    p.lost();
    expect(await p.confirmation).toBe("failed");
    expect(f.records()).toEqual([]);
  }),
);

it.each(["output", "evidence"])(
  "spends the approval even when %s fails before the reader starts",
  withApprovalWorker(async (f, fault) => {
    const p = await pendingApproval(f);
    invalidateLoad(f, fault);
    await expect(f.inspect(p.request)).rejects.toThrow();
    expect(f.receipt()).toMatchObject({ state: "running", result_hash: null });
    const original = fault === "output" ? "Alpha" : "Notice";
    writeFileSync(join(f.directory, sha256Hex(original)), original);
    await expect(f.inspect(p.request)).rejects.toThrow();
    expect(start).not.toHaveBeenCalled();
    p.lost();
    expect(await p.confirmation).toBe("failed");
    expect(f.records()).toEqual([]);
  }),
);

it.each([
  "restart",
  "cancel",
  "stop",
  "expired",
  "security version",
  "connection",
  "review",
  "approval",
  "request",
  ...loadFaults,
])(
  "withholds the SQLite-approved challenge on %s",
  withApprovalWorker(async (f, fault) => {
    const p = await pendingApproval(f);
    const peer = reader(f, {
      beforeWarm() {
        if (fault === "restart")
          startPreparationApi(f.db, f.storageRoot, f.grant.apiId);
        if (fault === "cancel") f.controller.abort();
        if (fault === "stop")
          f.db.settings.upsert(
            "lockdown_generation",
            "stop",
            "operator",
            "date",
          );
        if (fault === "expired")
          vi.spyOn(Date, "now").mockReturnValue(Number(f.receipt().expires_at));
        if (fault === "security version")
          f.db.raw.exec("UPDATE users SET security_version=security_version+1");
        if (fault === "connection") f.live.connectionId = "replacement";
        if (fault === "review") f.currentGrant.mockReturnValue(undefined);
        if (fault === "approval") f.current.mockReturnValue(undefined);
        if (fault === "request") p.request.batch.added.reverse();
        invalidateLoad(f, fault);
      },
    });
    await expect(f.inspect(p.request)).rejects.toThrow();
    expect(peer.writes).toHaveLength(1);
    expect(peer.kill).toHaveBeenCalledOnce();
    expect(f.cleanup).toHaveBeenCalledOnce();
    expect(existsSync(f.journalPath)).toBe(false);
    expect(f.receipt().result_hash).toBeNull();
    p.lost();
    expect(await p.confirmation).toBe(
      fault === "cancel" ? "cancelled" : "failed",
    );
    expect(f.receipt().state).toBe("revoked");
    expect(f.records()).toEqual([]);
  }),
);

it.each([
  "partial",
  "cache",
  "output",
  "revoked",
  "session",
  "cleanup",
  "after cleanup",
])(
  "returns no SQLite receipt after the challenge on %s",
  withApprovalWorker(async (f, fault) => {
    const p = await pendingApproval(f);
    const peer = reader(f, {
      changeCache: fault === "cache",
      afterToken() {
        if (fault === "output")
          writeFileSync(join(f.directory, sha256Hex("Zulu")), "zulu");
        if (fault === "revoked") f.revoked.abort();
        if (fault === "session")
          f.db.raw.exec("UPDATE web_sessions SET revoked_at='now'");
      },
    });
    if (fault === "partial") defined(peer.observed[0]).faces.pop();
    if (fault === "cleanup")
      f.cleanup.mockRejectedValue(new Error("removal failed"));
    if (fault === "after cleanup")
      f.cleanup.mockImplementation(() => {
        f.currentGrant.mockReturnValue(undefined);
        return Promise.resolve();
      });
    await expect(f.inspect(p.request)).rejects.toThrow();
    expect(peer.writes).toHaveLength(2);
    expect(f.cleanup).toHaveBeenCalledOnce();
    expect(existsSync(f.journalPath)).toBe(fault === "cleanup");
    expect(f.receipt()).toMatchObject({ state: "running", result_hash: null });
    expect(() => f.acquire(p.request)).toThrow();
    p.lost();
    expect(await p.confirmation).toBe("failed");
    expect(f.records()).toEqual([]);
    expect(f.rows()).toHaveLength(2);
  }),
);

it.each(["complete", "lost", "permission", "evidence", "replay"])(
  "leaves consumption of a challenged load to the original API (%s)",
  withApprovalWorker(async (f, outcome) => {
    const p = await pendingApproval(f);
    const peer = reader(f);
    const result = await f.inspect(p.request);
    expect(peer.writes[0]).toEqual(Buffer.from("outputZuluAlpha"));
    expect(peer.writes[1]).toHaveLength(32);
    expect(f.cleanup).toHaveBeenCalledOnce();
    expect(existsSync(f.journalPath)).toBe(false);
    expect(f.receipt()).toMatchObject({
      state: "inspected",
      result_hash: sha256Hex(result),
    });
    expect(f.records()).toEqual([]);
    await expect(f.inspect(structuredClone(p.request))).rejects.toThrow();
    if (outcome === "permission") f.state.scopes = new Set();
    if (outcome === "evidence") invalidateLoad(f, outcome);
    if (outcome === "lost") p.lost();
    else p.reply(outcome === "replay" ? "old reply" : result);
    const complete = outcome === "complete";
    expect(await p.confirmation).toBe(complete ? "attempted" : "failed");
    expect(f.records()).toHaveLength(complete ? 1 : 0);
    expect(f.receipt()).toMatchObject({
      state: complete ? "consumed" : "revoked",
      result_hash: null,
    });
    await expect(f.inspect(p.request)).rejects.toThrow();
    expect(start).toHaveBeenCalledOnce();
    expect(await f.confirm()).toBe("blocked");
    expect(f.rows()).toHaveLength(2);
    expect(f.worker.fonts.list("alice").map(({ id }) => id)).toEqual([
      f.prior.id,
    ]);
  }),
);

function remoteBinding(grant: PreparationGrant, apiEpoch: string) {
  return {
    kind: "https" as const,
    instanceId: "renderer",
    grantId: "grant",
    requestId: randomUUID(),
    userId: grant.userId,
    securityVersion: grant.securityVersion,
    connectionId: grant.connectionId,
    operationId: grant.operationId,
    apiId: grant.apiId,
    apiEpoch,
    planDigest: grant.planDigest,
    issuedAt: Date.now(),
    deadline: grant.deadline,
    receiptExpiresAt: grant.deadline + 60000,
  };
}

async function spawnIssuer(
  f: Awaited<ReturnType<typeof approvalFixture>>,
  crash: boolean,
  viaDispatch = false,
  registration?: {
    binding: ReturnType<typeof remoteBinding>;
    loseReply: boolean;
  },
) {
  const { storageRoot, grant, approval, state, reviews, files, blobs } = f;
  const data = serialize({
    storageRoot,
    grant: viaDispatch
      ? {
          ...grant,
          credential: undefined,
          workerId: undefined,
          leaseId: undefined,
        }
      : grant,
    viaDispatch,
    registration,
    approval,
    files,
    blobs,
    reviews,
    state: { ...state, reviewed: undefined },
    crash,
  });
  // The reader harness mocks container launches. Use the actual child process here.
  const { spawn } =
    await vi.importActual<typeof import("node:child_process")>(
      "node:child_process",
    );
  const child = spawn(
    process.execPath,
    ["tests/helpers/font-preparation-api.mjs", data.toString("base64")],
    { stdio: ["ignore", "ignore", "inherit"], timeout: 20000 },
  );
  const stopped = once(child, "close");

  return { child, stopped };
}

it.each(["before inspection", "after submission", "during commit", "complete"])(
  "keeps the only final continuation in the issuer process (%s)",
  withApprovalWorker(async (f, stage) => {
    const { db, storageRoot, grant } = f;
    db.raw.exec(
      "CREATE TABLE fixture_request(payload TEXT); CREATE TABLE fixture_reply(result TEXT)",
    );
    const { child, stopped } = await spawnIssuer(f, stage === "during commit");
    try {
      const request = await vi.waitFor(
        () => {
          const payload = db.raw
            .prepare("SELECT payload FROM fixture_request")
            .get()?.payload;
          if (typeof payload !== "string") throw new Error("Issuer not ready");
          return JSON.parse(payload) as PreparationRequest;
        },
        { timeout: 10000 },
      );
      if (stage === "before inspection") {
        child.kill("SIGKILL");
        await stopped;
      }
      const peer = reader(f);
      const result = await f.inspect(request);
      expect(peer.writes).toHaveLength(2);
      expect(f.cleanup).toHaveBeenCalledOnce();
      expect(existsSync(f.journalPath)).toBe(false);
      expect(f.records()).toEqual([]);
      if (stage === "after submission") {
        child.kill("SIGKILL");
        await stopped;
      }
      // Deliver even after confirmed process death, inside the live window.
      db.raw.prepare("INSERT INTO fixture_reply VALUES (?)").run(result);
      await stopped;
      if (stage === "complete") {
        expect(child.exitCode).toBe(0);
        expect(f.records()).toHaveLength(1);
        expect(f.receipt().state).toBe("consumed");
      } else {
        expect(child.signalCode).toBe("SIGKILL");
        expect(Number(f.receipt().expires_at)).toBeGreaterThan(Date.now());
        expect(f.receipt().state).toBe("inspected");
        expect(f.records()).toEqual([]);
        const restarted = startPreparationApi(db, storageRoot, grant.apiId);
        expect(f.receipt().state).toBe("revoked");
        await expect(
          restarted(
            request.batch,
            new AbortController().signal,
            () => Promise.resolve(),
            () => grant,
            () => Promise.resolve(result),
          ),
        ).rejects.toThrow();
        expect(f.records()).toEqual([]);
      }
      expect(() => f.acquire(request)).toThrow();
      expect(f.rows()).toHaveLength(2);
    } finally {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      await stopped;
    }
  }),
);

// The API knows no Worker lease at launch. The real lease and the separate
// Worker-side approval stay on this side of the fixture.
const dispatchFailures = [
  "issuer stopped",
  "during commit",
  "logout during warmup",
  "cleanup failed",
];
it.each([
  { stage: "complete", registering: false },
  { stage: "registration", registering: true },
  { stage: "lost after commit", registering: true },
  ...dispatchFailures.flatMap((stage) => [
    { stage, registering: false },
    { stage, registering: true },
  ]),
])(
  "connects the SQLite offer to the challenged Worker load ($stage, registration $registering)",
  async ({ stage, registering }) => {
    const f = await approvalFixture(true);
    const { config, cleanup } = loadRuntime(
      f.storageRoot,
      f.state.runtimeDigest,
    );
    await recovery.withFontLease(config, async (journal) => {
      const approved = loadClaim(f, config, journal, "lualatex");
      const live: PreparationWorkerGrant = {
        apiId: "api-a",
        connectionId: "connection-1",
        operationId: "operation",
        userId: "alice",
        securityVersion: 1,
        credential: { type: "user" },
        preparationId: approved.preparationId,
        planDigest: approved.planDigest,
        generation: fontSupplyGeneration(f.worker),
        deadline: approved.expiresAt,
        reviewExpiresAt: approved.expiresAt - 10000,
        workerId: config.workerId,
        leaseId: approved.leaseId,
        runtimeDigest: config.image,
      };
      const controller = new AbortController();
      const worker = fontPreparationLoadUnderLease(
        f.worker,
        config,
        journal,
        approved,
        () => approved,
        controller.signal,
      );
      const binding = remoteBinding(f.grant, "");
      const { child, stopped } = await spawnIssuer(
        f,
        stage === "during commit",
        true,
        registering
          ? { binding, loseReply: stage === "lost after commit" }
          : undefined,
      );
      const row = () =>
        f.worker.raw.prepare("SELECT * FROM font_preparation_dispatches").get();
      try {
        const candidate = await vi.waitFor(
          () => defined(preparationCandidate(f.worker)),
          { timeout: 10000 },
        );
        binding.apiEpoch = candidate.epoch;
        worker.present(candidate);
        expect(() => worker.present(candidate)).toThrow();
        await vi.waitFor(() => expect(f.receipt().state).toBe("pending"), {
          timeout: 10000,
        });
        expect(row()).toMatchObject({
          request_id: candidate.id,
          epoch: candidate.epoch,
          worker_id: config.workerId,
          lease_id: approved.leaseId,
          result_id: null,
        });
        if (stage === "issuer stopped") {
          child.kill("SIGKILL");
          await stopped;
        }
        if (stage === "cleanup failed")
          cleanup.mockRejectedValue(new Error("removal failed"));
        const peer = reader(
          { approved, inspections: f.outputs },
          {
            beforeWarm() {
              if (stage === "logout during warmup")
                f.db.raw.exec("UPDATE web_sessions SET revoked_at='now'");
            },
          },
        );
        const load = worker.inspectDispatch(controller.signal, () => live);
        if (stage === "logout during warmup" || stage === "cleanup failed") {
          await expect(load).rejects.toThrow();
          await stopped;
          expect(child.exitCode).toBe(2);
          expect(peer.writes).toHaveLength(stage === "cleanup failed" ? 2 : 1);
          expect(cleanup).toHaveBeenCalledOnce();
          expect(f.receipt()).toMatchObject({
            state: "revoked",
            result_hash: null,
          });
          expect(row()).toBeUndefined();
          expect(f.records()).toEqual([]);
          return;
        }
        await expect(load).resolves.toBeUndefined();
        expect(peer.writes[0]).toEqual(Buffer.from("outputZuluAlpha"));
        expect(peer.writes[1]).toHaveLength(32);
        expect(cleanup).toHaveBeenCalledOnce();
        await stopped;
        const committed =
          stage === "registration" || stage === "lost after commit";
        if (committed) {
          if (stage === "registration") expect(child.exitCode).toBe(0);
          else expect(child.signalCode).toBe("SIGKILL");
          expect(f.receipt().state).toBe("consumed");
          expect(row()).toBeUndefined();
          expect(f.rows()).toEqual([]);
          expect(f.worker.fonts.list("alice")).toHaveLength(3);
          startPreparationApi(f.db, f.storageRoot, live.apiId);
          expect(readRemotePreparationCommit(f.worker, binding)).toEqual({
            binding,
            state: "committed",
          });
          expect(
            readRemotePreparationCommit(f.worker, {
              ...binding,
              requestId: randomUUID(),
            }),
          ).toBeUndefined();
          expect(await f.confirm()).toBe("blocked");
          return;
        }
        expect(readRemotePreparationCommit(f.worker, binding)).toBeUndefined();
        if (stage !== "complete") {
          expect(child.signalCode).toBe("SIGKILL");
          expect(f.records()).toEqual([]);
          const result = row()?.result_id;
          expect(result).toMatch(/^[0-9a-f-]{36}$/);
          expect(row()?.request_id).toBe(candidate.id);
          expect(f.receipt()).toMatchObject({
            state: "inspected",
            result_hash: sha256Hex(
              JSON.stringify([
                "font-preparation-result-v1",
                f.receipt().binding_hash,
                result,
              ]),
            ),
          });
          expect(() =>
            acquirePreparationLoad(
              f.worker,
              candidate,
              () => live,
              controller.signal,
            ),
          ).toThrow();
          startPreparationApi(f.db, f.storageRoot, live.apiId);
          expect(f.receipt()).toMatchObject({
            state: "revoked",
            result_hash: null,
          });
        } else {
          expect(child.exitCode).toBe(0);
          expect(f.records()).toHaveLength(1);
          expect(f.receipt()).toMatchObject({
            state: "consumed",
            result_hash: null,
          });
        }
        expect(row()).toBeUndefined();
        expect(f.rows()).toHaveLength(2);
        expect(f.worker.fonts.list("alice").map((row) => row.id)).toEqual([
          f.prior.id,
        ]);
      } finally {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
        await stopped;
      }
    });
  },
);

// Exercise the issuer using two SQLite connections. The process cases above
// also run the actual challenged Worker through this same dispatch.
it.each([
  "success",
  "late abort",
  "second write",
  "receipt write",
  "cancel",
  "cancel in transaction",
  "grant withdrawn",
  "other operation",
  "other request",
  "session",
  "plan",
  "evidence",
  "expired",
  "lost before consumption",
  "restart",
  "local",
  "local scope lost",
])("commits exactly the approved private additions (%s)", async (stage) => {
  const f = await approvalFixture();
  const { db, worker, grant, approval, controller } = f;
  const api = startPreparationApi(db, f.storageRoot, grant.apiId);
  const local = stage.startsWith("local");
  const referenceHash = sha256Hex("local confirmation");
  const shared = registration("7");
  db.fonts.reserve(shared);
  db.fonts.finish(shared.id, "ready");
  db.raw
    .prepare("UPDATE font_versions SET scope='shared' WHERE id=?")
    .run(shared.id);
  const existing = () =>
    worker.raw
      .prepare("SELECT * FROM font_versions WHERE id IN (?,?) ORDER BY id")
      .all(f.prior.id, shared.id);
  const before = existing();

  if (local) {
    const timestamp = new Date().toISOString();
    db.serviceAccounts.insert({
      id: "account",
      ownerUserId: "alice",
      name: "Test",
      clientType: "mcp",
      timestamp,
    });
    db.apiKeys.insert({
      id: "key",
      serviceAccountId: "account",
      name: "Test",
      prefix: "test",
      kind: "render",
      secretHash: "private",
      pepperId: "test",
      createdAt: timestamp,
      createdBy: "alice",
      scopes: [...localFontPreparationScopes],
    });
    grant.credential = {
      type: "service_account",
      id: "account",
      apiKeyId: "key",
    };
    f.state.actor = approval.actor = {
      type: "service_account",
      id: "account",
      userId: "alice",
    };
    f.state.scopes = new Set(localFontPreparationScopes);
  }
  let submitted = 0;
  let withdrawn = false;
  let interrupted = false;
  const commits = () =>
    worker.raw.prepare("SELECT * FROM font_preparation_commits").all();
  if (
    stage === "second write" ||
    stage === "receipt write" ||
    stage === "cancel in transaction"
  ) {
    db.raw.function("interrupt_registration", () => {
      interrupted = true;
      if (stage === "cancel in transaction") controller.abort();
      else throw new Error("write interrupted");
      return 0;
    });
    db.raw.exec(`CREATE TEMP TRIGGER interrupt_registration ${
      stage === "second write"
        ? "BEFORE UPDATE OF state ON font_versions WHEN NEW.filename='Alpha.ttf' AND NEW.state='ready' AND EXISTS(SELECT 1 FROM font_versions WHERE filename='Zulu.ttf' AND state='ready')"
        : "AFTER INSERT ON font_preparation_commits"
    }
      BEGIN SELECT interrupt_registration(); END`);
  }
  async function run(id: string) {
    const preview = await prepareDurableFonts(id, f.owner, controller.signal);
    if (typeof preview === "string") throw new Error(preview);
    grant.preparationId = approval.preparationId = id;
    grant.planDigest = approval.planDigest = preview.digest;
    const remote = remoteBinding(grant, api.epoch);
    const binding = local
      ? {
          kind: "local" as const,
          referenceHash,
          serviceAccountId: "account",
          apiKeyId: "key",
          serviceAccountSecurityVersion: 1,
          requestId: remote.requestId,
          userId: remote.userId,
          securityVersion: remote.securityVersion,
          apiId: remote.apiId,
          apiEpoch: remote.apiEpoch,
          connectionId: remote.connectionId,
          operationId: remote.operationId,
          issuedAt: remote.issuedAt,
          deadline: remote.deadline,
          receiptExpiresAt: remote.receiptExpiresAt,
          planDigest: remote.planDigest,
        }
      : remote;
    const lease = {
      workerId: "worker",
      leaseId: randomUUID(),
      runtimeDigest: grant.runtimeDigest,
    };
    f.check.mockImplementation(async (batch, signal, recheck) => {
      let request: NonNullable<ReturnType<typeof preparationCandidate>>;
      await api.registerOffline(
        () => (withdrawn ? undefined : binding),
        batch,
        signal,
        recheck,
        () => grant,
        () => {
          request = defined(preparationCandidate(worker));
          presentPreparationLease(worker, request, () => lease);
          return Promise.resolve();
        },
        async (stop) => {
          const live: PreparationWorkerGrant = {
            ...grant,
            ...lease,
            credential:
              grant.credential.type === "user"
                ? { type: "user" }
                : grant.credential,
          };
          const load = acquirePreparationLoad(
            worker,
            request,
            () => live,
            stop,
          );
          await load(() => Promise.resolve());
          submitted++;
          if (stage === "lost before consumption") throw new Error("lost");
          if (stage === "restart")
            startPreparationApi(worker, f.storageRoot, grant.apiId);
          if (stage === "grant withdrawn") withdrawn = true;
          if (stage === "cancel") controller.abort();
          if (stage === "other operation") binding.operationId = "other";
          if (stage === "other request") binding.requestId = randomUUID();
          if (stage === "session")
            worker.raw.exec("UPDATE web_sessions SET revoked_at='now'");
          if (stage === "local scope lost")
            worker.raw.exec(
              `UPDATE api_keys SET scopes_json='["render:create","render:project:read","render:fonts:read","render:fonts:write"]'`,
            );
          if (stage === "plan") f.state.inputDigest = sha256Hex("changed");
          if (stage === "evidence")
            writeFileSync(join(f.directory, sha256Hex("Notice")), "notice");
          if (stage === "expired")
            vi.spyOn(Date, "now").mockReturnValue(grant.reviewExpiresAt);
        },
      );
      if (stage === "late abort") {
        controller.abort();
        throw new Error("lost after commit");
      }
    });
    return preview.confirm(approval.actor, preview.digest);
  }

  const result = await run("prepare");
  expect(submitted).toBe(1);
  expect(interrupted).toBe(
    ["second write", "receipt write", "cancel in transaction"].includes(stage),
  );
  expect(existing()).toEqual(before);
  const success = ["success", "local", "late abort"].includes(stage);
  expect(result).toBe(
    success ? "attempted" : controller.signal.aborted ? "cancelled" : "failed",
  );
  expect(f.receipt().state).toBe(success ? "consumed" : "revoked");
  expect(f.records()).toHaveLength(success ? 1 : 0);
  expect(commits()).toHaveLength(success ? 1 : 0);
  expect(f.rows()).toHaveLength(success ? 0 : 2);
  const additions = () =>
    worker.raw
      .prepare(
        "SELECT state,scope,expires_at FROM font_versions WHERE id NOT IN (?,?) AND state='ready'",
      )
      .all(f.prior.id, shared.id);
  expect(additions()).toEqual(
    success
      ? Array(2).fill({ state: "ready", scope: "private", expires_at: null })
      : [],
  );
  const receipt = readLocalPreparationCommit(worker, referenceHash);
  if (stage === "local")
    expect(receipt).toEqual({
      referenceHash,
      digest: approval.planDigest,
      ownerUserId: "alice",
      serviceAccountId: "account",
      apiKeyId: "key",
      userSecurityVersion: 1,
      serviceAccountSecurityVersion: 1,
      scope: "private",
      thirdParty: false,
      state: "committed",
      readableUntil: grant.deadline + 60000,
    });
  else expect(receipt).toBeUndefined();
  if (stage === "success") {
    expect(await run("prepare")).toBe("blocked");
    expect(await run("new preparation")).toBe("failed");
    expect(submitted).toBe(2);
    expect(additions()).toHaveLength(2);
    expect(f.rows()).toHaveLength(2);
    expect(commits()).toHaveLength(1);
  }
});
