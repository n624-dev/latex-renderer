import { expect, it } from "vitest";
import { request, reply, bodies } from "./fixtures/public-feed.js";
import { collectOsv } from "../deploy/ci/osv.mjs";

const pkg = { ecosystem: "npm", name: "@example/lib" };
const input = { ...pkg, verifiedPublic: true, version: "1.2.3" };
const range = {
  type: "SEMVER",
  events: [{ introduced: "0" }, { fixed: "2.0.0" }],
};
const affected = {
  package: pkg,
  ranges: [range],
  versions: ["1.2.3", "1.2.4"],
};
const other = { package: { ...pkg, name: "other" }, versions: ["1.2.3"] };
const row = {
  id: "GHSA-2345-cfgh-jmpq",
  aliases: ["CVE-2024-1234", "CVE-2024-1234"],
  published: "2024-01-01T00:00:00Z",
  modified: "2024-02-01T00:00:00Z",
  affected: [affected, other],
  summary: "discard",
};

it("sends exact anonymous bodies to the pinned OSV endpoint and deduplicates pages", async () => {
  reply(200, { vulns: [row], next_page_token: "abc==" });
  reply(200, { vulns: [row] });
  const result = await collectOsv([input, input]);
  expect(result.status).toBe("ok");
  expect(bodies).toEqual([
    '{"package":{"ecosystem":"npm","name":"@example/lib"},"version":"1.2.3"}',
    '{"package":{"ecosystem":"npm","name":"@example/lib"},"version":"1.2.3","page_token":"abc=="}',
  ]);
  expect(request).toHaveBeenCalledTimes(2);
  for (const [i, [options]] of request.mock.calls.entries()) {
    expect(options).toMatchObject({
      method: "POST",
      hostname: "151.101.2.132",
      servername: "api.osv.dev",
      path: "/v1/query",
      rejectUnauthorized: true,
    });
    expect(options.headers).toEqual({
      Host: "api.osv.dev",
      Accept: "application/json",
      "Content-Type": "application/json",
      "Content-Length": bodies[i]?.length,
      "Accept-Encoding": "identity",
    });
  }
  expect(result.results[0]?.advisories).toEqual([
    {
      id: row.id,
      aliases: ["CVE-2024-1234"],
      published: "2024-01-01T00:00:00.000Z",
      modified: "2024-02-01T00:00:00.000Z",
      withdrawn: null,
      affected: [{ ...affected, versions: ["1.2.3"] }],
    },
  ]);
});

it("maps only supported GHSA coordinates and accepts an empty OSV result", async () => {
  const pairs = [
    { ...input, ecosystem: "pip", name: "example-lib" },
    { ...input, ecosystem: "maven", name: "org.example:lib" },
    { ...input, ecosystem: "go", name: "example.org/lib", version: "v1.2.3" },
  ];
  for (const pair of pairs)
    reply(200, pair.ecosystem === "pip" ? {} : { vulns: [] });
  expect((await collectOsv(pairs)).status).toBe("ok");
  expect(bodies).toEqual([
    '{"package":{"ecosystem":"PyPI","name":"example-lib"},"version":"1.2.3"}',
    '{"package":{"ecosystem":"Maven","name":"org.example:lib"},"version":"1.2.3"}',
    '{"package":{"ecosystem":"Go","name":"example.org/lib"},"version":"v1.2.3"}',
  ]);
});

it("rejects inventory, unverified coordinates, TeX names and non-installed versions locally", async () => {
  const inventory = { ...input, private: true, path: "private" };
  const result = await collectOsv([
    inventory,
    { ...input, verifiedPublic: false },
    { ...input, ecosystem: "texlive", name: "example" },
    { ...input, name: "https://example.org" },
    { ...input, version: "latest" },
    { ...input, version: ">=1.0.0" },
  ]);
  expect(result).toEqual({ status: "incomplete", unsupported: 6, results: [] });
  expect(request).not.toHaveBeenCalled();
});

it("rejects malformed, conflicting and unrelated evidence", async () => {
  for (const data of [
    null,
    [],
    { error: "failed" },
    { vulns: null },
    { vulns: [{ ...row, modified: "2024-02-30T00:00:00Z" }] },
    { vulns: [{ ...row, affected: [other] }] },
    { vulns: [{ ...row, affected: [{ package: pkg, versions: ["5"] }] }] },
    {
      vulns: [
        {
          ...row,
          affected: [
            {
              ...affected,
              ranges: [{ ...range, events: [{ introduced: "1", fixed: "2" }] }],
            },
          ],
        },
      ],
    },
    { vulns: [row, { ...row, aliases: [] }] },
  ]) {
    reply(200, data);
    expect((await collectOsv([input])).results[0]?.status).toBe("incomplete");
  }
});

it("refuses redirects, oversized responses and unsafe or repeated tokens", async () => {
  reply(307, {}, { location: "https://example.org/" });
  expect((await collectOsv([input])).results[0]?.status).toBe("unavailable");
  reply(200, {}, { "content-length": "2097153" });
  expect((await collectOsv([input])).results[0]?.status).toBe("incomplete");
  for (const token of ["https://example.org", "repeat", "repeat"])
    reply(200, { next_page_token: token });
  for (const pages of [1, 2])
    expect((await collectOsv([input])).results[0]).toMatchObject({
      status: "incomplete",
      reason: "pagination",
      pages,
    });
  expect(request).toHaveBeenCalledTimes(5);
});

it("preserves partial leads and stops all queries on a rate limit", async () => {
  reply(200, { vulns: [row], next_page_token: "more" });
  reply(429, {}, { "retry-after": "60" });
  const result = await collectOsv([input, { ...input, version: "1.2.4" }]);
  expect(result.results[0]).toMatchObject({
    status: "rate-limited",
    retryAfterMs: 60000,
    advisories: [{ id: row.id }],
  });
  expect(result.results[1]).toMatchObject({ status: "rate-limited", pages: 0 });
  expect(request).toHaveBeenCalledTimes(2);
});

it("bounds both pages and distinct installed versions", async () => {
  for (const token of ["a", "b", "c"]) reply(200, { next_page_token: token });
  for (let i = 0; i < 5; i++) reply(200, {});
  const result = await collectOsv(
    Array.from({ length: 7 }, (_, i) => ({
      ...input,
      version: "1.0." + String(i),
    })),
  );
  expect(result.results[0]).toMatchObject({
    status: "incomplete",
    reason: "budget",
    pages: 3,
  });
  expect(result.results.at(-1)).toMatchObject({
    status: "incomplete",
    reason: "budget",
    pages: 0,
  });
  expect(request).toHaveBeenCalledTimes(8);
});
