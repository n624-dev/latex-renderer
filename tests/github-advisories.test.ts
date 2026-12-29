import { expect, it } from "vitest";
import { reply, request } from "./fixtures/public-feed.js";
import { collectGithubAdvisories } from "../deploy/ci/github-advisories.mjs";

const pair = { ecosystem: "npm", name: "@example/lib" };
const other = { ecosystem: "maven", name: "org.example:lib" };
const path =
  "/advisories?type=reviewed&ecosystem=npm&affects=%40example%2Flib&per_page=50";
const next = (cursor: string) =>
  "<https://api.github.com" + path + "&after=" + cursor + '>; rel="next"';
const range = {
  package: pair,
  vulnerable_version_range: ">= 1, < 2",
  first_patched_version: "2",
};
const ghsa = "GHSA-2345-cfgh-jmpq";
const alias = { type: "CVE", value: "CVE-2025-1234" };
const row = {
  ghsa_id: ghsa,
  cve_id: alias.value,
  identifiers: [alias, { type: "GHSA", value: ghsa }],
  published_at: "2025-01-01T00:00:00Z",
  updated_at: "2025-01-02T00:00:00Z",
  withdrawn_at: null,
  vulnerabilities: [range, range, { ...range, package: other }],
  description: "discard",
};

it("pins anonymous queries, scopes evidence and deduplicates across pages", async () => {
  reply(200, [row], { link: next("a%2Bb") });
  reply(200, [row]);
  const result = await collectGithubAdvisories([pair, pair]);
  expect(result.status).toBe("ok");
  expect(result.results[0]?.advisories).toEqual([
    {
      ghsa_id: ghsa,
      identifiers: [alias],
      published_at: "2025-01-01T00:00:00.000Z",
      updated_at: "2025-01-02T00:00:00.000Z",
      withdrawn_at: null,
      vulnerabilities: [range],
    },
  ]);
  expect(request.mock.calls.map(([o]) => o.path)).toEqual([
    path,
    path + "&after=a%2Bb",
  ]);
  expect(request.mock.calls[0]?.[0]).toMatchObject({
    servername: "api.github.com",
    headers: {
      Host: "api.github.com",
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "latex-renderer-base-review",
    },
  });
  expect(
    Object.keys(request.mock.calls[0]?.[0].headers ?? {}).map((key) =>
      key.toLowerCase(),
    ),
  ).not.toContain("authorization");
});

it("skips unsupported coordinates and query fragments", async () => {
  expect(
    await collectGithubAdvisories([
      { ecosystem: "texlive", name: "lib" },
      { ...pair, name: "a&affects=b" },
      { ...other, name: "lib" },
    ]),
  ).toMatchObject({ status: "incomplete", unsupported: 3 });
  expect(request).not.toHaveBeenCalled();
});

it("only reuses complete matching responses and preserves their timestamps", async () => {
  reply(200, [row], { etag: '"one"' });
  const previous = await collectGithubAdvisories([pair]);
  reply(304, null);
  const current = await collectGithubAdvisories([pair], previous);
  expect(current.results[0]).toEqual({
    ...previous.results[0],
    checkedAt: current.results[0]?.checkedAt,
    revalidated: true,
  });
  expect(request.mock.calls[1]?.[0].headers).toHaveProperty(
    "If-None-Match",
    '"one"',
  );
  reply(304, null);
  expect(
    (await collectGithubAdvisories([other], previous)).results[0]?.status,
  ).toBe("unavailable");
  expect(request.mock.calls[2]?.[0].headers).not.toHaveProperty(
    "If-None-Match",
  );
});

it("reports malformed, unrelated or conflicting evidence and failed later pages", async () => {
  for (const data of [
    [{ ...row, updated_at: "2025-02-30T00:00:00Z" }],
    [{ ...row, vulnerabilities: [{ ...range, package: other }] }],
    [
      row,
      { ...row, vulnerabilities: [{ ...range, first_patched_version: null }] },
    ],
    {},
  ]) {
    reply(200, data);
    expect((await collectGithubAdvisories([pair])).results[0]?.status).toBe(
      "incomplete",
    );
  }
  reply(200, [row], { link: next("a") });
  reply(503, null);
  expect((await collectGithubAdvisories([pair])).results[0]).toMatchObject({
    status: "incomplete",
    count: 1,
  });
});

it("refuses changed destinations, changed packages and looping cursors", async () => {
  for (const link of [
    next("a").replace("api.github.com", "localhost"),
    next("a").replace("lib", "other"),
  ]) {
    reply(200, [row], { link });
    expect((await collectGithubAdvisories([pair])).results[0]).toMatchObject({
      reason: "pagination",
      pages: 1,
    });
  }
  reply(200, [row], { link: next("a") });
  reply(200, [row], { link: next("a") });
  expect((await collectGithubAdvisories([pair])).results[0]).toMatchObject({
    reason: "pagination",
    pages: 2,
  });
  expect(request).toHaveBeenCalledTimes(4);
});

it("bounds both page and batch reads", async () => {
  for (const cursor of ["a", "b", "c"])
    reply(200, [row], { link: next(cursor) });
  const packages = Array.from({ length: 6 }, (_, i) => ({
    ...pair,
    name: "lib" + String(i),
  }));
  for (let i = 0; i < 5; i++) reply(200, []);
  const batch = await collectGithubAdvisories([pair, ...packages]);
  expect(request).toHaveBeenCalledTimes(8);
  expect(batch.results[0]).toMatchObject({
    status: "incomplete",
    pages: 3,
    reason: "budget",
  });
  expect(batch.results.at(-1)).toMatchObject({
    status: "incomplete",
    pages: 0,
  });
});

it("stops the batch on rate limits and exhausted successful responses", async () => {
  reply(429, null, { "retry-after": "60" });
  const limited = await collectGithubAdvisories([pair, other]);
  expect(limited.results.map((item) => item.status)).toEqual([
    "rate-limited",
    "rate-limited",
  ]);
  expect(limited.results[0]).toMatchObject({ retryAfterMs: 60000 });
  reply(200, [], { "x-ratelimit-remaining": "0" });
  const exhausted = await collectGithubAdvisories([pair, other]);
  expect(exhausted.results.map((item) => item.status)).toEqual([
    "ok",
    "rate-limited",
  ]);
  expect(request).toHaveBeenCalledTimes(2);
});
