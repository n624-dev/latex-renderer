import { expect, it } from "vitest";
import { request, reply } from "./fixtures/public-feed.js";
import { collectCveRecords } from "../deploy/ci/cvelist-v5.mjs";

const id = "CVE-2024-0123";
const other = "CVE-2024-12345";
const metadata = {
  cveId: id,
  state: "PUBLISHED",
  datePublished: "2024-01-01T00:00:00.000Z",
  dateUpdated: "2024-03-01T00:00:00.000Z",
};
const product = {
  vendor: "Example",
  product: "Engine",
  platforms: ["linux"],
  defaultStatus: "unknown",
  versions: [
    {
      version: "1.0",
      versionType: "semver",
      lessThan: "2.0",
      status: "affected",
      changes: [{ at: "1.5", status: "unaffected" }],
    },
  ],
};
const record = {
  dataType: "CVE_RECORD",
  dataVersion: "5.1",
  cveMetadata: metadata,
  containers: { cna: { affected: [product] } },
};

it("deduplicates fixed paths, rejects URL input and keeps structured CNA evidence", async () => {
  reply(200, {
    ...record,
    containers: {
      cna: {
        affected: [product],
        references: [{ url: "https://example.org" }],
      },
    },
  });
  reply(404, null);
  const batch = await collectCveRecords([
    id,
    id,
    other,
    "cve-2024-0123",
    id + "/../",
    "https://example.org",
    "CVE-2024-123",
  ]);
  expect(batch).toMatchObject({
    status: "partial",
    invalidCount: 4,
    records: { [id]: { status: "ok", record }, [other]: { status: "missing" } },
  });
  expect(batch.records[id]).not.toHaveProperty(
    "record.containers.cna.references",
  );
  expect(
    request.mock.calls.map(([options]) => [options.servername, options.path]),
  ).toEqual([
    [
      "raw.githubusercontent.com",
      "/CVEProject/cvelistV5/main/cves/2024/0xxx/" + id + ".json",
    ],
    [
      "raw.githubusercontent.com",
      "/CVEProject/cvelistV5/main/cves/2024/12xxx/" + other + ".json",
    ],
  ]);
});

it("keeps rejected records separate from product evidence", async () => {
  reply(200, {
    dataType: "CVE_RECORD",
    dataVersion: "5.0",
    cveMetadata: {
      ...metadata,
      state: "REJECTED",
      dateRejected: metadata.dateUpdated,
    },
  });
  const result = await collectCveRecords([id]);
  expect(result.records[id]).toMatchObject({ status: "rejected" });
  expect(result.records[id]).not.toHaveProperty("record.containers");
});

it("rejects wrong identity, unsupported records, invalid chronology and ambiguous ranges", async () => {
  for (const value of [
    { ...record, cveMetadata: { ...metadata, cveId: other } },
    { ...record, dataVersion: "4.0" },
    {
      ...record,
      cveMetadata: { ...metadata, datePublished: "2024-02-30T00:00:00Z" },
    },
    {
      ...record,
      cveMetadata: { ...metadata, dateUpdated: "2023-01-01T00:00:00Z" },
    },
    {
      ...record,
      containers: {
        cna: {
          affected: [
            {
              ...product,
              versions: [{ ...product.versions[0], lessThanOrEqual: "3" }],
            },
          ],
        },
      },
    },
  ]) {
    reply(200, value);
    expect((await collectCveRecords([id])).records[id]?.status).toBe("invalid");
  }
});

it("revalidates only the matching record and flags regressions and conflicts", async () => {
  reply(200, record, { etag: '"v1"' });
  const { records } = await collectCveRecords([id]);
  reply(304, null);
  const next = await collectCveRecords([id], records);
  expect(next.records[id]).toMatchObject({
    status: "ok",
    record,
    revalidated: true,
  });
  expect(request.mock.calls[1]?.[0].headers).toHaveProperty(
    "If-None-Match",
    '"v1"',
  );
  reply(304, null);
  expect(
    (await collectCveRecords([other], { [other]: records[id] })).records[other],
  ).toMatchObject({ status: "missing", reason: "unusable-cache" });
  expect(request.mock.calls[2]?.[0].headers).not.toHaveProperty(
    "If-None-Match",
  );
  reply(200, {
    ...record,
    cveMetadata: { ...metadata, dateUpdated: metadata.datePublished },
  });
  expect((await collectCveRecords([id], records)).records[id]).toMatchObject({
    status: "invalid",
    reason: "stale",
  });
  reply(200, {
    ...record,
    containers: { cna: { affected: [{ ...product, product: "Different" }] } },
  });
  expect((await collectCveRecords([id], records)).records[id]).toMatchObject({
    status: "invalid",
    reason: "conflict",
  });
});

it("defers the rest of a rate-limited batch without retrying", async () => {
  reply(429, null, { "retry-after": "60" });
  const batch = await collectCveRecords([id, other]);
  expect(request).toHaveBeenCalledTimes(1);
  for (const item of Object.values(batch.records))
    expect(item).toMatchObject({
      status: "deferred",
      reason: "rate-limit",
      retryAfterMs: 60000,
    });
});

it("caps input, requests and response size", async () => {
  expect((await collectCveRecords(Array<string>(1001).fill(id))).status).toBe(
    "invalid",
  );
  expect(request).not.toHaveBeenCalled();
  const ids = Array.from(
    { length: 13 },
    (_, i) => "CVE-2024-" + String(1000 + i),
  );
  reply(
    200,
    { ...record, cveMetadata: { ...metadata, cveId: "CVE-2024-1000" } },
    { "content-length": "524289" },
  );
  for (let i = 1; i < 12; i++) reply(404, null);
  const batch = await collectCveRecords(ids);
  expect(request).toHaveBeenCalledTimes(12);
  expect(batch.records["CVE-2024-1000"]?.status).toBe("invalid");
  expect(batch.records["CVE-2024-1012"]).toMatchObject({
    status: "deferred",
    reason: "budget",
  });
});
