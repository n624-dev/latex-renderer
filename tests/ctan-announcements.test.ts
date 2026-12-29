import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bodies, reply, request } from "./fixtures/public-feed.js";
import {
  collectCtanAnnouncements,
  reviewCtanAnnouncements,
} from "../deploy/ci/ctan-announcements.mjs";

const checkedAt = "2026-12-29T12:00:00.000Z";
const date = "2026-12-28T09:00:00Z";
const prefix = "https://ctan.org/ctan-ann/id/";
const atom = { "content-type": "application/atom+xml; charset=UTF-8" };
const base = { source: "ctan", checkedAt, coverage: "incomplete", leads: [] };

function entry(id = "abc@prptp", updated = date) {
  return `<entry><title>::warning:: package fix CVE-2026-1234</title>
    <summary>&lt;link href="https://example.invalid"/&gt;</summary>
    <content><![CDATA[::error::secret]]></content>
    <link href="${prefix}${id}"/><updated>${updated}</updated></entry>`;
}
function feed(entries = entry()) {
  return `<feed xmlns="http://www.w3.org/2005/Atom"><title>ctan-ann</title>
    <link rel="self" href="https://ctan.org/ctan-ann/rss"/>
    <updated>${checkedAt}</updated>${entries}</feed>`;
}
function read(xml: string) {
  reply(200, Buffer.from(xml), atom);
  return collectCtanAnnouncements();
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(checkedAt));
});
afterEach(() => {
  vi.useRealTimers();
});

it("pins one anonymous GET and returns only stable, sorted investigation references", async () => {
  const a = entry();
  const b = entry("def-1%40ctan.org");
  const result = await read(feed(b + a + entry("abc%40prptp")));
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]?.[0]).toMatchObject({
    method: "GET",
    path: "/ctan-ann/atom/",
    hostname: "151.101.2.132",
    servername: "ctan.org",
    agent: false,
    rejectUnauthorized: true,
  });
  expect(request.mock.calls[0]?.[0].headers).toEqual({
    Host: "ctan.org",
    Accept: "*/*",
    "Accept-Encoding": "identity",
  });
  expect(bodies).toEqual([undefined]);
  expect(result).toEqual({
    ...base,
    status: "ok",
    leads: [
      {
        id: "abc@prptp",
        updated: "2026-12-28T09:00:00.000Z",
        reference: prefix + "abc%40prptp",
      },
      {
        id: "def-1@ctan.org",
        updated: "2026-12-28T09:00:00.000Z",
        reference: prefix + "def-1%40ctan.org",
      },
    ],
  });
  expect(await read(feed(a + b))).toEqual(result);
});

it("measures age from the newest posting even when the feed was just generated", async () => {
  const old = entry("old@ctan.org", "2026-12-22T11:59:59Z");
  expect((await read(feed(old))).status).toBe("stale");
  expect(
    (await read(feed(old + entry("new@prptp", "2026-12-22T12:00:00Z")))).status,
  ).toBe("ok");
});

it("rejects unsafe XML, ambiguous entries and invalid timestamps without leaking prose", async () => {
  for (const xml of [
    "<!DOCTYPE feed>" + feed(),
    '<!DOCTYPE feed [<!ENTITY x SYSTEM "file:///etc/passwd">]>' +
      feed().replace("secret", "&x;"),
    '<!DOCTYPE feed [<!ENTITY x "text">]>' +
      feed().replace("::warning::", "&x;"),
    feed().slice(0, -1),
    feed(""),
    feed(entry().repeat(65)),
    feed().replace("2005/Atom", "fake"),
    feed().replace("<summary>", "<summary><a/>"),
    feed().replace(
      "<link href=",
      '<link href="https://example.invalid"/><link href=',
    ),
    feed().replace(prefix, "https://ctan.org@evil.invalid/ctan-ann/id/"),
    feed().replace(checkedAt, "2026-12-30T00:00:00Z"),
    feed(entry() + entry("abc@prptp", checkedAt)),
    feed(entry("a@b", "2026-02-30T00:00:00Z")),
    feed(entry("a@b", "2026-12-29T12:00:01Z")),
    ...["a@b?x", "a@b#x", "a%2Fb@c", "../a@b", "a@b&#10;", "a@b@c"].map((id) =>
      feed(entry() + entry(id)),
    ),
  ]) {
    expect(await read(xml)).toEqual({ ...base, status: "invalid" });
  }
});

it("refuses redirects, partial, oversized and encoded responses without retrying", async () => {
  const cases: Record<string, string>[] = [
    { "content-range": "bytes 0-1/3" },
    { "content-encoding": "gzip" },
    { "content-type": "text/html" },
    { "content-length": "524289" },
  ];
  for (const headers of cases) {
    reply(200, Buffer.from(feed()), { ...atom, ...headers });
    expect(await collectCtanAnnouncements()).toEqual({
      ...base,
      status: "invalid",
    });
  }
  expect(await read(feed() + " ".repeat(524288))).toEqual({
    ...base,
    status: "invalid",
  });
  request.mockClear();
  reply(302, null, { location: "https://example.invalid/" });
  expect(await collectCtanAnnouncements()).toEqual({
    ...base,
    status: "invalid",
  });
  expect(request).toHaveBeenCalledTimes(1);
  reply(503, null);
  expect(await collectCtanAnnouncements()).toEqual({
    ...base,
    status: "unavailable",
  });
});

it("validates the bounded daily projection including age, order, IDs and canonical links", async () => {
  const fresh = await read(feed());
  const row = fresh.leads[0];
  if (!row) throw new Error("Missing valid CTAN fixture");
  const project = (value: unknown) =>
    reviewCtanAnnouncements(() => Promise.resolve(value));
  const stale = await read(feed(entry("old@prptp", "2026-12-01T12:00:00Z")));
  expect(await project(stale)).toEqual({
    status: "stale",
    coverage: "incomplete",
    leads: stale.leads,
  });
  expect(await project({ ...base, status: "unavailable" })).toEqual({
    status: "unavailable",
    coverage: "incomplete",
    leads: [],
  });
  for (const value of [
    null,
    { ...fresh, status: "::warning::private" },
    { ...fresh, checkedAt: "tomorrow" },
    { ...stale, status: "ok" },
    { ...fresh, status: "unavailable" },
    { ...fresh, leads: [row, row] },
    { ...fresh, leads: [] },
    {
      ...fresh,
      leads: Array.from({ length: 65 }, (_, i) => {
        const name = "p" + String(i).padStart(2, "0");
        return {
          ...row,
          id: name + "@prptp",
          reference: prefix + name + "%40prptp",
        };
      }),
    },
    ...[
      { ...row, updated: "2026-02-30T12:00:00.000Z" },
      { ...row, updated: "2026-12-30T12:00:00.000Z" },
      { ...row, id: "../a@prptp", reference: prefix + "../a%40prptp" },
      { ...row, reference: "https://example.invalid/" },
    ].map((bad) => ({ ...fresh, leads: [bad] })),
  ])
    expect(await project(value)).toEqual({
      status: "invalid",
      coverage: "incomplete",
      leads: [],
    });
});
