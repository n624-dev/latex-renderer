import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { sha256Hex } from "@latex-renderer/shared";
import { loadWorkerConfig } from "../apps/renderer-worker/src/config.js";
import * as reader from "../apps/renderer-worker/src/font-inspection.js";
import {
  nextFontRequest,
  processFontRequest,
} from "../apps/renderer-worker/src/font-intake.js";
import * as demand from "../deploy/scripts/worker-demand.mjs";
import {
  fontSupplyGeneration,
  inspectionFrame,
  prepareFontArchive,
  prepareFontSupply,
  verifyArchiveFile,
} from "../packages/database/src/font-handoff.js";
import * as parser from "../packages/renderer-core/src/font-parser.js";
import {
  debianFontSource,
  debianPreparationView,
} from "../packages/renderer-core/src/font-debian-source.js";
import {
  debianPreparationAdmission,
  prepareDebianFonts,
  prepareDirectReleaseFonts,
  prepareReleaseFonts,
  directReleasePreparationAdmission,
  releasePreparationAdmission,
  type DebianPreparation,
  type DirectReleasePreparation,
  type ReleasePreparation,
} from "../packages/renderer-core/src/font-preparation-supply.js";
import { fontReviewStore } from "../packages/renderer-core/src/font-review-store.js";
import * as reviewSource from "../packages/renderer-core/src/font-review-bundle.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import {
  bundle,
  ledger,
  ledgerReview,
  ledgerTime,
} from "./fixtures/font-review-ledger.js";
import { zipIntakeWorkspaces } from "./fixtures/zip-intake.js";
import { defined } from "./helpers/assert-defined.js";
import { debianFixture } from "./helpers/debian-font.js";
import { archiveResponse } from "./helpers/font-archive.js";
import { registration } from "./helpers/font-evidence.js";
import { approvalFor, encode, release } from "./helpers/font-review.js";
import { authority } from "./helpers/fontsource.js";
import { offlineSigningKeys } from "./helpers/offline-signing.js";
import { identity } from "./helpers/web-font.js";

const uid = defined(process.geteuid?.());
const runtime = "sha256:" + "a".repeat(64);
type Format = "woff" | "woff2" | "ttf";
type State = NonNullable<ReturnType<ReleasePreparation["current"]>>;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

// Opaque bytes and synthetic reader transcripts. The approval is established
// before any operation or slot exists. Face key order matters for the frame.
function fixtureFile(format: Format, archive: boolean, name = "Demo") {
  const input = release();
  input.observedAt = Date.now() - 1000;
  input.expiresAt = Date.now() + 100000;
  const { record, metadata } = input;
  const { entry } = record;
  const original = Buffer.from(name + " original");
  const output = format === "ttf" ? original : Buffer.from(name + " output");
  const artifact = archive ? Buffer.from(name + " archive") : original;
  const asset = defined(metadata.assets[0]);
  asset.name = name + (archive ? ".zip" : "." + format);
  asset.digest = "sha256:" + sha256Hex(artifact);
  asset.size = artifact.length;
  record.path = "foundry/demo/releases/download/v1/" + asset.name;
  record.chargedBytes = 8192;
  record.member = archive ? "fonts/別名." + format : null;
  record.output = identity(output);
  entry.filename = name + "." + format;
  entry.engines = ["lualatex", "xelatex"];
  entry.source.artifact = identity(artifact);
  entry.source.itemId = name.toLowerCase();
  entry.original = identity(original);
  defined(entry.license).rights.subsetPdf = "allow";
  const face = defined(entry.faces[0]);
  face.family = name;
  face.postScriptName = name + "-Regular";
  const details = {
    width: 5,
    ...face,
    slant: "upright",
    version: "1",
    variable: false,
    colorTables: [],
    math: false,
    verticalMetrics: false,
    fsType: 0,
    outlines: "truetype",
  };
  const frame = Buffer.from(inspectionFrame("ttf", record.output, [details]));
  const receipt = [
    1,
    format,
    original.length,
    sha256Hex(original),
    process.versions.node,
    format === "woff" ? process.versions.zlib : process.versions.brotli,
    "ttf",
    "7:" + "c".repeat(64),
  ].join(" ");
  const report =
    format === "ttf"
      ? frame
      : Buffer.concat([
          Buffer.from(receipt + "\n"),
          frame,
          Buffer.from("\n"),
          output,
        ]);
  const response = record.member
    ? archiveResponse(record.member, report, original)
    : report;
  const { inspection, optionsBytes } = verifyArchiveFile(
    { entry, member: record.member, output: record.output },
    original,
    report,
  );
  return {
    input,
    artifact,
    frame,
    report,
    original,
    output,
    response,
    optionsBytes,
    expected: { inspection, frameSha256: sha256Hex(frame) },
  };
}

function fixture(files = [fixtureFile("woff2", false)]) {
  const store = authority();
  const { db, path } = store;
  const workerDb = store.open();
  const apiReviews = store.open();
  const workerReviews = store.open();
  const controller = new AbortController();
  const shutdown = new AbortController();
  onTestFinished(() => {
    controller.abort();
    shutdown.abort();
    for (const connection of [apiReviews, workerReviews, workerDb])
      connection.close();
  });
  const storageRoot = dirname(path);
  vi.stubEnv("RENDERER_RUNTIME_MODE", "classic");
  vi.stubEnv("WORKER_IDLE_ENABLED", "true");
  vi.stubEnv("STORAGE_ROOT", storageRoot);
  vi.stubEnv("DATABASE_PATH", path);
  vi.stubEnv("RENDERER_IMAGE", runtime);
  vi.stubEnv("RENDERER_SECCOMP_PROFILE", join(storageRoot, "profile"));
  const config = {
    ...loadWorkerConfig(null, null),
    fontInspection: { apiUid: uid },
  };
  const now = Date.now();
  const timestamp = new Date(now).toISOString();
  const scopes = [
    "render:create",
    "render:project:read",
    "render:fonts:read",
    "render:fonts:write",
  ] as const;
  db.serviceAccounts.insert({
    id: "account",
    ownerUserId: "owner",
    name: "Service",
    clientType: "generic",
    timestamp,
  });
  db.apiKeys.insert({
    id: "key",
    serviceAccountId: "account",
    name: "Test",
    prefix: "test",
    kind: "render",
    secretHash: "hash",
    pepperId: "test",
    createdAt: timestamp,
    createdBy: "owner",
    scopes: [...scopes],
  });
  const approvals = files.map((f) => approvalFor(f.input));
  const state: State = {
    actor: { userId: "owner", type: "service_account", id: "account" },
    scopes: new Set(scopes),
    administrator: false,
    enabledSources: ["github-releases"],
    phase: "preparation",
    scope: "private",
    thirdParty: false,
    outputs: ["pdf"],
    selected: [],
    policy: "automatic",
    origin: "document",
    inputDigest: sha256Hex("document"),
    runtimeDigest: runtime,
    local: { runtimeDigest: runtime },
    report: {
      engine: "lualatex",
      truncated: false,
      candidates: [],
      selectionIssues: [],
      unavailable: [],
      items: files.map(({ input }, index) => ({
        name: defined(input.record.entry.faces[0]).family,
        path: "main.tex",
        line: index + 1,
        command: "\\setmainfont",
        status: "missing",
        runtime: "not_found",
        candidates: [],
      })),
    },
  };
  function service(connection: typeof db, reviews: typeof db) {
    const live = structuredClone(state);
    const register = { complete: true, approvals: structuredClone(approvals) };
    const inspections = structuredClone(files.map((file) => file.expected));
    const operation: ReleasePreparation = {
      db: connection,
      reviews,
      storageRoot,
      maxUserStorageBytes: 1024 ** 2,
      preparationId: "internal-operation",
      grant: {
        userId: "owner",
        securityVersion: 1,
        credential: { type: "service_account", id: "account", apiKeyId: "key" },
        deadline: now + 60000,
        generation: fontSupplyGeneration(connection),
      },
      current: () => live,
      authorize: () => "acquire",
    };
    const owner: DirectReleasePreparation = {
      ...operation,
      register: { now: () => Date.now(), current: () => register },
      expected: (pin, digest) =>
        inspections[
          approvals.findIndex(
            (a) => a.sha256 === digest && a.pin.itemId === pin.itemId,
          )
        ],
    };
    return { operation, owner, live, register, inspections };
  }
  const api = service(db, apiReviews);
  const worker = service(workerDb, workerReviews);
  const catalogue = fontReviewStore(db, api.owner.register);
  for (const { input } of files)
    catalogue.add(input.record.entry.source, encode(input));
  const row = registration();
  const documents = [
    row.licenseText,
    "Declaration for " + row.id,
    "Notice",
  ].map((text) => Buffer.from(text));
  const blobs = new Map(
    [...documents, ...files.map((f) => f.artifact)].map((bytes) => [
      sha256Hex(bytes),
      bytes,
    ]),
  );
  const requests: ReturnType<typeof releasePreparationAdmission>[] = [];
  const deliverClaim = vi.fn((id: string) => {
    requests.push(
      directReleasePreparationAdmission(
        worker.owner,
        requests.length,
        id,
        shutdown.signal,
      ),
    );
    return true;
  });
  const run = () =>
    prepareDirectReleaseFonts(
      api.owner,
      { workerUid: uid, blobs, deliverClaim },
      controller.signal,
    );
  const host = vi.spyOn(parser, "inspectFont").mockImplementation(() => {
    throw new Error("Host font parser called");
  });
  const wake = vi.spyOn(demand, "notifyWorker").mockResolvedValue(true);
  const stage = vi.spyOn(RendererFontStore.prototype, "stagePreparation");
  const reply = (bytes: Buffer) =>
    defined(files.find((f) => f.artifact.equals(bytes))).response;
  const direct = vi
    .spyOn(reader, "inspectFontSupplyIsolated")
    .mockImplementation((_config, supply, bytes) => {
      const plan = prepareFontSupply(supply, bytes);
      plan.checkInput(bytes);
      const response = reply(bytes);
      return Promise.resolve({ ...plan.verify(bytes, response), response });
    });
  const archive = vi
    .spyOn(reader, "inspectFontArchiveIsolated")
    .mockImplementation((_config, supply, bytes) => {
      const plan = prepareFontArchive(supply, bytes);
      plan.checkInput(bytes);
      const response = reply(bytes);
      return Promise.resolve({ ...plan.verify(bytes, response), response });
    });
  async function start(begin: () => ReturnType<typeof run> = run) {
    const ready = files.map(() => {
      let notify: () => void;
      const pending = new Promise<void>((resolve) => {
        notify = resolve;
      });
      wake.mockImplementationOnce(() => {
        notify();
        return Promise.resolve(true);
      });
      return pending;
    });
    const result = begin();
    async function next(index: number) {
      await Promise.race([
        defined(ready[index]),
        result.then(() => {
          throw new Error("No dispatch");
        }),
      ]);
      const candidate = defined(await nextFontRequest(storageRoot, uid));
      const admission = defined(requests[index]);
      const workspace = join(
        storageRoot,
        ".zip-intake",
        candidate.slot,
        "work",
      );
      const work = () =>
        processFontRequest(
          workerDb,
          config,
          candidate,
          shutdown.signal,
          admission,
        );
      return { admission, workspace, work };
    }
    return { result, next, ...(await next(0)) };
  }
  const rows = () =>
    db.raw.prepare("SELECT * FROM font_versions ORDER BY filename").all();
  async function clean() {
    expect(host).not.toHaveBeenCalled();
    expect(db.fonts.list("owner")).toEqual([]);
    expect(
      db.raw
        .prepare(
          "SELECT resource_id FROM idempotency_records WHERE operation='font-supply.inspect'",
        )
        .all(),
    ).toEqual(requests.map(() => ({ resource_id: null })));
    expect(await zipIntakeWorkspaces(storageRoot)).toEqual([]);
  }
  async function refused() {
    await clean();
    expect(rows()).toEqual([]);
    expect(db.fonts.pendingBytes()).toBe(0);
    expect(stage).not.toHaveBeenCalled();
  }
  return {
    api,
    worker,
    db,
    workerDb,
    blobs,
    files,
    documents,
    approvals,
    catalogue,
    controller,
    shutdown,
    storageRoot,
    requests,
    deliverClaim,
    run,
    start,
    rows,
    stage,
    direct,
    archive,
    wake,
    clean,
    refused,
  };
}

function ledgerFixture() {
  vi.spyOn(Date, "now").mockReturnValue(ledgerTime);
  const read = vi
    .spyOn(reviewSource, "readReviewBundle")
    .mockReturnValue(bundle());
  const file = fixtureFile("ttf", true);
  file.input = ledgerReview();
  const f = fixture([file]);
  const api = f.api.operation;
  const worker = f.worker.operation;
  const run = () =>
    prepareReleaseFonts(
      api,
      { workerUid: uid, blobs: f.blobs, deliverClaim: f.deliverClaim },
      f.controller.signal,
    );
  const admit = (id: string) =>
    releasePreparationAdmission(worker, 0, id, f.shutdown.signal);
  f.deliverClaim.mockImplementation((id) => {
    f.requests.push(admit(id));
    return true;
  });
  return { f, file, read, run, admit, api, worker };
}

it.each(["approved", "changed face", "changed frame"])(
  "checks the %s ZIP reply against the independent application ledger on both sides",
  async (mode) => {
    const { f, file, run } = ledgerFixture();
    const { result, work } = await f.start(run);
    if (mode !== "approved") {
      // Both responses pass the catalogue summary. The second changes
      // only JSON key order in the authenticated frame.
      const inspection = file.expected.inspection;
      const face = defined(inspection.faces[0]);
      const frame = inspectionFrame("ttf", inspection.output, [
        mode === "changed face" ? { ...face, math: true } : face,
      ]);
      expect(frame).not.toEqual(file.frame.toString());
      file.response = archiveResponse(
        defined(file.input.record.member),
        Buffer.from(frame),
        file.original,
      );
    }
    expect(await work()).toBe(true);
    expect(await result).toBe(mode === "approved" ? "attempted" : "failed");
    if (mode === "approved") {
      expect(f.stage).toHaveBeenCalledOnce();
      await f.clean();
    } else await f.refused();
  },
);

const ledgerFaults = [
  "empty",
  "expired",
  "version",
  "evidence",
  "register",
  "expected",
  "digest",
  "permission",
] as const;

function invalidateLedger(
  { f, read, api, worker }: ReturnType<typeof ledgerFixture>,
  side: "api" | "worker",
  fault: (typeof ledgerFaults)[number],
) {
  const owner = side === "api" ? api : worker;
  if (fault === "empty") read.mockReturnValue(bundle(ledger([])));
  if (fault === "expired")
    read.mockReturnValue(bundle({ ...ledger(), expiresAt: ledgerTime }));
  if (fault === "version") read.mockReturnValue(bundle(ledger(), "9.2.0"));
  if (fault === "evidence") {
    const input = ledger();
    defined(input.entries[0]).evidence[0] = "changed";
    read.mockReturnValue(bundle(input));
  }
  if (fault === "register" || fault === "expected")
    Object.assign(owner, { [fault]: f[side].owner[fault] });
  if (fault === "digest")
    f[side].live.sourceAuthorizationDigest = sha256Hex("caller");
  if (fault === "permission") owner.authorize = () => "read";
}

it.each(ledgerFaults)(
  "blocks API dispatch on ledger fault %s",
  async (fault) => {
    const fixture = ledgerFixture();
    invalidateLedger(fixture, "api", fault);
    expect(await fixture.run()).toBe("blocked");
    expect(fixture.f.deliverClaim).not.toHaveBeenCalled();
    await fixture.f.refused();
  },
);

it.each([
  ...ledgerFaults,
  "different ledger",
  "deadline",
  "operation",
  "withdrawal",
] as const)(
  "rejects Worker admission on %s without consuming the claim",
  async (fault) => {
    const fixture = ledgerFixture();
    const { f, read, worker, run, admit } = fixture;
    const second = bundle({ ...ledger(), issuedAt: ledgerTime });
    f.deliverClaim.mockImplementationOnce((id) => {
      if (fault === "different ledger") read.mockReturnValue(second);
      else if (fault === "deadline") worker.grant.deadline--;
      else if (fault === "operation") worker.preparationId = "other-operation";
      else if (fault !== "withdrawal")
        invalidateLedger(fixture, "worker", fault);
      f.requests.push(admit(id));
      read.mockReturnValue(bundle());
      return true;
    });
    const { admission, result, work } = await f.start(run);
    if (fault === "different ledger") read.mockReturnValue(second);
    if (fault === "withdrawal") {
      expect(admission.current()).toBeDefined();
      read.mockReturnValue(bundle(ledger([])));
    }
    expect(admission.current()).toBeUndefined();
    read.mockReturnValue(bundle());
    expect(admission.claim(defined(f.deliverClaim.mock.calls[0])[0])).toBe(
      false,
    );
    if (fault === "withdrawal") f.controller.abort();
    expect(await work()).toBe(false);
    f.controller.abort();
    expect(await result).toBe("cancelled");
    expect(f.archive).not.toHaveBeenCalled();
    await f.refused();
  },
);

it("blocks confirmation after withdrawal of the API ledger", async () => {
  const { f, read, run } = ledgerFixture();
  f.api.live.policy = "confirm";
  const preview = await run();
  if (typeof preview === "string") throw new Error("Missing preview");
  read.mockReturnValue(bundle(ledger([])));
  expect(await preview.confirm(preview.plan.actor, preview.digest)).toBe(
    "blocked",
  );
  expect(f.deliverClaim).not.toHaveBeenCalled();
  await f.refused();
});

for (const [format, zip] of [
  ["woff", false],
  ["woff2", false],
  ["ttf", true],
  ["woff2", true],
] as const)
  it(`confirms and stages the exact ${zip ? "ZIP member" : "direct asset"} (${format}) once`, async () => {
    const file = fixtureFile(format, zip);
    const f = fixture([file]);
    f.api.live.policy = f.worker.live.policy = "confirm";
    const preview = await f.run();
    if (typeof preview === "string") throw new Error("Missing preview");
    const { plan, confirm, digest } = preview;
    const approval = defined(f.approvals[0]);
    expect(plan.files).toMatchObject([
      { reviewSha256: approval.sha256, ...file.expected },
    ]);
    const { member } = file.input.record;
    if (member) {
      expect(plan.files[0]?.memberSha256).toBe(
        sha256Hex(JSON.stringify(member)),
      );
      expect(JSON.stringify(plan)).not.toContain(member);
    }
    expect(f.deliverClaim).not.toHaveBeenCalled();
    const { result, admission, workspace, work } = await f.start(() =>
      confirm(plan.actor, digest),
    );
    expect(await confirm(plan.actor, digest)).toBe("blocked");
    expect(f.db.fonts.pendingBytes()).toBe(plan.charge);
    const claim = defined(f.deliverClaim.mock.calls[0])[0];
    expect(admission.current()).toMatchObject({
      claimId: claim,
      reviewSha256: approval.sha256,
      supply: { member },
    });
    for (const name of ["font-request", "upload"]) {
      const data = readFileSync(join(workspace, name));
      for (const secret of [
        claim,
        approval.sha256,
        "internal-operation",
        ...(member ? [member] : []),
      ])
        expect(data.includes(secret)).toBe(false);
    }
    expect(await work()).toBe(true);
    expect(await result).toBe("attempted");
    expect(admission.claim(claim)).toBe(false);
    expect(
      directReleasePreparationAdmission(
        f.worker.owner,
        0,
        claim,
        f.controller.signal,
      ).current(),
    ).toBeUndefined();
    expect(f.stage).toHaveBeenCalledOnce();
    const [, evidence] = defined(f.stage.mock.calls[0]);
    expect(evidence.files).toEqual([
      { member, inspection: file.expected.inspection, frame: file.frame },
    ]);
    const contents = [
      file.original,
      file.output,
      ...f.documents,
      ...(file.optionsBytes ? [file.optionsBytes] : []),
    ];
    expect(evidence.blobs.size).toBe(
      new Set(contents.map((data) => sha256Hex(data))).size,
    );
    for (const data of contents)
      expect(
        readFileSync(join(f.storageRoot, "fonts", sha256Hex(data))),
      ).toEqual(data);
    if (zip) expect(evidence.blobs.has(sha256Hex(file.artifact))).toBe(false);
    expect(f.rows()).toMatchObject([
      {
        scope: "private",
        state: "staging",
        origin: "github-releases",
        owner_user_id: "owner",
        ...identity(file.output),
      },
    ]);
    await f.clean();
  });

it.each(["success", "failure", "cancel"])(
  "uses two independent receipts with one staging exchange on batch %s",
  async (outcome) => {
    const f = fixture([
      fixtureFile("woff", false),
      fixtureFile("woff2", true, "Second"),
    ]);
    const first = await f.start();
    expect(await first.work()).toBe(true);
    const second = await first.next(1);
    expect(first.admission.current()).toBeUndefined();
    expect(f.rows()).toEqual([]);
    expect(f.db.fonts.pendingBytes()).toBe(16384);
    expect(await f.run()).toBe("blocked");
    const ids = f.deliverClaim.mock.calls.map(([id]) => id);
    expect(new Set(ids).size).toBe(2);
    expect(
      directReleasePreparationAdmission(
        f.worker.owner,
        0,
        defined(ids[1]),
        f.controller.signal,
      ).current(),
    ).toBeUndefined();
    if (outcome === "cancel") f.controller.abort();
    else {
      if (outcome === "failure")
        f.archive.mockRejectedValueOnce(new Error("stopped"));
      expect(await second.work()).toBe(true);
    }
    if (outcome === "success") {
      expect(await first.result).toBe("attempted");
      expect(f.rows()).toHaveLength(2);
      expect(f.stage).toHaveBeenCalledOnce();
      await f.clean();
    } else {
      expect(await first.result).toBe(
        outcome === "cancel" ? "cancelled" : "failed",
      );
      await f.refused();
    }
    expect(await f.run()).toBe(outcome === "cancel" ? "cancelled" : "blocked");
  },
);

it.each([
  "server",
  "backup",
  "restore",
  "unpack",
  "privateUse",
  "embedPdf",
  "subsetPdf",
] as const)("requires an explicit %s right before dispatch", async (right) => {
  const file = fixtureFile("woff2", true);
  defined(file.input.record.entry.license).rights[right] = "unknown";
  const f = fixture([file]);
  expect(await f.run()).toBe("blocked");
  expect(f.deliverClaim).not.toHaveBeenCalled();
  await f.refused();
});

it.each([
  "direct TTF",
  "Fontsource",
  "register",
  "repository",
  "read-only pin",
  "inspection",
  "phase",
  "document",
  "actor",
  "scopes",
  "input budget",
])("blocks %s before issuing any inspection", async (fault) => {
  const f = fixture([
    fixtureFile(fault === "direct TTF" ? "ttf" : "woff2", false),
  ]);
  const { owner, register, live, inspections } = f.api;
  if (fault === "Fontsource")
    live.enabledSources = ["fontsource", "github-releases"];
  if (fault === "register") register.complete = false;
  if (fault === "repository") defined(register.approvals[0]).repositoryId = 99;
  if (fault === "read-only pin") owner.authorize = () => "read";
  if (fault === "inspection")
    defined(inspections[0]).inspection.original.sha256 = sha256Hex("other");
  if (fault === "phase") live.phase = "running";
  if (fault === "document") live.origin = "log";
  if (fault === "actor") live.actor.id = "other";
  if (fault === "scopes")
    f.db.raw.exec(
      `UPDATE api_keys SET scopes_json='["render:project:read","render:fonts:read","render:fonts:write"]'`,
    );
  if (fault === "input budget") live.remainingBytes = 8191;
  expect(await f.run()).toBe("blocked");
  expect(f.deliverClaim).not.toHaveBeenCalled();
  await f.refused();
});

it.each(["artifact", "document", "missing", "extra", "space", "delivery"])(
  "rejects %s before publishing the slot and spends the hold",
  async (fault) => {
    const f = fixture([fixtureFile("woff", true)]);
    const hash = sha256Hex(defined(f.files[0]).artifact);
    if (fault === "artifact") defined(f.blobs.get(hash)).fill(0);
    if (fault === "document") defined(f.documents[0]).fill(0);
    if (fault === "missing") f.blobs.delete(hash);
    if (fault === "extra") f.blobs.set(sha256Hex("x"), Buffer.from("x"));
    if (fault === "space") f.api.owner.readFreeStorageBytes = () => 8192;
    if (fault === "delivery")
      f.deliverClaim.mockImplementationOnce((id) => {
        f.requests.push(
          directReleasePreparationAdmission(
            f.worker.owner,
            0,
            id,
            f.controller.signal,
          ),
        );
        return false;
      });
    expect(await f.run()).toBe("failed");
    expect(f.wake).not.toHaveBeenCalled();
    expect(await f.run()).toBe("blocked");
    await f.refused();
  },
);

it.each(["member", "original", "output", "options", "frame", "face"])(
  "discards a mismatched %s from the restricted reply",
  async (fault) => {
    const file = fixtureFile("woff2", true);
    const { inspection } = file.expected;
    if (fault === "options")
      defined(inspection.unpack).options.sha256 = sha256Hex("other");
    if (fault === "frame")
      file.expected.frameSha256 = sha256Hex(
        inspectionFrame("ttf", inspection.output, inspection.faces),
      );
    if (fault === "face") defined(inspection.faces[0]).math = true;
    const f = fixture([file]);
    const { result, work } = await f.start();
    const { member } = file.input.record;
    if (fault === "member")
      file.response = archiveResponse(
        "fonts/other.woff2",
        file.report,
        file.original,
      );
    if (fault === "original")
      file.response = archiveResponse(
        defined(member),
        file.report,
        Buffer.alloc(file.original.length),
      );
    if (fault === "output")
      file.response.fill(0, file.response.length - file.output.length);
    expect(await work()).toBe(true);
    expect(await result).toBe("failed");
    expect(f.archive).toHaveBeenCalledOnce();
    await f.refused();
  },
);

it.each([
  "approval",
  "revocation",
  "deadline",
  "lease",
  "credential",
  "quota",
  "hold",
  "stop",
])("withdraws pending work on %s", async (fault) => {
  const f = fixture();
  const { result, work } = await f.start();
  if (fault === "approval") f.api.register.approvals = [];
  if (fault === "revocation") {
    const { pin, sha256 } = defined(f.approvals[0]);
    f.catalogue.revoke(pin, sha256);
  }
  if (fault === "deadline")
    vi.spyOn(Date, "now").mockReturnValue(f.api.owner.grant.deadline);
  if (fault === "lease") f.api.owner.current = () => undefined;
  if (fault === "credential")
    f.db.apiKeys.revoke("key", new Date().toISOString());
  if (fault === "quota")
    f.db.settings.upsert(
      "max_user_storage_bytes",
      1,
      "test",
      new Date().toISOString(),
    );
  if (fault === "hold")
    f.db.raw.exec("UPDATE font_preparation_claims SET released=1");
  if (fault === "stop") f.controller.abort();
  expect(await result).toBe(fault === "stop" ? "cancelled" : "failed");
  expect(await work()).toBe(false);
  expect(f.direct).not.toHaveBeenCalled();
  await f.refused();
});

it.each(["plan", "approval", "credential", "expected frame"])(
  "requires independent Worker %s before consuming the receipt",
  async (fault) => {
    const f = fixture();
    const { admission, result, work } = await f.start();
    if (fault === "plan")
      f.worker.live.inputDigest = sha256Hex("another document");
    if (fault === "approval") f.worker.register.complete = false;
    if (fault === "credential") f.worker.owner.grant.securityVersion++;
    if (fault === "expected frame")
      defined(f.worker.inspections[0]).frameSha256 = sha256Hex("other");
    expect(admission.current()).toBeUndefined();
    expect(await work()).toBe(false);
    f.controller.abort();
    expect(await result).toBe("cancelled");
    expect(f.direct).not.toHaveBeenCalled();
    await f.refused();
  },
);

it.each(["register", "ledger"])(
  "rolls back the entire exchange if the %s withdraws during reservation",
  async (source) => {
    const bundled = source === "ledger" ? ledgerFixture() : undefined;
    const f = bundled?.f ?? fixture();
    const reserve = f.db.fonts.reserve.bind(f.db.fonts);
    vi.spyOn(f.db.fonts, "reserve").mockImplementationOnce((...args) => {
      reserve(...args);
      if (bundled) bundled.read.mockReturnValue(bundle(ledger([])));
      else f.api.register.complete = false;
    });
    const { work, result } = await f.start(bundled?.run);
    expect(await work()).toBe(true);
    expect(await result).toBe("failed");
    expect(f.stage).toHaveBeenCalledOnce();
    expect(f.db.fonts.pendingBytes()).toBe(0);
    expect(f.rows()).toEqual([]);
    await f.clean();
  },
);

describe.runIf(process.env.CI === "true" && process.platform === "linux")(
  "signed Debian main preparation",
  () => {
    let keys: ReturnType<typeof offlineSigningKeys>;
    beforeAll(() => {
      keys = offlineSigningKeys();
      return keys.close;
    }, 30000);

    function debian(format: Format = "woff2", ambiguous = false) {
      // Leave a valid, unrelated catalogue approval for the same family in place.
      const file = fixtureFile(format, true);
      const f = fixture([file]);
      const now = Date.now();
      const member = "usr/share/fonts/demo/Exact." + format;
      const {
        policy,
        record,
        metadata,
        file: pool,
      } = debianFixture(now, "amd64", "all", member, file.original);
      file.artifact = pool.bytes;
      file.response = archiveResponse(member, file.report, file.original);
      const pin = record.entry.source;
      record.entry = { ...file.input.record.entry, source: pin };
      record.output = identity(file.output);
      record.chargedBytes = 8192;
      if (ambiguous) {
        const other = structuredClone(defined(policy.reviews[0]));
        other.record.entry.source.itemId = "second";
        other.record.member = "usr/share/fonts/demo/Second." + format;
        policy.reviews = [...policy.reviews, other];
      }
      policy.publicKey = keys.gpg(["--export", keys.pin]);
      policy.keySha256 = sha256Hex(policy.publicKey);
      policy.primaryFingerprint = keys.pin;
      policy.signerFingerprint = keys.subkey;
      const files = metadata();
      files.signature.bytes = keys.sign(files.release.bytes);
      function verified() {
        const source = debianFontSource(policy);
        source.refresh(files);
        return source;
      }
      // A separate offline review precedes both services and the operation.
      const binding = defined(
        debianPreparationView(verified(), () => "acquire")?.binding(pin),
      );
      function service({ owner, live, inspections }: typeof f.api) {
        live.enabledSources = ["debian-main"];
        live.policy = "confirm";
        const approval = {
          complete: true,
          revoked: false,
          observedAt: now,
          expiresAt: now + 90000,
          date: binding.date,
          releaseSha256: binding.releaseSha256,
          snapshotSha256: binding.snapshotSha256,
          reviewSha256: binding.reviewSha256,
          pin: structuredClone(pin),
        };
        const operation: DebianPreparation = {
          db: owner.db,
          storageRoot: owner.storageRoot,
          maxUserStorageBytes: owner.maxUserStorageBytes,
          preparationId: owner.preparationId,
          grant: owner.grant,
          current: () => owner.current(),
          authorize: owner.authorize,
          pin: structuredClone(pin),
          source: verified(),
          authority: { current: () => approval },
          expected: (selected, digest) =>
            selected.itemId === pin.itemId && digest === binding.reviewSha256
              ? inspections[0]
              : undefined,
        };
        return { operation, approval, live, inspections };
      }
      const api = service(f.api);
      const worker = service(f.worker);
      const admit = (id: string) =>
        debianPreparationAdmission(worker.operation, id, f.shutdown.signal);
      const readPackage = vi.fn((signal: AbortSignal) => {
        signal.throwIfAborted();
        expect(f.db.raw.isTransaction).toBe(false);
        expect(f.workerDb.fonts.pendingBytes()).toBe(record.chargedBytes);
        expect(f.deliverClaim).not.toHaveBeenCalled();
        return pool;
      });
      const blobs = new Map(f.documents.map((b) => [sha256Hex(b), b]));
      f.deliverClaim.mockImplementation((id) => {
        f.requests.push(admit(id));
        return true;
      });
      const run = () =>
        prepareDebianFonts(
          api.operation,
          {
            workerUid: uid,
            blobs,
            readPackage,
            deliverClaim: f.deliverClaim,
          },
          f.controller.signal,
        );
      async function preview() {
        const result = await run();
        if (typeof result === "string")
          throw new Error("Missing Debian preview");
        return {
          ...result,
          accept: () => result.confirm(result.plan.actor, result.digest),
        };
      }
      return {
        ...f,
        api,
        worker,
        run,
        preview,
        blobs,
        readPackage,
        admit,
        pool,
        file,
        member,
        binding,
        files,
        policy,
      };
    }

    it.each(["ttf", "woff2"] as const)(
      "stages only the confirmed %s after a committed hold and one Worker approval",
      async (format) => {
        const f = debian(format);
        const { plan, accept } = await f.preview();
        const competing = await f.preview();
        expect(plan.files).toMatchObject([
          {
            ...f.file.expected,
            archive: true,
            reviewSha256: f.binding.reviewSha256,
            memberSha256: sha256Hex(JSON.stringify(f.member)),
          },
        ]);
        for (const path of [f.member, f.pool.path])
          expect(JSON.stringify(plan)).not.toContain(path);
        expect(f.readPackage).not.toHaveBeenCalled();
        const { result, work, admission, workspace } = await f.start(accept);
        expect(f.readPackage).toHaveBeenCalledOnce();
        expect(await accept()).toBe("blocked");
        expect(await competing.accept()).toBe("blocked");
        const claim = defined(f.deliverClaim.mock.calls[0])[0];
        expect(admission.current()).toMatchObject({
          claimId: claim,
          supply: { member: f.member, entry: { source: f.api.operation.pin } },
        });
        const request = readFileSync(join(workspace, "font-request"), "utf8");
        expect(request).toContain("artifact.deb");
        expect(request).not.toContain(claim);
        expect(request).not.toContain(f.member);
        expect(await work()).toBe(true);
        expect(await result).toBe("attempted");
        expect(f.admit(claim).current()).toBeUndefined();
        expect(admission.claim(claim)).toBe(false);
        expect(await (await f.preview()).accept()).toBe("blocked");
        expect(f.readPackage).toHaveBeenCalledOnce();
        expect(f.archive).toHaveBeenCalledOnce();
        expect(f.direct).not.toHaveBeenCalled();
        expect(f.rows()).toMatchObject([
          {
            state: "staging",
            scope: "private",
            owner_user_id: "owner",
            origin: "debian-main",
            ...identity(f.file.output),
          },
        ]);
        const [, evidence] = defined(f.stage.mock.calls[0]);
        expect(evidence.files).toEqual([
          {
            member: f.member,
            inspection: f.file.expected.inspection,
            frame: f.file.frame,
          },
        ]);
        expect(evidence.blobs.has(sha256Hex(f.pool.bytes))).toBe(false);
        for (const bytes of [f.file.original, f.file.output, ...f.documents])
          expect(
            readFileSync(join(f.storageRoot, "fonts", sha256Hex(bytes))),
          ).toEqual(bytes);
        await f.clean();
      },
    );

    it.each([
      "automatic",
      "Fontsource",
      "ambiguous",
      "unrelated catalogue approval only",
      "incomplete",
      "pin",
      "review",
      "rollback",
      "same date",
      "snapshot",
      "expiry",
      "inspection",
      "unverified",
      "signature",
      "copied view",
      "changed member",
      "credential",
      "permission",
      "quota",
    ])("refuses %s before reading any package", async (fault) => {
      const f = debian("ttf", fault === "ambiguous");
      const { live, operation, approval } = f.api;
      if (fault === "automatic") live.policy = "automatic";
      if (fault === "Fontsource")
        live.enabledSources = ["debian-main", "fontsource"];
      if (fault === "unrelated catalogue approval only")
        operation.authority.current = () => undefined;
      if (fault === "incomplete") approval.complete = false;
      if (fault === "pin") operation.pin.version = "2";
      if (fault === "review") approval.reviewSha256 = sha256Hex("other member");
      if (fault === "rollback") approval.date += 1000;
      if (fault === "same date")
        approval.releaseSha256 = sha256Hex("other release");
      if (fault === "snapshot")
        approval.snapshotSha256 = sha256Hex("other policy");
      if (fault === "expiry") approval.expiresAt = operation.grant.deadline - 1;
      if (fault === "inspection") operation.expected = () => undefined;
      if (fault === "unverified") operation.source = debianFontSource(f.policy);
      if (fault === "signature") {
        operation.source = debianFontSource(f.policy);
        f.files.signature.bytes = keys.sign(f.files.release.bytes, keys.other);
        expect(() => operation.source.refresh(f.files)).toThrow();
      }
      if (fault === "copied view") operation.source = { ...operation.source };
      if (fault === "changed member") {
        defined(f.policy.reviews[0]).record.member =
          "usr/share/fonts/demo/Other.ttf";
        operation.source = debianFontSource(f.policy);
        operation.source.refresh(f.files);
      }
      if (fault === "credential")
        f.db.apiKeys.revoke("key", new Date().toISOString());
      if (fault === "permission") operation.authorize = () => "read";
      if (fault === "quota") live.remainingBytes = 8191;
      expect(await f.run()).toBe("blocked");
      expect(f.readPackage).not.toHaveBeenCalled();
      await f.refused();
    });

    it.each(["digest", "actor", "refresh", "revoke", "expired", "document"])(
      "consumes confirmation on %s without taking a hold",
      async (fault) => {
        const f = debian();
        const { plan, confirm, digest, accept } = await f.preview();
        if (fault === "refresh") f.api.operation.source.refresh(f.files);
        if (fault === "revoke") f.api.approval.revoked = true;
        if (fault === "expired")
          vi.spyOn(Date, "now").mockReturnValue(f.binding.expiresAt);
        if (fault === "document") f.api.live.inputDigest = sha256Hex("other");
        const actor =
          fault === "actor" ? { ...plan.actor, id: "other" } : plan.actor;
        expect(
          await confirm(
            actor,
            fault === "digest" ? sha256Hex("wrong") : digest,
          ),
        ).toBe("blocked");
        expect(await accept()).toBe("blocked");
        expect(
          f.db.raw.prepare("SELECT * FROM font_preparation_claims").all(),
        ).toEqual([]);
        expect(f.readPackage).not.toHaveBeenCalled();
        await f.refused();
      },
    );

    it.each(["licence", "path", "artifact", "abort"])(
      "spends the reservation on %s before dispatch",
      async (fault) => {
        const f = debian();
        const { accept } = await f.preview();
        if (fault === "licence") defined(f.documents[0]).fill(0);
        if (fault === "path") f.pool.path += ".other";
        if (fault === "artifact") f.pool.bytes.fill(0);
        if (fault === "abort")
          f.readPackage.mockImplementationOnce(() => {
            f.controller.abort();
            return f.pool;
          });
        expect(await accept()).toBe(fault === "abort" ? "cancelled" : "failed");
        expect(f.readPackage).toHaveBeenCalledTimes(
          fault === "licence" ? 0 : 1,
        );
        expect(f.deliverClaim).not.toHaveBeenCalled();
        if (fault !== "abort")
          expect(await (await f.preview()).accept()).toBe("blocked");
        await f.refused();
      },
    );

    it.each(["approval", "frame", "hold", "cancel", "deadline", "superseded"])(
      "fences the Worker on %s",
      async (fault) => {
        const f = debian();
        const { work, result, admission } = await f.start(
          (await f.preview()).accept,
        );
        if (fault === "approval") f.worker.approval.revoked = true;
        if (fault === "frame")
          defined(f.worker.inspections[0]).frameSha256 = sha256Hex("other");
        if (fault === "hold")
          f.db.raw.exec("UPDATE font_preparation_claims SET released=1");
        if (fault === "cancel") f.controller.abort();
        if (fault === "deadline")
          vi.spyOn(Date, "now").mockReturnValue(f.api.operation.grant.deadline);
        if (fault === "superseded") {
          f.worker.operation.source.refresh(f.files);
          f.api.operation.source.refresh(f.files);
        }
        expect(admission.current()).toBeUndefined();
        if (fault === "approval" || fault === "frame") f.controller.abort();
        expect(await result).toBe(
          f.controller.signal.aborted ? "cancelled" : "failed",
        );
        expect(await work()).toBe(false);
        expect(f.archive).not.toHaveBeenCalled();
        await f.refused();
      },
    );

    it.each(["member", "original", "output", "frame", "withdrawal"])(
      "discards the restricted result on %s mismatch or loss",
      async (fault) => {
        const f = debian();
        if (fault === "frame") {
          for (const side of [f.api, f.worker])
            defined(side.inspections[0]).frameSha256 =
              sha256Hex("different frame");
        }
        const { work, result } = await f.start((await f.preview()).accept);
        const { file } = f;
        if (fault === "member")
          file.response = archiveResponse(
            "usr/share/fonts/demo/Other.woff2",
            file.report,
            file.original,
          );
        if (fault === "original")
          file.response = archiveResponse(
            f.member,
            file.report,
            Buffer.alloc(file.original.length),
          );
        if (fault === "output")
          file.response.fill(0, file.response.length - file.output.length);
        if (fault === "withdrawal") {
          const reserve = f.db.fonts.reserve.bind(f.db.fonts);
          vi.spyOn(f.db.fonts, "reserve").mockImplementationOnce((...args) => {
            reserve(...args);
            f.api.approval.revoked = true;
          });
        }
        expect(await work()).toBe(true);
        expect(await result).toBe("failed");
        expect(f.archive).toHaveBeenCalledOnce();
        expect(f.stage).toHaveBeenCalledTimes(fault === "withdrawal" ? 1 : 0);
        expect(f.rows()).toEqual([]);
        expect(f.db.fonts.pendingBytes()).toBe(0);
        await f.clean();
      },
    );
  },
);
