import { createHash } from "node:crypto";
import { link, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import {
  baseBindingArchive,
  publicationIndex,
} from "../deploy/scripts/ghcr-base-publication.mjs";
import {
  annotateNewTexIndex,
  readTexIndexBundle,
} from "../deploy/ci/tex-index-annotations.mjs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseBaseTexInventory } from "../deploy/ci/base-tex-inventory.mjs";
import {
  InvalidPublicationEvidence,
  reviewPublishedTex,
} from "../deploy/ci/daily-tex-review.mjs";
import {
  maxBundleBytes,
  produceTexBundle,
  texBundleReader,
} from "../deploy/ci/tex-inventory-bundle.mjs";

const hash = (value: string | Buffer) =>
  "sha256:" + createHash("sha256").update(value).digest("hex");
const encode = (value: unknown) => Buffer.from(JSON.stringify(value) + "\n");
const amd = {
  architecture: "amd64",
  manifestDigest: hash("native"),
  configDigest: hash("config"),
} as const;
const arm = {
  architecture: "arm64",
  manifestDigest: hash("other"),
  configDigest: hash("other config"),
} as const;
const time = "2026-01-02T00:00:00.000Z";
let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "tex-bundle-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function stage(platform: typeof amd | typeof arm = amd, size = 500) {
  const { architecture, manifestDigest, configDigest: imageId } = platform;
  const base = {
    schema: 1,
    validated: true,
    date: "2026-01-01",
    canonical: "https://texlive.info/tlnet-archive/2026/01/01/tlnet",
    installer: "a".repeat(128),
    commit: "b".repeat(40),
    runId: "123",
    attempt: "1",
    tag: "2026-01-01-r2",
    inputs: "c".repeat(64),
    architecture,
    imageId,
    manifest: {
      mediaType: "application/vnd.docker.distribution.manifest.v2+json",
      digest: manifestDigest,
      size,
    },
  };
  const data = parseBaseTexInventory(
    base,
    [
      architecture,
      "luahbtex",
      "This is LuaHBTeX, Version 1.22.0 (TeX Live 2026)",
      ...Array<string>(8).fill(""),
      "name latex\nrevision 123",
    ].join("\0"),
  );
  const inventory = encode(data);
  const record = {
    ...base,
    scan: {
      imageId,
      scannedAt: time,
      databaseUpdatedAt: time,
      sbomDigest: hash("sbom"),
      reportDigest: hash("report"),
      texInventoryDigest: hash(inventory),
    },
  };
  const receipt = encode(record);
  const receiptPath = join(directory, architecture + ".json");
  const inventoryPath = join(directory, architecture + ".tex-inventory.json");
  await writeFile(receiptPath, receipt);
  await writeFile(inventoryPath, inventory);
  return { record, data, receipt, inventory, receiptPath, inventoryPath };
}

it("retains only both original files per native manifest and reuses them across indexes", async () => {
  await writeFile(join(directory, "credentials"), "private");
  const objects = new Map<string, Uint8Array>();
  const platforms = [amd, arm, amd];
  const load = vi.fn((key: string, limit: number) => {
    expect(limit).toBe(maxBundleBytes);
    return Promise.resolve(objects.get(key) ?? null);
  });
  const read = texBundleReader(platforms, load);
  for (const platform of [amd, arm]) {
    const { receipt, inventory } = await stage(platform);
    const result = await produceTexBundle(directory, platform);
    if (result.status !== "ok") throw new Error("Missing bundle");
    expect(result.key).toBe(
      platform.architecture + "/" + platform.manifestDigest.slice(7) + ".tex1",
    );
    expect(Buffer.from(result.bytes).toString()).not.toContain("private");
    objects.set(result.key, result.bytes);
    expect(await read(platform)).toEqual({ receipt, inventory });
  }
  load.mockClear();
  const collect = vi.fn(() => Promise.reject(new Error("offline")));
  const review = await reviewPublishedTex(platforms, { read, collect });
  expect(review).toMatchObject({
    status: "partial",
    platforms: [
      { inventoryStatus: "incomplete", packages: 1 },
      { inventoryStatus: "incomplete", packages: 1 },
    ],
  });
  expect(load).toHaveBeenCalledTimes(2);
  expect(collect).toHaveBeenCalledTimes(1);
});

it("rejects extra or ambiguous fields even under recomputed hashes on both sides", async () => {
  const { record, data, receipt, inventory, receiptPath, inventoryPath } =
    await stage();
  const privateBanner = {
    ...data,
    engines: data.engines.map((engine, i) =>
      i ? engine : { ...engine, banner: "private", version: null },
    ),
  };
  const rebound = (value: unknown) => {
    const bytes = encode(value);
    return [
      encode({
        ...record,
        scan: { ...record.scan, texInventoryDigest: hash(bytes) },
      }),
      bytes,
    ] as const;
  };
  for (const [raw, body] of [
    [encode({ ...record, token: "private" }), inventory],
    [
      encode({
        ...record,
        manifest: { ...record.manifest, urls: ["private"] },
      }),
      inventory,
    ],
    [
      encode({ ...record, scan: { ...record.scan, report: "private" } }),
      inventory,
    ],
    [encode({ ...record, canonical: "https://private.invalid" }), inventory],
    [
      Buffer.from(receipt.toString().replace("{", '{"runId":"private",')),
      inventory,
    ],
    [receipt, encode({ ...data, packages: null })],
    rebound({ ...data, private: true }),
    rebound(privateBanner),
  ] as const) {
    await writeFile(receiptPath, raw);
    await writeFile(inventoryPath, body);
    expect(await produceTexBundle(directory, amd)).toEqual({
      status: "invalid",
    });
    const sum = hash(Buffer.concat([raw, body])).slice(7);
    const framed = Buffer.concat([
      Buffer.from("tex1 " + sum + "\n"),
      raw,
      body,
    ]);
    const read = texBundleReader([amd], () => Promise.resolve(framed));
    await expect(read(amd)).rejects.toBeInstanceOf(InvalidPublicationEvidence);
  }
});

it("bounds local files and refuses links or a different registry config", async () => {
  expect(await produceTexBundle(directory, amd)).toEqual({
    status: "unavailable",
  });
  const { receiptPath, inventoryPath, receipt, inventory, record } =
    await stage();
  await writeFile(
    receiptPath,
    encode({
      ...record,
      scan: { ...record.scan, texInventoryDigest: undefined },
    }),
  );
  expect(await produceTexBundle(directory, amd)).toEqual({
    status: "unavailable",
  });
  await writeFile(receiptPath, receipt);
  const invalid = async () =>
    expect(await produceTexBundle(directory, amd)).toEqual({
      status: "invalid",
    });
  expect(
    await produceTexBundle(directory, { ...amd, configDigest: hash("wrong") }),
  ).toEqual({ status: "invalid" });
  await writeFile(receiptPath, Buffer.alloc(16385));
  await invalid();
  await writeFile(receiptPath, receipt);
  await writeFile(inventoryPath, Buffer.alloc(1024 ** 2 + 1));
  await invalid();
  await writeFile(inventoryPath, inventory);
  const alias = join(directory, "alias");
  await link(inventoryPath, alias);
  await invalid();
  await rm(inventoryPath);
  await symlink(alias, inventoryPath);
  await invalid();
});

it("separates missing and failed transport from corrupt or misdirected evidence without collecting", async () => {
  await stage();
  const result = await produceTexBundle(directory, amd);
  if (result.status !== "ok") throw new Error("Missing bundle");
  const { bytes } = result;
  const collect = vi.fn(() => Promise.reject(new Error("unexpected")));
  const wrong = { ...amd, configDigest: hash("wrong") };
  for (const [platform, load, inventoryStatus] of [
    [amd, () => Promise.resolve(null), "missing"],
    [amd, () => Promise.reject(new Error("private")), "unavailable"],
    [amd, () => Promise.resolve(bytes.slice(0, -1)), "invalid"],
    [amd, () => Promise.resolve(Buffer.concat([bytes, bytes])), "invalid"],
    [amd, () => Promise.resolve(Buffer.alloc(maxBundleBytes + 1)), "invalid"],
    [wrong, () => Promise.resolve(bytes), "invalid"],
    [arm, () => Promise.resolve(bytes), "invalid"],
    [
      { ...amd, manifestDigest: hash("index") },
      () => Promise.resolve(bytes),
      "invalid",
    ],
  ] as const) {
    const read = texBundleReader([platform], load);
    const review = await reviewPublishedTex([platform], { read, collect });
    expect(review).toMatchObject({
      status: "partial",
      platforms: [{ inventoryStatus }],
    });
    expect(JSON.stringify(review)).not.toContain("private");
  }
  const load = vi.fn(() => Promise.resolve(bytes));
  await expect(texBundleReader([amd, wrong], load)(amd)).rejects.toBeInstanceOf(
    InvalidPublicationEvidence,
  );
  await expect(
    texBundleReader(
      [amd, { ...arm, manifestDigest: amd.manifestDigest }],
      load,
    )(amd),
  ).rejects.toBeInstanceOf(InvalidPublicationEvidence);
  expect(load).not.toHaveBeenCalled();
  expect(collect).not.toHaveBeenCalled();
});

const amdAnnotation = "jp.n624.latex-renderer.tex-inventory.v1.amd64";

async function indexFixture(padding = "") {
  async function native(id: typeof amd | typeof arm) {
    const child = JSON.stringify({
      schemaVersion: 2,
      mediaType: "application/vnd.docker.distribution.manifest.v2+json",
      config: { digest: id.configDigest },
      layers: [],
      padding,
    });
    const platform = { ...id, manifestDigest: hash(child) };
    const files = await stage(platform, Buffer.byteLength(child));
    const bundle = await produceTexBundle(directory, platform);
    if (bundle.status !== "ok") throw new Error("Missing native evidence");
    return { platform, child, bytes: bundle.bytes, ...files };
  }
  const a = await native(amd);
  const b = await native(arm);
  const base = publicationIndex([b.record, a.record], a.record);
  const children = { amd64: a.child, arm64: b.child };
  const bundles = { amd64: a.bytes, arm64: b.bytes };
  return { base, children, bundles, a, b };
}

it("extends only a new OCI index deterministically and preserves every descriptor and unrelated field", async () => {
  const { base, children, bundles, a, b } = await indexFixture();
  const original =
    base.slice(0, -1) +
    ',"annotations":{"example.org/source":"public"},"extra":42}';
  const result = await annotateNewTexIndex(original, children, bundles);
  expect(result).not.toBe(original);
  expect(
    await annotateNewTexIndex(original, children, {
      arm64: b.bytes,
      amd64: a.bytes,
    }),
  ).toBe(result);
  expect(result.split(',"annotations":')[0]).toBe(base.slice(0, -1));
  expect(JSON.parse(result)).toMatchObject(JSON.parse(original));
  for (const { platform, bytes } of [a, b]) {
    expect(await readTexIndexBundle(result, hash(result), platform)).toEqual(
      bytes,
    );
    expect(await readTexIndexBundle(base, hash(base), platform)).toBeNull();
  }
  expect(await annotateNewTexIndex(result, children, bundles)).toBe(result);
  expect(await annotateNewTexIndex(base, children, {})).toBe(base);
  const legacy = base.replace(
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
  );
  expect(await annotateNewTexIndex(legacy, children, bundles)).toBe(legacy);
  expect(await readTexIndexBundle(legacy, hash(legacy), a.platform)).toBeNull();
});

it("authenticates the exact parent, descriptor and independent config before reuse", async () => {
  const { base, children, bundles, a, b } = await indexFixture();
  expect(
    await annotateNewTexIndex(base, { ...children, amd64: b.child }, bundles),
  ).toBe(base);
  const partial = await annotateNewTexIndex(base, children, {
    ...bundles,
    arm64: a.bytes,
  });
  expect(
    await readTexIndexBundle(partial, hash(partial), b.platform),
  ).toBeNull();
  expect(await readTexIndexBundle(partial, hash(partial), a.platform)).toEqual(
    a.bytes,
  );
  const wrongSize = partial.replace(
    '"size":' + String(a.child.length),
    '"size":1',
  );
  const duplicate = partial.replace(
    '{"schemaVersion":2',
    '{"schemaVersion":1,"schemaVersion":2',
  );
  for (const [bytes, trusted, platform] of [
    [partial, hash(base), a.platform],
    [
      partial,
      hash(partial),
      { ...a.platform, configDigest: b.platform.configDigest },
    ],
    [
      partial,
      hash(partial),
      { ...a.platform, manifestDigest: b.platform.manifestDigest },
    ],
    [wrongSize, hash(wrongSize), a.platform],
    [duplicate, hash(duplicate), a.platform],
  ] as const) {
    await expect(
      readTexIndexBundle(bytes, trusted, platform),
    ).rejects.toBeInstanceOf(InvalidPublicationEvidence);
  }
});

it("caps compressed, inflated, full index and twice-escaped archive bytes", async () => {
  const { base, children, bundles, a } = await indexFixture();
  const compressed = deflateSync(a.bytes);
  for (const value of [
    Buffer.alloc(128 * 1024 + 1).toString("base64"),
    deflateSync(Buffer.alloc(maxBundleBytes + 1)).toString("base64"),
    Buffer.concat([compressed, compressed]).toString("base64"),
    compressed.toString("base64") + "\n",
  ]) {
    const bytes =
      base.slice(0, -1) +
      ',"annotations":' +
      JSON.stringify({ [amdAnnotation]: value }) +
      "}";
    await expect(
      readTexIndexBundle(bytes, hash(bytes), a.platform),
    ).rejects.toBeInstanceOf(InvalidPublicationEvidence);
  }
  const large =
    base.slice(0, -1) + ',"padding":"' + "x".repeat(384 * 1024) + '"}';
  expect(await annotateNewTexIndex(large, children, bundles)).toBe(large);
  await expect(
    readTexIndexBundle(large, hash(large), a.platform),
  ).rejects.toBeInstanceOf(InvalidPublicationEvidence);
  const escaped = await indexFixture('"'.repeat(40000));
  expect(
    await annotateNewTexIndex(escaped.base, escaped.children, escaped.bundles),
  ).toBe(escaped.base);
  const packages = Array.from({ length: 5000 }, (_, i) => ({
    name: "p" + String(i).padStart(5, "0") + hash(String(i)).slice(7),
    revision: "1",
  }));
  const inventory = encode({ ...a.data, packages });
  await writeFile(a.inventoryPath, inventory);
  await writeFile(
    a.receiptPath,
    encode({
      ...a.record,
      scan: { ...a.record.scan, texInventoryDigest: hash(inventory) },
    }),
  );
  const bulky = await produceTexBundle(directory, a.platform);
  if (bulky.status !== "ok") throw new Error("Expected valid large bundle");
  expect(
    await annotateNewTexIndex(base, children, { amd64: bulky.bytes }),
  ).toBe(base);
});

it("requires the original pinned index after a changed scan receipt on retry", async () => {
  const { base, children, bundles, a } = await indexFixture();
  const original = await annotateNewTexIndex(base, children, bundles);
  const pin = hash(original);
  await writeFile(
    a.receiptPath,
    encode({
      ...a.record,
      scan: { ...a.record.scan, scannedAt: "2026-01-02T00:05:00.000Z" },
    }),
  );
  const retry = await produceTexBundle(directory, a.platform);
  if (retry.status !== "ok") throw new Error("Missing retry evidence");
  const rebuilt = await annotateNewTexIndex(base, children, {
    ...bundles,
    amd64: retry.bytes,
  });
  expect(hash(rebuilt)).not.toBe(pin);
  await expect(
    readTexIndexBundle(rebuilt, pin, a.platform),
  ).rejects.toBeInstanceOf(InvalidPublicationEvidence);
  const tag = "ghcr-base-bindings/" + pin.slice(7);
  const sha = "f".repeat(40);
  const historical = vi.fn(() => null);
  const archive = baseBindingArchive({
    readHistorical: historical,
    fetchImpl: (url, init) => {
      expect(init?.method).toBe("GET");
      const path = new URL(url instanceof Request ? url.url : url).pathname;
      return Promise.resolve(
        Response.json(
          path.endsWith("ref/tags/" + tag)
            ? { ref: "refs/tags/" + tag, object: { type: "tag", sha } }
            : {
                tag,
                sha,
                object: { type: "commit" },
                message: JSON.stringify([
                  original,
                  children.arm64,
                  children.amd64,
                ]),
              },
        ),
      );
    },
  });
  const recovered = await archive.readIndex(pin);
  if (!recovered) throw new Error("Missing archived index");
  expect(recovered.bytes).toBe(original);
  for (const arch of ["amd64", "arm64"] as const) {
    expect(recovered.platforms[arch]).toEqual({
      bytes: children[arch],
      manifestDigest: hash(children[arch]),
      configDigest: arch === "amd64" ? amd.configDigest : arm.configDigest,
    });
  }
  expect(await readTexIndexBundle(recovered.bytes, pin, a.platform)).toEqual(
    a.bytes,
  );
  expect(historical).not.toHaveBeenCalled();
});
