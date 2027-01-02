import { bodies, reply, request } from "./fixtures/public-feed.js";
import * as libraryPolicy from "../deploy/ci/debian-library-review.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { TexIndexPins } from "../deploy/ci/pinned-tex-index.mjs";
import { afterEach, expect, it, vi } from "vitest";
import {
  parseBaseTexInventory,
  type NativeReceipt,
} from "../deploy/ci/base-tex-inventory.mjs";
import {
  recordScan,
  scanPublished,
  scanPublishedCommand,
  scanOutputs,
} from "../deploy/ci/scan-base-vulnerabilities.mjs";
import { noticeCheckpoint } from "../deploy/ci/notice-checkpoint.mjs";
import type { collectCisaKev } from "../deploy/ci/cisa-kev.mjs";
import type { collectDebianTracker } from "../deploy/ci/debian-tracker.mjs";
import { collectCveDeltaLog } from "../deploy/ci/cve-delta-log.mjs";
import {
  collectCveRecords,
  cveRequestLimit,
} from "../deploy/ci/cvelist-v5.mjs";
import type { Key } from "../deploy/ci/daily-tex-review.mjs";
import { noticeKey } from "../deploy/ci/daily-notice.mjs";
import {
  maxBundleBytes,
  produceTexBundle,
} from "../deploy/ci/tex-inventory-bundle.mjs";

const hash = (data: string | Buffer) =>
  "sha256:" + createHash("sha256").update(data).digest("hex");
const time = "2026-03-01T00:00:00.000Z";
const imageType = "application/vnd.oci.image.manifest.v1+json";
const platforms = (["amd64", "arm64"] as const).map((architecture) => ({
  mediaType: imageType,
  size: 100,
  digest: hash(architecture),
  platform: { os: "linux", architecture },
}));
const roots: string[] = [];
afterEach(() => {
  for (const path of roots.splice(0))
    rmSync(path, { recursive: true, force: true });
});
function fixture({
  status = "Package: example\nStatus: install ok installed\nVersion: 1",
  shared = false,
  amdConfig = hash(hash("amd64")),
} = {}) {
  const work = mkdtempSync(join(tmpdir(), "daily-published-"));
  roots.push(work);
  const source = join(work, "source");
  for (const [path, value] of Object.entries({
    "etc/debian_version": "12",
    "usr/lib/os-release": "ID=debian\nVERSION_CODENAME=bookworm",
    "var/lib/dpkg/status": status,
  })) {
    mkdirSync(join(source, path, ".."), { recursive: true });
    writeFileSync(join(source, path), value);
  }
  const bytes = execFileSync("tar", ["-czf", "-", "-C", source, "."]);
  const layer = { mediaType: "layer", digest: hash(bytes), size: bytes.length };
  const registry = {
    tags: () => Promise.resolve(["latest", "2026-03-01"]),
    manifest: (ref: string) => {
      const child = platforms.find((p) => p.digest === ref);
      const manifest = child
        ? {
            schemaVersion: 2,
            mediaType: imageType,
            config: { digest: ref === hash("amd64") ? amdConfig : hash(ref) },
            layers: [layer, layer],
          }
        : {
            schemaVersion: 2,
            mediaType: "application/vnd.oci.image.index.v1+json",
            manifests: platforms,
          };
      return Promise.resolve({
        digest: child?.digest ?? hash(shared ? ref : "index"),
        manifest,
        bytes: "",
        size: 100,
      });
    },
    config: (ref: string) =>
      Promise.resolve({
        os: "linux",
        architecture: ref === amdConfig ? "amd64" : "arm64",
        config: {},
        history: [
          { created_by: "debian" },
          { created_by: "RUN install-debian-packages.sh" },
        ],
      }),
    layer: () => Promise.resolve(new Blob([new Uint8Array(bytes)]).stream()),
  };
  return {
    work,
    registry,
    output: join(work, "scan.json"),
    summary: join(work, "summary.md"),
  };
}
const read = ({ architecture, manifestDigest }: Key, runId = "123") => {
  const receipt: NativeReceipt = {
    schema: 1,
    validated: true,
    architecture,
    imageId: hash(manifestDigest),
    manifest: { digest: manifestDigest, mediaType: imageType, size: 100 },
  };
  const inventory = Buffer.from(
    JSON.stringify(parseBaseTexInventory(receipt, null)) + "\n",
  );
  const scan = {
    imageId: receipt.imageId,
    scannedAt: time,
    databaseUpdatedAt: time,
    sbomDigest: hash("sbom"),
    reportDigest: hash("report"),
    texInventoryDigest: hash(inventory),
  };
  return Promise.resolve({
    receipt: Buffer.from(
      JSON.stringify({
        ...receipt,
        scan,
        date: "2026-03-01",
        canonical: "https://texlive.info/tlnet-archive/2026/03/01/tlnet",
        installer: "a".repeat(128),
        commit: "b".repeat(40),
        runId,
        attempt: "1",
      }) + "\n",
    ),
    inventory,
  });
};
async function bundle(
  work: string,
  architecture: Key["architecture"],
  runId = "123",
) {
  const manifestDigest = hash(architecture);
  const files = await read({ architecture, manifestDigest }, runId);
  writeFileSync(join(work, architecture + ".json"), files.receipt);
  writeFileSync(
    join(work, architecture + ".tex-inventory.json"),
    files.inventory,
  );
  const result = await produceTexBundle(work, {
    architecture,
    manifestDigest,
    configDigest: hash(manifestDigest),
  });
  if (result.status !== "ok") throw new Error("Missing fixture bundle");
  return result;
}
const discovered = "CVE-2026-9001";
const tracked = "CVE-2026-9002";
const critical = "CVE-2026-9003";
const active = {
  id: "CVE-2026-9004",
  statement: "The reviewed feature is absent from this build.",
  reviewed_at: "2026-02-01",
  expired_at: "2026-04-01",
};
const exceptions = {
  vulnerabilities: [
    active,
    { ...active, id: tracked, expired_at: "2026-03-01" },
  ],
};
const finding = (id: string, severity = "LOW") => ({
  VulnerabilityID: id,
  PkgName: "example",
  InstalledVersion: "1",
  Severity: severity,
});
const report = (findings: ReturnType<typeof finding>[]) => ({
  Metadata: { OS: { Family: "debian" } },
  Results: [
    {
      Class: "os-pkgs",
      Vulnerabilities: findings,
      ExperimentalModifiedFindings: [
        { Statement: active.statement, Finding: finding(active.id) },
      ],
    },
  ],
});

function announcements(name = "posting", updated = time) {
  return {
    source: "ctan",
    checkedAt: time,
    status: "ok",
    coverage: "incomplete",
    leads: [
      {
        id: name + "@prptp",
        updated,
        reference: "https://ctan.org/ctan-ann/id/" + name + "%40prptp",
      },
    ],
  };
}
const collectAnnouncements = () => Promise.resolve(announcements());

function dailyFeeds() {
  const ctan = vi.fn<() => Promise<unknown>>(collectAnnouncements);
  const tracker = vi.fn<typeof collectDebianTracker>().mockResolvedValue({
    source: "debian-tracker",
    status: "ok",
    checkedAt: time,
    fetchedAt: time,
    revalidated: false,
    etag: null,
    lastModified: null,
    groups: [
      {
        sourcePackage: "example",
        release: "bookworm",
        coverage: "ok",
        count: 1,
        issues: [{ id: tracked, status: "open", fixed_version: null }],
      },
    ],
  });
  const kev = vi.fn<typeof collectCisaKev>().mockResolvedValue({
    source: "cisa-kev",
    status: "ok",
    checkedAt: time,
    dateReleased: time,
    etag: null,
    revalidated: false,
    count: 2,
    vulnerabilities: [tracked, discovered].map((cveID) => ({
      cveID,
      dateAdded: "2026-02-01",
      dueDate: "2026-03-01",
    })),
  });
  const records = vi.fn<typeof collectCveRecords>().mockResolvedValue({
    status: "partial",
    records: {
      [tracked]: {
        source: "cvelistV5",
        status: "deferred",
        id: tracked,
        reason: "budget",
      },
    },
  });
  const upstream = vi.fn(() => Promise.reject(new Error("::warning::private")));
  return { tracker, kev, records, upstream, ctan };
}

it("shares feeds across retained images and selects public IDs before both report and collector limits", async () => {
  const { work, registry, output, summary } = fixture();
  const scan = vi.fn(() =>
    report([
      ...Array.from({ length: 1000 }, (_, i) =>
        finding("CVE-2025-" + String(1000 + i)),
      ),
      finding(critical, "CRITICAL"),
      finding("TEMP-local"),
    ]),
  );
  const { tracker, kev, records, upstream, ctan } = dailyFeeds();
  const reader = vi.fn(read);
  const result = await scanPublished(work, registry, scan, {
    collect: tracker,
    dailyReview: { ctan, collect: kev, exceptions, now: Date.parse(time) },
    texReview: {
      read: reader,
      collect: upstream,
      cves: {
        ids: [discovered, discovered, "private"],
        discovery: "partial",
        collect: records,
      },
    },
  });
  for (const call of [scan, tracker, kev, upstream, records, ctan])
    expect(call).toHaveBeenCalledTimes(1);
  expect(reader).toHaveBeenCalledTimes(2);
  const selected = records.mock.calls[0]?.[0];
  expect(selected).toHaveLength(1000);
  expect(selected?.slice(0, 3)).toEqual([discovered, tracked, critical]);
  expect(selected).toContain("CVE-2025-1900");
  expect(selected).not.toContain(active.id);
  expect(result.cveSelection).toEqual({
    invalid: 1,
    selected: 1000,
    deferred: 3,
  });
  expect(result.priorityReview).toMatchObject({
    omitted: 503,
    policy: [
      { ...active, status: "active" },
      { id: tracked, status: "expired" },
    ],
    exclusions: [{ id: active.id, reviews: [0] }],
  });
  expect(result.texReview).toMatchObject({
    upstream: { status: "unavailable" },
    cves: { discovery: "partial", counts: { deferred: 1 } },
  });
  expect(result.groups[0]?.findings).toHaveLength(1002);
  expect(result.notice).toMatchObject({
    notify: true,
    dueSoon: 0,
    changes: { findings: 1002, exceptions: 1 },
  });
  expect(result.noticeState?.findings).toHaveLength(1002);
  expect(JSON.stringify(result)).not.toContain("noticeKeys");
  await recordScan(result, { output, summary, databaseUpdatedAt: time });
  const saved: unknown = JSON.parse(readFileSync(output, "utf8"));
  expect(saved).toHaveProperty("ctanReview", {
    status: "ok",
    coverage: "incomplete",
    leads: announcements().leads,
  });
  expect(saved).toHaveProperty("notice", result.notice);
  expect(saved).not.toHaveProperty("noticeState");
  expect(saved).toHaveProperty(
    "coverage",
    expect.stringContaining("Optional evidence"),
  );
  const overview = readFileSync(summary, "utf8");
  expect(overview).toContain("Trivy findings 1002. Fixable 0. Unresolved 1002");
  expect(overview).toContain("Debian investigation-only leads 1");
  expect(overview).toContain("due within seven days 0. Expired 1");
  expect(overview).toContain("CVE discovery partial. Deferred 4");
  expect(overview).toContain("CTAN announcements ok. Investigation leads 1.");
  expect(overview).not.toMatch(/prptp|ctan.org/);
  expect(overview).not.toContain(critical);
  expect(overview).not.toContain("::warning::");
  expect(JSON.parse(readFileSync(output, "utf8"))).toHaveProperty(
    "priorityReview",
    result.priorityReview,
  );
  expect(readFileSync(summary, "utf8")).not.toContain(active.statement);
  expect(readFileSync(output, "utf8")).not.toContain("private");
});

it("keeps the required scanner failure and missing discovery when independent feeds fail", async () => {
  const { work, registry, output, summary } = fixture();
  const failed = vi.fn(() => Promise.reject(new Error("::warning::private")));
  const result = await scanPublished(work, registry, () => ({}), {
    collect: failed,
    dailyReview: {
      ctan: failed,
      collect: failed,
      exceptions,
      now: Date.parse(time),
    },
    texReview: {
      read,
      collect: failed,
      cves: { ids: [discovered], collect: failed },
    },
  });
  expect(failed).toHaveBeenCalledTimes(5);
  expect(result.ctanReview?.status).toBe("unavailable");
  expect(result.notScanned).toHaveLength(2);
  expect(result.priorityReview).toMatchObject({
    status: "partial",
    kev: { status: "missing" },
    coverage: { notScanned: 2, tracker: "missing" },
  });
  expect(result.texReview).toMatchObject({
    cves: { discovery: "missing", status: "unavailable" },
  });
  await expect(
    recordScan(result, { output, summary, databaseUpdatedAt: time }),
  ).rejects.toThrow("2 published images");
  expect(readFileSync(summary, "utf8")).toContain("KEV matches unavailable");
  expect(result.notice).toMatchObject({ notify: true });
  const next = fixture();
  const repeat = await scanPublished(next.work, next.registry, () => ({}), {
    collect: failed,
    dailyReview: {
      ctan: failed,
      collect: failed,
      exceptions,
      now: Date.parse(time) + 1000,
      previousNotice: result.noticeState,
    },
    texReview: {
      read,
      collect: failed,
      cves: { ids: [discovered], collect: failed },
    },
  });
  expect(repeat.notice).toMatchObject({ notify: false });
  await expect(
    recordScan(repeat, {
      output: next.output,
      summary: next.summary,
      databaseUpdatedAt: time,
    }),
  ).rejects.toThrow("2 published images");
  expect(readFileSync(output, "utf8")).not.toContain("private");
});

it("orders queued KEV and Critical leads before the cutoff and returns the checkpoint outside the report", async () => {
  const { work, registry, output, summary } = fixture();
  const delta = vi.fn<typeof collectCveDeltaLog>();
  const kev = vi.fn<typeof collectCisaKev>().mockResolvedValue({
    source: "cisa-kev",
    status: "ok",
    checkedAt: time,
    dateReleased: time,
    etag: null,
    revalidated: false,
    count: 1,
    vulnerabilities: [
      { cveID: discovered, dateAdded: "2026-02-01", dueDate: "2026-03-01" },
    ],
  });
  const failed = () => Promise.reject(new Error("private"));
  const records = vi
    .fn<typeof collectCveRecords>()
    .mockResolvedValue({ status: "partial", records: {} });
  const result = await scanPublished(
    work,
    registry,
    () => report([finding(critical, "CRITICAL")]),
    {
      collect: failed,
      dailyReview: {
        ctan: collectAnnouncements,
        collect: kev,
        exceptions,
        now: Date.parse(time),
        delta,
      },
      texReview: {
        read,
        collect: failed,
        cves: {
          ids: Array.from(
            { length: 1100 },
            (_, i) => "CVE-2025-" + String(i + 1000),
          ),
          collect: records,
          discovery: "complete",
          queue: {
            deltas: [],
            baseline: { through: Date.parse(time), ids: [discovered] },
          },
        },
      },
    },
  );
  expect(records).toHaveBeenCalledTimes(1);
  expect(records.mock.calls[0]?.[0].slice(0, 2)).toEqual([
    discovered,
    critical,
  ]);
  expect(delta).not.toHaveBeenCalled();
  expect(result.queueState?.pending).toHaveLength(1102);
  expect(result.texReview).toMatchObject({
    cves: { discovery: "partial", queue: { pending: 1102 } },
  });
  expect(JSON.stringify(result)).not.toContain("queueState");
  await recordScan(result, { output, summary, databaseUpdatedAt: time });
  expect(readFileSync(output, "utf8")).not.toContain("queueState");
});

it("loads each shared native bundle once from the same registry pass and reports mixed coverage", async () => {
  const { work, registry, output, summary } = fixture({ shared: true });
  const amd = await bundle(work, "amd64");
  const arm = await bundle(work, "arm64");
  const tags = vi.fn(registry.tags);
  const config = vi.fn(registry.config);
  const loadBundle = vi.fn((key: string, limit: number) => {
    expect(limit).toBe(maxBundleBytes);
    return Promise.resolve(key === amd.key ? amd.bytes : null);
  });
  const scan = vi.fn(() => report([]));
  const offline = () => Promise.reject(new Error("offline"));
  const collect = vi.fn(offline);
  const result = await scanPublished(
    work,
    { ...registry, tags, config },
    scan,
    {
      collect: offline,
      dailyReview: {
        ctan: collectAnnouncements,
        collect: offline,
        exceptions,
        now: Date.parse(time),
      },
      texReview: { loadBundle, collect },
    },
  );
  expect(tags).toHaveBeenCalledTimes(1);
  expect(config).toHaveBeenCalledTimes(4);
  expect(scan).toHaveBeenCalledTimes(1);
  expect(result.groups[0]?.platforms).toHaveLength(4);
  expect(result.notScanned).toEqual([]);
  expect(loadBundle.mock.calls).toEqual([
    [amd.key, maxBundleBytes],
    [arm.key, maxBundleBytes],
  ]);
  expect(collect).toHaveBeenCalledTimes(1);
  expect(result.texReview).toMatchObject({
    status: "partial",
    platforms: [
      {
        architecture: "amd64",
        imageId: hash(hash("amd64")),
        inventoryStatus: "incomplete",
      },
      { architecture: "arm64", inventoryStatus: "missing" },
    ],
  });
  await recordScan(result, { output, summary, databaseUpdatedAt: time });
  expect(readFileSync(summary, "utf8")).toContain(
    "TeX Live inventories 2. Incomplete or unavailable 2.",
  );
  // The checkpoint stores presence, while the summary counts platforms.
  expect(result.noticeState?.gaps).toMatchObject({
    missingInventory: 1,
    inventory: 1,
  });
  expect(result.noticeState?.coverage).toContain(
    noticeKey("tex", "arm64", "missing"),
  );
  expect(result.notice).toMatchObject({ notify: true });
});

it("rejects oversized or registry-mismatched bundles even when mandatory Trivy fails", async () => {
  const { work, registry, output, summary } = fixture({
    amdConfig: hash("replacement"),
  });
  const amd = await bundle(work, "amd64");
  const collect = vi.fn(() => Promise.reject(new Error("unexpected")));
  const result = await scanPublished(work, registry, () => ({}), {
    texReview: {
      collect,
      loadBundle: (key, limit) =>
        Promise.resolve(key === amd.key ? amd.bytes : Buffer.alloc(limit + 1)),
    },
  });
  expect(result.texReview).toMatchObject({
    upstream: null,
    platforms: [
      { imageId: hash("replacement"), inventoryStatus: "invalid" },
      { inventoryStatus: "invalid" },
    ],
  });
  expect(collect).not.toHaveBeenCalled();
  await expect(
    recordScan(result, { output, summary, databaseUpdatedAt: time }),
  ).rejects.toThrow("2 published images");
});

it("keeps unavailable trust separate from absence and never fetches upstream without verified evidence", async () => {
  const collect = vi.fn(() => Promise.reject(new Error("private")));
  for (const transport of [
    {},
    { loadBundle: () => Promise.reject(new Error("private")) },
  ]) {
    const { work, registry } = fixture();
    const result = await scanPublished(work, registry, () => report([]), {
      texReview: { ...transport, collect },
    });
    expect(result.notScanned).toEqual([]);
    expect(result.texReview).toMatchObject({
      status: "partial",
      upstream: null,
      platforms: [
        { inventoryStatus: "unavailable" },
        { inventoryStatus: "unavailable" },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("private");
  }
  expect(collect).not.toHaveBeenCalled();
});

const dailyTag = "2026-03-01";
const revisionTag = dailyTag + "-r2";
const periodTag = "weekly-2026-W09";

function pinnedFixture(amdConfig = hash(hash("amd64"))) {
  const { work, registry, output, summary } = fixture({ amdConfig });
  const roots = new Map<string, string>();
  const tags = vi.fn(() => Promise.resolve([...roots.keys()]));
  const manifest = vi.fn((ref: string) => {
    const bytes = roots.get(ref);
    if (bytes === undefined) return registry.manifest(ref);
    return Promise.resolve({
      digest: hash(bytes),
      bytes,
      size: Buffer.byteLength(bytes),
      manifest: JSON.parse(bytes) as Awaited<
        ReturnType<typeof registry.manifest>
      >["manifest"],
    });
  });
  const scan = vi.fn(() => report([]));
  const collect = vi.fn(() => Promise.reject(new Error("offline")));
  const client = { ...registry, tags, manifest };
  const run = (indexPins: TexIndexPins) =>
    scanPublished(work, client, scan, {
      texReview: { indexPins, collect },
    });
  const index = async (label: string, runId = "123") => {
    const amd = await bundle(work, "amd64", runId);
    return JSON.stringify({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.index.v1+json",
      manifests: platforms,
      annotations: {
        "example.org/source": label,
        "jp.n624.latex-renderer.tex-inventory.v1.amd64": deflateSync(
          amd.bytes,
        ).toString("base64"),
      },
    });
  };
  return {
    work,
    client,
    roots,
    index,
    run,
    scan,
    collect,
    tags,
    manifest,
    output,
    summary,
  };
}

function publishedCommandFixture() {
  const fixture = pinnedFixture();
  const feeds = dailyFeeds();
  const delta = vi.fn<typeof collectCveDeltaLog>().mockResolvedValue({
    status: "missing",
    discovery: "missing",
    reason: "network",
    leads: [],
  });
  const replies = new Map<string, unknown>();
  const api = "https://api.github.com/repos/n624-dev/latex-renderer/git/";
  const pin = async (tag: string, runId = "123") => {
    const bytes = await fixture.index("private-marker", runId);
    fixture.roots.set(tag, bytes);
    const name = (tag === dailyTag ? "ghcr-daily/" : "ghcr-revision/") + tag;
    const sha = hash(bytes).slice(7, 47);
    replies.set(api + "ref/tags/" + name, {
      ref: "refs/tags/" + name,
      object: { type: "tag", sha },
    });
    replies.set(api + "tags/" + sha, {
      tag: name,
      sha,
      object: { type: "commit", sha: "c".repeat(40) },
      message: hash(bytes),
    });
  };
  const fetchImpl = vi.fn<typeof fetch>((url) => {
    const reply = typeof url === "string" ? replies.get(url) : undefined;
    if (!reply) throw new Error("Unexpected request");
    return Promise.resolve(Response.json(reply));
  });
  const runCommand = (flag?: string, previousNotice?: unknown) =>
    scanPublishedCommand(fixture.work, fixture.client, fixture.scan, {
      ...(flag === undefined ? {} : { flag }),
      previousNotice,
      exceptions,
      now: Date.parse(time),
      fetchImpl,
      delta,
      ...feeds,
    });
  return { ...fixture, ...feeds, delta, pin, fetchImpl, runCommand };
}

it("prepares separate daily checkpoints across repeats, resolution and recurrence", async () => {
  const { work, output, summary, pin, runCommand, scan } =
    publishedCommandFixture();
  await pin(dailyTag);
  const directory = join(work, "base-notice");
  mkdirSync(directory, { mode: 0o700 });
  const previous = join(directory, "previous.json");
  const next = join(directory, "next.json");
  const run = async (found: boolean) => {
    const checkpoint = await noticeCheckpoint(work, output);
    scan.mockImplementation(() =>
      report(found ? [finding(critical, "HIGH")] : []),
    );
    const result = await runCommand(
      "--daily-review",
      checkpoint.previousNotice,
    );
    await recordScan(result, { output, summary, databaseUpdatedAt: time });
    await checkpoint.prepare(result);
    const text = readFileSync(next, "utf8");
    expect(text).not.toMatch(
      /CVE-|private|example|warning|https:|reviewed feature/,
    );
    expect(JSON.parse(text)).toEqual(result.noticeState);
    if (checkpoint.previousNotice)
      expect(JSON.parse(readFileSync(previous, "utf8"))).toEqual(
        checkpoint.previousNotice,
      );
    // Simulate acceptance only after checking the prepared file.
    renameSync(next, previous);
    return scanOutputs(result);
  };
  expect(await run(true)).toBe("findings=true\nreview=true\n");
  expect(await run(true)).toBe("findings=true\nreview=false\n");
  expect(await run(false)).toBe("findings=false\nreview=false\n");
  expect(await run(true)).toBe("findings=true\nreview=true\n");
  const accepted = readFileSync(previous, "utf8");
  writeFileSync(
    previous,
    accepted.replace('"schema":1', '"schema":1,"raw":"private"'),
  );
  expect(await run(true)).toBe("findings=true\nreview=true\n");
  const checkpoint = await noticeCheckpoint(work, output);
  scan.mockImplementation(() => {
    throw new Error("Trivy failed");
  });
  const failed = await runCommand("--daily-review", checkpoint.previousNotice);
  await expect(
    recordScan(failed, { output, summary, databaseUpdatedAt: time }),
  ).rejects.toThrow("2 published images");
  await checkpoint.prepare(failed);
  expect(existsSync(next)).toBe(false);
  expect(readFileSync(previous, "utf8")).toBe(accepted);
});

it("opts the published command into anonymous pins and full daily selection only with --daily-review", async () => {
  const {
    delta,
    ctan,
    pin,
    fetchImpl,
    runCommand,
    scan,
    tracker,
    kev,
    upstream,
    records,
    output,
    summary,
  } = publishedCommandFixture();
  await pin(dailyTag);
  scan.mockImplementation(() =>
    report([
      ...Array.from({ length: 501 }, (_, i) =>
        finding("CVE-2025-" + String(1000 + i)),
      ),
      finding(critical, "CRITICAL"),
    ]),
  );
  const plain = await runCommand();
  expect(scanOutputs(plain)).toBe("findings=true\n");
  expect(Object.keys(plain).sort()).toEqual(["groups", "notScanned"]);
  for (const call of [fetchImpl, tracker, kev, upstream, records, delta, ctan])
    expect(call).not.toHaveBeenCalled();

  const result = await runCommand("--daily-review");
  expect(result.groups).toEqual(plain.groups);
  expect(scanOutputs(result, { dailyReview: true })).toMatch(
    /^findings=true\nnotice_sha256=[a-f0-9]{64}\nreview=true\n$/,
  );
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  for (const [, init] of fetchImpl.mock.calls) {
    expect(init?.method).toBe("GET");
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
  }
  for (const call of [tracker, kev, upstream, records, delta, ctan])
    expect(call).toHaveBeenCalledTimes(1);
  expect(records.mock.calls[0]?.[0]?.slice(0, 2)).toEqual([tracked, critical]);
  expect(result.cveSelection).toEqual({
    selected: 503,
    delta: { status: "missing" },
    invalid: 0,
    deferred: 0,
  });
  expect(result.texReview).toMatchObject({
    status: "partial",
    upstream: { status: "unavailable" },
    cves: { discovery: "missing", counts: { deferred: 1 } },
    platforms: [
      { inventoryStatus: "incomplete" },
      { inventoryStatus: "missing" },
    ],
  });
  await recordScan(result, { output, summary, databaseUpdatedAt: time });
  expect(readFileSync(summary, "utf8")).toContain("CVE discovery missing");
  expect(readFileSync(output, "utf8")).not.toMatch(
    /private|queueState|noticeState/,
  );
});

it("ranks late rolling KEV leads before both cutoffs with one shared record budget", async () => {
  const { pin, delta, records, scan, runCommand, output, summary } =
    publishedCommandFixture();
  await pin(dailyTag);
  scan.mockImplementation(() => report([finding(critical, "CRITICAL")]));
  delta.mockImplementationOnce(collectCveDeltaLog);
  records.mockImplementationOnce(collectCveRecords);
  const updated = [
    ...Array.from({ length: 1001 }, (_, i) => `CVE-2025-${1000 + i}`),
    critical,
    discovered,
  ].map((cveId) => ({
    cveId,
    dateUpdated: time,
    githubLink: "https://example.invalid/private",
  }));
  reply(200, [
    { fetchTime: time, numberOfChanges: updated.length, new: [], updated },
  ]);
  reply(200, {
    dataType: "CVE_RECORD",
    dataVersion: "5.1",
    cveMetadata: {
      cveId: discovered,
      state: "REJECTED",
      dateRejected: time,
      dateUpdated: time,
    },
  });
  for (let i = 1; i < cveRequestLimit; i++) reply(404, null);
  const result = await runCommand("--daily-review");
  expect(request).toHaveBeenCalledTimes(1 + cveRequestLimit);
  expect(records).toHaveBeenCalledTimes(1);
  expect(records.mock.calls[0]?.[0].slice(0, 3)).toEqual([
    discovered,
    tracked,
    critical,
  ]);
  expect(result.cveSelection).toEqual({
    delta: { status: "partial", observed: 1003, deferred: 0 },
    selected: 1000,
    invalid: 0,
    deferred: 4,
  });
  expect(result.texReview).toMatchObject({
    status: "partial",
    cves: {
      discovery: "partial",
      counts: {
        rejected: 1,
        missing: cveRequestLimit - 1,
        deferred: 1000 - cveRequestLimit,
      },
    },
  });
  expect(result.groups[0]?.findings).toHaveLength(1);
  expect(result).not.toHaveProperty("queueState");
  await recordScan(result, { output, summary, databaseUpdatedAt: time });
  expect(readFileSync(summary, "utf8")).toContain("CVE delta log partial");
  expect(readFileSync(output, "utf8")).not.toMatch(
    /private|githubLink|newestFetch|queueState|noticeState/,
  );
});

it("keeps scan and tracker candidates on stale, invalid, overflowing and failed discovery", async () => {
  const { pin, delta, records, runCommand, scan } = publishedCommandFixture();
  await pin(dailyTag);
  scan.mockImplementation(() => report([finding(critical, "HIGH")]));
  for (const status of ["stale", "invalid", "limit", "missing"] as const) {
    if (status === "missing") delta.mockRejectedValueOnce(new Error("private"));
    else
      delta.mockResolvedValueOnce({
        status,
        discovery: "missing",
        leads: [],
        reason: "private",
      });
    const result = await runCommand("--daily-review");
    expect(result.cveSelection?.delta).toEqual({
      status: status === "limit" ? "overflow" : status,
    });
    expect(result.texReview).toMatchObject({ cves: { discovery: "missing" } });
    expect(records.mock.calls.at(-1)?.[0]).toEqual([tracked, critical]);
    expect(result.notScanned).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("private");
  }
  expect(records).toHaveBeenCalledTimes(4);
});

it("stops raw reads on a shared rate limit even without a retry delay", async () => {
  const { pin, delta, records, kev, runCommand } = publishedCommandFixture();
  await pin(dailyTag);
  delta.mockResolvedValueOnce({
    status: "deferred",
    discovery: "missing",
    reason: "rate-limit",
    retryAfterMs: 15000,
    leads: [],
  });
  const result = await runCommand("--daily-review");
  expect(result.cveSelection?.delta).toEqual({
    status: "rate-limited",
    retryAfterMs: 15000,
  });
  expect(result.texReview).toMatchObject({
    cves: {
      discovery: "missing",
      counts: { deferred: 1 },
      rateLimited: 1,
      retryAfterMs: 15000,
    },
  });
  kev.mockResolvedValueOnce({
    source: "cisa-kev",
    checkedAt: time,
    status: "missing",
    reason: "rate-limit",
    retryAfterMs: null,
  });
  const blocked = await runCommand("--daily-review");
  expect(blocked.cveSelection?.delta).toEqual({
    status: "rate-limited",
    retryAfterMs: null,
  });
  expect(delta).toHaveBeenCalledTimes(1);
  expect(records).not.toHaveBeenCalled();
});

it("keeps partial discovery separate from a record throttle", async () => {
  const { pin, delta, records, runCommand } = publishedCommandFixture();
  await pin(dailyTag);
  delta.mockImplementationOnce(collectCveDeltaLog);
  records.mockImplementationOnce(collectCveRecords);
  reply(200, [
    {
      fetchTime: time,
      numberOfChanges: 1,
      new: [],
      updated: [],
      rejected: [{ cveId: discovered, dateUpdated: time }],
    },
  ]);
  reply(429, null);
  const result = await runCommand("--daily-review");
  expect(request).toHaveBeenCalledTimes(2);
  expect(result.texReview).toMatchObject({
    cves: {
      discovery: "partial",
      rateLimited: 2,
      counts: { deferred: 2 },
      retryAfterMs: null,
    },
  });
  expect(result.groups[0]?.findings).toEqual([]);
});

it("keeps divergent receipts and rate limits visible without fallback or new findings", async () => {
  const {
    pin,
    fetchImpl,
    runCommand,
    upstream,
    records,
    scan,
    output,
    summary,
  } = publishedCommandFixture();
  await pin(dailyTag);
  await pin(revisionTag, "456");
  const conflict = await runCommand("--daily-review");
  expect(conflict.texReview).toMatchObject({
    platforms: [{ inventoryStatus: "invalid" }, { inventoryStatus: "missing" }],
  });
  expect(conflict.groups[0]?.findings).toEqual([]);
  expect(conflict.notScanned).toEqual([]);
  fetchImpl
    .mockClear()
    .mockResolvedValueOnce(new Response(null, { status: 429 }));
  scan.mockImplementation(() => {
    throw new Error("Trivy failed");
  });
  const failed = await runCommand("--daily-review");
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(failed.texReview).toMatchObject({
    platforms: [
      { inventoryStatus: "unavailable" },
      { inventoryStatus: "unavailable" },
    ],
    cves: { discovery: "missing", status: "not-requested" },
  });
  expect(upstream).not.toHaveBeenCalled();
  expect(records).not.toHaveBeenCalled();
  await expect(
    recordScan(failed, { output, summary, databaseUpdatedAt: time }),
  ).rejects.toThrow("4 published images");
});

it("uses only independent pin reads across aliases and shared native manifests without reporting parent bytes", async () => {
  const { roots, index, run, scan, collect, tags, manifest, output, summary } =
    pinnedFixture();
  const first = await index("private-marker");
  const second = await index("second");
  roots.set("latest", first);
  roots.set("advisory-keep-" + hash(first).slice(7), first);
  roots.set(dailyTag, first);
  roots.set(periodTag, first);
  roots.set(revisionTag, second);
  const daily = vi.fn(() => Promise.resolve(hash(first)));
  const period = vi.fn(() => Promise.resolve(hash(first)));
  const revision = vi.fn(() => Promise.resolve(hash(second)));
  const result = await run({
    daily: { read: daily },
    period: { read: period },
    revision: { read: revision },
  });
  expect(daily.mock.calls).toEqual([[dailyTag]]);
  expect(period.mock.calls).toEqual([[periodTag]]);
  expect(revision.mock.calls).toEqual([[revisionTag]]);
  expect(tags).toHaveBeenCalledTimes(1);
  expect(manifest).toHaveBeenCalledTimes(roots.size + 4);
  expect(scan).toHaveBeenCalledTimes(1);
  expect(collect).toHaveBeenCalledTimes(1);
  expect(result.texReview).toMatchObject({
    platforms: [
      { inventoryStatus: "incomplete", imageId: hash(hash("amd64")) },
      { inventoryStatus: "missing" },
    ],
  });
  await recordScan(result, { output, summary, databaseUpdatedAt: time });
  for (const path of [output, summary]) {
    expect(readFileSync(path, "utf8")).not.toMatch(
      /private-marker|tex-inventory\.v1|configDigest/,
    );
  }
});

it("rejects conflicting verified receipts for a shared manifest and leaves mandatory scans intact", async () => {
  const { roots, index, run, scan, collect } = pinnedFixture();
  roots.set(dailyTag, await index("one"));
  roots.set(revisionTag, await index("two", "456"));
  const read = (tag: string) => Promise.resolve(hash(roots.get(tag) ?? ""));
  const result = await run({ daily: { read }, revision: { read } });
  expect(result.texReview).toMatchObject({
    platforms: [{ inventoryStatus: "invalid" }, { inventoryStatus: "missing" }],
  });
  expect(collect).not.toHaveBeenCalled();
  expect(scan).toHaveBeenCalledTimes(1);
  expect(result.notScanned).toEqual([]);
});

it("distinguishes aliases, missing pins, conflicting pins, failed lookups and pin budget exhaustion", async () => {
  const { roots, index, run, scan, collect } = pinnedFixture();
  const bytes = await index("private-marker");
  const match = vi.fn(() => Promise.resolve(hash(bytes)));
  const check = async (pins: TexIndexPins, inventoryStatus: string) => {
    const result = await run(pins);
    expect(result.notScanned).toEqual([]);
    expect(result.texReview).toMatchObject({
      upstream: null,
      platforms: [{ inventoryStatus }, { inventoryStatus }],
    });
    expect(JSON.stringify(result)).not.toContain("private-marker");
  };
  roots.set("latest", bytes);
  roots.set("advisory-keep-" + hash(bytes).slice(7), bytes);
  await check({ daily: { read: match } }, "missing");
  expect(match).not.toHaveBeenCalled();
  roots.set(dailyTag, bytes);
  await check({ daily: { read: () => Promise.resolve(null) } }, "missing");
  await check(
    { daily: { read: () => Promise.reject(new Error("private-marker")) } },
    "unavailable",
  );
  roots.set(periodTag, bytes);
  await check(
    {
      daily: { read: match },
      period: { read: () => Promise.resolve(hash("other")) },
    },
    "invalid",
  );
  match.mockClear();
  for (let i = 0; i < 129; i++) {
    roots.set(
      new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      bytes,
    );
  }
  await check(
    { daily: { read: match }, period: { read: match } },
    "unavailable",
  );
  expect(match).not.toHaveBeenCalled();
  expect(scan).toHaveBeenCalledTimes(5);
  expect(collect).not.toHaveBeenCalled();
});

it("requires exact index bytes and the independently selected registry config even on a failed Trivy scan", async () => {
  const { roots, index, run, scan, collect, output, summary, manifest } =
    pinnedFixture(hash("replacement"));
  const bytes = await index("private-marker");
  roots.set(dailyTag, bytes);
  const daily = { read: () => Promise.resolve(hash(bytes)) };
  scan.mockImplementation(() => {
    throw new Error("Trivy failed");
  });
  const result = await run({ daily });
  expect(result.texReview).toMatchObject({
    platforms: [
      { imageId: hash("replacement"), inventoryStatus: "invalid" },
      { inventoryStatus: "missing" },
    ],
  });
  await expect(
    recordScan(result, { output, summary, databaseUpdatedAt: time }),
  ).rejects.toThrow("2 published images");
  const original = manifest.getMockImplementation();
  if (!original) throw new Error("Missing registry fixture");
  manifest.mockImplementationOnce(async (ref) => ({
    ...(await original(ref)),
    bytes: bytes + " ",
  }));
  expect((await run({ daily })).texReview).toMatchObject({
    platforms: [{ inventoryStatus: "invalid" }, { inventoryStatus: "invalid" }],
  });
  expect(collect).not.toHaveBeenCalled();
});

it("collects CTAN once with both inventories missing and never promotes prose to evidence", async () => {
  const { work, registry, output, summary } = fixture();
  const { tracker, kev, ctan, upstream } = dailyFeeds();
  const snapshot = announcements();
  ctan.mockResolvedValueOnce({
    ...snapshot,
    title: "::warning::private",
    leads: snapshot.leads.map((row) => ({
      ...row,
      package: "private",
      fixed: critical,
    })),
  });
  const result = await scanPublished(work, registry, () => report([]), {
    collect: tracker,
    dailyReview: { collect: kev, exceptions, now: Date.parse(time), ctan },
    texReview: { read: () => Promise.resolve(null), collect: upstream },
  });
  expect(ctan).toHaveBeenCalledTimes(1);
  expect(upstream).not.toHaveBeenCalled();
  expect(result.texReview).toMatchObject({
    upstream: null,
    platforms: [
      { architecture: "amd64", inventoryStatus: "missing" },
      { architecture: "arm64", inventoryStatus: "missing" },
    ],
  });
  expect(result.ctanReview).toEqual({
    status: "ok",
    coverage: "incomplete",
    leads: snapshot.leads,
  });
  expect(result.groups[0]?.findings).toEqual([]);
  await recordScan(result, { output, summary, databaseUpdatedAt: time });
  expect(readFileSync(output, "utf8")).not.toMatch(
    /private|::warning::|CVE-2026-9003/,
  );
  expect(readFileSync(summary, "utf8")).not.toMatch(/private|prptp|ctan\.org/);
  expect(request).not.toHaveBeenCalled();
});

it("shares reviewed public queries across native manifests only on the daily command", async () => {
  const { work, registry, output, summary } = fixture({
    status:
      "Package: qpdf\nStatus: install ok installed\nVersion: 1.2.3\nVerifiedPublic: true\nName: private",
  });
  const pair = { ecosystem: "npm" as const, name: "@example/lib" };
  const run = (flag: string) =>
    scanPublishedCommand(work, registry, () => report([]), {
      flag,
      exceptions,
      now: Date.parse(time),
      ...dailyFeeds(),
      fetchImpl: vi.fn(() => Promise.reject(new Error("offline"))),
      delta: vi.fn<typeof collectCveDeltaLog>().mockResolvedValue({
        status: "missing",
        discovery: "missing",
        reason: "network",
        leads: [],
      }),
    });
  const plain = await run("");
  expect(plain).not.toHaveProperty("libraryReview");
  expect((await run("--daily-review")).libraryReview).toMatchObject({
    status: "partial",
    mapped: 0,
    unmapped: 2,
    ghsa: { status: "not-requested" },
    osv: { status: "not-requested" },
  });
  expect(request).not.toHaveBeenCalled();
  const policy = vi
    .spyOn(libraryPolicy, "reviewedPublicReleases")
    .mockReturnValue(
      platforms.map(({ platform, digest }) => ({
        ...pair,
        architecture: platform.architecture,
        manifestDigest: digest,
        release: "bookworm",
        binary: "qpdf",
        sourcePackage: "qpdf",
        binaryVersion: "1.2.3",
        sourceVersion: "1.2.3",
        version: "1.2.3",
      })),
    );
  try {
    const ghsa_id = "GHSA-2345-cfgh-jmpq";
    reply(200, [
      {
        ghsa_id,
        published_at: time,
        updated_at: time,
        vulnerabilities: [
          {
            package: pair,
            vulnerable_version_range: "< 2",
            first_patched_version: "2",
          },
        ],
      },
    ]);
    reply(200, {
      vulns: [
        {
          id: ghsa_id,
          modified: time,
          affected: [{ package: pair, versions: ["1.2.3"] }],
        },
      ],
    });
    const result = await run("--daily-review");
    expect(result.groups).toEqual(plain.groups);
    expect(scanOutputs(result)).toContain("findings=false");
    expect(request.mock.calls.map(([options]) => options.path)).toEqual([
      "/advisories?type=reviewed&ecosystem=npm&affects=%40example%2Flib&per_page=50",
      "/v1/query",
    ]);
    expect(bodies[1]).toBe(JSON.stringify({ package: pair, version: "1.2.3" }));
    expect(result.libraryReview).toMatchObject({
      status: "ok",
      mapped: 2,
      unmapped: 0,
      platforms: platforms.map(({ platform, digest }) => ({
        architecture: platform.architecture,
        manifestDigest: digest,
        packageSet: 0,
        matches: [{ installed: 0, target: 0 }],
      })),
      ghsa: { results: [{ advisories: [{ ghsa_id }] }] },
      osv: { results: [{ advisories: [{ id: ghsa_id }] }] },
    });
    await recordScan(result, { output, summary, databaseUpdatedAt: time });
    expect(JSON.parse(readFileSync(output, "utf8"))).toHaveProperty(
      "libraryReview",
      result.libraryReview,
    );
    const overview = readFileSync(summary, "utf8");
    expect(overview).toContain("GHSA ok. Investigation leads 1");
    expect(overview).toContain("OSV ok. Investigation leads 1");
    expect(overview).not.toMatch(/@example|GHSA-2345|private|1\.2\.3/);
  } finally {
    policy.mockRestore();
  }
});
