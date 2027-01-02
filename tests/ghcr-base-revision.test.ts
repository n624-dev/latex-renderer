import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { parseBaseTexInventory } from "../deploy/ci/base-tex-inventory.mjs";
import { publishBaseWithTex } from "../deploy/ci/publish-base-with-tex.mjs";
import { texInventoryAssembly } from "../deploy/ci/tex-inventory-assembly.mjs";
import { produceTexBundle } from "../deploy/ci/tex-inventory-bundle.mjs";
import { readTexIndexBundle } from "../deploy/ci/tex-index-annotations.mjs";
import { parse } from "yaml";
import {
  baseBuildInputs,
  baseInputFiles,
} from "../deploy/ci/base-build-inputs.mjs";
import {
  baseInputsLabel,
  parseBaseTag,
  planBase,
  promoteBase,
  publicationIndex,
  publishBase,
  publishReceipts,
  registryClient,
  requireCurrentMain,
  revisionPinStore,
  verifyBaseConfig,
  type Architecture,
  type Identity,
  type ImageConfig,
  type Manifest,
  type PublicationPins,
  type Receipt,
  type Registry,
} from "../deploy/scripts/ghcr-base-publication.mjs";

vi.mock("node:timers/promises", () => ({
  setTimeout: vi.fn(() => Promise.resolve()),
}));

const hash = (bytes: string) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const imageType = "application/vnd.oci.image.manifest.v1+json";
const date = "2026-10-15";
const oldInputs = "1".repeat(64);
const newInputs = "2".repeat(64);
const identity = (inputs?: string, tag?: string): Identity => ({
  date,
  canonical: "https://texlive.info/tlnet-archive/2026/10/15/tlnet",
  installer: "b".repeat(128),
  commit: "c".repeat(40),
  runId: "123",
  attempt: "1",
  ...(inputs ? { inputs } : {}),
  ...(tag ? { tag } : {}),
});

function registryFixture() {
  const documents = new Map<string, string>();
  const configs = new Map<string, ImageConfig>();
  const registry = {
    manifest: vi.fn<Registry["manifest"]>((reference: string) => {
      const bytes = documents.get(reference);
      return Promise.resolve(
        bytes === undefined
          ? null
          : {
              bytes,
              digest: hash(bytes),
              size: Buffer.byteLength(bytes),
              manifest: JSON.parse(bytes) as Manifest,
            },
      );
    }),
    config: vi.fn<Registry["config"]>((digest: string) => {
      const config = configs.get(digest);
      return config
        ? Promise.resolve(config)
        : Promise.reject(new Error("missing config"));
    }),
    put: vi.fn<Registry["put"]>((tag: string, bytes: string) => {
      documents.set(tag, bytes);
      documents.set(hash(bytes), bytes);
      return Promise.resolve();
    }),
  } satisfies Registry;
  function native(architecture: Architecture, expected: Identity): Receipt {
    const config: ImageConfig = {
      os: "linux",
      architecture,
      config: {
        Labels: {
          "org.opencontainers.image.title": "latex-renderer-texlive",
          "jp.n624.latex-renderer.texlive.profile-kind":
            "language-neutral-maximal",
          "jp.n624.latex-renderer.base-kind": "texlive-only-v1",
          "jp.n624.latex-renderer.texlive.repository": expected.canonical,
          "jp.n624.latex-renderer.texlive.installer-sha512": expected.installer,
          ...(expected.inputs ? { [baseInputsLabel]: expected.inputs } : {}),
        },
      },
    };
    const imageId = hash(JSON.stringify(config));
    configs.set(imageId, config);
    const bytes = JSON.stringify({
      schemaVersion: 2,
      mediaType: imageType,
      config: { digest: imageId },
    });
    documents.set(hash(bytes), bytes);
    return {
      schema: 1,
      validated: true,
      ...expected,
      architecture,
      imageId,
      manifest: {
        mediaType: imageType,
        digest: hash(bytes),
        size: Buffer.byteLength(bytes),
      },
    };
  }
  const records = new Map<string, string>();
  const pins = {
    read: vi.fn<PublicationPins["read"]>((tag: string) =>
      Promise.resolve(records.get(tag) ?? null),
    ),
    claim: vi.fn<PublicationPins["claim"]>((tag: string, digest: string) => {
      if (!records.has(tag)) records.set(tag, digest);
      return Promise.resolve(records.get(tag) ?? "");
    }),
    claimNew: vi.fn<PublicationPins["claimNew"]>(
      (tag: string, digest: string) => {
        if (records.has(tag))
          return Promise.reject(new Error("Assignment already claimed"));
        records.set(tag, digest);
        return Promise.resolve(digest);
      },
    ),
  } satisfies PublicationPins;
  const receipts = (expected: Identity) => [
    native("amd64", expected),
    native("arm64", expected),
  ];
  const publish = (expected: Identity) =>
    publishBase(receipts(expected), expected, registry, undefined, pins);
  const plan = (inputs: string) => planBase(date, registry, { inputs, pins });
  return { documents, records, registry, pins, receipts, publish, plan };
}

function inventoryPublication(tag = date) {
  const f = registryFixture();
  const directory = mkdtempSync(join(tmpdir(), "index-publication-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const expected = identity(oldInputs, tag);
  const receipts = f.receipts(expected).map((record) => {
    const inventory =
      JSON.stringify(parseBaseTexInventory(record, null)) + "\n";
    const bound = {
      ...record,
      scan: {
        imageId: record.imageId,
        scannedAt: "2026-01-02T01:00:00.000Z",
        databaseUpdatedAt: "2026-01-02T00:00:00.000Z",
        reportDigest: hash("report"),
        sbomDigest: hash("sbom"),
        texInventoryDigest: hash(inventory),
      },
    };
    writeFileSync(
      join(directory, record.architecture + ".json"),
      JSON.stringify(bound) + "\n",
    );
    writeFileSync(
      join(directory, record.architecture + ".tex-inventory.json"),
      inventory,
    );
    return bound;
  });
  const daily = registryFixture();
  const assignments = tag === date ? daily : f;
  const save = vi
    .fn<(bytes: string) => Promise<void>>()
    .mockResolvedValue(undefined);
  const archive = { save, read: () => Promise.resolve(null) };
  const assembly = texInventoryAssembly(directory);
  const collect = vi.spyOn(assembly, "trustedTexAnnotations");
  const stores = { ...f.pins, daily: daily.pins };
  const publish = () =>
    publishBase(receipts, expected, f.registry, archive, stores, assembly);
  return {
    ...f,
    stores,
    assignments,
    archive,
    directory,
    receipts,
    save,
    collect,
    publish,
    plain: publicationIndex(receipts, expected),
  };
}

describe("CI inventory publication entry", () => {
  function entry(tag = date) {
    const f = inventoryPublication(tag);
    const expected = identity(oldInputs, tag);
    const output = join(f.directory, "output");
    writeFileSync(output, "");
    const env = {
      GITHUB_ACTIONS: "true",
      RUNNER_ENVIRONMENT: "github-hosted",
      SNAPSHOT_DATE: date,
      BASE_TAG: tag,
      BASE_INPUTS: oldInputs,
      TEXLIVE_INSTALLER_SHA512: expected.installer,
      TEXLIVE_REPOSITORY: expected.canonical,
      GITHUB_SHA: expected.commit,
      GITHUB_RUN_ID: expected.runId,
      BASE_VALIDATION_ATTEMPT: expected.attempt,
      GITHUB_RUN_ATTEMPT: "2",
      GITHUB_OUTPUT: output,
    };
    const services = {
      registry: f.registry,
      archive: f.archive,
      pins: f.stores,
    };
    return {
      ...f,
      env,
      output: () => readFileSync(output, "utf8"),
      run: (args = ["publish", f.directory]) =>
        publishBaseWithTex(args, env, services),
      ordinary: () => publishReceipts(f.directory, env, services),
    };
  }

  it.each([date, date + "-r2"])(
    "publishes from one directory and reuses exact bytes for %s",
    async (tag) => {
      const f = entry(tag);
      await f.run();
      const bytes = f.documents.get(tag) ?? "";
      expect(bytes).toContain("tex-inventory.v1.amd64");
      expect(bytes).toContain("tex-inventory.v1.arm64");
      expect(f.assignments.pins.claimNew).toHaveBeenCalledWith(
        tag,
        hash(bytes),
      );
      const line = `digest=${hash(bytes)}\n`;
      expect(f.output()).toBe(line);
      rmSync(join(f.directory, "arm64.tex-inventory.json"));
      await f.run();
      await f.ordinary();
      expect(f.output()).toBe(line.repeat(3));
      expect(f.save).toHaveBeenLastCalledWith(bytes, f.registry);
      expect(f.registry.put.mock.calls).toEqual([[tag, bytes]]);
    },
  );

  it("rejects alternate arguments, unhosted execution and stale or missing mandatory receipts", async () => {
    const f = entry();
    for (const args of [
      ["publish"],
      ["promote", f.directory],
      ["publish", f.directory, "other"],
    ])
      await expect(f.run(args)).rejects.toThrow("usage");
    f.env.RUNNER_ENVIRONMENT = "self-hosted";
    await expect(f.run()).rejects.toThrow("hosted runner");
    f.env.RUNNER_ENVIRONMENT = "github-hosted";
    f.env.BASE_VALIDATION_ATTEMPT = "2";
    await expect(f.run()).rejects.toThrow("receipt");
    rmSync(join(f.directory, "amd64.json"));
    await expect(f.run()).rejects.toThrow("ENOENT");
    expect(f.registry.manifest).not.toHaveBeenCalled();
    expect(f.output()).toBe("");
  });

  it("cannot substitute ordinary publication for a missing annotated revision", async () => {
    const tag = date + "-r2";
    const f = entry(tag);
    f.registry.put.mockRejectedValueOnce(new Error("lost write"));
    await expect(f.run()).rejects.toThrow("lost write");
    const candidate = f.registry.put.mock.calls[0]?.[1] ?? "";
    expect(candidate).toContain("tex-inventory.v1.");
    expect(f.assignments.records.get(tag)).toBe(hash(candidate));
    await expect(f.run()).rejects.toThrow("unclaimed");
    expect(f.assignments.pins.claim).not.toHaveBeenCalled();
    await expect(
      planBase(date, f.registry, { inputs: oldInputs, pins: f.stores }),
    ).resolves.toMatchObject({
      mode: "create",
      tag: date + "-r3",
    });
    await expect(f.ordinary()).rejects.toThrow("already recorded");
    expect(f.registry.put).toHaveBeenCalledTimes(1);
    expect(f.output()).toBe("");
  });

  it("never retries a failed write even when omission leaves a matching plain pin", async () => {
    const f = entry();
    for (const arch of ["amd64", "arm64"])
      rmSync(join(f.directory, arch + ".tex-inventory.json"));
    f.registry.put.mockRejectedValueOnce(new Error("lost write"));
    await expect(f.run()).rejects.toThrow("lost write");
    await expect(f.run()).rejects.toThrow("unclaimed");
    expect(f.registry.put.mock.calls).toEqual([[date, f.plain]]);
    expect(f.assignments.pins.claim).not.toHaveBeenCalled();
    await expect(
      planBase(date, f.registry, { inputs: oldInputs, pins: f.stores }),
    ).resolves.toMatchObject({
      mode: "create",
      tag: date + "-r2",
    });
    expect(f.output()).toBe("");

    // A separate ordinary run still accepts an existing matching plain pin.
    const ordinary = entry();
    ordinary.assignments.records.set(date, hash(ordinary.plain));
    await ordinary.ordinary();
    expect(ordinary.registry.put.mock.calls).toEqual([[date, ordinary.plain]]);
    expect(ordinary.assignments.pins.claimNew).not.toHaveBeenCalled();
  });
});

describe("optional new Base index assembly", () => {
  it("rejects a directory-only opt-in before it can use ordinary claims", async () => {
    const f = inventoryPublication();
    await expect(
      publishBase(
        f.receipts,
        identity(oldInputs, date),
        f.registry,
        f.archive,
        { ...f.pins, daily: f.assignments.pins },
        // @ts-expect-error A caller using the former JavaScript option.
        { trustedReceiptDirectory: f.directory },
      ),
    ).rejects.toThrow("CI TeX inventory assembly");
    expect(f.registry.manifest).not.toHaveBeenCalled();
    expect(f.assignments.pins.claim).not.toHaveBeenCalled();
    expect(f.registry.put).not.toHaveBeenCalled();
  });

  it("archives and exclusively claims the plain index if the collector throws", async () => {
    const f = inventoryPublication();
    f.collect.mockRejectedValueOnce(new Error("optional helper unavailable"));
    const digest = hash(f.plain);
    expect(await f.publish()).toBe(digest);
    expect(f.save).toHaveBeenCalledWith(f.plain, f.registry);
    expect(f.assignments.pins.claimNew).toHaveBeenCalledWith(date, digest);
    expect(f.assignments.pins.claim).not.toHaveBeenCalled();
    expect(f.registry.put.mock.calls).toEqual([[date, f.plain]]);
  });

  it("accepts only inventory strings and keeps the exact validated descriptors", async () => {
    const f = inventoryPublication();
    const assembly = texInventoryAssembly(f.directory);
    f.collect.mockImplementationOnce(async (bytes, children) => ({
      ...(await assembly.trustedTexAnnotations(bytes, children)),
      manifests: [],
      "example.org/other": "unrelated",
    }));
    await f.publish();
    const bytes = f.documents.get(date) ?? "";
    expect(bytes.split(',"annotations":')[0]).toBe(f.plain.slice(0, -1));
    expect(bytes).toContain("tex-inventory.v1.amd64");
    expect(bytes).not.toContain("example.org/other");
    expect(bytes).not.toContain('"manifests":[]');
  });

  it.each([date, date + "-r2"])(
    "rejects a missing archive or legacy matching claim before any write for %s",
    async (tag) => {
      const f = inventoryPublication(tag);
      const expected = identity(oldInputs, tag);
      const options = texInventoryAssembly(f.directory);
      const pins = { ...f.pins, daily: f.assignments.pins };
      await expect(
        publishBase(f.receipts, expected, f.registry, undefined, pins, options),
      ).rejects.toThrow("archive");

      // A legacy claim can return an identical competing digest as success.
      const legacy = {
        read: vi.fn<PublicationPins["read"]>().mockResolvedValue(null),
        claim: vi.fn((requested: string, digest: string) => {
          expect(requested).toBe(tag);
          return Promise.resolve(digest);
        }),
      };
      const stores = tag === date ? { ...f.pins, daily: legacy } : legacy;
      await expect(
        publishBase(
          f.receipts,
          expected,
          f.registry,
          f.archive,
          stores,
          options,
        ),
      ).rejects.toThrow("create-only");
      expect(f.save).not.toHaveBeenCalled();
      expect(f.assignments.pins.claimNew).not.toHaveBeenCalled();
      expect(f.assignments.pins.claim).not.toHaveBeenCalled();
      expect(legacy.claim).not.toHaveBeenCalled();
      expect(f.registry.put).not.toHaveBeenCalled();

      f.documents.set(tag, f.plain);
      legacy.read.mockResolvedValueOnce(hash(f.plain));
      await expect(
        publishBase(
          f.receipts,
          expected,
          f.registry,
          undefined,
          stores,
          options,
        ),
      ).resolves.toBe(hash(f.plain));
      expect(legacy.claim).not.toHaveBeenCalled();
      expect(f.registry.put).not.toHaveBeenCalled();
    },
  );

  it.each([date, date + "-r2"])(
    "archives, claims and puts the same verified index for %s exactly once",
    async (tag) => {
      const f = inventoryPublication(tag);
      const digest = await f.publish();
      const bytes = f.documents.get(tag);
      if (!bytes) throw new Error("Missing published index");
      expect(hash(bytes)).toBe(digest);
      expect(JSON.parse(bytes)).toMatchObject(JSON.parse(f.plain));
      expect(f.save).toHaveBeenCalledWith(bytes, f.registry);
      expect(f.assignments.pins.claimNew).toHaveBeenCalledWith(tag, digest);
      expect(f.assignments.pins.claim).not.toHaveBeenCalled();
      const claim =
        f.assignments.pins.claimNew.mock.invocationCallOrder[0] ?? 0;
      expect(f.save.mock.invocationCallOrder[0]).toBeLessThan(claim);
      expect(f.registry.put.mock.invocationCallOrder[0]).toBeGreaterThan(claim);
      for (const { architecture, manifest, imageId } of f.receipts) {
        const platform = {
          architecture,
          manifestDigest: manifest.digest,
          configDigest: imageId,
        };
        const bundle = await produceTexBundle(f.directory, platform);
        if (bundle.status !== "ok") throw new Error("Missing bundle");
        expect(await readTexIndexBundle(bytes, digest, platform)).toEqual(
          bundle.bytes,
        );
      }
      rmSync(f.directory, { recursive: true });
      expect(await f.publish()).toBe(digest);
      expect(f.save).toHaveBeenLastCalledWith(bytes, f.registry);
      expect(f.registry.put).toHaveBeenCalledTimes(1);
      expect(f.assignments.pins.claimNew).toHaveBeenCalledTimes(1);
      f.documents.delete(tag);
      await expect(f.publish()).rejects.toThrow("unclaimed");
      expect(f.collect).toHaveBeenCalledTimes(1);
      expect(f.registry.put).toHaveBeenCalledTimes(1);
      expect(f.save).toHaveBeenCalledTimes(2);
    },
  );

  it("omits a changed but valid receipt independently and skips oversized and missing files", async () => {
    const f = inventoryPublication();
    const [amd, arm] = f.receipts;
    if (!amd || !arm) throw new Error("Missing receipts");
    writeFileSync(
      join(f.directory, "amd64.json"),
      JSON.stringify({
        ...amd,
        scan: { ...amd.scan, reportDigest: hash("new report") },
      }) + "\n",
    );
    const digest = await f.publish();
    const bytes = f.documents.get(date) ?? "";
    expect(hash(bytes)).toBe(digest);
    expect(bytes).not.toContain("tex-inventory.v1.amd64");
    expect(bytes).toContain("tex-inventory.v1.arm64");
    const other = inventoryPublication();
    rmSync(join(other.directory, "amd64.json"));
    writeFileSync(
      join(other.directory, "arm64.tex-inventory.json"),
      Buffer.alloc(1024 ** 2 + 1),
    );
    expect(await other.publish()).toBe(hash(other.plain));
  });

  it("stops on a matching plain pin, tag races and competing claims", async () => {
    const pinned = inventoryPublication();
    pinned.assignments.records.set(date, hash(pinned.plain));
    await expect(pinned.publish()).rejects.toThrow("unclaimed");
    expect(pinned.save).not.toHaveBeenCalled();
    expect(pinned.registry.put).not.toHaveBeenCalled();
    const race = inventoryPublication();
    race.save.mockImplementationOnce((bytes) => {
      race.documents.set(date, bytes);
      return Promise.resolve();
    });
    await expect(race.publish()).rejects.toThrow("appeared");
    expect(race.assignments.pins.claimNew).not.toHaveBeenCalled();
    expect(race.registry.put).not.toHaveBeenCalled();
    const lost = inventoryPublication();
    lost.assignments.pins.claimNew.mockResolvedValueOnce(hash("other"));
    await expect(lost.publish()).rejects.toThrow("already recorded");
    expect(lost.registry.put).not.toHaveBeenCalled();
    const identical = inventoryPublication();
    identical.save.mockImplementationOnce((bytes) => {
      identical.assignments.records.set(date, hash(bytes));
      return Promise.resolve();
    });
    await expect(identical.publish()).rejects.toThrow("already claimed");
    expect(identical.registry.put).not.toHaveBeenCalled();
    const appeared = inventoryPublication();
    appeared.assignments.pins.claimNew.mockImplementationOnce((tag, digest) => {
      appeared.documents.set(tag, appeared.plain);
      return Promise.resolve(digest);
    });
    await expect(appeared.publish()).rejects.toThrow("appeared during claim");
    expect(appeared.registry.put).not.toHaveBeenCalled();
  });

  it("keeps the second tag check ahead of assembly and requires a confirmed absent pin", async () => {
    const f = inventoryPublication();
    const manifest = f.registry.manifest;
    const read = manifest.getMockImplementation();
    if (!read) throw new Error("Missing fixture registry");
    let checks = 0;
    manifest.mockImplementation((ref) => {
      if (ref === date && ++checks === 2) f.documents.set(date, f.plain);
      return read(ref);
    });
    await expect(f.publish()).rejects.toThrow("appeared during publication");
    expect(f.assignments.pins.read).not.toHaveBeenCalled();
    f.documents.delete(date);
    f.assignments.pins.read.mockRejectedValueOnce(new Error("pin unavailable"));
    await expect(f.publish()).rejects.toThrow("pin unavailable");
    expect(f.save).not.toHaveBeenCalled();
    expect(f.registry.put).not.toHaveBeenCalled();
  });

  it.each([409, 422])(
    "rejects a matching Git reference on HTTP %i only for a fresh claim",
    async (status) => {
      const tag = date + "-r2";
      const name = "ghcr-revision/" + tag;
      const sha = "d".repeat(40);
      const digest = hash("candidate");
      const created = () => Response.json({ sha }, { status: 201 });
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(created())
        .mockResolvedValueOnce(new Response(null, { status }))
        .mockResolvedValueOnce(created())
        .mockResolvedValueOnce(new Response(null, { status }))
        .mockResolvedValueOnce(
          Response.json({
            ref: "refs/tags/" + name,
            object: { type: "tag", sha },
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            sha,
            tag: name,
            object: { type: "commit" },
            message: digest,
          }),
        );
      const pins = revisionPinStore({
        token: "fixture",
        commit: "c".repeat(40),
        fetchImpl,
      });
      await expect(pins.claimNew(tag, digest)).rejects.toThrow(
        "creation failed",
      );
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(await pins.claim(tag, digest)).toBe(digest);
      expect(fetchImpl).toHaveBeenCalledTimes(6);
    },
  );

  it("never falls back after mandatory validation, archive or registry failures", async () => {
    const missing = inventoryPublication();
    const native = missing.receipts[0];
    if (!native) throw new Error("Missing native receipt");
    missing.documents.delete(native.manifest.digest);
    await expect(missing.publish()).rejects.toThrow("validation receipt");
    expect(missing.assignments.pins.read).not.toHaveBeenCalled();
    expect(missing.registry.put).not.toHaveBeenCalled();
    // Same size, media type and config, but different manifest bytes.
    missing.documents.set(
      native.manifest.digest,
      JSON.stringify({
        mediaType: imageType,
        schemaVersion: 2,
        config: { digest: native.imageId },
      }),
    );
    await expect(missing.publish()).rejects.toThrow("validation receipt");
    expect(missing.collect).not.toHaveBeenCalled();
    expect(missing.save).not.toHaveBeenCalled();
    expect(missing.registry.put).not.toHaveBeenCalled();
    const invalid = inventoryPublication();
    invalid.registry.config.mockResolvedValueOnce({
      os: "linux",
      architecture: "arm64",
      config: {},
    });
    await expect(invalid.publish()).rejects.toThrow("provenance");
    expect(invalid.save).not.toHaveBeenCalled();
    expect(invalid.registry.put).not.toHaveBeenCalled();
    const failed = inventoryPublication();
    failed.save.mockRejectedValueOnce(new Error("archive unavailable"));
    await expect(failed.publish()).rejects.toThrow("archive unavailable");
    expect(failed.assignments.pins.claimNew).not.toHaveBeenCalled();
    failed.registry.put.mockRejectedValueOnce(
      new Error("registry unavailable"),
    );
    await expect(failed.publish()).rejects.toThrow("registry unavailable");
    await expect(failed.publish()).rejects.toThrow("unclaimed");
    expect(failed.registry.put).toHaveBeenCalledTimes(1);
    expect(failed.assignments.pins.claimNew).toHaveBeenCalledTimes(1);
  });
});

describe("Base revisions", () => {
  it("accepts only canonical dates and revisions from r2", () => {
    expect(parseBaseTag("2026-10-15")).toEqual({ date, revision: 1 });
    expect(parseBaseTag("2026-10-15-r12")).toEqual({ date, revision: 12 });
    expect(parseBaseTag("2027-01-05-r2")).toEqual({
      date: "2027-01-05",
      revision: 2,
    });
    for (const tag of [
      "2026-10-15-r0",
      "2026-10-15-r1",
      "2026-10-15-r02",
      "2026-10-15-r100",
      "2026-13-15-r2",
      "2026-10-15-r2-x",
      undefined,
    ])
      expect(() => parseBaseTag(tag)).toThrow();
  });

  it("reuses matching inputs and gives other inputs the next revision", async () => {
    const f = registryFixture();
    expect(await f.plan(oldInputs)).toMatchObject({
      mode: "create",
      tag: date,
    });
    const first = await f.publish(identity(oldInputs, date));
    expect(await f.plan(oldInputs)).toMatchObject({
      mode: "reuse",
      tag: date,
      digest: first,
    });

    expect(await f.plan(newInputs)).toMatchObject({
      mode: "create",
      digest: "",
      tag: `${date}-r2`,
      inputs: newInputs,
    });
    const second = await f.publish(identity(newInputs, `${date}-r2`));
    expect(second).not.toBe(first);
    expect(f.records.get(`${date}-r2`)).toBe(second);
    expect(hash(f.documents.get(date) ?? "")).toBe(first);
    expect(await f.plan(newInputs)).toMatchObject({
      mode: "reuse",
      tag: `${date}-r2`,
      digest: second,
    });
    expect(await f.plan("3".repeat(64))).toMatchObject({ tag: `${date}-r3` });
  });

  it("asks for authorization only before a new revision", async () => {
    const f = registryFixture();
    const refuse = vi.fn(() => Promise.reject(new Error("not current")));
    const plan = (inputs: string) =>
      planBase(date, f.registry, {
        inputs,
        pins: f.pins,
        authorizeRevision: refuse,
      });
    expect(await plan(oldInputs)).toMatchObject({ mode: "create", tag: date });
    await f.publish(identity(oldInputs, date));
    expect(await plan(oldInputs)).toMatchObject({ mode: "reuse", tag: date });
    expect(refuse).not.toHaveBeenCalled();
    await expect(plan(newInputs)).rejects.toThrow("not current");
  });

  it("accepts only the current head of main", async () => {
    const head = "d".repeat(40);
    const check = (
      commit: string,
      response = () =>
        Response.json({
          ref: "refs/heads/main",
          object: { type: "commit", sha: head },
        }),
    ) =>
      requireCurrentMain({
        token: "fixture",
        commit,
        fetchImpl: (input, init) => {
          expect(input).toBe(
            "https://api.github.com/repos/n624-dev/latex-renderer/git/ref/heads/main",
          );
          expect(init?.method).toBe("GET");
          return Promise.resolve(response());
        },
      });
    await expect(check(head)).resolves.toBeUndefined();
    await expect(check("c".repeat(40))).rejects.toThrow("current main");
    await expect(
      check(head, () => new Response("", { status: 500 })),
    ).rejects.toThrow("HTTP 500");
    await expect(check(head, () => Response.json({}))).rejects.toThrow(
      "Invalid main branch reference",
    );
  });

  it("keeps the identity of a Base from before input labels", async () => {
    const f = registryFixture();
    const digest = await f.publish(identity());
    const plan = await f.plan(newInputs);
    expect(plan).toMatchObject({ mode: "reuse", tag: date, digest });
    expect(plan.inputs).toBeUndefined();
  });

  it("reserves Daily even when the registry forgets it and allows a labeled emergency rebuild", async () => {
    const f = registryFixture();
    const daily = registryFixture().pins;
    const pins = { ...f.pins, daily };
    const first = identity(undefined, date);
    const digest = await publishBase(
      f.receipts(first),
      first,
      f.registry,
      undefined,
      pins,
    );
    expect(await daily.read(date)).toBe(digest);
    await expect(
      planBase(date, f.registry, {
        inputs: newInputs,
        pins,
        requireLabeledInputs: true,
      }),
    ).resolves.toMatchObject({
      mode: "create",
      tag: date + "-r2",
      architectures: ["amd64", "arm64"],
    });
    f.documents.delete(date);
    await expect(
      planBase(date, f.registry, { inputs: newInputs, pins }),
    ).resolves.toMatchObject({ tag: date + "-r2" });
    const changed = identity(newInputs, date);
    await expect(
      publishBase(f.receipts(changed), changed, f.registry, undefined, pins),
    ).rejects.toThrow("already recorded");
    expect(f.documents.has(date)).toBe(false);
  });

  it("never assigns a recorded number again after its tag was removed", async () => {
    const f = registryFixture();
    await f.publish(identity(oldInputs, date));
    await f.publish(identity(newInputs, `${date}-r2`));
    f.documents.delete(`${date}-r2`);
    f.documents.delete(date);
    expect(await f.plan(oldInputs)).toMatchObject({
      mode: "create",
      tag: `${date}-r3`,
    });
  });

  it("rejects a revision that differs from its record", async () => {
    const f = registryFixture();
    await f.publish(identity(oldInputs, date));
    await f.publish(identity(newInputs, `${date}-r2`));
    f.records.set(`${date}-r2`, hash("other"));
    await expect(f.plan(newInputs)).rejects.toThrow("recorded revision pin");
    await expect(f.publish(identity(newInputs, `${date}-r2`))).rejects.toThrow(
      "recorded revision pin",
    );
  });

  it("does not write a revision number that another run claimed", async () => {
    const f = registryFixture();
    f.records.set(`${date}-r2`, hash("other"));
    await expect(f.publish(identity(newInputs, `${date}-r2`))).rejects.toThrow(
      "already recorded for another Base",
    );
    expect(f.documents.has(`${date}-r2`)).toBe(false);
  });

  it("requires the inputs label and the matching snapshot", async () => {
    const f = registryFixture();
    const [amd64] = f.receipts(identity(oldInputs));
    if (!amd64) throw new Error("Missing receipt");
    const config = await f.registry.config(amd64.imageId);
    expect(() => {
      verifyBaseConfig(config, "amd64", identity(oldInputs));
    }).not.toThrow();
    expect(() => {
      verifyBaseConfig(config, "amd64", identity(newInputs));
    }).toThrow("provenance mismatch");
    await expect(
      f.publish(identity(newInputs, "2026-10-16-r2")),
    ).rejects.toThrow("does not match its snapshot");
  });

  it("advances latest to a revision without changing the period tags", async () => {
    const f = registryFixture();
    const now = () => new Date("2026-10-15T12:00:00Z");
    const promote = (digest: string, tag: string) =>
      promoteBase(
        digest,
        tag,
        f.registry,
        f.pins,
        () => Promise.resolve(),
        now,
      );
    const first = await f.publish(identity(oldInputs, date));
    await promote(first, date);
    const second = await f.publish(identity(newInputs, `${date}-r2`));
    await promote(second, `${date}-r2`);
    const digestOf = (tag: string) => hash(f.documents.get(tag) ?? "");
    expect(digestOf("latest")).toBe(second);
    expect(digestOf("weekly-2026-W42")).toBe(first);
    expect(digestOf("monthly-2026-10")).toBe(first);
    expect(digestOf(date)).toBe(first);
    await expect(promote(first, `${date}-r2`)).rejects.toThrow(
      "identity changed",
    );
  });

  it("records revisions outside GHCR under their own reference", async () => {
    const urls: string[] = [];
    const pins = revisionPinStore({
      token: "fixture",
      commit: "c".repeat(40),
      fetchImpl: (input) => {
        urls.push(input instanceof Request ? input.url : input.toString());
        return Promise.resolve(new Response("", { status: 404 }));
      },
    });
    expect(await pins.read(`${date}-r2`)).toBeNull();
    expect(urls[0]).toMatch(/\/git\/ref\/tags\/ghcr-revision\/2026-10-15-r2$/);
    await expect(pins.read(date)).rejects.toThrow("Invalid Base revision tag");
  });
});

describe("registry client", () => {
  it("lists every tag page and stops when a page does not advance", async () => {
    const pages: Record<string, string[]> = { "": ["a", "b"], b: ["c"] };
    const client = (stuck: boolean) =>
      registryClient({
        fetchImpl: (input) => {
          const url = new URL(
            input instanceof Request ? input.url : input.toString(),
          );
          if (url.pathname === "/token")
            return Promise.resolve(Response.json({ token: "fixture" }));
          const last = url.searchParams.get("last") ?? "";
          const more = stuck || last === "";
          return Promise.resolve(
            Response.json(
              { tags: stuck ? ["a", "b"] : pages[last] },
              more ? { headers: { link: "</next>; rel=next" } } : {},
            ),
          );
        },
      });
    expect(await client(false).tags()).toEqual(["a", "b", "c"]);
    await expect(client(true).tags()).rejects.toThrow("did not advance");
  });
});

describe("Base build inputs", () => {
  const read = (path: string) => Promise.resolve(readFileSync(path));
  it("covers every repository file that the Base Dockerfile uses", () => {
    const dockerfile = readFileSync("renderer/Dockerfile.base", "utf8");
    const mounted = [
      ...dockerfile.matchAll(/type=bind,source=([^,\s]+)/g),
      ...dockerfile.matchAll(/^COPY (\S+)/gm),
    ].map((match) => match[1] ?? "");
    for (const source of mounted)
      expect(baseInputFiles).toContain(
        // The profile is generated, so its generator is the input.
        source === "texlive.profile"
          ? "deploy/scripts/generate-texlive-profile.sh"
          : `renderer/${source}`,
      );
  });

  it("changes with any input and requires both Debian pins", async () => {
    const original = await baseBuildInputs(read);
    expect(original.inputs).toMatch(/^[a-f0-9]{64}$/);
    expect(original.debianImage).toMatch(/^sha256:/);
    for (const changed of baseInputFiles) {
      const other = await baseBuildInputs(async (path) =>
        path === changed ? `${String(await read(path))}\n#` : read(path),
      );
      expect(other.inputs).not.toBe(original.inputs);
    }
    for (const pin of [/@sha256:\w+/, /(?<=^ARG DEBIAN_SNAPSHOT=).+$/m]) {
      expect(String(await read("renderer/Dockerfile.base"))).toMatch(pin);
      await expect(
        baseBuildInputs(async (path) =>
          String(await read(path)).replace(pin, ""),
        ),
      ).rejects.toThrow("must pin");
    }
  });
});

describe("daily publication workflow", () => {
  const publishCommand =
    'node deploy/ci/publish-base-with-tex.mjs publish "$RUNNER_TEMP/receipts"';
  interface Step {
    id?: string;
    name?: string;
    if?: string;
    run?: string;
    with?: Record<string, unknown>;
    env?: Record<string, string>;
  }
  const jobs = (
    parse(
      readFileSync(".github/workflows/renderer-image-daily.yml", "utf8"),
    ) as {
      jobs: Record<
        string,
        {
          if?: string;
          env?: Record<string, string>;
          permissions?: Record<string, string>;
          steps?: Step[];
        }
      >;
    }
  ).jobs;
  const environment = (job: string, command: string) => {
    const step = jobs[job]?.steps?.find((item) => item.run?.includes(command));
    if (!step) throw new Error(`Missing ${command}`);
    return { ...jobs[job]?.env, ...step.env };
  };
  it("passes one tag and input identity through every publication step", () => {
    const tag = "${{ needs.validate-source.outputs.tag }}";
    const inputs = "${{ needs.validate-source.outputs.build-inputs }}";
    for (const [job, verb] of [
      ["build-base", "stage"],
      ["upload-base", "upload"],
    ] as const)
      expect(
        environment(job, `ghcr-base-publication.mjs ${verb}`),
      ).toMatchObject({ BASE_TAG: tag, BASE_INPUTS: inputs });
    expect(
      jobs["publish-index"]?.steps?.find((step) => step.run === publishCommand)
        ?.env,
    ).toMatchObject({
      BASE_TAG: tag,
      BASE_INPUTS: inputs,
      BASE_VALIDATION_ATTEMPT:
        "${{ needs.validate-source.outputs.validation-attempt }}",
    });
    expect(
      environment("promote-latest", "ghcr-base-publication.mjs promote"),
    ).toMatchObject({ BASE_TAG: tag });
    const build = jobs["build-base"]?.steps?.find((step) =>
      step.run?.includes("docker buildx build"),
    )?.run;
    expect(build).toContain('"BASE_INPUTS_SHA256=$BASE_INPUTS"');
    expect(build).toContain('"DEBIAN_IMAGE_DIGEST=$DEBIAN_IMAGE_DIGEST"');
    expect(build).toContain('"SOURCE_REVISION=$GITHUB_SHA"');
  });

  it("lets only main write to the registry", () => {
    const main = "github.ref == 'refs/heads/main'";
    const writers = Object.entries(jobs).filter(([, job]) =>
      Object.values(job.permissions ?? {}).includes("write"),
    );
    expect(writers.map(([name]) => name)).toEqual([
      "check-publish-access",
      "upload-base",
      "publish-index",
      "promote-latest",
      "registry-maintenance",
    ]);
    for (const [, job] of writers) {
      // Outside parentheses only "and" may join the branch condition.
      let condition = job.if ?? "";
      for (let last = ""; last !== condition;) {
        last = condition;
        condition = condition.replace(/\([^()]*\)/g, "_");
      }
      expect(condition).not.toContain("||");
      expect(condition.split("&&").map((part) => part.trim())).toContain(main);
    }
    // A publishing dispatch elsewhere stops early. Other dispatches still build.
    expect(jobs["validate-source"]?.steps?.[0]).toMatchObject({
      if: "inputs.publish && !inputs.maintenance_only && github.ref != 'refs/heads/main'",
      run: expect.stringContaining("exit 64") as string,
    });
    expect(jobs["build-base"]?.if).not.toContain("github.ref");
    expect(
      environment("validate-source", "ghcr-base-publication.mjs plan"),
    ).toMatchObject({
      GITHUB_TOKEN: "${{ github.token }}",
      PUBLISH_REQUESTED:
        "${{ github.event_name == 'schedule' || inputs.publish == true }}",
    });
    expect(jobs["validate-source"]?.permissions).toBeUndefined();
  });

  it("scans each native Base before it creates a publication receipt", () => {
    const steps = jobs["build-base"]?.steps ?? [];
    const order = [
      "ci-validate-texlive-base.sh",
      "scan-base-vulnerabilities.mjs image",
      "ghcr-base-publication.mjs stage",
    ].map((command) => steps.findIndex((step) => step.run?.includes(command)));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("binds TeX evidence after non-legacy staging and checks the same one-day transfer before publication", () => {
    const build = jobs["build-base"]?.steps ?? [];
    const stage = build.findIndex((step) =>
      step.run?.includes("ghcr-base-publication.mjs stage"),
    );
    const scoped =
      "${{ github.run_id }}-${{ needs.validate-source.outputs.validation-attempt }}";
    expect(build[stage]?.if).toBe(
      "needs.validate-source.outputs.mode != 'legacy'",
    );
    expect(build[stage]?.run).toMatch(
      /ghcr-base-publication\.mjs stage .*"\$RUNNER_TEMP\/native-receipt"[\s\S]*scan-base-vulnerabilities\.mjs bind .*"\$RUNNER_TEMP\/native-receipt" .* --tex-inventory/,
    );
    const upload = build.findIndex(
      (step) =>
        step.with?.name === "native-base-${{ matrix.architecture }}-" + scoped,
    );
    expect(upload).toBeGreaterThan(stage);
    expect(build[upload]).toMatchObject({
      if: build[stage]?.if,
      with: {
        path: "${{ runner.temp }}/native-receipt/",
        overwrite: true,
        "retention-days": 1,
        "if-no-files-found": "error",
      },
    });
    const publish = jobs["publish-index"]?.steps ?? [];
    const download = publish.findIndex(
      (step) => step.with?.pattern === "native-base-*-" + scoped,
    );
    expect(publish[download]?.with).toMatchObject({
      path: "${{ runner.temp }}/receipts",
      "merge-multiple": true,
      "digest-mismatch": "error",
    });
    const checkCommand =
      'node deploy/ci/scan-base-vulnerabilities.mjs check "$RUNNER_TEMP/receipts"';
    const check = publish.findIndex((step) => step.run === checkCommand);
    expect(check).toBeGreaterThan(download);
    expect(
      publish.findIndex((step) => step.run === publishCommand),
    ).toBeGreaterThan(check);
    // No shell fallback, extra publication step or ignored failure.
    const commands = publish.filter((step) => step.run !== undefined);
    expect(commands.map(({ id, run }) => [id, run])).toEqual([
      ["scan", checkCommand],
      ["publish", publishCommand],
    ]);
    for (const step of commands) {
      expect(step).not.toHaveProperty("continue-on-error");
      expect(step).not.toHaveProperty("if");
    }
    expect(publish.at(-1)?.run).toBe(publishCommand);
  });
});
