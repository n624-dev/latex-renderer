import { expect, it } from "vitest";
import {
  parseBaseTexInventory,
  type NativeReceipt,
} from "../deploy/ci/base-tex-inventory.mjs";
import { compareTexUpstream } from "../deploy/ci/tex-upstream.mjs";

const native: NativeReceipt = {
  schema: 1,
  validated: true,
  architecture: "amd64",
  imageId: "sha256:" + "a".repeat(64),
  manifest: {
    mediaType: "application/vnd.oci.image.manifest.v1+json",
    size: 500,
    digest: "sha256:" + "b".repeat(64),
  },
};
const japanese = "e-upTeX 3.141592653-p4.1.2-u2.00-250202-2.6";
const probes = [
  "luahbtex",
  "LuaHBTeX, Version 1.22.0",
  "pdftex",
  "pdfTeX 3.141592653-2.6-1.40.28",
  "xetex",
  "XeTeX 3.141592653-2.6-0.999997",
  "euptex",
  japanese + " (utf8.uptex)",
  "euptex",
  japanese,
];
const database = [
  "name latex\nrevision 9",
  "name plain\nrevision unknown",
  ...[
    ["luatex", "luahbtex"],
    ["pdftex", "pdftex"],
    ["xetex", "xetex"],
    ["uptex", "euptex"],
    ["formats", "lualatex"],
  ].map(
    ([name, binary]) => `name ${name}.x86_64-linux
revision 9007199254740992
binfiles arch=x86_64-linux size=1
 bin/x86_64-linux/${binary}`,
  ),
].join("\n\n");
function inventory(fields = probes, db = database, receipt = native) {
  return parseBaseTexInventory(
    receipt,
    [receipt.architecture, ...fields, db].join("\0"),
  );
}

it("preserves native identity and five full versions with one shared binary package", () => {
  const receipt = { ...native, architecture: "arm64" as const };
  const data = inventory(
    probes,
    database.replaceAll("x86_64-linux", "aarch64-linux"),
    receipt,
  );
  const report = compareTexUpstream(receipt, data, null);
  expect(report).toMatchObject({
    architecture: "arm64",
    imageId: native.imageId,
    manifestDigest: native.manifest.digest,
    upstreamAvailable: false,
  });
  expect(
    report.engines.map((e) => [e.command, e.product, e.version, e.owner]),
  ).toEqual([
    ["lualatex", "LuaHBTeX", "1.22.0", "luatex.aarch64-linux"],
    ["pdflatex", "pdfTeX", "3.141592653-2.6-1.40.28", "pdftex.aarch64-linux"],
    ["xelatex", "XeTeX", "3.141592653-2.6-0.999997", "xetex.aarch64-linux"],
    [
      "uplatex",
      "e-upTeX",
      "3.141592653-p4.1.2-u2.00-250202-2.6",
      "uptex.aarch64-linux",
    ],
    [
      "platex",
      "e-upTeX",
      "3.141592653-p4.1.2-u2.00-250202-2.6",
      "uptex.aarch64-linux",
    ],
  ]);
  expect(
    report.packages?.filter((p) => p.name === "uptex.aarch64-linux"),
  ).toHaveLength(1);
  expect(() => compareTexUpstream(native, data, null)).toThrow();
  expect(() =>
    compareTexUpstream(receipt, data, { architecture: "amd64", packages: [] }),
  ).toThrow();
});

it("compares all packages exactly and keeps issue evidence scoped to the supplied revision", () => {
  const revision = "9007199254740993";
  const fix = {
    issue: "UPSTREAM-42",
    revision,
    reference: "https://example.org/issues/42",
  };
  const packages = [
    { name: "luatex.x86_64-linux", revision, fixes: [fix] },
    {
      name: "pdftex.x86_64-linux",
      revision,
      fixes: [
        { ...fix, revision: "1" },
        { ...fix, reference: " " },
        { ...fix, issue: "" },
      ],
    },
    { name: "xetex.x86_64-linux", revision: "9007199254740992" },
    { name: "uptex.x86_64-linux", revision: "99" },
    { name: "latex", revision: "10", fixes: [] },
    { name: "plain", revision: "1" },
    { name: "formats.aarch64-linux", revision, fixes: [fix] },
  ];
  const report = compareTexUpstream(native, inventory(), {
    architecture: "amd64",
    packages,
  });
  expect(
    report.packages?.map((p) => [p.name, p.comparison, p.fixEvidence, p.fixes]),
  ).toEqual([
    ["formats.x86_64-linux", "missing", "missing", []],
    ["latex", "newer", "unconfirmed", []],
    ["luatex.x86_64-linux", "newer", "explicit", [fix]],
    ["pdftex.x86_64-linux", "newer", "unconfirmed", []],
    ["plain", "unknown", "missing", []],
    ["uptex.x86_64-linux", "older", "missing", []],
    ["xetex.x86_64-linux", "same", "missing", []],
  ]);
});

it("does not choose a duplicate, coerce an invalid revision or match a similar name", () => {
  const row = {
    name: "latex",
    revision: "11",
    fixes: [{ issue: "example", revision: "11", reference: "bulletin 1" }],
  };
  const report = compareTexUpstream(native, inventory(), {
    architecture: "amd64",
    packages: [
      row,
      { ...row, revision: "12" },
      { name: "pdftex.x86_64-linux", revision: "10x" },
      { name: "luatex", revision: "123" },
    ],
  });
  expect(report.packages).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: "latex",
        comparison: "ambiguous",
        upstreamRevision: null,
        fixes: [],
      }),
      expect.objectContaining({
        name: "pdftex.x86_64-linux",
        comparison: "unknown",
      }),
      expect.objectContaining({
        name: "luatex.x86_64-linux",
        comparison: "missing",
      }),
    ]),
  );
});

it("separates unresolved targets, unknown banners, missing and competing owners and unmapped packages", () => {
  const fields = [
    "",
    "",
    "pdftex",
    "pdfTeX unknown",
    "xetex",
    "",
    ...probes.slice(6),
  ];
  const db =
    database
      .replace("name pdftex.", "name pdftex-extra.")
      .replace("/xetex", "/xelatex") +
    "\n\nname second\nrevision 1\nbinfiles arch=x86_64-linux size=1\n bin/x86_64-linux/euptex";
  const report = compareTexUpstream(native, inventory(fields, db), null);
  expect(
    report.engines.map((e) => [e.mapping, e.versionStatus, e.product]),
  ).toEqual([
    ["missing-binary", "missing", null],
    ["unmapped", "unknown", null],
    ["missing-owner", "missing", null],
    ["ambiguous-owner", "known", null],
    ["ambiguous-owner", "known", null],
  ]);
  expect(
    compareTexUpstream(native, inventory(probes, ""), null).packages,
  ).toBeNull();
});

it("distinguishes legacy targets and retains conflicting observations of the same target", () => {
  const fields = [
    "luatex",
    "LuaTeX, Version 1.10.0",
    ...probes.slice(2, 8),
    "eptex",
    "e-pTeX 3.14159265-p3.8.2-190908-2.6",
  ];
  const db =
    database.replace("/luahbtex", "/luatex") +
    "\n\nname ptex.x86_64-linux\nrevision 42\nbinfiles arch=x86_64-linux size=1\n bin/x86_64-linux/eptex";
  expect(
    compareTexUpstream(native, inventory(fields, db), null).engines.map(
      (e) => e.product,
    ),
  ).toEqual(["LuaTeX", "pdfTeX", "XeTeX", "e-upTeX", "e-pTeX"]);
  const conflicting = [
    ...probes.slice(0, -1),
    japanese.replace("u2.00", "u1.99"),
  ];
  const report = compareTexUpstream(native, inventory(conflicting), null);
  expect(report.engines.slice(3).map((e) => e.versionStatus)).toEqual([
    "ambiguous",
    "ambiguous",
  ]);
});

it("requires the exact command, target and native owner even for separate binary packages", () => {
  const db = database
    .replace("name luatex.", "name luahbtex.")
    .replace("name uptex.", "name euptex.")
    .replace("name xetex.x86_64-linux", "name xetex.aarch64-linux");
  const fields = [...probes];
  fields.splice(2, 2, "eptex", "e-pTeX 3.14159265-p3.8.2-190908-2.6");
  const record = inventory(
    fields,
    db.replace("name pdftex.", "name eptex.").replace("/pdftex", "/eptex"),
  );
  expect(
    compareTexUpstream(native, record, null).engines.map((e) => e.product),
  ).toEqual(["LuaHBTeX", null, null, "e-upTeX", "e-upTeX"]);
  const legacy = [
    ...probes.slice(0, 8),
    "eptex",
    "e-pTeX 3.14159265-p3.8.2-190908-2.6",
  ];
  const separate = inventory(
    legacy,
    db +
      "\n\nname eptex.x86_64-linux\nrevision 42\nbinfiles arch=x86_64-linux size=1\n bin/x86_64-linux/eptex",
  );
  expect(compareTexUpstream(native, separate, null).engines[4]?.product).toBe(
    "e-pTeX",
  );
});
