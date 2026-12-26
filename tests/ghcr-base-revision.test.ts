import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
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
  publishBase,
  registryClient,
  requireCurrentMain,
  revisionPinStore,
  verifyBaseConfig,
  type Architecture,
  type Identity,
  type ImageConfig,
  type Manifest,
  type PeriodPins,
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
  const registry: Registry = {
    manifest: vi.fn((reference: string) => {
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
    config: vi.fn((digest: string) => {
      const config = configs.get(digest);
      return config
        ? Promise.resolve(config)
        : Promise.reject(new Error("missing config"));
    }),
    put: vi.fn((tag: string, bytes: string) => {
      documents.set(tag, bytes);
      documents.set(hash(bytes), bytes);
      return Promise.resolve();
    }),
  };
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
  const pins: PeriodPins = {
    read: vi.fn((tag: string) => Promise.resolve(records.get(tag) ?? null)),
    claim: vi.fn((tag: string, digest: string) => {
      if (!records.has(tag)) records.set(tag, digest);
      return Promise.resolve(records.get(tag) ?? "");
    }),
  };
  const receipts = (expected: Identity) => [
    native("amd64", expected),
    native("arm64", expected),
  ];
  const publish = (expected: Identity) =>
    publishBase(receipts(expected), expected, registry, undefined, pins);
  const plan = (inputs: string) => planBase(date, registry, { inputs, pins });
  return { documents, records, registry, pins, receipts, publish, plan };
}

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
  interface Step {
    name?: string;
    if?: string;
    run?: string;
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
      ["publish-index", "publish"],
    ] as const)
      expect(
        environment(job, `ghcr-base-publication.mjs ${verb}`),
      ).toMatchObject({ BASE_TAG: tag, BASE_INPUTS: inputs });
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
});
