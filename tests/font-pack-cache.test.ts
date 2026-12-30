import {
  loadRuntime,
  reader as loadReader,
  start as startReader,
} from "./helpers/font-load-reader.js";
import { officialPackLoader } from "../apps/renderer-worker/src/font-pack-load.js";
import * as recovery from "../apps/renderer-worker/src/font-recovery.js";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  RendererDatabase,
  pinnedFontIds,
  revisionFontIds,
} from "@latex-renderer/database";
import {
  applyScheduledFontPack,
  switchOfflinePack,
} from "../packages/renderer-core/src/font-pack-update.js";
import { reconcileScheduledFontUpdate } from "../packages/renderer-core/src/font-update-admission.js";
import {
  packSwitchVerifier,
  preparePackEvidence,
} from "../packages/renderer-core/src/font-pack-evidence.js";
import {
  packGeneration,
  additionalPackMember,
} from "./fixtures/font-pack-generation.js";
import { projectWriter, saveRevision } from "./fixtures/font-update-project.js";
import {
  idle,
  operationId,
  policy,
  tick,
} from "./fixtures/scheduled-font-update.js";
import { fontUpdateWorker } from "./helpers/font-evidence.js";
import { sha256Hex } from "@latex-renderer/shared";
import { loadWorkerConfig } from "../apps/renderer-worker/src/config.js";
import * as reader from "../apps/renderer-worker/src/font-inspection.js";
import {
  nextFontRequest,
  processFontRequest,
} from "../apps/renderer-worker/src/font-intake.js";
import * as demand from "../deploy/scripts/worker-demand.mjs";
import { reconcileFontUpdateOnStartup } from "../deploy/scripts/font-update-startup.mjs";
import {
  inspectionFrame,
  parseDispatch,
} from "../packages/database/src/font-handoff.js";
import * as parser from "../packages/renderer-core/src/font-parser.js";
import {
  officialFontPackManifestBytes,
  officialFontPackManifestSchema,
  type OfficialFontPackManifest,
} from "../packages/contracts/src/font-supply.js";
import { verifyFontInspection } from "../apps/renderer-worker/src/font-inspection-result.js";
import {
  FontPackCache,
  type FontPackPreparation,
} from "../packages/renderer-core/src/font-pack-cache.js";
import { assembleOfficialFontPack } from "../packages/renderer-core/src/official-font-pack.js";
import {
  assembled,
  contents,
  created,
  decoded,
  describeBlob,
  file,
  good,
  inputs,
  original,
  pack,
  release,
  reviewed,
  runtime,
  verifyFixture,
} from "./fixtures/official-font-pack.js";
import { defined } from "./helpers/assert-defined.js";
import { zipIntakeWorkspaces } from "./fixtures/zip-intake.js";

function source(...releases: (typeof good)[]) {
  return {
    pins: releases.map(({ pin }) => pin),
    packs: new Map(
      releases.map(({ pin, detached }) => [pin.subject.id, detached]),
    ),
  };
}

function candidate(changes: Partial<OfficialFontPackManifest>) {
  const manifest = { ...decoded, ...changes };
  return release(officialFontPackManifestBytes(manifest), {}, manifest.pack);
}

async function* transfer(bytes: Uint8Array) {
  yield Promise.resolve(bytes.subarray(0, 1));
  if (bytes.length > 1) yield Promise.resolve(bytes.subarray(1));
}

function fixture() {
  const storageRoot = mkdtempSync(join(tmpdir(), "pack-cache-"));
  onTestFinished(() => rmSync(storageRoot, { recursive: true, force: true }));
  const fonts = join(storageRoot, "fonts");
  mkdirSync(fonts);
  const bundle = new Map(contents);
  const cache = new FontPackCache();
  const controller = new AbortController();
  const verify = vi.fn(verifyFixture);
  const read = vi.fn((hash: string, size: number) => {
    const bytes = defined(bundle.get(hash));
    expect(size).toBe(bytes.length);
    return transfer(bytes);
  });
  // Opaque bytes, synthetic isolated reader response. No host font parser.
  const inspect = vi.fn((filename: string, bytes: Buffer) => {
    const faces = file.faces.map((face) => ({
      ...face,
      version: "Version 2",
      width: 5,
      slant: "upright",
      variable: false,
      colorTables: [],
      math: false,
      verticalMetrics: false,
      fsType: 0,
      outlines: "truetype",
    }));
    const frame = Buffer.from(
      JSON.stringify({
        format: "ttf",
        size: bytes.length,
        sha256: sha256Hex(bytes),
        faceCount: faces.length,
        faces,
      }),
    );
    return Promise.resolve({
      bytes,
      ...verifyFontInspection(filename, bytes, frame),
    });
  });
  const generate = vi.fn<FontPackPreparation["generateAndLoad"]>(
    ({ runtimeDigest, engine, inputSha256, fonts }) => {
      const bytes = Buffer.from("cache " + inputSha256);
      return Promise.resolve({
        runtimeDigest,
        engine,
        inputSha256,
        bytes,
        cache: describeBlob(bytes),
        loaded: fonts.flatMap(({ inspection, bytes }) =>
          inspection.faces.map(({ index }) => ({
            sha256: sha256Hex(bytes),
            faceIndex: index,
          })),
        ),
      });
    },
  );
  const request: FontPackPreparation = {
    ...source(good),
    verify,
    read,
    storageRoot,
    inspect,
    generateAndLoad: generate,
    runtimeDigest: runtime,
    engine: "lualatex",
    recipeSha256: "c".repeat(64),
    signal: controller.signal,
    isCurrent: () => true,
  };
  return {
    cache,
    fonts,
    request,
    bundle,
    controller,
    verify,
    read,
    inspect,
    generate,
  };
}

it("checks the entire pinned closure and bounds before reading any content", async () => {
  const { cache, request, read, inspect } = fixture();
  const root = candidate({
    pack: { ...pack, id: "root" },
    dependencies: [good.pin.subject],
  });
  const wrongRuntime = candidate({
    runtimeDigests: ["sha256:" + "f".repeat(64)],
  });
  const parent = candidate({
    pack: { ...pack, id: "root" },
    dependencies: [wrongRuntime.pin.subject],
  });
  const huge = { sha256: "f".repeat(64), size: 32 * 1024 ** 2 };
  const oversized = candidate({
    files: [
      {
        ...file,
        original: huge,
        license: {
          ...file.license,
          evidence: { ...huge, sha256: "d".repeat(64) },
        },
      },
    ],
  });
  const conflict = candidate({
    pack: { ...pack, id: "root" },
    dependencies: [good.pin.subject],
    files: [{ ...file, original: { ...file.original, size: 1 } }],
  });
  const full = candidate({
    pack: { ...pack, id: "root" },
    dependencies: [good.pin.subject],
    files: Array.from({ length: 16 }, (_, index) => ({
      ...file,
      filename: "B" + String(index) + ".ttf",
      source: { ...file.source, itemId: "b" + String(index) },
      original: describeBlob(Buffer.from(String(index))),
    })),
  });
  for (const changes of [
    source(release(Buffer.from("{"))),
    source(
      release(
        Buffer.from(
          JSON.stringify({ ...decoded, url: "https://invalid.example" }),
        ),
      ),
    ),
    source(root),
    source(root, release(assembled.manifest, { repository: "another/repo" })),
    source(root, {
      ...good,
      detached: { ...good.detached, provenance: Buffer.from("{}") },
    }),
    source(parent, wrongRuntime),
    source(oversized),
    source(full, good),
    source(conflict, good),
    source(candidate({ files: [{ ...file, filename: "A.woff2" }] })),
    source(
      candidate({
        files: [
          {
            ...file,
            license: {
              ...file.license,
              rights: { ...file.license.rights, server: "unknown" },
            },
          },
        ],
      }),
    ),
  ])
    await expect(cache.prepare({ ...request, ...changes })).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
  expect(inspect).not.toHaveBeenCalled();
  expect(cache.current).toBeUndefined();
});

it("uses a private verified snapshot through a concurrent stored file replacement", async () => {
  const { cache, request, fonts, read, inspect, generate } = fixture();
  for (const [hash, bytes] of contents) writeFileSync(join(fonts, hash), bytes);
  const path = join(fonts, file.original.sha256);
  const replacement = Buffer.from("concurrent replacement");
  const plan = await cache.prepare({
    ...request,
    inspect: (filename, input) => {
      writeFileSync(path, replacement);
      return inspect(filename, input);
    },
    generateAndLoad: async (...args) => {
      const result = await generate(...args);
      defined(args[0].fonts[0]).bytes.fill(0);
      return result;
    },
  });
  expect(plan.reused).toHaveLength(contents.size);
  expect(read).not.toHaveBeenCalled();
  expect(cache.current?.readBlob(file.original.sha256)).toEqual(original);
  expect(readFileSync(path)).toEqual(replacement);
});

it("deduplicates a shared original and inventory while retaining each signed review", async () => {
  const { cache, request, verify, read, inspect, generate } = fixture();
  const root = candidate({
    pack: { ...pack, id: "root" },
    dependencies: [good.pin.subject],
    files: [
      { ...file, license: { ...file.license, copyright: "Second record" } },
    ],
  });
  const update = { ...request, ...source(root, good) };
  const plan = await cache.prepare(update);
  expect(plan.missing).toHaveLength(contents.size);
  expect(plan.retrieveBytes).toBe(
    [...contents.values()].reduce((sum, b) => sum + b.length, 0),
  );
  expect(read).toHaveBeenCalledTimes(contents.size);
  expect(new Set(read.mock.calls.map(([hash]) => hash))).toEqual(
    new Set(contents.keys()),
  );
  expect(verify).toHaveBeenCalledTimes(2);
  expect(inspect).toHaveBeenCalledTimes(1);
  expect(generate).toHaveBeenCalledTimes(1);
  const prior = defined(cache.current);
  expect(
    prior.releases.map(({ manifest }) => manifest.files[0]?.license.copyright),
  ).toEqual([file.license.copyright, "Second record"]);
  const priorBytes = prior.readCache();
  prior.readBlob(file.original.sha256).fill(0);
  prior.readCache().fill(0);
  prior.inspections.length = 0;
  read.mockClear();
  expect(await cache.prepare({ ...update, engine: "xelatex" })).toMatchObject({
    missing: [],
    damaged: [],
    retrieveBytes: 0,
  });
  expect(read).not.toHaveBeenCalled();
  expect(verify).toHaveBeenCalledTimes(4);
  expect(cache.current?.readBlob(file.original.sha256)).toEqual(original);
  expect(cache.current?.inputSha256).not.toBe(prior.inputSha256);
  expect(prior.readCache()).toEqual(priorBytes);
});

it("reads verified stored bytes and stages only missing, wrong-length or damaged content", async () => {
  const { cache, request, read, fonts } = fixture();
  const damaged = Buffer.alloc(original.length);
  const missing = file.license.evidence;
  for (const [hash, bytes] of contents)
    if (hash !== missing.sha256) writeFileSync(join(fonts, hash), bytes);
  writeFileSync(join(fonts, file.original.sha256), damaged);
  writeFileSync(join(fonts, decoded.inventory.sha256), "short");
  const before = readdirSync(fonts);
  const plan = await cache.prepare(request);
  expect(plan.missing).toEqual([missing]);
  expect(plan.damaged).toEqual([decoded.inventory, file.original]);
  expect(plan.reused).toHaveLength(contents.size - 3);
  expect(plan.retrieveBytes).toBe(
    missing.size + decoded.inventory.size + original.length,
  );
  expect(read).toHaveBeenCalledTimes(3);
  expect(cache.current?.readBlob(file.original.sha256)).toEqual(original);
  expect(readdirSync(fonts)).toEqual(before);
  expect(readFileSync(join(fonts, file.original.sha256))).toEqual(damaged);
});

it("refuses unsafe local files before requesting earlier misses", async () => {
  const { cache, request, fonts, read } = fixture();
  const outside = join(request.storageRoot, "outside");
  const path = join(fonts, file.original.sha256);
  writeFileSync(outside, original);
  for (const create of [symlinkSync, linkSync]) {
    create(outside, path);
    await expect(cache.prepare(request)).rejects.toThrow();
    rmSync(path);
  }
  expect(read).not.toHaveBeenCalled();
  expect(readFileSync(outside)).toEqual(original);
});

it("rejects short, substituted and oversized transfers and closes the reader on interruption", async () => {
  const { cache, request, controller, bundle, inspect, fonts } = fixture();
  for (const replacement of [
    original.subarray(1),
    Buffer.alloc(original.length),
    Buffer.concat([original, original]),
  ]) {
    bundle.set(file.original.sha256, replacement);
    await expect(
      cache.prepare({
        ...request,
        read: (hash) => transfer(defined(bundle.get(hash))),
      }),
    ).rejects.toThrow();
  }
  let closed = false;
  async function* interrupted() {
    try {
      yield Promise.resolve(assembled.inventory.subarray(0, 2));
      controller.abort();
      yield Promise.resolve(assembled.inventory.subarray(2));
    } finally {
      closed = true;
    }
  }
  await expect(
    cache.prepare({ ...request, read: interrupted }),
  ).rejects.toThrow();
  expect(closed).toBe(true);
  expect(inspect).not.toHaveBeenCalled();
  expect(cache.current).toBeUndefined();
  expect(readdirSync(fonts)).toEqual([]);
});

it("checks the inventory and isolated results even when every blob was pinned correctly", async () => {
  const { cache, request, inspect, generate, bundle } = fixture();
  const invalid = Buffer.from("{}");
  const inventory = describeBlob(invalid);
  bundle.set(inventory.sha256, invalid);
  await expect(
    cache.prepare({ ...request, ...source(candidate({ inventory })) }),
  ).rejects.toThrow(/inventory/);
  expect(inspect).not.toHaveBeenCalled();

  const mismatch = candidate({
    files: [
      { ...file, faces: file.faces.map((face) => ({ ...face, weight: 700 })) },
    ],
  });
  await expect(
    cache.prepare({ ...request, ...source(mismatch) }),
  ).rejects.toThrow(/Inspection/);
  for (const change of ["bytes", "filename", "original", "color"]) {
    await expect(
      cache.prepare({
        ...request,
        inspect: async (filename, input) => {
          const result = await inspect(filename, input);
          if (change === "bytes") result.bytes.fill(0);
          if (change === "filename") result.inspection.filename = "B.ttf";
          if (change === "original") result.inspection.original = inventory;
          if (change === "color")
            defined(result.inspection.faces[0]).colorTables = ["COLR"];
          return result;
        },
      }),
    ).rejects.toThrow();
  }
  expect(generate).not.toHaveBeenCalled();
  expect(cache.current).toBeUndefined();
});

it("keeps the last complete generation after failed preparation and retries only the delta", async () => {
  const { cache, request, bundle, read, fonts, generate } = fixture();
  await cache.prepare(request);
  const prior = defined(cache.current);
  const changed = Buffer.from("replacement");
  const next = { ...file, version: "3", original: describeBlob(changed) };
  const identity = { ...pack, version: "1.1.0" };
  const updated = assembleOfficialFontPack(
    { ...reviewed, pack: identity, files: [next] },
    created,
    new Map(inputs).set(next.original.sha256, changed),
  );
  bundle.set(next.original.sha256, changed);
  bundle.set(sha256Hex(updated.inventory), updated.inventory);
  const update = {
    ...request,
    ...source(release(updated.manifest, {}, identity)),
  };
  generate.mockRejectedValueOnce(new Error("generation failed"));
  await expect(cache.prepare(update)).rejects.toThrow("generation failed");
  expect(cache.current?.readCache()).toEqual(prior.readCache());
  expect(cache.current?.releases).toEqual(prior.releases);
  expect(() => prior.readBlob(next.original.sha256)).toThrow();
  expect(readdirSync(fonts)).toEqual([]);
  read.mockClear();
  const plan = await cache.prepare(update);
  expect(plan.missing).toEqual([
    describeBlob(updated.inventory),
    next.original,
  ]);
  expect(read).toHaveBeenCalledTimes(2);
  expect(cache.current?.readBlob(next.original.sha256)).toEqual(changed);
  expect(prior.readBlob(file.original.sha256)).toEqual(original);
  expect(cache.current?.readCache()).not.toEqual(prior.readCache());
});

it("rejects substituted cache bytes, conditions and incomplete or wrong face loads", async () => {
  const { cache, request, generate } = fixture();
  await cache.prepare(request);
  const prior = defined(cache.current);
  for (const changes of [
    { runtimeDigest: "sha256:" + "b".repeat(64) },
    { engine: "lualatex" as const },
    { inputSha256: prior.inputSha256 },
    { loaded: [] },
    { loaded: [{ sha256: file.original.sha256, faceIndex: 1 }] },
    { loaded: [{ sha256: decoded.inventory.sha256, faceIndex: 0 }] },
    { bytes: prior.readCache() },
    { bytes: Buffer.alloc(1) },
  ]) {
    await expect(
      cache.prepare({
        ...request,
        engine: "xelatex",
        generateAndLoad: async (...args) => ({
          ...(await generate(...args)),
          ...changes,
        }),
      }),
    ).rejects.toThrow();
    expect(cache.current?.readCache()).toEqual(prior.readCache());
    expect(cache.current?.engine).toBe("lualatex");
  }
});

it("fences overlapping work, cancellation and a changed target at handoff", async () => {
  const { request, cache, controller, generate } = fixture();
  await cache.prepare(request);
  const prior = defined(cache.current);
  let current = true;
  await expect(
    cache.prepare({
      ...request,
      isCurrent: () => current,
      engine: "xelatex",
      generateAndLoad: async (...args) => {
        await expect(cache.prepare(request)).rejects.toThrow(/in progress/);
        current = false;
        return generate(...args);
      },
    }),
  ).rejects.toThrow(/Stale/);
  expect(cache.current?.readCache()).toEqual(prior.readCache());
  await expect(
    cache.prepare({
      ...request,
      engine: "xelatex",
      generateAndLoad: async (...args) => {
        const result = await generate(...args);
        controller.abort(new Error("cancelled"));
        return result;
      },
    }),
  ).rejects.toThrow("cancelled");
  expect(cache.current?.readCache()).toEqual(prior.readCache());
  await cache.prepare({
    ...request,
    signal: new AbortController().signal,
    engine: "xelatex",
  });
  expect(cache.current?.engine).toBe("xelatex");
});

// Exercise B3 and B14 with the real leases and synthetic isolated readers.
function workerFixture() {
  const f = fixture();
  const { storageRoot, engine, recipeSha256 } = f.request;
  const uid = defined(process.geteuid?.());
  const databasePath = join(storageRoot, "db");
  const db = new RendererDatabase(databasePath);
  onTestFinished(() => {
    f.controller.abort();
    db.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  db.migrate();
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
    throw new Error("Host parser invoked");
  });
  const isolated = vi
    .spyOn(reader, "inspectFontIsolated")
    .mockImplementation((_config, name, bytes) => f.inspect(name, bytes));
  const load = loadRuntime(storageRoot, runtime);
  const revoked = new AbortController();
  const operation = {
    workerId: load.config.workerId,
    expiresAt: Date.now() + 60_000,
    challenge: "first attempt",
    operationId: "updop_pack",
    ownerId: "owner",
    targetId: 1,
    revision: 2,
    manifestSha256: good.pin.subject.manifestSha256,
    filesSha256: sha256Hex(JSON.stringify(decoded.files)),
    runtimeDigest: runtime,
    engine,
    recipeSha256,
  };
  const current = vi.fn<() => typeof operation | undefined>(() => ({
    ...operation,
  }));
  const worker = {
    workerUid: uid,
    minFreeStorageBytes: 0,
    operation,
    get loader() {
      return officialPackLoader(
        load.config,
        operation,
        current,
        revoked.signal,
      );
    },
  };
  const run = () => f.cache.prepareWithWorker(f.request, worker);
  async function start() {
    const ready = new Promise<void>((resolve) => {
      wake.mockImplementationOnce(() => {
        resolve();
        return Promise.resolve(true);
      });
    });
    const result = run();
    await Promise.race([
      ready,
      result.then(() => {
        throw new Error("Missing dispatch");
      }),
    ]);
    const candidate = defined(await nextFontRequest(storageRoot, uid));
    const workspace = join(storageRoot, ".zip-intake", candidate.slot, "work");
    const work = (request = candidate) =>
      processFontRequest(db, config, request, new AbortController().signal);
    return { result, candidate, workspace, work };
  }
  async function clean(pendingRecovery = false) {
    expect(await zipIntakeWorkspaces(storageRoot)).toEqual([]);
    expect(host).not.toHaveBeenCalled();
    expect(existsSync(join(storageRoot, ".font-inspection"))).toBe(
      pendingRecovery,
    );
    expect(existsSync(join(storageRoot, ".font-inspection.new"))).toBe(false);
    expect(db.raw.prepare("SELECT id FROM font_versions").all()).toEqual([]);
  }
  return {
    ...f,
    load,
    db,
    uid,
    revoked,
    current,
    operation,
    worker,
    start,
    run,
    wake,
    isolated,
    clean,
  };
}

async function addSecond(
  f: ReturnType<typeof workerFixture>,
  collection = false,
) {
  const second = Buffer.from("opaque second original");
  const other = {
    ...file,
    filename: collection ? "B.ttc" : "B.otf",
    source: { ...file.source, itemId: "b" },
    faces: file.faces.map((face) => ({
      ...face,
      family: "B",
      postScriptName: "B",
    })),
    original: describeBlob(second),
  };
  if (collection)
    other.faces.push({
      ...defined(other.faces[0]),
      index: 1,
      family: "C",
      postScriptName: "C",
    });
  const files = [file, other];
  const built = assembleOfficialFontPack(
    { ...reviewed, files },
    created,
    new Map(inputs).set(other.original.sha256, second),
  );
  const signed = release(built.manifest);
  Object.assign(f.request, source(signed));
  f.operation.manifestSha256 = signed.pin.subject.manifestSha256;
  f.operation.filesSha256 = sha256Hex(
    JSON.stringify(officialFontPackManifestSchema.shape.files.parse(files)),
  );
  f.bundle.set(other.original.sha256, second);
  f.bundle.set(sha256Hex(built.inventory), built.inventory);
  async function inspect(name: string, bytes: Buffer) {
    const result = await f.inspect(file.filename, bytes);
    if (name === other.filename) {
      result.inspection.filename = name;
      const template = defined(result.inspection.faces[0]);
      result.inspection.faces = other.faces.map((face) => ({
        ...template,
        ...face,
        outlines: collection ? "truetype" : "cff",
      }));
    }
    return result;
  }
  f.isolated.mockImplementation((_config, name, bytes) => inspect(name, bytes));
  const inspections = [
    (await inspect(file.filename, original)).inspection,
    (await inspect(other.filename, second)).inspection,
  ];
  return {
    inspections,
    second,
    files,
    inventory: describeBlob(built.inventory),
  };
}

it("inspects stored and newly supplied originals together and repeats B3 on a fully reused pack", async () => {
  const f = workerFixture();
  const { inspections, second, files } = await addSecond(f);
  const stored = join(f.fonts, file.original.sha256);
  writeFileSync(stored, original);
  const peer = loadReader({ approved: f.operation, inspections });
  const first = await f.start();
  const upload = readFileSync(join(first.workspace, "upload"));
  const dispatch = parseDispatch(
    readFileSync(join(first.workspace, "font-request")),
  );
  expect(dispatch.files).toEqual(
    files.map(({ filename, original }) => ({ filename, ...original })),
  );
  expect(dispatch.transfer).toBe(sha256Hex(upload));
  expect(upload.subarray(upload.indexOf(10) + 1)).toEqual(
    Buffer.concat([original, second]),
  );
  writeFileSync(stored, "replacement");
  expect(await first.work()).toBe(true);
  expect((await first.result).reused).toEqual([file.original]);
  expect(f.cache.current?.inspections.map((i) => i.filename)).toEqual([
    "A.ttf",
    "B.otf",
  ]);
  expect(f.cache.current?.readBlob(file.original.sha256)).toEqual(original);
  f.read.mockClear();
  expect(peer.writes[0]).toEqual(Buffer.concat([original, second]));
  expect(peer.writes[1]).toHaveLength(32);
  expect(f.cache.current?.readCache()).toEqual(peer.warmed);
  expect(f.cache.current?.cache).toEqual(describeBlob(peer.warmed));
  const firstDigest = f.cache.current?.inputSha256;
  f.operation.operationId = "updop_retry";
  f.operation.challenge = "next attempt";
  const nextPeer = loadReader({ approved: f.operation, inspections });
  const retry = await f.start();
  const next = parseDispatch(
    readFileSync(join(retry.workspace, "font-request")),
  );
  expect(next.transfer).not.toBe(dispatch.transfer);
  expect(await retry.work()).toBe(true);
  expect((await retry.result).retrieveBytes).toBe(0);
  expect(f.read).not.toHaveBeenCalled();
  expect(f.verify).toHaveBeenCalledTimes(2);
  expect(f.isolated.mock.calls.map(([, name, bytes]) => [name, bytes])).toEqual(
    [
      ["A.ttf", original],
      ["B.otf", second],
      ["A.ttf", original],
      ["B.otf", second],
    ],
  );
  expect(f.generate).not.toHaveBeenCalled();
  expect(nextPeer.writes[0]).toEqual(peer.writes[0]);
  expect(nextPeer.writes[1]).not.toEqual(peer.writes[1]);
  expect(f.cache.current?.inputSha256).not.toBe(firstDigest);
  expect(f.cache.current?.inputSha256).toBe(
    sha256Hex(
      JSON.stringify({
        runtimeDigest: runtime,
        engine: f.operation.engine,
        recipeSha256: f.operation.recipeSha256,
        inspections: f.cache.current?.inspections,
        challenge: f.operation.challenge,
      }),
    ),
  );
  expect(f.load.cleanup).toHaveBeenCalledTimes(2);
  await f.clean();
});

it("never dispatches unverified content or a different admitted selection", async () => {
  const f = workerFixture();
  const { operation } = f;
  const wrong = "d".repeat(64);
  for (const change of [
    { filesSha256: wrong },
    { manifestSha256: wrong },
    { engine: "xelatex" as const },
  ]) {
    const changed = { ...operation, ...change };
    await expect(
      f.cache.prepareWithWorker(f.request, {
        ...f.worker,
        operation: changed,
        loader: officialPackLoader(
          f.load.config,
          changed,
          () => changed,
          f.revoked.signal,
        ),
      }),
    ).rejects.toThrow();
  }
  f.verify.mockRejectedValueOnce(new Error("revoked"));
  await expect(f.run()).rejects.toThrow("revoked");
  for (const filename of ["A.woff2", "A.otc"]) {
    const unsupported = candidate({ files: [{ ...file, filename }] });
    await expect(
      f.cache.prepareWithWorker(
        { ...f.request, ...source(unsupported) },
        f.worker,
      ),
    ).rejects.toThrow(/Unsupported font pack input/);
  }
  await expect(
    f.cache.prepareWithWorker(f.request, {
      ...f.worker,
      minFreeStorageBytes: Number.MAX_SAFE_INTEGER,
    }),
  ).rejects.toThrow();
  f.bundle.set(file.original.sha256, Buffer.alloc(original.length));
  await expect(f.run()).rejects.toThrow(/content/);
  expect(f.wake).not.toHaveBeenCalled();
  expect(f.generate).not.toHaveBeenCalled();
  expect(startReader).not.toHaveBeenCalled();
  await f.clean();
});

it.each(["digest", "face", "engine", "request", "owner"])(
  "rejects a mismatched %s on reuse before generation and keeps the last candidate",
  async (fault) => {
    const f = workerFixture();
    await f.cache.prepare(f.request);
    const prior = defined(f.cache.current);
    f.generate.mockClear();
    f.read.mockClear();
    if (fault === "owner") f.worker.workerUid++;
    const { result, work, workspace } = await f.start();
    f.isolated.mockImplementationOnce(async (_config, name, bytes) => {
      const reply = await f.inspect(name, bytes);
      const face = defined(reply.inspection.faces[0]);
      if (fault === "digest") reply.inspection.output.sha256 = "d".repeat(64);
      if (fault === "face") face.weight = 700;
      if (fault === "engine") face.colorTables = ["COLR"];
      return reply;
    });
    if (fault === "request") {
      const path = join(workspace, "font-request");
      writeFileSync(path, readFileSync(path, "utf8").replace("A.ttf", "Z.ttf"));
      expect(await work()).toBe(false);
      const changed = defined(
        await nextFontRequest(f.request.storageRoot, f.worker.workerUid),
      );
      expect(await work(changed)).toBe(true);
    } else expect(await work()).toBe(true);
    await expect(result).rejects.toThrow();
    expect(f.read).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
    expect(startReader).not.toHaveBeenCalled();
    expect(f.cache.current?.readCache()).toEqual(prior.readCache());
    await f.clean();
  },
);

it.each(["cancel", "expiry", "operation", "authorization"])(
  "withdraws the pack handoff on %s and releases the intake slot",
  async (fault) => {
    const f = workerFixture();
    let allowed = true;
    f.request.isCurrent = () => allowed;
    const { result, candidate, work } = await f.start();
    if (fault === "cancel") f.controller.abort();
    if (fault === "expiry")
      vi.spyOn(Date, "now").mockReturnValue(candidate.expires);
    if (fault === "operation") f.operation.operationId = "updop_other";
    if (fault === "authorization") allowed = false;
    await expect(result).rejects.toThrow();
    expect(await work()).toBe(false);
    expect(f.isolated).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
    expect(startReader).not.toHaveBeenCalled();
    expect(f.cache.current).toBeUndefined();
    await f.clean();
  },
);

it.each([
  "operationId",
  "targetId",
  "revision",
  "challenge",
  "recipeSha256",
  "runtimeDigest",
  "workerId",
  "expiresAt",
] as const)(
  "requires independent approval of %s before fetching an official pack",
  async (field) => {
    const f = workerFixture();
    const denied = { ...f.operation };
    const value = denied[field];
    Object.assign(denied, {
      [field]: typeof value === "number" ? value + 1 : value + "x",
    });
    f.current.mockReturnValue(denied);
    await expect(f.run()).rejects.toThrow();
    expect(f.read).not.toHaveBeenCalled();
    expect(f.wake).not.toHaveBeenCalled();
    expect(startReader).not.toHaveBeenCalled();
    await f.clean();
  },
);

it.each([
  "success",
  "cancel",
  "revoked",
  "lease",
  "operation",
  "revision",
  "expiry",
  "runtime",
  "recipe",
  "challenge",
  "order",
  "face",
  "missing",
  "cache",
  "replay",
  "cleanup authorization",
  "cleanup failure",
])(
  "keeps the last complete pack until the differential load finishes (%s)",
  async (fault) => {
    const f = workerFixture();
    const first = loadReader({
      approved: f.operation,
      inspections: [(await f.inspect(file.filename, original)).inspection],
    });
    const initial = await f.start();
    expect(await initial.work()).toBe(true);
    await initial.result;
    const prior = defined(f.cache.current);
    expect(prior.readCache()).toEqual(first.warmed);
    await f.clean();

    f.read.mockClear();
    f.operation.revision++;
    f.operation.challenge = "second attempt";
    const { inspections, second, inventory } = await addSecond(f, true);
    const peer = loadReader(
      { approved: f.operation, inspections },
      {
        ...(fault === "replay" && { replay: defined(first.writes[1]) }),
        changeCache: fault === "cache",
        beforeWarm() {
          if (fault === "lease")
            vi.spyOn(recovery, "fontLeaseId").mockReturnValue(undefined);
          if (fault === "operation") f.operation.operationId = "updop_other";
          if (fault === "revision") f.operation.revision++;
          if (fault === "expiry")
            vi.spyOn(Date, "now").mockReturnValue(f.operation.expiresAt);
          if (fault === "runtime")
            writeFileSync(f.load.env, "RENDERER_IMAGE=other");
          if (fault === "recipe") f.operation.recipeSha256 = "d".repeat(64);
          if (fault === "challenge") f.operation.challenge = "different";
        },
        afterToken() {
          if (fault === "cancel") f.controller.abort();
          if (fault === "revoked") f.revoked.abort();
        },
      },
    );
    if (fault === "order") peer.observed.reverse();
    if (fault === "face")
      defined(defined(peer.observed[1]).faces[1]).weight = 700;
    if (fault === "missing") peer.observed.pop();
    if (fault === "cleanup failure")
      f.load.cleanup.mockRejectedValueOnce(new Error("removal failed"));
    if (fault === "cleanup authorization")
      f.load.cleanup.mockImplementationOnce(() => {
        f.current.mockReturnValue(undefined);
        return Promise.resolve();
      });
    const next = await f.start();
    expect(f.read.mock.calls.map(([hash]) => hash).sort()).toEqual(
      [sha256Hex(second), inventory.sha256].sort(),
    );
    expect(await next.work()).toBe(true);
    if (fault === "success") {
      expect((await next.result).retrieveBytes).toBe(
        second.length + inventory.size,
      );
      expect(f.cache.current?.readCache()).toEqual(peer.warmed);
      expect(f.cache.current?.inspections).toEqual(inspections);
    } else {
      await expect(next.result).rejects.toThrow();
      expect(f.cache.current?.readCache()).toEqual(prior.readCache());
      expect(f.cache.current?.inputSha256).toBe(prior.inputSha256);
      expect(f.cache.current?.inspections).toEqual(prior.inspections);
      expect(() => f.cache.current?.readBlob(sha256Hex(second))).toThrow();
    }
    expect(peer.writes[0]).toEqual(Buffer.concat([original, second]));
    if (
      [
        "lease",
        "operation",
        "revision",
        "expiry",
        "runtime",
        "recipe",
        "challenge",
      ].includes(fault)
    ) {
      expect(peer.writes).toHaveLength(1);
      expect(peer.kill).toHaveBeenCalledOnce();
    } else expect(peer.writes).toHaveLength(2);
    expect(f.generate).not.toHaveBeenCalled();
    expect(f.load.cleanup).toHaveBeenCalledTimes(2);
    await f.clean(fault === "cleanup failure");
  },
);

type OfflineUpdate = Parameters<typeof applyScheduledFontPack>[0];

it.each([
  "activate and roll back",
  "application update",
  "wrong operation",
  "withdrawn after load",
  "interrupted after staging",
  "cutover after staging",
  "review changed during staging",
  "reordered IDs",
  "replay B14",
  "expired",
  "runtime replaced",
  "revoked at switch",
  "cancelled at switch",
  "lost reply",
])(
  "runs one scheduled pack through the isolated Worker (%s)",
  async (fault) => {
    const f = workerFixture();
    const { db, uid, controller, load, isolated, wake } = f;
    const root = f.request.storageRoot;
    const peer = new RendererDatabase(join(root, "db"));
    onTestFinished(() => peer.close());
    const owner = "alice";
    db.users.insertInvitation({
      id: owner,
      role: "admin",
      displayName: owner,
      createdBy: "test",
      timestamp: "date",
    });
    const { updates, target, revision, start, prepare } = packGeneration(
      db,
      root,
    );
    const prior = start(1, [additionalPackMember()]);
    const previous = await prior.stage();
    await updates.switchSelection(
      root,
      {
        action: "activate",
        id: prior.id,
        revision: revision(),
        expectedActive: null,
      },
      fontUpdateWorker(),
      packSwitchVerifier(prior.source),
    );
    updates.configure(target, revision(), policy);
    const queue = projectWriter(peer);
    const visible = () =>
      peer.fonts
        .list(owner)
        .map((row) => row.id)
        .sort();
    const old = defined(previous[1]);
    const member = additionalPackMember();
    member.bytes = Buffer.from("changed second font");
    const changed = describeBlob(member.bytes);
    member.entry.original = member.entry.source.artifact = changed;
    member.inspection.original = member.inspection.output = changed;
    const plan = prepare(2, [member]);
    const { inspections } = plan.bind(plan.id);
    const { evidence } = await preparePackEvidence(
      plan.source,
      plan.read,
      () => {},
    );
    const observedAt = Date.now();
    const candidate = {
      targetId: target,
      revision: revision(),
      ownerId: owner,
      securityVersion: 1,
      priority: plan.request.priority,
      pin: plan.request.pin,
      operationId,
      reviewSha256: sha256Hex(JSON.stringify(evidence)),
      packFilesSha256: evidence.filesSha256,
    };
    const { engine, recipeSha256, workerId } = f.operation;
    const grant = {
      ...candidate,
      observedAt,
      expiresAt: observedAt + 60_000,
      revoked: false,
      evidence,
      files: [...plan.request.files],
      pins: plan.source.pins,
      expectedActive: prior.id,
      engine,
      recipeSha256,
      workerId,
    };
    const config = {
      ...load.config,
      databasePath: join(root, "db"),
      fontInspection: { apiUid: uid },
    };
    const at = new Date(observedAt).toISOString();
    db.settings.upsert(
      "worker_heartbeat",
      { workerId, at, stopping: false },
      workerId,
      at,
    );
    let reads = 0;
    const state = () => {
      reads++;
      const updating =
        fault === "application update" ||
        (reads === 3 && fault === "cutover after staging");
      return Promise.resolve({
        ...idle,
        refreshEvents: [{ ...tick, at }],
        activeOperationId: updating ? "updop_app" : null,
      });
    };
    const verify = vi.fn(async (...args: Parameters<typeof verifyFixture>) => {
      const claims = await verifyFixture(...args);
      if (fault === "review changed during staging" && reads === 2)
        grant.files.reverse();
      return claims;
    });
    const read = vi.fn((hash: string) => transfer(plan.read(hash)));
    isolated.mockImplementation((_config, name, bytes) => {
      const inspection = defined(
        inspections.find((item) => item.filename === name),
      );
      const frame = inspectionFrame("ttf", inspection.output, inspection.faces);
      return Promise.resolve({
        bytes,
        ...verifyFontInspection(name, bytes, Buffer.from(frame)),
      });
    });
    const first = loadReader(
      { approved: grant, inspections },
      {
        afterToken() {
          if (fault === "withdrawn after load") grant.revoked = true;
        },
      },
    );
    let second: ReturnType<typeof loadReader> | undefined;
    let admission: Parameters<OfflineUpdate["withSwitch"]>[0] | undefined;
    let processing: Promise<void> | undefined;
    let shutdown = controller.signal;
    wake.mockImplementation(() => {
      const current = admission;
      processing = (async () => {
        const request = defined(await nextFontRequest(root, uid));
        if (
          !(await processFontRequest(peer, config, request, shutdown, current))
        )
          controller.abort();
      })().catch(() => controller.abort());
      return Promise.resolve(true);
    });
    let fullId = "";
    const ids: string[] = [];
    const input: OfflineUpdate = {
      database: db,
      root,
      updateManager: { state },
      workerUid: uid,
      minFreeStorageBytes: 0,
      maxUserStorageBytes: 2 ** 24,
      signal: controller.signal,
      read,
      packs: plan.source.packs,
      verify,
      loader(operation) {
        fullId = operation.operationId;
        return officialPackLoader(
          config,
          operation,
          () =>
            fault === "wrong operation"
              ? { ...operation, operationId }
              : operation,
          f.revoked.signal,
        );
      },
      async withSwitch(next, dispatch, signal) {
        shutdown = signal;
        admission = next;
        const { selection } = next;
        if (selection.action === "activate") {
          expect(selection).toMatchObject({
            id: fullId,
            revision: candidate.revision + 1,
            expectedActive: prior.id,
          });
          const staged = db.raw
            .prepare(
              "SELECT font_id FROM font_update_registrations WHERE operation_id=? ORDER BY position",
            )
            .all(fullId);
          ids.push(...staged.map((row) => String(row.font_id)));
          expect(selection.registrations).toEqual(
            ids.map((fontId) => ({ fontId, scope: "private" })),
          );
          expect(ids).toHaveLength(2);
          expect(visible()).toEqual([...previous].sort());
          expect(() => queue("early", defined(ids[0]))).toThrow();
          queue("during", old);
          saveRevision(peer, old);
          if (fault === "interrupted after staging") throw new Error("cutover");
          if (fault === "reordered IDs" && selection.registrations)
            admission = {
              ...next,
              selection: {
                ...selection,
                registrations: [...selection.registrations].reverse(),
              },
            };
          second = loadReader(
            { approved: grant, inspections },
            {
              ...(fault === "replay B14" && {
                replay: defined(first.writes[1]),
              }),
              afterToken() {
                if (fault === "expired")
                  vi.spyOn(Date, "now").mockReturnValue(grant.expiresAt);
                if (fault === "runtime replaced")
                  writeFileSync(load.env, "RENDERER_IMAGE=" + runtime + "\n");
                if (fault === "revoked at switch") grant.revoked = true;
                if (fault === "cancelled at switch") controller.abort();
              },
            },
          );
        }
        try {
          await dispatch();
        } finally {
          await processing;
        }
        if (fault === "lost reply") throw new Error("lost");
      },
    };
    const result = applyScheduledFontPack(input, candidate, () => grant);
    if (fault === "application update") {
      await expect(result).rejects.toThrow();
      expect(updates.history(target)).toHaveLength(1);
      expect(read).not.toHaveBeenCalled();
      return;
    }
    const success = fault === "activate and roll back";
    if (success) expect(await result).toBe(fullId);
    else await expect(result).rejects.toThrow();
    await processing;
    expect(fullId).toMatch(
      new RegExp("^" + operationId + "_[A-Za-z0-9_-]{42}$"),
    );
    expect(await zipIntakeWorkspaces(root)).toEqual([]);
    const committed = success || fault === "lost reply";
    expect(visible()).toEqual([...(committed ? ids : previous)].sort());
    if (fault === "wrong operation") expect(read).not.toHaveBeenCalled();
    else expect(first.writes).toHaveLength(2);
    if (fault === "review changed during staging")
      expect(verify).toHaveBeenCalledTimes(3);
    if (
      [
        "withdrawn after load",
        "review changed during staging",
        "wrong operation",
      ].includes(fault)
    )
      expect(updates.history(target)[0]?.role).toBeNull();
    else if (!committed)
      expect(updates.history(target)[0]?.role).toBe("staged");
    if (
      fault === "cutover after staging" ||
      fault === "interrupted after staging"
    ) {
      expect(second).toBeUndefined();
      expect(await reconcileFontUpdateOnStartup(peer, root)).toEqual({
        status: "blocked",
      });
      expect(updates.history(target)[0]?.role).toBe("staged");
    }
    if (
      [
        "replay B14",
        "expired",
        "runtime replaced",
        "revoked at switch",
        "cancelled at switch",
      ].includes(fault)
    )
      expect(defined(second).writes).toHaveLength(2);
    expect(
      await reconcileScheduledFontUpdate(
        { database: peer, root },
        () => "denied",
        fullId,
      ),
    ).toEqual({ status: committed ? "completed" : "cancelled", id: fullId });
    if (!committed) {
      expect(visible()).toEqual([...previous].sort());
      expect(updates.history(target)[0]?.status).toBe("failed");
      return;
    }
    expect(isolated).toHaveBeenCalledTimes(2);
    expect(verify).toHaveBeenCalledTimes(6);
    expect(read.mock.calls.map(([hash]) => hash)).toContain(changed.sha256);
    expect(read.mock.calls.map(([hash]) => hash)).not.toContain(
      file.original.sha256,
    );
    expect(defined(second).writes[1]).toHaveLength(32);
    expect(defined(second).writes[1]).not.toEqual(first.writes[1]);
    const replacement = defined(ids[1]);
    expect(() => queue("obsolete", old)).toThrow();
    queue("new", replacement);
    queue("saved", old, true);
    expect(pinnedFontIds(db, "during")).toEqual([old]);
    expect(pinnedFontIds(db, "saved")).toEqual([old]);
    expect(revisionFontIds(db, "rev")).toEqual([old]);
    if (!success) return;
    const rollback = loadReader({
      approved: grant,
      inspections: prior.inspections,
    });
    await switchOfflinePack(
      root,
      input,
      {
        workerId,
        selection: {
          action: "rollback",
          id: prior.id,
          expectedActive: fullId,
          revision: revision(),
          owner,
          engine,
          runtimeDigest: runtime,
          registrations: previous.map((fontId) => ({
            fontId,
            scope: "private",
          })),
        },
        authorized: (request) =>
          request.id === prior.id && request.expectedActive === fullId,
        verifyPack: packSwitchVerifier(prior.source),
      },
      prior.inspections.map(({ filename, output }) => ({
        filename,
        bytes: prior.read(output.sha256),
      })),
      controller.signal,
    );
    expect(rollback.writes[1]).toHaveLength(32);
    expect(rollback.writes[1]).not.toEqual(defined(second).writes[1]);
    expect(visible()).toEqual([...previous].sort());
    expect(pinnedFontIds(db, "new")).toEqual([replacement]);
    expect(revisionFontIds(db, "rev")).toEqual([old]);
    expect(updates.history(target).map((row) => row.role)).toEqual([
      "retained",
      "active",
    ]);
  },
);
