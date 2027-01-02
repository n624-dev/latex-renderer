import {
  loadRuntime,
  reader as loadReader,
} from "./helpers/font-load-reader.js";
import {
  withFontLease,
  fontLeaseId,
} from "../apps/renderer-worker/src/font-recovery.js";
import {
  fontPreparationLoadUnderLease,
  type PreparationLoadClaim,
} from "../apps/renderer-worker/src/font-preparation-load.js";
import type { PreparationLoadCheck } from "../packages/renderer-core/src/font-preparation-load.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { fontEngines } from "../packages/contracts/src/index.js";
import { RendererDatabase } from "@latex-renderer/database";
import {
  inspectionFrame,
  parseDispatch,
} from "../packages/database/src/font-handoff.js";
import { sha256Hex } from "@latex-renderer/shared";
import { loadWorkerConfig } from "../apps/renderer-worker/src/config.js";
import * as reader from "../apps/renderer-worker/src/font-inspection.js";
import {
  nextFontRequest,
  processFontRequest,
} from "../apps/renderer-worker/src/font-intake.js";
import * as demand from "../deploy/scripts/worker-demand.mjs";
import {
  fontInspectionSchema,
  reviewedFontRecordSchema,
} from "../packages/contracts/src/font-supply.js";
import { prepareDurableFonts } from "../packages/renderer-core/src/durable-font-preparation.js";
import { localFontCatalogue } from "../packages/renderer-core/src/font-catalogue.js";
import * as parser from "../packages/renderer-core/src/font-parser.js";
import type { FontPreparationSnapshot } from "../packages/renderer-core/src/font-preparation.js";
import { directPreparationInspector } from "../packages/renderer-core/src/font-preparation-inspector.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import {
  describeBlob,
  file,
  inputs,
  original,
  runtime,
} from "./fixtures/font-source.js";
import { zipIntakeWorkspaces } from "./fixtures/zip-intake.js";
import { defined } from "./helpers/assert-defined.js";
import { registration } from "./helpers/font-evidence.js";

const uid = defined(process.geteuid?.());
const preparationId = "operation";
const secondFont = Buffer.from("opaque second font");

// Reader observations independent of the B6 rows. Put width first so that
// rebuilding the frame from schema-normalized faces would change its bytes.
function readerFixture(index: number) {
  const bytes = index ? secondFont : original;
  const output = describeBlob(bytes);
  const family = index ? "Alpha" : "Zulu";
  const inspection = fontInspectionSchema.parse({
    filename: index ? "Alpha.otf" : "Zulu.ttf",
    original: output,
    output,
    unpack: null,
    faces: [
      {
        index: 0,
        family,
        postScriptName: family + "-Regular",
        style: "Regular",
        weight: 400,
        width: 5,
        version: "1",
        variable: false,
        slant: "upright",
        colorTables: [],
        math: false,
        verticalMetrics: false,
        fsType: 0,
        outlines: index ? "cff" : "truetype",
      },
    ],
  });
  const { width, ...other } = defined(inspection.faces[0]);
  inspection.faces = [{ width, ...other }];
  return { bytes, inspection, engines: fontEngines(inspection.faces) };
}

function replyFrames(substitute = false) {
  return [0, 1].map((index) => {
    const {
      inspection: { output, faces },
    } = readerFixture(index);
    if (substitute && index) defined(faces[0]).verticalMetrics = true;
    return inspectionFrame(index ? "otf" : "ttf", output, faces);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function fixture(
  workerUid = uid,
  profile: "direct" | "collection" | "otc" | "oversized" = "direct",
) {
  const storageRoot = mkdtempSync(
    join(tmpdir(), "font-preparation-inspector-"),
  );
  const databasePath = join(storageRoot, "db");
  const db = new RendererDatabase(databasePath);
  const controller = new AbortController();
  onTestFinished(() => {
    controller.abort();
    db.close();
    rmSync(storageRoot, { recursive: true, force: true });
  });
  db.migrate();
  db.users.insertInvitation({
    id: "user",
    role: "user",
    displayName: "User",
    createdBy: "test",
    timestamp: "date",
  });
  db.serviceAccounts.insert({
    id: "account",
    ownerUserId: "user",
    name: "Service",
    clientType: "generic",
    timestamp: "date",
  });
  vi.stubEnv("RENDERER_RUNTIME_MODE", "classic");
  vi.stubEnv("WORKER_IDLE_ENABLED", "true");
  vi.stubEnv("STORAGE_ROOT", storageRoot);
  vi.stubEnv("DATABASE_PATH", databasePath);
  vi.stubEnv("RENDERER_IMAGE", runtime);
  vi.stubEnv("RENDERER_SECCOMP_PROFILE", join(storageRoot, "profile"));
  const config = {
    ...loadWorkerConfig(null, null),
    fontInspection: { apiUid: uid },
  };
  const wake = vi.spyOn(demand, "notifyWorker").mockResolvedValue(true);
  const host = vi.spyOn(parser, "inspectFont").mockImplementation(() => {
    throw new Error("Host font parser called");
  });
  const blobs = new Map(
    [...inputs].map(([hash, data]) => [hash, Buffer.from(data)]),
  );
  blobs.set(sha256Hex(secondFont), Buffer.from(secondFont));
  const files = [original, secondFont].map((bytes, index) => {
    const filename = index
      ? profile === "collection"
        ? "Alpha.ttc"
        : profile === "otc"
          ? "Alpha.OTC"
          : "Alpha.otf"
      : "Zulu.ttf";
    const family = index ? "Alpha" : "Zulu";
    const output = describeBlob(bytes);
    if (index && profile === "oversized") output.size = 32 * 1024 ** 2;
    const faces = [
      {
        ...defined(file.faces[0]),
        family,
        postScriptName: family + "-Regular",
      },
    ];
    const record = reviewedFontRecordSchema.parse({
      entry: {
        ...file,
        filename,
        faces,
        original: output,
        engines: ["lualatex", "xelatex"],
        source: {
          source: "google-fonts",
          itemId: family.toLowerCase(),
          version: "b".repeat(40),
          artifact: output,
        },
      },
      output,
      member: null,
      chargedBytes: Math.max(8192, output.size),
      path: "ofl/example/" + filename,
      releaseAssetPath: null,
    });
    const [detail] = fontInspectionSchema.shape.faces.parse(
      JSON.parse(registration().faces),
    );
    const inspection = fontInspectionSchema.parse({
      filename: filename === "Alpha.OTC" ? "Alpha.ttc" : filename,
      ...(filename === "Alpha.OTC" && { originalFilename: filename }),
      original: output,
      output,
      unpack: null,
      faces: [{ ...detail, ...faces[0], outlines: index ? "cff" : "truetype" }],
    });
    return { record, inspection };
  });
  const actor = { userId: "user", type: "service_account", id: "account" };
  const enabledSources = ["google-fonts"] as const;
  let live = true;
  const view = localFontCatalogue({
    complete: true,
    enabledSources,
    records: files.map(({ record }) => record),
  })(() => (live ? "acquire" : "read"));
  const names = files.map(({ record }) => record.entry.source.itemId);
  const budget = files.reduce(
    (sum, { record }) => sum + record.chargedBytes,
    0,
  );
  const state: FontPreparationSnapshot = {
    actor,
    enabledSources,
    administrator: false,
    scope: "private",
    phase: "preparation",
    policy: "automatic",
    origin: "document",
    inputDigest: sha256Hex("document"),
    runtimeDigest: runtime,
    thirdParty: false,
    outputs: ["pdf"],
    selected: [],
    remainingBytes: budget,
    scopes: new Set([
      "render:create",
      "render:project:read",
      "render:fonts:read",
      "render:fonts:write",
    ]),
    report: {
      engine: "lualatex",
      truncated: false,
      candidates: [],
      selectionIssues: [],
      unavailable: [],
      items: names.map((name, index) => ({
        name,
        path: "main.tex",
        line: index + 1,
        command: "\\setmainfont",
        status: "missing",
        runtime: "not_found",
        candidates: [],
      })),
    },
    local: {
      runtimeDigest: runtime,
      requests: new Map(
        names.map((name, index) => [index, { catalogue: view.matches(name) }]),
      ),
    },
    reviewed(pin) {
      const review = view.reviewed(pin);
      const expected = files.find(
        ({ record }) => record.entry.source.itemId === pin.itemId,
      );
      if (review && expected)
        return { ...review, inspection: expected.inspection };
    },
  };
  const supply = {
    preparationId,
    actor: { ...actor },
    files: structuredClone(files),
    blobs,
  };
  const inspect = directPreparationInspector(workerUid, supply);
  const owner = {
    db,
    storageRoot,
    maxUserStorageBytes: budget,
    current: () => state,
    inspect,
  };
  const run = (id = preparationId) =>
    prepareDurableFonts(id, owner, controller.signal);
  const rows = () =>
    db.raw.prepare("SELECT * FROM font_versions ORDER BY filename DESC").all();
  const isolated = vi
    .spyOn(reader, "inspectFontIsolated")
    .mockImplementation((_config, filename, bytes) => {
      const result = readerFixture(filename === "Zulu.ttf" ? 0 : 1);
      if (filename === "Alpha.ttc") result.inspection.filename = filename;
      expect(bytes).toEqual(result.bytes);
      return Promise.resolve(result);
    });
  async function start(
    trigger: () => ReturnType<typeof run> = () => run(supply.preparationId),
  ) {
    const ready = new Promise<void>((resolve) => {
      wake.mockImplementationOnce(() => {
        resolve();
        return Promise.resolve(true);
      });
    });
    const result = trigger();
    await Promise.race([
      ready,
      result.then(() => {
        throw new Error("No dispatch");
      }),
    ]);
    const request = defined(await nextFontRequest(storageRoot, uid));
    const workspace = join(storageRoot, ".zip-intake", request.slot, "work");
    const dispatch = parseDispatch(
      readFileSync(join(workspace, "font-request")),
    );
    const work = () =>
      processFontRequest(db, config, request, new AbortController().signal);
    async function reply(data: string) {
      const temp = join(workspace, "reply");
      await writeFile(temp, data, { mode: 0o640 });
      await rename(temp, join(workspace, "font-result"));
    }
    return { result, request, workspace, dispatch, work, reply };
  }
  async function refused() {
    expect(rows()).toEqual([]);
    expect(db.fonts.pendingBytes()).toBe(0);
    expect(
      db.raw.prepare("SELECT released FROM font_preparation_claims").get(),
    ).toMatchObject({ released: 1 });
    expect(await zipIntakeWorkspaces(storageRoot)).toEqual([]);
    expect(host).not.toHaveBeenCalled();
  }
  return {
    supply,
    files,
    start,
    run,
    db,
    storageRoot,
    controller,
    owner,
    rows,
    refused,
    isolated,
    host,
    wake,
    revoke: () => {
      live = false;
    },
  };
}

it("binds the service account's ordered TTF and OTF transfer to one claim and stages only private snapshots", async () => {
  const f = fixture();
  const stage = vi.spyOn(RendererFontStore.prototype, "stagePreparation");
  const { result, work, workspace, dispatch } = await f.start();
  expect(f.db.jobs.storageUsageForUser("user")).toBe(16384);
  expect(await f.run()).toBe("blocked");
  const { plan_hash: digest } = defined(
    f.db.raw.prepare("SELECT plan_hash FROM font_preparation_claims").get(),
  );
  const upload = readFileSync(join(workspace, "upload"));
  expect(upload).toEqual(
    Buffer.concat([
      Buffer.from("font-preparation-v1 " + String(digest) + "\n"),
      original,
      secondFont,
    ]),
  );
  expect(dispatch.transfer).toBe(sha256Hex(upload));
  expect(dispatch.files).toEqual(
    f.files.map(({ inspection }) => ({
      filename: inspection.filename,
      ...inspection.output,
    })),
  );
  for (const data of f.supply.blobs.values()) data.fill(0);
  expect(await work()).toBe(true);
  expect(await result).toBe("attempted");
  expect(f.isolated.mock.calls.map(([, name]) => name)).toEqual([
    "Zulu.ttf",
    "Alpha.otf",
  ]);
  expect(f.host).not.toHaveBeenCalled();
  expect(stage).toHaveBeenCalledOnce();
  const [, evidence] = defined(stage.mock.calls[0]);
  expect(evidence.files.map(({ frame }) => frame.toString())).toEqual(
    replyFrames(),
  );
  expect(f.rows()).toMatchObject(
    f.files.map(({ inspection }) => ({
      state: "staging",
      scope: "private",
      owner_user_id: "user",
      filename: inspection.filename,
      ...inspection.output,
    })),
  );
  expect(f.db.fonts.list("user")).toEqual([]);
  expect(await zipIntakeWorkspaces(f.storageRoot)).toEqual([]);
  for (const hash of f.supply.blobs.keys())
    expect(sha256Hex(readFileSync(join(f.storageRoot, "fonts", hash)))).toBe(
      hash,
    );
});

it.each(["collection", "oversized"] as const)(
  "refuses a %s batch before copying any supplied bytes",
  async (profile) => {
    const f = fixture(uid, profile);
    const read = vi.spyOn(f.supply.blobs, "get");
    expect(await f.run()).toBe("failed");
    expect(read).not.toHaveBeenCalled();
    expect(f.wake).not.toHaveBeenCalled();
    await f.refused();
  },
);

it.each([
  "actor",
  "operation",
  "order",
  "pin",
  "inspection",
  "font",
  "document",
  "missing",
  "extra",
  "space",
])(
  "refuses a supplied %s mismatch before publishing a request",
  async (fault) => {
    const f = fixture();
    const { files, blobs } = f.supply;
    const last = defined(files[1]);
    const notice = defined(file.license.documents[0]).blob;
    if (fault === "actor") f.supply.actor.id = "other";
    if (fault === "operation") f.supply.preparationId = "other";
    if (fault === "order") files.reverse();
    if (fault === "pin") last.record.entry.source.version = "c".repeat(40);
    if (fault === "inspection") defined(last.inspection.faces[0]).math = true;
    if (fault === "font") defined(blobs.get(last.record.output.sha256)).fill(0);
    if (fault === "document") defined(blobs.get(notice.sha256)).fill(0);
    if (fault === "missing") blobs.delete(file.license.evidence.sha256);
    if (fault === "extra") blobs.set(sha256Hex("extra"), Buffer.from("extra"));
    if (fault === "space")
      Object.assign(f.owner, { readFreeStorageBytes: () => 16384 });
    expect(await f.run()).toBe("failed");
    expect(f.wake).not.toHaveBeenCalled();
    await f.refused();
  },
);

it.each([
  "Worker UID",
  "second reader",
  "partial",
  "face",
  "order",
  "transfer",
])(
  "rejects the entire batch on a %s fault and spends the claim",
  async (fault) => {
    const f = fixture(fault === "Worker UID" ? uid + 1 : uid);
    const { result, work, request, reply, workspace } = await f.start();
    if (fault === "Worker UID" || fault === "second reader") {
      if (fault === "second reader")
        f.isolated
          .mockResolvedValueOnce(readerFixture(0))
          .mockRejectedValueOnce(new Error("second reader failed"));
      expect(await work()).toBe(true);
      expect(f.isolated).toHaveBeenCalledTimes(2);
    } else {
      if (fault === "transfer")
        await writeFile(join(workspace, "upload"), "substitution");
      const frames = replyFrames(fault === "face");
      if (fault === "partial") frames.pop();
      if (fault === "order") frames.reverse();
      await reply(request.digest + "\n" + frames.join("\n") + "\n");
    }
    expect(await result).toBe("failed");
    expect(await f.run()).toBe("blocked");
    await f.refused();
  },
);

it("rejects a previous request's complete reply on a reused slot", async () => {
  const f = fixture();
  const first = await f.start();
  await first.reply(first.request.digest + "\nFONT_UNAVAILABLE");
  expect(await first.result).toBe("failed");
  f.supply.preparationId = "new-operation";
  const second = await f.start();
  expect(second.request.slot).toBe(first.request.slot);
  expect(second.request.digest).not.toBe(first.request.digest);
  expect(await first.work()).toBe(false);
  await second.reply(
    first.request.digest + "\n" + replyFrames().join("\n") + "\n",
  );
  expect(await second.result).toBe("failed");
  await f.refused();
});

it.each(["cancel", "expiry", "review", "quota"])(
  "withdraws a pending request on %s without waiting for a Worker reply",
  async (fault) => {
    const f = fixture();
    const { result, request, work } = await f.start();
    if (fault === "cancel") f.controller.abort();
    if (fault === "expiry")
      vi.spyOn(Date, "now").mockReturnValue(request.expires);
    if (fault === "review") f.revoke();
    if (fault === "quota")
      f.db.settings.upsert(
        "max_user_storage_bytes",
        1,
        "test",
        new Date().toISOString(),
      );
    expect(await result).toBe(fault === "cancel" ? "cancelled" : "failed");
    expect(await work()).toBe(false);
    expect(f.isolated).not.toHaveBeenCalled();
    await f.refused();
  },
);

it("releases the direct inspection lease before challenging the stored B11 outputs", async () => {
  const f = fixture();
  f.owner.current().policy = "confirm";
  const { config, cleanup } = loadRuntime(f.storageRoot, runtime);
  config.databasePath = join(f.storageRoot, "db");
  const approved: Omit<PreparationLoadClaim, "leaseId"> = {
    actor: structuredClone(f.supply.actor),
    preparationId,
    planDigest: "",
    selected: [],
    runtimeDigest: runtime,
    engine: "lualatex",
    workerId: config.workerId,
    expiresAt: Date.now() + 60_000,
    outputs: f.files.map(({ inspection: { filename, faces, output } }) =>
      structuredClone({ filename, faces, output }),
    ),
  };
  const peer = loadReader({
    approved,
    inspections: [readerFixture(0).inspection, readerFixture(1).inspection],
  });
  const revoked = new AbortController();
  const loadCheck: PreparationLoadCheck = {
    current: () => (revoked.signal.aborted ? undefined : approved),
    async check(batch, signal, recheck) {
      await inspected;
      await recheck();
      await withFontLease(config, async (journal) => {
        const leaseId = defined(fontLeaseId(config, journal));
        const current = () =>
          revoked.signal.aborted ? undefined : { ...approved, leaseId };
        const worker = fontPreparationLoadUnderLease(
          f.db,
          config,
          journal,
          defined(current()),
          current,
          revoked.signal,
        );
        await worker.check(batch, signal, recheck);
      });
    },
  };
  const preview = await prepareDurableFonts(
    preparationId,
    { ...f.owner, loadCheck },
    f.controller.signal,
  );
  if (typeof preview === "string") throw new Error(preview);
  approved.planDigest = preview.digest;
  const { work, result } = await f.start(() =>
    preview.confirm(approved.actor, approved.planDigest),
  );
  const inspected = work();
  expect(await inspected).toBe(true);
  expect(await result).toBe("attempted");
  expect(f.isolated).toHaveBeenCalledTimes(2);
  expect(peer.writes[0]).toEqual(Buffer.concat([original, secondFont]));
  expect(peer.writes[1]).toHaveLength(32);
  expect(cleanup).toHaveBeenCalledOnce();
  expect(f.db.fonts.list("user")).toEqual([]);
  expect(f.host).not.toHaveBeenCalled();
});

it("binds a direct OTC approval to the normalized Worker request and private staging evidence", async () => {
  const f = fixture(uid, "otc");
  const stage = vi.spyOn(RendererFontStore.prototype, "stagePreparation");
  const { dispatch, work, result } = await f.start();
  expect(dispatch.files[1]?.filename).toBe("Alpha.ttc");
  expect(await work()).toBe(true);
  expect(await result).toBe("attempted");
  const [, evidence] = defined(stage.mock.calls[0]);
  expect(evidence.files[1]?.inspection).toMatchObject({
    filename: "Alpha.ttc",
    originalFilename: "Alpha.OTC",
    original: describeBlob(secondFont),
    output: describeBlob(secondFont),
    unpack: null,
  });
  expect(f.rows()[1]?.filename).toBe("Alpha.ttc");
});
