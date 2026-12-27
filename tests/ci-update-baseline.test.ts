import { managedCandidate, managedStable } from "./fixtures/managed-version.js";
import { createHash } from "node:crypto";
import { createServer, request } from "node:https";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, afterEach, expect, it, vi } from "vitest";
import {
  acquireUpdateBaseline,
  isPredecessorBaseline,
  predecessorSeedTag,
  readUpdateBuildPolicy,
  transitionBaselineTag,
  updateBaselineTag,
  updateTransitionTag,
  usesInstalledBaselineUpdater,
} from "../deploy/ci/update-baseline.mjs";
import { baselineFailureIdentity } from "../deploy/ci/baseline-transport-diagnostics.mjs";
import {
  applyWithPredecessorProxy,
  ciHostname,
  verifyPredecessorProxyContent,
  verifyPredecessorProxyRoutes,
} from "../deploy/ci/standalone-fixture.mjs";
import { gatewayRoutes } from "../packages/gateway-core/src/index.js";
import {
  gatewayForwardingHeader,
  standaloneProbeAuthorization,
} from "@latex-renderer/shared";
import { ingressTlsFixture } from "./fixtures/server-ingress.js";

const baseline = {
  source: "/fixture/verified",
  version: "1.3.4-rc.5",
  commit: "a".repeat(40),
};

it("probes all newly routed Gateway operations over HTTPS on each applicable hop", async () => {
  const candidate = await readFile(
    new URL("../deploy/reverse-proxy/nginx.conf.example", import.meta.url),
    "utf8",
  );
  const moved =
    /^\/api\/v1\/(?:environment(?:\/|$)|pdf-inspections\/compare$|sources\/downloads\/)/;
  const fonts = /^\/api\/v1\/fonts(?:\/|$)/;
  const transition = candidate.replace(
    /^\s*location (?:=|\^~) \/api\/v1\/fonts\/? .*$/gm,
    "",
  );
  const predecessor = transition
    .split("\n")
    .filter((line) => {
      const path = /^\s*location (?:=|\^~) (\/api\/[^\s]+)/.exec(line)?.[1];
      return path === undefined || !moved.test(path);
    })
    .join("\n");
  const request = vi.fn<typeof fetch>(() =>
    Promise.resolve(
      Response.json(
        { error: { code: "UNAUTHORIZED" } },
        { status: 401, headers: { [gatewayForwardingHeader]: "1" } },
      ),
    ),
  );
  // Added below the same proxy location after v1.7.3, which has no such routes.
  const later = [
    "/api/v1/sources/downloads/list",
    "/api/v1/sources/downloads/{sourceId}",
  ];
  const operationsFor = (routes: RegExp) =>
    gatewayRoutes
      .filter(({ path }) => routes.test(path) && !later.includes(path))
      .flatMap(({ path, methods }) =>
        methods.map((method) => `${method} ${path}`),
      )
      .sort();
  const operations = operationsFor(moved);
  const fontOperations = operationsFor(fonts);
  const probed = () =>
    request.mock.calls
      .map(([input, init]) => {
        if (typeof input !== "string") throw new Error("Expected a URL string");
        const { origin, pathname } = new URL(input);
        expect(origin).toBe(`https://${ciHostname}`);
        expect(new Headers(init?.headers).get("Authorization")).toBe(
          standaloneProbeAuthorization,
        );
        return `${init?.method} ${pathname.replace(/(source|font)_[a-f0-9]{32}/, "{$1Id}")}`;
      })
      .sort();

  const versions = {
    predecessorVersion: "1.7.2",
    releaseVersion: managedCandidate,
  };
  for (const releaseVersion of [firstTransitionCandidate, "1.7.3", "1.10.1"]) {
    await verifyPredecessorProxyRoutes(
      predecessor,
      transition.replaceAll(
        "proxy_pass http://127.0.0.1:3105;",
        "proxy_pass  http://127.0.0.1:3105;",
      ),
      { ...versions, releaseVersion },
      request,
    );
    expect(probed()).toEqual(operations);
    request.mockClear();
  }
  await verifyPredecessorProxyRoutes(
    transition,
    transition,
    { predecessorVersion: "1.7.3", releaseVersion: "1.10.1" },
    request,
  );
  expect(request).not.toHaveBeenCalled();

  const firstFonts = `${[1, 11, 0].join(".")}-rc.1`;
  for (const releaseVersion of [firstFonts, versions.releaseVersion]) {
    await verifyPredecessorProxyRoutes(
      predecessor,
      candidate,
      { ...versions, releaseVersion },
      request,
    );
    expect(probed()).toEqual([...operations, ...fontOperations].sort());
    request.mockClear();
    for (const predecessorVersion of [
      "1.7.3",
      "1.7.4",
      "1.8.2",
      "1.9.0",
      "1.10.1",
    ]) {
      await verifyPredecessorProxyRoutes(
        transition,
        candidate,
        { predecessorVersion, releaseVersion },
        request,
      );
      expect(probed()).toEqual(fontOperations);
      request.mockClear();
    }
  }
  await verifyPredecessorProxyRoutes(
    candidate,
    candidate,
    { ...versions, predecessorVersion: firstFonts },
    request,
  );
  expect(request).not.toHaveBeenCalled();
  await expect(
    verifyPredecessorProxyRoutes(
      candidate,
      candidate,
      { ...versions, predecessorVersion: "1.10.1" },
      request,
    ),
  ).rejects.toThrow("Gateway locations differ from the expected operations");

  for (const template of [
    predecessor,
    transition,
    candidate.replace(/^\s*location = \/api\/v1\/fonts .*$/m, ""),
    candidate.replace(/^\s*location \^~ \/api\/v1\/fonts\/ .*$/m, ""),
    candidate.replace(
      /^\s*location \^~ \/api\/v1\/sources\/downloads\/ .*$/m,
      "",
    ),
  ]) {
    await expect(
      verifyPredecessorProxyRoutes(predecessor, template, versions, request),
    ).rejects.toThrow("Gateway locations differ from the expected operations");
  }
  expect(request).not.toHaveBeenCalled();

  await expect(
    verifyPredecessorProxyRoutes(
      predecessor,
      candidate +
        "\nlocation = /api/v1/new { proxy_pass http://127.0.0.1:3105; }\n",
      versions,
      request,
    ),
  ).rejects.toThrow("Missing predecessor HTTPS probe for = /api/v1/new");
  expect(request).not.toHaveBeenCalled();

  request.mockResolvedValueOnce(
    Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 }),
  );
  await expect(
    verifyPredecessorProxyRoutes(predecessor, candidate, versions, request),
  ).rejects.toThrow(/Predecessor proxy (GET|POST) \/api\/v1\//);
});

it.each(["valid", "JSON", "bytes", "digest"] as const)(
  "checks authenticated JSON and Source downloads over HTTPS (%s)",
  async (variant) => {
    const token = "fixture-key";
    const archive = Buffer.from([80, 75, 0, 255]);
    const file = Buffer.from("日本語\r\n");
    const filePath = "chapters/日本語.tex";
    const id = `source_${"a".repeat(32)}`;
    const download = (bytes: Buffer, type: string, name: string) => {
      const digest = createHash("sha256").update(bytes).digest();
      const headers = {
        "Content-Type": type,
        "Content-Length": String(bytes.length),
        "X-Source-Download-Size": String(bytes.length),
        "Content-Disposition": `attachment; filename="${name.replace(/[^a-zA-Z0-9._-]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "Content-Digest":
          variant === "digest"
            ? "invalid"
            : `sha-256=:${digest.toString("base64")}:`,
        ETag: `"${digest.toString("hex")}"`,
        "Cache-Control": "no-store",
      };
      const body = variant === "bytes" ? Buffer.alloc(bytes.length) : bytes;
      return new Response(Uint8Array.from(body), { headers });
    };
    const fetchFixture = vi
      .fn<typeof fetch>()
      .mockImplementation((input, init) => {
        if (typeof input !== "string") throw new Error("Expected a URL string");
        const url = new URL(input);
        const origin = `https://${ciHostname}`;
        const [method, path] = [
          init?.method ?? "GET",
          url.pathname + url.search,
        ];
        expect(url.origin).toBe(origin);
        expect(init?.redirect).toBe("error");
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        expect(new Headers(init?.headers).get("Authorization")).toBe(
          `Bearer ${method === "PUT" ? "upload-ticket" : token}`,
        );
        switch (`${method} ${path}`) {
          case "GET /api/v1/environment":
            return Promise.resolve(
              Response.json(
                variant === "JSON"
                  ? {}
                  : {
                      capabilities: {
                        contractVersion: 2,
                        serverVersion: "1.7.3",
                      },
                    },
              ),
            );
          case "POST /api/v1/environment/packages/check":
            expect(init?.body).toBe(JSON.stringify({ names: ["amsmath"] }));
            return Promise.resolve(
              Response.json({
                packages: [{ name: "amsmath", available: true }],
              }),
            );
          case "POST /api/v1/source-tickets":
            return Promise.resolve(
              Response.json(
                {
                  sourceId: id,
                  uploadRequired: true,
                  uploadTicket: "upload-ticket",
                  uploadUrl: `${origin}/api/v1/sources/${id}/content`,
                },
                { status: 201 },
              ),
            );
          case `PUT /api/v1/sources/${id}/content`:
            expect(init?.body).toEqual(archive);
            return Promise.resolve(new Response(null, { status: 204 }));
          case `GET /api/v1/sources/downloads/${id}/archive`:
            return Promise.resolve(
              download(archive, "application/zip", `${id}.zip`),
            );
          case `GET /api/v1/sources/downloads/${id}/file?path=${encodeURIComponent(filePath)}`:
            return Promise.resolve(
              download(file, "application/octet-stream", "日本語.tex"),
            );
          default:
            throw new Error(`Unexpected probe ${method} ${path}`);
        }
      });
    const check = verifyPredecessorProxyContent(
      { token, archive, filePath, file },
      fetchFixture,
    );
    if (variant === "valid") {
      await expect(check).resolves.toBeUndefined();
      expect(fetchFixture).toHaveBeenCalledTimes(6);
    } else {
      await expect(check).rejects.toThrow(
        {
          JSON: /Invalid Gateway capabilities/,
          bytes: /bytes differ/,
          digest: /Content-Digest/,
        }[variant],
      );
    }
  },
);
const options = {
  variant: "legacy",
  architecture: "x64",
  stage: "/fixture",
  run: vi.fn(),
};
const legacyPolicy = {
  schemaVersion: 1,
  minimumSourceVersion: "1.1.0",
  rollbackCompatible: false,
};
const receiptPolicy = {
  ...legacyPolicy,
  buildReceiptTransitionVersion: "1.7.3",
};
const firstTransitionCandidate = `${receiptPolicy.buildReceiptTransitionVersion}-rc.1`;
const legacyManifest = { ...legacyPolicy, version: "1.7.2" };
const receiptIdentity = {
  schemaVersion: 1,
  rollbackCompatible: false,
  version: managedCandidate,
};
const receiptManifest = {
  ...receiptIdentity,
  minimumApplicationVersion: receiptPolicy.minimumSourceVersion,
  buildReceiptTransitionVersion: "1.7.3",
};
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("reaches the documented managed Stable from a single verified transition seed", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubEnv("CI_PROMOTION_STABLE", "");
  const { version } = JSON.parse(
    await readFile("docs/self-hosting-release.json", "utf8"),
  ) as { version: string };
  const variant = "current-stable";
  expect(isPredecessorBaseline(variant)).toBe(true);
  expect(usesInstalledBaselineUpdater(variant)).toBe(true);
  expect(predecessorSeedTag(variant)).toBe(transitionBaselineTag("earliest"));
  const seed = {
    tag: transitionBaselineTag("earliest"),
    stage: "/fixture/seed",
  };
  const download = vi.fn((tag: string) =>
    Promise.resolve({ ...baseline, version: tag.slice(1) }),
  );
  const activateHttps = vi.fn(() => {
    expect(download.mock.calls).toEqual([
      [`v${version}`, options.stage],
      [seed.tag, seed.stage],
    ]);
    return Promise.resolve();
  });
  await expect(
    acquireUpdateBaseline(
      { ...options, variant, seed, predecessorTag: "v1.7.2" },
      { download, activateHttps },
    ),
  ).resolves.toMatchObject({
    baselineTag: `v${version}`,
    baseline: { version },
    seed: { version: seed.tag.slice(1) },
  });
  expect(activateHttps).toHaveBeenCalledOnce();
});

it("fails before HTTPS without falling back when the documented Stable is unpublished", async () => {
  vi.stubEnv("CI_PROMOTION_STABLE", managedStable);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const missing = new Error("Release request failed: HTTP 404");
  const download = vi.fn().mockRejectedValue(missing);
  const activateHttps = vi.fn();
  await expect(
    acquireUpdateBaseline(
      { ...options, variant: "current-stable" },
      { download, activateHttps, reportFailure: vi.fn() },
    ),
  ).rejects.toBe(missing);
  expect(download).toHaveBeenCalledOnce();
  expect(activateHttps).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith(
    expect.stringContaining(`Stable predecessor v${managedStable}`),
  );
});

it("uses the RC's documented predecessor on promotion and rejects invalid or non-older Stable releases", () => {
  const variant = "current-stable";
  vi.stubEnv("CI_PROMOTION_STABLE", managedStable);
  const tag = updateBaselineTag(variant, "x64");
  expect(tag).toBe(`v${managedStable}`);
  for (const version of [managedStable, managedCandidate])
    expect(() =>
      updateTransitionTag(
        variant,
        tag,
        { ...receiptManifest, version },
        receiptPolicy,
      ),
    ).toThrow(/older than the candidate.*current-stable/);
  for (const version of ["latest", managedCandidate, "1.7.8"]) {
    vi.stubEnv("CI_PROMOTION_STABLE", version);
    expect(() => updateBaselineTag(variant, "x64")).toThrow(
      /Stable predecessor/,
    );
  }
});

it.each([
  ["legacy", "x64", "v1.3.3"],
  ["installed", "x64", "v1.3.5-rc.1"],
  ["native-arm64", "arm64", "v1.5.0-rc.1"],
  ["previous-stable", "x64", "v1.5.7"],
  ["compact-origin", "x64", "v1.5.8"],
  ["predecessor", "x64", "v1.7.2"],
  ["managed-predecessor", "x64", "v1.7.2"],
  ["policy-predecessor", "x64", "v1.7.4"],
  ["transition", "x64", "v1.7.4"],
  ["transition", "arm64", "v1.7.4"],
])("retains the verified historical baseline for %s", (variant, arch, tag) => {
  expect(updateBaselineTag(variant, arch)).toBe(tag);
});
it("keeps the v1.7.2 predecessor and its transition hop when another predecessor is configured", () => {
  const pinned = updateBaselineTag("predecessor", "x64", "v1.7.3");
  const configured = updateBaselineTag(
    "configured-predecessor",
    "x64",
    "v1.7.3",
  );
  expect(pinned).toBe("v1.7.2");
  expect(configured).toBe("v1.7.3");
  expect(
    updateTransitionTag("predecessor", pinned, receiptManifest, receiptPolicy),
  ).toBe("v1.7.3");
  expect(
    updateTransitionTag(
      "configured-predecessor",
      configured,
      receiptManifest,
      receiptPolicy,
    ),
  ).toBeNull();
  expect(updateBaselineTag("previous-stable", "x64", "v1.7.3")).toBe("v1.5.7");
  for (const tag of [
    undefined,
    "latest",
    "1.7.3",
    `v${firstTransitionCandidate}`,
    "v1.7.3\n",
  ])
    expect(() =>
      updateBaselineTag("configured-predecessor", "x64", tag),
    ).toThrow();
  expect(() =>
    updateBaselineTag("configured-predecessor", "x64", `v${managedStable}`),
  ).toThrow("managed archive is not supported yet");
  expect(() =>
    updateTransitionTag(
      "configured-predecessor",
      configured,
      legacyManifest,
      legacyPolicy,
    ),
  ).toThrow("older than the candidate");
});

it.each([
  ["previous-stable", "v1.5.7", legacyManifest, legacyPolicy, null],
  ["legacy", "v1.3.3", receiptManifest, receiptPolicy, "v1.7.3"],
  [
    "predecessor",
    "v1.7.2",
    { ...receiptPolicy, version: firstTransitionCandidate },
    receiptPolicy,
    null,
  ],
  [
    "predecessor",
    "v1.7.2",
    { ...receiptPolicy, version: "1.7.3" },
    receiptPolicy,
    null,
  ],
  ...["predecessor", "previous-stable", "compact-origin"].map(
    (variant) =>
      [variant, "v1.7.2", receiptManifest, receiptPolicy, "v1.7.3"] as const,
  ),
  [
    "predecessor",
    "v1.7.3",
    { ...receiptManifest, version: "1.7.4" },
    receiptPolicy,
    null,
  ],
] as const)(
  "selects the transition for %s from %s using the signed manifest",
  (variant, tag, manifest, policy, transition) => {
    expect(updateTransitionTag(variant, tag, manifest, policy)).toBe(
      transition,
    );
  },
);

it.each(["1.7.3", firstTransitionCandidate, managedCandidate])(
  "requires the transition marker in both signed files for v%s",
  (version) => {
    for (const [manifest, policy] of [
      [{ ...legacyPolicy, version }, legacyPolicy],
      [{ ...legacyPolicy, version }, receiptPolicy],
      [{ ...receiptPolicy, version }, legacyPolicy],
    ] as const)
      expect(() =>
        updateTransitionTag("predecessor", "v1.7.2", manifest, policy),
      ).toThrow(
        /lacks the transition build policy.*must declare buildReceiptTransitionVersion=1.7.3/,
      );
  },
);

it("fails closed with the signed policy path when the transition asset omits it", async () => {
  const source = await mkdtemp(join(tmpdir(), "release-policy-"));
  try {
    await writeFile(
      join(source, ".latex-renderer-release.json"),
      JSON.stringify({ ...receiptPolicy, version: "1.7.3" }),
    );
    await expect(readUpdateBuildPolicy(source)).rejects.toThrow(
      "Signed release v1.7.3 lacks the transition build policy: missing deploy/release-policy.json",
    );
  } finally {
    await rm(source, { recursive: true, force: true });
  }
});

it("keeps the original external proxy in place during both installed applies", async () => {
  const root = await mkdtemp(join(tmpdir(), "predecessor-proxy-"));
  try {
    const path = join(root, "nginx.conf");
    const predecessorProxy =
      "location ^~ /api/ { proxy_pass http://127.0.0.1:3100; }\n";
    const candidateProxy =
      predecessorProxy +
      "location = /api/v1/environment { proxy_pass http://127.0.0.1:3105; }\n";
    const apply = vi.fn(async () => {
      expect(await readFile(path, "utf8")).toBe(predecessorProxy);
    });
    await writeFile(path, predecessorProxy);
    await applyWithPredecessorProxy(predecessorProxy, apply, path);
    await applyWithPredecessorProxy(predecessorProxy, apply, path);
    expect(apply).toHaveBeenCalledTimes(2);
    await writeFile(path, candidateProxy);
    await expect(
      applyWithPredecessorProxy(predecessorProxy, apply, path),
    ).rejects.toThrow(
      "External proxy must use the predecessor configuration before apply",
    );
    expect(apply).toHaveBeenCalledTimes(2);
    await writeFile(path, predecessorProxy);
    await expect(
      applyWithPredecessorProxy(
        predecessorProxy,
        () => writeFile(path, candidateProxy),
        path,
      ),
    ).rejects.toThrow(
      "Apply changed the predecessor external proxy configuration",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects a candidate receipt manifest missing minimumApplicationVersion", () => {
  expect(() =>
    updateTransitionTag(
      "predecessor",
      "v1.7.2",
      {
        ...receiptIdentity,
        buildReceiptTransitionVersion: "1.7.3",
      },
      receiptPolicy,
    ),
  ).toThrow(
    `The v${managedCandidate} manifest must declare only minimumApplicationVersion`,
  );
});

it("rejects the wrong transition even when the signed policy agrees and the baseline is newer", () => {
  expect(() =>
    updateTransitionTag(
      "predecessor",
      "v1.7.2",
      {
        ...receiptManifest,
        buildReceiptTransitionVersion: "1.6.0",
      },
      {
        ...receiptPolicy,
        buildReceiptTransitionVersion: "1.6.0",
      },
    ),
  ).toThrow("v1.7.3 build receipt transition");
});

it.each([
  [{ ...receiptIdentity, minimumApplicationVersion: "1.1.0" }, legacyPolicy],
  [{ ...receiptManifest, minimumSourceVersion: "1.1.0" }, receiptPolicy],
  [{ ...receiptManifest, minimumApplicationVersion: "1.2.0" }, receiptPolicy],
  [receiptManifest, { ...receiptPolicy, minimumApplicationVersion: "1.1.0" }],
  [receiptManifest, { ...receiptPolicy, rollbackCompatible: true }],
])(
  "rejects inconsistent fields before making a deployment decision",
  (manifest, policy) => {
    expect(() =>
      updateTransitionTag("legacy", "v1.3.4-rc.5", manifest, policy),
    ).toThrow();
  },
);

it("verifies both immutable releases before activating the HTTPS fixture", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const transition = { tag: "v1.7.3", stage: "/fixture/transition" };
  const predecessor = { ...baseline, version: "1.7.2" };
  const intermediate = { ...baseline, version: "1.7.3" };
  const download = vi
    .fn()
    .mockResolvedValueOnce(predecessor)
    .mockResolvedValueOnce(intermediate);
  const activateHttps = vi.fn(() => {
    expect(download).toHaveBeenCalledTimes(2);
    return Promise.resolve();
  });
  await expect(
    acquireUpdateBaseline(
      {
        ...options,
        variant: "predecessor",
        predecessorTag: "v1.7.3",
        transition,
      },
      {
        download,
        activateHttps,
      },
    ),
  ).resolves.toEqual({
    baseline: predecessor,
    baselineTag: "v1.7.2",
    intermediate,
  });
  expect(download).toHaveBeenNthCalledWith(1, "v1.7.2", options.stage);
  expect(download).toHaveBeenNthCalledWith(2, transition.tag, transition.stage);
  expect(activateHttps).toHaveBeenCalledOnce();
  expect(activateHttps).toHaveBeenCalledWith(options.run, predecessor);

  const error = new Error("Transition attestation failed");
  download.mockResolvedValueOnce(predecessor).mockRejectedValueOnce(error);
  activateHttps.mockClear();
  await expect(
    acquireUpdateBaseline(
      { ...options, variant: "predecessor", transition },
      {
        download,
        activateHttps,
        reportFailure: vi.fn().mockResolvedValue(undefined),
      },
    ),
  ).rejects.toBe(error);
  expect(activateHttps).not.toHaveBeenCalled();
});
it("starts predecessor hosts from an earlier stable release reached by update", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  expect(predecessorSeedTag("predecessor")).toBe("v1.5.7");
  expect(predecessorSeedTag("managed-predecessor")).toBe("v1.5.7");
  expect(predecessorSeedTag("policy-predecessor")).toBeNull();
  expect(predecessorSeedTag("transition")).toBeNull();
  vi.stubEnv("TRANSITION_BASELINE", "latest");
  expect(updateBaselineTag("transition", "x64")).toBe(
    transitionBaselineTag("latest"),
  );
  expect(predecessorSeedTag("transition")).toBe(
    transitionBaselineTag("earliest"),
  );
  vi.unstubAllEnvs();
  expect(transitionBaselineTag("latest")).toBe(`v${[1, 7, 8].join(".")}`);
  expect(() => transitionBaselineTag("other")).toThrow("transition baseline");
  expect(() => updateBaselineTag("transition", "riscv64")).toThrow(
    /architecture/,
  );
  expect(predecessorSeedTag("previous-stable")).toBeNull();
  const predecessor = { ...baseline, version: "1.7.2" };
  const seedRelease = { ...baseline, version: "1.5.7" };
  const seed = { tag: "v1.5.7", stage: "/fixture/seed" };
  const download = vi
    .fn()
    .mockResolvedValueOnce(predecessor)
    .mockResolvedValueOnce(seedRelease);
  const activateHttps = vi.fn(() => {
    // Both releases are verified before the local HTTPS fixture exists.
    expect(download).toHaveBeenCalledTimes(2);
    return Promise.resolve();
  });
  await expect(
    acquireUpdateBaseline(
      { ...options, variant: "predecessor", seed },
      { download, activateHttps },
    ),
  ).resolves.toEqual({
    baseline: predecessor,
    baselineTag: "v1.7.2",
    seed: seedRelease,
  });
  expect(download).toHaveBeenNthCalledWith(2, "v1.5.7", seed.stage);
  expect(activateHttps).toHaveBeenCalledOnce();
});

it.each([
  ["legacy", "arm64"],
  ["native-arm64", "x64"],
  ["previous-stable", "arm64"],
  ["current-stable", "arm64"],
  ["compact-origin", "arm64"],
  ["predecessor", "arm64"],
  ["__proto__", "x64"],
])(
  "rejects unsupported identity before acquisition or activation (%s/%s)",
  async (variant, architecture) => {
    const download = vi.fn(),
      activateHttps = vi.fn();
    await expect(
      acquireUpdateBaseline(
        { ...options, variant, architecture },
        { download, activateHttps },
      ),
    ).rejects.toThrow();
    expect(download).not.toHaveBeenCalled();
    expect(activateHttps).not.toHaveBeenCalled();
  },
);
it("does not activate HTTPS while verification is pending", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  let release: ((value: typeof baseline) => void) | undefined;
  const pending = new Promise<typeof baseline>((resolve) => {
    release = resolve;
  });
  const activateHttps = vi.fn().mockResolvedValue(undefined);
  const operation = acquireUpdateBaseline(options, {
    download: () => pending,
    activateHttps,
  });
  await Promise.resolve();
  expect(activateHttps).not.toHaveBeenCalled();
  if (!release) throw new Error("Missing pending verification resolver");
  release(baseline);
  await expect(operation).resolves.toEqual({
    baseline,
    baselineTag: "v1.3.3",
  });
  expect(activateHttps).toHaveBeenCalledOnce();
});
it.each([
  "Release checksum mismatch",
  "Release attestation missing",
  "TLS identity mismatch",
])("does not enable the fixture or retry after %s", async (message) => {
  const failure = new Error(message),
    download = vi.fn().mockRejectedValue(failure);
  const activateHttps = vi.fn(),
    reportFailure = vi.fn().mockRejectedValue(new Error("diagnostic failed"));
  await expect(
    acquireUpdateBaseline(options, { download, activateHttps, reportFailure }),
  ).rejects.toBe(failure);
  expect(download).toHaveBeenCalledOnce();
  expect(activateHttps).not.toHaveBeenCalled();
  expect(reportFailure).toHaveBeenCalledWith(failure);
});
it("restricts failure identity to known codes and certificate categories", () => {
  const secret = "must_not_appear_in_diagnostics";
  const result = baselineFailureIdentity({
    message: secret,
    headers: { Authorization: secret },
    cause: {
      code: "ERR_TLS_CERT_ALTNAME_INVALID",
      message: secret,
      cert: {
        subjectaltname: "DNS:latex-renderer-ci.test",
        privateKey: secret,
      },
    },
  });
  expect(result).toEqual({
    codes: ["ERR_TLS_CERT_ALTNAME_INVALID"],
    certificate: "ci-fixture",
  });
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(
    baselineFailureIdentity({ code: secret, cert: { subjectaltname: secret } }),
  ).toEqual({ codes: [], certificate: "other" });
});

// Real TLS hostname verification, without external network, sudo or host edits.
// The injected route switches to the local fixture when it is activated. The
// old activation-first order rejects exactly the wrong certificate observed in
// CI; acquisition-first succeeds without accepting that certificate for GitHub.
const github = ingressTlsFixture({ subjectAltName: "DNS:api.github.com" });
const local = ingressTlsFixture({
  subjectAltName: "DNS:latex-renderer-ci.test",
});
let localRequests = 0;
const upstream = createServer(
  { cert: github.certificate, key: github.key },
  (_req, res) => res.end("verified fixture"),
);
const fixture = createServer(
  { cert: local.certificate, key: local.key },
  (_req, res) => {
    localRequests++;
    res.end("local fixture");
  },
);
beforeAll(async () => {
  upstream.listen(0, "127.0.0.1");
  fixture.listen(0, "127.0.0.1");
  await Promise.all([once(upstream, "listening"), once(fixture, "listening")]);
});
afterAll(async () => {
  await Promise.all([
    new Promise<void>((resolve, reject) =>
      upstream.close((error) => (error ? reject(error) : resolve())),
    ),
    new Promise<void>((resolve, reject) =>
      fixture.close((error) => (error ? reject(error) : resolve())),
    ),
  ]);
  github.cleanup();
  local.cleanup();
});
it("reproduces a fixture certificate mix-up in the old order and prevents it with the actual acquisition stage", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  let fixtureActive = true;
  async function download() {
    const server = fixtureActive ? fixture : upstream,
      address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing fixture port");
    await new Promise<void>((resolve, reject) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port: address.port,
          servername: "api.github.com",
          ca: [github.certificate, local.certificate],
          rejectUnauthorized: true,
          agent: false,
          headers: { Authorization: "Bearer ci_fixture" },
        },
        (response) => {
          response.resume();
          response.on("end", resolve);
          response.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end();
    });
    return baseline;
  }
  await expect(download()).rejects.toHaveProperty(
    "code",
    "ERR_TLS_CERT_ALTNAME_INVALID",
  );
  fixtureActive = false;
  await expect(
    acquireUpdateBaseline(options, {
      download,
      activateHttps: () => {
        fixtureActive = true;
        return Promise.resolve();
      },
    }),
  ).resolves.toEqual({ baseline, baselineTag: "v1.3.3" });
  expect(fixtureActive).toBe(true);
  expect(localRequests).toBe(0); // The mismatched TLS peer never receives Authorization.
});
