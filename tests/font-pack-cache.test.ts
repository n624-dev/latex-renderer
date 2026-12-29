import {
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
import { sha256Hex } from "@latex-renderer/shared";
import {
  officialFontPackManifestBytes,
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
