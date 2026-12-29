import {
  decideDailyNotice,
  formatDailySummary,
} from "../deploy/ci/daily-notice.mjs";
import type { collectCveRecords } from "../deploy/ci/cvelist-v5.mjs";
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import {
  parseBaseTexInventory,
  texPlatform,
  type NativeReceipt,
} from "../deploy/ci/base-tex-inventory.mjs";
import {
  reviewPublishedTex,
  type TexReviewOptions,
} from "../deploy/ci/daily-tex-review.mjs";

const hash = (value: string | Buffer) =>
  "sha256:" + createHash("sha256").update(value).digest("hex");
const platform = (architecture: "amd64" | "arm64") => ({
  architecture,
  manifestDigest: hash(architecture),
  configDigest: hash("config-" + architecture),
});
const amd = platform("amd64");
const arm = platform("arm64");
const replacement = {
  ...amd,
  manifestDigest: hash("replacement"),
  configDigest: hash("new config"),
};
const time = "2026-01-01T00:00:00.000Z";
const metadata = {
  source: "texlive" as const,
  checkedAt: time,
  archiveDate: "2026-01-01",
  fetchedAt: time,
  signedAt: time,
  release: 2026,
  primaryFingerprint: "A".repeat(40),
  signerFingerprint: "B".repeat(40),
  databaseSha512: "a".repeat(128),
};
const packages = Array.from({ length: 12 }, (_, i) => ({
  name: "latex" + String(i),
  revision: "11",
}));
const snapshot = {
  ...metadata,
  status: "ok" as const,
  upstream: {
    amd64: { architecture: "amd64" as const, packages },
    arm64: { architecture: "arm64" as const, packages },
  },
};
function publication(native = amd) {
  const receipt: NativeReceipt = {
    schema: 1,
    validated: true,
    architecture: native.architecture,
    imageId: native.configDigest,
    manifest: {
      digest: native.manifestDigest,
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      size: 128,
    },
  };
  const database = packages
    .map(({ name }) => "name " + name + "\nrevision 9")
    .join("\n\n");
  const data = parseBaseTexInventory(
    receipt,
    [
      native.architecture,
      "luahbtex",
      "::warning::untrusted",
      ...Array<string>(8).fill(""),
      database,
    ].join("\0"),
  );
  const inventory = Buffer.from(JSON.stringify(data) + "\n");
  const scan = {
    imageId: receipt.imageId,
    scannedAt: time,
    databaseUpdatedAt: time,
    sbomDigest: hash("sbom"),
    reportDigest: hash("report"),
    texInventoryDigest: hash(inventory),
  };
  return { receipt, scan, inventory, data };
}
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
function evidence(native = amd) {
  const { receipt, scan, inventory } = publication(native);
  return { receipt: encode({ ...receipt, scan }), inventory };
}
const read = ({ architecture }: Parameters<TexReviewOptions["read"]>[0]) =>
  Promise.resolve(evidence(platform(architecture)));

it("uses one signed snapshot and one trusted read per native identity across different indexes", async () => {
  const reader = vi.fn(read);
  const collect = vi.fn(() => Promise.resolve(snapshot));
  const platforms = [amd, arm, amd].map((item, i) => ({
    ...item,
    digest: hash(String(i)),
    tags: ["tag-" + String(i)],
  }));
  const result = await reviewPublishedTex(platforms, { read: reader, collect });
  expect(reader.mock.calls).toEqual(
    [amd, arm].map(({ architecture, manifestDigest }) => [
      { architecture, manifestDigest },
    ]),
  );
  expect(collect).toHaveBeenCalledTimes(1);
  if (!("platforms" in result)) throw new Error("Missing review");
  expect(result).not.toHaveProperty("cves");
  expect(result.platforms[0]).not.toHaveProperty("cves");
  expect(result.upstream).toEqual({ ...metadata, status: "ok" });
  expect(result.platforms).toHaveLength(2);
  for (const row of result.platforms) {
    expect(row).toMatchObject({
      inventoryStatus: "incomplete",
      packages: 12,
      comparison: { counts: { newer: 12, missing: 0 } },
    });
    if (!("comparison" in row)) throw new Error("Missing comparison");
    expect(row.comparison?.fixEvidence).toEqual({
      counts: { explicit: 0, unconfirmed: 0, missing: 12 },
      statements: 0,
      samples: [],
    });
    expect(row.comparison?.changes).toHaveLength(8);
    expect(row.comparison?.changes[0]).toEqual({
      name: "latex0",
      revision: "9",
      upstreamRevision: "11",
    });
  }
  expect(JSON.stringify(result)).not.toContain("::warning::");
});

it("rejects mismatched identities, oversized bytes, altered files and rebound invalid schemas before collection", async () => {
  const { receipt, scan, inventory, data } = publication();
  const valid = evidence();
  const malformed = encode({ ...data, schema: 2 });
  const collect = vi.fn(() => Promise.resolve(snapshot));
  for (const bad of [
    evidence(arm),
    { ...valid, receipt: encode({ ...receipt, validated: false, scan }) },
    {
      ...valid,
      receipt: encode({
        ...receipt,
        manifest: { ...receipt.manifest, digest: hash("parent") },
        scan,
      }),
    },
    {
      ...valid,
      receipt: encode({
        ...receipt,
        scan: { ...scan, imageId: hash("other") },
      }),
    },
    {
      ...valid,
      receipt: Buffer.concat([valid.receipt, Buffer.alloc(16384, 32)]),
    },
    { ...valid, inventory: Buffer.alloc(1024 ** 2 + 1) },
    { ...valid, inventory: Buffer.concat([inventory, Buffer.from("\n")]) },
    {
      receipt: encode({
        ...receipt,
        scan: { ...scan, texInventoryDigest: hash(malformed) },
      }),
      inventory: malformed,
    },
  ]) {
    expect(
      await reviewPublishedTex([amd], {
        read: () => Promise.resolve(bad),
        collect,
      }),
    ).toMatchObject({ platforms: [{ inventoryStatus: "invalid" }] });
  }
  const reader = vi.fn(read);
  expect(
    await reviewPublishedTex([{ ...amd, configDigest: hash("other") }], {
      read: reader,
      collect,
    }),
  ).toMatchObject({ platforms: [{ inventoryStatus: "invalid" }] });
  reader.mockClear();
  expect(
    await reviewPublishedTex(
      [
        amd,
        { ...amd, configDigest: hash("conflict") },
        { architecture: "arm64" },
      ],
      { read: reader, collect },
    ),
  ).toMatchObject({
    invalidIdentities: 1,
    platforms: [{ inventoryStatus: "invalid" }],
  });
  expect(reader).not.toHaveBeenCalled();
  expect(collect).not.toHaveBeenCalled();
});

it("distinguishes absent and unbound evidence from read failures and stale upstream", async () => {
  const collect = vi.fn(() =>
    Promise.resolve({ ...metadata, status: "stale" as const }),
  );
  const { receipt, inventory } = publication();
  const missing = await reviewPublishedTex([amd, arm], {
    read: ({ architecture }) =>
      Promise.resolve(
        architecture === "amd64"
          ? { receipt: encode({ ...receipt, scan: {} }), inventory }
          : null,
      ),
    collect,
  });
  expect(missing).toMatchObject({
    upstream: null,
    platforms: [{ inventoryStatus: "missing" }, { inventoryStatus: "missing" }],
  });
  expect(collect).not.toHaveBeenCalled();
  const result = await reviewPublishedTex([amd, arm], {
    read: (key) =>
      key.architecture === "amd64"
        ? Promise.reject(new Error("::error::private"))
        : read(key),
    collect,
  });
  expect(result).toMatchObject({
    upstream: { status: "stale" },
    platforms: [
      { inventoryStatus: "unavailable" },
      { inventoryStatus: "incomplete", comparison: null },
    ],
  });
  expect(JSON.stringify(result)).not.toContain("private");
  const failure = vi.fn(() => Promise.reject(new Error("network")));
  expect(
    await reviewPublishedTex([amd, arm], { read, collect: failure }),
  ).toMatchObject({
    upstream: { status: "unavailable" },
    platforms: [{ comparison: null }, { comparison: null }],
  });
  expect(failure).toHaveBeenCalledTimes(1);
});

it("bounds native lookups and skips invalid upstream data without discarding verified observations", async () => {
  const reader = vi.fn(read);
  const collect = vi.fn(() =>
    Promise.resolve({
      source: "texlive" as const,
      status: "invalid" as const,
      checkedAt: time,
      archiveDate: null,
    }),
  );
  const many = Array.from({ length: 257 }, (_, i) => ({
    ...amd,
    manifestDigest: hash(String(i)),
  }));
  expect(await reviewPublishedTex(many, { read: reader, collect })).toEqual({
    status: "limit",
  });
  expect(reader).not.toHaveBeenCalled();
  expect(collect).not.toHaveBeenCalled();
  expect(
    await reviewPublishedTex([amd], { read: reader, collect }),
  ).toMatchObject({
    status: "partial",
    upstream: { status: "invalid" },
    platforms: [
      { inventoryStatus: "incomplete", packages: 12, comparison: null },
    ],
  });
});

const cve = "CVE-2025-1234";
const deferred = "CVE-2025-1235";
const missing = "CVE-2025-1236";
const ids = [deferred, cve, cve, missing];
const engineRead: TexReviewOptions["read"] = ({ architecture }) =>
  engineEvidence(platform(architecture), "1.22.0");
function engineEvidence(native: typeof amd, version: string) {
  const { architecture } = native;
  const { receipt, scan } = publication(native);
  const directory = texPlatform(architecture);
  const banner = architecture === "amd64" ? "LuaHBTeX, Version " + version : "";
  const database = [
    "name luatex." + directory,
    "revision 9",
    "binfiles arch=" + directory + " size=1",
    " bin/" + directory + "/luahbtex",
  ].join("\n");
  const inventory = encode(
    parseBaseTexInventory(
      receipt,
      [
        architecture,
        "luahbtex",
        banner,
        ...Array<string>(8).fill(""),
        database,
      ].join("\0"),
    ),
  );
  return Promise.resolve({
    receipt: encode({
      ...receipt,
      scan: { ...scan, texInventoryDigest: hash(inventory) },
    }),
    inventory,
  });
}

it("shares prioritized records and matches full native engines even without upstream revisions", async () => {
  const previous = {};
  const version = "1.22.0";
  const product = { vendor: "private vendor", product: "LuaHBTeX" };
  const exact = { version, status: "affected" as const };
  const collect = vi.fn<typeof collectCveRecords>().mockResolvedValue({
    status: "partial",
    records: {
      [deferred]: {
        id: deferred,
        source: "cvelistV5",
        status: "deferred",
        reason: "rate-limit",
        retryAfterMs: 3000,
      },
      [missing]: { id: missing, source: "cvelistV5", status: "missing" },
      [cve]: {
        id: cve,
        source: "cvelistV5",
        status: "ok",
        checkedAt: time,
        fetchedAt: time,
        revalidated: false,
        etag: null,
        lastModified: null,
        record: {
          dataType: "CVE_RECORD",
          dataVersion: "5.1",
          cveMetadata: { cveId: cve, state: "PUBLISHED", dateUpdated: time },
          containers: {
            cna: {
              affected: [
                { ...product, versions: [exact] },
                {
                  ...product,
                  versions: [exact, { version, status: "unaffected" }],
                },
                { ...product, versions: [{ version, status: "unknown" }] },
                ...Array.from({ length: 8 }, () => ({
                  ...product,
                  versions: [{ ...exact, version: "2.0" }],
                })),
                { ...product, product: "::warning::unmatched" },
              ],
            },
          },
        },
      },
    },
  });
  const result = await reviewPublishedTex([amd, arm, amd], {
    read: engineRead,
    collect: () => Promise.reject(new Error("upstream failed")),
    cves: { ids, previous, collect, discovery: "partial" },
  });
  expect(collect).toHaveBeenCalledExactlyOnceWith(ids, previous);
  expect(result).toMatchObject({
    upstream: { status: "unavailable" },
    cves: {
      discovery: "partial",
      status: "partial",
      counts: { ok: 1, missing: 1, deferred: 1 },
      retryAfterMs: 3000,
      samples: [
        { id: deferred, status: "deferred" },
        { id: cve, status: "ok" },
        { id: missing, status: "missing" },
      ],
    },
    platforms: [
      {
        manifestDigest: amd.manifestDigest,
        comparison: null,
        cves: {
          counts: {
            explicit: 2,
            ambiguous: 1,
            "product-only": 8,
            "unknown-version": 0,
          },
          unknownStatuses: 1,
          unresolved: 4,
          unmatched: 1,
          unmatchedSamples: [{ id: cve, productIndex: 11 }],
        },
      },
      {
        manifestDigest: arm.manifestDigest,
        comparison: null,
        cves: { counts: { "unknown-version": 11, explicit: 0 }, unmatched: 1 },
      },
    ],
  });
  if (!("platforms" in result)) throw new Error("Missing platforms");
  const row = result.platforms[0];
  if (!row || !("inventoryDigest" in row) || row.cves?.status !== "partial")
    throw new Error("Missing engine evidence");
  expect(row.cves.samples).toHaveLength(4);
  expect(row.cves.samples[0]).toEqual({
    binary: "luahbtex",
    id: cve,
    productIndex: 0,
    exactRows: [0],
    evidence: "explicit",
  });
  expect(JSON.stringify(result)).not.toMatch(
    /private vendor|::warning::|1\.22\.0/,
  );
  async function day(
    natives: (typeof amd)[],
    installed: string,
    prior?: unknown,
  ) {
    const texReview = await reviewPublishedTex(natives, {
      read: ({ manifestDigest }) =>
        engineEvidence(
          manifestDigest === amd.manifestDigest ? amd : replacement,
          installed,
        ),
      collect: () => Promise.resolve(snapshot),
      cves: { ids, collect, discovery: "partial" },
    });
    if (!("platforms" in texReview)) throw new Error("Missing platforms");
    expect(texReview.platforms.map((row) => row.manifestDigest)).toEqual(
      natives.map((row) => row.manifestDigest),
    );
    return decideDailyNotice(
      { groups: [], notScanned: [], texReview },
      { now: Date.parse(time), previous: prior },
    );
  }
  const first = await day([amd], "1.23.0");
  expect(first.state.investigations.length).toBeGreaterThan(0);
  const added = await day([amd, replacement], "1.23.0", first.state);
  expect(added.notify).toBe(false);
  const retired = await day([replacement], "1.23.0", added.state);
  expect(retired.notify).toBe(false);
  expect((await day([amd], "1.23.0", retired.state)).notify).toBe(false);
  expect(
    (await day([replacement], "1.24.0", retired.state)).changes.investigations,
  ).toBeGreaterThan(0);
});

it("separates discovery gaps, empty selection, unusable inventories and failed collection from upstream", async () => {
  const collect = vi.fn(() => Promise.reject(new Error("::error::private")));
  const options = { read, collect: () => Promise.resolve(snapshot) };
  expect(
    await reviewPublishedTex([amd], {
      ...options,
      cves: { ids: [], collect, discovery: "complete" },
    }),
  ).toMatchObject({
    cves: { status: "empty", discovery: "complete" },
  });
  expect(
    await reviewPublishedTex([amd], {
      ...options,
      read: () => Promise.resolve(null),
      cves: { ids, collect },
    }),
  ).toMatchObject({
    cves: { status: "not-requested", discovery: "missing" },
  });
  expect(collect).not.toHaveBeenCalled();
  const result = await reviewPublishedTex([amd, arm], {
    ...options,
    cves: { ids, collect },
  });
  expect(collect).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({
    upstream: { status: "ok" },
    cves: { status: "unavailable", discovery: "missing" },
    platforms: [
      { comparison: { counts: { newer: 12 } } },
      { comparison: { counts: { newer: 12 } } },
    ],
  });
  expect(JSON.stringify(result)).not.toContain("private");
});

it("matches prior engine evidence on both platforms while an update is pending and omits state from JSON", async () => {
  const now = Date.parse(time);
  const collect = vi
    .fn<typeof collectCveRecords>()
    .mockResolvedValueOnce({
      status: "ok",
      records: {
        [cve]: {
          id: cve,
          source: "cvelistV5",
          status: "ok",
          checkedAt: time,
          fetchedAt: time,
          revalidated: false,
          etag: null,
          lastModified: null,
          record: {
            dataType: "CVE_RECORD",
            dataVersion: "5.1",
            cveMetadata: {
              cveId: cve,
              state: "PUBLISHED",
              datePublished: time,
              dateUpdated: time,
            },
            containers: {
              cna: {
                affected: [
                  {
                    product: "LuaHBTeX",
                    vendor: "private",
                    versions: [{ version: "1.22.0", status: "unknown" }],
                  },
                ],
              },
            },
          },
        },
      },
    })
    .mockRejectedValueOnce(new Error("private"));
  const options = {
    read: engineRead,
    collect: () => Promise.resolve(snapshot),
  };
  const one = await reviewPublishedTex([amd, arm], {
    ...options,
    cves: {
      ids: [],
      now,
      collect,
      queue: { baseline: { ids: [cve], through: now }, target: now },
    },
  });
  if (!("queueState" in one) || !one.queueState)
    throw new Error("No queue state");
  expect(JSON.stringify(one)).not.toContain("private");
  expect(JSON.stringify(one.queueState)).toContain("private");
  const two = await reviewPublishedTex([amd, arm], {
    ...options,
    cves: {
      ids: [],
      now: now + 1,
      collect,
      queue: {
        prior: one.queueState,
        target: now + 1,
        deltas: [
          {
            from: now,
            through: now + 1,
            updated: [cve],
            added: [],
            rejected: [],
          },
        ],
      },
    },
  });
  expect(collect).toHaveBeenCalledTimes(2);
  expect(two).toMatchObject({
    cves: { queue: { status: "unavailable", pendingRefresh: 1 } },
    platforms: [
      { cves: { counts: { explicit: 1 } } },
      { cves: { counts: { "unknown-version": 1 } } },
    ],
  });
  expect(JSON.stringify(two)).not.toContain("private");
});

it("keeps same-revision statements separate from changes and ignores unsupported claims", async () => {
  const fix = {
    issue: "UPSTREAM-42",
    revision: "9",
    reference: "https://example.org/issues/42",
  };
  const rows = [
    { name: "latex0", revision: "9", fixes: [fix] },
    {
      name: "latex1",
      revision: "9",
      fixes: [{ ...fix, reference: "release notes" }],
    },
    {
      name: "latex2",
      revision: "9",
      fixes: [{ ...fix, issue: "x".repeat(65) }],
    },
    { name: "latex3", revision: "9", fixes: [fix] },
    { name: "latex3", revision: "10" },
  ];
  const result = await reviewPublishedTex([amd], {
    read,
    collect: () =>
      Promise.resolve({
        ...snapshot,
        upstream: {
          ...snapshot.upstream,
          amd64: { architecture: "amd64" as const, packages: rows },
        },
      }),
  });
  expect(result).toMatchObject({
    platforms: [
      {
        comparison: {
          counts: { same: 3, ambiguous: 1, missing: 8 },
          changes: [],
          fixEvidence: {
            counts: { explicit: 1, unconfirmed: 2, missing: 9 },
            statements: 1,
            samples: [{ name: "latex0", upstreamRevision: "9", ...fix }],
          },
        },
      },
    ],
  });
  expect(JSON.stringify(result)).not.toContain("release notes");
});

it("compares all explicit statements before sampling and keeps their details out of the summary", async () => {
  const now = Date.parse(time);
  const fixes = Array.from({ length: 5 }, (_, index) => ({
    issue: "UPSTREAM-" + String(index),
    reference: "https://example.org/issues/" + String(index),
    revision: "11",
  }));
  async function scan(statements: typeof fixes, natives = [amd]) {
    const rows = packages.map((pkg) => {
      if (pkg.name === "latex9") return { ...pkg, fixes: statements };
      if (pkg.name === "latex1") return { ...pkg, fixes: [] };
      if (pkg.name === "latex2") return { ...pkg, revision: "9", fixes };
      return pkg;
    });
    const texReview = await reviewPublishedTex(natives, {
      read: ({ manifestDigest }) =>
        Promise.resolve(
          evidence(
            manifestDigest === replacement.manifestDigest ? replacement : amd,
          ),
        ),
      collect: () =>
        Promise.resolve({
          ...snapshot,
          upstream: {
            ...snapshot.upstream,
            amd64: { architecture: "amd64" as const, packages: rows },
          },
        }),
    });
    return { groups: [], notScanned: [], texReview, scannedAt: time };
  }
  const first = await scan(fixes);
  expect(first.texReview).toMatchObject({
    platforms: [
      {
        comparison: {
          counts: { newer: 11, same: 1 },
          fixEvidence: {
            counts: { explicit: 1, unconfirmed: 2, missing: 9 },
            statements: 5,
            samples: fixes.slice(0, 4).map(({ issue, reference }) => ({
              name: "latex9",
              revision: "9",
              upstreamRevision: "11",
              issue,
              reference,
            })),
          },
        },
      },
    ],
  });
  expect(JSON.stringify(first)).not.toContain("UPSTREAM-4");
  const summary = formatDailySummary(first);
  expect(summary).toContain("Explicit 1. Unconfirmed 2. Missing 9.");
  expect(summary).not.toMatch(/latex9|UPSTREAM-|example\.org/);

  const previous = decideDailyNotice(first, { now }).state;
  const reordered = await scan([...fixes, ...fixes].reverse(), [
    replacement,
    amd,
  ]);
  expect(decideDailyNotice(reordered, { now, previous })).toMatchObject({
    notify: false,
    state: previous,
  });
  const absent = decideDailyNotice(await scan([]), { now }).state;
  expect(
    decideDailyNotice(first, { now, previous: absent }).changes.investigations,
  ).toBe(1);
  for (const change of [
    { issue: "UPSTREAM-5" },
    { reference: "https://example.org/correction" },
  ]) {
    const later = await scan(
      fixes.map((fix, i) => (i === 4 ? { ...fix, ...change } : fix)),
    );
    expect(JSON.stringify(later)).toEqual(JSON.stringify(first));
    expect(decideDailyNotice(later, { now, previous })).toMatchObject({
      notify: true,
      changes: { investigations: 1, findings: 0, coverage: 0 },
    });
  }
});

it("detects revision changes beyond the eight displayed packages", async () => {
  async function compare(revision: string, natives = [amd], missing = false) {
    const batch = {
      ...snapshot,
      upstream: {
        ...snapshot.upstream,
        amd64: {
          ...snapshot.upstream.amd64,
          packages: packages.map((pkg) =>
            pkg.name === "latex9" ? { ...pkg, revision } : pkg,
          ),
        },
      },
    };
    const texReview = await reviewPublishedTex(natives, {
      read: ({ architecture, manifestDigest }) =>
        manifestDigest === replacement.manifestDigest
          ? Promise.resolve(missing ? null : evidence(replacement))
          : Promise.resolve(evidence(platform(architecture))),
      collect: () => Promise.resolve(batch),
    });
    return { groups: [], notScanned: [], texReview };
  }
  const now = Date.parse(time);
  const first = await compare("11");
  const later = await compare("12");
  expect(JSON.stringify(later)).toEqual(JSON.stringify(first));
  const previous = decideDailyNotice(first, { now }).state;
  expect(previous.investigations).toHaveLength(12);
  const added = decideDailyNotice(await compare("11", [amd, replacement]), {
    now,
    previous,
  });
  expect(added.notify).toBe(false);
  const retired = decideDailyNotice(await compare("11", [replacement]), {
    now,
    previous: added.state,
  });
  expect(retired.notify).toBe(false);
  expect(
    decideDailyNotice(first, { now, previous: retired.state }).notify,
  ).toBe(false);
  expect(
    decideDailyNotice(await compare("11", [amd, arm]), { now, previous })
      .changes.investigations,
  ).toBe(12);
  expect(
    decideDailyNotice(await compare("11", [amd, replacement], true), {
      now,
      previous,
    }).changes.coverage,
  ).toBeGreaterThan(0);
  expect(decideDailyNotice(later, { now, previous })).toMatchObject({
    notify: true,
    changes: { investigations: 1, coverage: 0 },
  });
});
