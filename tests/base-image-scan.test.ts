import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import {
  candidateSnapshot,
  formatStatus,
  isConsistentPair,
  packageIndexes,
  pinnedPair,
} from "../deploy/ci/debian-base-pair.mjs";
import {
  activeExceptions,
  checkInventory,
  checkScanReceipts,
  verifyRemediation,
  debianLayers,
  extractPackages,
  formatSummary,
  recordScan,
  requireCurrentDatabase,
  retainedPlatforms,
  scanPublished,
  summarizeReport,
} from "../deploy/ci/scan-base-vulnerabilities.mjs";
import type { NativeReceipt } from "../deploy/ci/base-tex-inventory.mjs";
import type {
  ImageConfig,
  Manifest,
} from "../deploy/scripts/ghcr-base-publication.mjs";

const digest = (id: number) => `sha256:${id.toString(16).padStart(64, "0")}`;
const imageType = "application/vnd.oci.image.manifest.v1+json";
const temporary: string[] = [];
const temporaryDirectory = () => {
  const path = mkdtempSync(join(tmpdir(), "base-scan-test-"));
  temporary.push(path);
  return path;
};
afterEach(() => {
  for (const path of temporary.splice(0))
    rmSync(path, { recursive: true, force: true });
});

const report = (Vulnerabilities?: unknown[], extra = {}) => ({
  Metadata: { OS: { Family: "debian", Name: "12.8" } },
  Results: [{ Class: "os-pkgs", Type: "debian", Vulnerabilities, ...extra }],
});
const vulnerability = (
  id: string,
  Severity: string,
  FixedVersion?: string,
) => ({
  VulnerabilityID: id,
  PkgName: "example",
  InstalledVersion: "1.0",
  FixedVersion,
  Severity,
  Status: FixedVersion ? "fixed" : "affected",
});

describe("Base vulnerability reports", () => {
  it("records findings without a fix and excluded findings", () => {
    const summary = summarizeReport(
      report(
        [
          vulnerability("CVE-2026-1", "CRITICAL", "1.1"),
          vulnerability("CVE-2026-2", "HIGH"),
        ],
        {
          ExperimentalModifiedFindings: [
            {
              Statement: "Not used",
              Finding: { VulnerabilityID: "CVE-2026-3", PkgName: "other" },
            },
          ],
        },
      ),
    );
    expect(summary.counts.CRITICAL).toEqual({ total: 1, fixable: 1 });
    expect(summary.counts.HIGH).toEqual({ total: 1, fixable: 0 });
    expect(summary.excluded).toEqual([
      { id: "CVE-2026-3", package: "other", statement: "Not used" },
    ]);
    const text = formatSummary({
      scannedAt: "now",
      databaseUpdatedAt: "today",
      groups: [{ images: ["latest (amd64)"], ...summary }],
      notScanned: [],
    });
    expect(text).not.toContain("not scanned");
    expect(text).toContain(
      "| HIGH | CVE-2026-2 | example | 1.0 | No fix (affected) |",
    );
    expect(text).toContain(
      "Only Debian packages are covered. TeX Live packages",
    );
  });

  it.each(["amd64", "arm64"])(
    "scans only Debian packages of a new %s image",
    (architecture) => {
      const root = temporaryDirectory();
      const calls = join(root, "calls");
      writeFileSync(join(root, "docker"), `#!/bin/sh\necho ${digest(1)}\n`, {
        mode: 0o755,
      });
      const answers = {
        image: report([vulnerability("CVE-2026-1", "HIGH", "1.1")]),
        version: { VulnerabilityDB: { UpdatedAt: new Date().toISOString() } },
      };
      for (const [name, answer] of Object.entries(answers))
        writeFileSync(join(root, `${name}.json`), JSON.stringify(answer));
      writeFileSync(
        join(root, "trivy"),
        `#!/bin/sh\nprintf '%s\\n' "$*" >> "${calls}"\ncat "${root}/$1.json"\n`,
        { mode: 0o755 },
      );
      const output = join(root, "report.json");
      const runScan = (
        mode = "image",
        image = "example:base",
        name = `2026-12-24 (${architecture})`,
      ) =>
        execFileSync(
          process.execPath,
          [
            "deploy/ci/scan-base-vulnerabilities.mjs",
            mode,
            output,
            image,
            name,
          ],
          {
            env: {
              ...process.env,
              PATH: `${root}:${process.env.PATH ?? ""}`,
              GITHUB_ACTIONS: "true",
              RUNNER_ENVIRONMENT: "github-hosted",
              RUNNER_TEMP: root,
              CI_ARCHITECTURE: architecture,
              GITHUB_OUTPUT: join(root, "outputs"),
              GITHUB_STEP_SUMMARY: join(root, "summary.md"),
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
      runScan();
      const scan = readFileSync(calls, "utf8");
      expect(scan).toContain("image --download-db-only");
      expect(scan).toMatch(
        /^image .*--pkg-types os .*--skip-db-update --image-src docker .*sha256:[a-f0-9]{64}$/m,
      );
      expect(readFileSync(join(root, "outputs"), "utf8")).toContain(
        "findings=true",
      );
      expect(JSON.parse(readFileSync(output, "utf8"))).toMatchObject({
        coverage: expect.stringMatching(/^Debian packages;/) as string,
        groups: [
          {
            images: [`2026-12-24 (${architecture})`],
            imageId: digest(1),
            architecture,
          },
        ],
        notScanned: [],
      });
      const receipt = join(root, architecture + ".json");
      const sbom = join(root, "base.cdx.json");
      writeFileSync(sbom, JSON.stringify({ bomFormat: "CycloneDX" }));
      writeFileSync(
        receipt,
        JSON.stringify({ architecture, imageId: digest(2) }),
      );
      expect(() => runScan("bind", root, sbom)).toThrow();
      writeFileSync(
        receipt,
        JSON.stringify({ architecture, imageId: digest(1) }),
      );
      runScan("bind", root, sbom);
      const hashOf = (path: string) =>
        "sha256:" +
        createHash("sha256").update(readFileSync(path)).digest("hex");
      expect(JSON.parse(readFileSync(receipt, "utf8"))).toMatchObject({
        scan: {
          imageId: digest(1),
          databaseUpdatedAt: answers.version.VulnerabilityDB.UpdatedAt,
          sbomDigest: hashOf(sbom),
          reportDigest: hashOf(output),
        },
      });
      runScan("runtime", digest(1));
      expect(readFileSync(output, "utf8")).toContain("Runtime " + digest(1));
      writeFileSync(join(root, "image.json"), "{}");
      expect(() => runScan()).toThrow();
      expect(JSON.parse(readFileSync(output, "utf8"))).toMatchObject({
        failure: "scan",
      });
      writeFileSync(join(root, "version.json"), "{}");
      expect(() => runScan()).toThrow();
      expect(JSON.parse(readFileSync(output, "utf8"))).toMatchObject({
        failure: "database-age",
      });
      writeFileSync(join(root, "trivy"), "#!/bin/sh\nexit 1\n");
      expect(() => runScan()).toThrow();
      expect(JSON.parse(readFileSync(output, "utf8"))).toMatchObject({
        failure: "database-download",
      });
    },
  );

  function nativeEvidence() {
    const root = temporaryDirectory();
    const report = join(root, "report.json");
    const sbom = join(root, "sbom.json");
    const summary = join(root, "summary.md");
    const calls = join(root, "calls");
    const receipt = (arch: string) => join(root, arch + ".json");
    const inventory = (arch: string) =>
      join(root, arch + ".tex-inventory.json");
    writeFileSync(sbom, JSON.stringify({ bomFormat: "CycloneDX" }));
    writeFileSync(
      join(root, "docker"),
      `#!/bin/sh
echo "$CI_ARCHITECTURE" >> "${calls}"
cat "${root}/probe"
`,
      { mode: 0o755 },
    );
    const run = (args: string[], arch = "amd64") =>
      execFileSync(
        process.execPath,
        ["deploy/ci/scan-base-vulnerabilities.mjs", ...args],
        {
          env: {
            ...process.env,
            PATH: `${root}:${process.env.PATH ?? ""}`,
            GITHUB_ACTIONS: "true",
            RUNNER_ENVIRONMENT: "github-hosted",
            CI_ARCHITECTURE: arch,
            GITHUB_OUTPUT: join(root, "outputs"),
            GITHUB_STEP_SUMMARY: summary,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
    const bind = (architecture: string, probe?: string) => {
      const amd = architecture === "amd64";
      const imageId = digest(amd ? 1 : 2);
      const now = new Date().toISOString();
      writeFileSync(
        receipt(architecture),
        JSON.stringify({
          schema: 1,
          validated: true,
          architecture,
          imageId,
          manifest: {
            mediaType: imageType,
            size: 123,
            digest: digest(amd ? 3 : 4),
          },
        }),
      );
      writeFileSync(
        report,
        JSON.stringify({
          groups: [{ architecture, imageId }],
          scannedAt: now,
          databaseUpdatedAt: now,
          notScanned: [],
        }),
      );
      if (probe !== undefined) writeFileSync(join(root, "probe"), probe);
      run(["bind", report, root, sbom, "--tex-inventory"], architecture);
      return JSON.parse(
        readFileSync(receipt(architecture), "utf8"),
      ) as NativeReceipt & {
        scan: { texInventoryDigest?: string };
      };
    };
    const check = () => {
      writeFileSync(summary, "");
      run(["check", root]);
      return readFileSync(summary, "utf8");
    };
    return { bind, check, receipt, inventory, calls, root, summary, sbom };
  }

  it("binds exact native inventory bytes once and reports partial and unavailable coverage on retries", () => {
    const f = nativeEvidence();
    const arm = f.bind("arm64"); // No probe file, so the container command fails.
    const amd = f.bind(
      "amd64",
      [
        "amd64",
        "",
        "",
        "pdftex",
        "pdfTeX 3.14",
        ...Array<string>(6).fill(""),
        "name pdftex.x86_64-linux\nrevision 123\nbinfiles arch=x86_64-linux size=1\n bin/x86_64-linux/pdftex",
      ].join("\0"),
    );
    for (const item of [arm, amd]) {
      const bytes = readFileSync(f.inventory(item.architecture));
      expect(item.scan.texInventoryDigest).toBe(
        "sha256:" + createHash("sha256").update(bytes).digest("hex"),
      );
      expect(JSON.parse(bytes.toString())).toMatchObject({
        architecture: item.architecture,
        imageId: item.imageId,
        manifestDigest: item.manifest.digest,
      });
      expect(
        readFileSync(f.receipt(item.architecture)).length,
      ).toBeLessThanOrEqual(16_384);
    }
    const summary = f.check();
    expect(summary).toContain(
      "amd64 TeX inventory incomplete (packages 1, unknown revisions 0, incomplete engines lualatex, xelatex, uplatex, platex)",
    );
    expect(summary).toContain("arm64 TeX inventory unavailable");
    expect(summary).toContain("TeX vulnerabilities were not assessed");
    delete arm.scan.texInventoryDigest;
    writeFileSync(f.receipt("arm64"), JSON.stringify(arm));
    writeFileSync(f.inventory("arm64"), "unbound");
    expect(f.check()).toContain(
      "arm64 TeX inventory unavailable (no bound inventory)",
    );
    expect(readFileSync(f.calls, "utf8")).toBe("arm64\namd64\n");
  });

  it("rejects missing, oversized, changed and cross-platform bound files even with a recomputed digest", async () => {
    const f = nativeEvidence();
    const amd = f.bind("amd64");
    const arm = f.bind("arm64");
    const path = f.inventory("amd64");
    const original = readFileSync(path);
    rmSync(path);
    await expect(checkInventory(f.root, amd)).rejects.toThrow();
    writeFileSync(path, Buffer.alloc(1024 ** 2 + 1));
    await expect(checkInventory(f.root, amd)).rejects.toThrow(
      /Invalid native TeX inventory file/,
    );
    writeFileSync(path, Buffer.concat([original, Buffer.from("\n")]));
    await expect(checkInventory(f.root, amd)).rejects.toThrow(
      /inventory digest/,
    );
    writeFileSync(path, readFileSync(f.inventory("arm64")));
    const swapped = { ...amd, scan: arm.scan };
    await expect(checkInventory(f.root, swapped)).rejects.toThrow(
      /native identity/,
    );
    writeFileSync(path, original);
    await expect(
      checkInventory(f.root, { ...amd, manifest: arm.manifest }),
    ).rejects.toThrow(/native identity/);
    writeFileSync(f.receipt("amd64"), JSON.stringify(arm));
    writeFileSync(f.receipt("arm64"), JSON.stringify(amd));
    expect(f.check).toThrow(/receipt architecture/);
  });

  it("keeps required evidence and ignores unbound files after optional binding fails", () => {
    const f = nativeEvidence();
    writeFileSync(f.inventory("amd64"), "untrusted existing file");
    const amd = f.bind("amd64");
    expect(amd.scan).not.toHaveProperty("texInventoryDigest");
    expect(readFileSync(f.summary, "utf8")).toContain(
      "amd64 TeX inventory unusable. Collection or binding failed",
    );
    f.bind("arm64");
    expect(f.check()).toContain(
      "amd64 TeX inventory unavailable (no bound inventory)",
    );
    writeFileSync(f.sbom, "{}");
    expect(() => f.bind("amd64")).toThrow(/Invalid Base SBOM/);
  });

  it("warns and continues with valid scans when optional evidence fails verification", () => {
    const f = nativeEvidence();
    const amd = f.bind("amd64");
    const arm = f.bind("arm64");
    const path = f.inventory("amd64");
    rmSync(path);
    expect(f.check()).toContain("amd64 TeX inventory unusable");
    writeFileSync(path, readFileSync(f.inventory("arm64")));
    const crossPlatform = {
      ...amd,
      scan: { ...amd.scan, texInventoryDigest: arm.scan.texInventoryDigest },
    };
    writeFileSync(f.receipt("amd64"), JSON.stringify(crossPlatform));
    expect(f.check()).toContain("amd64 TeX inventory unusable");
    const injected = "::error::" + "x".repeat(1024);
    writeFileSync(
      f.receipt("amd64"),
      JSON.stringify({
        ...amd,
        scan: { ...amd.scan, texInventoryDigest: injected },
      }),
    );
    const summary = f.check();
    expect(summary).not.toContain(injected);
    expect(summary).toContain("amd64 TeX inventory unusable");
    expect(summary).toContain("arm64 TeX inventory unavailable");
    expect(readFileSync(join(f.root, "outputs"), "utf8")).toMatch(/^database=/);
    for (const invalid of [
      { validated: false },
      { manifest: { ...amd.manifest, digest: "bad" } },
      { scan: { ...amd.scan, sbomDigest: "bad" } },
      { scan: { ...amd.scan, imageId: digest(99) } },
    ]) {
      writeFileSync(f.receipt("amd64"), JSON.stringify({ ...amd, ...invalid }));
      expect(f.check).toThrow();
    }
  });

  it("replaces an over-budget extraction with bounded unknown evidence", () => {
    const f = nativeEvidence();
    const packages = Array.from(
      { length: 12000 },
      (_, i) => `name pkg${i}${"a".repeat(70)}\nrevision 1`,
    ).join("\n\n");
    f.bind(
      "amd64",
      ["amd64", ...Array<string>(10).fill(""), packages].join("\0"),
    );
    const bytes = readFileSync(f.inventory("amd64"));
    expect(bytes.length).toBeLessThanOrEqual(1024 ** 2);
    expect(JSON.parse(bytes.toString())).toMatchObject({ packages: null });
  });

  it("requires current scan evidence for both native images on a delayed retry", () => {
    const now = Date.parse("2026-12-25T00:00:00Z");
    const oldest = "2026-12-22T00:00:00.000Z";
    const native = (architecture: string, updated: string) => ({
      architecture,
      imageId: digest(1),
      scan: {
        imageId: digest(1),
        databaseUpdatedAt: updated,
        scannedAt: "2026-12-24T11:00:00Z",
        sbomDigest: digest(2),
        reportDigest: digest(3),
      },
    });
    const arm = native("arm64", oldest);
    const amd = native("amd64", "2026-12-24T00:00:00Z");
    expect(checkScanReceipts([arm, amd], now - 1)).toBe(oldest);
    for (const receipts of [
      [arm, arm],
      [amd],
      [amd, { ...arm, imageId: digest(9) }],
    ])
      expect(() => checkScanReceipts(receipts, now - 1)).toThrow("receipt");
    expect(() => checkScanReceipts([arm, amd], now)).toThrow("out of date");
  });

  it("requires an explicit remediation to be absent even from suppressed findings", () => {
    const id = "CVE-2026-1234";
    const summary = summarizeReport(report([vulnerability(id, "LOW")]));
    expect(() => verifyRemediation(summary)).not.toThrow();
    expect(() => verifyRemediation(summary, "CVE-2026-5678")).not.toThrow();
    expect(() => verifyRemediation(summary, id)).toThrow("still reported");
    expect(() =>
      verifyRemediation(
        {
          ...summary,
          findings: [],
          excluded: [{ id, package: "p", statement: "review" }],
        },
        id,
      ),
    ).toThrow("still reported");
    expect(() => verifyRemediation(summary, " ")).toThrow("CVE");
  });

  it("separates an empty result from an image that was not scanned", () => {
    expect(summarizeReport(report()).findings).toEqual([]);
    for (const invalid of [
      {},
      { Results: [] },
      { Metadata: { OS: { Family: "debian" } }, Results: [] },
      {
        Metadata: { OS: { Family: "alpine" } },
        Results: [{ Class: "os-pkgs" }],
      },
    ])
      expect(() => summarizeReport(invalid)).toThrow("did not recognize");
  });

  it("rejects a missing or outdated database", () => {
    const now = Date.parse("2026-12-25T00:00:00Z");
    const version = (UpdatedAt?: string) => ({
      VulnerabilityDB: { UpdatedAt },
    });
    expect(requireCurrentDatabase(version("2026-12-24T00:00:00Z"), now)).toBe(
      "2026-12-24T00:00:00Z",
    );
    for (const value of [
      undefined,
      "2026-12-21T00:00:00Z",
      "2026-12-26T00:00:00Z",
      "invalid",
    ])
      expect(() => requireCurrentDatabase(version(value), now)).toThrow();
  });

  it("requires a reason and a review date within reach for every exception", () => {
    const { vulnerabilities } = parse(
      readFileSync("deploy/security/renderer-base.trivyignore.yaml", "utf8"),
    ) as {
      vulnerabilities: { id: string; statement: string; expired_at: string }[];
    };
    activeExceptions({ vulnerabilities });
    const review = {
      id: "CVE-2026-1234",
      statement: "Verified that the affected feature is absent",
      reviewed_at: "2026-01-01",
      expired_at: "2026-04-01",
    };
    const current = (entry: unknown, now = "2026-03-31") =>
      activeExceptions({ vulnerabilities: [entry] }, Date.parse(now));
    expect(current(review)).toHaveLength(1);
    expect(current(review, review.expired_at)).toEqual([]);
    for (const change of [
      { statement: " " },
      { reviewed_at: undefined },
      { expired_at: "2026-04-02" },
      { expired_at: "2026-02-30" },
    ])
      expect(() => current({ ...review, ...change })).toThrow("exception");
    for (const item of vulnerabilities) {
      expect(item.id).toMatch(/^(CVE|GHSA|DSA|TEMP)-/);
      expect(item.statement.trim().length).toBeGreaterThan(20);
      expect(item.expired_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

const history = [
  { created_by: "# debian.sh" },
  { created_by: 'CMD ["bash"]', empty_layer: true },
  { created_by: "RUN sh /tmp/install-debian-packages.sh" },
  { created_by: "COPY texlive.profile" },
];
// The layers of the Bases published up to 2026-09-27.
const inlineHistory = [
  { created_by: "# debian.sh --arch 'amd64' out/ 'bookworm' '@1785715200'" },
  {
    created_by:
      "RUN |7 DEBIAN_SNAPSHOT=20260812T235959Z /bin/sh -c set -eu;     apt-get -o Acquire::Retries=5 install -y --no-install-recommends       ca-certificates curl;     dpkg-query -W -f='${binary:Package}\\t${Version}\\n' | LC_ALL=C sort > /opt/renderer/debian-packages.txt;     rm -rf /var/lib/apt/lists/* # buildkit",
  },
  { created_by: "COPY texlive.profile /tmp/texlive.profile # buildkit" },
];
const layers = [10, 11, 12].map((id) => ({
  mediaType: "layer",
  digest: digest(id),
  size: 5,
}));
const native = (config: number): Manifest => ({
  schemaVersion: 2,
  mediaType: imageType,
  config: { digest: digest(config) },
  layers,
});
const image = (architecture: string): ImageConfig => ({
  os: "linux",
  architecture,
  config: {},
  history,
});

describe("published Base scan", () => {
  it("selects only the Debian layers", () => {
    expect(debianLayers(native(1), image("amd64"))).toEqual(layers.slice(0, 2));
    expect(() =>
      debianLayers(native(1), { ...image("amd64"), history: history.slice(1) }),
    ).toThrow("Cannot identify");
    expect(() =>
      debianLayers(native(1), {
        ...image("amd64"),
        history: [...history.slice(1), ...history.slice(0, 1)],
      }),
    ).toThrow("Cannot identify");
  });

  it("recognizes the inline package installation of older Bases", () => {
    const select = (steps: NonNullable<ImageConfig["history"]>) =>
      debianLayers(native(1), { ...image("amd64"), history: steps });
    expect(select(inlineHistory)).toEqual(layers.slice(0, 2));
    const [debian = {}, install = {}, profile = {}] = inlineHistory;
    for (const steps of [
      [install, debian, profile],
      [debian, profile, install],
      [{ created_by: "ADD other.tar /" }, install, profile],
      [debian, { created_by: "RUN apt-get update" }, profile],
      [debian, install, { created_by: "RUN true" }],
    ])
      expect(() => select(steps)).toThrow("Cannot identify");
  });

  it("scans the other images when some are not recognized", async () => {
    const root = temporaryDirectory();
    const source = join(root, "source");
    for (const [path, contents] of [
      ["etc/debian_version", "12.8\n"],
      ["usr/lib/os-release", "ID=debian\nVERSION_CODENAME=bookworm\n"],
      [
        "var/lib/dpkg/status",
        "Package: example\nStatus: install ok installed\nVersion: 1.0\n",
      ],
    ] as const) {
      mkdirSync(join(source, path, ".."), { recursive: true });
      writeFileSync(join(source, path), contents);
    }
    const archive = execFileSync("tar", ["-czf", "-", "-C", source, "."]);
    const packages = {
      mediaType: "layer",
      digest: `sha256:${createHash("sha256").update(archive).digest("hex")}`,
      size: archive.length,
    };
    const published: Record<string, [Manifest, ImageConfig]> = {
      "2026-09-13": [
        { ...native(21), layers: [packages, packages, packages] },
        { ...image("amd64"), history: inlineHistory },
      ],
      "2026-09-20": [native(22), { ...image("amd64"), history: [] }],
      "2026-09-27": [native(23), image("amd64")],
    };
    const tags = [...Object.keys(published), "2026-10-03"];
    const registry = {
      tags: () => Promise.resolve(tags),
      manifest: (tag: string) => {
        const content = published[tag]?.[0];
        return Promise.resolve(
          content
            ? {
                digest: digest(30 + tags.indexOf(tag)),
                manifest: content,
                bytes: "",
                size: 100,
              }
            : null,
        );
      },
      config: (reference: string) => {
        const found = Object.values(published).find(
          ([content]) => content.config?.digest === reference,
        );
        return found
          ? Promise.resolve(found[1])
          : Promise.reject(new Error("missing config"));
      },
      layer: (reference: string) =>
        Promise.resolve(
          new Blob([
            reference === packages.digest ? new Uint8Array(archive) : "wrong",
          ]).stream(),
        ),
    };
    const scan = vi.fn(() =>
      report([vulnerability("CVE-2026-1", "HIGH", "1.1")]),
    );
    const result = await scanPublished(root, registry, scan);
    expect(result).not.toHaveProperty("debianReview");
    expect(result).not.toHaveProperty("texReview");
    expect(result.groups[0]?.platforms?.[0]).not.toHaveProperty("configDigest");
    expect(scan).toHaveBeenCalledTimes(1);
    expect(result.groups.map(({ images }) => images)).toEqual([
      ["2026-09-13 (amd64)"],
    ]);
    expect(
      Object.fromEntries(
        result.notScanned.map(({ tags: [tag = ""], reason }) => [tag, reason]),
      ),
    ).toEqual({
      "2026-09-20": "Cannot identify the Debian layers of the published Base",
      "2026-09-27": "Published Debian layer does not match its digest",
      "2026-10-03": "Published tag 2026-10-03 disappeared during the scan",
    });

    const output = join(root, "report.json");
    const summary = join(root, "summary.md");
    await expect(
      recordScan(result, { databaseUpdatedAt: "today", output, summary }),
    ).rejects.toThrow("3 published images were not scanned");
    expect(JSON.parse(readFileSync(output, "utf8"))).toMatchObject({
      groups: [{ images: ["2026-09-13 (amd64)"] }],
      notScanned: result.notScanned,
    });
    const text = readFileSync(summary, "utf8");
    expect(text).toContain("CVE-2026-1");
    expect(text).toContain(
      `| 2026-09-20 (amd64)<br>${digest(31)} | Cannot identify`,
    );

    // A scanner failure also leaves its images in the list.
    const failed = await scanPublished(
      temporaryDirectory(),
      registry,
      () => ({}),
    );
    expect(failed.groups).toEqual([]);
    expect(failed.notScanned).toHaveLength(4);

    // The extra manifest shares the root. Losing the tracker must not
    // suppress Trivy findings or change the required coverage failure.
    published.latest = [
      { ...native(21), layers: [packages, packages, packages] },
      image("amd64"),
    ];
    tags.push("latest");
    const collect = vi.fn(() =>
      Promise.reject(new Error("::error::external message")),
    );
    scan.mockClear();
    const reviewed = await scanPublished(temporaryDirectory(), registry, scan, {
      debianReview: true,
      collect,
    });
    expect(scan).toHaveBeenCalledTimes(1);
    expect(collect).toHaveBeenCalledTimes(1);
    expect(reviewed.groups[0]?.findings).toEqual(result.groups[0]?.findings);
    expect(reviewed.notScanned).toEqual(result.notScanned);
    expect(reviewed.debianReview).toMatchObject({
      status: "partial",
      tracker: { status: "missing", reason: "collection" },
      packageSets: [
        {
          packages: result.groups[0]?.packages,
          installed: [{ binary: "example", coverage: "missing" }],
          platforms: [
            { manifestDigest: digest(30) },
            { manifestDigest: digest(34) },
          ],
        },
      ],
    });
    await expect(
      recordScan(reviewed, { databaseUpdatedAt: "today", output, summary }),
    ).rejects.toThrow("3 published images");
    expect(JSON.parse(readFileSync(output, "utf8"))).toHaveProperty(
      "debianReview",
      reviewed.debianReview,
    );
    for (const path of [output, summary])
      expect(readFileSync(path, "utf8")).not.toContain("external message");

    const onlyLatest = { ...registry, tags: () => Promise.resolve(["latest"]) };
    const read = vi.fn(() =>
      Promise.reject(new Error("::error::reader failed")),
    );
    const incomplete = await scanPublished(
      temporaryDirectory(),
      onlyLatest,
      () => report([]),
      { debianReview: true, collect, texReview: { read } },
    );
    expect(read).toHaveBeenCalledExactlyOnceWith({
      architecture: "amd64",
      manifestDigest: digest(34),
    });
    expect(incomplete.texReview).toMatchObject({
      status: "partial",
      platforms: [{ imageId: digest(21), inventoryStatus: "unavailable" }],
    });
    expect(incomplete.debianReview?.status).toBe("partial");
    await expect(
      recordScan(incomplete, { databaseUpdatedAt: "today", output, summary }),
    ).resolves.toBeUndefined();
    expect(JSON.parse(readFileSync(output, "utf8"))).toHaveProperty(
      "texReview",
      incomplete.texReview,
    );
    for (const path of [output, summary])
      expect(readFileSync(path, "utf8")).not.toContain("reader failed");

    const scannerFailure = await scanPublished(
      temporaryDirectory(),
      onlyLatest,
      () => ({}),
      { debianReview: true, collect },
    );
    expect(scannerFailure.groups).toEqual([]);
    expect(scannerFailure.notScanned).toHaveLength(1);
    expect(scannerFailure.debianReview).toMatchObject({
      packageSets: [{ inventoryStatus: "ok" }],
    });
  });

  it("visits every retained digest and architecture once", async () => {
    const index: Manifest = {
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.index.v1+json",
      manifests: (["amd64", "arm64"] as const).map(
        (architecture, position) => ({
          mediaType: imageType,
          digest: digest(position + 2),
          size: 100,
          platform: { os: "linux", architecture },
        }),
      ),
    };
    const documents: Record<string, [string, Manifest]> = {
      latest: [digest(1), index],
      "2026-12-24-r2": [digest(1), index],
      "monthly-2026-05": [digest(9), native(21)],
      [digest(2)]: [digest(2), native(21)],
      [digest(3)]: [digest(3), native(22)],
    };
    const manifest = vi.fn((reference: string) => {
      const [found, content] = documents[reference] ?? [];
      return Promise.resolve(
        found && content
          ? { digest: found, manifest: content, bytes: "", size: 100 }
          : null,
      );
    });
    const registry = {
      tags: () =>
        Promise.resolve([
          "latest",
          "2026-12-24-r2",
          "monthly-2026-05",
          "runtime-v1-old",
        ]),
      manifest,
      config: (reference: string) =>
        Promise.resolve(image(reference === digest(22) ? "arm64" : "amd64")),
    };
    expect(
      (await retainedPlatforms(registry)).platforms.map(
        ({ digest: id, tags, architecture }) => [id, tags, architecture],
      ),
    ).toEqual([
      [digest(1), ["latest", "2026-12-24-r2"], "amd64"],
      [digest(1), ["latest", "2026-12-24-r2"], "arm64"],
      [digest(9), ["monthly-2026-05"], "amd64"],
    ]);
    await expect(
      retainedPlatforms({
        ...registry,
        tags: () => Promise.resolve(["other"]),
      }),
    ).rejects.toThrow("No published Base");
    const { platforms, notScanned } = await retainedPlatforms({
      ...registry,
      tags: () => Promise.resolve(["2026-12-23", "latest"]),
    });
    expect(platforms).toHaveLength(2);
    expect(platforms[0]).not.toHaveProperty("configDigest");
    const retained = await retainedPlatforms(registry, { includeConfig: true });
    expect(
      retained.platforms.map((p) => [p.manifestDigest, p.configDigest]),
    ).toEqual([
      [digest(2), digest(21)],
      [digest(3), digest(22)],
      [digest(9), digest(21)],
    ]);
    expect(notScanned).toEqual([
      {
        tags: ["2026-12-23"],
        reason: expect.stringContaining("disappeared") as string,
      },
    ]);
  });

  it("extracts only verified package metadata", async () => {
    const root = temporaryDirectory();
    const source = join(root, "source");
    for (const path of ["etc", "usr/lib", "var/lib/dpkg"])
      mkdirSync(join(source, path), { recursive: true });
    writeFileSync(join(source, "etc/debian_version"), "12.8\n");
    writeFileSync(join(source, "etc/passwd"), "unrelated");
    writeFileSync(join(source, "usr/lib/os-release"), "ID=debian\n");
    const status = join(source, "var/lib/dpkg/status");
    const archive = (contents: string) => {
      writeFileSync(status, contents);
      return execFileSync("tar", [
        "-czf",
        "-",
        "-C",
        source,
        "etc",
        "usr",
        "var",
      ]);
    };
    const bodies = [archive("Package: old\n"), archive("Package: new\n")];
    const hashOf = (bytes: Uint8Array) =>
      `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const descriptors = bodies.map((bytes) => ({
      mediaType: "layer",
      digest: hashOf(bytes),
      size: bytes.length,
    }));
    const registry = {
      layer: (reference: string) => {
        const body = bodies.find((bytes) => hashOf(bytes) === reference);
        if (!body) throw new Error("missing layer");
        return Promise.resolve(new Blob([new Uint8Array(body)]).stream());
      },
    };
    const target = join(root, "target");
    const key = await extractPackages(registry, descriptors, target, root);
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(readFileSync(join(target, "var/lib/dpkg/status"), "utf8")).toBe(
      "Package: new\n",
    );
    expect(() => readFileSync(join(target, "etc/passwd"))).toThrow();

    const first = descriptors[0];
    if (!first) throw new Error("Missing layer");
    for (const [name, changed] of Object.entries({
      long: { ...first, size: first.size - 1 },
      short: { ...first, size: first.size + 1 },
    }))
      await expect(
        extractPackages(
          registry,
          [changed],
          join(root, name),
          mkdtempSync(join(root, "work-")),
        ),
      ).rejects.toThrow("Published Debian layer");
    await expect(
      extractPackages(
        { layer: () => registry.layer(descriptors[1]?.digest ?? "") },
        [{ ...first, size: descriptors[1]?.size ?? 0 }],
        join(root, "other"),
        mkdtempSync(join(root, "work-")),
      ),
    ).rejects.toThrow("does not match its digest");
  });
});

describe("Debian pins", () => {
  const sources = ["renderer/Dockerfile.base", "renderer/Dockerfile"].map(
    (path) => readFileSync(path, "utf8"),
  );
  it("requires one image and one APT snapshot in both Dockerfiles", () => {
    expect(pinnedPair(sources).image).toMatch(/^sha256:/);
    const changed = sources[1]?.replace(/@sha256:\w+/, `@${digest(1)}`) ?? "";
    expect(() => pinnedPair([sources[0] ?? "", changed])).toThrow(
      "same Debian",
    );
  });

  it("detects an image that is newer than the APT snapshot", () => {
    expect(isConsistentPair(["2026-11-01T00:00:00Z"], "20261101T235959Z")).toBe(
      true,
    );
    expect(
      isConsistentPair(
        ["2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z"],
        "20261101T235959Z",
      ),
    ).toBe(false);
    expect(() => isConsistentPair([], "20261101T235959Z")).toThrow();
    expect(() => isConsistentPair(["2026-11-01"], "2026")).toThrow();
  });

  it("proposes both pins only for a real change", () => {
    const pinned = { image: digest(1), snapshot: "20261101T235959Z" };
    const snapshot = candidateSnapshot(new Date("2026-12-25T02:00:00Z"));
    expect(snapshot).toBe("20261224T235959Z");
    const status = {
      pinned,
      snapshot,
      image: pinned.image,
      consistent: true,
      packagesChanged: false,
    };
    expect(formatStatus(status)).toContain("are current");
    expect(formatStatus({ ...status, packagesChanged: true })).toContain(
      `| APT snapshot | ${pinned.snapshot} | ${snapshot} |`,
    );
    expect(formatStatus({ ...status, consistent: false })).toContain(
      "newer than APT snapshot",
    );
  });

  it("compares the package indexes of both architectures", () => {
    const line = (architecture: string, value: string) =>
      ` ${value.repeat(64)}  1234 main/binary-${architecture}/Packages.xz`;
    const release = [line("arm64", "b"), line("amd64", "a"), line("i386", "c")];
    expect(packageIndexes(release.join("\n"))).toBe(
      `amd64 ${"a".repeat(64)}\narm64 ${"b".repeat(64)}`,
    );
    expect(() => packageIndexes(line("amd64", "a"))).toThrow();
  });
});

describe("scan workflow", () => {
  it("uses the same reviewed Trivy release as the other workflows", () => {
    const installer = readFileSync("deploy/ci/install-trivy.sh", "utf8");
    const workflow = readFileSync(
      ".github/workflows/renderer-image.yml",
      "utf8",
    );
    const checksums = (text: string) =>
      [...text.matchAll(/checksum=([a-f0-9]{64})/g)].map((match) => match[1]);
    expect(checksums(installer)).toHaveLength(2);
    expect(checksums(installer)).toEqual(checksums(workflow));
    expect(workflow).toContain(
      `TRIVY_VERSION: "${/^version=(.+)$/m.exec(installer)?.[1] ?? "missing"}"`,
    );
    expect(installer).toContain("sha256sum --strict --check -");
  });

  it("isolates the single review issue from both read-only scans and registry writes", () => {
    const notice = readFileSync(
      ".github/workflows/renderer-image-notice.yml",
      "utf8",
    );
    // All three producers can finish while the first issue write is in flight.
    expect(parse(notice)).toHaveProperty("concurrency", {
      group: "renderer-image-notice",
      "cancel-in-progress": false,
      queue: "max",
    });
    expect(notice).toContain(
      '-X POST "$repo/issues/$number/comments" -f body="$line"',
    );
    expect(notice).not.toMatch(/-X PATCH .*body=/);
    expect(notice).toContain("head_repository.full_name == github.repository");
    expect(notice).toContain("head_branch == 'main'");
    expect(notice).toContain("state=all&creator=");
    expect(notice).toContain("issues: write");
    expect(notice).toContain("-f state=open");
    expect(notice).not.toMatch(
      /uses:|pull_request_target|download-artifact|contents: write|packages: write/,
    );
    for (const workflow of ["daily", "scan"]) {
      const text = readFileSync(
        `.github/workflows/renderer-image-${workflow}.yml`,
        "utf8",
      );
      expect(text).toContain("- name: Review Base findings");
      expect(text).not.toContain("issues: write");
    }
  });

  it("runs daily with read access only", () => {
    const workflow = parse(
      readFileSync(".github/workflows/renderer-image-scan.yml", "utf8"),
    ) as {
      on: { schedule: unknown[] };
      permissions: unknown;
      jobs: Record<
        string,
        { permissions?: unknown; steps: { uses?: string; if?: string }[] }
      >;
    };
    // The report must survive the failure for an image that was not scanned.
    expect(
      workflow.jobs.published?.steps.find((step) =>
        step.uses?.startsWith("actions/upload-artifact@"),
      )?.if,
    ).toBe("${{ !cancelled() }}");
    expect(workflow.on.schedule).toHaveLength(1);
    expect(workflow.permissions).toEqual({ contents: "read" });
    for (const job of Object.values(workflow.jobs))
      expect(job.permissions).toBeUndefined();
  });
});
