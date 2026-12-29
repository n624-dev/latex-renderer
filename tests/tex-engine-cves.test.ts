import { expect, it } from "vitest";
import { reply } from "./fixtures/public-feed.js";
import {
  parseBaseTexInventory,
  texPlatform,
  type NativeReceipt,
} from "../deploy/ci/base-tex-inventory.mjs";
import { compareTexUpstream } from "../deploy/ci/tex-upstream.mjs";
import { collectCveRecords } from "../deploy/ci/cvelist-v5.mjs";
import { matchTexEngineCves } from "../deploy/ci/tex-engine-cves.mjs";

const id = "CVE-2024-1234";
const date = "2024-03-01T00:00:00.000Z";
const header = { dataType: "CVE_RECORD", dataVersion: "5.1" };
function collect(affected: unknown[]) {
  reply(200, {
    ...header,
    cveMetadata: {
      cveId: id,
      state: "PUBLISHED",
      datePublished: date,
      dateUpdated: date,
    },
    containers: { cna: { affected } },
  });
  return collectCveRecords([id]);
}
function product(product: string, version: string) {
  return {
    vendor: "Example",
    product,
    versions: [{ version, status: "affected" }],
  };
}

const pdf = "3.141592653-2.6-1.40.28";
const jp = "3.141592653-p4.1.2-u2.00-250202-2.6";
const probes = [
  "luahbtex",
  "LuaHBTeX, Version 1.22.0",
  "pdftex",
  "pdfTeX " + pdf,
  "xetex",
  "XeTeX 3.14-2.6-0.999997",
  "euptex",
  "e-upTeX " + jp,
  "euptex",
  "e-upTeX " + jp + " (utf8.uptex)",
];
const owners = {
  luatex: "luahbtex",
  pdftex: "pdftex",
  xetex: "xetex",
  uptex: "euptex",
};
function comparison(
  architecture: NativeReceipt["architecture"],
  fields = probes,
  packages: Record<string, string> = owners,
) {
  const receipt: NativeReceipt = {
    schema: 1,
    validated: true,
    architecture,
    imageId: "sha256:" + "a".repeat(64),
    manifest: {
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      size: 500,
      digest: "sha256:" + (architecture === "amd64" ? "b" : "c").repeat(64),
    },
  };
  const platform = texPlatform(architecture);
  const database = Object.entries(packages)
    .map(([name, binary]) =>
      [
        `name ${name}.${platform}`,
        "revision 9",
        `binfiles arch=${platform} size=1`,
        ` bin/${platform}/${binary}`,
      ].join("\n"),
    )
    .join("\n\n");
  const inventory = parseBaseTexInventory(
    receipt,
    [architecture, ...fields, database].join("\0"),
  );
  return compareTexUpstream(receipt, inventory, {
    architecture,
    packages: [{ name: "pdftex." + platform, revision: "10" }],
  });
}

for (const arch of ["amd64", "arm64"] as const) {
  it(`links five commands to four binaries and preserves CNA provenance on ${arch}`, async () => {
    const input = comparison(arch);
    const batch = await collect([
      product("luahbtex", "1.22.0"),
      product("pdfTeX", pdf),
      product("XeTeX", "3.14-2.6-0.999997"),
      product("euptex", jp),
    ]);
    const report = matchTexEngineCves(input, batch);
    expect(report).toMatchObject({
      architecture: arch,
      manifestDigest: input.manifestDigest,
      imageId: input.imageId,
      batch,
      unresolved: [],
      unmatched: [],
    });
    expect(report.binaries.flatMap((b) => b.aliases)).toEqual(input.engines);
    expect(report.binaries[3]?.aliases).toMatchObject([
      { command: "uplatex", owner: "uptex." + texPlatform(arch), version: jp },
      { command: "platex", version: jp },
    ]);
    expect(report.binaries.map((b) => b.findings)).toEqual(
      [0, 1, 2, 3].map((productIndex) => [
        { id, productIndex, evidence: "explicit", exactRows: [0] },
      ]),
    );
  });
}

it("keeps ranges, changes and defaults for review without comparing components or package revisions", async () => {
  const row = { version: pdf, versionType: "custom", status: "affected" };
  const range = {
    vendor: "Example",
    product: "pdftex",
    platforms: ["other"],
    packageName: "tex",
    defaultStatus: "affected",
    versions: [
      { ...row, lessThan: "*", changes: [{ at: "4", status: "unaffected" }] },
      { ...row, lessThanOrEqual: "5" },
      { ...row, changes: [{ at: "6", status: "unknown" }] },
    ],
  };
  const batch = await collect([
    range,
    product("pdfTeX", "1.40.28"),
    product("pdfTeX", "10"),
    { vendor: "Example", product: "pdfTeX", defaultStatus: "affected" },
    { ...range, versions: [row, { ...row, status: "unaffected" }] },
    product("pdfTeX tools", pdf),
    product("pdflatex", pdf),
    product("LuaTeX", "1.22.0"),
    { ...product("other", pdf), packageName: "pdftex" },
  ]);
  const report = matchTexEngineCves(comparison("amd64"), batch);
  expect(report.batch.records[id]).toHaveProperty(
    "record.containers.cna.affected.0",
    range,
  );
  expect(report.binaries[1]?.findings).toEqual([
    ...[0, 1, 2, 3].map((productIndex) => ({
      id,
      productIndex,
      evidence: "product-only",
      exactRows: [],
    })),
    { id, productIndex: 4, evidence: "ambiguous", exactRows: [0, 1] },
  ]);
  expect(report.unmatched).toEqual(
    [5, 6, 7, 8].map((productIndex) => ({ id, productIndex })),
  );
});

it("keeps missing, unknown and conflicting alias versions separate", async () => {
  const batch = await collect([product("e-upTeX", jp)]);
  function shared(first: string, last: string) {
    const fields = [...probes];
    fields[7] = first;
    fields[9] = last;
    return matchTexEngineCves(comparison("amd64", fields), batch).binaries[3];
  }
  expect(shared("", "unparsed")).toMatchObject({
    aliases: [{ versionStatus: "missing" }, { versionStatus: "unknown" }],
    findings: [{ evidence: "unknown-version" }],
  });
  expect(shared("e-upTeX " + jp, "")).toMatchObject({
    aliases: [{ version: jp }, { version: null }],
    findings: [{ evidence: "explicit" }],
  });
  expect(shared("e-upTeX " + jp, "e-upTeX 3.14")?.findings).toMatchObject([
    { evidence: "ambiguous", exactRows: [] },
  ]);
});

it("does not match by banner when ownership or resolution fails", async () => {
  const input = comparison("arm64", [...probes.slice(0, 8), "", ""], {
    luatex: "luahbtex",
    duplicate: "luahbtex",
    formats: "pdftex",
    uptex: "euptex",
  });
  const report = matchTexEngineCves(
    input,
    await collect([product("pdfTeX", pdf)]),
  );
  expect(report.unresolved.map((e) => e.mapping)).toEqual([
    "ambiguous-owner",
    "unmapped",
    "missing-owner",
    "missing-binary",
  ]);
  expect(report.unmatched).toEqual([{ id, productIndex: 0 }]);
});

it("uses the distinct legacy products and preserves explicit CNA statuses", async () => {
  const fields = [
    "luatex",
    "LuaTeX, Version 1.22.0",
    ...probes.slice(2, 8),
    "eptex",
    "e-pTeX 3.14",
  ];
  const input = comparison("arm64", fields, {
    ...owners,
    luatex: "luatex",
    ptex: "eptex",
  });
  const affected = [
    {
      vendor: "Example",
      product: "LuaTeX",
      versions: [{ version: "1.22.0", status: "unknown" }],
    },
    {
      vendor: "Example",
      product: "eptex",
      versions: [{ version: "3.14", status: "unaffected" }],
    },
  ];
  const report = matchTexEngineCves(input, await collect(affected));
  expect(report.binaries.flatMap((b) => b.findings)).toEqual(
    [0, 1].map((productIndex) => ({
      id,
      productIndex,
      evidence: "explicit",
      exactRows: [0],
    })),
  );
  expect(report.batch.records[id]).toMatchObject({
    record: { containers: { cna: { affected } } },
  });
});

it("retains incomplete and rejected records without generating leads", async () => {
  const rejected = "CVE-2024-1235";
  reply(404, null);
  reply(200, {
    ...header,
    cveMetadata: {
      cveId: rejected,
      state: "REJECTED",
      dateRejected: date,
      dateUpdated: date,
    },
  });
  reply(200, {});
  reply(429, null, { "retry-after": "60" });
  const batch = await collectCveRecords([
    id,
    rejected,
    "CVE-2024-1236",
    "bad",
    "CVE-2024-1237",
  ]);
  const report = matchTexEngineCves(comparison("amd64"), batch);
  expect(report.batch).toMatchObject({
    status: "partial",
    invalidCount: 1,
    records: {
      [id]: { status: "missing" },
      [rejected]: {
        status: "rejected",
        record: { cveMetadata: { dateRejected: date } },
      },
      "CVE-2024-1236": { status: "invalid" },
      "CVE-2024-1237": { status: "deferred" },
    },
  });
  expect(report.binaries.flatMap((b) => b.findings)).toEqual([]);
});
