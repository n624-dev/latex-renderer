import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { decideDailyNotice } from "../deploy/ci/daily-notice.mjs";
import { noticeCheckpoint } from "../deploy/ci/notice-checkpoint.mjs";
import {
  scanOutputs,
  summarizeReport,
} from "../deploy/ci/scan-base-vulnerabilities.mjs";

const roots: string[] = [];
afterEach(() => {
  for (const path of roots.splice(0))
    rmSync(path, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "notice-"));
  roots.push(root);
  const directory = join(root, "base-notice");
  mkdirSync(directory, { mode: 0o700 });
  const report = join(root, "report.json");
  const previous = join(directory, "previous.json");
  const next = join(directory, "next.json");
  const load = () => noticeCheckpoint(root, report);
  return { root, directory, report, previous, next, load };
}

const raw = "::warning::external\nreview=false";
const scan = {
  groups: [
    {
      images: [raw],
      ...summarizeReport({
        Metadata: { OS: { Family: "debian" } },
        Results: [
          {
            Class: "os-pkgs",
            Vulnerabilities: [
              {
                VulnerabilityID: raw,
                PkgName: raw,
                InstalledVersion: raw,
                Severity: "HIGH",
              },
            ],
          },
        ],
      }),
    },
  ],
  notScanned: [],
};
const now = Date.parse("2026-03-01");
const { state, ...notice } = decideDailyNotice(scan, { now });
const result = { ...scan, noticeState: state, notice };

it("discards malformed or oversized checkpoints as a whole", async () => {
  const { previous, load } = fixture();
  const text = JSON.stringify(state);
  for (const bad of [
    "{",
    "null",
    Buffer.from([0xff]),
    text.replace("{", '{"schema":2,'),
    JSON.stringify({ ...state, schema: 2 }),
    JSON.stringify({ ...state, architectures: [["amd64", "amd64"]] }),
    JSON.stringify({ ...state, architectures: [] }),
    JSON.stringify({ ...state, coverage: [raw] }),
    JSON.stringify({ ...state, gaps: { ...state.gaps, kev: -1 } }),
    JSON.stringify({ ...state, gaps: { ...state.gaps, unscanned: 1 } }),
    JSON.stringify({ ...state, gaps: { ...state.gaps, kev: 2 } }),
    JSON.stringify({ ...state, gaps: { ...state.gaps, extra: 0 } }),
    JSON.stringify({
      ...state,
      investigations: Array<string>(65537).fill("a".repeat(43)),
    }),
  ]) {
    writeFileSync(previous, bad);
    expect((await load()).previousNotice).toBeUndefined();
  }
  writeFileSync(previous, text);
  truncateSync(previous, 16 * 1024 ** 2 + 1);
  expect((await load()).previousNotice).toBeUndefined();
});

it("rejects aliases, traversal and shared directories", async () => {
  const { root, directory, previous, report, next, load } = fixture();
  writeFileSync(report, JSON.stringify(state));
  symlinkSync(report, previous);
  expect((await load()).previousNotice).toBeUndefined();
  rmSync(previous);
  const source = join(root, "accepted");
  writeFileSync(source, JSON.stringify(state));
  linkSync(source, previous);
  expect((await load()).previousNotice).toBeUndefined();
  await expect(
    noticeCheckpoint(root, directory + "/../report.json"),
  ).rejects.toThrow();
  await expect(noticeCheckpoint(root, previous)).rejects.toThrow();
  await expect(noticeCheckpoint(root, next)).rejects.toThrow();
  const alias = join(root, "alias");
  symlinkSync(root, alias);
  await expect(
    noticeCheckpoint(alias, join(alias, "report.json")),
  ).rejects.toThrow();
  chmodSync(directory, 0o755);
  await expect(load()).rejects.toThrow();
});

it("never overwrites or follows a destination, including after loading", async () => {
  const { load, next, previous } = fixture();
  const checkpoint = await load();
  writeFileSync(previous, "keep");
  symlinkSync(previous, next);
  await expect(load()).rejects.toThrow();
  await expect(checkpoint.prepare(result)).rejects.toThrow();
  expect(readFileSync(previous, "utf8")).toBe("keep");
  rmSync(next);
  await checkpoint.prepare(result);
  expect(statSync(next).mode & 0o777).toBe(0o600);
  expect(readFileSync(next, "utf8")).not.toContain("external");
  await expect(checkpoint.prepare(result)).rejects.toThrow();
  await expect(load()).rejects.toThrow();
});

it("keeps partial scans, unavailable comparisons and unexpected fields out of next state", async () => {
  const { load, next } = fixture();
  const checkpoint = await load();
  await checkpoint.prepare({
    ...result,
    notScanned: [{ tags: [], reason: raw }],
  });
  await checkpoint.prepare({ ...result, groups: [] });
  const unavailable = {
    ...scan,
    notice: { notify: true, status: "unavailable" } as const,
  };
  expect(scanOutputs(unavailable)).toBe("findings=true\nreview=true\n");
  await checkpoint.prepare(unavailable);
  const contaminated = { ...state, raw };
  await expect(
    checkpoint.prepare({ ...result, noticeState: contaminated }),
  ).rejects.toThrow();
  expect(existsSync(next)).toBe(false);
});
